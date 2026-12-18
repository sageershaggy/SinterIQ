import { recipientZone, offsetAt, recipientLocalToUtcMs } from './send-later';
const day = 86_400_000;
const hour = 3_600_000;
const clockPattern = /^([01]\d|2[0-3]):[0-5]\d$/;

const countryOffsets: Record<string, number> = {
  // Middle East
  ae: 4,
  uae: 4,
  'united arab emirates': 4,
  dubai: 4,
  'abu dhabi': 4,
  om: 4,
  oman: 4,
  sa: 3,
  ksa: 3,
  'saudi arabia': 3,
  qa: 3,
  qatar: 3,
  kw: 3,
  kuwait: 3,
  bh: 3,
  bahrain: 3,
  tr: 3,
  turkey: 3,
  turkiye: 3,
  il: 2,
  israel: 2,
  eg: 2,
  egypt: 2,

  // Europe
  gb: 0,
  uk: 0,
  'united kingdom': 0,
  'great britain': 0,
  england: 0,
  scotland: 0,
  wales: 0,
  ie: 0,
  ireland: 0,
  pt: 0,
  portugal: 0,
  de: 1,
  germany: 1,
  deutschland: 1,
  fr: 1,
  france: 1,
  nl: 1,
  netherlands: 1,
  'the netherlands': 1,
  holland: 1,
  it: 1,
  italy: 1,
  es: 1,
  spain: 1,
  ch: 1,
  switzerland: 1,
  at: 1,
  austria: 1,
  be: 1,
  belgium: 1,
  se: 1,
  sweden: 1,
  pl: 1,
  poland: 1,
  no: 1,
  norway: 1,
  dk: 1,
  denmark: 1,
  cz: 1,
  czechia: 1,
  'czech republic': 1,
  hu: 1,
  hungary: 1,
  lu: 1,
  luxembourg: 1,
  sk: 1,
  slovakia: 1,
  si: 1,
  slovenia: 1,
  hr: 1,
  croatia: 1,
  fi: 2,
  finland: 2,
  gr: 2,
  greece: 2,
  ro: 2,
  romania: 2,
  bg: 2,
  bulgaria: 2,
  ee: 2,
  estonia: 2,
  lv: 2,
  latvia: 2,
  lt: 2,
  lithuania: 2,

  // Africa
  za: 2,
  'south africa': 2,
  ke: 3,
  kenya: 3,
  ng: 1,
  nigeria: 1,
  ma: 1,
  morocco: 1,

  // Americas
  us: -5,
  usa: -5,
  'united states': -5,
  'united states of america': -5,
  ca: -5,
  canada: -5,
  mx: -6,
  mexico: -6,
  co: -5,
  colombia: -5,
  pe: -5,
  peru: -5,
  br: -3,
  brazil: -3,
  ar: -3,
  argentina: -3,
  cl: -3,
  chile: -3,

  // Asia-Pacific
  pk: 5,
  pakistan: 5,
  in: 5.5,
  india: 5.5,
  lk: 5.5,
  'sri lanka': 5.5,
  bd: 6,
  bangladesh: 6,
  th: 7,
  thailand: 7,
  vn: 7,
  vietnam: 7,
  id: 7,
  indonesia: 7,
  sg: 8,
  singapore: 8,
  my: 8,
  malaysia: 8,
  hk: 8,
  'hong kong': 8,
  cn: 8,
  china: 8,
  tw: 8,
  taiwan: 8,
  ph: 8,
  philippines: 8,
  jp: 9,
  japan: 9,
  kr: 9,
  korea: 9,
  'south korea': 9,
  au: 10,
  australia: 10,
  nz: 12,
  'new zealand': 12,
};

/** Standard UTC hour offset for a country name or ISO-2 code, or null when unknown. */
export function countryTimezoneOffsetHours(country: string): number | null {
  const key = country
    .trim()
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ');
  if (!key) return null;
  return Object.hasOwn(countryOffsets, key) ? countryOffsets[key] : null;
}

export interface ScheduleOptions {
  skipWeekends?: boolean;
  country?: string;
}

/**
 * Due time for a funnel step: delay_days after `fromMs`, then the preferred clock time on
 * that calendar day (in recipient country business hours when known, else local clock).
 * When `skipWeekends` is true, Saturday and Sunday roll forward to Monday at `sendTime || '09:00'`.
 * Returned timestamp is always >= `fromMs`.
 */
export function scheduleNextSend(
  fromMs: number,
  delayDays: number,
  sendTime = '',
  options?: ScheduleOptions,
): number {
  const targetMs = fromMs + Math.max(0, delayDays) * day;
  const hasTime = Boolean(sendTime && clockPattern.test(sendTime));
  const skipWeekends = Boolean(options?.skipWeekends);
  const zone = recipientZone(options?.country ?? '');
  const offsetHours = zone === 'UTC' ? null : offsetAt(targetMs, zone);

  if (offsetHours !== null) {
    const offsetMs = offsetHours * hour;
    const shifted = new Date(targetMs + offsetMs);
    if (hasTime) {
      const [hours, minutes] = sendTime.split(':').map(Number);
      shifted.setUTCHours(hours, minutes, 0, 0);
    }
    if (skipWeekends) {
      const dow = shifted.getUTCDay();
      if (dow === 0 || dow === 6) {
        shifted.setUTCDate(shifted.getUTCDate() + (dow === 6 ? 2 : 1));
        const [hours, minutes] = (hasTime ? sendTime : '09:00').split(':').map(Number);
        shifted.setUTCHours(hours, minutes, 0, 0);
      }
    }
    if (!hasTime && shifted.getTime() === targetMs + offsetMs) return Math.max(fromMs, targetMs);
    const due =
      recipientLocalToUtcMs(
        shifted.toISOString().slice(0, 10),
        shifted.toISOString().slice(11, 16),
        zone,
      ) ?? shifted.getTime() - offsetMs;
    return due <= fromMs ? fromMs : due;
  }

  const due = new Date(targetMs);
  if (hasTime) {
    const [hours, minutes] = sendTime.split(':').map(Number);
    due.setHours(hours, minutes, 0, 0);
  }
  if (skipWeekends) {
    const dow = due.getDay();
    if (dow === 0 || dow === 6) {
      due.setDate(due.getDate() + (dow === 6 ? 2 : 1));
      const [hours, minutes] = (hasTime ? sendTime : '09:00').split(':').map(Number);
      due.setHours(hours, minutes, 0, 0);
    }
  }
  return due.getTime() <= fromMs ? fromMs : due.getTime();
}
