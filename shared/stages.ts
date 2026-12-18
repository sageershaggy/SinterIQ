import type { Role } from './roles';

export const stages = [
  'NEW',
  'ASSIGNED',
  'QUALIFIED',
  'NOT_A_FIT',
  'CONTACTED',
  'REPLIED',
  'AUDIT_SENT',
  'CALL_BOOKED',
  'PROPOSAL',
  'WON',
  'LOST',
  'LATER',
] as const;
export type Stage = (typeof stages)[number];
export const defaultStage: Stage = 'NEW';
export const stageLabels: Record<Stage, string> = {
  NEW: 'New',
  ASSIGNED: 'Assigned',
  QUALIFIED: 'Qualified',
  NOT_A_FIT: 'Not a fit',
  CONTACTED: 'Contacted',
  REPLIED: 'Replied',
  AUDIT_SENT: 'Audit sent',
  CALL_BOOKED: 'Call booked',
  PROPOSAL: 'Proposal',
  WON: 'Won',
  LOST: 'Lost',
  LATER: 'Later',
};
/** Forward order for automatic moves. NOT_A_FIT and LATER are side states: no rank. */
export const stageRank: Partial<Record<Stage, number>> = {
  NEW: 0,
  ASSIGNED: 1,
  QUALIFIED: 2,
  CONTACTED: 3,
  REPLIED: 4,
  AUDIT_SENT: 5,
  CALL_BOOKED: 6,
  PROPOSAL: 7,
  WON: 8,
  LOST: 8,
};
/** Automatic moves never leave these. */
export const settledStages: Stage[] = ['NOT_A_FIT', 'WON', 'LOST', 'LATER'];
/** Before the check: no send, no call, no reveal (task 1.3). */
export const lockedStages: Stage[] = ['NEW', 'ASSIGNED', 'NOT_A_FIT'];
/** Values written before IMT v2; kept so old history rows still read. */
export const legacyStatusLabels = {
  INTERESTED: 'Interested',
  MEETING_BOOKED: 'Meeting booked',
  PROPOSAL_SENT: 'Proposal sent',
  NOT_INTERESTED: 'Not interested',
} as const;
export type LegacyStatus = keyof typeof legacyStatusLabels;
export type StageHistoryValue = Stage | LegacyStatus;

/** Mapping from pre-IMT-v2 pipeline query values to their v2 stages so old filter links still work. */
export const legacyStatusToStage: Record<LegacyStatus, Stage> = {
  INTERESTED: 'REPLIED',
  MEETING_BOOKED: 'CALL_BOOKED',
  PROPOSAL_SENT: 'PROPOSAL',
  NOT_INTERESTED: 'LOST',
};

export const stageCauses = ['person', 'system', 'migration'] as const;
export type StageCause = (typeof stageCauses)[number];

/** One recorded move of a company's stage. Append-only. */
export interface StageChange {
  id: number;
  from_status: StageHistoryValue;
  to_status: StageHistoryValue;
  created_by: string;
  created_at: string;
  cause: StageCause;
  reason: string;
}

export function isStage(value: string): value is Stage {
  return (stages as readonly string[]).includes(value);
}

/** Accepts either a v2 Stage or a legacy pipeline status from an older link. */
export function normalizeStageParam(value: string): Stage | null {
  if (isStage(value)) return value;
  if (value in legacyStatusToStage) return legacyStatusToStage[value as LegacyStatus];
  return null;
}

/** Display label for any current or legacy stage value. */
export function stageLabel(value: string): string {
  if (value in stageLabels) return stageLabels[value as Stage];
  if (value in legacyStatusLabels) return legacyStatusLabels[value as LegacyStatus];
  return value;
}

/** Display actor for a stage history entry. */
export function stageActorLabel(item: Pick<StageChange, 'cause' | 'created_by'>): string {
  if (item.cause === 'system') return 'IMT (automatic)';
  if (item.cause === 'migration') return 'Moved to IMT stages';
  return item.created_by;
}

/** True when a company is at Replied or any later sales stage. */
export function isAtOrAfterReplied(stage: Stage): boolean {
  if (stage === 'LATER') return true;
  const rank = stageRank[stage];
  return rank !== undefined && rank >= (stageRank.REPLIED as number);
}

/** True when moving from `from` to `to` moves backward in the pipeline. */
export function isBackwardMove(from: Stage, to: Stage): boolean {
  const fromRank = stageRank[from];
  const toRank = stageRank[to];
  if (fromRank !== undefined && toRank !== undefined) return toRank < fromRank;
  if (from === 'LATER' && toRank !== undefined && toRank < (stageRank.PROPOSAL as number))
    return true;
  return false;
}

/** Stages owned exclusively by Sales leads (never set on the general status route). */
const salesLeadsOnlyTargets = new Set<Stage>(['WON', 'LOST', 'CALL_BOOKED', 'LATER']);

/**
 * Stages the general status select offers for this viewer and company (mirrors rules 3-7 of
 * server/stages.ts `moveStage`; the server remains authoritative). Always includes `current`.
 */
export function allowedStageMoves(
  lead: {
    status: string;
    assigned_to: number | null;
    latest_run_id?: number | null;
    stale?: boolean;
  },
  current: Stage,
  role: Role,
): Stage[] {
  return stages.filter((candidate) => {
    if (candidate === current) return true;
    if (current === 'NOT_A_FIT' && role !== 'admin') return false;
    if (candidate === 'AUDIT_SENT') return false;
    // Rule 6: Sales-leads-owned stages are never set via the general status route.
    if (salesLeadsOnlyTargets.has(candidate)) return false;
    // Rule 7: Sales may only set PROPOSAL on a company at REPLIED or later.
    if (role === 'sales') {
      return candidate === 'PROPOSAL' && isAtOrAfterReplied(current);
    }
    // Rule 3: Cannot jump from a locked stage to anything ranked above QUALIFIED or WON/LOST/LATER.
    if (lockedStages.includes(current)) {
      const targetRank = stageRank[candidate];
      if (
        (targetRank !== undefined && targetRank > (stageRank.QUALIFIED as number)) ||
        candidate === 'WON' ||
        candidate === 'LOST' ||
        candidate === 'LATER'
      ) {
        return false;
      }
    }
    // Rule 4: Moving to QUALIFIED requires a current check (and NEW/ASSIGNED when locked) as well as leads.status === 'QUALIFIED'.
    if (candidate === 'QUALIFIED') {
      if (lead.status !== 'QUALIFIED') return false;
      if (lockedStages.includes(current)) {
        if (current === 'NOT_A_FIT') return false;
        if (lead.latest_run_id === null || lead.stale) return false;
      }
    }
    // Rule 5: Moving to ASSIGNED requires an owner.
    if (candidate === 'ASSIGNED' && lead.assigned_to === null) return false;
    return true;
  });
}
