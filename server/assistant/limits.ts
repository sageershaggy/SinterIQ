import { calendarDayInTimeZone, parseTimeZone, UTC_TIME_ZONE } from '../../shared/lead-filters';
import type { DB } from '../database';
import { readToolSettings } from './settings';

export function reserveToolRun(
  db: DB,
  {
    projectId,
    accountId,
    tz,
    now,
  }: { projectId: number; accountId: number; tz: string; now: number },
): { ok: true; used: number; limit: number } | { ok: false; code: 'daily_limit'; limit: number } {
  const day = calendarDayInTimeZone(now, parseTimeZone(tz) ?? UTC_TIME_ZONE);
  // Hold the setting stable through the conditional increment, including the first run.
  return db
    .transaction(() => {
      const limit = readToolSettings(db, projectId).daily_limit;
      const used = db
        .prepare(
          `
      INSERT INTO assistant_tool_usage(project_id, account_id, day, runs) VALUES(?,?,?,1)
      ON CONFLICT(project_id, account_id, day) DO UPDATE SET runs=runs+1 WHERE runs < ?
      RETURNING runs
    `,
        )
        .pluck()
        .get(projectId, accountId, day, limit) as number | undefined;
      return used === undefined
        ? ({ ok: false, code: 'daily_limit', limit } as const)
        : ({ ok: true, used, limit } as const);
    })
    .immediate();
}
