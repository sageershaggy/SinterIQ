import type { MailboxWarmup } from './sending-policy';

export const replySubject = (subject: string) =>
  ('Re: ' + (subject || 'Your message').replace(/^re:\s*/i, '')).slice(0, 200);

export interface IncomingSettings {
  /** A mailbox belongs to one project and one brand. */
  project_id: number;
  mailbox_id?: number;
  /** Other mailboxes polling this same inbox; each ingests its own copy of every message. */
  shared_with: string[];
  host: string;
  username: string;
  folder: string;
  enabled: boolean;
  has_password: boolean;
  revision: number;
  last_sync: string;
  last_error: string;
}
export interface MailboxIncomingPublic {
  host: string;
  username: string;
  folder: string;
  enabled: boolean;
  has_password: boolean;
  last_sync: string;
  last_error: string;
  shared_with: string[];
}
export type DnsState = 'pass' | 'fail' | 'unknown';
export interface MailboxDnsPublic {
  spf: DnsState;
  dkim: DnsState;
  dmarc: DnsState;
  dmarc_policy: string;
  dkim_selector: string;
  checked_at: string;
}
export interface MailboxBouncePublic {
  sent: number;
  bounced: number;
  rate_percent: number;
  window_days: number;
  min_sample: number;
  enough_sample: boolean;
}
export interface MailboxPausedPublic {
  at: string;
  reason: string;
  detail: string;
}
export interface MailboxPublic {
  id: number;
  project_id: number;
  project_name?: string;
  project_archived_at?: string | null;
  brand_id: number;
  brand_name: string;
  brand_colour?: string;
  owner: { id: number; name: string } | null;
  active: boolean;
  from_name: string;
  from_email: string;
  reply_to: string;
  copy_to: string;
  signature: string;
  signature_design?: import('./signature').Signature | null;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  has_password: boolean;
  configured: boolean;
  daily_cap: number;
  effective_cap: number;
  sent_today: number;
  warmup_started_on: string | null;
  warmup: MailboxWarmup;
  dns: MailboxDnsPublic;
  bounce: MailboxBouncePublic;
  paused: MailboxPausedPublic | null;
  cooldown_until: string | null;
  restart: { percent: number; detail: string } | null;
  warning?: string;
  incoming: MailboxIncomingPublic;
  revision: number;
}
export interface ProjectMailSettings {
  booking_link: string;
  outreach_proof: string;
}
export const replyCategories = [
  'INTERESTED',
  'QUESTION',
  'REFERRAL',
  'NOT_NOW',
  'NOT_INTERESTED',
  'OUT_OF_OFFICE',
  'UNSUBSCRIBE',
] as const;
export type ReplyCategory = (typeof replyCategories)[number];

export interface IncomingMessage {
  id: number;
  project_id: number | null;
  lead_id: number | null;
  company: string | null;
  from_email: string;
  from_name: string;
  to_email: string;
  subject: string;
  body: string;
  received_at: string;
  read_at: string | null;
  attachment_count: number;
  notice: string;
  reply_category?: ReplyCategory | '';
  reply_category_by?: number | null;
  reply_summary?: string;
  ooo_return_date?: string | null;
  handled_at?: string | null;
  auto_suppressed?: boolean;
}
export type MailFolder = 'inbox' | 'outbox' | 'sent' | 'drafts';
export interface MailRow {
  id: number;
  kind: 'incoming' | 'outgoing' | 'queue' | 'draft';
  project_id: number | null;
  lead_id: number | null;
  company: string | null;
  address: string;
  subject: string;
  body: string;
  status: string;
  timestamp: string;
  notice: string;
}
export interface MailPage {
  items: MailRow[];
  total: number;
  counts: Record<MailFolder, number>;
  /** Emails in this folder sent before a mailbox changed its address. Hidden unless asked for. */
  earlier: number;
  incoming: IncomingSettings;
  outgoing_configured: boolean;
}
export interface SendingCheck {
  checked_at: number;
  placeholders: number;
  failed: number;
  uncertain: number;
  open: number;
  unconfirmed: number;
  below_score: number;
  threshold: number;
}
