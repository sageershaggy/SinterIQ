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
  channel: string;
  brand_id: number;
  brand_name: string;
  brand_colour: string;
  service: string;
  lane: string;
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

export interface CampaignRecentLead {
  id: number;
  name: string;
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
