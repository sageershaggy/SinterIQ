export type ApiUsageProvider = 'tavily' | 'google_places' | 'openrouter_web';
export type ApiUsageAction = 'discovery' | 'lead_research' | 'signals' | 'test';

export interface ProviderUsageCard {
  provider: ApiUsageProvider;
  label: string;
  unit_label: string;
  used: number;
  /** Monthly hard stop cap. 0 means unlimited (tracking only). */
  monthly_cap: number;
  remaining: number | null;
  percent: number;
  capped: boolean;
  free_tier_hint: string;
}

export interface ApiUsageBreakdownRow {
  provider: ApiUsageProvider;
  action: ApiUsageAction;
  project_id: number | null;
  project_name: string;
  units: number;
  calls: number;
}

export interface ApiUsageSummary {
  month: string;
  providers: ProviderUsageCard[];
  breakdown: ApiUsageBreakdownRow[];
}

export interface TavilySettings {
  has_key: boolean;
  key_preview: string;
  source: 'saved' | 'environment' | 'none';
  status: {
    ok: boolean;
    message: string;
    checked_at: string;
  } | null;
}
