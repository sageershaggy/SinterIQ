import type { Worker } from './ai-workers';

export const defaultKeepWeekly = 20;
export const lastsUntil = (left: number, pace: number, now: number) =>
  pace > 0 ? now + (left / pace) * 3_600_000 : Infinity;

/** What keeping this percent means for a worker now, in one line. */
export function weeklyOutlook(
  worker: Pick<Worker, 'usage' | 'weekly_pace'>, percent: number, now: number,
) {
  const week = worker.usage.weekly, resets = week ? Date.parse(week.resetsAt) : 0;
  if (!week || resets <= now || worker.weekly_pace === null)
    return 'No weekly reading yet, so it keeps working.';
  const left = 100 - week.used;
  const text = Math.round(left) + '% of its week left. ';
  if (lastsUntil(left, worker.weekly_pace, now) >= resets) return text + 'That lasts until the reset.';
  return text + (left <= percent ? 'It would pause now.' : 'It would pause at ' + percent + '%.');
}
