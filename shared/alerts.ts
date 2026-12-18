export type AlertEventType =
  | 'reply'
  | 'hot_open'
  | 'high_upwork'
  | 'handoff_waiting'
  | 'deal_won'
  | 'deal_lost'
  | 'mailbox_paused'
  | 'call_starting'
  | 'callback_due'
  | 'test';

export interface ProjectAlertSettings {
  project_id: number;
  enabled: boolean;
  has_webhook_url: boolean;
  /** Masked host-only preview (e.g. https://hooks.slack.com/…); never the secret path/token. */
  webhook_preview: string;
  on_reply: boolean;
  on_hot_open: boolean;
  on_high_upwork: boolean;
  min_upwork_score: number;
  on_handoff_waiting: boolean;
  on_deal_won: boolean;
  on_deal_lost: boolean;
  on_mailbox_paused: boolean;
  on_call_starting: boolean;
  on_callback_due: boolean;
  bell_handoff_waiting: boolean;
  bell_deal_won: boolean;
  bell_deal_lost: boolean;
  bell_mailbox_paused: boolean;
  bell_call_starting: boolean;
  bell_callback_due: boolean;
  last_sent_at: string | null;
  last_error: string;
  updated_at: string;
}

/**
 * Slack/Discord/generic JSON webhook payload.
 * Never carries personal contact email addresses or phone numbers.
 */
export interface AlertWebhookPayload {
  text: string;
  event: AlertEventType;
  project_id: number;
  project_name: string;
  lead_id?: number;
  lead_name?: string;
  signal_id?: number;
  link?: string;
  details: Record<string, string | number | boolean>;
}
