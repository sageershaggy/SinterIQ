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

export interface PlannedQuery {
  zone: string;
  service: string;
  industry: string;
  query: string;
  reason: string;
}

export interface DiscoveryProposal {
  id: string;
  queries: PlannedQuery[];
}

export interface DiscoveryScreen {
  decision: 'likely' | 'review' | 'unlikely';
  reason: string;
  quote?: string;
  source?: 'Website' | 'Tavily snippet' | 'Website check';
  url?: string;
  service?: string;
}

export interface DiscoveryCandidate {
  screen?: DiscoveryScreen;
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
  screening_model?: string;
  templates_ready?: boolean;
  training_version: number | null;
  services: string[];
  tavily: { configured: boolean; usage: DiscoveryUsageSnapshot };
  google_places: { configured: boolean; usage: DiscoveryUsageSnapshot };
  apollo_index_contacts: number;
  weak_site_opportunity: boolean;
}

export interface DiscoveryPreviewResponse {
  screening?: { model: string; version: number; unavailable: number };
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
  filtered_out_providers?: number;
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

// Search for signals on buyers' sites. The selectable names always come from the
// project's published rubric. Unfamiliar offerings retain their exact names.
const buyerPatterns = [
  {
    service: /\b(?:ui|ux|user experience|product design)\b/i,
    signal: '"launching our app" OR "redesigning our platform"',
    brief: 'user experience redesign',
    seller: /\b(?:ui[ /-]*ux|ux|product design) (?:design )?(?:agency|studio|consultancy)\b/i,
  },
  {
    service: /\b(?:web(?:site)? (?:design|development)|e-?commerce)\b/i,
    signal: '"order by email" OR "new website coming soon"',
    brief: 'website redesign',
    seller:
      /\b(?:web(?:site)? (?:design|development)|e-?commerce development) (?:agency|studio|company)\b/i,
  },
  {
    service: /\b(?:seo|digital marketing|search engine optimi[sz]ation)\b/i,
    signal: '"opening our new" OR "launching our new branch"',
    brief: 'digital marketing agency',
    seller: /\b(?:seo|digital marketing) (?:agency|company|consultancy)\b/i,
  },
  {
    service: /\b(?:ai agents?|chatbots?)\b/i,
    signal: '"high volume of enquiries" OR "longer wait times"',
    brief: 'customer support chatbot',
    seller: /\b(?:ai agents?|chatbot) (?:development )?(?:agency|provider|company)\b/i,
  },
  {
    service: /\b(?:workflow automation|business automation|crm integration)\b/i,
    signal: '"submit the completed form" OR "email the completed"',
    brief: 'workflow automation',
    seller:
      /\b(?:ai automation|workflow automation|crm integration) (?:agency|provider|company)\b/i,
  },
  {
    service: /\bproject management\b/i,
    signal: '"expanding our operations" OR "implementing a new ERP"',
    brief: 'digital transformation project management',
    seller: /\bproject management (?:agency|consultancy|consultants)\b/i,
  },
];
function patternFor(name: string) {
  return buyerPatterns.find((pattern) => pattern.service.test(name));
}

// A matching title must explicitly describe the seller. Merely mentioning a service
// on a customer's site is not enough to remove it from discovery.
export function isServiceProviderTitle(services: string[], title: string) {
  return services.some((name) => patternFor(name)?.seller.test(title));
}

export function discoveryQuery(services: string[], other: string, niche: string, briefs = false) {
  const signals = [
    ...new Set(
      services.map((name) => {
        const pattern = patternFor(name);
        if (briefs) return '"invites proposals" "' + (pattern?.brief ?? name) + '"';
        if (
          pattern?.brief === 'workflow automation' &&
          /\b(?:insurance|insurer|insurers|claims)\b/i.test(niche)
        )
          return '"duly filled" "email" "claim form"';
        if (
          pattern?.brief === 'workflow automation' &&
          /\b(?:logistics|shipping|freight)\b/i.test(niche)
        )
          return '"bill of lading" "duly signed" "email"';
        return pattern?.signal ?? 'seeking ' + name;
      }),
    ),
  ];
  if (other.trim()) signals.push(other.trim());
  if (!signals.length) return niche.trim();
  return (niche.trim() || 'businesses') + ' (' + signals.join(' OR ') + ')';
}

export const discoveryQueryLimit = 12;

// Both preview and server use this plan. Custom text stays literal.
export function discoveryPlan(
  services: string[],
  other: string,
  niche: string,
  zones: string[],
  separate: boolean,
  briefs: boolean,
) {
  const inputs =
    separate && services.length
      ? [
          ...services.map((name) => discoveryQuery([name], '', niche, briefs)),
          ...(other.trim() ? [discoveryQuery([], other, niche)] : []),
        ]
      : [discoveryQuery(services, other, niche, briefs)];
  return [...new Set(zones)].flatMap((zone) =>
    [...new Set(inputs)].filter(Boolean).map((search) => ({ zone, query: search + ' ' + zone })),
  );
}
