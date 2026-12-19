import type { DealConfidence } from './deal-fields';
import type { HandoffPerson, HandoffSource } from './handoff';
import { calendarDayInTimeZone, parseTimeZone } from './lead-filters';
import type { Stage } from './stages';

export const scheduleAllowedStages: ReadonlySet<Stage> = new Set([
  'REPLIED',
  'AUDIT_SENT',
  'CALL_BOOKED',
  'LATER',
]);

export const salesSteps = ['new', 'schedule', 'call', 'offer', 'later', 'closed'] as const;
export type SalesStep = (typeof salesSteps)[number];

export const SALES_TABS: ReadonlyArray<readonly [SalesStep, string]> = [
  ['new', 'New'],
  ['schedule', 'Call to schedule'],
  ['call', 'Call booked'],
  ['offer', 'Offer waiting'],
  ['later', 'Later'],
  ['closed', 'Won or lost'],
];

export const salesStepLabels: Record<SalesStep, string> = {
  new: 'New',
  schedule: 'Call to schedule',
  call: 'Call booked',
  offer: 'Offer waiting',
  later: 'Later',
  closed: 'Won or lost',
};

export const salesCallChannels = ['PHONE', 'VIDEO'] as const;
export type SalesCallChannel = (typeof salesCallChannels)[number];

export const salesCallStatuses = ['SCHEDULED', 'DONE', 'MOVED', 'CANCELLED'] as const;
export type SalesCallStatus = (typeof salesCallStatuses)[number];

export const salesCallResults = ['OFFER', 'WON', 'LOST', 'LATER', 'NO_ANSWER'] as const;
export type SalesCallResult = (typeof salesCallResults)[number];

export const salesCallResultLabels: Record<SalesCallResult, string> = {
  OFFER: 'Send an offer',
  WON: 'Won',
  LOST: 'Lost',
  LATER: 'Later',
  NO_ANSWER: 'No answer',
};

export const dealOutcomes = ['WON', 'LOST'] as const;
export type DealOutcome = (typeof dealOutcomes)[number];

export const LOST_REASON_OPTIONS = [
  'Price',
  'Timing',
  'Chose a competitor',
  'No budget',
  'No reply',
  'Not a fit',
  'Other',
] as const;
export type LostReasonCode = (typeof LOST_REASON_OPTIONS)[number];

export const WON_REASON_OPTIONS = [
  'Price',
  'Speed',
  'Quality of proof',
  'Relationship',
  'Other',
] as const;
export type WonReasonCode = (typeof WON_REASON_OPTIONS)[number];

export type DealReasonCode = LostReasonCode | WonReasonCode;

export interface ReasonCount {
  reason: string;
  count: number;
}

export interface CompetitorCount {
  competitor: string;
  count: number;
}

export interface DealReasonsSummary {
  from: string | null;
  to: string | null;
  tz: string;
  won: ReasonCount[];
  lost: ReasonCount[];
  won_total: number;
  lost_total: number;
  competitors: CompetitorCount[];
}

export type WaitState = 'ok' | 'nearly' | 'overdue';

export interface WorkingHours {
  /** IANA time zone name, e.g. Asia/Dubai. */
  time_zone: string;
  /** ISO weekdays: Monday = 1 .. Sunday = 7. */
  days: number[];
  /** HH:MM 24-hour local start time (inclusive). */
  start: string;
  /** HH:MM 24-hour local end time (exclusive). */
  end: string;
  /** Target minutes for Sales to take a new hand-off. */
  answer_within_minutes: number;
}

export const DEFAULT_WORKING_HOURS: WorkingHours = {
  time_zone: 'Asia/Dubai',
  days: [1, 2, 3, 4, 5],
  start: '09:00',
  end: '18:00',
  answer_within_minutes: 120,
};

export const DEFAULT_DEAL_CURRENCIES: readonly string[] = ['USD', 'AED', 'EUR', 'GBP'];

export interface SalesCall {
  id: number;
  scheduled_at: string;
  channel: SalesCallChannel;
  caller_id: number;
  caller_name: string;
  status: SalesCallStatus;
  result: SalesCallResult | null;
  call_log_id: number | null;
  created_by: string;
  created_at: string;
  closed_at: string | null;
}

export interface Deal {
  id: number;
  outcome: DealOutcome;
  plan: string;
  setup_fee: number | null;
  monthly_value: number | null;
  minimum_term_months: number | null;
  currency: string;
  lost_reason: string;
  reason_code?: DealReasonCode | null;
  competitor_name?: string;
  created_by: string;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
}

export interface LeadSales {
  lead_id: number;
  lead_name: string;
  stage: Stage;
  step: SalesStep;
  handoff_id: number;
  note: string;
  source: HandoffSource;
  incoming_message_id: number | null;
  call_log_id: number | null;
  requested: HandoffPerson | null;
  owner: HandoffPerson | null;
  given_by: string;
  given_at: string;
  taken_at: string | null;
  later_on: string | null;
  updated_at: string | null;
  expected_value?: number | null;
  expected_currency?: string | null;
  expected_close_date?: string | null;
  confidence?: DealConfidence | null;
  close_date_pushes?: number;
  sales_next_step?: string;
  sales_next_step_at?: string | null;
  waiting_minutes: number;
  wait_state: WaitState;
  open_call: SalesCall | null;
  calls: SalesCall[];
  opportunity_updated_at?: string | null;
  deal: Deal | null;
  lost_reason: string;
  today: string;
  working_hours: WorkingHours;
  currencies: string[];
}

export interface SalesLeadRow {
  entered_at?: string;
  lead_id: number;
  name: string;
  stage: Stage;
  step: SalesStep;
  handoff_id: number;
  note: string;
  source: HandoffSource;
  requested: HandoffPerson | null;
  owner: HandoffPerson | null;
  given_by: string;
  given_at: string;
  taken_at: string | null;
  later_on: string | null;
  updated_at: string | null;
  expected_value?: number | null;
  expected_currency?: string | null;
  expected_close_date?: string | null;
  confidence?: DealConfidence | null;
  close_date_pushes?: number;
  sales_next_step?: string;
  sales_next_step_at?: string | null;
  waiting_minutes: number;
  wait_state: WaitState;
  open_call: SalesCall | null;
  opportunity_updated_at?: string | null;
  deal: Deal | null;
  lost_reason: string;
  contact_name: string;
  contact_role: string;
  contact_phone: string;
  contact_email: string;
  brand_id: number | null;
  brand_name: string;
  brand_colour: string;
  score: number | null;
}

export interface SalesLeads {
  busy_isos: string[];
  rows: SalesLeadRow[];
  counts: Record<SalesStep, number>;
  open_count: number;
  who: string;
  today: string;
  working_hours: WorkingHours;
  currencies: string[];
  sales_people: Array<{ id: number; name: string; open_count: number }>;
}

export interface SalesStepInput {
  stage: Stage;
  owner_id: number | null;
  later_on: string | null;
  has_open_call: boolean;
}

/**
 * Classifies a Sales hand-off into its tab for a given calendar day (`YYYY-MM-DD`) in the
 * working-hours time zone. Pure: read at request time with no background job (D6).
 */
export function salesStep(row: SalesStepInput, today: string): SalesStep {
  if (row.stage === 'WON' || row.stage === 'LOST') return 'closed';
  if (row.later_on && row.later_on > today) return 'later';
  if (row.owner_id === null) return row.has_open_call ? 'call' : 'new';
  if (row.stage === 'PROPOSAL') return 'offer';
  if (row.has_open_call) return 'call';
  return 'schedule';
}

export function waitState(minutes: number, answerWithinMinutes: number): WaitState {
  if (minutes >= answerWithinMinutes) return 'overdue';
  if (minutes >= answerWithinMinutes * 0.75) return 'nearly';
  return 'ok';
}

export function waitLabel(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  if (safe < 60) return safe + ' min';
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function overdueLabel(answerWithinMinutes: number): string {
  if (answerWithinMinutes > 0 && answerWithinMinutes % 60 === 0) {
    const hrs = answerWithinMinutes / 60;
    return `Over ${hrs} working ${hrs === 1 ? 'hour' : 'hours'}`;
  }
  return `Over ${answerWithinMinutes} working minutes`;
}

/** Parses HH:MM (00:00..23:59) into minutes since midnight, or null if invalid. */
export function parseClockMinutes(value: string): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(zone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(zone, fmt);
  }
  return fmt;
}

export function wallClockPartsInZone(utcMs: number, zone: string) {
  const parts = partsFormatter(zone).formatToParts(new Date(utcMs));
  const num = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: num('year'),
    month: num('month'),
    day: num('day'),
    hour: num('hour') % 24,
    minute: num('minute'),
    second: num('second'),
  };
}

function zoneOffsetMs(utcMs: number, zone: string): number {
  const wholeSec = Math.floor(utcMs / 1000) * 1000;
  const p = wallClockPartsInZone(wholeSec, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - wholeSec;
}

/** Converts a local wall-clock time in an IANA zone to UTC epoch milliseconds (DST-aware). */
export function zonedWallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  zone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const t1 = guess - zoneOffsetMs(guess, zone);
  const t2 = guess - zoneOffsetMs(t1, zone);
  return t2;
}

/** ISO weekday for a calendar date (Monday = 1 .. Sunday = 7). */
function isoWeekday(year: number, month: number, day: number): number {
  const d = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return d === 0 ? 7 : d;
}

export function calendarDayInWorkingHours(
  nowMs: number,
  hours: WorkingHours,
  offsetDays = 0,
): string {
  const tz = parseTimeZone(hours.time_zone) ?? parseTimeZone(DEFAULT_WORKING_HOURS.time_zone)!;
  return calendarDayInTimeZone(nowMs, tz, offsetDays);
}

/**
 * Counts real elapsed minutes inside the configured working days and hours (in `hours.time_zone`).
 * DST-safe: computes each working day's `[start, end)` window as UTC instants and sums real overlap.
 * Returns 0 when `fromIso >= toIso` or inputs are invalid.
 */
export function workingMinutesBetween(
  fromIso: string,
  toIso: string,
  hours: WorkingHours,
): number {
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) return 0;

  const startMin = parseClockMinutes(hours.start);
  const endMin = parseClockMinutes(hours.end);
  if (startMin === null || endMin === null || startMin >= endMin) return 0;

  const daySet = new Set(hours.days.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7));
  if (daySet.size === 0) return 0;

  const startH = Math.floor(startMin / 60);
  const startM = startMin % 60;
  const endH = Math.floor(endMin / 60);
  const endM = endMin % 60;

  // Iterate local calendar days from 1 day before `from` to 1 day after `to` so DST / midnight
  // transitions never drop a partial window.
  const first = wallClockPartsInZone(fromMs, hours.time_zone);
  const last = wallClockPartsInZone(toMs, hours.time_zone);
  const cursor = new Date(Date.UTC(first.year, first.month - 1, first.day - 1));
  const limitMs = Date.UTC(last.year, last.month - 1, last.day + 1);

  let totalMs = 0;
  while (cursor.getTime() <= limitMs) {
    const y = cursor.getUTCFullYear();
    const m = cursor.getUTCMonth() + 1;
    const d = cursor.getUTCDate();
    if (daySet.has(isoWeekday(y, m, d))) {
      const winStart = zonedWallClockToUtcMs(y, m, d, startH, startM, hours.time_zone);
      const winEnd = zonedWallClockToUtcMs(y, m, d, endH, endM, hours.time_zone);
      if (winEnd > winStart) {
        const lo = Math.max(fromMs, winStart);
        const hi = Math.min(toMs, winEnd);
        if (hi > lo) totalMs += hi - lo;
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return Math.floor(totalMs / 60_000);
}

/** True when `iso` falls on a working day and within `[start, end)` in `hours.time_zone`. */
export function inWorkingHours(iso: string, hours: WorkingHours): boolean {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return false;
  const startMin = parseClockMinutes(hours.start);
  const endMin = parseClockMinutes(hours.end);
  if (startMin === null || endMin === null || startMin >= endMin) return false;
  const p = wallClockPartsInZone(ms, hours.time_zone);
  const wd = isoWeekday(p.year, p.month, p.day);
  if (!hours.days.includes(wd)) return false;
  const minuteOfDay = p.hour * 60 + p.minute + p.second / 60;
  return minuteOfDay >= startMin && minuteOfDay < endMin;
}

const fullDayNames: Record<number, string> = {
  1: 'Monday',
  2: 'Tuesday',
  3: 'Wednesday',
  4: 'Thursday',
  5: 'Friday',
  6: 'Saturday',
  7: 'Sunday',
};

export const shortDayNames: Record<number, string> = {
  1: 'Mon',
  2: 'Tue',
  3: 'Wed',
  4: 'Thu',
  5: 'Fri',
  6: 'Sat',
  7: 'Sun',
};

export function zoneShortLabel(zone: string): string {
  const clean = zone.trim();
  if (!clean) return 'UTC';
  if (/^(UTC|GMT)$/i.test(clean)) return clean.toUpperCase();
  const last = clean.split('/').pop() || clean;
  return last.replace(/_/g, ' ') + ' time';
}

function formatDayList(days: readonly number[]): string {
  const unique = [...new Set(days.filter((d) => d >= 1 && d <= 7))].sort((a, b) => a - b);
  if (unique.length === 0) return '';
  if (unique.length === 1) return fullDayNames[unique[0]];
  if (unique.length === 7) return 'every day';
  // Check straight contiguous run (e.g. Mon..Fri -> 1..5).
  let straight = true;
  for (let i = 1; i < unique.length; i++) {
    if (unique[i] !== unique[i - 1] + 1) {
      straight = false;
      break;
    }
  }
  if (straight) {
    return `${fullDayNames[unique[0]]} to ${fullDayNames[unique[unique.length - 1]]}`;
  }
  // Check cyclic contiguous run wrapping across Sunday (e.g. Sun..Thu -> [1,2,3,4,7]).
  const missing = [1, 2, 3, 4, 5, 6, 7].filter((d) => !unique.includes(d));
  let missingContiguous = true;
  for (let i = 1; i < missing.length; i++) {
    if (missing[i] !== missing[i - 1] + 1) {
      missingContiguous = false;
      break;
    }
  }
  if (missingContiguous && missing.length > 0) {
    const startDay = (missing[missing.length - 1] % 7) + 1;
    const endDay = missing[0] === 1 ? 7 : missing[0] - 1;
    return `${fullDayNames[startDay]} to ${fullDayNames[endDay]}`;
  }
  const names = unique.map((d) => fullDayNames[d]);
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/** Builds the refusal message from the active working-hours setting, e.g. "Calls are 09:00 to 18:00, Monday to Friday (Dubai time)." */
export function formatWorkingHoursMessage(hours: WorkingHours): string {
  return `Calls are ${hours.start} to ${hours.end}, ${formatDayList(hours.days)} (${zoneShortLabel(hours.time_zone)}).`;
}

const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatShortDay(yyyyMmDd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd.trim());
  if (!m) return yyyyMmDd;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return yyyyMmDd;
  return `${day} ${shortMonths[month - 1]}`;
}

export function formatSlotInZone(iso: string, zone: string, nowMs?: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const p = wallClockPartsInZone(ms, zone);
  const hhmm = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  if (nowMs !== undefined) {
    const today = wallClockPartsInZone(nowMs, zone);
    if (today.year === p.year && today.month === p.month && today.day === p.day) {
      return `Today ${hhmm}`;
    }
    const diffDays = Math.round(
      (Date.UTC(p.year, p.month - 1, p.day) - Date.UTC(today.year, today.month - 1, today.day)) /
        86_400_000,
    );
    if (diffDays > 0 && diffDays <= 6) {
      return `${shortDayNames[isoWeekday(p.year, p.month, p.day)]} ${hhmm}`;
    }
  }
  return `${p.day} ${shortMonths[p.month - 1]} ${hhmm}`;
}

/** Computes the next `count` free half-hour slots inside working hours (at least 5 minutes ahead). */
export function nextWorkingSlots(
  nowMs: number,
  hours: WorkingHours,
  count = 5,
  busyIsos: readonly string[] = [],
): Array<{ iso: string; label: string }> {
  const minMs = nowMs + 5 * 60_000;
  const maxMs = nowMs + 60 * 86_400_000;
  const busyMs = busyIsos.map((s) => Date.parse(s)).filter(Number.isFinite);

  // Round up to the next 30-minute boundary (using UTC minutes, aligned with zone half-hours).
  const stepMs = 30 * 60_000;
  let candidate = Math.ceil(minMs / stepMs) * stepMs;
  const slots: Array<{ iso: string; label: string }> = [];

  while (slots.length < count && candidate <= maxMs) {
    const iso = new Date(candidate).toISOString();
    if (inWorkingHours(iso, hours)) {
      const conflicts = busyMs.some((b) => Math.abs(b - candidate) < stepMs);
      if (!conflicts) {
        slots.push({ iso, label: formatSlotInZone(iso, hours.time_zone, nowMs) });
      }
    }
    candidate += stepMs;
  }
  return slots;
}

export function formatMoney(amount: number, currency: string): string {
  const formatted = amount.toLocaleString('en-US');
  const code = currency.toUpperCase();
  if (code === 'USD') return '$' + formatted;
  if (code === 'EUR') return '€' + formatted;
  if (code === 'GBP') return '£' + formatted;
  return `${code} ${formatted}`;
}
