import type { CompanyFilter } from './company-filter';

export const assignRuleTargetTypes = ['person', 'fewest_open', 'leave_unassigned'] as const;
export type AssignRuleTargetType = (typeof assignRuleTargetTypes)[number];

export interface AssignRuleConditions {
  country?: string;
  industry?: string;
  lane?: string;
  channel?: string;
  campaign_id?: number;
  service_fit?: string;
  brand_id?: number;
  came_to_us?: boolean;
  /** AND/OR groups, on top of the conditions above. */
  filter?: CompanyFilter;
}

export interface AssignRule {
  id: number;
  project_id: number;
  name: string;
  position: number;
  enabled: boolean;
  conditions: AssignRuleConditions;
  target_type: AssignRuleTargetType;
  target_account_id: number | null;
  target_account_name: string | null;
  target_account_ids: number[];
  target_account_names: string[];
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface AssignRuleMatch {
  lead_id: number;
  lead_name: string;
  rule_id: number;
  rule_name: string;
  action: 'assign' | 'leave_unassigned';
  assignee_id: number | null;
  assignee_name: string | null;
}

export interface AssignRulePreview {
  total_unassigned: number;
  matches: AssignRuleMatch[];
  to_assign_count: number;
  left_unassigned_count: number;
  no_match_count: number;
  fingerprint: string;
}

export interface AssignRuleTestResult {
  lead_id: number;
  lead_name: string;
  matched: boolean;
  rule_id: number | null;
  rule_name: string | null;
  action: 'assign' | 'leave_unassigned' | 'no_match';
  assignee_id: number | null;
  assignee_name: string | null;
  skipped_rules: Array<{ rule_id: number; rule_name: string; reason: string }>;
}

export interface AssignRuleApplyResult {
  assigned: number;
  by_person: Array<{ account_id: number; name: string; count: number }>;
  left_unassigned: number;
}

export interface DailySharePercent {
  account_id: number;
  percent: number;
}

/** Whole percentages for an even split: 34, 33, 33. For show; an even split stores none. */
export function evenPercents(count: number) {
  return Array.from(
    { length: count },
    (_, index) => Math.floor(100 / count) + (index < 100 % count ? 1 : 0),
  );
}

/** When a chosen person has left, the others share their part in proportion. Totals 100 again. */
export function rescalePercents(percentages: DailySharePercent[], active: readonly number[]) {
  const kept = percentages.filter((p) => active.includes(p.account_id));
  if (kept.length === percentages.length) return percentages;
  const total = kept.reduce((sum, p) => sum + p.percent, 0);
  const next = kept.map((p) => ({ ...p, percent: Math.floor((p.percent * 100) / total) }));
  const spare = 100 - next.reduce((sum, p) => sum + p.percent, 0);
  kept
    .map((p, index) => ({ index, rest: (p.percent * 100) % total }))
    .sort((a, b) => b.rest - a.rest)
    .slice(0, spare)
    .forEach(({ index }) => next[index].percent++);
  return next;
}

export interface DailyShareSettings {
  enabled: boolean;
  daily_limit: number;
  account_ids: number[];
  country: string;
  /** One whole percentage per chosen person, 100 in total. Empty means an even split. */
  percentages: DailySharePercent[];
  /** Which ready companies to hand out. Null means all of them. */
  filter: CompanyFilter | null;
}

export interface DailyShareStatus {
  settings: DailyShareSettings;
  people: Array<{ id: number; name: string }>;
  today: Array<{ id: number; name: string; count: number }>;
  total: number;
  ready: { qualified: number; review: number };
  time_zone: string;
  next: 'off' | 'today' | 'tomorrow' | 'top_up' | 'archived';
}
