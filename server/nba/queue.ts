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
        `DELETE FROM nba_queue WHERE project_id IN (SELECT q.id FROM (
          SELECT DISTINCT project_id id FROM nba_queue) q
          WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id=q.id AND p.archived_at IS NULL))`,
      ).run();
      const [first, last] = ['MIN', 'MAX'].map((end) =>
        db.prepare(`SELECT ${end}(project_id) FROM nba_queue`).pluck().get(),
      );
      // One project needs no turns, so its next records are read straight from the index.
      const rows = first === last ? db
        .prepare('SELECT project_id,record_type,record_id FROM nba_queue WHERE project_id=? ORDER BY queued_at, rowid LIMIT ?')
        .all(first, limit) as QueuedRecord[] : db
        .prepare(
          `SELECT project_id,record_type,record_id FROM (
           SELECT q.*, row_number() OVER (PARTITION BY q.project_id ORDER BY queued_at, q.rowid) turn,
             COALESCE(s.served, 0) served
           FROM nba_queue q LEFT JOIN nba_service s ON s.project_id=q.project_id)
         ORDER BY turn, served, project_id LIMIT ?`,
        )
        .all(limit) as QueuedRecord[];
      const take = db.prepare(
        'DELETE FROM nba_queue WHERE project_id=? AND record_type=? AND record_id=?',
      );
      for (const row of rows) take.run(row.project_id, row.record_type, row.record_id);
      // Projects served now go behind those that waited, in the next batch.
      const turn =
        ((db.prepare('SELECT MAX(served) FROM nba_service').pluck().get() as number | null) ?? 0) + 1;
      const served = db.prepare(
        'INSERT INTO nba_service(project_id,served) VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET served=excluded.served',
      );
      for (const id of new Set(rows.map((r) => r.project_id))) served.run(id, turn);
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

/** nba_usage row that counts the whole workspace (project ids start at 1). */
const WORKSPACE = 0;
export const DEFAULT_WORKSPACE_LIMIT = 1000;
export const MAX_WORKSPACE_LIMIT = 20000;
const workspaceKey = 'nba_workspace_daily_limit';

/**
 * Atomically reserves one ranking from both the project's and the workspace's daily budget,
 * in one immediate transaction. Either limit at 0 means rules only.
 */
export function reserveRanking(
  db: DB,
  projectId: number,
  day: string,
  limit: number,
  workspaceLimit = readWorkspaceLimit(db),
): boolean {
  if (!Number.isSafeInteger(limit) || limit <= 0) return false;
  if (!Number.isSafeInteger(workspaceLimit) || workspaceLimit <= 0) return false;
  return db
    .transaction(() => {
      const row = db.prepare('INSERT OR IGNORE INTO nba_usage(project_id,day,used) VALUES(?,?,0)');
      row.run(projectId, day);
      row.run(WORKSPACE, day);
      const used = (id: number) =>
        db.prepare('SELECT used FROM nba_usage WHERE project_id=? AND day=?').pluck().get(id, day) as number;
      if (used(WORKSPACE) >= workspaceLimit || used(projectId) >= limit) return false;
      const take = db.prepare('UPDATE nba_usage SET used=used+1 WHERE project_id=? AND day=?');
      take.run(projectId, day);
      take.run(WORKSPACE, day);
      return true;
    })
    .immediate();
}

export function usedToday(db: DB, projectId: number, day: string): number {
  return (
    (db
      .prepare('SELECT used FROM nba_usage WHERE project_id=? AND day=?')
      .pluck()
      .get(projectId, day) as number | undefined) ?? 0
  );
}

export function readWorkspaceLimit(db: DB): number {
  const raw = db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(workspaceKey);
  const n = Number(raw);
  return raw !== undefined && Number.isSafeInteger(n) && n >= 0 && n <= MAX_WORKSPACE_LIMIT
    ? n
    : DEFAULT_WORKSPACE_LIMIT;
}

export function saveWorkspaceLimit(db: DB, limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_WORKSPACE_LIMIT)
    throw new HttpError(400, `Choose a workspace daily limit from 0 to ${MAX_WORKSPACE_LIMIT}.`);
  db.prepare(
    'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
  ).run(workspaceKey, String(limit));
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
