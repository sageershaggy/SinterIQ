import type { BulkConfig, BulkSelection, BulkPair } from '../shared/bulk-import';
import { calendarDayInTimeZone, type ParsedTimeZone } from '../shared/lead-filters';
import { wallClockPartsInZone } from '../shared/sales';

export const pairKey = (service: string, country: string) => JSON.stringify([service, country]);

// Largest remainders with stable ties in the order the Manager chose. An even split skips pairs
// the library has no files for, so choosing everything still adds up to the wanted total.
export function splitBulk(
  { criteria, split, total }: BulkSelection,
  stocked?: Set<string>,
): BulkPair[] {
  const pairs =
    split === 'even'
      ? criteria.services.flatMap((service) =>
          criteria.countries.map((country) => ({
            service,
            country,
            percent: !stocked?.size || stocked.has(pairKey(service, country)) ? 1 : 0,
          })),
        )
      : split;
  const divisor = split === 'even' ? pairs.reduce((n, p) => n + p.percent, 0) : 100;
  const result = pairs.map(({ service, country, percent }) => ({
    service,
    country,
    wanted: Math.floor((total * percent) / divisor),
  }));
  const left = total - result.reduce((n, p) => n + p.wanted, 0);
  const order = pairs
    .map((p, i) => ({ i, remainder: (total * p.percent) % divisor }))
    .sort((a, b) => b.remainder - a.remainder);
  // With fewer companies than pairs, take pairs from the whole list, not only its first service.
  const step = split === 'even' && total < divisor ? divisor / total : 1;
  for (let n = 0; n < left; n++) result[order[Math.floor(n * step)].i].wanted++;
  return result;
}

const day = 86400000;
function shift(date: string, n: number) {
  return new Date(Date.parse(date) + n * day).toISOString().slice(0, 10);
}

// Try both offsets on a transition day. Use the first occurrence in a fold
// and shift forward by the gap for an absent wall time.
export function localInstant(date: string, time: string, zone: ParsedTimeZone) {
  const wall = Date.parse(date + 'T' + time + ':00Z');
  if (zone.kind === 'offset') return wall - zone.minutes * 60000;
  function asWall(ms: number) {
    const p = wallClockPartsInZone(ms, zone.kind === 'iana' ? zone.zone : 'UTC');
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  const choices = [wall - day, wall + day]
    .map((ms) => wall + ms - asWall(ms))
    .sort((a, b) => a - b);
  return choices.find((ms) => asWall(ms) === wall) ?? choices[1];
}

export function nextBulk(
  schedule: BulkConfig['schedule'],
  zone: ParsedTimeZone,
  from: number,
  last: string | null = null,
) {
  if (schedule.kind === 'now') return null;
  if (schedule.kind === 'nonstop') return from;
  if (schedule.kind === 'once')
    return last && schedule.date <= last ? null : localInstant(schedule.date, schedule.time, zone);
  const today = calendarDayInTimeZone(from, zone);
  const date = last && today <= last ? shift(last, 1) : today;
  for (let i = 0; i <= 7; i++) {
    const d = shift(date, i);
    if (!schedule.days.includes(new Date(d).getUTCDay() || 7)) continue;
    const at = localInstant(d, schedule.time, zone);
    if (at >= from) return at;
  }
  throw new Error('Invalid schedule');
}

export function bulkStop(at: number, zone: ParsedTimeZone, time: string | null, start?: string) {
  if (!time) return null;
  const date = calendarDayInTimeZone(at, zone);
  // A skipped hour can move a written start beyond a same-day stop.
  if (!start) {
    const wall =
      zone.kind === 'offset'
        ? new Date(at + zone.minutes * 60000).toISOString().slice(11, 16)
        : wallClockPartsInZone(at, zone.zone);
    start =
      typeof wall === 'string'
        ? wall
        : [wall.hour, wall.minute].map((n) => String(n).padStart(2, '0')).join(':');
  }
  return localInstant(time <= start ? shift(date, 1) : date, time, zone);
}
