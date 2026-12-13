import {
  calendarDayPartsInTimeZone,
  dayStartIsoInTimeZone,
  parseTimeZone,
} from '../shared/lead-filters';
import { parseClockMinutes, zonedWallClockToUtcMs } from '../shared/sales';

export interface WorkingWindow {
  /** HH:MM 24-hour local start time (inclusive). */
  start: string;
  /** HH:MM 24-hour local end time (exclusive). */
  end: string;
  /** ISO weekdays: Monday = 1 .. Sunday = 7. */
  days: number[];
}

function isoWeekday(year: number, month: number, day: number): number {
  const d = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return d === 0 ? 7 : d;
}

/**
 * Counts real elapsed minutes between `fromMs` and `toMs` that fall inside the working window
 * on working days, in `tz` (an IANA time zone name). Independent of the host process timezone
 * and DST-safe.
 */
export function workingMinutesBetween(
  fromMs: number,
  toMs: number,
  tz: string,
  hours: WorkingWindow,
): number {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) return 0;

  const parsedTz = parseTimeZone(tz);
  if (!parsedTz || parsedTz.kind !== 'iana') return 0;

  const startMin = parseClockMinutes(hours.start);
  const endMin = parseClockMinutes(hours.end);
  if (startMin === null || endMin === null || startMin >= endMin) return 0;

  const daySet = new Set(hours.days.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7));
  if (daySet.size === 0) return 0;

  const startH = Math.floor(startMin / 60);
  const startM = startMin % 60;
  const endH = Math.floor(endMin / 60);
  const endM = endMin % 60;

  // Iterate local calendar days around [fromMs, toMs] using the workspace timezone helpers.
  const first = calendarDayPartsInTimeZone(fromMs, parsedTz, -1);
  const last = calendarDayPartsInTimeZone(toMs, parsedTz, 1);
  const cursor = new Date(Date.UTC(first.year, first.month - 1, first.day));
  const limitMs = Date.parse(dayStartIsoInTimeZone(last.year, last.month, last.day, parsedTz, 1));

  let totalMs = 0;
  while (true) {
    const y = cursor.getUTCFullYear();
    const m = cursor.getUTCMonth() + 1;
    const d = cursor.getUTCDate();
    const dayStartMs = Date.parse(dayStartIsoInTimeZone(y, m, d, parsedTz, 0));
    if (dayStartMs >= limitMs) break;
    if (daySet.has(isoWeekday(y, m, d))) {
      const winStart = zonedWallClockToUtcMs(y, m, d, startH, startM, parsedTz.zone);
      const winEnd = zonedWallClockToUtcMs(y, m, d, endH, endM, parsedTz.zone);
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

/** Formats elapsed working minutes compactly: `40m`, `1h 50m`, `2h 10m`. */
export function label(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  if (safe < 60) return `${safe}m`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}
