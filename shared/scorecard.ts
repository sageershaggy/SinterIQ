import type { Money, ScorecardMonthRevenue } from './revenue';

export const scorecardByValues = ['none', 'lane', 'brand', 'channel'] as const;
export type ScorecardBy = (typeof scorecardByValues)[number];

export interface ScorecardTargets {
  contacts: number;
  reply_rate: number;
  positive: number;
  audits: number;
  calls_booked: number;
  proposals: number;
  wins: number;
  bounce_rate: number;
}

export const DEFAULT_SCORECARD_TARGETS: ScorecardTargets = {
  contacts: 120,
  reply_rate: 4,
  positive: 10,
  audits: 10,
  calls_booked: 6,
  proposals: 3,
  wins: 1,
  bounce_rate: 2,
};

export interface ScorecardCounts {
  contacts: number;
  emails: number;
  emailed: number;
  replied: number;
  reply_rate: number | null;
  positive: number;
  audits: number;
  calls_booked: number;
  calls_held: number;
  proposals: number;
  wins: number;
  bounced: number;
  bounce_rate: number | null;
}

export interface ScorecardRow extends ScorecardCounts {
  key: string;
}

export interface ScorecardWeek {
  start: string;
  end: string;
  total: ScorecardCounts;
  rows: ScorecardRow[];
  revenue_added?: Money[];
  revenue_lost?: Money[];
  lost_without_value?: number;
}

export interface ScorecardResponse {
  tz: string;
  by: ScorecardBy;
  targets: ScorecardTargets;
  revenue_targets?: Money[];
  revenue_targets_month?: string;
  weeks: ScorecardWeek[];
  month?: ScorecardMonthRevenue;
  expected_no_date?: Money[];
  expected_no_date_count?: number;
  recurring_now?: Money[];
}

export const FALLBACK_DIMENSION_KEYS: Readonly<Record<Exclude<ScorecardBy, 'none'>, string>> = {
  lane: 'No lane',
  brand: 'No brand yet',
  channel: 'Not set',
};

const fallbackSet = new Set<string>(Object.values(FALLBACK_DIMENSION_KEYS));

export function isFallbackRowKey(key: string): boolean {
  return fallbackSet.has(key);
}

export function formatScorecardRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '–';
  return rate.toFixed(1) + '%';
}

export function isTargetMet(
  value: number | null,
  target: number,
  lowerIsBetter = false,
): boolean {
  if (value === null || !Number.isFinite(value)) return false;
  return lowerIsBetter ? value <= target : value >= target;
}

export function isBounceWarning(bounceRate: number | null, target: number): boolean {
  return bounceRate !== null && Number.isFinite(bounceRate) && bounceRate > target;
}

const shortMonths = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** Formats a YYYY-MM-DD Monday start date as e.g. "7 Dec" without local timezone drift. */
export function formatScorecardWeekStart(start: string, isCurrent = false): string {
  const parts = start.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return start;
  const [, month, day] = parts;
  const label = `${day} ${shortMonths[month - 1] ?? ''}`.trim();
  return isCurrent ? `${label} (this week)` : label;
}
