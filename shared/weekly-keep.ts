import type { Worker } from './ai-workers';

export const defaultKeepWeekly = 20;
export type KeepWeekly = { percent?: number; workers?: Record<string, number | undefined> } | null | undefined;
/** Percent of its week an import leaves on this worker. 0: it may use everything. */
export const keptFor = (keep: KeepWeekly, key: string) => keep?.workers?.[key] ?? keep?.percent ?? 0;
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
  if (!percent) return Math.round(100 - week.used) + '% of its week left. It may use all of it' + (reserved ? ' but the ' + reserved + '% for other tools.' : '.');
  const text =
    Math.round(100 - week.used) +
    '% of its week left' +
    (reserved ? ', ' + reserved + '% of it for other tools. ' : '. ');
  if (lastsUntil(left, worker.weekly_pace, now) >= resets) return text + 'That lasts until the reset.';
  return text + (left <= percent ? 'It would pause now.' : 'It would pause at ' + Math.min(100, percent + reserved) + '%.');
}
