import type { LeadIntakeSummary } from './intake';
import type { Stage } from './stages';

export const INBOUND_OVERDUE_WORKING_MINUTES = 4 * 60;

export const inquiryGroupKeys = ['new', 'waiting_for_check', 'overdue', 'contacted_again'] as const;
export type InquiryGroupKey = (typeof inquiryGroupKeys)[number];

export const inquiryGroupLabels: Record<InquiryGroupKey, string> = {
  new: 'New',
  waiting_for_check: 'Waiting for a check',
  overdue: 'Overdue',
  contacted_again: 'Contacted us again',
};

export interface InquiryItem {
  lead_id: number;
  name: string;
  website: string;
  country: string;
  stage: Stage;
  assigned_to: number | null;
  assigned_to_name: string | null;
  came_to_us_at: string | null;
  contacted_again: boolean;
  contacted_again_at: string | null;
  contacted_again_count: number;
  working_minutes: number;
  wait_label: string;
  overdue: boolean;
  escalated_at: string | null;
  latest_intake: LeadIntakeSummary | null;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  contact_locked: boolean;
}

export interface InquiriesInboxResponse {
  as_of: string;
  overdue_working_minutes: number;
  counts: Record<InquiryGroupKey, number>;
  groups: Record<InquiryGroupKey, InquiryItem[]>;
}

export interface EscalationRunResult {
  checked: number;
  escalated: number;
  lead_ids: number[];
}
