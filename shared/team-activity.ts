import { qualificationStates, type QualificationState } from './lead-filters';

export interface TeamActivityRow {
  account_id: number;
  name: string;
  created: {
    manual: number;
    import: number;
    extension: number;
    discovery: number;
    inquiry: number;
  };
  captures: { saved: number; duplicate: number; refused: number };
  owned: number;
  owned_by_status: Record<string, number> /* pipeline status → count */;
  qualification: {
    QUALIFIED: number;
    NEEDS_REVIEW: number;
    NOT_TARGET: number;
    UNREVIEWED: number;
  };
  calls: number;
  emails_sent: number;
  checked: number;
  given_to_sales: number;
  status_changes: number;
  last_seen_at: string | null;
}

export type TeamQualificationBucket = keyof TeamActivityRow['qualification'];

/**
 * Maps every partition state from shared/lead-filters.ts (qualificationStates) onto the four
 * team-activity qualification buckets so server counts and UI drill-down links always agree.
 */
export const qualificationStateBucket: Record<QualificationState, TeamQualificationBucket> = {
  QUALIFIED: 'QUALIFIED',
  NEEDS_REVIEW: 'NEEDS_REVIEW',
  NOT_QUALIFIED: 'NOT_TARGET',
  POTENTIAL_PARTNER: 'NOT_TARGET',
  RAW: 'UNREVIEWED',
  REQUALIFY: 'UNREVIEWED',
};

/** The lead-list qualification filter values that correspond to one team-activity bucket. */
export function qualificationFiltersFor(bucket: TeamQualificationBucket): QualificationState[] {
  return qualificationStates.filter((state) => qualificationStateBucket[state] === bucket);
}

/** Total leads created across all tracked creation sources. */
export function totalCreated(created: TeamActivityRow['created']): number {
  return created.manual + created.import + created.extension + created.discovery + created.inquiry;
}
