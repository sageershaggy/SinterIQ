import type { Worker } from './ai-workers';

export const defaultKeepWeekly = 20;
export const lastsUntil = (left: number, pace: number, now: number) =>
  pace > 0 ? now + (left / pace) * 3_600_000 : Infinity;

/** What keeping this percent means for a worker now, in one line. */
export function weeklyOutlook(
  worker: Pick<Worker, 'usage' | 'weekly_pace' | 'weekly_reserved'>,
  percent: number,
  project: number,
  now: number,
) {
  const week = worker.usage.weekly, resets = week ? Date.parse(week.resetsAt) : 0;
  if (!week || resets <= now || worker.weekly_pace === null)
    return 'No weekly reading yet, so it keeps working.';
  const reserved = worker.weekly_reserved[project] ?? 0;
  const left = Math.max(0, 100 - week.used - reserved);
  const text =
    Math.round(100 - week.used) +
    '% of its week left' +
    (reserved ? ', ' + reserved + '% of it for other tools. ' : '. ');
  if (lastsUntil(left, worker.weekly_pace, now) >= resets) return text + 'That lasts until the reset.';
  return text + (left <= percent ? 'It would pause now.' : 'It would pause at ' + Math.min(100, percent + reserved) + '%.');
}
