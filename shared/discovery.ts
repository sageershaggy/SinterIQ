export interface GooglePlacesSettings {
  has_key: boolean;
  key_preview: string;
  source: 'saved' | 'environment' | 'none';
  status: {
    ok: boolean;
    message: string;
    checked_at: string;
  } | null;
}

export interface DiscoveryCandidate {
  place_id: string;
  name: string;
  website: string;
  phone: string;
  city: string;
  country: string;
  address: string;
  industry: string;
  rating: number | null;
  review_count: number | null;
  google_maps_url: string;
  existing_lead_id: number | null;
  existing_status: string | null;
  existing_score: number | null;
  site_health_findings: string[];
  site_health_checked: boolean;
  /** The site refused or timed out on the automated check: unknown, never counted as weak. */
  site_unreachable?: boolean;
}

export type DiscoveryMode = 'web_services' | 'website_design';
export type DiscoveryProvider = 'tavily' | 'google_places';

export interface DiscoveryUsageSnapshot {
  provider: DiscoveryProvider;
  used: number;
  cap: number;
  remaining: number | null;
  capped: boolean;
}

export interface DiscoveryCapabilities {
  tavily: { configured: boolean; usage: DiscoveryUsageSnapshot };
  google_places: { configured: boolean; usage: DiscoveryUsageSnapshot };
  apollo_index_contacts: number;
  weak_site_opportunity: boolean;
}

export interface DiscoveryPreviewResponse {
  candidates: DiscoveryCandidate[];
  total: number;
  weak_site_opportunity: boolean;
  /** Which discovery provider fulfilled this search. */
  provider?: DiscoveryProvider;
  /** Which service routing mode ran. */
  mode?: DiscoveryMode;
  /** API credits/requests consumed by this search. */
  credits_used?: number;
  /** Remaining monthly budget for the provider used. */
  usage?: DiscoveryUsageSnapshot;
  /** In website_design mode, how many Google Places results were filtered out because they already have a website. */
  filtered_out_with_website?: number;
  /** In web search, how many results were list articles, directories or job pages and were dropped. */
  filtered_out_listings?: number;
  /** Zones actually searched when multi-zone discovery was used. */
  zones_searched?: string[];
}

export interface SelectedDiscoveryRow {
  place_id: string;
  name: string;
  website?: string;
  phone?: string;
  city?: string;
  country?: string;
  industry?: string;
  rating?: number | null;
  review_count?: number | null;
  google_maps_url?: string;
}

export interface DiscoveryImportRequest {
  leads: SelectedDiscoveryRow[];
  qualify?: boolean;
}

export interface DiscoveryImportResponse {
  created_ids: number[];
  skipped_count: number;
  job_id: number | null;
  qualify_warning: string;
  /** Contacts automatically attached from the workspace local Apollo database. */
  apollo_matched_contacts?: number;
}
