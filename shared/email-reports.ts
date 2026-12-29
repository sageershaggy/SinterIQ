export const BEST_SEND_TIME_MIN_SAMPLE = 20;

export interface EmailActivityRow {
  message_id: number;
  lead_id: number;
  company: string;
  owner: string | null;
  to_email: string;
  subject: string;
  clicks: number;
  opens: number;
  last_activity_ms: number;
}

export interface EmailActivityPage {
  rows: EmailActivityRow[];
  has_more: boolean;
}

export const weekdayLabels: Record<number, string> = {
  1: 'Mon',
  2: 'Tue',
  3: 'Wed',
  4: 'Thu',
  5: 'Fri',
  6: 'Sat',
  7: 'Sun',
};

export interface EmailCounts {
  sent: number;
  human_replies: number;
  positive_replies: number;
  calls_booked: number;
  handoffs: number;
  bounces: number;
  unsubscribes: number;
  /** Emails opened at least once. Secondary approximate metric. */
  opens: number;
  /** Emails that carried the open image: what open_rate is measured against. */
  tracked_opens: number;
  /** Emails with at least one click by a person. */
  clicks: number;
  /** Emails that carried at least one counted link: what click_rate is measured against. */
  tracked_clicks: number;
}

export interface EmailRates {
  reply_rate: number | null;
  positive_rate: number | null;
  bounce_rate: number | null;
  unsubscribe_rate: number | null;
  open_rate: number | null;
  click_rate: number | null;
}

export type EmailMetrics = EmailCounts & EmailRates;

export interface TemplateRevisionMetrics extends EmailMetrics {
  template_id: number;
  template_revision: number;
  template_name: string;
  purpose: string;
  status: string;
}

export interface SequenceStepMetrics extends EmailMetrics {
  funnel_id: number;
  funnel_name: string;
  funnel_status: string;
  step: number;
  step_number: number;
  channel: string;
  label: string;
}

export interface BestSendTimeCell {
  /** ISO weekday: 1 = Monday .. 7 = Sunday in recipient's time zone. */
  weekday: number;
  weekday_label: string;
  /** 0..23 hour in recipient's time zone. */
  hour: number;
  sent: number;
  /** Null when sent < min_sample (20). */
  replies: number | null;
  /** Null when sent < min_sample (20). */
  reply_rate: number | null;
  too_few: boolean;
  label: string;
}

export interface EmailPerformanceReport {
  /** Every outreach email of the project. Answers sent to someone who wrote first are left out. */
  overall: EmailMetrics;
  by_template_revision: TemplateRevisionMetrics[];
  by_sequence_step: SequenceStepMetrics[];
  best_send_times: BestSendTimeCell[];
  top_send_times: BestSendTimeCell[];
  min_sample: number;
  opens_note: string;
}

export function buildSendTimeCells(
  counts: ReadonlyArray<{ weekday: number; hour: number; sent: number; replies: number }>,
  minSample = BEST_SEND_TIME_MIN_SAMPLE,
): { cells: BestSendTimeCell[]; top: BestSendTimeCell[] } {
  const cells: BestSendTimeCell[] = counts
    .filter((c) => c.sent > 0 && c.weekday >= 1 && c.weekday <= 7 && c.hour >= 0 && c.hour <= 23)
    .sort((a, b) => a.weekday - b.weekday || a.hour - b.hour)
    .map((c) => {
      const tooFew = c.sent < minSample;
      const rate = tooFew ? null : c.replies / c.sent;
      return {
        weekday: c.weekday,
        weekday_label: weekdayLabels[c.weekday] ?? String(c.weekday),
        hour: c.hour,
        sent: c.sent,
        replies: tooFew ? null : c.replies,
        reply_rate: rate,
        too_few: tooFew,
        label: tooFew ? 'too few' : `${Math.round((rate ?? 0) * 100)}%`,
      };
    });

  const top = cells
    .filter((c) => !c.too_few && c.reply_rate !== null)
    .slice()
    .sort((a, b) => (b.reply_rate ?? 0) - (a.reply_rate ?? 0) || b.sent - a.sent || a.weekday - b.weekday || a.hour - b.hour)
    .slice(0, 5);

  return { cells, top };
}
