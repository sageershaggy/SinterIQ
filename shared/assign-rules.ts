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

export interface DailyShareSettings {
  enabled: boolean;
  daily_limit: number;
  account_ids: number[];
  country: string;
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
