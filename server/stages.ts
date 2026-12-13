import { audit, now, type DB } from './database';
import { HttpError } from './validation';
import {
  defaultStage,
  isAtOrAfterReplied,
  isStage,
  legacyStatusToStage,
  lockedStages,
  settledStages,
  stageLabels,
  stageRank,
  type LegacyStatus,
  type Stage,
} from '../shared/stages';
import type { User } from '../shared/types';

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
  const toRank = stageRank[options.to];
  if (toRank === undefined) return false;
  const current = currentStage(db, options.projectId, options.leadId);
  if (settledStages.includes(current)) return false;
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
      'SELECT id,name,status,assigned_to,latest_run_id,training_version,qualified_revision,revision FROM leads WHERE id=? AND project_id=?',
    )
    .get(leadId, projectId) as
    | {
        id: number;
        name: string;
        status: string;
        assigned_to: number | null;
        latest_run_id: number | null;
        training_version: number | null;
        qualified_revision: number | null;
        revision: number;
      }
    | undefined;
  if (!project || !lead) throw new HttpError(404, 'Lead not found in this project.');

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
          lead.status !== 'QUALIFIED' ||
          !qualifiesForStage({ latest_run_id: lead.latest_run_id, stale, stage: current })
        ) {
          throw new HttpError(409, 'Run the check first.');
        }
      } else if (lead.status !== 'QUALIFIED') {
        throw new HttpError(409, 'Run the check first.');
      }
    }
    // Rule 5: moving to ASSIGNED requires an owner.
    if (to === 'ASSIGNED' && lead.assigned_to === null) {
      throw new HttpError(409, 'Choose a person first.');
    }
    // Rule 6: WON, LOST, CALL_BOOKED and LATER are never set via the general status route.
    if (salesLeadsMsg) {
      throw new HttpError(409, salesLeadsMsg);
    }
  }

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
  },
): { from: Stage; to: Stage } {
  const { projectId, leadId, to, from, user } = options;
  if (!salesOwnedStages.has(to)) {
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
