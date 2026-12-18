import type { Express } from 'express';
import { z } from 'zod';
import { audit, type DB } from './database';
import {
  changeSchema,
  legacyPatch,
  listOpportunities,
  monotonicIso,
  peopleForDeals,
  recordDealHistory,
  saveOpportunity,
  type DealList,
} from './opportunities';
import { stageSql } from './stages';
import { HttpError, positiveId } from './validation';
import {
  dealConfidenceWeightTenths,
  dealTrackedFields,
  type DealConfidence,
  type DealFieldChange,
  type SalesNextStepResponse,
} from '../shared/deal-fields';
import type { Money } from '../shared/revenue';
import { DEFAULT_DEAL_CURRENCIES } from '../shared/sales';
import type { Project, User } from '../shared/types';

/**
 * Forecast contract (W1-D):
 * - Expected value is a monthly recurring amount in one currency, the same unit as `deals.monthly_value`.
 * - Counted: open opportunities not Won, Lost, Later, archived or deleted. Reopened deals count again.
 * - Weighted: likely 0.7, possible 0.4, long shot 0.1. No confidence: counted in the unweighted
 *   total and shown as "no confidence", not in the weighted total. No close date: shown as
 *   "no date", not in any month.
 * - Weighting is summed with full precision (exact integer tenths) and rounded to whole units per
 *   currency at the end.
 * - A "push" is each change of the close date to a later date than the value before it.
 * - Months use the workspace time zone. Targets are per project, month (`YYYY-MM`) and currency.
 * - Won/lost reason reports count current outcomes by deal close date.
 */

type GetProject = (db: DB, id: number, user: User) => Project;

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

function maxTimestamp(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a >= b ? a : b;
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
 * - Open opportunities not Won, Lost, Later, Not a fit, archived or deleted (reopened deals count again).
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
       FROM opportunities h
       LEFT JOIN sales_handoffs sh ON sh.project_id=h.project_id AND sh.lead_id=h.lead_id
       JOIN leads l ON l.id = h.lead_id AND l.project_id = h.project_id
       WHERE h.project_id = ?
         AND h.stage='OPEN' AND l.archived_at IS NULL
         AND h.expected_value IS NOT NULL
         AND h.expected_value > 0
         AND (${stageSql}) <> 'NOT_A_FIT'
         AND NOT ((${stageSql}) = 'LATER' AND sh.later_on IS NULL)
         AND (sh.later_on IS NULL OR sh.later_on <= ?)`,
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
      `SELECT id, deal_id, field, previous_value, new_value, changed_at, changed_by
       FROM deal_field_history
       WHERE project_id = ? AND lead_id = ? AND field IN (${placeholders})
       ORDER BY id DESC
       LIMIT 200`,
    )
    .all(projectId, leadId, ...fields) as DealFieldChange[];
}

export function readLeadDealFields(db: DB, projectId: number, leadId: number): DealList {
  const lead = db
    .prepare(
      `SELECT l.id,l.sales_next_step,l.sales_next_step_at,h.id AS handoff,h.owner_id,h.updated_at
 FROM leads l LEFT JOIN sales_handoffs h ON h.project_id=l.project_id AND h.lead_id=l.id
 WHERE l.project_id=? AND l.id=?`,
    )
    .get(projectId, leadId) as
    | {
        id: number;
        sales_next_step: string;
        sales_next_step_at: string | null;
        handoff: number | null;
        owner_id: number | null;
        updated_at: string | null;
      }
    | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');
  const opportunities = listOpportunities(db, projectId, leadId);
  const first = opportunities[0];
  return {
    lead_id: leadId,
    has_handoff: !!lead.handoff,
    owner_id: lead.owner_id,
    opportunities,
    sales_people: peopleForDeals(db, projectId),
    expected_value: first?.expected_value ?? null,
    expected_currency: first?.expected_currency ?? null,
    expected_close_date: first?.expected_close_date ?? null,
    confidence: first?.confidence ?? null,
    close_date_pushes: first?.close_date_pushes ?? 0,
    sales_next_step: lead.sales_next_step,
    sales_next_step_at: lead.sales_next_step_at,
    updated_at: maxTimestamp(first?.updated_at ?? lead.updated_at, lead.sales_next_step_at),
    history: readDealFieldHistory(db, projectId, leadId),
  };
}

export function installDealFields(
  app: Express,
  db: DB,
  getProject: GetProject,
  clock: () => number = Date.now,
) {
  const url = '/api/projects/:projectId/leads/:leadId/deal-fields';
  app.get(url, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(readLeadDealFields(db, project.id, positiveId(req.params.leadId)));
  });
  app.patch(url, (req, res) => {
    const { id: project } = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = positiveId(req.params.leadId);
    const user = req.user;
    const result = db
      .transaction(() => {
        const row = db
          .prepare('SELECT archived_at,assigned_to FROM leads WHERE project_id=? AND id=?')
          .get(project, lead) as
          { archived_at: string | null; assigned_to: number | null } | undefined;
        if (!row) throw new HttpError(404, 'Lead not found in this project.');
        if (row.archived_at) throw new HttpError(409, 'This company is archived.');
        const list = readLeadDealFields(db, project, lead);
        if (req.body?.action !== undefined) {
          saveOpportunity(db, project, list, changeSchema.parse(req.body), user, clock());
        } else {
          // Original inline editor. The commercial company step remains editable before hand-off.
          const { updated_at, sales_next_step, ...fields } = legacyPatch.parse(req.body ?? {});
          const hasForecast = Object.keys(fields).length > 0;
          const first = list.opportunities[0];
          if (user.role === 'researcher' && (hasForecast || row.assigned_to !== user.id))
            throw new HttpError(403, 'Only the owner can change this field.');
          if ((updated_at ?? null) !== list.updated_at)
            throw new HttpError(409, 'Someone else changed this. Refresh first.');
          const stamp = monotonicIso(clock(), list.updated_at);
          const step = sales_next_step ?? '';
          const changeStep = sales_next_step !== undefined && step !== list.sales_next_step;
          const withStep =
            changeStep &&
            list.opportunities.length <= 1 &&
            (!first || first.sales_next_step === list.sales_next_step) &&
            user.role !== 'researcher' &&
            first?.stage !== 'WON' &&
            first?.stage !== 'LOST';
          if (hasForecast || (withStep && first)) {
            const data = { ...fields, ...(withStep ? { sales_next_step: step } : {}) };
            saveOpportunity(
              db,
              project,
              list,
              first
                ? { action: 'edit', deal_id: first.id, updated_at: first.updated_at, ...data }
                : { action: 'create', name: 'First deal', ...data },
              user,
              Date.parse(stamp),
            );
          }
          if (changeStep) {
            db.prepare(
              'UPDATE leads SET sales_next_step=?,sales_next_step_at=? WHERE project_id=? AND id=?',
            ).run(step, stamp, project, lead);
            if (!(withStep && (hasForecast || first)))
              recordDealHistory(
                db,
                project,
                lead,
                null,
                [{ field: 'sales_next_step', previous: list.sales_next_step, next: step }],
                stamp,
                user,
              );
            audit(db, project, user.name, 'lead.sales_next_step_updated', `Company #${lead}`);
          }
        }
        return readLeadDealFields(db, project, lead);
      })
      .immediate();
    res.json(result);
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
            null,
            [
              {
                field: 'sales_next_step',
                previous: lead.sales_next_step ?? '',
                next: nextStepValue,
              },
            ],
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
