import { countryTimezoneOffsetHours } from './schedule';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export const scheduledEmailStatuses = [
  'SCHEDULED',
  'SENDING',
  'SENT',
  'CANCELLED',
  'BLOCKED',
] as const;
export type ScheduledEmailStatus = (typeof scheduledEmailStatuses)[number];

export interface WorkingHoursWindow {
  /** HH:MM 24-hour local start time (inclusive). */
  start: string;
  /** HH:MM 24-hour local end time (inclusive of start, exclusive of end). */
  end: string;
  /** ISO weekdays: Monday = 1 .. Sunday = 7. */
  days: number[];
}

export const DEFAULT_RECIPIENT_WORKING_HOURS: WorkingHoursWindow = {
  start: '08:00',
  end: '18:00',
  days: [1, 2, 3, 4, 5],
};

function parseHm(value: string): { h: number; m: number } {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return { h: 9, m: 0 };
  return { h: Number(match[1]), m: Number(match[2]) };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatOffsetLabel(offsetHours: number): string {
  const sign = offsetHours >= 0 ? '+' : '-';
  const abs = Math.abs(offsetHours);
  const h = Math.floor(abs);
  const m = Math.round((abs - h) * 60);
  return m ? `UTC${sign}${h}:${pad2(m)}` : `UTC${sign}${h}`;
}

export function recipientOffsetHours(
  country: string,
  fallbackOffsetHours = 0,
): { offsetHours: number; known: boolean; label: string } {
  const fromCountry = country ? countryTimezoneOffsetHours(country) : null;
  if (fromCountry !== null) {
    return {
      offsetHours: fromCountry,
      known: true,
      label: `${country.trim()} (${formatOffsetLabel(fromCountry)})`,
    };
  }
  return {
    offsetHours: fallbackOffsetHours,
    known: false,
    label: formatOffsetLabel(fallbackOffsetHours),
  };
}

/**
 * Converts a UTC millisecond timestamp into recipient local calendar parts using fixed country
 * offset (or fallback offset when country is unknown).
 */
export function recipientLocalParts(utcMs: number, offsetHours: number) {
  const shifted = new Date(utcMs + offsetHours * HOUR_MS);
  const jsDow = shifted.getUTCDay(); // 0=Sun..6=Sat
  const isoWeekday = jsDow === 0 ? 7 : jsDow; // 1=Mon..7=Sun
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    year,
    month,
    day,
    hour,
    minute,
    isoWeekday,
    date: `${year}-${pad2(month)}-${pad2(day)}`,
    time: `${pad2(hour)}:${pad2(minute)}`,
  };
}

/**
 * Converts recipient local YYYY-MM-DD + HH:mm into UTC ms using the recipient's UTC offset.
 */
export function recipientLocalToUtcMs(
  dateStr: string,
  timeStr: string,
  offsetHours: number,
): number | null {
  const dMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const tMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(timeStr.trim());
  if (!dMatch || !tMatch) return null;
  const y = Number(dMatch[1]);
  const m = Number(dMatch[2]) - 1;
  const d = Number(dMatch[3]);
  const hh = Number(tMatch[1]);
  const mm = Number(tMatch[2]);
  const check = new Date(Date.UTC(y, m, d, hh, mm, 0, 0));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m || check.getUTCDate() !== d) {
    return null;
  }
  return check.getTime() - offsetHours * HOUR_MS;
}

/**
 * Default "Send later" time: next working day at 09:00 in the recipient's time zone.
 */
export function defaultSendLaterSlot(
  nowMs: number,
  country: string,
  options?: { workingHours?: WorkingHoursWindow; fallbackOffsetHours?: number },
) {
  const hours = options?.workingHours ?? DEFAULT_RECIPIENT_WORKING_HOURS;
  const days = new Set(hours.days.length ? hours.days : [1, 2, 3, 4, 5]);
  const { offsetHours, label } = recipientOffsetHours(country, options?.fallbackOffsetHours ?? 0);

  const startMin = parseHm(hours.start);
  const endMin = parseHm(hours.end);
  const defaultHour = 9 >= startMin.h && 9 < endMin.h ? 9 : startMin.h;
  const defaultMinute = defaultHour === 9 ? 0 : startMin.m;

  const localNow = recipientLocalParts(nowMs, offsetHours);
  const baseUtcDay = Date.UTC(localNow.year, localNow.month - 1, localNow.day);

  // Strictly next working day (at least +1 local calendar day).
  let candidateDayMs = baseUtcDay + DAY_MS;
  for (let i = 0; i < 8; i++) {
    const d = new Date(candidateDayMs);
    const isoDow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
    if (days.has(isoDow)) break;
    candidateDayMs += DAY_MS;
  }

  const chosen = new Date(candidateDayMs);
  const dateStr = `${chosen.getUTCFullYear()}-${pad2(chosen.getUTCMonth() + 1)}-${pad2(chosen.getUTCDate())}`;
  const timeStr = `${pad2(defaultHour)}:${pad2(defaultMinute)}`;
  const scheduledFor =
    Date.UTC(
      chosen.getUTCFullYear(),
      chosen.getUTCMonth(),
      chosen.getUTCDate(),
      defaultHour,
      defaultMinute,
      0,
      0,
    ) -
    offsetHours * HOUR_MS;

  return {
    scheduled_for: scheduledFor,
    iso: new Date(scheduledFor).toISOString(),
    local_date: dateStr,
    local_time: timeStr,
    offset_hours: offsetHours,
    timezone_label: label,
  };
}

/**
 * Checks whether a UTC send time falls in the future (and within 180 days) and inside the
 * recipient's working days and hours.
 */
export function validateSendLaterTime(
  scheduledForMs: number,
  nowMs: number,
  country: string,
  options?: { workingHours?: WorkingHoursWindow; fallbackOffsetHours?: number },
): { ok: true; offsetHours: number; timezoneLabel: string } | { ok: false; error: string } {
  if (!Number.isFinite(scheduledForMs)) {
    return { ok: false, error: 'Choose a valid send date and time.' };
  }
  if (scheduledForMs <= nowMs + 30_000) {
    return { ok: false, error: 'Choose a send time in the future.' };
  }
  if (scheduledForMs - nowMs > 180 * DAY_MS) {
    return { ok: false, error: 'Schedule emails within the next 180 days.' };
  }

  const hours = options?.workingHours ?? DEFAULT_RECIPIENT_WORKING_HOURS;
  const days = new Set(hours.days.length ? hours.days : [1, 2, 3, 4, 5]);
  const { offsetHours, label } = recipientOffsetHours(country, options?.fallbackOffsetHours ?? 0);
  const local = recipientLocalParts(scheduledForMs, offsetHours);

  if (!days.has(local.isoWeekday)) {
    return {
      ok: false,
      error: `Choose a working day in the recipient's time zone (${label}).`,
    };
  }

  const start = parseHm(hours.start);
  const end = parseHm(hours.end);
  const curMinutes = local.hour * 60 + local.minute;
  const startMinutes = start.h * 60 + start.m;
  const endMinutes = end.h * 60 + end.m;
  if (curMinutes < startMinutes || curMinutes >= endMinutes) {
    return {
      ok: false,
      error: `Choose a time inside the recipient's working hours (${hours.start}–${hours.end}, ${label}).`,
    };
  }

  return { ok: true, offsetHours, timezoneLabel: label };
}

export interface ScheduledEmailItem {
  id: number;
  project_id: number;
  lead_id: number;
  lead_name: string;
  lead_country: string;
  account_id: number;
  created_by: string;
  to_email: string;
  subject: string;
  preview_text: string;
  html: string;
  attachment_ids: number[];
  funnel_id: number | null;
  followups: string[];
  template_id: number | null;
  template_revision: number | null;
  brand_id: number | null;
  brand_name: string;
  scheduled_for: number;
  scheduled_iso: string;
  recipient_tz_label: string;
  status: ScheduledEmailStatus;
  blocked_reason: string;
  sent_message_id: number | null;
  ai_origin: boolean;
  ai_approved_at: string | null;
  created_at: string;
  updated_at: string;
}
