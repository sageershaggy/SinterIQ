import type { ReplyCategory } from './mailbox';
import type { Stage } from './stages';

export const inboxFilters = ['waiting', 'interested', 'all'] as const;
export type InboxFilter = (typeof inboxFilters)[number];

export interface InboxCounts {
  waiting: number;
  interested: number;
  all: number;
}

export interface InboxTarget {
  minutes: number;
  warn_minutes: number;
}

export interface InboxItem {
  id: number;
  lead_id: number;
  company: string;
  from_name: string;
  from_email: string;
  subject: string;
  snippet: string;
  received_at: string;
  reply_category: ReplyCategory | '';
  ooo_return_date: string | null;
  handled_at: string | null;
  assigned_to: number | null;
  owner_name: string | null;
  handed_off: boolean;
  stage: Stage;
  waiting: boolean;
  waiting_minutes: number;
  wait_label: string;
  late: boolean;
  is_delivery_report: boolean;
  auto_suppressed?: boolean;
}

export interface InboxResponse {
  items: InboxItem[];
  counts: InboxCounts;
  target: InboxTarget;
  page: number;
  total: number;
}
