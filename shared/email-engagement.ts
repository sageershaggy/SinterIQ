/** What happened to one sent email. The best signal wins, in this order. */
export type EmailStatus = 'UNSUBSCRIBED' | 'BOUNCED' | 'REPLIED' | 'CLICKED' | 'OPENED' | 'SENT';

export const emailStatusLabels: Record<EmailStatus, string> = {
  UNSUBSCRIBED: 'Unsubscribed',
  BOUNCED: 'Bounced',
  REPLIED: 'Replied',
  CLICKED: 'Clicked',
  OPENED: 'Opened',
  SENT: 'Sent',
};

export interface ClickedLink {
  /** The address the author wrote, never the counting one. */
  url: string;
  click_count: number;
  first_clicked_at: string;
  last_clicked_at: string;
}

export interface EmailEngagement {
  status: EmailStatus;
  /** The message carried the open image. */
  opens_counted: boolean;
  open_count: number;
  first_opened_at: string | null;
  last_opened_at: string | null;
  /** The message carried at least one counted link. */
  clicks_counted: boolean;
  click_count: number;
  first_clicked_at: string | null;
  last_clicked_at: string | null;
  /** Clicks that look like a security scanner. Never part of click_count. */
  automatic_clicks: number;
  links: ClickedLink[];
}

export function emailStatus(signals: {
  unsubscribed: boolean;
  bounced: boolean;
  replied: boolean;
  clicks: number;
  opens: number;
}): EmailStatus {
  if (signals.unsubscribed) return 'UNSUBSCRIBED';
  if (signals.bounced) return 'BOUNCED';
  if (signals.replied) return 'REPLIED';
  if (signals.clicks > 0) return 'CLICKED';
  return signals.opens > 0 ? 'OPENED' : 'SENT';
}
