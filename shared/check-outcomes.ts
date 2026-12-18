import type { Money } from './revenue';

export const CHECK_OUTCOMES_MIN_SAMPLE = 10;
export const CHECK_OUTCOMES_MATURITY_DAYS = 30;

export interface CheckOutcomeRate {
  count: number;
  /** Percentage of `checked` (0–100, 1 decimal), or null when `checked === 0`. */
  rate: number | null;
}

export interface CheckOutcomeRow {
  key: string;
  label: string;
  /** Companies checked that are at least 30 days old. */
  checked: number;
  /** Companies checked that are younger than 30 days (excluded from mature percentages). */
  too_new: number;
  /** True when `checked < 10` ("Too few to tell"). */
  too_few_to_tell: boolean;
  qualified_by_person: CheckOutcomeRate;
  replied: CheckOutcomeRate;
  positive_reply: CheckOutcomeRate;
  call_booked: CheckOutcomeRate;
  won: CheckOutcomeRate;
  /** Won monthly deal value grouped per currency; currencies are never combined. */
  revenue_won: Money[];
}

export interface CheckOutcomesReport {
  as_of: string;
  min_sample: number;
  maturity_days: number;
  summary: CheckOutcomeRow;
  by_training_version: CheckOutcomeRow[];
  by_score_band: CheckOutcomeRow[];
  by_service: CheckOutcomeRow[];
  by_source: CheckOutcomeRow[];
  by_month: CheckOutcomeRow[];
}
