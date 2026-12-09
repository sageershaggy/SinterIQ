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
}

export interface DiscoveryPreviewResponse {
  candidates: DiscoveryCandidate[];
  total: number;
  weak_site_opportunity: boolean;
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
}
