import type { Viewer } from './candidates';
import { candidatesFor } from './candidates';
import { getProject } from '../lead-query';
import { nextBatch, readDailyLimit, recordVersion, reserveRanking } from './queue';
import { accessKey, rankFor, saveRanking, type NbaDeps } from './rank';

export const NBA_INTERVAL_MS = 120_000;
export const NBA_BATCH = 20;
const VIEW_WINDOW_MS = 7 * 86400000;

/**
 * Who a change is ranked for: the company's owner, its Sales owner, and each Manager who
 * opened it in the last seven days. Only active accounts that can still reach the project.
 */
export function rankViewers(deps: NbaDeps, projectId: number, leadId: number): Viewer[] {
  const { db, clock } = deps;
  const since = new Date(clock() - VIEW_WINDOW_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT DISTINCT a.id, a.role FROM accounts a
       WHERE a.active=1 AND a.removed_at IS NULL AND (
         a.id=(SELECT assigned_to FROM leads WHERE project_id=? AND id=?)
         OR a.id=(SELECT owner_id FROM sales_handoffs WHERE project_id=? AND lead_id=?)
         OR (a.role='admin' AND a.id IN (SELECT account_id FROM nba_views
              WHERE project_id=? AND record_id=? AND viewed_at>=?)))
         AND (a.role='admin' OR EXISTS (SELECT 1 FROM project_members m
              WHERE m.project_id=? AND m.account_id=a.id))
       ORDER BY a.id`,
    )
    .all(projectId, leadId, projectId, leadId, projectId, leadId, since, projectId) as Viewer[];
  return rows;
}

// The viewer as they are now (account active, same role, still a member and still one of
// this company's viewers), or null. Checked again after every await.
function current(deps: NbaDeps, projectId: number, leadId: number, viewer: Viewer) {
  const now = rankViewers(deps, projectId, leadId).find((v) => v.id === viewer.id);
  return now && now.role === viewer.role ? now : null;
}

/** Ranks one changed company for each of its viewers, within the project's daily budget. */
export async function rankRecord(deps: NbaDeps, projectId: number, leadId: number) {
  const { db, clock } = deps;
  let project;
  try {
    project = getProject(db, projectId);
  } catch {
    return 0;
  }
  if (project.archived_at) return 0;
  const lead = db
    .prepare('SELECT archived_at FROM leads WHERE project_id=? AND id=?')
    .get(projectId, leadId) as { archived_at: string | null } | undefined;
  if (!lead || lead.archived_at) return 0;
  // No engine (client project without Assistant or key, in-house without agy): rules only,
  // and nothing is reserved from the budget.
  if (!deps.engine(projectId)) return 0;
  let saved = 0;
  for (const listed of rankViewers(deps, projectId, leadId)) {
    // An earlier ranking in this loop awaited the engine: re-check before dispatch.
    const viewer = current(deps, projectId, leadId, listed);
    if (!viewer) continue;
    const key = accessKey(db, projectId, viewer, leadId);
    const version = recordVersion(db, projectId, leadId);
    const record = { type: 'company' as const, id: leadId };
    let candidates;
    try {
      candidates = candidatesFor(db, project, viewer, record, clock());
    } catch {
      continue;
    }
    // One candidate needs no ordering.
    if (candidates.length < 2) continue;
    const day = new Date(clock()).toISOString().slice(0, 10);
    if (!reserveRanking(db, projectId, day, readDailyLimit(db, projectId))) break;
    const ranking = await rankFor(deps, project, viewer, record, candidates);
    if (!ranking || !db.open) continue;
    // And again before saving: the account, role, membership or ownership may have changed.
    const after = current(deps, projectId, leadId, viewer);
    if (!after || accessKey(db, projectId, after, leadId) !== key) continue;
    if (
      saveRanking(db, {
        projectId,
        viewer,
        leadId,
        version,
        ranking,
        engine: deps.engine(projectId)?.kind ?? 'unknown',
        at: new Date(clock()).toISOString(),
      })
    )
      saved++;
  }
  return saved;
}

/** One pass over the queue. Returns the number of rankings saved. */
export async function nbaTick(deps: NbaDeps, batch = NBA_BATCH) {
  let saved = 0;
  for (const row of nextBatch(deps.db, batch)) {
    if (!deps.db.open) break;
    try {
      saved += await rankRecord(deps, row.project_id, row.record_id);
    } catch {
      // A single record never stops the batch; it is re-queued by its next change.
    }
  }
  return saved;
}

/** Started only where the app runs background jobs (createApp runJobs). */
export function startNbaWorker(deps: NbaDeps, intervalMs = NBA_INTERVAL_MS) {
  let running = false;
  const timer = setInterval(() => {
    if (!deps.db.open) return clearInterval(timer);
    if (running) return;
    running = true;
    void nbaTick(deps)
      .catch(() => undefined)
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
