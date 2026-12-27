import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import { currentQualificationContext } from './email-blocks';
import { redactContact } from './gate';
import { stageSql } from './stage-sql';
import { HttpError, positiveId } from './validation';
import { defaultStage, normalizeStageParam, type Stage } from '../shared/stages';
import { decisiveCallOutcomes } from './calls';
import { enrollmentPaused, stopsFollowUp, type FunnelStep } from '../shared/funnels';
import type { CallOutcome, Lead, Project, User } from '../shared/types';
import {
  DEFAULT_CONTACT_RHYTHM,
  stepDayLabel,
  type ContactPlan,
  type ContactPlanStep,
  type ContactRhythm,
  type ContactRhythmStep,
  type SequenceTask,
} from '../shared/contact-rhythm';

export const CONTACT_RHYTHM_KEY = 'contact_rhythm';

type GetProject = (db: DB, id: number, user: User) => Project;

/**
 * Installs the sequence_tasks table and its open-task index.
 * enrollment_id and call_log_id deliberately omit FOREIGN KEY constraints because
 * funnel_enrollments and call_logs are rebuilt via drop-and-rename elsewhere.
 */
export function installContactRhythmSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sequence_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      enrollment_id INTEGER NOT NULL,
      funnel_id INTEGER NOT NULL REFERENCES funnels(id),
      step INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('CALL')),
      title TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      assignee_id INTEGER REFERENCES accounts(id),
      due_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','DONE','SKIPPED')),
      call_log_id INTEGER,
      created_at TEXT NOT NULL,
      done_at TEXT,
      UNIQUE(enrollment_id, step)
    );
    CREATE INDEX IF NOT EXISTS sequence_tasks_open
      ON sequence_tasks(project_id, status, assignee_id, due_at);
  `);
}

function readRawRhythm(db: DB): Record<string, unknown> {
  const row = db
    .prepare('SELECT value FROM settings WHERE key=?')
    .get(CONTACT_RHYTHM_KEY) as { value: string } | undefined;
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Reads the workspace contact rhythm from `settings.contact_rhythm`, falling back to defaults. */
export function readContactRhythm(db: DB): ContactRhythm {
  const stored = readRawRhythm(db);
  const revision =
    typeof stored.revision === 'number' &&
    Number.isInteger(stored.revision) &&
    stored.revision >= 1
      ? stored.revision
      : DEFAULT_CONTACT_RHYTHM.revision;

  let steps: ContactRhythmStep[] = DEFAULT_CONTACT_RHYTHM.steps.map((s) => ({ ...s }));
  if (Array.isArray(stored.steps) && stored.steps.length >= 1 && stored.steps.length <= 4) {
    const valid = stored.steps.every((item, idx) => {
      if (!item || typeof item !== 'object') return false;
      const channel = (item as { channel?: unknown }).channel;
      const delay = (item as { delay_days?: unknown }).delay_days;
      if (channel !== 'email' && channel !== 'call') return false;
      if (idx === 0 && channel !== 'email') return false;
      if (typeof delay !== 'number' || !Number.isInteger(delay)) return false;
      if (delay < 0 || delay > 30) return false;
      if (idx > 0 && delay < 1) return false;
      return true;
    });
    if (valid) {
      steps = (stored.steps as ContactRhythmStep[]).map((s) => ({
        channel: s.channel,
        delay_days: s.delay_days,
      }));
    }
  }

  return { revision, steps };
}

const rhythmStepSchema = z
  .object({
    channel: z.enum(['email', 'call']),
    delay_days: z.number().int().min(0).max(30),
  })
  .strict();

export const updateRhythmSchema = z
  .object({
    revision: z.number().int().min(1),
    steps: z.array(rhythmStepSchema).min(1).max(4),
  })
  .strict()
  .refine((value) => value.steps[0]?.channel === 'email', 'The first step must be an email.')
  .refine(
    (value) => value.steps.slice(1).every((step) => step.delay_days >= 1),
    'Follow-ups must be at least one day apart.',
  );

function parseSteps(stepsJson: string): FunnelStep[] {
  try {
    const parsed = JSON.parse(stepsJson) as unknown;
    return Array.isArray(parsed) ? (parsed as FunnelStep[]) : [];
  } catch {
    return [];
  }
}

interface RawTaskRow {
  id: number;
  project_id: number;
  lead_id: number;
  company: string;
  enrollment_id: number;
  funnel_id: number;
  funnel_name: string;
  steps_json: string;
  step: number;
  kind: 'CALL';
  title: string;
  note: string;
  assignee_id: number | null;
  assignee_name: string;
  due_at: number;
  status: 'OPEN' | 'DONE' | 'SKIPPED';
  call_log_id: number | null;
  created_at: string;
  done_at: string | null;
  stage: string;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  latest_run_id: number | null;
  revision: number;
  qualified_revision: number | null;
  training_version: number | null;
  service_fit: string | null;
}

export function installContactRhythm(
  app: Express,
  deps: { db: DB; getProject: GetProject; clock?: () => number },
) {
  const { db, getProject } = deps;

  app.get('/api/settings/contact-rhythm', (_req, res) => {
    res.json(readContactRhythm(db));
  });

  app.put('/api/settings/contact-rhythm', adminOnly, (req, res) => {
    const input = updateRhythmSchema.parse(req.body ?? {});
    const saved = db.transaction(() => {
      const next = saveContactRhythmSetting(db, input);
      const summary = next.steps.map((_, idx) => stepDayLabel(next.steps, idx)).join(', ');
      audit(
        db,
        null,
        req.user.name,
        'settings.contact_rhythm_updated',
        `Contact rhythm updated: ${summary}.`,
      );
      return next;
    })();
    res.json(saved);
  });

  app.get('/api/projects/:projectId/tasks', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const rawAssignee = typeof req.query.assignee === 'string' ? req.query.assignee.trim() : '';
    const rawStatus =
      typeof req.query.status === 'string' && req.query.status.trim()
        ? req.query.status.trim().toLowerCase()
        : 'open';

    if (rawStatus !== 'open' && rawStatus !== 'all') {
      throw new HttpError(400, 'Invalid status filter.');
    }

    let assigneeFilter: number | null = null;
    const viewer = req.viewAs ?? req.user;
    if (viewer.role === 'researcher') {
      if (
        rawAssignee &&
        rawAssignee !== 'me' &&
        !(req.viewAs && rawAssignee === String(viewer.id))
      ) {
        throw new HttpError(403, 'You can only view your own call tasks.');
      }
      assigneeFilter = viewer.id;
    } else if (!rawAssignee || rawAssignee === 'all') {
      assigneeFilter = null;
    } else if (rawAssignee === 'me') {
      assigneeFilter = viewer.id;
    } else if (/^[1-9]\d*$/.test(rawAssignee)) {
      assigneeFilter = Number(rawAssignee);
    } else {
      throw new HttpError(400, 'Invalid assignee filter.');
    }

    const clauses = [
      't.project_id = ?',
      "e.status IN ('QUEUED', 'SENDING', 'COMPLETED')",
      'l.archived_at IS NULL',
    ];
    const params: unknown[] = [project.id];
    if (rawStatus === 'open') {
      clauses.push("t.status = 'OPEN'");
    }
    if (assigneeFilter !== null) {
      clauses.push('t.assignee_id = ?');
      params.push(assigneeFilter);
    }

    const rows = db
      .prepare(
        `SELECT t.id, t.project_id, t.lead_id, l.name AS company,
                t.enrollment_id, t.funnel_id, f.name AS funnel_name, f.steps_json,
                t.step, t.kind, t.title, t.note, t.assignee_id,
                COALESCE(a.name, '') AS assignee_name,
                t.due_at, t.status, t.call_log_id, t.created_at, t.done_at,
                (${stageSql}) AS stage,
                l.contact_name, l.contact_email, l.contact_phone,
                l.latest_run_id, l.revision, l.qualified_revision, l.training_version,
                l.service_fit
         FROM sequence_tasks t
         JOIN funnel_enrollments e ON e.id = t.enrollment_id AND e.project_id = t.project_id
         JOIN funnels f ON f.id = t.funnel_id AND f.project_id = t.project_id
         JOIN leads l ON l.id = t.lead_id AND l.project_id = t.project_id
         LEFT JOIN accounts a ON a.id = t.assignee_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY t.due_at ASC, t.id ASC`,
      )
      .all(...params) as RawTaskRow[];

    const items: SequenceTask[] = rows.map((row) => {
      const steps = parseSteps(row.steps_json);
      const stage: Stage = normalizeStageParam(row.stage) ?? defaultStage;
      const redacted = redactContact(
        { contact_email: row.contact_email, contact_phone: row.contact_phone },
        stage,
      );
      const qual = currentQualificationContext(db, {
        id: row.lead_id,
        project_id: row.project_id,
        latest_run_id: row.latest_run_id,
        revision: row.revision,
        qualified_revision: row.qualified_revision,
        training_version: row.training_version,
        service_fit: row.service_fit,
      } as unknown as Lead);
      return {
        id: row.id,
        project_id: row.project_id,
        lead_id: row.lead_id,
        company: row.company,
        enrollment_id: row.enrollment_id,
        funnel_id: row.funnel_id,
        funnel_name: row.funnel_name,
        step: row.step,
        step_label: stepDayLabel(steps, row.step),
        kind: row.kind,
        title: row.title,
        note: row.note,
        assignee_id: row.assignee_id,
        assignee_name: row.assignee_name,
        due_at: row.due_at,
        status: row.status,
        call_log_id: row.call_log_id,
        created_at: row.created_at,
        done_at: row.done_at,
        call_script: qual.call_script,
        contact_name: row.contact_name,
        contact_phone: redacted.contact_phone,
        contact_locked: redacted.contact_locked,
        has_contact_phone: redacted.has_contact_phone,
        stage,
      };
    });

    res.json({ items });
  });

  app.post('/api/projects/:projectId/tasks/:taskId/skip', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const taskId = positiveId(req.params.taskId);
    const result = db.transaction(() => {
      const task = db
        .prepare(
          'SELECT id, project_id, lead_id, assignee_id, status FROM sequence_tasks WHERE id=? AND project_id=?',
        )
        .get(taskId, project.id) as
        | {
            id: number;
            project_id: number;
            lead_id: number;
            assignee_id: number | null;
            status: string;
          }
        | undefined;
      if (!task) throw new HttpError(404, 'Task not found in this project.');
      if (req.user.role !== 'admin' && task.assignee_id !== req.user.id) {
        throw new HttpError(403, 'You can only skip your own call tasks.');
      }
      if (task.status !== 'OPEN') {
        throw new HttpError(409, 'This task is already closed.');
      }
      const stamp = now();
      const info = db
        .prepare(
          "UPDATE sequence_tasks SET status='SKIPPED', done_at=? WHERE id=? AND project_id=? AND status='OPEN'",
        )
        .run(stamp, task.id, project.id);
      if (info.changes === 0) {
        throw new HttpError(409, 'This task is already closed.');
      }
      audit(
        db,
        project.id,
        req.user.name,
        'task.skipped',
        `Call task #${task.id} skipped for lead #${task.lead_id}.`,
      );
      return { ok: true, id: task.id, status: 'SKIPPED' as const, done_at: stamp };
    })();
    res.json(result);
  });

  app.get('/api/projects/:projectId/leads/:leadId/contact-plan', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const lead = db
      .prepare(
        `SELECT l.id,l.updated_at,l.outreach_status,(${stageSql}) stage
        FROM leads l WHERE l.id=? AND l.project_id=?`,
      )
      .get(leadId, project.id) as PlanLead | undefined;
    if (!lead) throw new HttpError(404, 'Lead not found in this project.');
    res.json(readContactPlan(db, project.id, lead, (deps.clock ?? Date.now)()).plan);
  });
}

type PlanLead = Pick<Lead, 'id' | 'updated_at' | 'outreach_status' | 'stage'>;

function awaitingResponse(db: DB, projectId: number, lead: PlanLead) {
  if (lead.outreach_status === 'BOUNCED' || stopsFollowUp(lead.outreach_status)) return false;
  const last = db
    .prepare(
      'SELECT outcome FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
    )
    .pluck()
    .get(projectId, lead.id) as CallOutcome | undefined;
  if (last && (decisiveCallOutcomes.has(last) || last === 'WRONG_CONTACT')) return false;
  return !db
    .prepare(
      `SELECT 1 FROM incoming_messages WHERE project_id=? AND lead_id=?
    AND coalesce(reply_category,'')<>'OUT_OF_OFFICE' AND notice NOT LIKE '%Delivery failure report%'`,
    )
    .get(projectId, lead.id);
}

// The company panel shows the next planned step, even before it is due. The
// assistant only offers a due contact action. Never restart a finished sequence
// by falling back to the workspace rhythm.
export function readContactPlan(
  db: DB,
  projectId: number,
  lead: PlanLead,
  nowMs: number,
): {
  plan: ContactPlan;
  due?: 'call' | 'email';
} {
  const enrollment = db
    .prepare(
      `
    SELECT e.id,e.funnel_id,e.status,e.next_step,e.next_send_at,e.paused_at,e.paused_until,
           f.name AS funnel_name,f.steps_json,f.status AS funnel_status
    FROM funnel_enrollments e JOIN funnels f ON f.id=e.funnel_id AND f.project_id=e.project_id
    WHERE e.project_id=? AND e.lead_id=?
    ORDER BY e.status IN ('QUEUED','SENDING') DESC, e.contact_id IS NULL DESC, e.id DESC
    LIMIT 1`,
    )
    .get(projectId, lead.id) as
    | {
        id: number;
        funnel_id: number;
        status: string;
        next_step: number;
        next_send_at: number;
        paused_at: string | null;
        paused_until: number | null;
        funnel_name: string;
        steps_json: string;
        funnel_status: string;
      }
    | undefined;
  const waiting = awaitingResponse(db, projectId, lead);
  if (!enrollment) {
    const rhythm = readContactRhythm(db).steps;
    const touches =
      lead.stage === 'CONTACTED'
        ? (db
            .prepare(
              `SELECT count(*) n,max(at) last FROM (
      SELECT created_at at FROM email_messages WHERE project_id=? AND lead_id=? AND status='SENT'
      UNION ALL SELECT created_at FROM call_logs WHERE project_id=? AND lead_id=?)`,
            )
            .get(projectId, lead.id, projectId, lead.id) as { n: number; last: string | null })
        : null;
    const cursor = touches ? Math.max(1, touches.n) : 0;
    const step = rhythm[cursor];
    const plan: ContactPlan = {
      enrollment_id: null,
      funnel_id: null,
      funnel_name: '',
      steps: rhythm.map((step, index) => ({
        index,
        channel: step.channel,
        label: stepDayLabel(rhythm, index),
        state:
          index < cursor ? 'done' : touches && waiting && index === cursor ? 'next' : 'waiting',
      })),
    };
    const due =
      touches &&
      waiting &&
      step &&
      nowMs >= Date.parse(touches.last ?? lead.updated_at) + step.delay_days * 86400000;
    return { plan, due: due ? step.channel : undefined };
  }

  const rawSteps = parseSteps(enrollment.steps_json);
  const tasks = db
    .prepare(
      `SELECT step,status,due_at FROM sequence_tasks
    WHERE project_id=? AND lead_id=? AND enrollment_id=? ORDER BY step`,
    )
    .all(projectId, lead.id, enrollment.id) as { step: number; status: string; due_at: number }[];
  const open = tasks.find((task) => task.status === 'OPEN');
  const active =
    waiting && enrollment.funnel_status === 'ACTIVE' && !enrollmentPaused(enrollment, nowMs);
  // The worker advances next_step as soon as it creates a call task, even
  // when that call is the final step and the enrollment becomes COMPLETED.
  const next =
    active && (enrollment.status === 'QUEUED' || (open && enrollment.status === 'COMPLETED'))
      ? (open?.step ?? enrollment.next_step)
      : undefined;
  const steps: ContactPlanStep[] = rawSteps.map((step, index) => {
    const task = tasks.find((t) => t.step === index);
    const state =
      task?.status === 'SKIPPED'
        ? 'skipped'
        : task?.status === 'DONE'
          ? 'done'
          : index === next
            ? 'next'
            : index < enrollment.next_step && !task
              ? 'done'
              : 'waiting';
    return { index, channel: step.channel ?? 'email', label: stepDayLabel(rawSteps, index), state };
  });
  const plan = {
    enrollment_id: enrollment.id,
    funnel_id: enrollment.funnel_id,
    funnel_name: enrollment.funnel_name,
    steps,
  };
  const channel = next === undefined ? undefined : steps[next]?.channel;
  const due = (open?.due_at ?? enrollment.next_send_at) <= nowMs;
  return { plan, due: due && (channel === 'call' || channel === 'email') ? channel : undefined };
}

export function saveContactRhythmSetting(db: DB, input: z.infer<typeof updateRhythmSchema>) {
  const current = readContactRhythm(db);
  if (input.revision !== current.revision) {
    throw new HttpError(409, 'Contact rhythm changed. Reload before saving.');
  }
  const next: ContactRhythm = {
    revision: current.revision + 1,
    steps: input.steps.map((s) => ({ channel: s.channel, delay_days: s.delay_days })),
  };
  db.prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)').run(
    CONTACT_RHYTHM_KEY,
    JSON.stringify(next),
  );
  return next;
}
