import type { DealOutcome } from './sales';

export interface Money {
  currency: string;
  amount: number;
}

export interface RevenueSummary {
  revenue_added: Money[];
  revenue_lost: Money[];
  lost_without_value: number;
}

export interface ScorecardMonthRevenue extends RevenueSummary {
  start: string;
  end: string;
  expected_weighted?: Money[];
  expected_unweighted?: Money[];
  expected_no_confidence?: Money[];
  expected_no_confidence_count?: number;
}

export interface RevenueTargetsResponse {
  month: string;
  targets: Money[];
  currencies: string[];
}

export interface RevenueDealRow {
  deal_id: number;
  lead_id: number;
  name: string;
  plan: string;
  monthly_value: number | null;
  setup_fee: number | null;
  currency: string;
  closed_at: string;
  lost_reason: string;
  reason_code?: string | null;
  competitor_name?: string;
  archived: boolean;
}

export interface RevenueDealsResponse {
  from: string;
  to: string;
  outcome: DealOutcome;
  deals: RevenueDealRow[];
  totals: Money[];
}

export function formatRevenueMoney(item: Money): string {
  return `${item.currency.toUpperCase()} ${item.amount.toLocaleString('en-US')}`;
}

export function formatRevenueList(items: readonly Money[]): string {
  if (!items.length) return '–';
  return items.map(formatRevenueMoney).join(' · ');
}

export function formatLostWithoutValue(count: number): string {
  if (count <= 0) return '';
  return count === 1 ? '1 lost deal has no value' : `${count} lost deals have no value`;
}

/** Shifts a YYYY-MM-DD calendar day back by one day without local timezone drift. */
export function previousCalendarDay(ymd: string): string {
  const parts = ymd.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return ymd;
  const [y, m, d] = parts;
  const prev = new Date(Date.UTC(y, m - 1, d - 1));
  const py = String(prev.getUTCFullYear()).padStart(4, '0');
  const pm = String(prev.getUTCMonth() + 1).padStart(2, '0');
  const pd = String(prev.getUTCDate()).padStart(2, '0');
  return `${py}-${pm}-${pd}`;
}

export function revenueDealsUrl(
  projectId: number,
  from: string,
  to: string,
  outcome: DealOutcome,
  tz?: string,
): string {
  const params = new URLSearchParams({ from, to, outcome });
  if (tz) params.set('tz', tz);
  return `/projects/${projectId}/revenue/deals?${params.toString()}`;
}
