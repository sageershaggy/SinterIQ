import type { Express } from 'express';
import { adminOnly } from './auth';
import { audit, type DB } from './database';
import { redactContact } from './gate';
import { latestIntakeByLead } from './intake';
import { contactedAgainSql } from './lead-query';
import { readWorkingHours } from './sales';
import { readSendingPolicy } from './sending-policy';
import { stageSql } from './stage-sql';
import { HttpError, positiveId } from './validation';
import { label as waitLabel, workingMinutesBetween, type WorkingWindow } from './working-time';
import { notifyLead } from './workspace';
import {
  INBOUND_OVERDUE_WORKING_MINUTES,
  type EscalationRunResult,
  type InquiriesInboxResponse,
  type InquiryItem,
} from '../shared/inbound-escalation';
import { defaultStage, normalizeStageParam, type Stage } from '../shared/stages';
import type { Project, User } from '../shared/types';

function readInboundWorkingWindow(db: DB): { tz: string; window: WorkingWindow } {
  const policy = readSendingPolicy(db);
  const workingHours = readWorkingHours(db);
  const hasSalesHours = Boolean(
    db.prepare("SELECT 1 FROM settings WHERE key='sales_working_hours'").get(),
  );
  const tz = hasSalesHours ? workingHours.time_zone : policy.timezone;
  return {
    tz,
    window: {
      start: workingHours.start,
      end: workingHours.end,
      days: workingHours.days,
    },
  };
}

/**
 * True when an owner or team member has taken follow-up action on an inbound company since
 * `came_to_us_at`: moved the stage beyond New/Assigned, ran a check, logged a call, sent an email,
 * or added a follow-up comment strictly after `came_to_us_at` (creation-time inquiry notes share
 * the creation timestamp and do not count as owner action).
 */
const OWNER_ACTION_SQL = `(
  (${stageSql}) NOT IN ('NEW', 'ASSIGNED')
  OR EXISTS (
    SELECT 1 FROM qualification_runs qr
    WHERE qr.project_id = l.project_id AND qr.lead_id = l.id AND qr.created_at >= l.came_to_us_at
  )
  OR EXISTS (
    SELECT 1 FROM call_logs cl
    WHERE cl.project_id = l.project_id AND cl.lead_id = l.id AND cl.created_at >= l.came_to_us_at
  )
  OR EXISTS (
    SELECT 1 FROM email_messages em
    WHERE em.project_id = l.project_id AND em.lead_id = l.id
      AND em.status = 'SENT' AND em.created_at >= l.came_to_us_at
  )
  OR EXISTS (
    SELECT 1 FROM lead_comments lc
    WHERE lc.project_id = l.project_id AND lc.lead_id = l.id AND lc.created_at > l.came_to_us_at
  )
)`;

interface CandidateRow {
  id: number;
  project_id: number;
  name: string;
  came_to_us_at: string;
}

/**
 * Escalates inquiries in "They came to us" that have waited >= 4 working hours without owner
 * action. Inserts a durable `inbound_escalations` row per `(project_id, lead_id)` so Managers are
 * notified at most once even across restarts or repeated sweeps. Skips archived projects and
 * archived companies.
 */
export function escalateOverdueInquiries(
  db: DB,
  options?: { projectId?: number; clock?: () => number },
): EscalationRunResult {
  const nowMs = options?.clock ? options.clock() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const { tz, window } = readInboundWorkingWindow(db);

  const sweep = db.transaction(() => {
    const projectFilter = options?.projectId !== undefined ? 'AND l.project_id = ?' : '';
    const params = options?.projectId !== undefined ? [options.projectId] : [];
    const candidates = db
      .prepare(
        `SELECT l.id, l.project_id, l.name, l.came_to_us_at
         FROM leads l
         JOIN projects p ON p.id = l.project_id
         WHERE p.archived_at IS NULL
           AND l.archived_at IS NULL
           AND l.came_to_us_at IS NOT NULL
           ${projectFilter}
           AND NOT (${OWNER_ACTION_SQL})
           AND NOT EXISTS (
             SELECT 1 FROM inbound_escalations ie
             WHERE ie.project_id = l.project_id AND ie.lead_id = l.id
           )
         ORDER BY l.came_to_us_at ASC, l.id ASC`,
      )
      .all(...params) as CandidateRow[];

    const managers = db
      .prepare("SELECT id FROM accounts WHERE role='admin' AND active=1 AND removed_at IS NULL")
      .all() as Array<{ id: number }>;

    const insertEsc = db.prepare(
      `INSERT OR IGNORE INTO inbound_escalations
         (project_id, lead_id, came_to_us_at, escalated_at, working_minutes, notified_count)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );

    const escalatedIds: number[] = [];
    for (const row of candidates) {
      const fromMs = Date.parse(row.came_to_us_at);
      if (!Number.isFinite(fromMs)) continue;
      const workingMin = workingMinutesBetween(fromMs, nowMs, tz, window);
      if (workingMin < INBOUND_OVERDUE_WORKING_MINUTES) continue;

      const info = insertEsc.run(
        row.project_id,
        row.id,
        row.came_to_us_at,
        nowIso,
        workingMin,
        managers.length,
      );
      if (info.changes !== 1) continue;

      const title = `Inquiry waiting over 4 working hours without action (${waitLabel(workingMin)}).`;
      for (const manager of managers) {
        notifyLead(db, row.project_id, row.id, 'inbound_overdue', title, manager.id);
      }
      audit(
        db,
        row.project_id,
        'System',
        'intake.overdue_escalated',
        `Company #${row.id} waited ${waitLabel(workingMin)} without owner action.`,
      );
      escalatedIds.push(row.id);
    }

    return {
      checked: candidates.length,
      escalated: escalatedIds.length,
      lead_ids: escalatedIds,
    };
  });

  return sweep.immediate();
}

interface RawInquiryRow {
  id: number;
  name: string;
  website: string;
  country: string;
  stage: string | null;
  assigned_to: number | null;
  assigned_to_name: string | null;
  came_to_us_at: string | null;
  contacted_again_at: string | null;
  contacted_again_count: number;
  escalated_at: string | null;
  has_owner_action: number;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
}

/**
 * Read-only Inquiries inbox for a project, grouping companies into:
 * - `new`: came to us, unassigned, no owner action yet, < 4 working hours
 * - `waiting_for_check`: came to us, assigned, no owner action yet, < 4 working hours
 * - `overdue`: came to us, no owner action yet, >= 4 working hours
 * - `contacted_again`: matched a repeat form or website-form submission
 */
export function listProjectInquiries(
  db: DB,
  projectId: number,
  options?: { clock?: () => number },
): InquiriesInboxResponse {
  const nowMs = options?.clock ? options.clock() : Date.now();
  const { tz, window } = readInboundWorkingWindow(db);

  const rows = db
    .prepare(
      `SELECT l.id, l.name, l.website, l.country, (${stageSql}) AS stage,
              l.assigned_to, a.name AS assigned_to_name, l.came_to_us_at,
              (${contactedAgainSql}) AS contacted_again_at,
              (SELECT COUNT(*) FROM campaign_submissions cs
               WHERE cs.project_id = l.project_id AND cs.lead_id = l.id AND cs.outcome = 'DUPLICATE')
                AS contacted_again_count,
              ie.escalated_at,
              CASE WHEN l.came_to_us_at IS NOT NULL AND (${OWNER_ACTION_SQL}) THEN 1 ELSE 0 END
                AS has_owner_action,
              l.contact_name, l.contact_email, l.contact_phone
       FROM leads l
       LEFT JOIN accounts a ON a.id = l.assigned_to
       LEFT JOIN inbound_escalations ie ON ie.project_id = l.project_id AND ie.lead_id = l.id
       WHERE l.project_id = ?
         AND l.archived_at IS NULL
         AND (
           l.came_to_us_at IS NOT NULL
           OR EXISTS (
             SELECT 1 FROM campaign_submissions cs
             WHERE cs.project_id = l.project_id AND cs.lead_id = l.id AND cs.outcome = 'DUPLICATE'
           )
         )
       ORDER BY COALESCE(l.came_to_us_at, l.created_at) ASC, l.id ASC`,
    )
    .all(projectId) as RawInquiryRow[];

  const latestIntakes = latestIntakeByLead(
    db,
    projectId,
    rows.map((r) => r.id),
  );

  const groups: InquiriesInboxResponse['groups'] = {
    new: [],
    waiting_for_check: [],
    overdue: [],
    contacted_again: [],
  };

  for (const row of rows) {
    const stage: Stage = normalizeStageParam(row.stage ?? '') ?? defaultStage;
    const redacted = redactContact(
      { contact_email: row.contact_email, contact_phone: row.contact_phone },
      stage,
    );
    const waitingOpen = Boolean(row.came_to_us_at) && !row.has_owner_action;
    const fromMs = row.came_to_us_at ? Date.parse(row.came_to_us_at) : NaN;
    const workingMin =
      waitingOpen && Number.isFinite(fromMs)
        ? workingMinutesBetween(fromMs, nowMs, tz, window)
        : 0;
    const overdue = waitingOpen && workingMin >= INBOUND_OVERDUE_WORKING_MINUTES;

    const item: InquiryItem = {
      lead_id: row.id,
      name: row.name,
      website: row.website,
      country: row.country,
      stage,
      assigned_to: row.assigned_to,
      assigned_to_name: row.assigned_to_name,
      came_to_us_at: row.came_to_us_at,
      contacted_again: Boolean(row.contacted_again_at),
      contacted_again_at: row.contacted_again_at,
      contacted_again_count: row.contacted_again_count,
      working_minutes: workingMin,
      wait_label: waitingOpen ? waitLabel(workingMin) : '',
      overdue,
      escalated_at: row.escalated_at,
      latest_intake: latestIntakes.get(row.id) ?? null,
      contact_name: row.contact_name,
      contact_email: redacted.contact_email,
      contact_phone: redacted.contact_phone,
      contact_locked: redacted.contact_locked,
    };

    if (waitingOpen) {
      if (overdue) {
        groups.overdue.push(item);
      } else if (row.assigned_to === null) {
        groups.new.push(item);
      } else {
        groups.waiting_for_check.push(item);
      }
    }

    if (item.contacted_again) {
      groups.contacted_again.push(item);
    }
  }

  groups.contacted_again.sort(
    (a, b) =>
      (b.contacted_again_at ?? '').localeCompare(a.contacted_again_at ?? '') ||
      b.lead_id - a.lead_id,
  );

  return {
    as_of: new Date(nowMs).toISOString(),
    overdue_working_minutes: INBOUND_OVERDUE_WORKING_MINUTES,
    counts: {
      new: groups.new.length,
      waiting_for_check: groups.waiting_for_check.length,
      overdue: groups.overdue.length,
      contacted_again: groups.contacted_again.length,
    },
    groups,
  };
}

export function installInboundEscalation(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
    clock?: () => number;
  },
): void {
  const { db, getProject, clock } = deps;

  // Read-only inquiries inbox: Manager and assigned BDA; Sales answered 403 by salesGuard.
  app.get('/api/projects/:projectId/inquiries', (req, res) => {
    if (req.user.role === 'sales') throw new HttpError(403, 'Sales cannot do this.');
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(listProjectInquiries(db, project.id, { clock }));
  });

  // Manual escalation sweep trigger (Manager only; blocked on archived projects and View as).
  app.post('/api/projects/:projectId/inquiries/escalate', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const result = escalateOverdueInquiries(db, { projectId: project.id, clock });
    res.json(result);
  });
}
