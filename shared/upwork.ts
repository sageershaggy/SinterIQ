export const upworkIntervals = [15, 30, 60, 360, 1440] as const;
export type UpworkPullIntervalMinutes = (typeof upworkIntervals)[number];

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
}

export const defaultUpworkFilters: UpworkFilters = {
  job_type: 'ANY',
  min_budget: null,
  min_hourly_rate: null,
  payment_verified_only: false,
  min_client_spend: null,
  experience_level: 'ANY',
  max_results: 15,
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
