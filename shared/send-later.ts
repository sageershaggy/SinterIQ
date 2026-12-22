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

// Country alone is an estimate, particularly for countries spanning several zones.
const zones: Record<string, string> = {
  ae: 'Asia/Dubai',
  uae: 'Asia/Dubai',
  'united arab emirates': 'Asia/Dubai',
  dubai: 'Asia/Dubai',
  'abu dhabi': 'Asia/Dubai',
  om: 'Asia/Muscat',
  oman: 'Asia/Muscat',
  sa: 'Asia/Riyadh',
  ksa: 'Asia/Riyadh',
  'saudi arabia': 'Asia/Riyadh',
  qa: 'Asia/Qatar',
  qatar: 'Asia/Qatar',
  kw: 'Asia/Kuwait',
  kuwait: 'Asia/Kuwait',
  bh: 'Asia/Bahrain',
  bahrain: 'Asia/Bahrain',
  tr: 'Europe/Istanbul',
  turkey: 'Europe/Istanbul',
  turkiye: 'Europe/Istanbul',
  il: 'Asia/Jerusalem',
  israel: 'Asia/Jerusalem',
  eg: 'Africa/Cairo',
  egypt: 'Africa/Cairo',
  gb: 'Europe/London',
  uk: 'Europe/London',
  'united kingdom': 'Europe/London',
  'great britain': 'Europe/London',
  england: 'Europe/London',
  scotland: 'Europe/London',
  wales: 'Europe/London',
  ie: 'Europe/Dublin',
  ireland: 'Europe/Dublin',
  pt: 'Europe/Lisbon',
  portugal: 'Europe/Lisbon',
  de: 'Europe/Berlin',
  germany: 'Europe/Berlin',
  deutschland: 'Europe/Berlin',
  fr: 'Europe/Paris',
  france: 'Europe/Paris',
  nl: 'Europe/Amsterdam',
  netherlands: 'Europe/Amsterdam',
  'the netherlands': 'Europe/Amsterdam',
  holland: 'Europe/Amsterdam',
  it: 'Europe/Rome',
  italy: 'Europe/Rome',
  es: 'Europe/Madrid',
  spain: 'Europe/Madrid',
  ch: 'Europe/Zurich',
  switzerland: 'Europe/Zurich',
  at: 'Europe/Vienna',
  austria: 'Europe/Vienna',
  be: 'Europe/Brussels',
  belgium: 'Europe/Brussels',
  se: 'Europe/Stockholm',
  sweden: 'Europe/Stockholm',
  pl: 'Europe/Warsaw',
  poland: 'Europe/Warsaw',
  no: 'Europe/Oslo',
  norway: 'Europe/Oslo',
  dk: 'Europe/Copenhagen',
  denmark: 'Europe/Copenhagen',
  cz: 'Europe/Prague',
  czechia: 'Europe/Prague',
  'czech republic': 'Europe/Prague',
  hu: 'Europe/Budapest',
  hungary: 'Europe/Budapest',
  lu: 'Europe/Luxembourg',
  luxembourg: 'Europe/Luxembourg',
  sk: 'Europe/Bratislava',
  slovakia: 'Europe/Bratislava',
  si: 'Europe/Ljubljana',
  slovenia: 'Europe/Ljubljana',
  hr: 'Europe/Zagreb',
  croatia: 'Europe/Zagreb',
  fi: 'Europe/Helsinki',
  finland: 'Europe/Helsinki',
  gr: 'Europe/Athens',
  greece: 'Europe/Athens',
  ro: 'Europe/Bucharest',
  romania: 'Europe/Bucharest',
  bg: 'Europe/Sofia',
  bulgaria: 'Europe/Sofia',
  ee: 'Europe/Tallinn',
  estonia: 'Europe/Tallinn',
  lv: 'Europe/Riga',
  latvia: 'Europe/Riga',
  lt: 'Europe/Vilnius',
  lithuania: 'Europe/Vilnius',
  za: 'Africa/Johannesburg',
  'south africa': 'Africa/Johannesburg',
  ke: 'Africa/Nairobi',
  kenya: 'Africa/Nairobi',
  ng: 'Africa/Lagos',
  nigeria: 'Africa/Lagos',
  ma: 'Africa/Casablanca',
  morocco: 'Africa/Casablanca',
  us: 'America/New_York',
  usa: 'America/New_York',
  'united states': 'America/New_York',
  'united states of america': 'America/New_York',
  ca: 'America/Toronto',
  canada: 'America/Toronto',
  mx: 'America/Mexico_City',
  mexico: 'America/Mexico_City',
  co: 'America/Bogota',
  colombia: 'America/Bogota',
  pe: 'America/Lima',
  peru: 'America/Lima',
  br: 'America/Sao_Paulo',
  brazil: 'America/Sao_Paulo',
  ar: 'America/Argentina/Buenos_Aires',
  argentina: 'America/Argentina/Buenos_Aires',
  cl: 'America/Santiago',
  chile: 'America/Santiago',
  pk: 'Asia/Karachi',
  pakistan: 'Asia/Karachi',
  in: 'Asia/Kolkata',
  india: 'Asia/Kolkata',
  lk: 'Asia/Colombo',
  'sri lanka': 'Asia/Colombo',
  bd: 'Asia/Dhaka',
  bangladesh: 'Asia/Dhaka',
  th: 'Asia/Bangkok',
  thailand: 'Asia/Bangkok',
  vn: 'Asia/Ho_Chi_Minh',
  vietnam: 'Asia/Ho_Chi_Minh',
  id: 'Asia/Jakarta',
  indonesia: 'Asia/Jakarta',
  sg: 'Asia/Singapore',
  singapore: 'Asia/Singapore',
  my: 'Asia/Kuala_Lumpur',
  malaysia: 'Asia/Kuala_Lumpur',
  hk: 'Asia/Hong_Kong',
  'hong kong': 'Asia/Hong_Kong',
  cn: 'Asia/Shanghai',
  china: 'Asia/Shanghai',
  tw: 'Asia/Taipei',
  taiwan: 'Asia/Taipei',
  ph: 'Asia/Manila',
  philippines: 'Asia/Manila',
  jp: 'Asia/Tokyo',
  japan: 'Asia/Tokyo',
  kr: 'Asia/Seoul',
  korea: 'Asia/Seoul',
  'south korea': 'Asia/Seoul',
  au: 'Australia/Sydney',
  australia: 'Australia/Sydney',
  nz: 'Pacific/Auckland',
  'new zealand': 'Pacific/Auckland',
};

export function recipientZone(country: string) {
  const key = country.trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
  return Object.hasOwn(zones, key) ? zones[key] : 'UTC';
}

const formatters = new Map<string, Intl.DateTimeFormat>();
export function offsetAt(ms: number, zone: string | number) {
  if (typeof zone === 'number') return zone;
  let fmt = formatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
    formatters.set(zone, fmt);
  }
  const value = fmt.formatToParts(ms).find((p) => p.type === 'timeZoneName')?.value ?? '';
  const match = /GMT([+-])(\d+):(\d+)/.exec(value);
  return match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) + Number(match[3]) / 60) : 0;
}
export function recipientOffsetHours(country: string, fallback = 0, at = Date.now()) {
  const { zone, localZone, label } = zoneInfo(country, fallback);
  return { zone, label, known: zone !== 'UTC', offsetHours: offsetAt(at, localZone) };
}

function zoneInfo(country: string, fallback = 0) {
  const zone = recipientZone(country);
  return {
    zone,
    localZone: zone === 'UTC' ? fallback : zone,
    label: zone === 'UTC' ? `Estimated UTC${fallback || ''}` : `Estimated ${zone}`,
  };
}

export function recipientLocalParts(utcMs: number, zone: string | number) {
  const offsetHours = offsetAt(utcMs, zone);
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
  zone: string | number,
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
  // Round trip both sides of a possible DST transition. Reject missing local times.
  for (const ms of [check.getTime() - DAY_MS, check.getTime() + DAY_MS]) {
    const result = check.getTime() - offsetAt(ms, zone) * HOUR_MS;
    const local = recipientLocalParts(result, zone);
    if (local.date === dateStr.trim() && local.time === timeStr.trim()) return result;
  }
  return null;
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
  const { zone, localZone, label } = zoneInfo(country, options?.fallbackOffsetHours ?? 0);

  const startMin = parseHm(hours.start);
  const endMin = parseHm(hours.end);
  const defaultHour = 9 >= startMin.h && 9 < endMin.h ? 9 : startMin.h;
  const defaultMinute = defaultHour === 9 ? 0 : startMin.m;

  const localNow = recipientLocalParts(nowMs, localZone);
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
  const scheduledFor = recipientLocalToUtcMs(dateStr, timeStr, localZone)!;
  const offsetHours = offsetAt(scheduledFor, localZone);
  return {
    zone,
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
):
  | { ok: true; zone: string; offsetHours: number; timezoneLabel: string }
  | { ok: false; error: string } {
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
  const { zone, localZone, label } = zoneInfo(country, options?.fallbackOffsetHours ?? 0);
  const offsetHours = offsetAt(scheduledForMs, localZone);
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

  return { ok: true, zone, offsetHours, timezoneLabel: label };
}

/** First opening at or after now, using the saved recipient zone even after a DST change. */
export function nextWorkingSlot(now: number, zone: string) {
  const hours = DEFAULT_RECIPIENT_WORKING_HOURS;
  const local = recipientLocalParts(now, zone);
  if (hours.days.includes(local.isoWeekday) && local.time >= hours.start && local.time < hours.end)
    return now;
  for (let i = 0; i <= 7; i++) {
    const date = new Date(Date.UTC(local.year, local.month - 1, local.day + i));
    if (!hours.days.includes(date.getUTCDay() || 7)) continue;
    const start = recipientLocalToUtcMs(date.toISOString().slice(0, 10), hours.start, zone);
    if (start !== null && start > now) return start;
  }
  throw new Error('No recipient working day available.');
}

// Carry the unused portion of the gap across closing time, weekends and DST changes.
export function nextContactSlot(previous: number, zone: string) {
  let start = nextWorkingSlot(previous, zone);
  let remaining = 2 * HOUR_MS;
  while (remaining > 0) {
    const close = recipientLocalToUtcMs(
      recipientLocalParts(start, zone).date,
      DEFAULT_RECIPIENT_WORKING_HOURS.end,
      zone,
    );
    if (!close || close <= start) throw new Error('Invalid recipient working hours.');
    if (start + remaining < close) return start + remaining;
    remaining -= close - start;
    start = nextWorkingSlot(close, zone);
  }
  return start;
}

export function formatScheduledTime(
  item: Pick<ScheduledEmailItem, 'scheduled_for' | 'recipient_zone' | 'lead_country'>,
) {
  return new Date(item.scheduled_for).toLocaleString([], {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: item.recipient_zone || recipientZone(item.lead_country),
  });
}

export interface ScheduledEmailItem {
  original_scheduled_for?: number | null;
  can_restore?: boolean;
  revision: number;
  contact_locked: boolean;
  recipient_zone: string;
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
