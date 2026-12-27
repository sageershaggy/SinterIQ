import type { SuggestionFilter } from '../shared/assistant';
import { salesFilters } from './sales-filters';
import { submission } from './submissions';
import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { serializeBrandRow } from './brand-schema';
import { recordCall } from './calls';
import { audit, type DB } from './database';
import { assertNotPartner, stageOpen } from './gate';
import { tzSchema } from './lead-filters';
import { salesOrAdmin } from './roles';
import { currentStage, moveSalesStage } from './stages';
import { stageSql } from './stage-sql';
import { calendarDay, HttpError, positiveId } from './validation';
import { notifyLead } from './workspace';
import { savedWorkspaceZone } from './workspace-profile-schema';
import { suggestedBrand, type Brand } from '../shared/brands';
import type { DealConfidence } from '../shared/deal-fields';
import type { HandoffSource } from '../shared/handoff';
import { dayStartIsoInTimeZone, parseTimeZone, type ParsedTimeZone } from '../shared/lead-filters';
import {
  calendarDayInWorkingHours,
  DEFAULT_DEAL_CURRENCIES,
  DEFAULT_WORKING_HOURS,
  formatMoney,
  formatWorkingHoursMessage,
  inWorkingHours,
  LOST_REASON_OPTIONS,
  parseClockMinutes,
  salesCallChannels,
  salesCallResultLabels,
  salesCallResults,
  salesStep,
  salesSteps,
  scheduleAllowedStages,
  waitState,
  WON_REASON_OPTIONS,
  workingMinutesBetween,
  type CompetitorCount,
  type Deal,
  type DealOutcome,
  type DealReasonCode,
  type DealReasonsSummary,
  type LeadSales,
  type ReasonCount,
  type SalesCall,
  type SalesCallChannel,
  type SalesCallResult,
  type SalesCallStatus,
  type SalesLeadRow,
  type SalesLeads,
  type SalesStep,
  type WorkingHours,
} from '../shared/sales';
import { defaultStage, normalizeStageParam, type Stage } from '../shared/stages';
import type { CallOutcome, LeadServiceFit, Project, User } from '../shared/types';

type GetProject = (db: DB, id: number, user: User) => Project;

const WORKING_HOURS_KEY = 'sales_working_hours';
const DEAL_CURRENCIES_KEY = 'deal_currencies';

const dealAllowedStages: ReadonlySet<Stage> = new Set(['PROPOSAL', 'WON', 'LOST']);

export const laterAllowedStages: ReadonlySet<Stage> = new Set([
  'REPLIED',
  'AUDIT_SENT',
  'CALL_BOOKED',
  'PROPOSAL',
]);

const ownerBodySchema = z
  .object({
    account_id: z.number().int().positive().nullable(),
    updated_at: z.string().nullable().optional(),
  })
  .strict();

const scheduleBodySchema = z
  .object({
    request_id: z.uuid().optional(),
    updated_at: z.string().nullable().optional(),
    replaces_call_id: z.number().int().positive().optional(),
    scheduled_at: z.string().min(1),
    channel: z.enum(salesCallChannels),
    caller_id: z.number().int().positive().optional(),
  })
  .strict();

const nextSlotSchema = z.union([
  z.string().min(1),
  z
    .object({
      scheduled_at: z.string().min(1),
      channel: z.enum(salesCallChannels).optional(),
    })
    .strict(),
]);

const dealSubSchema = z
  .object({
    plan: z.string().max(120).optional(),
    setup_fee: z.number().nullable().optional(),
    monthly_value: z.number().nullable().optional(),
    minimum_term_months: z.number().nullable().optional(),
    currency: z.string().max(10).optional(),
    lost_reason: z.string().max(300).optional(),
    reason_code: z.string().max(60).nullable().optional(),
    competitor_name: z.string().max(80).nullable().optional(),
  })
  .strict();

const callResultBodySchema = z
  .object({
    result: z.enum(salesCallResults),
    notes: z.string().trim().max(4000).default(''),
    next_slot: nextSlotSchema.optional(),
    later_on: z.string().optional(),
    deal: dealSubSchema.optional(),
    opportunity_updated_at: z.string().nullable().optional(),
  })
  .strict();

const dealBodySchema = z
  .object({
    opportunity_updated_at: z.string().nullable().optional(),
    outcome: z.enum(['WON', 'LOST']),
    plan: z.string().max(120).optional().default(''),
    setup_fee: z.number().nullable().optional(),
    monthly_value: z.number().nullable().optional(),
    minimum_term_months: z.number().nullable().optional(),
    currency: z.string().max(10).optional(),
    lost_reason: z.string().max(300).optional().default(''),
    reason_code: z.string().max(60).nullable().optional(),
    competitor_name: z.string().max(80).nullable().optional(),
    updated_at: z.string().nullable().optional(),
  })
  .strict();

const laterBodySchema = z
  .object({
    later_on: calendarDay,
  })
  .strict();

const workingHoursBodySchema = z
  .object({
    time_zone: z.string().trim().min(1).max(100),
    days: z
      .array(z.number().int().min(1).max(7))
      .min(1, 'Choose at least one working day.')
      .max(7),
    start: z.string().trim(),
    end: z.string().trim(),
    answer_within_minutes: z
      .number()
      .int('Answer within minutes must be a whole number.')
      .min(15, 'Choose between 15 and 2,880 minutes.')
      .max(2880, 'Choose between 15 and 2,880 minutes.'),
  })
  .strict();

/** Reads the workspace working-hours setting, falling back to Mon–Fri 09:00–18:00 Asia/Dubai. */
export function readWorkingHours(db: DB): WorkingHours {
  const row = db
    .prepare('SELECT value FROM settings WHERE key=?')
    .get(WORKING_HOURS_KEY) as { value: string } | undefined;
  if (!row) return { ...DEFAULT_WORKING_HOURS, days: [...DEFAULT_WORKING_HOURS.days] };
  try {
    const parsed = JSON.parse(row.value) as Partial<WorkingHours>;
    const tz = parsed.time_zone ? parseTimeZone(parsed.time_zone) : null;
    const startMin = typeof parsed.start === 'string' ? parseClockMinutes(parsed.start) : null;
    const endMin = typeof parsed.end === 'string' ? parseClockMinutes(parsed.end) : null;
    const days = Array.isArray(parsed.days)
      ? [...new Set(parsed.days.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort(
          (a, b) => a - b,
        )
      : [];
    const within =
      typeof parsed.answer_within_minutes === 'number' &&
      Number.isInteger(parsed.answer_within_minutes) &&
      parsed.answer_within_minutes >= 15 &&
      parsed.answer_within_minutes <= 2880
        ? parsed.answer_within_minutes
        : DEFAULT_WORKING_HOURS.answer_within_minutes;
    if (tz?.kind === 'iana' && startMin !== null && endMin !== null && startMin < endMin && days.length) {
      return {
        time_zone: tz.zone,
        days,
        start: parsed.start!,
        end: parsed.end!,
        answer_within_minutes: within,
      };
    }
  } catch {
    // Fall back to defaults on corrupted setting.
  }
  return { ...DEFAULT_WORKING_HOURS, days: [...DEFAULT_WORKING_HOURS.days] };
}

/** Reads the workspace deal currencies setting, defaulting to USD, AED, EUR, GBP. */
export function readDealCurrencies(db: DB): string[] {
  const row = db
    .prepare('SELECT value FROM settings WHERE key=?')
    .get(DEAL_CURRENCIES_KEY) as { value: string } | undefined;
  if (!row) return [...DEFAULT_DEAL_CURRENCIES];
  try {
    const parsed = JSON.parse(row.value);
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
    // Fall back to defaults.
  }
  return [...DEFAULT_DEAL_CURRENCIES];
}

export const salesNewSql = `l.archived_at IS NULL
         AND h.owner_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM sales_calls c WHERE c.project_id=l.project_id
           AND c.lead_id=l.id AND c.status='SCHEDULED')
         AND (${stageSql}) NOT IN ('WON', 'LOST')
         AND (h.later_on IS NULL OR h.later_on <= ?)`;

/** Counts companies in the `new` tab of Sales leads for the project sidebar badge. */
export function countSalesNew(db: DB, projectId: number, clock: () => number = Date.now): number {
  const hours = readWorkingHours(db);
  const today = calendarDayInWorkingHours(clock(), hours);
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM sales_handoffs h
       JOIN leads l ON l.id = h.lead_id AND l.project_id = h.project_id
       WHERE h.project_id = ? AND ${salesNewSql}`,
    )
    .get(projectId, today) as { n: number };
  return row.n;
}

function activeSalesAccountInProject(
  db: DB,
  projectId: number,
  accountId: number,
): { id: number; name: string } | null {
  const row = db
    .prepare(
      `SELECT a.id, a.name
       FROM accounts a
       JOIN project_members m ON m.account_id = a.id AND m.project_id = ?
       WHERE a.id = ? AND a.role = 'sales' AND a.active = 1 AND a.removed_at IS NULL`,
    )
    .get(projectId, accountId) as { id: number; name: string } | undefined;
  return row ?? null;
}

export function listSalesPeople(
  db: DB,
  projectId: number,
): Array<{ id: number; name: string; open_count: number }> {
  const people = db
    .prepare(
      `SELECT a.id, a.name
       FROM accounts a
       JOIN project_members m ON m.account_id = a.id AND m.project_id = ?
       WHERE a.role = 'sales' AND a.active = 1 AND a.removed_at IS NULL
       ORDER BY a.name COLLATE NOCASE, a.id`,
    )
    .all(projectId) as Array<{ id: number; name: string }>;
  const counts = new Map<number, number>();
  const rows = db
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
    .all(projectId) as Array<{ account_id: number; n: number }>;
  for (const row of rows) counts.set(row.account_id, row.n);
  return people.map((p) => ({ id: p.id, name: p.name, open_count: counts.get(p.id) ?? 0 }));
}

function storedServiceFit(value: unknown): LeadServiceFit {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is LeadServiceFit[number] =>
            typeof item?.category === 'string' && (item.fit === 'GOOD' || item.fit === 'POSSIBLE'),
        )
      : [];
  } catch {
    return [];
  }
}

export function validateScheduledSlot(
  scheduledAt: string,
  nowMs: number,
  hours: WorkingHours,
): string {
  const raw = scheduledAt.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
    throw new HttpError(400, 'Enter a valid date and time.');
  }
  calendarDay.parse(raw.slice(0, 10));
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new HttpError(400, 'Enter a valid date and time.');
  }
  if (ms < nowMs + 5 * 60_000) {
    throw new HttpError(400, 'Choose a time at least 5 minutes from now.');
  }
  if (ms > nowMs + 60 * 86_400_000) {
    throw new HttpError(400, 'Choose a time within the next 60 days.');
  }
  const iso = new Date(ms).toISOString();
  if (!inWorkingHours(iso, hours)) {
    throw new HttpError(400, formatWorkingHoursMessage(hours));
  }
  return iso;
}

export function validateLaterDate(laterOn: string, nowMs: number, hours: WorkingHours): string {
  const parsed = calendarDay.safeParse(laterOn);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message || 'Enter a real calendar date.');
  }
  const day = parsed.data;
  const today = calendarDayInWorkingHours(nowMs, hours);
  const maxDay = calendarDayInWorkingHours(nowMs, hours, 365);
  if (day <= today) {
    throw new HttpError(400, 'Choose a date after today.');
  }
  if (day > maxDay) {
    throw new HttpError(400, 'Choose a date within the next 365 days.');
  }
  return day;
}

interface ValidatedDeal {
  outcome: DealOutcome;
  plan: string;
  setup_fee: number | null;
  monthly_value: number | null;
  minimum_term_months: number | null;
  currency: string;
  lost_reason: string;
  reason_code: DealReasonCode | null;
  competitor_name: string;
}

function validateWholeMoney(value: number | null | undefined, label: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 10_000_000) {
    throw new HttpError(400, `${label} must be a whole number from 0 to 10,000,000.`);
  }
  return value;
}

function validateDealInput(
  input: {
    outcome: DealOutcome;
    plan?: string;
    setup_fee?: number | null;
    monthly_value?: number | null;
    minimum_term_months?: number | null;
    currency?: string;
    lost_reason?: string;
    reason_code?: string | null;
    competitor_name?: string | null;
  },
  currencies: readonly string[],
): ValidatedDeal {
  const defaultCurrency = currencies[0] || 'USD';
  const currency = (input.currency ?? defaultCurrency).trim().toUpperCase();
  if (!currencies.includes(currency)) {
    throw new HttpError(400, `Choose a supported currency: ${currencies.join(', ')}.`);
  }
  const plan = (input.plan ?? '').trim();
  if (plan.length > 120) {
    throw new HttpError(400, 'Keep the plan name to 120 characters or fewer.');
  }
  const setup_fee = validateWholeMoney(input.setup_fee, 'Setup fee');
  const monthly_value = validateWholeMoney(input.monthly_value, 'Monthly value');
  let minimum_term_months: number | null = null;
  if (input.minimum_term_months !== undefined && input.minimum_term_months !== null) {
    if (
      !Number.isSafeInteger(input.minimum_term_months) ||
      input.minimum_term_months < 1 ||
      input.minimum_term_months > 60
    ) {
      throw new HttpError(400, 'Minimum term must be between 1 and 60 months.');
    }
    minimum_term_months = input.minimum_term_months;
  }

  const lostReasonRaw = (input.lost_reason ?? '').trim();
  if (lostReasonRaw.length > 300) {
    throw new HttpError(400, 'Keep the lost reason to 300 characters or fewer.');
  }

  const competitorName = (input.competitor_name ?? '').trim();
  if (competitorName.length > 80) {
    throw new HttpError(400, 'Keep the competitor name to 80 characters or fewer.');
  }

  const rawReasonCode = (input.reason_code ?? '').trim();
  let reason_code: DealReasonCode | null = null;
  if (rawReasonCode) {
    const allowed: readonly string[] =
      input.outcome === 'WON' ? WON_REASON_OPTIONS : LOST_REASON_OPTIONS;
    if (!allowed.includes(rawReasonCode)) {
      throw new HttpError(
        400,
        `Choose a valid ${input.outcome === 'WON' ? 'won' : 'lost'} reason: ${allowed.join(', ')}.`,
      );
    }
    reason_code = rawReasonCode as DealReasonCode;
  }

  if (input.outcome === 'WON') {
    if (!plan) throw new HttpError(400, 'Choose or write a plan.');
    if (monthly_value === null) throw new HttpError(400, 'Enter the monthly value.');
    return {
      outcome: 'WON',
      plan,
      setup_fee,
      monthly_value,
      minimum_term_months,
      currency,
      lost_reason: lostReasonRaw,
      reason_code,
      competitor_name: competitorName,
    };
  }

  if (!lostReasonRaw && !reason_code) {
    throw new HttpError(400, 'Write why it was lost.');
  }
  return {
    outcome: 'LOST',
    plan,
    setup_fee,
    monthly_value,
    minimum_term_months,
    currency,
    lost_reason: lostReasonRaw,
    reason_code,
    competitor_name: competitorName,
  };
}

interface RawCallRow {
  id: number;
  lead_id: number;
  scheduled_at: string;
  channel: SalesCallChannel;
  caller_id: number;
  caller_name: string | null;
  status: SalesCallStatus;
  result: SalesCallResult | null;
  call_log_id: number | null;
  created_by: string;
  created_at: string;
  closed_at: string | null;
}

function serializeCall(row: RawCallRow): SalesCall {
  return {
    id: row.id,
    scheduled_at: row.scheduled_at,
    channel: row.channel,
    caller_id: row.caller_id,
    caller_name: row.caller_name ?? '',
    status: row.status,
    result: row.result ?? null,
    call_log_id: row.call_log_id ?? null,
    created_by: row.created_by,
    created_at: row.created_at,
    closed_at: row.closed_at ?? null,
  };
}

interface RawDealRow {
  id: number;
  lead_id: number;
  outcome: DealOutcome;
  plan: string;
  setup_fee: number | null;
  monthly_value: number | null;
  minimum_term_months: number | null;
  currency: string;
  lost_reason: string;
  reason_code: DealReasonCode | null;
  competitor_name: string;
  created_by: string;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
}

// A linked opportunity is authoritative, including for rows closed before the
// projection was synchronized. A reopened deal has no current signed terms.
const salesDealProjection = `
  SELECT d.id,d.lead_id,coalesce(o.stage,d.outcome) outcome,
    coalesce(o.plan,d.plan) plan,
    CASE WHEN o.id IS NULL THEN d.setup_fee ELSE o.setup_fee END setup_fee,
    CASE WHEN o.id IS NULL THEN d.monthly_value ELSE o.monthly_value END monthly_value,
    CASE WHEN o.id IS NULL THEN d.minimum_term_months ELSE o.minimum_term_months END minimum_term_months,
    coalesce(o.currency,d.currency) currency,coalesce(o.lost_reason,d.lost_reason) lost_reason,
    CASE WHEN o.id IS NULL THEN d.reason_code ELSE o.reason_code END reason_code,
    coalesce(o.competitor_name,d.competitor_name) competitor_name,
    d.created_by,d.created_at,d.updated_by,d.updated_at
  FROM deals d LEFT JOIN opportunities o ON o.project_id=d.project_id
    AND o.lead_id=d.lead_id AND o.legacy_deal_id=d.id
  WHERE d.project_id=? AND (o.id IS NULL OR o.stage<>'OPEN')`;

function serializeDeal(row: RawDealRow): Deal {
  return {
    id: row.id,
    outcome: row.outcome,
    plan: row.plan,
    setup_fee: row.setup_fee ?? null,
    monthly_value: row.monthly_value ?? null,
    minimum_term_months: row.minimum_term_months ?? null,
    currency: row.currency,
    lost_reason: row.lost_reason,
    reason_code: row.reason_code ?? null,
    competitor_name: row.competitor_name ?? '',
    created_by: row.created_by,
    created_at: row.created_at,
    updated_by: row.updated_by ?? null,
    updated_at: row.updated_at,
  };
}

function dealAuditSummary(deal: Pick<ValidatedDeal, 'outcome' | 'plan' | 'setup_fee' | 'monthly_value' | 'minimum_term_months' | 'currency'>): string {
  if (deal.outcome === 'LOST') return 'Lost';
  const parts = ['Won'];
  if (deal.plan) parts.push(deal.plan);
  if (deal.monthly_value !== null) parts.push(`${formatMoney(deal.monthly_value, deal.currency)}/mo`);
  if (deal.setup_fee !== null && deal.setup_fee > 0) {
    parts.push(`setup ${formatMoney(deal.setup_fee, deal.currency)}`);
  }
  if (deal.minimum_term_months !== null) parts.push(`${deal.minimum_term_months}m`);
  parts.push(deal.currency);
  return parts.join(' · ');
}

function latestLostStageReason(db: DB, projectId: number, leadId: number): string {
  const row = db
    .prepare(
      `SELECT reason FROM lead_status_events
       WHERE project_id=? AND lead_id=? AND to_status='LOST'
       ORDER BY id DESC LIMIT 1`,
    )
    .get(projectId, leadId) as { reason: string } | undefined;
  return row?.reason ?? '';
}

export function readScheduledCall(db: DB, projectId: number, leadId: number) {
  return db
    .prepare(
      `SELECT c.scheduled_at, a.name AS caller_name FROM sales_calls c
       JOIN accounts a ON a.id=c.caller_id
       WHERE c.project_id=? AND c.lead_id=? AND c.status='SCHEDULED'`,
    )
    .get(projectId, leadId) as Pick<SalesCall, 'scheduled_at' | 'caller_name'> | undefined;
}

function readLeadSales(
  db: DB,
  projectId: number,
  leadId: number,
  clock: () => number,
): LeadSales | null {
  const row = db
    .prepare(
      `SELECT
         h.id AS handoff_id,
         h.lead_id,
         l.name AS lead_name,
         h.note,
         h.source,
         m.id AS incoming_message_id,
         cl.id AS call_log_id,
         h.requested_owner_id,
         req_acc.name AS requested_owner_name,
         h.owner_id,
         own_acc.name AS owner_name,
         h.given_by,
         h.given_at,
         h.taken_at,
         h.later_on,
         h.updated_at,
         (SELECT o.updated_at FROM opportunities o WHERE o.project_id=h.project_id AND o.lead_id=h.lead_id
          ORDER BY o.id LIMIT 1) AS opportunity_updated_at,
         h.expected_value,
         h.expected_currency,
         h.expected_close_date,
         h.confidence,
         h.close_date_pushes,
         l.sales_next_step,
         l.sales_next_step_at
       FROM sales_handoffs h
       JOIN leads l ON l.id = h.lead_id AND l.project_id = h.project_id
       LEFT JOIN incoming_messages m
         ON m.id = h.incoming_message_id AND m.project_id = h.project_id AND m.lead_id = h.lead_id
       LEFT JOIN call_logs cl
         ON cl.id = h.call_log_id AND cl.project_id = h.project_id AND cl.lead_id = h.lead_id
       LEFT JOIN accounts req_acc ON req_acc.id = h.requested_owner_id
       LEFT JOIN accounts own_acc ON own_acc.id = h.owner_id
       WHERE h.project_id = ? AND h.lead_id = ?`,
    )
    .get(projectId, leadId) as
    | {
        handoff_id: number;
        lead_id: number;
        lead_name: string;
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
        taken_at: string | null;
        later_on: string | null;
        updated_at: string | null;
        opportunity_updated_at: string | null;
        expected_value: number | null;
        expected_currency: string | null;
        expected_close_date: string | null;
        confidence: DealConfidence | null;
        close_date_pushes: number;
        sales_next_step: string;
        sales_next_step_at: string | null;
      }
    | undefined;
  if (!row) return null;

  const hours = readWorkingHours(db);
  const currencies = readDealCurrencies(db);
  const nowMs = clock();
  const nowIso = new Date(nowMs).toISOString();
  const today = calendarDayInWorkingHours(nowMs, hours);
  const stage = currentStage(db, projectId, leadId);

  const callRows = db
    .prepare(
      `SELECT c.id, c.lead_id, c.scheduled_at, c.channel, c.caller_id, a.name AS caller_name,
              c.status, c.result, c.call_log_id, c.created_by, c.created_at, c.closed_at
       FROM sales_calls c
       LEFT JOIN accounts a ON a.id = c.caller_id
       WHERE c.project_id = ? AND c.lead_id = ?
       ORDER BY c.id DESC
       LIMIT 50`,
    )
    .all(projectId, leadId) as RawCallRow[];
  const calls = callRows.map(serializeCall);
  const open_call = calls.find((c) => c.status === 'SCHEDULED') ?? null;

  const dealRow = db
    .prepare(salesDealProjection + ' AND d.lead_id=?')
    .get(projectId, leadId) as RawDealRow | undefined;
  const deal = dealRow ? serializeDeal(dealRow) : null;

  const step = salesStep(
    {
      stage,
      owner_id: row.owner_id,
      later_on: row.later_on,
      has_open_call: open_call !== null,
    },
    today,
  );
  const waiting_minutes = row.taken_at
    ? workingMinutesBetween(row.given_at, row.taken_at, hours)
    : step === 'new'
      ? workingMinutesBetween(row.given_at, nowIso, hours)
      : 0;
  const lost_reason = deal ? deal.lost_reason : stage === 'LOST' ? latestLostStageReason(db, projectId, leadId) : '';

  return {
    lead_id: row.lead_id,
    lead_name: row.lead_name,
    stage,
    step,
    handoff_id: row.handoff_id,
    note: row.note,
    source: row.source,
    incoming_message_id: row.incoming_message_id ?? null,
    call_log_id: row.call_log_id ?? null,
    requested:
      row.requested_owner_id !== null
        ? { id: row.requested_owner_id, name: row.requested_owner_name ?? '' }
        : null,
    owner:
      row.owner_id !== null ? { id: row.owner_id, name: row.owner_name ?? '' } : null,
    given_by: row.given_by,
    given_at: row.given_at,
    taken_at: row.taken_at ?? null,
    later_on: row.later_on ?? null,
    updated_at: row.updated_at ?? null,
    opportunity_updated_at: row.opportunity_updated_at ?? null,
    expected_value: row.expected_value ?? null,
    expected_currency: row.expected_currency ?? null,
    expected_close_date: row.expected_close_date ?? null,
    confidence: row.confidence ?? null,
    close_date_pushes: row.close_date_pushes ?? 0,
    sales_next_step: row.sales_next_step ?? '',
    sales_next_step_at: row.sales_next_step_at ?? null,
    waiting_minutes,
    wait_state: waitState(waiting_minutes, hours.answer_within_minutes),
    open_call,
    calls,
    deal,
    lost_reason,
    today,
    working_hours: hours,
    currencies,
  };
}

type Booking = Pick<SalesCall, 'caller_id' | 'scheduled_at'>;

function salesCallFocus(
  call: Booking,
  owner: number | null,
  hours: WorkingHours,
  today: string,
  now: number,
  caller?: number,
): SuggestionFilter<'sales'> | undefined {
  if (caller && call.caller_id !== caller) return;
  const at = Date.parse(call.scheduled_at);
  // A booking can stay with its caller after a hand-off changes owners.
  // Recording the result still requires permission on the hand-off.
  if (at < now) return caller && owner && owner !== caller ? undefined : 'outcomes';
  if (calendarDayInWorkingHours(at, hours) === today) return 'booked_today';
}

export function scheduledCallCounts(db: DB, projectId: number, now: number, caller?: number) {
  const hours = readWorkingHours(db);
  const today = calendarDayInWorkingHours(now, hours);
  const counts = { outcomes: 0, booked_today: 0 };
  const rows = db
    .prepare(
      `SELECT c.caller_id,c.scheduled_at,h.owner_id,h.later_on,(${stageSql}) stage
    FROM sales_calls c
    JOIN leads l ON l.project_id=c.project_id AND l.id=c.lead_id
    JOIN sales_handoffs h ON h.project_id=c.project_id AND h.lead_id=c.lead_id
    WHERE c.project_id=? AND c.status='SCHEDULED' AND l.archived_at IS NULL
      AND (? IS NULL OR c.caller_id=?)`,
    )
    .iterate(projectId, caller ?? null, caller ?? null) as Iterable<
    Booking & {
      owner_id: number | null;
      later_on: string | null;
      stage: Stage;
    }
  >;
  for (const row of rows) {
    if (salesStep({ ...row, has_open_call: true }, today) !== 'call') continue;
    const focus = salesCallFocus(row, row.owner_id, hours, today, now, caller);
    if (focus) counts[focus]++;
  }
  return counts;
}

/**
 * Shared project Sales-leads listing used by `GET /api/projects/:projectId/sales` and
 * `GET /api/projects/:projectId/today` so Today and Sales leads never diverge on `salesStep`.
 */
export function listSalesLeads(
  db: DB,
  projectId: number,
  options: {
    focus?: SuggestionFilter<'sales'>;
    caller?: number;
    who?: string;
    filterOwnerId?: number | null;
    clock?: () => number;
  } = {},
): SalesLeads {
  const who = options.who ?? 'all';
  const filterOwnerId = options.filterOwnerId ?? null;
  const clock = options.clock ?? Date.now;
  const hours = readWorkingHours(db);
  const currencies = readDealCurrencies(db);
  const nowMs = clock();
  const currentIso = new Date(nowMs).toISOString();
  const today = calendarDayInWorkingHours(nowMs, hours);

  const allBrandRows = db
    .prepare(
      'SELECT id,name,services_json,colour,sort_order,archived_at FROM brands ORDER BY sort_order ASC, id ASC',
    )
    .all() as Array<{
    id: number;
    name: string;
    services_json: string;
    colour: string;
    sort_order: number;
    archived_at: string | null;
  }>;
  const allBrands: Brand[] = allBrandRows.map(serializeBrandRow);
  const activeBrands = allBrands.filter((b) => !b.archived_at);
  const brandById = new Map(allBrands.map((b) => [b.id, b]));

  const rawRows = db
    .prepare(
      `SELECT
         h.id AS handoff_id,
         h.lead_id,
         coalesce((SELECT e.created_at FROM lead_status_events e WHERE e.project_id=l.project_id AND e.lead_id=l.id ORDER BY e.id DESC LIMIT 1),l.created_at) entered_at,
         l.name,
         l.contact_name,
         l.contact_role,
         l.contact_phone,
         l.contact_email,
         l.brand_id,
         l.service_fit,
         l.score,
         (${stageSql}) AS stage,
         h.note,
         h.source,
         h.requested_owner_id,
         req_acc.name AS requested_owner_name,
         h.owner_id,
         own_acc.name AS owner_name,
         h.given_by,
         h.given_at,
         h.taken_at,
         h.later_on,
         h.updated_at,
         (SELECT o.updated_at FROM opportunities o WHERE o.project_id=h.project_id AND o.lead_id=h.lead_id
          ORDER BY o.id LIMIT 1) AS opportunity_updated_at,
         h.expected_value,
         h.expected_currency,
         h.expected_close_date,
         h.confidence,
         h.close_date_pushes,
         l.sales_next_step,
         l.sales_next_step_at
       FROM sales_handoffs h
       JOIN leads l ON l.id = h.lead_id AND l.project_id = h.project_id
       LEFT JOIN accounts req_acc ON req_acc.id = h.requested_owner_id
       LEFT JOIN accounts own_acc ON own_acc.id = h.owner_id
       WHERE h.project_id = ?
         AND l.archived_at IS NULL`,
    )
    .all(projectId) as Array<{
    handoff_id: number;
    lead_id: number;
    entered_at: string;
    name: string;
    contact_name: string;
    contact_role: string;
    contact_phone: string;
    contact_email: string;
    brand_id: number | null;
    service_fit: string;
    score: number | null;
    stage: string;
    note: string;
    source: HandoffSource;
    requested_owner_id: number | null;
    requested_owner_name: string | null;
    owner_id: number | null;
    owner_name: string | null;
    given_by: string;
    given_at: string;
    taken_at: string | null;
    later_on: string | null;
    updated_at: string | null;
    opportunity_updated_at: string | null;
    expected_value: number | null;
    expected_currency: string | null;
    expected_close_date: string | null;
    confidence: DealConfidence | null;
    close_date_pushes: number;
    sales_next_step: string;
    sales_next_step_at: string | null;
  }>;

  const openCalls = new Map<number, SalesCall>();
  const openCallRows = db
    .prepare(
      `SELECT c.id, c.lead_id, c.scheduled_at, c.channel, c.caller_id, a.name AS caller_name,
              c.status, c.result, c.call_log_id, c.created_by, c.created_at, c.closed_at
       FROM sales_calls c
       JOIN leads l ON l.project_id=c.project_id AND l.id=c.lead_id AND l.archived_at IS NULL
       LEFT JOIN accounts a ON a.id = c.caller_id
       WHERE c.project_id = ? AND c.status = 'SCHEDULED'`,
    )
    .all(projectId) as RawCallRow[];
  for (const c of openCallRows) openCalls.set(c.lead_id, serializeCall(c));

  const dealsByLead = new Map<number, Deal>();
  const dealRows = db
    .prepare(salesDealProjection)
    .all(projectId) as RawDealRow[];
  for (const d of dealRows) dealsByLead.set(d.lead_id, serializeDeal(d));

  const lostReasonByLead = new Map<number, string>();
  const lostRows = db
    .prepare(
      `SELECT e.lead_id, e.reason
       FROM lead_status_events e
       WHERE e.project_id = ? AND e.to_status = 'LOST'
         AND e.id = (
           SELECT MAX(e2.id) FROM lead_status_events e2
           WHERE e2.project_id = e.project_id AND e2.lead_id = e.lead_id AND e2.to_status = 'LOST'
         )`,
    )
    .all(projectId) as Array<{ lead_id: number; reason: string }>;
  for (const r of lostRows) lostReasonByLead.set(r.lead_id, r.reason);

  const byStep: Record<SalesStep, SalesLeadRow[]> = {
    new: [],
    schedule: [],
    call: [],
    offer: [],
    later: [],
    closed: [],
  };

  for (const raw of rawRows) {
    if (who === 'none' && raw.owner_id !== null) continue;
    if (filterOwnerId !== null && raw.owner_id !== filterOwnerId && raw.owner_id !== null) {
      continue;
    }
    const stage: Stage = normalizeStageParam(raw.stage) ?? defaultStage;
    const open_call = openCalls.get(raw.lead_id) ?? null;
    const deal = dealsByLead.get(raw.lead_id) ?? null;
    const step = salesStep(
      {
        stage,
        owner_id: raw.owner_id,
        later_on: raw.later_on,
        has_open_call: open_call !== null,
      },
      today,
    );
    const waiting_minutes = raw.taken_at
      ? workingMinutesBetween(raw.given_at, raw.taken_at, hours)
      : step === 'new'
        ? workingMinutesBetween(raw.given_at, currentIso, hours)
        : 0;
    const locked = !stageOpen(stage);
    const effectiveBrandId =
      raw.brand_id ?? suggestedBrand(storedServiceFit(raw.service_fit), activeBrands);
    const brand = effectiveBrandId !== null ? brandById.get(effectiveBrandId) : undefined;
    const lost_reason = deal
      ? deal.lost_reason
      : stage === 'LOST'
        ? (lostReasonByLead.get(raw.lead_id) ?? '')
        : '';

    byStep[step].push({
      lead_id: raw.lead_id,
      name: raw.name,
      entered_at: raw.entered_at,
      stage,
      step,
      handoff_id: raw.handoff_id,
      note: raw.note,
      source: raw.source,
      requested:
        raw.requested_owner_id !== null
          ? { id: raw.requested_owner_id, name: raw.requested_owner_name ?? '' }
          : null,
      owner: raw.owner_id !== null ? { id: raw.owner_id, name: raw.owner_name ?? '' } : null,
      given_by: raw.given_by,
      given_at: raw.given_at,
      taken_at: raw.taken_at ?? null,
      later_on: raw.later_on ?? null,
      updated_at: raw.updated_at ?? null,
      opportunity_updated_at: raw.opportunity_updated_at ?? null,
      expected_value: raw.expected_value ?? null,
      expected_currency: raw.expected_currency ?? null,
      expected_close_date: raw.expected_close_date ?? null,
      confidence: raw.confidence ?? null,
      close_date_pushes: raw.close_date_pushes ?? 0,
      sales_next_step: raw.sales_next_step ?? '',
      sales_next_step_at: raw.sales_next_step_at ?? null,
      waiting_minutes,
      wait_state: waitState(waiting_minutes, hours.answer_within_minutes),
      open_call,
      deal,
      lost_reason,
      contact_name: raw.contact_name,
      contact_role: raw.contact_role,
      contact_phone: locked ? '' : raw.contact_phone,
      contact_email: locked ? '' : raw.contact_email,
      brand_id: brand?.id ?? null,
      brand_name: brand?.name ?? '',
      brand_colour: brand?.colour ?? '',
      score: raw.score ?? null,
    });
  }

  if (options.focus) {
    byStep.call = byStep.call.filter((row) =>
      salesCallFocus(row.open_call!, row.owner?.id ?? null, hours, today, nowMs, options.caller) === options.focus,
    );
  }
  // Order each tab per spec:
  // new: waiting_minutes DESC, given_at ASC, score DESC
  byStep.new.sort(
    (a, b) =>
      b.waiting_minutes - a.waiting_minutes ||
      a.given_at.localeCompare(b.given_at) ||
      (b.score ?? -1) - (a.score ?? -1),
  );
  // call: call time ASC
  byStep.call.sort((a, b) =>
    (a.open_call?.scheduled_at ?? '').localeCompare(b.open_call?.scheduled_at ?? ''),
  );
  // later: date ASC
  byStep.later.sort((a, b) => (a.later_on ?? '').localeCompare(b.later_on ?? ''));
  // schedule, offer, closed: hand-off time DESC, newest first
  const byNewestHandoff = (a: SalesLeadRow, b: SalesLeadRow) =>
    b.given_at.localeCompare(a.given_at) || b.handoff_id - a.handoff_id;
  byStep.schedule.sort(byNewestHandoff);
  byStep.offer.sort(byNewestHandoff);
  byStep.closed.sort(byNewestHandoff);

  const counts: Record<SalesStep, number> = {
    new: byStep.new.length,
    schedule: byStep.schedule.length,
    call: byStep.call.length,
    offer: byStep.offer.length,
    later: byStep.later.length,
    closed: byStep.closed.length,
  };
  const open_count = counts.new + counts.schedule + counts.call + counts.offer + counts.later;

  const rows: SalesLeadRow[] = [];
  for (const step of salesSteps) {
    if (step === 'closed') {
      rows.push(...byStep.closed.slice(0, 200));
    } else {
      rows.push(...byStep[step]);
    }
  }

  return {
    rows,
    // Slot selection must see bookings hidden by the owner, tab or suggestion filter.
    busy_isos: openCallRows
      .filter(c => !options.caller || c.caller_id === options.caller)
      .map(c => c.scheduled_at),
    counts,
    open_count,
    who,
    today,
    working_hours: hours,
    currencies,
    sales_people: listSalesPeople(db, projectId),
  };
}

function loadLeadAndHandoff(db: DB, projectId: number, leadId: number) {
  const lead = db
    .prepare('SELECT id, name, archived_at FROM leads WHERE id=? AND project_id=?')
    .get(leadId, projectId) as
    | { id: number; name: string; archived_at: string | null }
    | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');
  if (lead.archived_at) throw new HttpError(409, 'This company is archived.');

  const handoff = db
    .prepare(
      `SELECT h.id, h.owner_id, a.name AS owner_name, h.given_by_id, h.taken_at, h.later_on, h.updated_at
       FROM sales_handoffs h
       LEFT JOIN accounts a ON a.id = h.owner_id
       WHERE h.project_id = ? AND h.lead_id = ?`,
    )
    .get(projectId, leadId) as
    | {
        id: number;
        owner_id: number | null;
        owner_name: string | null;
        given_by_id: number | null;
        taken_at: string | null;
        later_on: string | null;
        updated_at: string | null;
        expected_value: number | null;
        expected_currency: string | null;
        expected_close_date: string | null;
        confidence: DealConfidence | null;
        close_date_pushes: number;
        sales_next_step: string;
        sales_next_step_at: string | null;
      }
    | undefined;
  if (!handoff) throw new HttpError(409, 'Give this company to Sales first.');
  return { lead, handoff };
}

/** The caller holds the transaction through the version check and write. */
export function setSalesOwner(
  db: DB,
  project: Project,
  leadId: number,
  accountId: number | null,
  expected: string | null,
  user: User,
  clock: () => number,
): void {
  if (user.role !== 'admin') throw new HttpError(403, 'Only a Manager can assign a Sales owner.');
  const { lead, handoff } = loadLeadAndHandoff(db, project.id, leadId);
  if ((handoff.updated_at ?? null) !== expected) {
    throw new HttpError(409, 'Someone else changed this. Refresh first.');
  }

  let target: { id: number; name: string } | null = null;
  if (accountId !== null) {
    target = activeSalesAccountInProject(db, project.id, accountId);
    if (!target) {
      throw new HttpError(400, 'Choose an active Sales person on this project.');
    }
  }

  const stamp = new Date(clock()).toISOString();
  db.prepare(
    `UPDATE sales_handoffs
     SET owner_id = ?,
         taken_at = CASE WHEN ? IS NOT NULL AND taken_at IS NULL THEN ? ELSE taken_at END,
         updated_at = ?
     WHERE project_id = ? AND lead_id = ?`,
  ).run(target?.id ?? null, target?.id ?? null, stamp, stamp, project.id, lead.id);

  audit(
    db,
    project.id,
    user.name,
    'sales.owner_changed',
    `${lead.name}: ${target ? target.name : 'No one'}`,
  );
}

/**
 * Step 7: Sales leads (take, schedule, call result, deal, lost reason, later) and workspace
 * working-hours settings.
 */
export function installSales(
  app: Express,
  db: DB,
  getProject: GetProject,
  clock: () => number = Date.now,
  options?: { onCallBooked?: (callId: number) => void },
) {
  const nowIso = () => new Date(clock()).toISOString();

  function assertSalesCanActOn(
    handoff: { owner_id: number | null; owner_name: string | null },
    user: User,
  ) {
    if (user.role === 'sales' && handoff.owner_id !== null && handoff.owner_id !== user.id) {
      throw new HttpError(403, (handoff.owner_name || 'Another Sales person') + ' has this company.');
    }
  }

  function atomicTakeUnowned(
    projectId: number,
    leadId: number,
    ownerId: number,
    stamp: string,
  ) {
    const result = db
      .prepare(
        `UPDATE sales_handoffs
         SET owner_id = ?, taken_at = ?, later_on = NULL, updated_at = ?
         WHERE project_id = ? AND lead_id = ? AND owner_id IS NULL`,
      )
      .run(ownerId, stamp, stamp, projectId, leadId);
    if (result.changes === 0) {
      const winner = db
        .prepare(
          `SELECT a.name AS owner_name
           FROM sales_handoffs h
           LEFT JOIN accounts a ON a.id = h.owner_id
           WHERE h.project_id = ? AND h.lead_id = ?`,
        )
        .get(projectId, leadId) as { owner_name: string | null } | undefined;
      throw new HttpError(409, (winner?.owner_name || 'Someone') + ' took this company first.');
    }
  }

  // Both legacy writers check the opportunity inside the transaction that saves the terms.
  function checkLegacyClose(project: number, lead: number, user: User, version?: string | null) {
    const rows = db
      .prepare(
        `SELECT o.owner_id, o.stage, o.updated_at, d.id AS matching_deal_id FROM opportunities o
         LEFT JOIN deals d ON d.project_id=o.project_id AND d.lead_id=o.lead_id
           AND d.id=o.legacy_deal_id AND d.outcome=o.stage AND d.monthly_value IS o.monthly_value
           AND d.currency=o.currency AND d.reason_code IS o.reason_code AND d.competitor_name=o.competitor_name
         WHERE o.project_id=? AND o.lead_id=? LIMIT 2`,
      )
      .all(project, lead) as Array<{
      owner_id: number | null;
      stage: string;
      matching_deal_id: number | null;
      updated_at: string;
    }>;
    if (rows.length > 1)
      throw new HttpError(409, 'Choose the deal to close in the company Deals list.');
    const current = rows[0];
    if (current && user.role === 'sales' && current.owner_id !== user.id)
      throw new HttpError(403, 'Only the deal owner or a Manager can change this deal.');
    if (current && current.stage !== 'OPEN' && current.matching_deal_id === null)
      throw new HttpError(409, 'This opportunity has already closed.');
    if ((current?.updated_at ?? null) !== (version ?? null))
      throw new HttpError(409, 'This deal changed. Refresh first.');
    return current;
  }

  function upsertDealRow(
    projectId: number,
    leadId: number,
    deal: ValidatedDeal,
    user: User,
    stamp: string,
    existing: RawDealRow | undefined,
  ) {
    if (existing) {
      db.prepare(
        `UPDATE deals
         SET outcome=?, plan=?, setup_fee=?, monthly_value=?, minimum_term_months=?,
             currency=?, lost_reason=?, reason_code=?, competitor_name=?, updated_by=?, updated_at=?
         WHERE id=? AND project_id=?`,
      ).run(
        deal.outcome,
        deal.plan,
        deal.setup_fee,
        deal.monthly_value,
        deal.minimum_term_months,
        deal.currency,
        deal.lost_reason,
        deal.reason_code,
        deal.competitor_name,
        user.name,
        stamp,
        existing.id,
        projectId,
      );
    } else {
      db.prepare(
        `INSERT INTO deals
          (project_id, lead_id, outcome, plan, setup_fee, monthly_value, minimum_term_months,
           currency, lost_reason, reason_code, competitor_name, created_by_id, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        projectId,
        leadId,
        deal.outcome,
        deal.plan,
        deal.setup_fee,
        deal.monthly_value,
        deal.minimum_term_months,
        deal.currency,
        deal.lost_reason,
        deal.reason_code,
        deal.competitor_name,
        user.id,
        user.name,
        stamp,
        user.name,
        stamp,
      );
    }
  }

  // -------------------------------------------------------------------------
  // 1. GET /api/projects/:projectId/sales?who=all|mine|<accountId>
  // -------------------------------------------------------------------------
  app.get('/api/projects/:projectId/sales', salesOrAdmin, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const { who = 'all', tab, sort, focus } = salesFilters.parse(req.query);

    let filterOwnerId: number | null = null;
    if (who === 'mine') {
      filterOwnerId = req.user.id;
    } else if (who !== 'all' && who !== 'none') {
      if (req.user.role !== 'admin') {
        throw new HttpError(400, 'Choose all or mine.');
      }
      if (!/^[1-9]\d*$/.test(who)) {
        throw new HttpError(400, 'Invalid filter.');
      }
      filterOwnerId = Number(who);
    }

    const viewer = req.viewAs ?? req.user;
    const data = listSalesLeads(db, project.id, {
      who,
      filterOwnerId,
      clock,
      focus,
      caller: viewer.role === 'admin' ? undefined : viewer.id,
    });
    if (tab) data.rows = data.rows.filter((r) => r.step === tab);
    if (sort && sort !== 'updated')
      data.rows.sort((a, b) => a.name.localeCompare(b.name) * (sort === 'name_asc' ? 1 : -1));
    res.json(data);
  });

  // -------------------------------------------------------------------------
  // 2. GET /api/projects/:projectId/leads/:leadId/sales (any project member)
  // -------------------------------------------------------------------------
  app.get('/api/projects/:projectId/leads/:leadId/sales', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const exists = db
      .prepare('SELECT 1 FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id);
    if (!exists) throw new HttpError(404, 'Lead not found in this project.');
    res.json(readLeadSales(db, project.id, leadId, clock));
  });

  // -------------------------------------------------------------------------
  // 3. POST /api/projects/:projectId/leads/:leadId/sales/take (Sales only)
  // -------------------------------------------------------------------------
  function takeLead(project: Project, user: User, leadId: number) {
    if (user.role !== 'sales') throw new HttpError(403, 'Only Sales takes a lead.');
    const updated = db.transaction(() => {
      const { lead, handoff } = loadLeadAndHandoff(db, project.id, leadId);
      const stage = currentStage(db, project.id, lead.id);
      if (stage === 'WON' || stage === 'LOST') {
        throw new HttpError(409, 'This company is closed. Open the deal to change it.');
      }
      const stamp = nowIso();
      atomicTakeUnowned(project.id, lead.id, user.id, stamp);
      audit(db, project.id, user.name, 'sales.taken', lead.name);
      if (handoff.given_by_id !== null) {
        notifyLead(
          db,
          project.id,
          lead.id,
          'sales',
          user.name + ' took ' + lead.name + '.',
          handoff.given_by_id,
        );
      }
      return readLeadSales(db, project.id, lead.id, clock)!;
    })();
    return updated;
  }
  app.post('/api/projects/:projectId/leads/:leadId/sales/take', (req, res) => {
    if (req.user.role !== 'sales') {
      throw new HttpError(403, 'Only Sales takes a lead.');
    }
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);

    res.json(takeLead(project, req.user, leadId));
  });

  // -------------------------------------------------------------------------
  // 4. PUT /api/projects/:projectId/leads/:leadId/sales/owner (Manager only)
  // -------------------------------------------------------------------------
  app.put('/api/projects/:projectId/leads/:leadId/sales/owner', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const input = ownerBodySchema.parse(req.body);

    const updated = db.transaction(() => {
      setSalesOwner(
        db,
        project,
        leadId,
        input.account_id,
        input.updated_at ?? null,
        req.user,
        clock,
      );
      return readLeadSales(db, project.id, leadId, clock)!;
    })();
    res.json(updated);
  });

  // -------------------------------------------------------------------------
  // 5. POST /api/projects/:projectId/leads/:leadId/sales/calls (Schedule/move)
  // -------------------------------------------------------------------------
  function bookCall(project: Project, user: User, leadId: number, body: unknown) {
    const input = scheduleBodySchema.parse(body);

    const updated = db
      .transaction(() => {
        const { lead, handoff } = loadLeadAndHandoff(db, project.id, leadId);
        assertSalesCanActOn(handoff, user);

        let callerId: number;
        if (user.role === 'sales') {
          if (input.caller_id !== undefined && input.caller_id !== user.id) {
            throw new HttpError(403, 'Sales can only book calls for themselves.');
          }
          callerId = user.id;
        } else {
          if (input.caller_id === undefined) {
            throw new HttpError(400, 'Choose who calls.');
          }
          const caller = activeSalesAccountInProject(db, project.id, input.caller_id);
          if (!caller) {
            throw new HttpError(400, 'Choose an active Sales person on this project.');
          }
          callerId = caller.id;
        }

        const booking = submission(db, project.id, lead.id, user.id, 'booking', input);
        // Return the current projection, including the original call's final status.
        // Never move a call back or enqueue a second calendar notification on retry.
        if (booking.previous)
          return { sales: readLeadSales(db, project.id, lead.id, clock)!, newCallId: null };
        if (input.updated_at !== undefined && input.updated_at !== handoff.updated_at)
          throw new HttpError(409, 'Sales details changed. Refresh before booking.');
        const stage = currentStage(db, project.id, lead.id);
        if (stage === 'WON' || stage === 'LOST') {
          throw new HttpError(409, 'This company is closed. Open the deal to change it.');
        }
        if (!scheduleAllowedStages.has(stage)) {
          throw new HttpError(409, 'A call cannot be booked at this stage.');
        }
        assertNotPartner(db, project.id, lead.id);

        const hours = readWorkingHours(db);
        if (handoff.later_on && handoff.later_on > calendarDayInWorkingHours(clock(), hours))
          throw new HttpError(409, 'This company is set to Later. Refresh before booking.');
        const scheduledIso = validateScheduledSlot(input.scheduled_at, clock(), hours);
        const previousOpen = db
          .prepare(
            `SELECT id, scheduled_at, channel, caller_id FROM sales_calls
             WHERE project_id = ? AND lead_id = ? AND status = 'SCHEDULED'`,
          )
          .get(project.id, lead.id) as
          Pick<RawCallRow, 'id' | 'scheduled_at' | 'channel' | 'caller_id'> | undefined;
        if (
          previousOpen &&
          previousOpen.scheduled_at === scheduledIso &&
          previousOpen.channel === input.channel &&
          previousOpen.caller_id === callerId
        ) {
          booking.record(previousOpen.id);
          return { sales: readLeadSales(db, project.id, lead.id, clock)!, newCallId: null };
        }
        if (previousOpen?.id !== input.replaces_call_id)
          throw new HttpError(409, 'The booking changed. Refresh before moving the call.');
        const stamp = nowIso();

        if (handoff.owner_id === null) {
          atomicTakeUnowned(project.id, lead.id, callerId, stamp);
        } else {
          db.prepare(
            `UPDATE sales_handoffs
             SET owner_id = ?, taken_at = COALESCE(taken_at, ?), later_on = NULL, updated_at = ?
             WHERE project_id = ? AND lead_id = ?`,
          ).run(
            user.role === 'admin' ? callerId : handoff.owner_id,
            stamp,
            stamp,
            project.id,
            lead.id,
          );
        }

        const movedCount = db
          .prepare(
            `UPDATE sales_calls
             SET status = 'MOVED', closed_at = ?
             WHERE project_id = ? AND lead_id = ? AND status = 'SCHEDULED'`,
          )
          .run(stamp, project.id, lead.id).changes;

        let newCallId = 0;
        try {
          newCallId = Number(
            db
              .prepare(
                `INSERT INTO sales_calls
                  (project_id, lead_id, scheduled_at, channel, caller_id, status, created_by_id, created_by, created_at, replaces_call_id)
                 VALUES (?, ?, ?, ?, ?, 'SCHEDULED', ?, ?, ?, ?)`,
              )
              .run(
                project.id,
                lead.id,
                scheduledIso,
                input.channel,
                callerId,
                user.id,
                user.name,
                stamp,
                previousOpen?.id ?? null,
              ).lastInsertRowid,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (/UNIQUE/i.test(msg)) {
            throw new HttpError(409, 'A call is already booked for this company.');
          }
          throw err;
        }

        if (stage !== 'CALL_BOOKED') {
          moveSalesStage(db, {
            projectId: project.id,
            leadId: lead.id,
            to: 'CALL_BOOKED',
            from: stage,
            user,
            at: stamp,
          });
        }

        audit(
          db,
          project.id,
          user.name,
          movedCount > 0 ? 'sales.call_moved' : 'sales.call_scheduled',
          `${lead.name}: ${input.channel} at ${scheduledIso}`,
        );
        booking.record(newCallId);
        return { sales: readLeadSales(db, project.id, lead.id, clock)!, newCallId };
      })
      .immediate();
    if (updated.newCallId) options?.onCallBooked?.(updated.newCallId);
    return updated;
  }
  app.post('/api/projects/:projectId/leads/:leadId/sales/calls', salesOrAdmin, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    res.status(201).json(bookCall(project, req.user, leadId, req.body).sales);
  });

  // -------------------------------------------------------------------------
  // 6. POST /api/projects/:projectId/leads/:leadId/sales/calls/:callId/result
  // -------------------------------------------------------------------------
  function recordCallResult(
    project: Project,
    user: User,
    leadId: number,
    callId: number,
    body: unknown,
  ) {
    const input = callResultBodySchema.parse(body);

    const updated = db.transaction(() => {
      const { lead, handoff } = loadLeadAndHandoff(db, project.id, leadId);
      assertSalesCanActOn(handoff, user);

      if (input.result === 'WON' || input.result === 'LOST')
        checkLegacyClose(project.id, lead.id, user, input.opportunity_updated_at);

      const call = db
        .prepare(
          `SELECT id, caller_id, channel, status
               FROM sales_calls
               WHERE id = ? AND project_id = ? AND lead_id = ?`,
        )
        .get(callId, project.id, lead.id) as
        | { id: number; caller_id: number; channel: SalesCallChannel; status: SalesCallStatus }
        | undefined;
      if (!call) throw new HttpError(404, 'Call not found.');
      if (call.status !== 'SCHEDULED') {
        throw new HttpError(409, 'There is no booked call to record.');
      }

      const hours = readWorkingHours(db);
      const currencies = readDealCurrencies(db);
      const nowMs = clock();
      const stamp = new Date(nowMs).toISOString();
      const stage = currentStage(db, project.id, lead.id);

      let callLogOutcome: CallOutcome;
      let nextActionAt: string | null = null;
      let nextSlot: { scheduled_at: string; channel: SalesCallChannel } | null = null;
      let validatedLaterOn: string | null = null;
      let validatedDeal: ValidatedDeal | null = null;

      if (input.result === 'OFFER') {
        callLogOutcome = 'INTERESTED';
      } else if (input.result === 'WON') {
        if (!input.deal) throw new HttpError(400, 'Enter the deal details.');
        validatedDeal = validateDealInput({ ...input.deal, outcome: 'WON' }, currencies);
        callLogOutcome = 'INTERESTED';
      } else if (input.result === 'LOST') {
        if (!input.deal?.lost_reason?.trim() && !input.deal?.reason_code?.trim()) {
          throw new HttpError(400, 'Write why it was lost.');
        }
        validatedDeal = validateDealInput({ ...input.deal, outcome: 'LOST' }, currencies);
        callLogOutcome = 'NOT_INTERESTED';
      } else if (input.result === 'LATER') {
        if (!input.later_on) {
          throw new HttpError(400, 'Choose when to try again.');
        }
        validatedLaterOn = validateLaterDate(input.later_on, nowMs, hours);
        callLogOutcome = 'CALLBACK';
        nextActionAt = validatedLaterOn;
      } else {
        // NO_ANSWER
        if (!input.next_slot) {
          throw new HttpError(400, 'Choose when to try again.');
        }
        const rawSlot =
          typeof input.next_slot === 'string'
            ? { scheduled_at: input.next_slot, channel: call.channel }
            : {
                scheduled_at: input.next_slot.scheduled_at,
                channel: input.next_slot.channel ?? call.channel,
              };
        nextSlot = {
          scheduled_at: validateScheduledSlot(rawSlot.scheduled_at, nowMs, hours),
          channel: rawSlot.channel,
        };
        callLogOutcome = 'NO_ANSWER';
      }

      const callLogId = recordCall(
        db,
        project,
        { id: lead.id, name: lead.name },
        { outcome: callLogOutcome, notes: input.notes, next_action_at: nextActionAt },
        user.name,
        user.id,
      );

      db.prepare(
        `UPDATE sales_calls
             SET status = 'DONE', result = ?, call_log_id = ?, closed_at = ?
             WHERE id = ? AND project_id = ? AND lead_id = ?`,
      ).run(input.result, callLogId, stamp, call.id, project.id, lead.id);

      let bookedNextCallId = 0;
      if (input.result === 'OFFER') {
        db.prepare(
          'UPDATE sales_handoffs SET later_on = NULL, updated_at = ? WHERE project_id = ? AND lead_id = ?',
        ).run(stamp, project.id, lead.id);
        if (stage !== 'PROPOSAL') {
          moveSalesStage(db, {
            projectId: project.id,
            leadId: lead.id,
            to: 'PROPOSAL',
            from: stage,
            user,
            at: stamp,
          });
        }
      } else if (input.result === 'WON' && validatedDeal) {
        const existing = db
          .prepare('SELECT * FROM deals WHERE project_id = ? AND lead_id = ?')
          .get(project.id, lead.id) as RawDealRow | undefined;
        upsertDealRow(project.id, lead.id, validatedDeal, user, stamp, existing);
        db.prepare(
          'UPDATE sales_handoffs SET later_on = NULL, updated_at = ? WHERE project_id = ? AND lead_id = ?',
        ).run(stamp, project.id, lead.id);
        if (stage !== 'WON') {
          moveSalesStage(db, {
            projectId: project.id,
            leadId: lead.id,
            to: 'WON',
            from: stage,
            user,
            at: stamp,
          });
        }
      } else if (input.result === 'LOST' && validatedDeal) {
        const existing = db
          .prepare('SELECT * FROM deals WHERE project_id = ? AND lead_id = ?')
          .get(project.id, lead.id) as RawDealRow | undefined;
        upsertDealRow(project.id, lead.id, validatedDeal, user, stamp, existing);
        db.prepare(
          'UPDATE sales_handoffs SET later_on = NULL, updated_at = ? WHERE project_id = ? AND lead_id = ?',
        ).run(stamp, project.id, lead.id);
        if (stage !== 'LOST') {
          moveSalesStage(db, {
            projectId: project.id,
            leadId: lead.id,
            to: 'LOST',
            from: stage,
            reason: validatedDeal.lost_reason || validatedDeal.reason_code || '',
            user,
            at: stamp,
          });
        }
      } else if (input.result === 'LATER' && validatedLaterOn) {
        db.prepare(
          'UPDATE sales_handoffs SET later_on = ?, updated_at = ? WHERE project_id = ? AND lead_id = ?',
        ).run(validatedLaterOn, stamp, project.id, lead.id);
        if (stage !== 'LATER') {
          moveSalesStage(db, {
            projectId: project.id,
            leadId: lead.id,
            to: 'LATER',
            from: stage,
            user,
            at: stamp,
          });
        }
      } else if (input.result === 'NO_ANSWER' && nextSlot) {
        bookedNextCallId = Number(
          db
            .prepare(
              `INSERT INTO sales_calls
                    (project_id, lead_id, scheduled_at, channel, caller_id, status, created_by_id, created_by, created_at, replaces_call_id)
                   VALUES (?, ?, ?, ?, ?, 'SCHEDULED', ?, ?, ?, NULL)`,
            )
            .run(
              project.id,
              lead.id,
              nextSlot.scheduled_at,
              nextSlot.channel,
              call.caller_id,
              user.id,
              user.name,
              stamp,
            ).lastInsertRowid,
        );
        if (stage !== 'CALL_BOOKED') {
          moveSalesStage(db, {
            projectId: project.id,
            leadId: lead.id,
            to: 'CALL_BOOKED',
            from: stage,
            user,
            at: stamp,
          });
        }
      }

      const detailParts = [lead.name + ': ' + salesCallResultLabels[input.result]];
      if (validatedDeal) detailParts.push(dealAuditSummary(validatedDeal));
      if (validatedLaterOn) detailParts.push(validatedLaterOn);
      if (nextSlot) detailParts.push('next try ' + nextSlot.scheduled_at);
      audit(db, project.id, user.name, 'sales.call_result', detailParts.join(' · '));

      return { sales: readLeadSales(db, project.id, lead.id, clock)!, bookedNextCallId };
    })();
    if (updated.bookedNextCallId) options?.onCallBooked?.(updated.bookedNextCallId);
    return updated.sales;
  }
  app.post(
    '/api/projects/:projectId/leads/:leadId/sales/calls/:callId/result',
    salesOrAdmin,
    (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const leadId = positiveId(req.params.leadId);
      const callId = positiveId(req.params.callId);
      res.json(recordCallResult(project, req.user, leadId, callId, req.body));
    },
  );
  // -------------------------------------------------------------------------
  // 7. PUT /api/projects/:projectId/leads/:leadId/sales/deal
  // -------------------------------------------------------------------------
  app.put('/api/projects/:projectId/leads/:leadId/sales/deal', salesOrAdmin, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const input = dealBodySchema.parse(req.body);

    const updated = db.transaction(() => {
      const { lead, handoff } = loadLeadAndHandoff(db, project.id, leadId);
      assertSalesCanActOn(handoff, req.user);

      const stage = currentStage(db, project.id, lead.id);
      const opportunity = checkLegacyClose(project.id, lead.id, req.user, input.opportunity_updated_at ?? input.updated_at);
      if (!dealAllowedStages.has(stage)) {
        throw new HttpError(
          409,
          'A deal can be saved from Proposal, Won or Lost, or from a call result.',
        );
      }

      const currencies = readDealCurrencies(db);
      const validated = validateDealInput(input, currencies);
      const existing = db
        .prepare('SELECT * FROM deals WHERE project_id = ? AND lead_id = ?')
        .get(project.id, lead.id) as RawDealRow | undefined;

      // Reopened terms are hidden. Their current opportunity version was checked above.
      if (existing && (opportunity?.stage !== 'OPEN' || !input.opportunity_updated_at || input.updated_at)) {
        if (!input.updated_at || input.updated_at !== existing.updated_at) {
          throw new HttpError(409, 'Someone else updated this deal. Refresh first.');
        }
      }

      const stamp = nowIso();
      if (handoff.owner_id === null && req.user.role === 'sales') {
        atomicTakeUnowned(project.id, lead.id, req.user.id, stamp);
      }

      upsertDealRow(project.id, lead.id, validated, req.user, stamp, existing);

      db.prepare(
        `UPDATE sales_calls
         SET status = 'CANCELLED', closed_at = ?
         WHERE project_id = ? AND lead_id = ? AND status = 'SCHEDULED'`,
      ).run(stamp, project.id, lead.id);

      db.prepare(
        'UPDATE sales_handoffs SET later_on = NULL, updated_at = ? WHERE project_id = ? AND lead_id = ?',
      ).run(stamp, project.id, lead.id);

      if (stage !== validated.outcome) {
        moveSalesStage(db, {
          projectId: project.id,
          leadId: lead.id,
          to: validated.outcome,
          from: stage,
          reason:
            validated.outcome === 'LOST'
              ? validated.lost_reason || validated.reason_code || ''
              : '',
          user: req.user,
          at: stamp,
        });
      }

      const nextSummary = dealAuditSummary(validated);
      const detail = existing
        ? `${lead.name}: ${dealAuditSummary(existing)} → ${nextSummary}`
        : `${lead.name}: ${nextSummary}`;
      audit(db, project.id, req.user.name, 'sales.deal_saved', detail);

      return readLeadSales(db, project.id, lead.id, clock)!;
    })();
    res.json(updated);
  });

  // -------------------------------------------------------------------------
  // 8. POST /api/projects/:projectId/leads/:leadId/sales/later
  // -------------------------------------------------------------------------
  app.post('/api/projects/:projectId/leads/:leadId/sales/later', salesOrAdmin, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const updated = setLater(project, req.user, leadId, req.body);
    res.json(updated);
  });

  function setLater(project: Project, user: User, leadId: number, body: unknown) {
    if (user.role === 'researcher') throw new HttpError(403, 'You cannot make this change.');
    const input = laterBodySchema.parse(body);

    const updated = db.transaction(() => {
      const { lead, handoff } = loadLeadAndHandoff(db, project.id, leadId);
      assertSalesCanActOn(handoff, user);

      const stage = currentStage(db, project.id, lead.id);
      if (stage === 'WON' || stage === 'LOST') {
        throw new HttpError(409, 'This company is closed. Open the deal to change it.');
      }
      if (!laterAllowedStages.has(stage)) {
        throw new HttpError(409, 'This company cannot be set to Later from its current stage.');
      }

      const hours = readWorkingHours(db);
      const laterOn = validateLaterDate(input.later_on, clock(), hours);
      const stamp = nowIso();

      if (handoff.owner_id === null && user.role === 'sales') {
        const result = db
          .prepare(
            `UPDATE sales_handoffs
             SET owner_id = ?, taken_at = ?, later_on = ?, updated_at = ?
             WHERE project_id = ? AND lead_id = ? AND owner_id IS NULL`,
          )
          .run(user.id, stamp, laterOn, stamp, project.id, lead.id);
        if (result.changes === 0) {
          const winner = db
            .prepare(
              `SELECT a.name AS owner_name FROM sales_handoffs h
               LEFT JOIN accounts a ON a.id = h.owner_id
               WHERE h.project_id = ? AND h.lead_id = ?`,
            )
            .get(project.id, lead.id) as { owner_name: string | null } | undefined;
          throw new HttpError(409, (winner?.owner_name || 'Someone') + ' took this company first.');
        }
      } else {
        db.prepare(
          'UPDATE sales_handoffs SET later_on = ?, updated_at = ? WHERE project_id = ? AND lead_id = ?',
        ).run(laterOn, stamp, project.id, lead.id);
      }

      db.prepare(
        `UPDATE sales_calls
         SET status = 'CANCELLED', closed_at = ?
         WHERE project_id = ? AND lead_id = ? AND status = 'SCHEDULED'`,
      ).run(stamp, project.id, lead.id);

      moveSalesStage(db, {
        projectId: project.id,
        leadId: lead.id,
        to: 'LATER',
        from: stage,
        user,
        at: stamp,
      });

      audit(db, project.id, user.name, 'sales.later', `${lead.name}: ${laterOn}`);
      return readLeadSales(db, project.id, lead.id, clock)!;
    })();
    return updated;
  }

  // -------------------------------------------------------------------------
  // 8b. GET /api/projects/:projectId/sales/reasons-summary
  // -------------------------------------------------------------------------
  app.get('/api/projects/:projectId/sales/reasons-summary', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const raw = req.query as Record<string, unknown>;
    const rawFrom = typeof raw.from === 'string' ? raw.from.trim() : '';
    const rawTo = typeof raw.to === 'string' ? raw.to.trim() : '';
    const rawTz = typeof raw.tz === 'string' ? raw.tz.trim() : undefined;

    let tz: ParsedTimeZone;
    if (!rawTz) {
      const defaultZone = savedWorkspaceZone(db) ?? readWorkingHours(db).time_zone;
      tz = parseTimeZone(defaultZone) ?? parseTimeZone('UTC')!;
    } else {
      const parsedTz = tzSchema.safeParse(rawTz);
      if (!parsedTz.success) throw new HttpError(400, 'Unknown timezone.');
      tz = parsedTz.data;
    }
    const tzName = tz.kind === 'iana' ? tz.zone : tz.raw;

    let fromDay: string | null = null;
    let toDay: string | null = null;
    let fromIso: string | null = null;
    let toIso: string | null = null;

    if (rawFrom || rawTo) {
      if (!rawFrom || !rawTo) {
        throw new HttpError(400, 'Provide both from and to dates.');
      }
      const parsedFrom = calendarDay.safeParse(rawFrom);
      if (!parsedFrom.success) throw new HttpError(400, 'Use a valid YYYY-MM-DD date for from.');
      const parsedTo = calendarDay.safeParse(rawTo);
      if (!parsedTo.success) throw new HttpError(400, 'Use a valid YYYY-MM-DD date for to.');
      fromDay = parsedFrom.data;
      toDay = parsedTo.data;
      if (fromDay > toDay) {
        throw new HttpError(400, 'The end date cannot be earlier than the start date.');
      }
      const [fy, fm, fd] = fromDay.split('-').map(Number);
      const [ty, tm, td] = toDay.split('-').map(Number);
      const spanDays =
        Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000) + 1;
      if (spanDays > 370) {
        throw new HttpError(400, 'Choose a date range of 370 days or fewer.');
      }
      fromIso = dayStartIsoInTimeZone(fy, fm, fd, tz, 0);
      toIso = dayStartIsoInTimeZone(ty, tm, td, tz, 1);
    }

    const whereDate =
      fromIso && toIso
        ? 'AND julianday(e.created_at) >= julianday(?) AND julianday(e.created_at) < julianday(?)'
        : '';
    const params: unknown[] = fromIso && toIso ? [project.id, fromIso, toIso] : [project.id];

    const dealRows = db
      .prepare(
        `SELECT d.outcome, d.reason_code, d.competitor_name
         FROM deals d
         JOIN lead_status_events e
           ON e.id = (
             SELECT MAX(s.id) FROM lead_status_events s
             WHERE s.project_id = d.project_id AND s.lead_id = d.lead_id AND s.to_status = d.outcome
           )
         WHERE d.project_id = ?
           AND d.outcome IN ('WON', 'LOST')
           ${whereDate}
           AND (
             SELECT s2.to_status FROM lead_status_events s2
             WHERE s2.project_id = d.project_id AND s2.lead_id = d.lead_id
             ORDER BY s2.id DESC LIMIT 1
           ) = d.outcome`,
      )
      .all(...params) as Array<{
      outcome: DealOutcome;
      reason_code: string | null;
      competitor_name: string;
    }>;

    const wonCounts = new Map<string, number>();
    const lostCounts = new Map<string, number>();
    const compCounts = new Map<string, { label: string; count: number }>();
    let wonTotal = 0;
    let lostTotal = 0;

    for (const row of dealRows) {
      const reason = row.reason_code?.trim() || 'Unspecified';
      if (row.outcome === 'WON') {
        wonTotal++;
        wonCounts.set(reason, (wonCounts.get(reason) ?? 0) + 1);
      } else {
        lostTotal++;
        lostCounts.set(reason, (lostCounts.get(reason) ?? 0) + 1);
      }
      const comp = (row.competitor_name ?? '').trim();
      if (comp) {
        const key = comp.toLowerCase();
        const prev = compCounts.get(key);
        if (prev) prev.count += 1;
        else compCounts.set(key, { label: comp, count: 1 });
      }
    }

    const sortReasons = (map: Map<string, number>): ReasonCount[] =>
      [...map.entries()]
        .sort(([ra, ca], [rb, cb]) => cb - ca || ra.localeCompare(rb))
        .map(([reason, count]) => ({ reason, count }));

    const competitors: CompetitorCount[] = [...compCounts.values()]
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .map((entry) => ({ competitor: entry.label, count: entry.count }));

    const body: DealReasonsSummary = {
      from: fromDay,
      to: toDay,
      tz: tzName,
      won: sortReasons(wonCounts),
      lost: sortReasons(lostCounts),
      won_total: wonTotal,
      lost_total: lostTotal,
      competitors,
    };
    res.json(body);
  });

  // -------------------------------------------------------------------------
  // 9 & 10. GET / PUT /api/settings/working-hours
  // -------------------------------------------------------------------------
  app.get('/api/settings/working-hours', (_req, res) => {
    res.json(readWorkingHours(db));
  });

  app.put('/api/settings/working-hours', adminOnly, (req, res) => {
    const next = parseWorkingHours(req.body);
    db.transaction(() => {
      db.prepare(
        'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      ).run(WORKING_HOURS_KEY, JSON.stringify(next));
      audit(
        db,
        null,
        req.user.name,
        'sales.working_hours_updated',
        `${next.start}–${next.end} (${next.time_zone}), answer within ${next.answer_within_minutes}m`,
      );
    })();
    res.json(next);
  });
  return { setLater, takeLead, bookCall, recordCallResult };
}

export function parseWorkingHours(body: unknown) {
  const input = workingHoursBodySchema.parse(body);
  const tz = parseTimeZone(input.time_zone);
  if (!tz || tz.kind !== 'iana') {
    throw new HttpError(400, 'Enter a valid IANA time zone (for example, Asia/Dubai).');
  }
  const startMin = parseClockMinutes(input.start);
  const endMin = parseClockMinutes(input.end);
  if (startMin === null || endMin === null) {
    throw new HttpError(400, 'Enter start and end times as HH:MM.');
  }
  if (startMin >= endMin) {
    throw new HttpError(400, 'Start time must be before end time.');
  }
  const next: WorkingHours = {
    time_zone: tz.zone,
    days: [...new Set(input.days)].sort((a, b) => a - b),
    start: input.start,
    end: input.end,
    answer_within_minutes: input.answer_within_minutes,
  };
  return next;
}
