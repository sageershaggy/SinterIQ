import { requireCompanyCheck } from './company-check';
import { audit, now, type DB } from './database';
import { queueFirstEmail } from './first-email-queue';
import { HttpError } from './validation';
import {
  defaultStage,
  isAtOrAfterReplied,
  isStage,
  legacyStatusToStage,
  lockedStages,
  normalizeStageParam,
  settledStages,
  stageLabels,
  stageRank,
  type LegacyStatus,
  type Stage,
} from '../shared/stages';
import { fitVerdict, nextStepBands, type LeadStatus, type User } from '../shared/types';

/**
 * The current stage of a company aliased `l`, New when no stage event has been recorded yet.
 * Used by lead list filters, facets, exports, analytics and team activity.
 */
export const stageSql =
  "COALESCE((SELECT s.to_status FROM lead_status_events s WHERE s.lead_id=l.id AND s.project_id=l.project_id ORDER BY s.id DESC LIMIT 1),'" +
  defaultStage +
  "')";

/** Current stage of one lead, read from its newest `lead_status_events` row (New when none). */
export function currentStage(db: DB, projectId: number, leadId: number): Stage {
  const row = db
    .prepare(
      'SELECT to_status FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
    )
    .get(projectId, leadId) as { to_status: string } | undefined;
  const raw = row?.to_status ?? defaultStage;
  if (isStage(raw)) return raw;
  if (raw in legacyStatusToStage) return legacyStatusToStage[raw as LegacyStatus];
  return defaultStage;
}

/**
 * The ONLY automatic stage move. Must be called inside the caller's transaction.
 * Moves strictly forward according to `stageRank`, never leaves settled stages
 * (`NOT_A_FIT`, `WON`, `LOST`, `LATER`), records `cause='system'` with `created_by_id=NULL` and
 * `created_by='IMT'`, and never touches `leads`.
 */
export function advanceStage(
  db: DB,
  options: { projectId: number; leadId: number; to: Stage; reason?: string },
): boolean {
  if (options.to === 'QUALIFIED') return false;
  const toRank = stageRank[options.to];
  if (toRank === undefined) return false;
  const current = currentStage(db, options.projectId, options.leadId);
  if (settledStages.includes(current)) return false;
  // A reply (including an inbox sync) is activity, never a qualification.
  if (lockedStages.includes(current) && options.to !== 'ASSIGNED') return false;
  const curRank = stageRank[current];
  if (curRank === undefined || toRank <= curRank) return false;
  db.prepare(
    `INSERT INTO lead_status_events
      (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
     VALUES (?,?,?,?,NULL,'IMT',?,'system',?)`,
  ).run(
    options.projectId,
    options.leadId,
    current,
    options.to,
    now(),
    (options.reason ?? '').trim().slice(0, 200),
  );
  return true;
}

/**
 * Shared eligibility predicate (also used by task 1.6): a current check exists (`latest_run_id`
 * set, not stale) and the company's stage is `NEW` or `ASSIGNED`. Does not check the AI's own
 * verdict, so a person may overrule the AI ("Qualify anyway").
 */
export function qualifiesForStage(lead: {
  latest_run_id: number | null;
  stale: boolean;
  stage: Stage;
}): boolean {
  return (
    lead.latest_run_id !== null &&
    !lead.stale &&
    (lead.stage === 'NEW' || lead.stage === 'ASSIGNED')
  );
}

/**
 * Moves a company to `QUALIFIED` on a person's decision (review route, by-hand decision route,
 * or task 1.6's check-decision route — never from an AI run or qualification job).
 * Must be called inside the caller's transaction. Refuses from a settled stage or without a
 * current check; no-ops if already ranked at or above `QUALIFIED`. Never touches `leads`.
 */
export function markQualified(
  db: DB,
  options: {
    projectId: number;
    leadId: number;
    user: Pick<User, 'id' | 'name'>;
  },
): boolean {
  const project = db
    .prepare('SELECT active_version,revision,trained_revision FROM projects WHERE id=?')
    .get(options.projectId) as
    | { active_version: number | null; revision: number; trained_revision: number | null }
    | undefined;
  const lead = db
    .prepare(
      'SELECT id,latest_run_id,training_version,qualified_revision,revision FROM leads WHERE id=? AND project_id=?',
    )
    .get(options.leadId, options.projectId) as
    | {
        id: number;
        latest_run_id: number | null;
        training_version: number | null;
        qualified_revision: number | null;
        revision: number;
      }
    | undefined;
  if (!project || !lead) throw new HttpError(404, 'Lead not found in this project.');

  const current = currentStage(db, options.projectId, options.leadId);
  if (settledStages.includes(current)) {
    throw new HttpError(
      409,
      current === 'NOT_A_FIT'
        ? 'This company was marked not a fit.'
        : 'This company is already ' + stageLabels[current] + '.',
    );
  }
  const curRank = stageRank[current];
  if (curRank !== undefined && curRank >= (stageRank.QUALIFIED as number)) {
    requireCompanyCheck(db, options.projectId, options.leadId);
    return false;
  }

  const stale = Boolean(
    lead.latest_run_id &&
      (project.active_version === null ||
        lead.training_version !== project.active_version ||
        lead.qualified_revision !== lead.revision ||
        project.revision !== project.trained_revision),
  );
  if (!qualifiesForStage({ latest_run_id: lead.latest_run_id, stale, stage: current })) {
    throw new HttpError(409, 'Run the check first.');
  }
  requireCompanyCheck(db, options.projectId, options.leadId);

  db.prepare(
    `INSERT INTO lead_status_events
      (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
     VALUES (?,?,?,?,?,?,?,'person','')`,
  ).run(
    options.projectId,
    options.leadId,
    current,
    'QUALIFIED',
    options.user.id,
    options.user.name,
    now(),
  );
  queueFirstEmail(db, options.projectId, options.leadId, options.user.id);
  return true;
}

/**
 * Moves a company to `NOT_A_FIT` on a person's decision (review route, by-hand decision route,
 * or task 1.6's check-decision route — never from an AI run).
 * Must be called inside the caller's transaction. Moves from `NEW`, `ASSIGNED` or `QUALIFIED`;
 * no-ops past Qualified or from a settled stage. Never touches `leads`.
 */
export function markNotAFit(
  db: DB,
  options: {
    projectId: number;
    leadId: number;
    user: Pick<User, 'id' | 'name'>;
    reason?: string;
  },
): boolean {
  const current = currentStage(db, options.projectId, options.leadId);
  if (current !== 'NEW' && current !== 'ASSIGNED' && current !== 'QUALIFIED') return false;
  const reason = (options.reason ?? '').trim().slice(0, 200) || 'Not a fit';
  db.prepare(
    `INSERT INTO lead_status_events
      (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
     VALUES (?,?,?,?,?,?,?,'person',?)`,
  ).run(
    options.projectId,
    options.leadId,
    current,
    'NOT_A_FIT',
    options.user.id,
    options.user.name,
    now(),
    reason,
  );
  return true;
}

function salesLeadsTargetError(to: Stage): string | null {
  if (to === 'WON' || to === 'LOST') return 'Record the deal in Sales leads.';
  if (to === 'CALL_BOOKED') return 'Book the call in Sales leads.';
  if (to === 'LATER') return 'Use Later in Sales leads, with a date.';
  return null;
}

/**
 * Manual stage move with rules 1–8 enforced against the fresh database state.
 * Must be called inside the caller's transaction. Never touches `leads`.
 */
export function moveStage(
  db: DB,
  options: {
    projectId: number;
    leadId: number;
    to: Stage;
    from: Stage;
    reason?: string;
    user: Pick<User, 'id' | 'name' | 'role'>;
  },
): { from: Stage; to: Stage } {
  const { projectId, leadId, to, from, user } = options;
  const project = db
    .prepare('SELECT active_version,revision,trained_revision FROM projects WHERE id=?')
    .get(projectId) as
    | { active_version: number | null; revision: number; trained_revision: number | null }
    | undefined;
  const lead = db
    .prepare(
      'SELECT id,name,status,score,reviewed,assigned_to,latest_run_id,training_version,qualified_revision,revision FROM leads WHERE id=? AND project_id=?',
    )
    .get(leadId, projectId) as
    | {
        id: number;
        name: string;
        status: LeadStatus;
        score: number | null;
        reviewed: number;
        assigned_to: number | null;
        latest_run_id: number | null;
        training_version: number | null;
        qualified_revision: number | null;
        revision: number;
      }
    | undefined;
  if (!project || !lead) throw new HttpError(404, 'Lead not found in this project.');
  // An older check can still say Qualified below today's floor. Only a person's review keeps it.
  const qualified =
    (lead.reviewed ? lead.status : fitVerdict(lead.status, lead.score)) === 'QUALIFIED';

  const current = currentStage(db, projectId, leadId);
  // Rule 1: stale `from`.
  if (current !== from) {
    throw new HttpError(
      409,
      'Someone else changed this status to ' +
        stageLabels[current] +
        '. Refresh before changing it.',
    );
  }
  // Rule 2: same stage.
  if (current === to) {
    throw new HttpError(400, 'The lead is already ' + stageLabels[current] + '.');
  }

  const salesLeadsMsg = salesLeadsTargetError(to);

  // Rule 7 (for Sales): Sales may only use this route on a company at REPLIED or later, and only
  // to PROPOSAL (or hit Rule 6's 409 for Sales-leads-owned targets when at REPLIED or later).
  if (user.role === 'sales') {
    if (!isAtOrAfterReplied(current)) {
      throw new HttpError(403, 'Sales cannot do this.');
    }
    if (salesLeadsMsg) {
      throw new HttpError(409, salesLeadsMsg);
    }
    if (to !== 'PROPOSAL') {
      throw new HttpError(403, 'Sales cannot do this.');
    }
  } else {
    if (current === 'NOT_A_FIT' && user.role !== 'admin' && (to === 'NEW' || to === 'ASSIGNED'))
      throw new HttpError(403, 'Only a Manager can reopen this company.');
    // Rule 3: locked stage cannot jump above QUALIFIED or to WON/LOST/LATER.
    if (lockedStages.includes(current)) {
      const targetRank = stageRank[to];
      if (
        (targetRank !== undefined && targetRank > (stageRank.QUALIFIED as number)) ||
        to === 'WON' ||
        to === 'LOST' ||
        to === 'LATER'
      ) {
        throw new HttpError(409, 'Check and qualify this company first.');
      }
    }
    // Rule 4: moving to QUALIFIED from a locked stage requires qualifiesForStage (current check
    // and stage NEW or ASSIGNED, not NOT_A_FIT) as well as leads.status === 'QUALIFIED'.
    if (to === 'QUALIFIED') {
      if (lockedStages.includes(current)) {
        if (current === 'NOT_A_FIT') {
          throw new HttpError(409, 'This company was marked not a fit.');
        }
        const stale = Boolean(
          lead.latest_run_id &&
            (project.active_version === null ||
              lead.training_version !== project.active_version ||
              lead.qualified_revision !== lead.revision ||
              project.revision !== project.trained_revision),
        );
        if (
          !qualified ||
          !qualifiesForStage({ latest_run_id: lead.latest_run_id, stale, stage: current })
        ) {
          throw new HttpError(409, 'Run the check first.');
        }
      } else if (!qualified) {
        throw new HttpError(409, 'Run the check first.');
      }
    }
    if (to === 'QUALIFIED') requireCompanyCheck(db, projectId, leadId);
    // Rule 5: moving to ASSIGNED requires an owner.
    if (to === 'ASSIGNED' && lead.assigned_to === null) {
      throw new HttpError(409, 'Choose a person first.');
    }
    // Rule 6: WON, LOST, CALL_BOOKED and LATER are never set via the general status route.
    if (salesLeadsMsg) {
      throw new HttpError(409, salesLeadsMsg);
    }
  }

  if (to === 'AUDIT_SENT')
    throw new HttpError(409, 'Use Record audit sent so the weekly limit can be checked.');

  // Rule 8: record append-only person move and audit without the reason text.
  const cleanReason = (options.reason ?? '').trim().slice(0, 200);
  db.prepare(
    `INSERT INTO lead_status_events
      (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
     VALUES (?,?,?,?,?,?,?,'person',?)`,
  ).run(projectId, leadId, current, to, user.id, user.name, now(), cleanReason);
  audit(
    db,
    projectId,
    user.name,
    'lead.stage_changed',
    lead.name + ': ' + stageLabels[current] + ' → ' + stageLabels[to],
  );
  if (to === 'QUALIFIED') queueFirstEmail(db, projectId, leadId, user.id);
  return { from: current, to };
}

const salesOwnedStages: ReadonlySet<Stage> = new Set([
  'CALL_BOOKED',
  'PROPOSAL',
  'WON',
  'LOST',
  'LATER',
]);

/**
 * Records a stage move made by a Sales leads action (schedule call, call result, deal, or Later).
 * Keeps stage history in `lead_status_events` with `cause='person'` while leaving `moveStage`'s
 * Rule 6 refusal on the general status route untouched. Must run inside the caller's transaction.
 */
export function moveSalesStage(
  db: DB,
  options: {
    projectId: number;
    leadId: number;
    to: Stage;
    from: Stage;
    reason?: string;
    user: Pick<User, 'id' | 'name'>;
    at?: string;
    undoBooking?: boolean;
  },
): { from: Stage; to: Stage } {
  const { projectId, leadId, to, from, user } = options;
  // A cancelled booking returns to its previous stage, including Replied or Audit sent.
  if (
    !salesOwnedStages.has(to) &&
    !(from === 'CALL_BOOKED' && (to === 'REPLIED' || to === 'AUDIT_SENT') && options.undoBooking)
  ) {
    throw new HttpError(400, 'Invalid Sales stage.');
  }
  const lead = db
    .prepare('SELECT id,name FROM leads WHERE id=? AND project_id=?')
    .get(leadId, projectId) as { id: number; name: string } | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');

  const current = currentStage(db, projectId, leadId);
  if (current !== from) {
    throw new HttpError(
      409,
      'Someone else changed this status to ' +
        stageLabels[current] +
        '. Refresh before changing it.',
    );
  }
  if (lockedStages.includes(current)) throw new HttpError(409, 'Check and qualify this company first.');
  if (current === to) return { from: current, to };

  const cleanReason = (options.reason ?? '').trim().slice(0, 300);
  db.prepare(
    `INSERT INTO lead_status_events
      (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
     VALUES (?,?,?,?,?,?,?,'person',?)`,
  ).run(projectId, leadId, current, to, user.id, user.name, options.at ?? now(), cleanReason);
  audit(
    db,
    projectId,
    user.name,
    'lead.stage_changed',
    lead.name + ': ' + stageLabels[current] + ' → ' + stageLabels[to],
  );
  return { from: current, to };
}

export const retrainingFlagStages: ReadonlySet<Stage> = new Set([
  'QUALIFIED',
  'CONTACTED',
  'REPLIED',
  'AUDIT_SENT',
  'CALL_BOOKED',
  'PROPOSAL',
  'LATER',
]);

/** Hold existing, current disagreements once. Never change a review, stage or run. */
export function backfillOutreachHolds(db: DB) {
  db.transaction(() => {
    const key = 'outreach_holds_v1';
    if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(key)) return;
    const stages = [...retrainingFlagStages];
    db.prepare(`
      UPDATE leads AS l SET outreach_hold=CASE
        WHEN l.status='NEEDS_REVIEW' THEN 'NEEDS_REVIEW'
        WHEN l.status='NOT_A_TARGET' OR l.score<? THEN 'NOT_A_TARGET'
        ELSE 'NEEDS_REVIEW' END
      WHERE l.reviewed=0 AND l.outreach_hold IS NULL AND l.qualified_revision=l.revision
        AND (l.status IN ('NEEDS_REVIEW','NOT_A_TARGET') OR (l.status='QUALIFIED' AND l.score<?))
        AND ${stageSql} IN (${stages.map(() => '?').join(',')})
        AND EXISTS (SELECT 1 FROM qualification_runs q JOIN projects p ON p.id=q.project_id
          WHERE q.id=l.latest_run_id AND q.project_id=l.project_id AND q.lead_id=l.id
            AND l.training_version=p.active_version AND p.revision=p.trained_revision)
    `).run(nextStepBands.review, nextStepBands.email, ...stages);
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(key, now());
  }).immediate();
}

/**
 * Returns the IDs of leads at QUALIFIED or an active later stage whose latest qualification run
 * (from a newer training version) disagrees with the decision in effect when the company became
 * QUALIFIED, and has not been reviewed since. Computed from runs and stage history — no DB column.
 */
export function retrainingChangedByLead(
  db: DB,
  projectId: number,
  leads: ReadonlyArray<{
    id: number;
    latest_run_id: number | null;
    reviewed?: boolean | number;
    stage?: string | null;
  }>,
): Set<number> {
  const candidates: Array<{ id: number; latest_run_id: number }> = [];
  for (const lead of leads) {
    if (lead.latest_run_id === null || Boolean(lead.reviewed)) continue;
    const stage = normalizeStageParam(lead.stage ?? '') ?? defaultStage;
    if (!retrainingFlagStages.has(stage)) continue;
    candidates.push({ id: lead.id, latest_run_id: lead.latest_run_id });
  }
  const flagged = new Set<number>();
  if (candidates.length === 0) return flagged;

  const ids = [...new Set(candidates.map((c) => c.id))];
  const runsByLead = new Map<
    number,
    Array<{
      id: number;
      training_version: number;
      decision: string | null;
      created_at: string;
    }>
  >();
  const qualifiedAtByLead = new Map<number, string>();

  const chunkSize = 400;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const runRows = db
      .prepare(
        `SELECT id, lead_id, training_version, json_extract(result_json, '$.decision') AS decision, created_at
         FROM qualification_runs
         WHERE project_id = ? AND lead_id IN (${placeholders})
         ORDER BY id DESC`,
      )
      .all(projectId, ...chunk) as Array<{
      id: number;
      lead_id: number;
      training_version: number;
      decision: string | null;
      created_at: string;
    }>;
    for (const row of runRows) {
      let list = runsByLead.get(row.lead_id);
      if (!list) {
        list = [];
        runsByLead.set(row.lead_id, list);
      }
      list.push(row);
    }

    const stageRows = db
      .prepare(
        `SELECT lead_id, created_at
         FROM lead_status_events
         WHERE project_id = ? AND lead_id IN (${placeholders}) AND to_status = 'QUALIFIED'
         ORDER BY id ASC`,
      )
      .all(projectId, ...chunk) as Array<{ lead_id: number; created_at: string }>;
    for (const row of stageRows) {
      qualifiedAtByLead.set(row.lead_id, row.created_at);
    }
  }

  for (const candidate of candidates) {
    const runs = runsByLead.get(candidate.id);
    if (!runs || runs.length < 2) continue;
    const latest = runs.find((r) => r.id === candidate.latest_run_id) ?? runs[0];
    if (!latest?.decision) continue;

    const qualifiedAt = qualifiedAtByLead.get(candidate.id);
    if (qualifiedAt) {
      // If the latest run was recorded strictly before the company became QUALIFIED,
      // no retraining happened after it was qualified.
      if (latest.created_at < qualifiedAt) continue;
      // Same-millisecond tie: if the latest run itself says QUALIFIED, moving to QUALIFIED
      // could have happened on this run rather than before it.
      if (latest.created_at === qualifiedAt && latest.decision === 'QUALIFIED') continue;
    }

    const earlier = runs.filter(
      (r) =>
        r.id < latest.id &&
        r.training_version < latest.training_version &&
        Boolean(r.decision),
    );
    if (earlier.length === 0) continue;

    const baseline = qualifiedAt
      ? earlier.find((r) => r.created_at <= qualifiedAt)
      : earlier[0];
    if (!baseline?.decision) continue;

    if (latest.decision !== baseline.decision) {
      flagged.add(candidate.id);
    }
  }

  return flagged;
}

export function retrainingChangedForLead(
  db: DB,
  projectId: number,
  lead: {
    id: number;
    latest_run_id: number | null;
    reviewed?: boolean | number;
    stage?: string | null;
  },
): boolean {
  return retrainingChangedByLead(db, projectId, [lead]).has(lead.id);
}
