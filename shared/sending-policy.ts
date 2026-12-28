import {
  calendarDayInTimeZone,
  calendarDayPartsInTimeZone,
  dayStartIsoInTimeZone,
  parseTimeZone,
  type ParsedTimeZone,
} from './lead-filters';

export const DAILY_CAP_MIN = 10;
export const DAILY_CAP_MAX = 50;
export const RAMP_CAP_MIN = 1;
export const RAMP_CAP_MAX = 50;
export const WARMUP_DAYS_MIN = 1;
export const WARMUP_DAYS_MAX = 90;
export const BOUNCE_PAUSE_PERCENT_MIN = 0.5;
export const BOUNCE_PAUSE_PERCENT_MAX = 10;
export const BOUNCE_MIN_SAMPLE_MIN = 20;
export const BOUNCE_MIN_SAMPLE_MAX = 500;
export const BOUNCE_WINDOW_DAYS_MIN = 1;
export const BOUNCE_WINDOW_DAYS_MAX = 30;
export const BOUNCE_RECENT_LIMIT_MIN = 1;
export const BOUNCE_RECENT_LIMIT_MAX = 50;
export const BOUNCE_RECENT_WINDOW_MIN = 5;
export const BOUNCE_RECENT_WINDOW_MAX = 200;
export const COOLDOWN_HOURS_MAX = 720;
export const REPEAT_WINDOW_DAYS_MAX = 90;
export const RESTART_STEPS_MAX = 14;

export function validRestartSteps(steps: number[]): boolean {
  return (
    steps.length >= 2 &&
    steps.length <= RESTART_STEPS_MAX &&
    steps.at(-1) === 100 &&
    steps.every((p, i) => Number.isInteger(p) && p > (steps[i - 1] ?? 0))
  );
}
export const EMAIL_TARGET_MIN = 10;
export const EMAIL_TARGET_MAX = 200;
export const EMAIL_RANGE_MIN = 1;
export const EMAIL_RANGE_MAX = 250;
export const REPLY_TARGET_MIN = 15;
export const REPLY_TARGET_MAX = 2880;
export const REPLY_WARN_MIN = 1;
export const REPLY_WARN_MAX = 2880;

export interface EmailTargetRange {
  min: number;
  max: number;
}

export interface WarmupRampStep {
  week: number;
  cap: number;
}

export interface SendingPolicy {
  revision: number;
  timezone: string;
  warmup_days: number;
  warmup_ramp: WarmupRampStep[];
  default_daily_cap: number;
  bounce_pause_percent: number;
  bounce_min_sample: number;
  bounce_window_days: number;
  /** Pause once this many of the last `bounce_recent_window` emails bounced. */
  bounce_recent_limit: number;
  bounce_recent_window: number;
  cooldown_hours: number;
  restart_steps: number[];
  repeat_pause_days: number;
  email_target: number;
  email_range: EmailTargetRange;
  reply_target_minutes: number;
  reply_warn_minutes: number;
}

export interface MailboxWarmup {
  state: 'warming' | 'ready';
  day: number | null;
  of: number;
  label: string;
}

export const DEFAULT_SENDING_POLICY: SendingPolicy = {
  revision: 1,
  timezone: 'Asia/Dubai',
  warmup_days: 21,
  warmup_ramp: [
    { week: 1, cap: 10 },
    { week: 2, cap: 15 },
    { week: 3, cap: 20 },
  ],
  default_daily_cap: 25,
  bounce_pause_percent: 2,
  bounce_min_sample: 50,
  bounce_window_days: 7,
  bounce_recent_limit: 3,
  bounce_recent_window: 20,
  cooldown_hours: 48,
  restart_steps: [25, 50, 75, 100],
  repeat_pause_days: 7,
  email_target: 55,
  email_range: { min: 50, max: 60 },
  reply_target_minutes: 120,
  reply_warn_minutes: 90,
};

const defaultParsedTz: ParsedTimeZone = { kind: 'iana', zone: 'Asia/Dubai', raw: 'Asia/Dubai' };

export function parsePolicyTimeZone(tz: string | ParsedTimeZone): ParsedTimeZone {
  if (typeof tz !== 'string') return tz;
  const parsed = parseTimeZone(tz);
  return parsed && parsed.kind === 'iana' ? parsed : defaultParsedTz;
}

/** Strict calendar date check for YYYY-MM-DD (rejects e.g. 2026-02-30). */
export function parseIsoDate(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function isoDateUtcMs(value: string): number | null {
  const parts = parseIsoDate(value);
  if (!parts) return null;
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

/** Human label for a workspace timezone, e.g. "Asia/Dubai" -> "Dubai time", "UTC" -> "UTC". */
export function timeZoneLabel(tz: string): string {
  if (tz === 'UTC' || tz === 'Etc/UTC') return 'UTC';
  const parts = tz.split('/');
  const place = parts[parts.length - 1].replace(/_/g, ' ');
  return place + ' time';
}

/** Calendar day (YYYY-MM-DD) and half-open UTC ms bounds [startMs, endMs) for `nowMs` in `tz`. */
export function workspaceDayBounds(
  nowMs: number,
  tz: string | ParsedTimeZone,
): { day: string; startMs: number; endMs: number } {
  const parsed = parsePolicyTimeZone(tz);
  const { year, month, day } = calendarDayPartsInTimeZone(nowMs, parsed);
  const startMs = Date.parse(dayStartIsoInTimeZone(year, month, day, parsed, 0));
  const endMs = Date.parse(dayStartIsoInTimeZone(year, month, day, parsed, 1));
  const isoDay =
    String(year).padStart(4, '0') +
    '-' +
    String(month).padStart(2, '0') +
    '-' +
    String(day).padStart(2, '0');
  return { day: isoDay, startMs, endMs };
}

/** Today's YYYY-MM-DD in the workspace timezone. */
export function todayInWorkspaceTimeZone(nowMs: number, tz: string | ParsedTimeZone): string {
  return calendarDayInTimeZone(nowMs, parsePolicyTimeZone(tz));
}

/**
 * Computes a mailbox's warm-up status for display (`Ready` or `Warming, day N of M`).
 */
export function warmupState(
  warmupStartedOn: string | null | undefined,
  policy: Pick<SendingPolicy, 'timezone' | 'warmup_days'>,
  nowMs: number,
): MailboxWarmup {
  const total = policy.warmup_days;
  const started = (warmupStartedOn || '').trim();
  if (!started) {
    return { state: 'ready', day: null, of: total, label: 'Ready' };
  }
  const startUtc = isoDateUtcMs(started);
  if (startUtc === null) {
    return { state: 'ready', day: null, of: total, label: 'Ready' };
  }
  const todayStr = todayInWorkspaceTimeZone(nowMs, policy.timezone);
  const todayUtc = isoDateUtcMs(todayStr)!;
  const day = Math.round((todayUtc - startUtc) / 86_400_000) + 1;
  if (day > total) {
    return { state: 'ready', day: null, of: total, label: 'Ready' };
  }
  const clamped = Math.max(0, day);
  return {
    state: 'warming',
    day: clamped,
    of: total,
    label: `Warming, day ${clamped} of ${total}`,
  };
}

/**
 * Effective daily outreach cap for a mailbox at `nowMs`:
 * A restart percentage limits the normal daily cap before warm-up applies.
 * - `d = (today - warmup_started_on) + 1`:
 *   - `d <= 0` (future start date) -> `0`
 *   - `d > policy.warmup_days` -> no additional limit
 *   - otherwise apply the ramp cap for ceil(d / 7), using the last ramp entry for later weeks.
 */
export function effectiveCap(
  mailbox: { daily_cap: number; warmup_started_on?: string | null; restart_level?: number | null },
  policy: Pick<SendingPolicy, 'timezone' | 'warmup_days' | 'warmup_ramp'>,
  nowMs: number,
): number {
  const cap =
    mailbox.restart_level == null
      ? mailbox.daily_cap
      : Math.max(1, Math.floor((mailbox.daily_cap * mailbox.restart_level) / 100));
  const started = (mailbox.warmup_started_on || '').trim();
  if (!started) return cap;
  const startUtc = isoDateUtcMs(started);
  if (startUtc === null) return cap;
  const todayStr = todayInWorkspaceTimeZone(nowMs, policy.timezone);
  const todayUtc = isoDateUtcMs(todayStr)!;
  const day = Math.round((todayUtc - startUtc) / 86_400_000) + 1;
  if (day <= 0) return 0;
  if (day > policy.warmup_days) return cap;
  const week = Math.ceil(day / 7);
  const ramp = [...policy.warmup_ramp].sort((a, b) => a.week - b.week);
  if (ramp.length === 0) return cap;
  let rampCap = ramp[0].cap;
  for (const step of ramp) {
    if (step.week <= week) rampCap = step.cap;
    else break;
  }
  return Math.min(cap, rampCap);
}
