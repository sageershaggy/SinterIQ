import type { Stage } from './stages';
import type { LeadStatus } from './types';

export const DEFAULT_IMT_LANES = ['Partner Tech', 'UAE SMEs', 'US/UK agencies'] as const;

export const DEFAULT_IMT_CHANNELS = [
  'Database',
  'LinkedIn ad',
  'Instagram and Facebook ad',
  'Google Search ad',
  'Phone inquiry',
  'Email inquiry',
  'Referral',
  'Upwork',
  'Event',
  'Online search',
  'Other',
] as const;

export const DEFAULT_CAMPAIGN_CONSENT =
  'I agree that {brand} may contact me about {service} by email and phone, using the details I have given here. I can ask to stop at any time.';

export const campaignStatuses = ['DRAFT', 'LIVE', 'PAUSED'] as const;
export type CampaignStatus = (typeof campaignStatuses)[number];

export const campaignTypes = ['AD', 'EVENT', 'OUTBOUND_LIST', 'WEBINAR', 'OTHER'] as const;
export type CampaignType = (typeof campaignTypes)[number];

export const campaignTypeLabels: Record<CampaignType, string> = {
  AD: 'Ad',
  EVENT: 'Event',
  OUTBOUND_LIST: 'Outbound list',
  WEBINAR: 'Webinar',
  OTHER: 'Other',
};

export const campaignMemberStatuses = [
  'ADDED',
  'CONTACTED',
  'REPLIED',
  'POSITIVE',
  'WON',
] as const;
export type CampaignMemberStatus = (typeof campaignMemberStatuses)[number];

export const campaignMemberStatusLabels: Record<CampaignMemberStatus, string> = {
  ADDED: 'Added',
  CONTACTED: 'Contacted',
  REPLIED: 'Replied',
  POSITIVE: 'Positive',
  WON: 'Won',
};

export const campaignStatusLabels: Record<CampaignStatus, string> = {
  DRAFT: 'Draft',
  LIVE: 'Live',
  PAUSED: 'Paused',
};

/** Only channels whose name ends in "ad" are offered for an online campaign. */
export function isAdChannel(channel: string): boolean {
  return /\bad$/i.test(channel.trim());
}

export function adChannels(channels: readonly string[]): string[] {
  return channels.filter(isAdChannel);
}

export interface ImtLists {
  lanes: string[];
  channels: string[];
  consent_default: string;
}

export interface Campaign {
  id: number;
  project_id: number;
  name: string;
  campaign_type: CampaignType;
  channel: string;
  brand_id: number;
  brand_name: string;
  brand_colour: string;
  service: string;
  lane: string;
  start_date: string | null;
  end_date: string | null;
  actual_cost: number | null;
  cost_currency: string;
  headline: string;
  intro: string;
  consent_text: string;
  privacy_url: string;
  assign_to: number | null;
  assign_to_name: string | null;
  status: CampaignStatus;
  daily_cap: number;
  revision: number;
  created_by_id: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  leads: number;
  qualified: number;
  interested: number;
}

export interface CampaignMember {
  id: number;
  campaign_id: number;
  lead_id: number;
  lead_name: string;
  stage: Stage;
  status: LeadStatus;
  score: number | null;
  member_status: CampaignMemberStatus;
  status_override: boolean;
  is_first_campaign: boolean;
  campaign_count: number;
  added_by: string;
  added_at: string;
  updated_at: string;
}

export interface CampaignAttributionMoney {
  currency: string;
  amount: number;
}

export interface CampaignPayback {
  campaign_id: number;
  cost: { amount: number | null; currency: string };
  companies: number;
  qualified: number;
  replies: number;
  wins: number;
  first_touch_wins: number;
  revenue_won: {
    first_touch: CampaignAttributionMoney[];
    even_split: CampaignAttributionMoney[];
  };
}

export interface CampaignDealInput {
  lead_id: number;
  currency: string;
  amount: number;
  campaign_ids: readonly number[];
  first_campaign_id: number;
}

/**
 * Pure attribution maths for Campaign Payback:
 * - First-touch: 100% of a won company's revenue goes to its first campaign.
 * - Even-split: a won company's revenue is divided equally across every campaign it belongs to.
 * Currencies are never combined or converted.
 */
export function computeCampaignAttribution(
  targetCampaignId: number,
  wonDeals: readonly CampaignDealInput[],
  currencyOrder: readonly string[] = ['USD', 'AED', 'EUR', 'GBP'],
): {
  first_touch_wins: number;
  first_touch: CampaignAttributionMoney[];
  even_split: CampaignAttributionMoney[];
} {
  const firstMap = new Map<string, number>();
  const evenMap = new Map<string, number>();
  const firstTouchWins = new Set<number>();

  for (const deal of wonDeals) {
    const uniqueCampaigns = [...new Set(deal.campaign_ids)];
    if (!uniqueCampaigns.includes(targetCampaignId)) continue;
    const currency = deal.currency.trim().toUpperCase() || 'USD';
    const amount = Number.isFinite(deal.amount) && deal.amount > 0 ? deal.amount : 0;

    if (deal.first_campaign_id === targetCampaignId) {
      firstTouchWins.add(deal.lead_id);
      if (amount > 0) {
        firstMap.set(currency, (firstMap.get(currency) ?? 0) + amount);
      }
    }
    if (amount > 0 && uniqueCampaigns.length > 0) {
      const cents = Math.round(amount * 100);
      const rank = uniqueCampaigns.sort((a, b) => a - b).indexOf(targetCampaignId);
      const share =
        Math.floor(cents / uniqueCampaigns.length) + Number(rank < cents % uniqueCampaigns.length);
      evenMap.set(currency, (evenMap.get(currency) ?? 0) + share / 100);
    }
  }

  const rank = new Map<string, number>();
  currencyOrder.forEach((c, i) => rank.set(c.toUpperCase(), i));
  const toList = (map: Map<string, number>): CampaignAttributionMoney[] =>
    [...map.entries()]
      .filter(([, amt]) => amt > 0)
      .sort(([a], [b]) => {
        const ra = rank.get(a) ?? Number.MAX_SAFE_INTEGER;
        const rb = rank.get(b) ?? Number.MAX_SAFE_INTEGER;
        return ra - rb || a.localeCompare(b);
      })
      .map(([currency, amt]) => ({ currency, amount: Math.round(amt * 100) / 100 }));

  return {
    first_touch_wins: firstTouchWins.size,
    first_touch: toList(firstMap),
    even_split: toList(evenMap),
  };
}

export interface CampaignRecentLead {
  id: number;
  name: string;
  contact_email: string;
  contact_phone: string;
  campaign_id: number;
  campaign_name: string;
  stage: Stage;
  status: LeadStatus;
  score: number | null;
  lane: string | null;
  channel: string | null;
  ask: string;
  created_at: string;
}

export interface CampaignsResponse {
  campaigns: Campaign[];
  recent_leads: CampaignRecentLead[];
}

export interface CampaignFormDayStats {
  day: string;
  created: number;
  duplicate: number;
  spam: number;
  invalid: number;
  refused: number;
  capped: number;
}

export interface CampaignFormStatsTotals {
  created: number;
  duplicate: number;
  spam: number;
  invalid: number;
  refused: number;
  capped: number;
}

export interface CampaignFormStats {
  campaign_id: number;
  days: CampaignFormDayStats[];
  totals: CampaignFormStatsTotals;
}

export interface CampaignSubmission {
  id: number;
  project_id: number;
  campaign_id: number;
  campaign_revision: number;
  lead_id: number;
  outcome: 'CREATED' | 'DUPLICATE';
  company: string;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  contact_locked?: boolean;
  has_contact_email?: boolean;
  has_contact_phone?: boolean;
  ask: string;
  consent_text: string;
  consent_at: string;
  erased_at: string | null;
  created_at: string;
}
