import type { DB } from '../database';
import { HttpError } from '../validation';

export const DEFAULT_DAILY_LIMIT = 200;
export const MAX_DAILY_LIMIT = 5000;

export type QueuedRecord = { project_id: number; record_type: 'company'; record_id: number };

/**
 * Takes up to `limit` queued records, oldest first within each project and round-robin across
 * projects so no project starves. Taken rows leave the queue. Rows of archived or deleted
 * projects are dropped without being handed out.
 */
export function nextBatch(db: DB, limit: number): QueuedRecord[] {
  if (!Number.isSafeInteger(limit) || limit < 1) return [];
  return db
    .transaction(() => {
      db.prepare(
        `DELETE FROM nba_queue WHERE NOT EXISTS
        (SELECT 1 FROM projects p WHERE p.id=nba_queue.project_id AND p.archived_at IS NULL)`,
      ).run();
      const rows = db
        .prepare(
          `SELECT project_id,record_type,record_id FROM (
           SELECT q.*, row_number() OVER (PARTITION BY project_id ORDER BY queued_at, rowid) turn
           FROM nba_queue q)
         ORDER BY turn, project_id LIMIT ?`,
        )
        .all(limit) as QueuedRecord[];
      const take = db.prepare(
        'DELETE FROM nba_queue WHERE project_id=? AND record_type=? AND record_id=?',
      );
      for (const row of rows) take.run(row.project_id, row.record_type, row.record_id);
      return rows;
    })
    .immediate();
}

/** Puts a record back (e.g. the engine was busy), keeping its place if it is already queued. */
export function requeue(db: DB, row: QueuedRecord, at: string) {
  db.prepare(
    'INSERT OR IGNORE INTO nba_queue(project_id,record_type,record_id,queued_at) VALUES(?,?,?,?)',
  ).run(row.project_id, row.record_type, row.record_id, at);
}

/** The record's change counter (0 when it never changed since NBA was installed). */
export function recordVersion(db: DB, projectId: number, recordId: number): number {
  return (
    (db
      .prepare(
        "SELECT version FROM nba_versions WHERE project_id=? AND record_type='company' AND record_id=?",
      )
      .pluck()
      .get(projectId, recordId) as number | undefined) ?? 0
  );
}

/** Atomically reserves one ranking from the project's daily budget. 0 means rules only. */
export function reserveRanking(db: DB, projectId: number, day: string, limit: number): boolean {
  if (!Number.isSafeInteger(limit) || limit <= 0) return false;
  return db
    .transaction(() => {
      db.prepare('INSERT OR IGNORE INTO nba_usage(project_id,day,used) VALUES(?,?,0)').run(
        projectId,
        day,
      );
      return (
        db
          .prepare('UPDATE nba_usage SET used=used+1 WHERE project_id=? AND day=? AND used<?')
          .run(projectId, day, limit).changes === 1
      );
    })
    .immediate();
}

export function readDailyLimit(db: DB, projectId: number): number {
  return (
    (db
      .prepare('SELECT daily_limit FROM nba_settings WHERE project_id=?')
      .pluck()
      .get(projectId) as number | undefined) ?? DEFAULT_DAILY_LIMIT
  );
}

export function saveDailyLimit(db: DB, projectId: number, limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_DAILY_LIMIT)
    throw new HttpError(400, `Choose a daily limit from 0 to ${MAX_DAILY_LIMIT}.`);
  db.prepare(
    `INSERT INTO nba_settings(project_id,daily_limit) VALUES(?,?)
     ON CONFLICT(project_id) DO UPDATE SET daily_limit=excluded.daily_limit`,
  ).run(projectId, limit);
}
