import type { CampaignStatus } from './campaigns';

export interface UtmParams {
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_content: string;
  utm_term: string;
}

export const EMPTY_UTM: UtmParams = {
  utm_source: '',
  utm_medium: '',
  utm_campaign: '',
  utm_content: '',
  utm_term: '',
};

export interface WebsiteForm {
  id: number;
  project_id: number;
  campaign_id: number;
  campaign_name: string;
  campaign_status: CampaignStatus;
  name: string;
  daily_cap: number;
  allowed_origins: string[];
  active: boolean;
  submissions: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface WebsiteFormSnippet {
  id: number;
  name: string;
  url: string;
  html_snippet: string;
  fields: string[];
}
