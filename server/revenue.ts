import type { Express } from 'express';
import type { DB } from './database';
import { readDealCurrencies } from './sales';
import { stageSql } from './stages';
import { calendarDay, HttpError, positiveId } from './validation';
import { dealConfidenceWeights, type DealConfidence } from '../shared/deal-fields';
import { dayStartIsoInTimeZone, type ParsedTimeZone } from '../shared/lead-filters';
import type {
  Money,
  RevenueDealRow,
  RevenueDealsResponse,
  RevenueSummary,
} from '../shared/revenue';
import { DEFAULT_DEAL_CURRENCIES, type DealOutcome } from '../shared/sales';
import type { Project, User } from '../shared/types';

type GetProject = (db: DB, id: number, user: User) => Project;

const MAX_RANGE_DAYS = 370;
const DEFAULT_DEALS_LIMIT = 200;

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

function addAmount(map: Map<string, number>, currency: string, amount: number) {
  if (amount <= 0) return;
  const code = currency.trim().toUpperCase();
  map.set(code, (map.get(code) ?? 0) + amount);
}

/**
 * Computes monthly revenue added and lost per currency for deals whose latest move into their
 * outcome stage fell within `[fromIso, toIso)` and whose company is still in that stage.
 * Archived companies are included. Currencies are never combined.
 */
export function revenueBetween(
  db: DB,
  projectId: number,
  fromIso: string,
  toIso: string,
): RevenueSummary {
  const rows = db
    .prepare(
      `SELECT d.currency, d.outcome,
              COUNT(*) AS deals,
              COALESCE(SUM(d.monthly_value), 0) AS monthly_value,
              COALESCE(SUM(d.setup_fee), 0) AS setup_fee,
              SUM(CASE WHEN d.monthly_value IS NULL THEN 1 ELSE 0 END) AS without_value
       FROM deals d
       JOIN lead_status_events e
         ON e.id = (
           SELECT MAX(s.id) FROM lead_status_events s
           WHERE s.project_id = d.project_id AND s.lead_id = d.lead_id AND s.to_status = d.outcome
         )
       WHERE d.project_id = ?
         AND julianday(e.created_at) >= julianday(?)
         AND julianday(e.created_at) < julianday(?)
         AND (
           SELECT s2.to_status FROM lead_status_events s2
           WHERE s2.project_id = d.project_id AND s2.lead_id = d.lead_id
           ORDER BY s2.id DESC LIMIT 1
         ) = d.outcome
       GROUP BY d.currency, d.outcome`,
    )
    .all(projectId, fromIso, toIso) as Array<{
    currency: string;
    outcome: string;
    deals: number;
    monthly_value: number;
    setup_fee: number;
    without_value: number;
  }>;

  const added = new Map<string, number>();
  const lost = new Map<string, number>();
  let lostWithoutValue = 0;

  for (const row of rows) {
    if (row.outcome === 'WON') {
      addAmount(added, row.currency, row.monthly_value);
    } else if (row.outcome === 'LOST') {
      addAmount(lost, row.currency, row.monthly_value);
      lostWithoutValue += row.without_value;
    }
  }

  const order = readDealCurrencies(db);
  return {
    revenue_added: mapToMoneyList(added, order),
    revenue_lost: mapToMoneyList(lost, order),
    lost_without_value: lostWithoutValue,
  };
}

/**
 * Current recurring monthly revenue across all companies currently in stage `WON`, per currency.
 * Archived companies are included. Currencies are never combined.
 */
export function recurringNow(db: DB, projectId: number): Money[] {
  const rows = db
    .prepare(
      `SELECT d.currency,
              COALESCE(SUM(d.monthly_value), 0) AS monthly_value
       FROM deals d
       WHERE d.project_id = ?
         AND d.outcome = 'WON'
         AND d.monthly_value IS NOT NULL
         AND (
           SELECT s2.to_status FROM lead_status_events s2
           WHERE s2.project_id = d.project_id AND s2.lead_id = d.lead_id
           ORDER BY s2.id DESC LIMIT 1
         ) = 'WON'
       GROUP BY d.currency`,
    )
    .all(projectId) as Array<{ currency: string; monthly_value: number }>;

  const totals = new Map<string, number>();
  for (const row of rows) addAmount(totals, row.currency, row.monthly_value);
  return mapToMoneyList(totals, readDealCurrencies(db));
}

/**
 * Lists the individual deals behind a scorecard revenue figure in `[fromIso, toIso)`.
 */
export function dealsBetween(
  db: DB,
  projectId: number,
  fromIso: string,
  toIso: string,
  outcome: DealOutcome,
  limit = DEFAULT_DEALS_LIMIT,
): RevenueDealRow[] {
  const safeLimit = Math.max(1, Math.min(DEFAULT_DEALS_LIMIT, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT d.lead_id,
              l.name,
              d.plan,
              d.monthly_value,
              d.setup_fee,
              d.currency,
              d.lost_reason,
              d.reason_code,
              d.competitor_name,
              l.archived_at,
              e.created_at AS closed_at
       FROM deals d
       JOIN leads l ON l.id = d.lead_id AND l.project_id = d.project_id
       JOIN lead_status_events e
         ON e.id = (
           SELECT MAX(s.id) FROM lead_status_events s
           WHERE s.project_id = d.project_id AND s.lead_id = d.lead_id AND s.to_status = d.outcome
         )
       WHERE d.project_id = ?
         AND d.outcome = ?
         AND julianday(e.created_at) >= julianday(?)
         AND julianday(e.created_at) < julianday(?)
         AND (
           SELECT s2.to_status FROM lead_status_events s2
           WHERE s2.project_id = d.project_id AND s2.lead_id = d.lead_id
           ORDER BY s2.id DESC LIMIT 1
         ) = d.outcome
       ORDER BY julianday(e.created_at) DESC, d.lead_id DESC
       LIMIT ?`,
    )
    .all(projectId, outcome, fromIso, toIso, safeLimit) as Array<{
    lead_id: number;
    name: string;
    plan: string;
    monthly_value: number | null;
    setup_fee: number | null;
    currency: string;
    lost_reason: string;
    reason_code: string | null;
    competitor_name: string;
    archived_at: string | null;
    closed_at: string;
  }>;

  return rows.map((row) => ({
    lead_id: row.lead_id,
    name: row.name,
    plan: row.plan,
    monthly_value: row.monthly_value ?? null,
    setup_fee: row.setup_fee ?? null,
    currency: row.currency.trim().toUpperCase(),
    closed_at: row.closed_at,
    lost_reason: row.lost_reason,
    reason_code: row.reason_code ?? null,
    competitor_name: row.competitor_name ?? '',
    archived: row.archived_at !== null,
  }));
}

/**
 * Computes per-week revenue, month revenue, and `recurring_now` for the scorecard in ONE SQL
 * query (one `db.prepare`, one execution), never one query per week.
 */
export function scorecardRevenue(
  db: DB,
  projectId: number,
  weekWindows: ReadonlyArray<{ fromIso: string; toIso: string }>,
  monthWindow: { fromIso: string; toIso: string },
): {
  weeks: RevenueSummary[];
  month: RevenueSummary;
  recurring_now: Money[];
} {
  const rows = db
    .prepare(
      `SELECT d.currency,
              d.outcome,
              d.monthly_value,
              e.created_at AS closed_at,
              (SELECT value FROM settings WHERE key = 'deal_currencies') AS currencies_json
       FROM deals d
       JOIN lead_status_events e
         ON e.id = (
           SELECT MAX(s.id) FROM lead_status_events s
           WHERE s.project_id = d.project_id AND s.lead_id = d.lead_id AND s.to_status = d.outcome
         )
       WHERE d.project_id = ?
         AND d.outcome IN ('WON', 'LOST')
         AND (
           SELECT s2.to_status FROM lead_status_events s2
           WHERE s2.project_id = d.project_id AND s2.lead_id = d.lead_id
           ORDER BY s2.id DESC LIMIT 1
         ) = d.outcome`,
    )
    .all(projectId) as Array<{
    currency: string;
    outcome: DealOutcome;
    monthly_value: number | null;
    closed_at: string;
    currencies_json: string | null;
  }>;

  const currencyOrder = parseCurrencyOrder(rows[0]?.currencies_json);

  const weekBuckets = weekWindows.map((win) => ({
    fromMs: Date.parse(win.fromIso),
    toMs: Date.parse(win.toIso),
    added: new Map<string, number>(),
    lost: new Map<string, number>(),
    lostWithoutValue: 0,
  }));
  const monthFromMs = Date.parse(monthWindow.fromIso);
  const monthToMs = Date.parse(monthWindow.toIso);
  const monthAdded = new Map<string, number>();
  const monthLost = new Map<string, number>();
  let monthLostWithoutValue = 0;
  const recurring = new Map<string, number>();

  for (const row of rows) {
    const val = row.monthly_value;
    if (row.outcome === 'WON' && val !== null) {
      addAmount(recurring, row.currency, val);
    }

    const closedMs = Date.parse(row.closed_at);
    if (!Number.isFinite(closedMs)) continue;

    if (closedMs >= monthFromMs && closedMs < monthToMs) {
      if (row.outcome === 'WON') {
        if (val !== null) addAmount(monthAdded, row.currency, val);
      } else if (val === null) {
        monthLostWithoutValue += 1;
      } else {
        addAmount(monthLost, row.currency, val);
      }
    }

    for (const bucket of weekBuckets) {
      if (closedMs >= bucket.fromMs && closedMs < bucket.toMs) {
        if (row.outcome === 'WON') {
          if (val !== null) addAmount(bucket.added, row.currency, val);
        } else if (val === null) {
          bucket.lostWithoutValue += 1;
        } else {
          addAmount(bucket.lost, row.currency, val);
        }
        break;
      }
    }
  }

  return {
    weeks: weekBuckets.map((b) => ({
      revenue_added: mapToMoneyList(b.added, currencyOrder),
      revenue_lost: mapToMoneyList(b.lost, currencyOrder),
      lost_without_value: b.lostWithoutValue,
    })),
    month: {
      revenue_added: mapToMoneyList(monthAdded, currencyOrder),
      revenue_lost: mapToMoneyList(monthLost, currencyOrder),
      lost_without_value: monthLostWithoutValue,
    },
    recurring_now: mapToMoneyList(recurring, currencyOrder),
  };
}

/**
 * Computes weighted (`likely` 0.7, `possible` 0.4, `long_shot` 0.1) and unweighted expected
 * revenue per currency for open Sales hand-offs with `expected_close_date` inside
 * `[monthStart, monthEnd]` (inclusive YYYY-MM-DD calendar days). Excludes archived leads and
 * settled stages (`WON`, `LOST`, `NOT_A_FIT`).
 */
export function expectedRevenueForMonth(
  db: DB,
  projectId: number,
  monthStart: string,
  monthEnd: string,
): { weighted: Money[]; unweighted: Money[] } {
  const rows = db
    .prepare(
      `SELECT h.expected_value,
              h.expected_currency,
              h.confidence,
              (SELECT value FROM settings WHERE key = 'deal_currencies') AS currencies_json
       FROM sales_handoffs h
       JOIN leads l ON l.id = h.lead_id AND l.project_id = h.project_id
       WHERE h.project_id = ?
         AND l.archived_at IS NULL
         AND h.expected_value IS NOT NULL
         AND h.expected_value > 0
         AND h.expected_close_date IS NOT NULL
         AND h.expected_close_date >= ?
         AND h.expected_close_date <= ?
         AND (${stageSql}) NOT IN ('WON', 'LOST', 'NOT_A_FIT')`,
    )
    .all(projectId, monthStart, monthEnd) as Array<{
    expected_value: number;
    expected_currency: string | null;
    confidence: DealConfidence | null;
    currencies_json: string | null;
  }>;

  const currencyOrder = parseCurrencyOrder(rows[0]?.currencies_json);
  const defaultCurrency = currencyOrder[0] || 'USD';
  const weightedRaw = new Map<string, number>();
  const unweightedRaw = new Map<string, number>();

  for (const row of rows) {
    const code = (row.expected_currency?.trim() || defaultCurrency).toUpperCase();
    unweightedRaw.set(code, (unweightedRaw.get(code) ?? 0) + row.expected_value);
    const weight =
      row.confidence && Object.hasOwn(dealConfidenceWeights, row.confidence)
        ? dealConfidenceWeights[row.confidence]
        : 0;
    if (weight > 0) {
      weightedRaw.set(code, (weightedRaw.get(code) ?? 0) + row.expected_value * weight);
    }
  }

  const weightedRounded = new Map<string, number>();
  for (const [code, sum] of weightedRaw.entries()) {
    const rounded = Math.round(sum);
    if (rounded > 0) weightedRounded.set(code, rounded);
  }

  return {
    weighted: mapToMoneyList(weightedRounded, currencyOrder),
    unweighted: mapToMoneyList(unweightedRaw, currencyOrder),
  };
}

function parseSingleParam(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, `Invalid ${name} parameter.`);
  return value;
}

export function installRevenueRoutes(
  app: Express,
  deps: {
    db: DB;
    getProject: GetProject;
    resolveTz: (db: DB, rawTz: string | undefined) => ParsedTimeZone;
  },
) {
  const { db, getProject, resolveTz } = deps;

  app.get('/api/projects/:projectId/revenue/deals', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const raw = req.query as Record<string, unknown>;

    const rawFrom = parseSingleParam(raw.from, 'from');
    const rawTo = parseSingleParam(raw.to, 'to');
    const rawOutcome = parseSingleParam(raw.outcome, 'outcome');
    const rawTz = parseSingleParam(raw.tz, 'tz');

    const parsedFrom = calendarDay.safeParse(rawFrom ?? '');
    if (!parsedFrom.success) throw new HttpError(400, 'Use a valid YYYY-MM-DD date for from.');
    const parsedTo = calendarDay.safeParse(rawTo ?? '');
    if (!parsedTo.success) throw new HttpError(400, 'Use a valid YYYY-MM-DD date for to.');

    const from = parsedFrom.data;
    const to = parsedTo.data;
    if (from > to) {
      throw new HttpError(400, 'The end date cannot be earlier than the start date.');
    }

    const [fy, fm, fd] = from.split('-').map(Number);
    const [ty, tm, td] = to.split('-').map(Number);
    const spanDays =
      Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000) + 1;
    if (spanDays > MAX_RANGE_DAYS) {
      throw new HttpError(400, `Choose a date range of ${MAX_RANGE_DAYS} days or fewer.`);
    }

    if (rawOutcome !== 'WON' && rawOutcome !== 'LOST') {
      throw new HttpError(400, 'outcome must be WON or LOST.');
    }
    const outcome: DealOutcome = rawOutcome;
    const tz = resolveTz(db, rawTz);

    const fromIso = dayStartIsoInTimeZone(fy, fm, fd, tz, 0);
    const toIso = dayStartIsoInTimeZone(ty, tm, td, tz, 1);

    const deals = dealsBetween(db, project.id, fromIso, toIso, outcome, DEFAULT_DEALS_LIMIT);
    const summary = revenueBetween(db, project.id, fromIso, toIso);
    const totals = outcome === 'WON' ? summary.revenue_added : summary.revenue_lost;

    const body: RevenueDealsResponse = { from, to, outcome, deals, totals };
    res.json(body);
  });
}
