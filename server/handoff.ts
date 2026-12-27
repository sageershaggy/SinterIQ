import type { Express } from 'express';
import { z } from 'zod';
import { audit, now, type DB } from './database';
import { handoffNotes } from './email-engagement';
import { recordOutcome } from './funnels';
import { assertStageOpen } from './gate';
import { currentStage, moveStage } from './stages';
import { stageSql } from './stage-sql';
import { HttpError, positiveId } from './validation';
import { notifyLead } from './workspace';
import type { DealConfidence } from '../shared/deal-fields';
import type { HandoffSource, SalesHandoff, SalesPerson } from '../shared/handoff';
import { stageLabels, stages, type Stage } from '../shared/stages';
import type { Project, User } from '../shared/types';

type GetProject = (db: DB, id: number, user: User) => Project;

export const allowedHandoffStages: ReadonlySet<Stage> = new Set([
  'QUALIFIED',
  'CONTACTED',
  'REPLIED',
  'AUDIT_SENT',
]);

const fromSchema = z.union([
  z.object({ reply: z.number().int().positive() }).strict(),
  z.object({ call: z.number().int().positive() }).strict(),
  z.null(),
]);

const createHandoffSchema = z
  .object({
    note: z.string(),
    from_stage: z.enum(stages),
    from: fromSchema,
    to: z.number().int().positive().nullable(),
  })
  .strict();

interface RawHandoffRow {
  id: number;
  note: string;
  source: HandoffSource;
  incoming_message_id: number | null;
  call_log_id: number | null;
  requested_owner_id: number | null;
  requested_owner_name: string | null;
  owner_id: number | null;
  owner_name: string | null;
  given_by: string;
  given_at: string;
  expected_value: number | null;
  expected_currency: string | null;
  expected_close_date: string | null;
  confidence: DealConfidence | null;
  close_date_pushes: number;
}

/**
 * Reads one company's hand-off record, scoped to project and lead.
 * Joins `call_logs` on (id, project_id, lead_id) because `call_log_id` intentionally has no FK,
 * so a removed call simply reads back as `call_log_id: null`.
 */
export function readHandoff(db: DB, projectId: number, leadId: number): SalesHandoff | null {
  const row = db
    .prepare(
      `SELECT
         h.id,
         h.note,
         h.source,
         m.id AS incoming_message_id,
         c.id AS call_log_id,
         h.requested_owner_id,
         req_acc.name AS requested_owner_name,
         h.owner_id,
         own_acc.name AS owner_name,
         h.given_by,
         h.given_at,
         h.expected_value,
         h.expected_currency,
         h.expected_close_date,
         h.confidence,
         h.close_date_pushes
       FROM sales_handoffs h
       LEFT JOIN incoming_messages m
         ON m.id = h.incoming_message_id AND m.project_id = h.project_id AND m.lead_id = h.lead_id
       LEFT JOIN call_logs c
         ON c.id = h.call_log_id AND c.project_id = h.project_id AND c.lead_id = h.lead_id
       LEFT JOIN accounts req_acc ON req_acc.id = h.requested_owner_id
       LEFT JOIN accounts own_acc ON own_acc.id = h.owner_id
       WHERE h.project_id = ? AND h.lead_id = ?`,
    )
    .get(projectId, leadId) as RawHandoffRow | undefined;
  if (!row) return null;
  return {
    id: row.id,
    note: row.note,
    source: row.source,
    incoming_message_id: row.incoming_message_id ?? null,
    call_log_id: row.call_log_id ?? null,
    requested:
      row.requested_owner_id !== null
        ? { id: row.requested_owner_id, name: row.requested_owner_name ?? '' }
        : null,
    owner:
      row.owner_id !== null
        ? { id: row.owner_id, name: row.owner_name ?? '' }
        : null,
    given_by: row.given_by,
    given_at: row.given_at,
    expected_value: row.expected_value ?? null,
    expected_currency: row.expected_currency ?? null,
    expected_close_date: row.expected_close_date ?? null,
    confidence: row.confidence ?? null,
    close_date_pushes: row.close_date_pushes ?? 0,
  };
}

/**
 * Step 6: Give to Sales and the hand-off record.
 * - `GET /api/projects/:projectId/leads/:leadId/handoff` (any project member, incl. Sales)
 * - `POST /api/projects/:projectId/leads/:leadId/handoff` (owning BDA or Manager; never Sales)
 * - `GET /api/projects/:projectId/sales-people` (Manager or BDA; never Sales)
 */
export function installHandoff(app: Express, db: DB, getProject: GetProject) {
  app.get('/api/projects/:projectId/leads/:leadId/handoff', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const exists = db
      .prepare('SELECT 1 FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id);
    if (!exists) throw new HttpError(404, 'Lead not found in this project.');
    res.json(readHandoff(db, project.id, leadId));
  });

  app.get('/api/projects/:projectId/sales-people', (req, res) => {
    if (req.user.role === 'sales') throw new HttpError(403, 'Sales cannot do this.');
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const people = db
      .prepare(
        `SELECT a.id, a.name
         FROM accounts a
         JOIN project_members m ON m.account_id = a.id AND m.project_id = ?
         WHERE a.role = 'sales' AND a.active = 1 AND a.removed_at IS NULL
         ORDER BY a.name COLLATE NOCASE, a.id`,
      )
      .all(project.id) as Array<{ id: number; name: string }>;

    const counts = new Map<number, number>();
    const openRows = db
      .prepare(
        `SELECT h.owner_id AS account_id, COUNT(*) AS n
         FROM sales_handoffs h
         JOIN leads l ON l.id = h.lead_id AND l.project_id = h.project_id
         WHERE h.project_id = ?
           AND h.owner_id IS NOT NULL
           AND l.archived_at IS NULL
           AND (${stageSql}) NOT IN ('WON', 'LOST')
         GROUP BY h.owner_id`,
      )
      .all(project.id) as Array<{ account_id: number; n: number }>;
    for (const row of openRows) counts.set(row.account_id, row.n);

    const result: SalesPerson[] = people.map((person) => ({
      id: person.id,
      name: person.name,
      open_count: counts.get(person.id) ?? 0,
    }));
    res.json(result);
  });

  app.post('/api/projects/:projectId/leads/:leadId/handoff', (req, res) => {
    if (req.user.role === 'sales') {
      throw new HttpError(403, 'Sales takes companies; it does not give them.');
    }
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const record = giveToSales(project, req.user, leadId, req.body);
    res.status(201).json(record);
  });

  function giveToSales(project: Project, user: User, leadId: number, body: unknown) {
    if (user.role === 'sales') throw new HttpError(403, 'You cannot make this change.');
    const input = createHandoffSchema.parse(body);

    const record = db.transaction(() => {
      const lead = db
        .prepare('SELECT id, name, assigned_to FROM leads WHERE id=? AND project_id=?')
        .get(leadId, project.id) as { id: number; name: string; assigned_to: number | null } | undefined;
      if (!lead) throw new HttpError(404, 'Lead not found in this project.');

      // 1. Caller: owning BDA or Manager.
      if (user.role !== 'admin' && lead.assigned_to !== user.id) {
        throw new HttpError(
          403,
          'Only the person who has this company, or a Manager, can give it to Sales.',
        );
      }

      // 2. Stale guard.
      const stage = currentStage(db, project.id, lead.id);
      if (stage !== input.from_stage) {
        throw new HttpError(
          409,
          'Someone else changed this company to ' + stageLabels[stage] + '. Refresh first.',
        );
      }

      // 3. Stage gate, allowed stages, and one hand-off per company.
      assertStageOpen(db, project.id, lead.id);
      if (!allowedHandoffStages.has(stage)) {
        throw new HttpError(409, lead.name + ' is already with Sales.');
      }
      if (
        db
          .prepare('SELECT 1 FROM sales_handoffs WHERE project_id=? AND lead_id=?')
          .get(project.id, lead.id)
      ) {
        throw new HttpError(409, lead.name + ' is already with Sales.');
      }

      // 4. Required note (trimmed, 1..4000).
      const note = input.note.trim();
      if (!note) {
        throw new HttpError(400, 'Write what they want. Sales reads this before the call.');
      }
      if (note.length > 4000) {
        throw new HttpError(400, 'Keep the note to 4,000 characters or fewer.');
      }

      // 5. Source validation (project- and lead-scoped).
      let source: HandoffSource = 'NOTE';
      let incomingMessageId: number | null = null;
      let callLogId: number | null = null;
      if (input.from !== null) {
        if ('reply' in input.from) {
          const reply = db
            .prepare('SELECT id FROM incoming_messages WHERE id=? AND project_id=? AND lead_id=?')
            .get(input.from.reply, project.id, lead.id) as { id: number } | undefined;
          if (!reply) throw new HttpError(404, 'That reply was not found on this company.');
          source = 'REPLY';
          incomingMessageId = reply.id;
        } else {
          const call = db
            .prepare('SELECT id FROM call_logs WHERE id=? AND project_id=? AND lead_id=?')
            .get(input.from.call, project.id, lead.id) as { id: number } | undefined;
          if (!call) throw new HttpError(404, 'That call was not found on this company.');
          source = 'CALL';
          callLogId = call.id;
        }
      }

      // 6. Target Sales account validation (never widens project access).
      let target: { id: number; name: string } | null = null;
      if (input.to !== null) {
        const account = db
          .prepare('SELECT id, name, role, active, removed_at FROM accounts WHERE id=?')
          .get(input.to) as
          | {
              id: number;
              name: string;
              role: User['role'];
              active: number;
              removed_at: string | null;
            }
          | undefined;
        if (!account) {
          throw new HttpError(404, 'That team member was not found.');
        }
        const inProject = Boolean(
          db
            .prepare('SELECT 1 FROM project_members WHERE project_id=? AND account_id=?')
            .get(project.id, account.id),
        );
        if (!account.active || account.removed_at !== null || account.role !== 'sales' || !inProject) {
          throw new HttpError(400, account.name + ' is not in Sales on this project.');
        }
        target = { id: account.id, name: account.name };
      }

      // 7. Effects: insert hand-off, move stage, record INTERESTED outcome, notify Sales, audit (no note text).
      const stamp = now();
      db.prepare(
        `INSERT INTO sales_handoffs
          (project_id, lead_id, note, source, incoming_message_id, call_log_id,
           requested_owner_id, owner_id, given_by_id, given_by, given_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        project.id,
        lead.id,
        note,
        source,
        incomingMessageId,
        callLogId,
        target?.id ?? null,
        target?.id ?? null,
        user.id,
        user.name,
        stamp,
      );

      if (incomingMessageId !== null) {
        db.prepare(
          'UPDATE incoming_messages SET handled_at=COALESCE(handled_at,?) WHERE id=? AND project_id=? AND lead_id=?',
        ).run(stamp, incomingMessageId, project.id, lead.id);
      }

      if (stage === 'QUALIFIED' || stage === 'CONTACTED') {
        moveStage(db, {
          projectId: project.id,
          leadId: lead.id,
          to: 'REPLIED',
          from: stage,
          reason: 'Given to Sales',
          user,
        });
      }

      // Pass fixed label, never the note text (which stays out of outreach_events, enrollments, and audit).
      recordOutcome(db, project, lead.id, 'INTERESTED', handoffNotes, user.name);

      if (target) {
        notifyLead(
          db,
          project.id,
          lead.id,
          'handoff',
          lead.name + ' was given to you by ' + user.name + '.',
          target.id,
        );
      } else {
        const salesMembers = db
          .prepare(
            `SELECT a.id FROM accounts a
             JOIN project_members m ON m.account_id = a.id AND m.project_id = ?
             WHERE a.role = 'sales' AND a.active = 1 AND a.removed_at IS NULL`,
          )
          .all(project.id) as Array<{ id: number }>;
        for (const member of salesMembers) {
          notifyLead(
            db,
            project.id,
            lead.id,
            'handoff',
            lead.name + ' is waiting for someone in Sales.',
            member.id,
          );
        }
      }

      const sourcePhrase =
        source === 'REPLY' ? 'from a reply' : source === 'CALL' ? 'from a call' : 'with a note';
      const targetPhrase = target ? 'to ' + target.name : 'anyone in Sales';
      audit(
        db,
        project.id,
        user.name,
        'lead.given_to_sales',
        `${lead.name} given to Sales (${targetPhrase}), ${sourcePhrase}`,
      );

      return readHandoff(db, project.id, lead.id)!;
    })();
    return record;
  }
  return { giveToSales };
}
