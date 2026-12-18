import type { Express } from 'express';
import { z } from 'zod';
import { audit, type DB } from './database';
import { readDealCurrencies } from './sales';
import { stageSql } from './stages';
import { calendarDay, HttpError, positiveId } from './validation';
import {
  dealConfidences,
  dealConfidenceWeightTenths,
  dealTrackedFields,
  type DealConfidence,
  type DealFieldChange,
  type LeadDealFields,
  type SalesNextStepResponse,
} from '../shared/deal-fields';
import type { Money } from '../shared/revenue';
import { DEFAULT_DEAL_CURRENCIES } from '../shared/sales';
import type { Project, User } from '../shared/types';

/**
 * Forecast contract (W1-D):
 * - Expected value is a monthly recurring amount in one currency, the same unit as `deals.monthly_value`.
 * - Counted: open hand-offs not Won, Lost, Later, archived or deleted. Reopened deals count again.
 * - Weighted: likely 0.7, possible 0.4, long shot 0.1. No confidence: counted in the unweighted
 *   total and shown as "no confidence", not in the weighted total. No close date: shown as
 *   "no date", not in any month.
 * - Weighting is summed with full precision (exact integer tenths) and rounded to whole units per
 *   currency at the end.
 * - A "push" is each change of the close date to a later date than the value before it.
 * - Months use the workspace time zone. Targets are per project, month (`YYYY-MM`) and currency.
 * - Won/lost reason reports count current outcomes by their outcome date (`lead_status_events`).
 *
 * Wave 4 multi-deal migration plan:
 * - All open forecast fields (`expected_value`, `expected_currency`, `expected_close_date`,
 *   `confidence`, `close_date_pushes`) and forecast math live here in one place.
 * - Today they are stored on the single `sales_handoffs` row per company (`leads.sales_next_step`
 *   holds the company-level commercial next step).
 * - In Wave 4 (several deals per customer), forecast columns move onto per-deal rows (a new
 *   `deals.id` or `opportunities` table) and `deal_field_history` adds `deal_id`; callers keep
 *   using this module's forecast helpers and contract unchanged.
 */

type GetProject = (db: DB, id: number, user: User) => Project;

const dealFieldsPatchSchema = z
  .object({
    expected_value: z.number().nullable().optional(),
    expected_currency: z.string().trim().max(10).nullable().optional(),
    expected_close_date: calendarDay.nullable().optional(),
    confidence: z.enum(dealConfidences).nullable().optional(),
    sales_next_step: z
      .string()
      .trim()
      .max(200, 'Keep the next step to 200 characters or fewer.')
      .nullable()
      .optional(),
    updated_at: z.string().nullable().optional(),
  })
  .strict();

const salesNextStepPatchSchema = z
  .object({
    sales_next_step: z
      .string()
      .trim()
      .max(200, 'Keep the next step to 200 characters or fewer.')
      .nullable(),
    updated_at: z.string().nullable().optional(),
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

function maxTimestamp(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a >= b ? a : b;
}

/** Ensures updated_at strictly advances even when two sequential writes happen in the same millisecond. */
function monotonicIso(clockMs: number, previous: string | null): string {
  const candidate = new Date(clockMs).toISOString();
  if (!previous || candidate > previous) return candidate;
  const prevMs = Date.parse(previous);
  return new Date((Number.isFinite(prevMs) ? prevMs : clockMs) + 1).toISOString();
}

function parseCurrencyOrder(rawJson: string | null | undefined): string[] {
  if (!rawJson) return [...DEFAULT_DEAL_CURRENCIES];
  try {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed)) {
      const cleaned = [
        ...new Set(
          parsed
            .filter((item): item is string => typeof item === 'string')
            .map((c) => c.trim().toUpperCase())
            .filter((c) => /^[A-Z]{3}$/.test(c)),
        ),
      ];
      if (cleaned.length) return cleaned;
    }
  } catch {
    // Fall back to default currency order.
  }
  return [...DEFAULT_DEAL_CURRENCIES];
}

function mapToMoneyList(totals: Map<string, number>, currencyOrder: readonly string[]): Money[] {
  const rank = new Map<string, number>();
  currencyOrder.forEach((code, idx) => rank.set(code, idx));
  return [...totals.entries()]
    .filter(([, amount]) => amount > 0)
    .sort(([a], [b]) => {
      const ra = rank.get(a) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb || a.localeCompare(b);
    })
    .map(([currency, amount]) => ({ currency, amount }));
}

export interface ExpectedRevenueForecast {
  weighted: Money[];
  unweighted: Money[];
  no_confidence: Money[];
  no_confidence_count: number;
  no_date: Money[];
  no_date_count: number;
}

/**
 * Computes monthly expected revenue per the forecast contract in ONE SQL query:
 * - Open hand-offs not Won, Lost, Later, Not a fit, archived or deleted (reopened deals count again).
 * - Deals with close date in `[monthStart, monthEnd]` feed `weighted` (summed in exact tenths,
 *   rounded to whole units per currency at the end), `unweighted`, and `no_confidence`.
 * - Open deals with no close date feed `no_date` and are never included in any month.
 */
export function expectedRevenueForMonth(
  db: DB,
  projectId: number,
  monthStart: string,
  monthEnd: string,
  today?: string,
): ExpectedRevenueForecast {
  const todayDay = today ?? monthStart;
  const rows = db
    .prepare(
      `SELECT h.expected_value,
              h.expected_currency,
              h.expected_close_date,
              h.confidence,
              (SELECT value FROM settings WHERE key = 'deal_currencies') AS currencies_json
       FROM sales_handoffs h
       JOIN leads l ON l.id = h.lead_id AND l.project_id = h.project_id
       WHERE h.project_id = ?
         AND l.archived_at IS NULL
         AND h.expected_value IS NOT NULL
         AND h.expected_value > 0
         AND (${stageSql}) NOT IN ('WON', 'LOST', 'NOT_A_FIT')
         AND NOT ((${stageSql}) = 'LATER' AND h.later_on IS NULL)
         AND (h.later_on IS NULL OR h.later_on <= ?)`,
    )
    .all(projectId, todayDay) as Array<{
    expected_value: number;
    expected_currency: string | null;
    expected_close_date: string | null;
    confidence: DealConfidence | null;
    currencies_json: string | null;
  }>;

  const currencyOrder = parseCurrencyOrder(rows[0]?.currencies_json);
  const defaultCurrency = currencyOrder[0] || 'USD';
  const weightedTenths = new Map<string, number>();
  const unweightedRaw = new Map<string, number>();
  const noConfidenceRaw = new Map<string, number>();
  const noDateRaw = new Map<string, number>();
  let noConfidenceCount = 0;
  let noDateCount = 0;

  for (const row of rows) {
    const code = (row.expected_currency?.trim() || defaultCurrency).toUpperCase();
    if (!row.expected_close_date) {
      noDateRaw.set(code, (noDateRaw.get(code) ?? 0) + row.expected_value);
      noDateCount += 1;
      continue;
    }
    if (row.expected_close_date < monthStart || row.expected_close_date > monthEnd) {
      continue;
    }
    unweightedRaw.set(code, (unweightedRaw.get(code) ?? 0) + row.expected_value);
    if (row.confidence && Object.hasOwn(dealConfidenceWeightTenths, row.confidence)) {
      const tenths = dealConfidenceWeightTenths[row.confidence];
      weightedTenths.set(code, (weightedTenths.get(code) ?? 0) + row.expected_value * tenths);
    } else {
      noConfidenceRaw.set(code, (noConfidenceRaw.get(code) ?? 0) + row.expected_value);
      noConfidenceCount += 1;
    }
  }

  const weightedRounded = new Map<string, number>();
  for (const [code, tenths] of weightedTenths.entries()) {
    const rounded = Math.round(tenths / 10);
    if (rounded > 0) weightedRounded.set(code, rounded);
  }

  return {
    weighted: mapToMoneyList(weightedRounded, currencyOrder),
    unweighted: mapToMoneyList(unweightedRaw, currencyOrder),
    no_confidence: mapToMoneyList(noConfidenceRaw, currencyOrder),
    no_confidence_count: noConfidenceCount,
    no_date: mapToMoneyList(noDateRaw, currencyOrder),
    no_date_count: noDateCount,
  };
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
       FROM deal_field_history
       WHERE project_id = ? AND lead_id = ? AND field IN (${placeholders})
       ORDER BY id DESC
       LIMIT 200`,
    )
    .all(projectId, leadId, ...fields) as DealFieldChange[];
}

export function readLeadDealFields(db: DB, projectId: number, leadId: number): LeadDealFields {
  const lead = db
    .prepare('SELECT id, sales_next_step, sales_next_step_at FROM leads WHERE id = ? AND project_id = ?')
    .get(leadId, projectId) as
    | { id: number; sales_next_step: string; sales_next_step_at: string | null }
    | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');

  const handoff = db
    .prepare(
      `SELECT expected_value, expected_currency, expected_close_date, confidence, close_date_pushes, updated_at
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
        updated_at: string | null;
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
    sales_next_step: lead.sales_next_step ?? '',
    sales_next_step_at: lead.sales_next_step_at ?? null,
    updated_at: maxTimestamp(handoff?.updated_at ?? null, lead.sales_next_step_at ?? null),
    history: readDealFieldHistory(db, projectId, leadId),
  };
}

function recordDealHistory(
  db: DB,
  projectId: number,
  leadId: number,
  changes: Array<{ field: string; previous: string; next: string }>,
  stamp: string,
  user: Pick<User, 'id' | 'name'>,
) {
  if (!changes.length) return;
  const insert = db.prepare(
    `INSERT INTO deal_field_history
      (project_id, lead_id, field, previous_value, new_value, changed_by_id, changed_by, changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const change of changes) {
    if (change.previous === change.next) continue;
    insert.run(projectId, leadId, change.field, change.previous, change.next, user.id, user.name, stamp);
  }
}

export function installDealFields(
  app: Express,
  db: DB,
  getProject: GetProject,
  clock: () => number = Date.now,
) {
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
    const hasSalesNextStep = input.sales_next_step !== undefined;

    if (hasDealField && req.user.role === 'researcher') {
      throw new HttpError(403, 'Only Sales or a Manager can edit open deal fields.');
    }

    const updated = db
      .transaction(() => {
        const lead = db
          .prepare(
            'SELECT id, name, assigned_to, archived_at, sales_next_step, sales_next_step_at FROM leads WHERE id = ? AND project_id = ?',
          )
          .get(leadId, project.id) as
          | {
              id: number;
              name: string;
              assigned_to: number | null;
              archived_at: string | null;
              sales_next_step: string;
              sales_next_step_at: string | null;
            }
          | undefined;
        if (!lead) throw new HttpError(404, 'Lead not found in this project.');
        if (lead.archived_at) throw new HttpError(409, 'This company is archived.');

        if (hasSalesNextStep && req.user.role === 'researcher' && lead.assigned_to !== req.user.id) {
          throw new HttpError(403, 'Only the owner, Sales or a Manager can update the next step.');
        }

        const handoff = db
          .prepare(
            `SELECT id, expected_value, expected_currency, expected_close_date, confidence, close_date_pushes, updated_at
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
              updated_at: string | null;
            }
          | undefined;

        if (hasDealField && !handoff) {
          throw new HttpError(409, 'Give this company to Sales first.');
        }

        const currentUpdatedAt = maxTimestamp(handoff?.updated_at ?? null, lead.sales_next_step_at ?? null);
        const expectedUpdatedAt = input.updated_at ?? null;
        if (currentUpdatedAt !== expectedUpdatedAt) {
          throw new HttpError(409, 'Someone else changed this. Refresh first.');
        }

        const stamp = monotonicIso(clock(), currentUpdatedAt);
        const historyChanges: Array<{ field: string; previous: string; next: string }> = [];

        if (hasDealField && handoff) {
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

        if (hasSalesNextStep) {
          const nextStepValue = (input.sales_next_step ?? '').trim();
          if ((lead.sales_next_step ?? '') !== nextStepValue) {
            // Commercial next step never alters qualification revision, review, score or decision.
            db.prepare(
              'UPDATE leads SET sales_next_step = ?, sales_next_step_at = ? WHERE id = ? AND project_id = ?',
            ).run(nextStepValue, stamp, lead.id, project.id);
            historyChanges.push({
              field: 'sales_next_step',
              previous: lead.sales_next_step ?? '',
              next: nextStepValue,
            });
          }
        }

        if (historyChanges.length > 0) {
          recordDealHistory(db, project.id, lead.id, historyChanges, stamp, req.user);
          audit(
            db,
            project.id,
            req.user.name,
            'sales.deal_fields_updated',
            `${lead.name}: ${historyChanges.map((c) => c.field).join(', ')}`,
          );
        }

        return readLeadDealFields(db, project.id, lead.id);
      })
      .immediate();

    res.json(updated);
  });

  app.patch('/api/projects/:projectId/leads/:leadId/sales-next-step', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const result = setNextStep(project, req.user, leadId, req.body);
    res.json(result);
  });

  function setNextStep(project: Project, user: User, leadId: number, body: unknown) {
    const input = salesNextStepPatchSchema.parse(body ?? {});

    const result: SalesNextStepResponse = db
      .transaction(() => {
        const lead = db
          .prepare(
            'SELECT id, name, assigned_to, archived_at, sales_next_step, sales_next_step_at FROM leads WHERE id = ? AND project_id = ?',
          )
          .get(leadId, project.id) as
          | {
              id: number;
              name: string;
              assigned_to: number | null;
              archived_at: string | null;
              sales_next_step: string;
              sales_next_step_at: string | null;
            }
          | undefined;
        if (!lead) throw new HttpError(404, 'Lead not found in this project.');
        if (lead.archived_at) throw new HttpError(409, 'This company is archived.');

        if (user.role === 'researcher' && lead.assigned_to !== user.id) {
          throw new HttpError(403, 'Only the owner, Sales or a Manager can update the next step.');
        }

        const currentUpdatedAt = lead.sales_next_step_at ?? null;
        const expectedUpdatedAt = input.updated_at ?? null;
        if (currentUpdatedAt !== expectedUpdatedAt) {
          throw new HttpError(409, 'Someone else changed this. Refresh first.');
        }

        const nextStepValue = (input.sales_next_step ?? '').trim();
        let nextStepAt = currentUpdatedAt;

        if ((lead.sales_next_step ?? '') !== nextStepValue) {
          const stamp = monotonicIso(clock(), currentUpdatedAt);
          nextStepAt = stamp;
          // Commercial next step never alters qualification revision, review, score or decision.
          db.prepare(
            'UPDATE leads SET sales_next_step = ?, sales_next_step_at = ? WHERE id = ? AND project_id = ?',
          ).run(nextStepValue, stamp, lead.id, project.id);
          recordDealHistory(
            db,
            project.id,
            lead.id,
            [{ field: 'sales_next_step', previous: lead.sales_next_step ?? '', next: nextStepValue }],
            stamp,
            user,
          );
          audit(db, project.id, user.name, 'lead.sales_next_step_updated', lead.name);
        }

        return {
          lead_id: lead.id,
          sales_next_step: nextStepValue,
          sales_next_step_at: nextStepAt,
          updated_at: nextStepAt,
          history: readDealFieldHistory(db, project.id, lead.id, ['sales_next_step']),
        };
      })
      .immediate();
    return result;
  }
  return { setNextStep };
}
