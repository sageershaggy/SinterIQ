export type FunnelStepChannel = 'email' | 'call' | 'task' | 'stop';
export type FunnelStepCondition = 'if_no_reply';

export interface FunnelStep {
  delay_days: number;
  /**
   * Preferred local send time on the due day, as HH:mm. Empty means send as soon as the
   * delay elapses. Sequences stay relative to enrollment; this only picks the clock time.
   */
  send_time?: string;
  /** Absent means 'email', so stored email-only funnels keep working. */
  channel?: FunnelStepChannel;
  /** Explicit branch condition for follow-up steps ("If no reply after N days then..."). */
  condition?: FunnelStepCondition;
  /** Short title for a call task or general task step (3 to 120 characters). */
  title?: string;
  /** Optional script hint / task note / stop reason (up to 500 characters). */
  note?: string;
  subject?: string;
  to?: string;
  /** Plain text. Also the text alternative when the message is designed. */
  body?: string;
  /**
   * A message designed with the old block editor. Still delivered as written; the rich-text
   * editor opens it as HTML.
   */
  blocks?: EmailBlock[];
  /** A message written in the rich-text editor, in the allowlisted email dialect. */
  html?: string;
  /** Uploaded files sent with this message. */
  attach_company_image?: boolean;
  attachment_ids?: number[];
  /** Optional A/B test Variant B subject override. */
  subject_b?: string;
  /** Optional A/B test Variant B plain-text body override. */
  body_b?: string;
  /** Optional A/B test Variant B allowlisted rich-text HTML override. */
  html_b?: string;
  /** Optional template library id + revision when sourced from a template. */
  template_id?: number;
  template_revision?: number;
}
export const stepChannelLabels: Record<FunnelStepChannel, string> = {
  email: 'Email',
  call: 'Call task',
  task: 'Task',
  stop: 'Stop sequence',
};

export function stepTitle(step: FunnelStep) {
  if (isStopStep(step)) return step.note || stepChannelLabels.stop;
  if (isNonEmailStep(step)) return step.title || stepChannelLabels[step.channel!];
  return step.subject || stepChannelLabels.email;
}

export function stepCondition(step: Pick<FunnelStep, 'condition'>, index: number) {
  return index > 0 ? step.condition : undefined;
}

export function isCallStep(step: Pick<FunnelStep, 'channel'> | null | undefined): boolean {
  return step?.channel === 'call';
}
export function isTaskStep(step: Pick<FunnelStep, 'channel'> | null | undefined): boolean {
  return step?.channel === 'task';
}
export function isStopStep(step: Pick<FunnelStep, 'channel'> | null | undefined): boolean {
  return step?.channel === 'stop';
}
export function isNonEmailStep(step: Pick<FunnelStep, 'channel'> | null | undefined): boolean {
  return step?.channel === 'call' || step?.channel === 'task' || step?.channel === 'stop';
}
export type FunnelVariant = 'A' | 'B';
export function stepHasVariantB(
  step: Pick<FunnelStep, 'channel' | 'subject_b' | 'body_b' | 'html_b'>,
) {
  if (isNonEmailStep(step)) return false;
  return Boolean(
    (step.subject_b && step.subject_b.trim()) ||
      (step.body_b && step.body_b.trim()) ||
      (step.html_b && step.html_b.trim()),
  );
}
export function funnelHasAbTest(
  steps: Array<Pick<FunnelStep, 'channel' | 'subject_b' | 'body_b' | 'html_b'>>,
) {
  return steps.some(stepHasVariantB);
}
import { nextStepBands, type EmailBlock, type Lead } from './types';

export type FunnelStatus = 'DRAFT' | 'ACTIVE' | 'PAUSED';
/**
 * The fit scores a campaign is meant for. The composer pre-selects by band: 80 and above to the
 * high-quality campaign, 70–79 to the email campaign. Anyone can still pick another.
 */
export type FitBand = 'ANY' | 'HIGH' | 'EMAIL';
export const fitBandFloors = { high: nextStepBands.call, email: nextStepBands.email } as const;
export const fitBandLabels: Record<FitBand, string> = {
  ANY: 'Any fit score',
  HIGH: 'Fit 80–100 · high-quality campaign',
  EMAIL: 'Fit 70–79 · email campaign',
};
export function bandForScore(score: number | null): 'HIGH' | 'EMAIL' | 'LOW' | null {
  if (score === null || score === undefined) return null;
  if (score >= fitBandFloors.high) return 'HIGH';
  if (score >= fitBandFloors.email) return 'EMAIL';
  return 'LOW';
}
/**
 * Picks the campaign the composer offers first. Only a campaign that declared the lead's band is
 * suggested — an active one before a draft, the newest first — so nothing lands in the wrong
 * sequence by accident; without one, a one-off email is the suggestion.
 */
export function suggestCampaign(
  lead: Pick<Lead, 'score'> & Partial<Pick<Lead, 'stale' | 'status' | 'outreach_hold'>>,
  campaigns: Array<{ id: number; fit_band: FitBand; status: FunnelStatus; blocked?: string }>,
): { funnel_id: number | null; reason: string } {
  const band = lead.stale ? null : bandForScore(lead.score);
  if (lead.stale)
    return {
      funnel_id: null,
      reason: 'The fit score is out of date. Requalify to get a suggestion.',
    };
  if (lead.outreach_hold)
    return { funnel_id: null, reason: 'Review the new check before more outreach.' };
  if (lead.status === 'NEEDS_REVIEW')
    return { funnel_id: null, reason: 'Not qualified. Review with client before outreach.' };
  if (lead.score !== null && lead.score < nextStepBands.review)
    return { funnel_id: null, reason: 'Fit ' + lead.score + ' is below 50. Not a fit.' };
  if (lead.status === 'NOT_A_TARGET' || lead.status === 'DISQUALIFIED')
    return { funnel_id: null, reason: 'Not a fit.' };
  if (band === null)
    return {
      funnel_id: null,
      reason: 'This lead has no fit score yet, so a one-off email is suggested.',
    };
  if (band === 'LOW')
    return { funnel_id: null, reason: 'Not qualified. Review with client before outreach.' };
  const rank = (status: FunnelStatus) => (status === 'ACTIVE' ? 0 : status === 'DRAFT' ? 1 : 2);
  const matches = campaigns
    .filter((campaign) => campaign.fit_band === band)
    .sort((a, b) => rank(a.status) - rank(b.status) || b.id - a.id);
  const match = matches.find((campaign) => !campaign.blocked);
  const range = band === 'HIGH' ? '80–100' : '70–79';
  if (match)
    return {
      funnel_id: match.id,
      reason: 'Suggested for fit ' + lead.score + ' (the ' + range + ' campaign).',
    };
  // The right campaign exists but this lead cannot start it yet: say why, rather than
  // pre-selecting something that cannot be sent.
  if (matches.length)
    return {
      funnel_id: null,
      reason:
        'The ' +
        range +
        ' campaign is not available for this lead: ' +
        matches[0].blocked +
        ' A one-off email is suggested.',
    };
  return {
    funnel_id: null,
    reason:
      'No campaign is set up for fit ' +
      range +
      ' yet. Send a one-off email, or pick any campaign.',
  };
}
/** Where a funnel's leads are, for the progress strip on the funnels page. */
export interface FunnelProgress {
  /** Active sequences by the step they are waiting for: index 0 waits for step 1. */
  waiting: [number, number, number, number];
  replied: number;
  bounced: number;
  stopped: number;
  blocked: number;
  completed: number;
  total: number;
}
/**
 * How many of a funnel's sequences reached each stage, counted once per enrollment (one
 * recipient's sequence) by the server. The stages are not a partition: a sequence that was sent,
 * opened and replied to counts in all three.
 */
export interface VariantStats {
  enrolled: number;
  sent: number;
  opened: number;
  replied: number;
  open_rate: number | null;
  reply_rate: number | null;
}
export interface FunnelCounts {
  /** Every sequence in the funnel. */
  enrolled: number;
  /** At least one message accepted by the mailbox (a hand-sent first message included). */
  sent: number;
  /** At least one message whose image was loaded. Approximate by nature. */
  opened: number;
  /**
   * A reply, interest or conversion recorded on the sequence, or a reply from its recipient
   * matched to the lead after it joined (which also counts where the funnel keeps going).
   */
  replied: number;
  /** Any follow-up email after step 1 was accepted by the mailbox. */
  followed_up: number;
  /** Stopped by a bounce, or the recipient's address bounced for this lead after it joined. */
  bounced: number;
  /** Of the sequences sent, the share opened; null while nothing has been sent. */
  open_rate: number | null;
  /** Of the sequences sent, the share replied to; null while nothing has been sent. */
  reply_rate: number | null;
  /** Present when the funnel has Variant B enrollments. */
  variants?: { A: VariantStats; B: VariantStats };
}
export const emptyCounts: FunnelCounts = {
  enrolled: 0,
  sent: 0,
  opened: 0,
  replied: 0,
  followed_up: 0,
  bounced: 0,
  open_rate: null,
  reply_rate: null,
};
export interface Funnel {
  id: number;
  project_id: number;
  name: string;
  audience: string;
  steps: FunnelStep[];
  status: FunnelStatus;
  revision: number;
  created_at: string;
  /** An edit, a start or pause, the open-counting switch or new enrollments; not each send. */
  updated_at: string;
  enrolled_count: number;
  queued_count: number;
  converted_count: number;
  /** Whether a matched incoming reply stops this sequence's remaining messages. */
  stop_on_reply: boolean;
  /** Skip Saturday/Sunday and schedule follow-ups in recipient business hours. */
  skip_weekends: boolean;
  /** "Count opens": messages not yet sent carry a 1×1 image that records when they are opened. */
  track_opens: boolean;
  fit_band: FitBand;
  progress?: FunnelProgress;
  counts?: FunnelCounts;
}
/**
 * A funnel that has run its course: started at some point, has leads, and none of them is still
 * waiting for a message. It can still be Active, and then a lead added later starts it again.
 */
export function funnelCompleted(
  funnel: Pick<Funnel, 'status' | 'enrolled_count' | 'queued_count'>,
) {
  return funnel.status !== 'DRAFT' && funnel.enrolled_count > 0 && funnel.queued_count === 0;
}
export type OutreachOutcome = 'REPLIED' | 'INTERESTED' | 'CONVERTED' | 'STOPPED' | 'UNSUBSCRIBED';
export interface Enrollment {
  approved_step?: number | null;
  id: number;
  funnel_id: number;
  lead_id: number;
  lead_name: string;
  recipient: string;
  contact_locked?: boolean;
  status: string;
  next_step: number;
  next_send_at: number;
  reason: string;
  created_by: string;
  updated_at: string;
  stop_cause?: string;
  /** The researched contact (lead_contacts) this sequence mails; null for the primary contact. */
  contact_id?: number | null;
  /** Assigned A/B test variant for this enrollment. */
  variant?: FunnelVariant;
  /** Per-company pause metadata (status stays QUEUED so opt-out/bounce/reply still stop it). */
  paused_at?: string | null;
  paused_until?: number | null;
  paused_by?: string;
  pause_reason?: string;
  paused?: boolean;
}

export const funnelGenerateAngles = [
  'general',
  'web_refresh',
  'ai_automation',
  'growth_seo',
  'signal_led',
] as const;
export type FunnelGenerateAngle = (typeof funnelGenerateAngles)[number];
export const funnelGenerateAngleLabels: Record<FunnelGenerateAngle, string> = {
  general: 'Service introduction',
  web_refresh: 'Website / UX / SEO refresh',
  ai_automation: 'AI workflow automation & ops',
  growth_seo: 'Digital marketing & growth',
  signal_led: 'Buying signal / hiring trigger',
};
export const funnelGreetingStyles = ['named', 'team'] as const;
export type FunnelGreetingStyle = (typeof funnelGreetingStyles)[number];
export interface GeneratedFunnelDraft {
  name: string;
  audience: string;
  fit_band: FitBand;
  steps: FunnelStep[];
  notes: string;
  voice_flags?: import('./brand-voice').VoiceKitFlags;
}

export function enrollmentPaused(
  row: { paused_at: string | null; paused_until: number | null },
  now: number,
) {
  return row.paused_at !== null && (row.paused_until === null || row.paused_until > now);
}

export function stopsFollowUp(status: string | undefined, allowReplied = false) {
  return (
    ['INTERESTED', 'CONVERTED', 'UNSUBSCRIBED', 'STOPPED'].includes(status ?? '') ||
    (status === 'REPLIED' && !allowReplied)
  );
}
