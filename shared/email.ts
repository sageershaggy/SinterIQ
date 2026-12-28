import type { FitBand, FunnelStepChannel } from './funnels';

export const testInboxLabels = { gmail: 'Gmail', outlook: 'Outlook', yahoo: 'Yahoo', other: 'Other' };

/** Only submit a group when every recipient approved in the preview still matches. */
export function groupReviews(
  people: { id: number }[],
  previews: { reviewed?: string }[],
  approved: Record<number, string>,
) {
  if (previews.length !== people.length) return null;
  const reviews = people.map(({ id }) => approved[id]);
  return reviews.every((hash, i) => hash && hash === previews[i].reviewed) ? reviews : null;
}

/** An uploaded attachment or inline image. The bytes stay on the server. */
export interface EmailFile {
  id: number;
  project_id: number;
  kind: 'attachment' | 'image';
  filename: string;
  content_type: string;
  size: number;
  width: number | null;
  height: number | null;
  created_at: string;
}
/** A campaign as the composer offers it: its defaults, and whether this lead can join it. */
export interface CampaignOption {
  id: number;
  name: string;
  audience: string;
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED';
  fit_band: FitBand;
  stop_on_reply: boolean;
  skip_weekends?: boolean;
  steps: Array<{
    channel?: FunnelStepChannel;
    title?: string;
    note?: string;
    subject: string;
    html: string;
    delay_days: number;
    send_time: string;
    attachment_ids: number[];
  }>;
  /** Empty when the lead can join; otherwise the reason it cannot, in plain words. */
  blocked: string;
  /** Set when one selected contact caused the block. */
  blocked_recipient?: string;
}
/** "Add to campaign" for one person found on the company's website. */
export interface ContactCampaigns {
  contact: { id: number; name: string; email: string; locked?: boolean };
  /** Every campaign in the project; `blocked` says why this person cannot join one now. */
  campaigns: CampaignOption[];
}
/** A contact just added to a campaign: when each of its messages is due. */
export interface ContactEnrolled {
  enrolled: number;
  skipped: number;
  funnel_id: number;
  funnel_name: string;
  funnel_status: 'DRAFT' | 'ACTIVE' | 'PAUSED';
  /** One ISO time per message, message 1 first. */
  schedule: string[];
  schedules?: string[][];
}
export interface CampaignSuggestion {
  funnel_id: number | null;
  reason: string;
}
/** What the composer saves as a private draft while someone writes. */
export interface EmailDraftDocument {
  reply_to_message_id?: number;
  contacts?: { id: number; email: string }[];
  contact_id?: number;
  to: string;
  subject: string;
  preview_text: string;
  html?: string;
  blocks?: unknown[];
  /** null is a one-off email; a number is the campaign this email starts. */
  funnel_id?: number | null;
  attachment_ids?: number[];
  /** Chosen follow-up times, ISO strings, one per later campaign message. */
  followups?: string[];
  /** Optional template id + revision used to compose this email. */
  template_id?: number | null;
  template_revision?: number | null;
  /** Set when a scheduled send was blocked at send time and returned to drafts. */
  blocked_reason?: string;
}
/** Build the rich-text send request from the editable fields of a new or restored draft. */
export function composerMessage(
  draft: EmailDraftDocument,
  attachmentIds: number[],
  clearDraft: boolean,
) {
  const { to, subject, preview_text, html, reply_to_message_id } = draft;
  return {
    to,
    contact_id: draft.contact_id,
    subject,
    preview_text,
    html,
    reply_to_message_id,
    attachment_ids: attachmentIds,
    clear_draft: clearDraft,
  };
}

export interface BounceNotice {
  recipient: string;
  source: 'SMTP' | 'DSN';
  created_at: string;
}

/** Another saved address to suggest after a bounce. Null contact_id: the company's own record. */
export interface NextAddress {
  email: string;
  contact_id: number | null;
  name: string;
  source_label: string;
  /** With a null contact_id: the sequences as they apply to this address. */
  campaigns?: CampaignOption[];
}

/**
 * The bounce the composer explains: the chosen recipient's, or when nobody could be chosen, the
 * main contact's or else the first saved one, so an empty To says what happened to it.
 */
export function bounceToShow(
  offer: { to: string; bounced?: BounceNotice | null; bounces?: BounceNotice[] } | null,
  recipients: string[],
  reply: boolean,
): BounceNotice | null {
  const chosen = offer?.bounces?.find((bounce) => recipients.includes(bounce.recipient));
  if (chosen || !offer || reply || offer.to || recipients.some(Boolean)) return chosen ?? null;
  return offer.bounced ?? offer.bounces?.[0] ?? null;
}

/**
 * The sequences as they apply to the person the email is for. The offer judges the primary
 * contact; a picked contact is judged separately, and stays blocked until that answer arrives.
 */
export function campaignsFor(
  primary: CampaignOption[],
  picked: { id: number; campaigns: CampaignOption[] | null } | null,
  contactId: number | undefined,
): CampaignOption[] {
  if (contactId === undefined) return primary;
  if (picked?.id === contactId && picked.campaigns) return picked.campaigns;
  const blocked =
    picked?.id === contactId
      ? 'This contact could not be checked. Choose them again.'
      : 'Checking whether this contact can join…';
  return primary.map((campaign) => ({ ...campaign, blocked }));
}

/** All picked people must be eligible, even if the primary contact is blocked. */
export function campaignsForPeople(
  primary: CampaignOption[],
  people: { id: number }[],
  checks: { id: number; campaigns: CampaignOption[] | null }[],
): CampaignOption[] {
  if (!people.length) return primary;
  const options = people.map(({ id }) =>
    campaignsFor(primary, checks.find((check) => check.id === id) ?? null, id),
  );
  return primary.map((campaign) => {
    const matches = options.map((list) => list.find((item) => item.id === campaign.id));
    const blocked = matches.map((item) => item?.blocked ?? 'This sequence is unavailable.').find(Boolean);
    return { ...(matches[0] ?? campaign), blocked: blocked ?? '' };
  });
}

/** A sequence's first message, or the one-off starter, addressed to the current recipient. */
export function startingMessage(
  chosen: CampaignOption | undefined,
  support: { subject: string; preview_text: string; html?: string } | undefined,
  recipient: { to: string; contact_id?: number },
) {
  const first = chosen?.steps[0];
  return {
    to: recipient.to,
    contact_id: recipient.contact_id,
    subject: (chosen ? first?.subject : support?.subject) || '',
    preview_text: (chosen ? '' : support?.preview_text) || '',
    html: (chosen ? first?.html : support?.html) || '',
  };
}
