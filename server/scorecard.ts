import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { listActiveBrands } from './brand-schema';
import { audit, type DB } from './database';
import { savedWorkspaceZone } from './workspace-profile-schema';
import { tzSchema } from './lead-filters';
import { expectedRevenueForMonth } from './deal-fields';
import { installRevenueRoutes, scorecardRevenue } from './revenue';
import { readDealCurrencies, readWorkingHours } from './sales';
import { STAGES_LIVE_AT_META_KEY } from './stage-migration';
import { calendarDay, HttpError, positiveId } from './validation';
import { readChannels, readLanes } from './workspace-lists';
import {
  calendarDayInTimeZone,
  dayStartIsoInTimeZone,
  parseTimeZone,
  type ParsedTimeZone,
} from '../shared/lead-filters';
import type { Money, RevenueTargetsResponse } from '../shared/revenue';
import {
  DEFAULT_SCORECARD_TARGETS,
  FALLBACK_DIMENSION_KEYS,
  scorecardByValues,
  type ScorecardBy,
  type ScorecardCounts,
  type ScorecardResponse,
  type ScorecardRow,
  type ScorecardTargets,
  type ScorecardWeek,
} from '../shared/scorecard';
import type { Project, User } from '../shared/types';

export const SCORECARD_TARGETS_KEY = 'scorecard_targets';

type GetProject = (db: DB, id: number, user: User) => Project;

const countTargetSchema = z.number().int().min(0).max(100_000);
const rateTargetSchema = z.number().finite().min(0).max(100);

export const scorecardTargetsFullSchema = z
  .object({
    contacts: countTargetSchema,
    reply_rate: rateTargetSchema,
    positive: countTargetSchema,
    audits: countTargetSchema,
    calls_booked: countTargetSchema,
    proposals: countTargetSchema,
    wins: countTargetSchema,
    bounce_rate: rateTargetSchema,
  })
  .strict();

const scorecardTargetsPutSchema = z
  .object({
    contacts: countTargetSchema.optional(),
    reply_rate: rateTargetSchema.optional(),
    positive: countTargetSchema.optional(),
    audits: countTargetSchema.optional(),
    calls_booked: countTargetSchema.optional(),
    proposals: countTargetSchema.optional(),
    wins: countTargetSchema.optional(),
    bounce_rate: rateTargetSchema.optional(),
  })
  .strict();

export function readScorecardTargets(db: DB): ScorecardTargets {
  const row = db
    .prepare('SELECT value FROM settings WHERE key=?')
    .get(SCORECARD_TARGETS_KEY) as { value: string } | undefined;
  if (!row) return { ...DEFAULT_SCORECARD_TARGETS };
  try {
    const parsed = scorecardTargetsFullSchema.safeParse(JSON.parse(row.value));
    if (parsed.success) return parsed.data;
  } catch {
    // Fall back to defaults if unreadable.
  }
  return { ...DEFAULT_SCORECARD_TARGETS };
}

export function saveScorecardTargets(db: DB, raw: unknown, actor: string): ScorecardTargets {
  const patch = scorecardTargetsPutSchema.parse(raw);
  const current = readScorecardTargets(db);
  const next: ScorecardTargets = scorecardTargetsFullSchema.parse({ ...current, ...patch });
  db.transaction(() => {
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    ).run(SCORECARD_TARGETS_KEY, JSON.stringify(next));
    audit(
      db,
      null,
      actor,
      'settings.scorecard_targets',
      `Weekly targets updated (contacts=${next.contacts}, reply_rate=${next.reply_rate}%, positive=${next.positive}, bounce_rate=${next.bounce_rate}%)`,
    );
  })();
  return next;
}

const YEAR_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function parseMonthParam(raw: unknown): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (typeof raw !== 'string') throw new HttpError(400, 'Use a valid YYYY-MM month.');
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!YEAR_MONTH_RE.test(trimmed)) {
    throw new HttpError(400, 'Use a valid YYYY-MM month.');
  }
  return trimmed;
}

const projectRevenueTargetsPutSchema = z
  .object({
    month: z.string().trim().optional(),
    targets: z
      .array(
        z
          .object({
            currency: z.string().trim().min(1).max(10),
            amount: z.number(),
          })
          .strict(),
      )
      .max(20),
  })
  .strict();

export function readProjectRevenueTargets(db: DB, projectId: number, month: string): Money[] {
  const rows = db
    .prepare(
      `SELECT currency, monthly_target,
              (SELECT value FROM settings WHERE key = 'deal_currencies') AS currencies_json
       FROM project_revenue_targets
       WHERE project_id = ? AND month = ? AND monthly_target > 0`,
    )
    .all(projectId, month) as Array<{
    currency: string;
    monthly_target: number;
    currencies_json: string | null;
  }>;
  if (!rows.length) return [];
  let order: string[] = ['USD', 'AED', 'EUR', 'GBP'];
  if (rows[0]?.currencies_json) {
    try {
      const parsed = JSON.parse(rows[0].currencies_json);
      if (Array.isArray(parsed) && parsed.length) {
        order = parsed.map((c) => String(c).trim().toUpperCase());
      }
    } catch {
      // keep default order
    }
  }
  const rank = new Map<string, number>();
  order.forEach((code, idx) => rank.set(code, idx));
  return rows
    .map((r) => ({ currency: r.currency.trim().toUpperCase(), amount: r.monthly_target }))
    .sort((a, b) => {
      const ra = rank.get(a.currency) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.currency) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb || a.currency.localeCompare(b.currency);
    });
}

export function saveProjectRevenueTargets(
  db: DB,
  projectId: number,
  raw: unknown,
  actor: string,
  clock: () => number = Date.now,
): RevenueTargetsResponse {
  const parsed = projectRevenueTargetsPutSchema.parse(raw ?? {});
  const defaultTz = resolveScorecardTimeZone(db, undefined);
  const month =
    parseMonthParam(parsed.month) ?? calendarDayInTimeZone(clock(), defaultTz, 0).slice(0, 7);
  const currencies = readDealCurrencies(db);
  const seen = new Set<string>();
  const cleaned: Money[] = [];

  for (const item of parsed.targets) {
    const code = item.currency.trim().toUpperCase();
    if (!currencies.includes(code)) {
      throw new HttpError(400, `Choose a supported currency: ${currencies.join(', ')}.`);
    }
    if (seen.has(code)) {
      throw new HttpError(400, `Duplicate currency: ${code}.`);
    }
    seen.add(code);
    if (!Number.isSafeInteger(item.amount) || item.amount < 0 || item.amount > 10_000_000) {
      throw new HttpError(400, 'Monthly target must be a whole number from 0 to 10,000,000.');
    }
    if (item.amount > 0) {
      cleaned.push({ currency: code, amount: item.amount });
    }
  }

  const stamp = new Date(clock()).toISOString();
  db.transaction(() => {
    db.prepare('DELETE FROM project_revenue_targets WHERE project_id = ? AND month = ?').run(
      projectId,
      month,
    );
    const insert = db.prepare(
      `INSERT INTO project_revenue_targets (project_id, month, currency, monthly_target, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const item of cleaned) {
      insert.run(projectId, month, item.currency, item.amount, actor, stamp);
    }
    const summary = cleaned.length
      ? cleaned.map((c) => `${c.currency} ${c.amount}`).join(', ')
      : 'cleared';
    audit(
      db,
      projectId,
      actor,
      'scorecard.revenue_targets_updated',
      `Monthly revenue target (${month}): ${summary}`,
    );
  })();

  return {
    month,
    targets: readProjectRevenueTargets(db, projectId, month),
    currencies,
  };
}

/** Reads the stable cutoff timestamp after which stage events count as post-migration work. */
export function readStagesLiveSince(db: DB): string {
  const meta = db
    .prepare('SELECT value FROM meta WHERE key = ?')
    .get(STAGES_LIVE_AT_META_KEY) as { value: string } | undefined;
  if (meta?.value) return meta.value;
  // Fallback for databases migrated before stages_live_at was recorded.
  const mig = db
    .prepare("SELECT MAX(created_at) AS at FROM lead_status_events WHERE cause = 'migration'")
    .get() as { at: string | null } | undefined;
  return mig?.at ?? '';
}

interface DimensionSql {
  dim: string;
  brandJoin: string;
  fallback: string | null;
}

/** Fixed switch — dimension SQL is never built from user input. */
function dimensionSql(by: ScorecardBy): DimensionSql {
  switch (by) {
    case 'lane':
      return {
        dim: "COALESCE(NULLIF(l.lane, ''), 'No lane')",
        brandJoin: '',
        fallback: FALLBACK_DIMENSION_KEYS.lane,
      };
    case 'channel':
      return {
        dim: "COALESCE(NULLIF(l.channel, ''), 'Not set')",
        brandJoin: '',
        fallback: FALLBACK_DIMENSION_KEYS.channel,
      };
    case 'brand':
      return {
        dim: "COALESCE(b.name, 'No brand yet')",
        brandJoin: 'LEFT JOIN brands b ON b.id = l.brand_id',
        fallback: FALLBACK_DIMENSION_KEYS.brand,
      };
    case 'none':
      return {
        dim: "'All'",
        brandJoin: '',
        fallback: null,
      };
  }
}

function configuredKeys(db: DB, by: ScorecardBy): string[] {
  switch (by) {
    case 'lane':
      return readLanes(db);
    case 'channel':
      return readChannels(db);
    case 'brand':
      return listActiveBrands(db).map((b) => b.name);
    case 'none':
      return ['All'];
  }
}

function buildStatements(db: DB, by: ScorecardBy) {
  const { dim, brandJoin } = dimensionSql(by);

  // Seek by lead for both history checks. A project/date scan per row becomes quadratic.
  // 1. Contacts reached: company's first SENT email falls in [from, to).
  // Equivalent to MIN(created_at) IN [from, to), written so SQLite seeks email_messages_sent_at.
  const contacts = db.prepare(
    `SELECT ${dim} AS k, COUNT(DISTINCT m.lead_id) AS n
     FROM email_messages m
     JOIN leads l ON l.id = m.lead_id AND l.project_id = :p
     ${brandJoin}
     WHERE m.project_id = :p AND m.status = 'SENT'
       AND m.created_at >= :from AND m.created_at < :to
       AND NOT EXISTS (
         SELECT 1 FROM email_messages prev INDEXED BY email_messages_lead
         WHERE prev.project_id = :p AND prev.lead_id = m.lead_id
           AND prev.status = 'SENT' AND prev.created_at < :from
       )
     GROUP BY k`,
  );

  // 2. Emails sent (denominator of bounce rate).
  const emails = db.prepare(
    `SELECT ${dim} AS k, COUNT(*) AS n
     FROM email_messages m
     JOIN leads l ON l.id = m.lead_id AND l.project_id = :p
     ${brandJoin}
     WHERE m.project_id = :p AND m.status = 'SENT'
       AND m.created_at >= :from AND m.created_at < :to
     GROUP BY k`,
  );

  // 3. Companies emailed (denominator of reply rate).
  const emailed = db.prepare(
    `SELECT ${dim} AS k, COUNT(DISTINCT m.lead_id) AS n
     FROM email_messages m
     JOIN leads l ON l.id = m.lead_id AND l.project_id = :p
     ${brandJoin}
     WHERE m.project_id = :p AND m.status = 'SENT'
       AND m.created_at >= :from AND m.created_at < :to
     GROUP BY k`,
  );

  // 4. Companies that replied (non-OOO, previously emailed).
  const replied = db.prepare(
    `SELECT ${dim} AS k, COUNT(DISTINCT i.lead_id) AS n
     FROM incoming_messages i
     JOIN leads l ON l.id = i.lead_id AND l.project_id = :p
     ${brandJoin}
     WHERE i.project_id = :p AND i.lead_id IS NOT NULL
       AND i.received_at >= :from AND i.received_at < :to
       AND COALESCE(i.reply_category, '') <> 'OUT_OF_OFFICE'
       AND EXISTS (
         SELECT 1 FROM email_messages m INDEXED BY email_messages_lead
         WHERE m.project_id = :p AND m.lead_id = i.lead_id
           AND m.status = 'SENT' AND m.created_at < i.received_at
       )
     GROUP BY k`,
  );

  // 5. Positive replies (sales_handoffs excluding BEFORE_V2).
  const positive = db.prepare(
    `SELECT ${dim} AS k, COUNT(*) AS n
     FROM sales_handoffs h
     JOIN leads l ON l.id = h.lead_id AND l.project_id = :p
     ${brandJoin}
     WHERE h.project_id = :p AND h.source <> 'BEFORE_V2'
       AND h.given_at >= :from AND h.given_at < :to
     GROUP BY k`,
  );

  // Count delivered audits even when stages are hidden or the company was already
  // beyond Replied. Preserve historical stage-only records until a ledger entry exists.
  const audits = db.prepare(
    `SELECT ${dim} AS k, COUNT(DISTINCT l.id) AS n
     FROM (
       SELECT project_id,lead_id FROM lead_audits WHERE project_id=:p AND status='SENT'
         AND voided_at IS NULL AND sent_at>=:from AND sent_at<:to
       UNION ALL
       SELECT e.project_id,e.lead_id FROM lead_status_events e
       WHERE e.project_id=:p AND e.to_status='AUDIT_SENT' AND e.cause<>'migration'
         AND e.created_at>=:from AND e.created_at<:to AND e.created_at>=:stages_live_since
         AND NOT EXISTS (SELECT 1 FROM lead_audits a WHERE a.project_id=e.project_id AND a.lead_id=e.lead_id)
     ) d JOIN leads l ON l.id=d.lead_id AND l.project_id=d.project_id
     ${brandJoin}
     GROUP BY k`,
  );

  // 6. Stage lines ( CALL_BOOKED, PROPOSAL, WON) after stages_live_since.
  const stage = db.prepare(
    `SELECT ${dim} AS k, COUNT(DISTINCT e.lead_id) AS n
     FROM lead_status_events e
     JOIN leads l ON l.id = e.lead_id AND l.project_id = :p
     ${brandJoin}
     WHERE e.project_id = :p AND e.to_status = :stage
       AND e.cause <> 'migration'
       AND e.created_at >= :from AND e.created_at < :to
       AND e.created_at >= :stages_live_since
     GROUP BY k`,
  );

  // 7. Calls held (DONE Sales calls excluding NO_ANSWER, by closed_at).
  const callsHeld = db.prepare(
    `SELECT ${dim} AS k, COUNT(*) AS n
     FROM sales_calls c
     JOIN leads l ON l.id = c.lead_id AND l.project_id = :p
     ${brandJoin}
     WHERE c.project_id = :p AND c.status = 'DONE'
       AND c.result IS NOT NULL AND c.result <> 'NO_ANSWER'
       AND c.closed_at >= :from AND c.closed_at < :to
     GROUP BY k`,
  );

  // 8. Bounced (email_bounces joined to leads, so detached lead_id IS NULL never counts).
  const bounced = db.prepare(
    `SELECT ${dim} AS k, COUNT(*) AS n
     FROM email_bounces x
     JOIN leads l ON l.id = x.lead_id AND l.project_id = :p
     ${brandJoin}
     WHERE x.project_id = :p AND x.lead_id IS NOT NULL
       AND x.created_at >= :from AND x.created_at < :to
     GROUP BY k`,
  );

  return { contacts, emails, emailed, replied, positive, audits, stage, callsHeld, bounced };
}

type ScoreStatements = ReturnType<typeof buildStatements>;
type BucketRow = { k: string; n: number };

function roundRate(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function emptyCounts(): ScorecardCounts {
  return {
    contacts: 0,
    emails: 0,
    emailed: 0,
    replied: 0,
    reply_rate: null,
    positive: 0,
    audits: 0,
    calls_booked: 0,
    calls_held: 0,
    proposals: 0,
    wins: 0,
    bounced: 0,
    bounce_rate: null,
  };
}

function finalizeRates(counts: ScorecardCounts): ScorecardCounts {
  return {
    ...counts,
    reply_rate: roundRate(counts.replied, counts.emailed),
    bounce_rate: roundRate(counts.bounced, counts.emails),
  };
}

function runWeekQueries(
  stmts: ScoreStatements,
  projectId: number,
  from: string,
  to: string,
  stagesLiveSince: string,
): Map<string, ScorecardCounts> {
  const map = new Map<string, ScorecardCounts>();
  const bucket = (key: string) => {
    let entry = map.get(key);
    if (!entry) {
      entry = emptyCounts();
      map.set(key, entry);
    }
    return entry;
  };

  const base = { p: projectId, from, to };
  const stageBase = { p: projectId, from, to, stages_live_since: stagesLiveSince };

  const apply = (
    rows: BucketRow[],
    field: keyof Omit<ScorecardCounts, 'reply_rate' | 'bounce_rate'>,
  ) => {
    for (const row of rows) {
      bucket(row.k)[field] = row.n;
    }
  };

  apply(stmts.contacts.all(base) as BucketRow[], 'contacts');
  apply(stmts.emails.all(base) as BucketRow[], 'emails');
  apply(stmts.emailed.all(base) as BucketRow[], 'emailed');
  apply(stmts.replied.all(base) as BucketRow[], 'replied');
  apply(stmts.positive.all(base) as BucketRow[], 'positive');
  apply(stmts.audits.all(stageBase) as BucketRow[], 'audits');
  apply(stmts.stage.all({ ...stageBase, stage: 'CALL_BOOKED' }) as BucketRow[], 'calls_booked');
  apply(stmts.stage.all({ ...stageBase, stage: 'PROPOSAL' }) as BucketRow[], 'proposals');
  apply(stmts.stage.all({ ...stageBase, stage: 'WON' }) as BucketRow[], 'wins');
  apply(stmts.callsHeld.all(base) as BucketRow[], 'calls_held');
  apply(stmts.bounced.all(base) as BucketRow[], 'bounced');

  for (const [k, v] of map.entries()) {
    map.set(k, finalizeRates(v));
  }
  return map;
}

function formatUtcYmd(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function computeWeekWindows(
  weekDay: string,
  weeksCount: number,
  tz: ParsedTimeZone,
): Array<{ start: string; end: string; fromIso: string; toIso: string }> {
  const [y, m, d] = weekDay.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d));
  const daysSinceMonday = (utcDate.getUTCDay() + 6) % 7;
  const monday = new Date(Date.UTC(y, m - 1, d - daysSinceMonday));

  const windows: Array<{ start: string; end: string; fromIso: string; toIso: string }> = [];
  for (let i = 0; i < weeksCount; i++) {
    const startDate = new Date(
      Date.UTC(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate() - i * 7),
    );
    const endDate = new Date(
      Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate() + 7),
    );
    const sy = startDate.getUTCFullYear();
    const sm = startDate.getUTCMonth() + 1;
    const sd = startDate.getUTCDate();
    windows.push({
      start: formatUtcYmd(startDate),
      end: formatUtcYmd(endDate),
      fromIso: dayStartIsoInTimeZone(sy, sm, sd, tz, 0),
      toIso: dayStartIsoInTimeZone(sy, sm, sd, tz, 7),
    });
  }
  return windows;
}

function computeMonthWindow(
  weekDay: string,
  tz: ParsedTimeZone,
): { start: string; end: string; fromIso: string; toIso: string } {
  const [y, m] = weekDay.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const ym = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
  return {
    start: `${ym}-01`,
    end: `${ym}-${String(lastDay).padStart(2, '0')}`,
    fromIso: dayStartIsoInTimeZone(y, m, 1, tz, 0),
    toIso: dayStartIsoInTimeZone(y, m, lastDay, tz, 1),
  };
}

export function resolveScorecardTimeZone(
  db: DB,
  rawTz: string | undefined,
): ParsedTimeZone {
  if (rawTz === undefined || rawTz === '') {
    const defaultTzName = savedWorkspaceZone(db) ?? readWorkingHours(db).time_zone;
    return parseTimeZone(defaultTzName) ?? parseTimeZone('Asia/Dubai')!;
  }
  const parsed = tzSchema.safeParse(rawTz);
  if (!parsed.success) throw new HttpError(400, 'Unknown timezone.');
  return parsed.data;
}

function parseSingleQueryParam(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, `Invalid ${name} parameter.`);
  return value;
}

function parseScorecardQuery(
  db: DB,
  rawQuery: Record<string, unknown>,
  clock: () => number,
): { tz: ParsedTimeZone; tzName: string; week: string; weeks: number; by: ScorecardBy } {
  const rawTz = parseSingleQueryParam(rawQuery.tz, 'tz');
  const tz = resolveScorecardTimeZone(db, rawTz);
  const tzName = tz.kind === 'iana' ? tz.zone : tz.raw;

  const rawWeek = parseSingleQueryParam(rawQuery.week, 'week');
  let week: string;
  if (rawWeek === undefined || rawWeek === '') {
    week = calendarDayInTimeZone(clock(), tz, 0);
  } else {
    const parsed = calendarDay.safeParse(rawWeek);
    if (!parsed.success) throw new HttpError(400, 'Use a valid YYYY-MM-DD date for week.');
    week = parsed.data;
  }

  const rawWeeks = parseSingleQueryParam(rawQuery.weeks, 'weeks');
  let weeks = 6;
  if (rawWeeks !== undefined && rawWeeks !== '') {
    if (!/^\d+$/.test(rawWeeks)) throw new HttpError(400, 'weeks must be a whole number from 1 to 8.');
    weeks = Number(rawWeeks);
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 8) {
      throw new HttpError(400, 'weeks must be between 1 and 8.');
    }
  }

  const rawBy = parseSingleQueryParam(rawQuery.by, 'by');
  let by: ScorecardBy = 'none';
  if (rawBy !== undefined && rawBy !== '') {
    if (!(scorecardByValues as readonly string[]).includes(rawBy)) {
      throw new HttpError(400, 'by must be one of none, lane, brand, or channel.');
    }
    by = rawBy as ScorecardBy;
  }

  return { tz, tzName, week, weeks, by };
}

/** Runs EXPLAIN QUERY PLAN on the exact scorecard SQL for lines 1, 2 and 4 (used in tests). */
export function explainScorecardPlans(
  db: DB,
  projectId: number,
  from: string,
  to: string,
  by: ScorecardBy = 'lane',
): { contacts: string[]; emails: string[]; replied: string[] } {
  const { contacts, emails, replied } = buildStatements(db, by);
  const explain = (sql: string) =>
    (db.prepare('EXPLAIN QUERY PLAN ' + sql).all({ p: projectId, from, to }) as Array<{
      detail: string;
    }>).map((r) => r.detail);

  return {
    contacts: explain(contacts.source),
    emails: explain(emails.source),
    replied: explain(replied.source),
  };
}

export function computeScorecard(
  db: DB,
  projectId: number,
  rawQuery: Record<string, unknown>,
  clock: () => number = Date.now,
  options?: { includeRevenue?: boolean },
): ScorecardResponse {
  const includeRevenue = options?.includeRevenue ?? true;
  const { tz, tzName, week, weeks: weeksCount, by } = parseScorecardQuery(db, rawQuery, clock);
  const windows = computeWeekWindows(week, weeksCount, tz);
  const monthWin = includeRevenue ? computeMonthWindow(week, tz) : null;
  const targets = readScorecardTargets(db);
  const stagesLiveSince = readStagesLiveSince(db);

  const totalStmts = buildStatements(db, 'none');
  const dimStmts = by === 'none' ? null : buildStatements(db, by);
  const configured = configuredKeys(db, by);
  const fallback = dimensionSql(by).fallback;

  const revenue =
    includeRevenue && monthWin ? scorecardRevenue(db, projectId, windows, monthWin) : null;
  const todayInZone = calendarDayInTimeZone(clock(), tz, 0);
  const monthYm = monthWin ? monthWin.start.slice(0, 7) : null;
  const expected =
    includeRevenue && monthWin
      ? expectedRevenueForMonth(db, projectId, monthWin.start, monthWin.end, todayInZone)
      : null;
  const revenueTargets =
    includeRevenue && monthYm ? readProjectRevenueTargets(db, projectId, monthYm) : null;

  const weeks: ScorecardWeek[] = windows.map((win, idx) => {
    // Total is always computed by its own query, never by adding rows.
    const totalMap = runWeekQueries(totalStmts, projectId, win.fromIso, win.toIso, stagesLiveSince);
    const total = totalMap.get('All') ?? emptyCounts();
    const revWeek = revenue ? revenue.weeks[idx] : null;
    const revFields = revWeek
      ? {
          revenue_added: revWeek.revenue_added,
          revenue_lost: revWeek.revenue_lost,
          lost_without_value: revWeek.lost_without_value,
        }
      : {};

    if (by === 'none' || !dimStmts) {
      return {
        start: win.start,
        end: win.end,
        total,
        rows: [{ key: 'All', ...total }],
        ...revFields,
      };
    }

    const rowMap = runWeekQueries(dimStmts, projectId, win.fromIso, win.toIso, stagesLiveSince);
    const orderedKeys: string[] = [];
    const seen = new Set<string>();

    for (const key of configured) {
      if (key === fallback || seen.has(key)) continue;
      seen.add(key);
      orderedKeys.push(key);
    }

    const extras = [...rowMap.keys()]
      .filter((k) => k !== fallback && !seen.has(k))
      .sort((a, b) => a.localeCompare(b));
    for (const key of extras) {
      seen.add(key);
      orderedKeys.push(key);
    }

    if (fallback && !seen.has(fallback)) {
      orderedKeys.push(fallback);
    }

    const rows: ScorecardRow[] = orderedKeys.map((key) => ({
      key,
      ...(rowMap.get(key) ?? emptyCounts()),
    }));

    return {
      start: win.start,
      end: win.end,
      total,
      rows,
      ...revFields,
    };
  });

  if (revenue && monthWin && monthYm) {
    return {
      tz: tzName,
      by,
      targets,
      revenue_targets: revenueTargets ?? [],
      revenue_targets_month: monthYm,
      weeks,
      month: {
        start: monthWin.start,
        end: monthWin.end,
        revenue_added: revenue.month.revenue_added,
        revenue_lost: revenue.month.revenue_lost,
        lost_without_value: revenue.month.lost_without_value,
        expected_weighted: expected?.weighted ?? [],
        expected_unweighted: expected?.unweighted ?? [],
        expected_no_confidence: expected?.no_confidence ?? [],
        expected_no_confidence_count: expected?.no_confidence_count ?? 0,
      },
      expected_no_date: expected?.no_date ?? [],
      expected_no_date_count: expected?.no_date_count ?? 0,
      recurring_now: revenue.recurring_now,
    };
  }

  return {
    tz: tzName,
    by,
    targets,
    weeks,
  };
}

export function installScorecard(
  app: Express,
  deps: { db: DB; getProject: GetProject; clock?: () => number },
) {
  const { db, getProject, clock = Date.now } = deps;

  app.get('/api/projects/:projectId/scorecard', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(
      computeScorecard(db, project.id, req.query as Record<string, unknown>, clock, {
        includeRevenue: true,
      }),
    );
  });

  app.get('/api/projects/:projectId/scorecard/revenue-targets', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const rawMonth = parseSingleQueryParam(req.query.month, 'month');
    const rawTz = parseSingleQueryParam(req.query.tz, 'tz');
    const tz = resolveScorecardTimeZone(db, rawTz);
    const month = parseMonthParam(rawMonth) ?? calendarDayInTimeZone(clock(), tz, 0).slice(0, 7);
    const body: RevenueTargetsResponse = {
      month,
      targets: readProjectRevenueTargets(db, project.id, month),
      currencies: readDealCurrencies(db),
    };
    res.json(body);
  });

  app.put('/api/projects/:projectId/scorecard/revenue-targets', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(saveProjectRevenueTargets(db, project.id, req.body, req.user.name, clock));
  });

  installRevenueRoutes(app, { db, getProject, resolveTz: resolveScorecardTimeZone });

  app.get('/api/settings/scorecard-targets', (_req, res) => {
    res.json(readScorecardTargets(db));
  });

  app.put('/api/settings/scorecard-targets', adminOnly, (req, res) => {
    res.json(saveScorecardTargets(db, req.body, req.user.name));
  });
}
