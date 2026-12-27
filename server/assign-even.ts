import type { DB } from './database';
import { stageSql } from './stage-sql';
import { potentialPartnerSql } from './potential-partners';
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
        `)='ASSIGNED' AND NOT ${potentialPartnerSql}` +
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

/**
 * Picks the candidate with the fewest open companies in `loads`, breaking ties by
 * case-insensitive name then account id. Returns null when `candidates` is empty.
 */
export function pickFewestOpen(
  candidates: ReadonlyArray<{ id: number; name: string }>,
  loads: ReadonlyMap<number, number>,
): { id: number; name: string } | null {
  if (candidates.length === 0) return null;
  let best = candidates[0];
  let bestLoad = loads.get(best.id) ?? 0;
  let bestName = best.name.toLowerCase();
  for (let i = 1; i < candidates.length; i++) {
    const cand = candidates[i];
    const candLoad = loads.get(cand.id) ?? 0;
    const candName = cand.name.toLowerCase();
    if (
      candLoad < bestLoad ||
      (candLoad === bestLoad && (candName < bestName || (candName === bestName && cand.id < best.id)))
    ) {
      best = cand;
      bestLoad = candLoad;
      bestName = candName;
    }
  }
  return best;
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
