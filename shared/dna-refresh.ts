/**
 * Task 3.5: Scheduled DNA refresh & "What changed" — shared types, defaults,
 * validation bounds, and explicit configurable assumptions for review.
 *
 * Owner decision (13 Dec 2026):
 * - Scheduled refresh starts DISABLED (`dna_refresh_enabled: false`).
 * - Initial limits: 25 refreshes per UTC day, 2,000,000 tokens per UTC month,
 *   off-peak window 22:00 to 06:00 Asia/Dubai.
 * - For a material change, suggest requalification to the owner only;
 *   only an explicit click by an authorised person may start a new check.
 *   Never queue or run automatic requalification.
 */

export const DNA_REFRESH_DEFAULTS = {
  dna_refresh_enabled: false,
  dna_weekly_min_score: 80,
  dna_monthly_min_score: 50,
  dna_weekly_days: 7,
  dna_monthly_days: 30,
  dna_daily_max: 25,
  dna_monthly_token_cap: 2_000_000,
  dna_note_input_chars: 8000,
  dna_window_start: 22,
  dna_window_end: 6,
  dna_batch: 3,
} as const;

export const DNA_REFRESH_BOUNDS = {
  dna_weekly_min_score: { min: 1, max: 100 },
  dna_monthly_min_score: { min: 1, max: 100 },
  dna_weekly_days: { min: 1, max: 60 },
  dna_monthly_days: { min: 7, max: 120 },
  dna_daily_max: { min: 0, max: 500 },
  dna_monthly_token_cap: { min: 0, max: 50_000_000 },
  dna_note_input_chars: { min: 2000, max: 20_000 },
  dna_window_start: { min: 0, max: 23 },
  dna_window_end: { min: 0, max: 23 },
  dna_batch: { min: 1, max: 10 },
} as const;

/**
 * Explicit operational assumptions kept together for review.
 * Changing any of these is a deliberate policy edit rather than a hidden magic number.
 */
export const DNA_REFRESH_ASSUMPTIONS = {
  timezone: 'Asia/Dubai',
  manualCooldownHours: 6,
  staleRunRecoveryMinutes: 30,
  timerIntervalMs: 5 * 60_000,
  maxSentenceHashesPerPage: 400,
  minSentenceChars: 25,
  maxSentenceChars: 400,
  redesignNewSentenceRatio: 0.6,
  maxCandidatesToModel: 12,
  maxNotesPerRefresh: 3,
  maxNoteTextChars: 160,
  minSummaryWordOverlap: 0.6,
  estimatedNoteOutputTokens: 160,
  crawlPageLimit: 7,
  autoRequalify: false,
} as const;

export interface DnaRefreshSettings {
  dna_refresh_enabled: boolean;
  dna_weekly_min_score: number;
  dna_monthly_min_score: number;
  dna_weekly_days: number;
  dna_monthly_days: number;
  dna_daily_max: number;
  dna_monthly_token_cap: number;
  dna_note_input_chars: number;
  dna_window_start: number;
  dna_window_end: number;
  dna_batch: number;
}

export type DnaRefreshSettingsPatch = Partial<
  Omit<DnaRefreshSettings, 'dna_refresh_enabled'> & {
    dna_refresh_enabled: boolean | 0 | 1;
  }
>;

export type DnaRefreshTrigger = 'SCHEDULE' | 'MANUAL';
export type DnaRefreshBand = 'WEEKLY' | 'MONTHLY' | 'MANUAL';
export type DnaRefreshStatus =
  | 'RUNNING'
  | 'BASELINE'
  | 'NO_CHANGE'
  | 'CHANGED'
  | 'SKIPPED'
  | 'FAILED';
export type CompanyChangeKind = 'PAGE' | 'REDESIGN' | 'SCORE';

export type DnaRefreshPauseReason =
  | ''
  | 'disabled'
  | 'outside window'
  | 'no ai provider'
  | 'daily limit'
  | 'monthly token cap';

export interface CompanyChangeItem {
  id: number;
  text: string;
  quote: string;
  source_url: string;
  category: string;
  detected_at: string;
  kind: CompanyChangeKind;
}

export interface ProjectChangeItem extends CompanyChangeItem {
  lead_id: number;
  company_name: string;
}

export interface LeadDnaChangesResponse {
  changes: CompanyChangeItem[];
  last_refreshed_at: string | null;
  next_due_at: string | null;
  band: 'WEEKLY' | 'MONTHLY' | null;
  requalify_suggested: boolean;
}

export interface DnaRefreshUsage {
  today_refreshes: number;
  daily_max: number;
  month_tokens: number;
  monthly_token_cap: number;
  utc_day: string;
  utc_month: string;
}

export interface DnaRefreshSettingsResponse {
  settings: DnaRefreshSettings;
  usage: DnaRefreshUsage;
  paused: boolean;
  pause_reason: DnaRefreshPauseReason;
  assumptions: typeof DNA_REFRESH_ASSUMPTIONS;
}
