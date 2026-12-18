import type { Express } from 'express';
import { z } from 'zod';
import { audit, now, type DB } from './database';
import { currentStage } from './stages';
import { HttpError, positiveId } from './validation';
import {
  isStageBeforeContact,
  type IntakeHow,
  type LeadIntakeRow,
  type LeadIntakeSummary,
} from '../shared/intake';
import { stageLabels } from '../shared/stages';
import type { Lead, Project, User } from '../shared/types';

/**
 * Records an inbound inquiry or campaign form submission for a company in its project.
 * Must be called inside the caller's transaction alongside the company write.
 *
 * Always appends a `lead_intake` row. Sets `leads.came_to_us_at` (never moving an earlier mark)
 * ONLY while the company is before first contact (New, Assigned or Qualified) and not archived.
 * Never touches qualification, fit score, decision, review or revision, and returns nothing about
 * any other company.
 */
export function recordIntake(
  db: DB,
  input: {
    projectId: number;
    leadId: number;
    how: IntakeHow;
    detail?: string;
    campaignId?: number | null;
    submissionId?: number | null;
    actorId?: number | null;
    at?: string;
    utm?: {
      utm_source?: string;
      utm_medium?: string;
      utm_campaign?: string;
      utm_content?: string;
      utm_term?: string;
    };
  },
): void {
  const stamp = input.at ?? now();
  const detail = (input.detail ?? '').trim().slice(0, 1000);
  const cleanUtm = (v?: string) => (v ?? '').trim().slice(0, 120);
  db.prepare(
    `INSERT INTO lead_intake
       (project_id, lead_id, how, campaign_id, submission_id, detail,
        utm_source, utm_medium, utm_campaign, utm_content, utm_term,
        created_by_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.projectId,
    input.leadId,
    input.how,
    input.campaignId ?? null,
    input.submissionId ?? null,
    detail,
    cleanUtm(input.utm?.utm_source),
    cleanUtm(input.utm?.utm_medium),
    cleanUtm(input.utm?.utm_campaign),
    cleanUtm(input.utm?.utm_content),
    cleanUtm(input.utm?.utm_term),
    input.actorId ?? null,
    stamp,
  );
  const stage = currentStage(db, input.projectId, input.leadId);
  if (isStageBeforeContact(stage)) {
    db.prepare(
      `UPDATE leads
       SET came_to_us_at = COALESCE(came_to_us_at, ?)
       WHERE id = ? AND project_id = ? AND archived_at IS NULL`,
    ).run(stamp, input.leadId, input.projectId);
  }
}

/**
 * Fetches the newest `lead_intake` summary per lead id in one project-scoped query so list
 * responses can render the way in, time and shortened words without N+1 queries.
 */
export function latestIntakeByLead(
  db: DB,
  projectId: number,
  leadIds: number[],
): Map<number, LeadIntakeSummary> {
  const result = new Map<number, LeadIntakeSummary>();
  if (leadIds.length === 0) return result;
  const rows = db
    .prepare(
      `SELECT
         i.lead_id,
         i.how,
         i.detail,
         COALESCE(c.name, '') AS campaign_name,
         i.created_at
       FROM lead_intake i
       LEFT JOIN campaigns c ON c.id = i.campaign_id AND c.project_id = i.project_id
       WHERE i.project_id = ? AND i.lead_id IN (${leadIds.map(() => '?').join(',')})
       ORDER BY i.id DESC`,
    )
    .all(projectId, ...leadIds) as Array<{
    lead_id: number;
    how: IntakeHow;
    detail: string;
    campaign_name: string;
    created_at: string;
  }>;
  for (const row of rows) {
    if (!result.has(row.lead_id)) {
      result.set(row.lead_id, {
        how: row.how,
        detail: row.detail,
        campaign_name: row.campaign_name,
        created_at: row.created_at,
      });
    }
  }
  return result;
}

const cameToUsSchema = z
  .object({
    came_to_us: z.boolean(),
  })
  .strict();

export function installIntakeRoutes(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
    getLead: (db: DB, project: Project, id: number) => Lead;
  },
) {
  const { db, getProject, getLead } = deps;

  app.get('/api/projects/:projectId/leads/:leadId/intake', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const exists = db
      .prepare('SELECT 1 FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id);
    if (!exists) throw new HttpError(404, 'Lead not found in this project.');
    const rows = db
      .prepare(
        `SELECT
           i.id,
           i.project_id,
           i.lead_id,
           i.how,
           i.campaign_id,
           COALESCE(c.name, '') AS campaign_name,
           i.submission_id,
           i.detail,
           i.utm_source,
           i.utm_medium,
           i.utm_campaign,
           i.utm_content,
           i.utm_term,
           i.created_by_id,
           COALESCE(a.name, '') AS created_by_name,
           i.created_at
         FROM lead_intake i
         LEFT JOIN campaigns c ON c.id = i.campaign_id AND c.project_id = i.project_id
         LEFT JOIN accounts a ON a.id = i.created_by_id
         WHERE i.project_id = ? AND i.lead_id = ?
         ORDER BY i.id DESC`,
      )
      .all(project.id, leadId) as LeadIntakeRow[];
    res.json(rows);
  });

  // Sales is blocked before this handler by salesGuard (not on salesAllowlist).
  app.put('/api/projects/:projectId/leads/:leadId/came-to-us', (req, res) => {
    if (req.user.role === 'sales') {
      throw new HttpError(403, 'Sales cannot do this.');
    }
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const initial = db
      .prepare('SELECT id, assigned_to FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id) as { id: number; assigned_to: number | null } | undefined;
    if (!initial) throw new HttpError(404, 'Lead not found in this project.');
    if (req.user.role !== 'admin' && initial.assigned_to !== req.user.id) {
      throw new HttpError(
        403,
        'Only the person who has this company, or a Manager, can change this.',
      );
    }

    const input = cameToUsSchema.parse(req.body);

    db.transaction(() => {
      const fresh = db
        .prepare('SELECT id, name, assigned_to, came_to_us_at FROM leads WHERE id=? AND project_id=?')
        .get(leadId, project.id) as
        | { id: number; name: string; assigned_to: number | null; came_to_us_at: string | null }
        | undefined;
      if (!fresh) throw new HttpError(404, 'Lead not found in this project.');
      if (req.user.role !== 'admin' && fresh.assigned_to !== req.user.id) {
        throw new HttpError(
          403,
          'Only the person who has this company, or a Manager, can change this.',
        );
      }

      const stage = currentStage(db, project.id, leadId);
      if (!isStageBeforeContact(stage)) {
        throw new HttpError(
          409,
          stage === 'NOT_A_FIT'
            ? 'This company was marked not a fit.'
            : 'This company is already ' + stageLabels[stage] + '.',
        );
      }

      if (input.came_to_us) {
        db.prepare(
          'UPDATE leads SET came_to_us_at = COALESCE(came_to_us_at, ?) WHERE id=? AND project_id=?',
        ).run(now(), leadId, project.id);
      } else {
        db.prepare('UPDATE leads SET came_to_us_at = NULL WHERE id=? AND project_id=?').run(
          leadId,
          project.id,
        );
      }

      audit(
        db,
        project.id,
        req.user.name,
        'lead.came_to_us_changed',
        fresh.name + ': ' + (input.came_to_us ? 'Marked came to us' : 'Removed came to us'),
      );
    })();

    res.json(getLead(db, project, leadId));
  });
}
