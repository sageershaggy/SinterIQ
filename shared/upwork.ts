export const upworkIntervals = [15, 30, 60, 360, 1440] as const;
export type UpworkPullIntervalMinutes = (typeof upworkIntervals)[number];
export const nonUpworkIntervals = [60, 360, 1440] as const;
export type NonUpworkPullIntervalMinutes = (typeof nonUpworkIntervals)[number];

export const upworkIntervalLabels: Record<UpworkPullIntervalMinutes, string> = {
  15: 'Every 15 minutes',
  30: 'Every 30 minutes',
  60: 'Every hour',
  360: 'Every 6 hours',
  1440: 'Once a day',
};

export const upworkJobTypes = ['ANY', 'FIXED', 'HOURLY'] as const;
export type UpworkJobType = (typeof upworkJobTypes)[number];

export const upworkExperienceLevels = ['ANY', 'ENTRY', 'INTERMEDIATE', 'EXPERT'] as const;
export type UpworkExperienceLevel = (typeof upworkExperienceLevels)[number];

export const upworkWorkflowStatuses = [
  'NEW',
  'SHORTLISTED',
  'PROPOSAL_SENT',
  'INTERVIEWING',
  'WON',
  'DISMISSED',
] as const;
export type UpworkWorkflowStatus = (typeof upworkWorkflowStatuses)[number];

export const upworkWorkflowLabels: Record<UpworkWorkflowStatus, string> = {
  NEW: 'New',
  SHORTLISTED: 'Shortlisted',
  PROPOSAL_SENT: 'Proposal sent',
  INTERVIEWING: 'Interviewing',
  WON: 'Won',
  DISMISSED: 'Dismissed',
};

export interface UpworkFilters {
  job_type: UpworkJobType;
  min_budget: number | null;
  min_hourly_rate: number | null;
  payment_verified_only: boolean;
  min_client_spend: number | null;
  experience_level: UpworkExperienceLevel;
  max_results: number;
  max_proposals: number | null;
}

export const defaultUpworkFilters: UpworkFilters = {
  job_type: 'ANY',
  min_budget: null,
  min_hourly_rate: null,
  payment_verified_only: false,
  min_client_spend: null,
  experience_level: 'ANY',
  max_results: 15,
  max_proposals: null,
};

/** Non-PII marketplace metadata captured from an Upwork job posting. */
export interface UpworkJobMetadata {
  job_id: string;
  job_type: 'FIXED' | 'HOURLY' | 'UNKNOWN';
  budget: number | null;
  hourly_min: number | null;
  hourly_max: number | null;
  currency: string;
  experience_level: string;
  duration: string;
  skills: string[];
  proposals_count: number | null;
  client_country: string;
  client_payment_verified: boolean | null;
  client_total_spent: number | null;
  client_total_hires: number | null;
  client_rating: number | null;
}

export interface UpworkSettings {
  has_credentials: boolean;
  client_id_preview: string;
  has_client_secret: boolean;
  connected: boolean;
  has_refresh_token: boolean;
  token_expires_at: string | null;
  default_interval_minutes: UpworkPullIntervalMinutes;
  callback_url: string;
  source: 'saved' | 'environment' | 'none';
  status: {
    ok: boolean;
    message: string;
    checked_at: string;
  } | null;
}

/**
 * Deterministic 0-100 winability score for an Upwork job signal.
 * Combines freshness (0-30), low competition (0-30), buyer quality (0-25), and budget fit (0-15).
 */
export function upworkWinabilityScore(
  meta: UpworkJobMetadata | null | undefined,
  postedAt: string | null,
  capturedAt: string,
  nowMs: number = Date.now(),
): number {
  let score = 0;

  // 1. Freshness (0-30 pts)
  let refMs = Number.NaN;
  if (postedAt && postedAt.includes('T')) {
    refMs = Date.parse(postedAt);
  } else if (postedAt && /^\d{4}-\d{2}-\d{2}$/.test(postedAt)) {
    if (capturedAt && capturedAt.slice(0, 10) === postedAt) refMs = Date.parse(capturedAt);
    else refMs = Date.parse(postedAt + 'T12:00:00Z');
  } else if (capturedAt) {
    refMs = Date.parse(capturedAt);
  }
  if (!Number.isNaN(refMs)) {
    const ageHours = Math.max(0, (nowMs - refMs) / 3_600_000);
    if (ageHours < 2) score += 30;
    else if (ageHours < 6) score += 22;
    else if (ageHours < 24) score += 12;
    else score += 4;
  } else {
    score += 4;
  }

  if (!meta) return Math.max(0, Math.min(100, score));

  // 2. Low competition (0-30 pts)
  if (meta.proposals_count === null || meta.proposals_count === undefined) {
    score += 12;
  } else if (meta.proposals_count < 5) {
    score += 30;
  } else if (meta.proposals_count <= 10) {
    score += 22;
  } else if (meta.proposals_count <= 20) {
    score += 12;
  } else if (meta.proposals_count <= 35) {
    score += 5;
  }

  // 3. Buyer quality (0-25 pts)
  if (meta.client_payment_verified === true) score += 10;
  if (meta.client_total_spent !== null) {
    if (meta.client_total_spent >= 10_000) score += 10;
    else if (meta.client_total_spent >= 1_000) score += 5;
  }
  if (meta.client_rating !== null && meta.client_rating >= 4.5) score += 5;

  // 4. Budget fit (0-15 pts)
  const hourly = meta.hourly_max ?? meta.hourly_min;
  if (
    (meta.job_type === 'FIXED' && meta.budget !== null && meta.budget >= 1_000) ||
    (meta.job_type === 'HOURLY' && hourly !== null && hourly >= 40)
  ) {
    score += 15;
  } else if (
    (meta.job_type === 'FIXED' && meta.budget !== null && meta.budget >= 300) ||
    (meta.job_type === 'HOURLY' && hourly !== null && hourly >= 20)
  ) {
    score += 8;
  } else if (
    meta.job_type === 'UNKNOWN' ||
    (meta.job_type === 'FIXED' && meta.budget === null) ||
    (meta.job_type === 'HOURLY' && hourly === null)
  ) {
    score += 5;
  }

  return Math.max(0, Math.min(100, score));
}
