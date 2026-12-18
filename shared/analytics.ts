import type { FunnelCounts, FunnelStatus } from './funnels';

export interface ConversionFunnelCounts {
  total: number;
  qualified: number;
  reachable: number;
  contacted: number;
  opened: number;
  replied: number;
  interested: number;
  converted: number;
}

export interface UnansweredReplyItem {
  contact_locked: boolean;
  lead_id: number;
  lead_name: string;
  from_email: string;
  subject: string;
  received_at: string;
  reply_category: string;
}

export interface OverdueCallbackItem {
  lead_id: number;
  lead_name: string;
  next_action_at: string;
  outcome: string;
  assigned_to_name: string;
}

export interface UncontactedHighFitItem {
  lead_id: number;
  lead_name: string;
  score: number;
  contact_email: string;
  contact_phone: string;
}

export interface MissingContactItem {
  lead_id: number;
  lead_name: string;
  score: number | null;
  website: string;
}

export interface ActionBucket<T> {
  total: number;
  items: T[];
}

export interface ActionsToday {
  unanswered_replies: ActionBucket<UnansweredReplyItem>;
  overdue_callbacks: ActionBucket<OverdueCallbackItem>;
  uncontacted_high_fit: ActionBucket<UncontactedHighFitItem>;
  missing_contacts: ActionBucket<MissingContactItem>;
}

export interface SourceAttributionRow {
  source: string;
  total: number;
  qualified: number;
  contacted: number;
  replied: number;
  converted: number;
}

export interface ServiceAttributionRow {
  category: string;
  qualified: number;
  contacted: number;
  replied: number;
  converted: number;
}

export interface TopFunnelRow {
  id: number;
  name: string;
  status: FunnelStatus;
  sent: number;
  open_rate: number | null;
  reply_rate: number | null;
  converted: number;
  variants?: FunnelCounts extends { variants?: infer V } ? V : undefined;
}

export interface ConversionAnalytics {
  funnel: ConversionFunnelCounts;
  actions_today: ActionsToday;
  by_source: SourceAttributionRow[];
  by_service: ServiceAttributionRow[];
  top_funnels: TopFunnelRow[];
}
