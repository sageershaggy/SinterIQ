import { randomUUID } from 'node:crypto';
import type { DB } from '../database';
import { HttpError } from '../validation';

export function estimateTokens(requestBody: string, maxOutput: number): number {
  return Math.ceil(Buffer.byteLength(requestBody, 'utf8') / 2) + maxOutput;
}

export function usedThisMonth(db: DB, now: number, projectId: number | null = null): number {
  const month = new Date(now).toISOString().slice(0, 7);
  return db
    .prepare(
      'SELECT COALESCE(SUM(COALESCE(used, reserved)), 0) FROM assistant_budget WHERE month=? AND funding=? AND project_id IS ?',
    )
    .pluck()
    .get(month, projectId === null ? 'workspace' : 'project', projectId) as number;
}

export function reserve(
  db: DB,
  estimate: number,
  limit: number,
  now: number,
  executionId?: string,
  projectId: number | null = null,
): string {
  return db
    .transaction(() => {
      if (usedThisMonth(db, now, projectId) + estimate > limit)
        throw new HttpError(409, "The assistant has reached this month's limit.");
      const id = executionId ? executionId + '/' + randomUUID() : randomUUID();
      const at = new Date(now).toISOString();
      db.prepare(
        'INSERT INTO assistant_budget(id,month,reserved,created_at,project_id,funding) VALUES(?,?,?,?,?,?)',
      ).run(
        id,
        at.slice(0, 7),
        estimate,
        at,
        projectId,
        projectId === null ? 'workspace' : 'project',
      );
      return id;
    })
    .immediate();
}

export function settle(db: DB, id: string, used: number | null): void {
  // A settled call with unknown usage still counts its reservation.
  db.prepare(
    'UPDATE assistant_budget SET used=?, settled_at=? WHERE id=? AND settled_at IS NULL',
  ).run(used, new Date().toISOString(), id);
}
