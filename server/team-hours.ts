import { z } from 'zod';
import type { DB } from './database';

/*
 * When the team works. AI limits are only kept back for people when some of this time is still to come
 * before the limit renews. At night what is left would be lost, so bulk work may use it.
 */
const hours = z
  .object({ start: z.number().int().min(0).max(23), end: z.number().int().min(1).max(24), zone: z.string().max(60) })
  .refine((h) => h.start < h.end)
  .refine((h) => {
    try {
      return !!new Intl.DateTimeFormat('en', { timeZone: h.zone });
    } catch {
      return false;
    }
  });
export type TeamHours = z.infer<typeof hours>;
const usual: TeamHours = { start: 10, end: 20, zone: 'Asia/Kolkata' };

/** The saved hours, from the settings table, so they can change without a release. */
export function teamHours(db: DB): TeamHours {
  try {
    const saved = db.prepare("SELECT value FROM settings WHERE key='team_hours'").pluck().get();
    return hours.parse(JSON.parse(String(saved)));
  } catch {
    return usual;
  }
}

const quarter = 15 * 60_000;
/** Whether the team works at any moment from now until the limit renews. */
export function teamWorksBefore(renews: number, now: number, { start, end, zone }: TeamHours) {
  if (renews - now >= 24 * 60 * 60_000) return true;
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' });
  // Every time zone is a whole number of quarters from UTC, so an hour can only begin on one.
  for (let at = now; at < renews; at = (Math.floor(at / quarter) + 1) * quarter) {
    const hour = Number(clock.format(at));
    if (hour >= start && hour < end) return true;
  }
  return false;
}
