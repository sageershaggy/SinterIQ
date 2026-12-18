import type { Express } from 'express';
import { z } from 'zod';
import { audit, type DB } from './database';
import { readDealCurrencies } from './sales';
import { calendarDay, HttpError, positiveId } from './validation';
import {
  dealConfidences,
  dealTrackedFields,
  type DealConfidence,
  type DealFieldChange,
  type LeadDealFields,
  type NextStepResponse,
} from '../shared/deal-fields';
import type { Project, User } from '../shared/types';

type GetProject = (db: DB, id: number, user: User) => Project;

const dealFieldsPatchSchema = z
  .object({
    expected_value: z.number().nullable().optional(),
    expected_currency: z.string().trim().max(10).nullable().optional(),
    expected_close_date: calendarDay.nullable().optional(),
    confidence: z.enum(dealConfidences).nullable().optional(),
    next_step: z.string().trim().max(200, 'Keep the next step to 200 characters or fewer.').nullable().optional(),
  })
  .strict();

const nextStepPatchSchema = z
  .object({
    next_step: z.string().trim().max(200, 'Keep the next step to 200 characters or fewer.').nullable(),
  })
  .strict();

function validateExpectedValue(value: number | null | undefined): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 10_000_000) {
    throw new HttpError(400, 'Expected value must be a whole number from 0 to 10,000,000.');
  }
  return value;
}

function readDealFieldHistory(
  db: DB,
  projectId: number,
  leadId: number,
  fields: readonly string[] = dealTrackedFields,
): DealFieldChange[] {
  const placeholders = fields.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT id, field, previous_value, new_value, changed_at, changed_by
       FROM lead_field_history
       WHERE project_id = ? AND lead_id = ? AND field IN (${placeholders})
       ORDER BY id DESC
       LIMIT 200`,
    )
    .all(projectId, leadId, ...fields) as DealFieldChange[];
}

export function readLeadDealFields(db: DB, projectId: number, leadId: number): LeadDealFields {
  const lead = db
    .prepare('SELECT id, next_step_text, next_step_at FROM leads WHERE id = ? AND project_id = ?')
    .get(leadId, projectId) as
    | { id: number; next_step_text: string; next_step_at: string | null }
    | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');

  const handoff = db
    .prepare(
      `SELECT expected_value, expected_currency, expected_close_date, confidence, close_date_pushes
       FROM sales_handoffs
       WHERE project_id = ? AND lead_id = ?`,
    )
    .get(projectId, leadId) as
    | {
        expected_value: number | null;
        expected_currency: string | null;
        expected_close_date: string | null;
        confidence: DealConfidence | null;
        close_date_pushes: number;
      }
    | undefined;

  return {
    lead_id: lead.id,
    has_handoff: Boolean(handoff),
    expected_value: handoff?.expected_value ?? null,
    expected_currency: handoff?.expected_currency ?? null,
    expected_close_date: handoff?.expected_close_date ?? null,
    confidence: handoff?.confidence ?? null,
    close_date_pushes: handoff?.close_date_pushes ?? 0,
    next_step: lead.next_step_text ?? '',
    next_step_at: lead.next_step_at ?? null,
    history: readDealFieldHistory(db, projectId, leadId),
  };
}

function recordDealHistory(
  db: DB,
  projectId: number,
  leadId: number,
  changes: Array<{ field: string; previous: string; next: string }>,
  stamp: string,
  actor: string,
) {
  if (!changes.length) return;
  const insert = db.prepare(
    `INSERT INTO lead_field_history
      (project_id, lead_id, field, previous_value, new_value, origin, evidence, source_url, changed_at, changed_by)
     VALUES (?, ?, ?, ?, ?, 'person', '', '', ?, ?)`,
  );
  for (const change of changes) {
    if (change.previous === change.next) continue;
    insert.run(projectId, leadId, change.field, change.previous, change.next, stamp, actor);
  }
}

export function installDealFields(
  app: Express,
  db: DB,
  getProject: GetProject,
  clock: () => number = Date.now,
) {
  const nowIso = () => new Date(clock()).toISOString();

  app.get('/api/projects/:projectId/leads/:leadId/deal-fields', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    res.json(readLeadDealFields(db, project.id, leadId));
  });

  app.patch('/api/projects/:projectId/leads/:leadId/deal-fields', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const input = dealFieldsPatchSchema.parse(req.body ?? {});

    const hasDealField =
      input.expected_value !== undefined ||
      input.expected_currency !== undefined ||
      input.expected_close_date !== undefined ||
      input.confidence !== undefined;
    const hasNextStep = input.next_step !== undefined;

    if (hasDealField && req.user.role === 'researcher') {
      throw new HttpError(403, 'Only Sales or a Manager can edit open deal fields.');
    }

    const updated = db.transaction(() => {
      const lead = db
        .prepare(
          'SELECT id, name, assigned_to, archived_at, next_step_text, next_step_at FROM leads WHERE id = ? AND project_id = ?',
        )
        .get(leadId, project.id) as
        | {
            id: number;
            name: string;
            assigned_to: number | null;
            archived_at: string | null;
            next_step_text: string;
            next_step_at: string | null;
          }
        | undefined;
      if (!lead) throw new HttpError(404, 'Lead not found in this project.');
      if (lead.archived_at) throw new HttpError(409, 'This company is archived.');

      if (hasNextStep && req.user.role === 'researcher' && lead.assigned_to !== req.user.id) {
        throw new HttpError(403, 'Only the owner, Sales or a Manager can update the next step.');
      }

      const stamp = nowIso();
      const historyChanges: Array<{ field: string; previous: string; next: string }> = [];

      if (hasDealField) {
        const handoff = db
          .prepare(
            `SELECT id, expected_value, expected_currency, expected_close_date, confidence, close_date_pushes
             FROM sales_handoffs
             WHERE project_id = ? AND lead_id = ?`,
          )
          .get(project.id, lead.id) as
          | {
              id: number;
              expected_value: number | null;
              expected_currency: string | null;
              expected_close_date: string | null;
              confidence: DealConfidence | null;
              close_date_pushes: number;
            }
          | undefined;
        if (!handoff) throw new HttpError(409, 'Give this company to Sales first.');

        const currencies = readDealCurrencies(db);
        const defaultCurrency = currencies[0] || 'USD';

        const validatedValue = validateExpectedValue(input.expected_value);
        const nextValue = validatedValue !== undefined ? validatedValue : handoff.expected_value;

        let nextCurrency = handoff.expected_currency;
        if (input.expected_currency !== undefined) {
          if (input.expected_currency === null || input.expected_currency === '') {
            nextCurrency = null;
          } else {
            const code = input.expected_currency.trim().toUpperCase();
            if (!currencies.includes(code)) {
              throw new HttpError(400, `Choose a supported currency: ${currencies.join(', ')}.`);
            }
            nextCurrency = code;
          }
        } else if (nextValue !== null && !nextCurrency) {
          nextCurrency = defaultCurrency;
        }

        const nextCloseDate =
          input.expected_close_date !== undefined
            ? input.expected_close_date
            : handoff.expected_close_date;
        const nextConfidence =
          input.confidence !== undefined ? input.confidence : handoff.confidence;

        const pushed =
          Boolean(handoff.expected_close_date) &&
          Boolean(nextCloseDate) &&
          nextCloseDate! > handoff.expected_close_date!;
        const nextPushes = handoff.close_date_pushes + (pushed ? 1 : 0);

        if (handoff.expected_value !== nextValue) {
          historyChanges.push({
            field: 'expected_value',
            previous: handoff.expected_value === null ? '' : String(handoff.expected_value),
            next: nextValue === null ? '' : String(nextValue),
          });
        }
        if ((handoff.expected_currency ?? '') !== (nextCurrency ?? '')) {
          historyChanges.push({
            field: 'expected_currency',
            previous: handoff.expected_currency ?? '',
            next: nextCurrency ?? '',
          });
        }
        if ((handoff.expected_close_date ?? '') !== (nextCloseDate ?? '')) {
          historyChanges.push({
            field: 'expected_close_date',
            previous: handoff.expected_close_date ?? '',
            next: nextCloseDate ?? '',
          });
        }
        if ((handoff.confidence ?? '') !== (nextConfidence ?? '')) {
          historyChanges.push({
            field: 'confidence',
            previous: handoff.confidence ?? '',
            next: nextConfidence ?? '',
          });
        }

        if (historyChanges.length > 0) {
          db.prepare(
            `UPDATE sales_handoffs
             SET expected_value = ?,
                 expected_currency = ?,
                 expected_close_date = ?,
                 confidence = ?,
                 close_date_pushes = ?,
                 updated_at = ?
             WHERE project_id = ? AND lead_id = ?`,
          ).run(
            nextValue,
            nextCurrency,
            nextCloseDate,
            nextConfidence,
            nextPushes,
            stamp,
            project.id,
            lead.id,
          );
        }
      }

      if (hasNextStep) {
        const nextStepText = (input.next_step ?? '').trim();
        if ((lead.next_step_text ?? '') !== nextStepText) {
          db.prepare(
            'UPDATE leads SET next_step_text = ?, next_step_at = ? WHERE id = ? AND project_id = ?',
          ).run(nextStepText, stamp, lead.id, project.id);
          historyChanges.push({
            field: 'next_step',
            previous: lead.next_step_text ?? '',
            next: nextStepText,
          });
        }
      }

      if (historyChanges.length > 0) {
        recordDealHistory(db, project.id, lead.id, historyChanges, stamp, req.user.name);
        audit(
          db,
          project.id,
          req.user.name,
          'sales.deal_fields_updated',
          `${lead.name}: ${historyChanges.map((c) => c.field).join(', ')}`,
        );
      }

      return readLeadDealFields(db, project.id, lead.id);
    })();

    res.json(updated);
  });

  app.patch('/api/projects/:projectId/leads/:leadId/next-step', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const input = nextStepPatchSchema.parse(req.body ?? {});

    const result: NextStepResponse = db.transaction(() => {
      const lead = db
        .prepare(
          'SELECT id, name, assigned_to, archived_at, next_step_text, next_step_at FROM leads WHERE id = ? AND project_id = ?',
        )
        .get(leadId, project.id) as
        | {
            id: number;
            name: string;
            assigned_to: number | null;
            archived_at: string | null;
            next_step_text: string;
            next_step_at: string | null;
          }
        | undefined;
      if (!lead) throw new HttpError(404, 'Lead not found in this project.');
      if (lead.archived_at) throw new HttpError(409, 'This company is archived.');

      if (req.user.role === 'researcher' && lead.assigned_to !== req.user.id) {
        throw new HttpError(403, 'Only the owner, Sales or a Manager can update the next step.');
      }

      const nextStepText = (input.next_step ?? '').trim();
      const stamp = nowIso();
      let nextStepAt = lead.next_step_at ?? null;

      if ((lead.next_step_text ?? '') !== nextStepText) {
        nextStepAt = stamp;
        db.prepare(
          'UPDATE leads SET next_step_text = ?, next_step_at = ? WHERE id = ? AND project_id = ?',
        ).run(nextStepText, stamp, lead.id, project.id);
        recordDealHistory(
          db,
          project.id,
          lead.id,
          [{ field: 'next_step', previous: lead.next_step_text ?? '', next: nextStepText }],
          stamp,
          req.user.name,
        );
        audit(db, project.id, req.user.name, 'lead.next_step_updated', lead.name);
      }

      return {
        lead_id: lead.id,
        next_step: nextStepText,
        next_step_at: nextStepAt,
        history: readDealFieldHistory(db, project.id, lead.id, ['next_step']),
      };
    })();

    res.json(result);
  });
}
