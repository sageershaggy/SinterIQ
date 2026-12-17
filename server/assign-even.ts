import type { DB } from './database';
import { stageSql } from './stages';
import { HttpError } from './validation';

export const noBdaMessage =
  'Nobody in business development works on this project yet. Add a person to the project first.';

/**
 * Counts each assignee's open companies in this project: unarchived leads currently at stage
 * ASSIGNED (waiting for a check), optionally excluding specific lead ids.
 */
export function openCheckCounts(
  db: DB,
  projectId: number,
  excludeLeadIds: number[] = [],
): Map<number, number> {
  const uniqueExclude = [...new Set(excludeLeadIds)];
  const excludeClause =
    uniqueExclude.length > 0
      ? ' AND l.id NOT IN (' + uniqueExclude.map(() => '?').join(',') + ')'
      : '';
  const rows = db
    .prepare(
      'SELECT l.assigned_to account_id, COUNT(*) open_count FROM leads l' +
        " WHERE l.project_id=? AND l.assigned_to IS NOT NULL AND l.archived_at IS NULL AND (" +
        stageSql +
        ")='ASSIGNED'" +
        excludeClause +
        ' GROUP BY l.assigned_to',
    )
    .all(projectId, ...uniqueExclude) as Array<{ account_id: number; open_count: number }>;
  return new Map(rows.map((row) => [row.account_id, row.open_count]));
}

export function listBdaPeople(db: DB, projectId: number) {
  return db
    .prepare(
      `SELECT a.id, a.name FROM accounts a
       JOIN project_members m ON m.account_id=a.id AND m.project_id=?
       WHERE a.role='researcher' AND a.active=1 AND a.removed_at IS NULL`,
    )
    .all(projectId) as Array<{ id: number; name: string }>;
}

/** Decide an owner for each lead. Never writes. */
export function shareEvenly(
  db: DB,
  projectId: number,
  leadIds: number[],
): Array<{ leadId: number; accountId: number }> {
  const candidates = listBdaPeople(db, projectId);
  if (candidates.length === 0) {
    throw new HttpError(409, noBdaMessage);
  }

  const ordered = [...new Set(leadIds)].sort((a, b) => a - b);
  if (ordered.length === 0) return [];

  const counts = openCheckCounts(db, projectId, ordered);
  const pool = candidates.map((c) => ({
    id: c.id,
    nameLower: c.name.toLowerCase(),
    load: counts.get(c.id) ?? 0,
  }));

  const plan: Array<{ leadId: number; accountId: number }> = [];
  for (const leadId of ordered) {
    let best = pool[0];
    for (let i = 1; i < pool.length; i++) {
      const candidate = pool[i];
      if (
        candidate.load < best.load ||
        (candidate.load === best.load &&
          (candidate.nameLower < best.nameLower ||
            (candidate.nameLower === best.nameLower && candidate.id < best.id)))
      ) {
        best = candidate;
      }
    }
    plan.push({ leadId, accountId: best.id });
    best.load += 1;
  }

  return plan;
}
