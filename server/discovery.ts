import { projectSearch, searchStatus, missingTavily, missingPlaces } from './project-search';
import {
  qualificationTransaction,
  type CombinedSelection,
  type ConfirmCombined,
} from './qualification-code';
import type { QualificationConfirmation } from '../shared/qualification-jobs';
import { requireQualificationBudget } from './qualification-limits';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { mentionsMarket, templatesReady, proposeSearches, searchPlanCache } from './discovery-plan';
import type { Generate } from './ai';
import { optionalGenerationConfig, requireGenerationConfig, type ProjectAiResolution } from './ai-task-config';
import { tracePreview, traceSearch } from './operations';
import { meteredGenerate } from './ai-cost';
import { buyerEvidenceRank, screenDiscovery, type DiscoveryEvidence } from './discovery-screen';
import type {
  DiscoveryCandidate,
  DiscoveryCapabilities,
  DiscoveryImportResponse,
  DiscoveryMode,
  DiscoveryPreviewResponse,
  DiscoveryProvider,
} from '../shared/discovery';
import { discoveryPlan, discoveryQueryLimit, isServiceProviderTitle } from '../shared/discovery';
import type { Project, TrainingSnapshot, User } from '../shared/types';
import { assertWithinMonthlyCap, withApiReservation, remainingMonthlyBudget } from './api-usage';
import { apolloIndexStats } from './apollo-index';
import { now, type DB, type Secrets } from './database';
import {
  type GooglePlacesSearchFn,
  type PlaceAddressComponent,
} from './google-places';
import { inferCountryFromCity, listData, storedListData } from './import';
import { findDuplicate, importLeads } from './lead-import';
import { checkedUrl, type fetchWebsite, type WebsitePage } from './network';
import { siteHealth } from './site-health';
import { searchTavily, type TavilySearchFn } from './tavily';
import { HttpError, leadSchema, positiveId, requiredText, text, webUrl } from './validation';

const DIRECTORY_DOMAINS =
  /(^|\.)(linkedin\.com|xing\.com|facebook\.com|fb\.com|instagram\.com|twitter\.com|x\.com|youtube\.com|tiktok\.com|pinterest\.com|wikipedia\.org|crunchbase\.com|zoominfo\.com|dnb\.com|bloomberg\.com|reuters\.com|kompass\.com|yelp\.[a-z.]+|yellowpages\.[a-z.]+|clutch\.co|goodfirms\.co|sortlist\.com|trustpilot\.com|europages\.[a-z.]+|alibaba\.com|made-in-china\.com|indiamart\.com|reddit\.com|quora\.com|medium\.com|tripadvisor\.[a-z.]+|booking\.com|google\.[a-z.]+|bing\.com|duckduckgo\.com|dubaionline\.ae|arabplaces\.com|sooqpages\.com|hidubai\.com|2gis\.ae|atninfo\.com|dubaiyellowpagesonline\.com|uaeresults\.com|reachuae\.com|yellowpages-uae\.com|bayut\.com|dubizzle\.com|glassdoor\.[a-z.]+|indeed\.[a-z.]+)$/i;

// Bid aggregators, template libraries and directories frequently outrank the buyer.
const THIRD_PARTY_LISTINGS = [
  'slideshare.net',
  'studocu.vn',
  'civiciq.com',
  'publichealthupdate.com',
  'tendersontime.com',
  'tenderdetail.com',
  'tender247.com',
  'scribd.com',
  'pdffiller.com',
  'justdial.com',
  'indiankanoon.org',
  'casemine.com',
  'websiteredesignrfp.com',
];
const EXCLUDE_TAVILY_DOMAINS = [
  ...THIRD_PARTY_LISTINGS,
  'linkedin.com',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'wikipedia.org',
  'yelp.com',
  'yellowpages.com',
  'yellowpages-uae.com',
  'clutch.co',
  'crunchbase.com',
  'zoominfo.com',
  'dnb.com',
  'kompass.com',
  'hidubai.com',
  '2gis.ae',
  'atninfo.com',
  'reachuae.com',
  'dubizzle.com',
  'reddit.com',
];

// Job boards a web search for "<business type> <city>" keeps returning.
const JOB_BOARD_DOMAINS =
  /(^|\.)(naukrigulf\.com|naukri\.com|bayt\.com|gulftalent\.com|monstergulf\.com|ziprecruiter\.com|monster\.[a-z.]+|jooble\.org|careerjet\.[a-z.]+|simplyhired\.[a-z.]+|jobstreet\.[a-z.]+|seek\.[a-z.]+|reed\.co\.uk|totaljobs\.com|stepstone\.[a-z.]+)$/i;

/** Ranked lists, directories, articles and job posts: pages about companies, not a company. */
const LISTING_TITLE =
  /^\s*(?:the\s+)?(?:top|best)\s+[\w\s&'-]*?\b(?:companies|clinics|firms|agencies|providers|services|shops|stores|restaurants|places|businesses|brands|suppliers|manufacturers|contractors|dentists|doctors|lawyers|consultants|schools|hotels|salons|gyms)\s+(?:in|near|for|around|across)\b|\b(?:top|best)\s+\d+\b|\b\d+\s+(?:best|top|leading)\b|\blist of\b|\bdirector(?:y|ies)\b|\blistings?\b|\bnear me\b|\bjobs?\b|\bvacanc(?:y|ies)\b|\bhiring\b|\breviews? of\b|\branking\b/i;
const LISTING_PATH =
  /\/(?:blog|blogs|news|article|articles|post|posts|magazine|directory|directories|listing|listings|category|categories|tag|tags|jobs?|careers?|vacanc(?:y|ies))(?:\/|$)|\/(?:top|best)-\d|-jobs-in-/i;

export function looksLikeListingPage(title: string, url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (
    THIRD_PARTY_LISTINGS.some((domain) => host === domain || host.endsWith('.' + domain)) ||
    /^(?:[\w-]*-)?(?:cdn|assets|objectstorage|static)\./.test(host) ||
    /^\/public-rfp\//i.test(url.pathname)
  )
    return true;
  if (JOB_BOARD_DOMAINS.test(url.hostname.replace(/^www\./i, ''))) return true;
  if (/^(?:jobs|careers)\./i.test(url.hostname)) return true;
  return LISTING_TITLE.test(title) || LISTING_PATH.test(url.pathname);
}

function cleanTitleToCompanyName(title: string, hostname: string): string {
  const cleaned = title
    .replace(/\s*[|–—•·]\s*.*$/, '')
    .replace(
      /\s+-\s+(?:Home|Official Site|Official Website|About|Contact|Welcome|Dubai|UAE).*$/i,
      '',
    )
    .replace(/^(?:Home|Welcome to)\s*[-:–—]?\s*/i, '')
    .trim();
  if (cleaned.length >= 3 && cleaned.length <= 120) return cleaned;
  const stem = hostname.replace(/^www\./i, '').split('.')[0] || hostname;
  return stem
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .slice(0, 120);
}

function parseZonePlace(zone: string): { city: string; country: string } {
  const parts = zone
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return { city: '', country: '' };
  const last = parts[parts.length - 1];
  const inferredLast = inferCountryFromCity(last);
  if (inferredLast) {
    return { city: last, country: inferredLast };
  }
  if (parts.length >= 2) {
    const city = parts[parts.length - 2];
    const country = /^uae$/i.test(last) ? 'United Arab Emirates' : last;
    return { city, country };
  }
  return { city: parts[0], country: inferCountryFromCity(parts[0]) };
}

function extractPhoneFromText(raw: string): string {
  const m = /(?:\+\d{1,3}[\s.-]?(?:\(?\d{1,4}\)?[\s.-]?)?\d[\d\s.-]{6,13}\d)/.exec(raw);
  return m ? m[0].trim().slice(0, 40) : '';
}

function isPublicWebsite(url: string): boolean {
  try {
    return checkedUrl(url).hostname.includes('.');
  } catch {
    return false;
  }
}

function assertPublicWebsite(url: string) {
  const checked = checkedUrl(url);
  if (!checked.hostname.includes('.')) {
    throw new HttpError(400, 'Enter a valid public website URL.');
  }
}

export function publishedRubric(db: DB, project: Project) {
  if (!project.active_version) return;
  const raw = db
    .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
    .pluck()
    .get(project.id, project.active_version) as string | undefined;
  if (!raw) return;
  const snapshot = JSON.parse(raw) as TrainingSnapshot;
  return snapshot.rubric;
}

function publishedServices(db: DB, project: Project): string[] {
  return (publishedRubric(db, project)?.categories ?? []).map((service) => service.name);
}

const discoverSchema = z
  .object({
    prepare_queries: z.boolean().default(false),
    search_plan: z
      .object({
        id: z.string().uuid(),
        indices: z
          .array(
            z
              .number()
              .int()
              .min(0)
              .max(discoveryQueryLimit - 1),
          )
          .min(1)
          .max(discoveryQueryLimit),
      })
      .strict()
      .optional(),
    separate_services: z.boolean().default(false),
    buyer_briefs: z.boolean().default(false),
    ai_screen: z.boolean().default(false),
    query: text(120).default(''),
    services: z.array(requiredText(80)).max(12).default([]),
    other_service: text(120).default(''),
    training_version: z.number().int().positive().optional(),
    location: text(120).optional().default(''),
    locations: z.array(requiredText(120)).min(1).max(6).optional(),
    max_results: z.union([z.literal(10), z.literal(20), z.literal(40), z.literal(60)]).default(20),
    check_site_health: z.boolean().default(false),
    mode: z.enum(['web_services', 'website_design']).optional(),
    include_weak_websites: z.boolean().default(false),
  })
  .strict()
  .refine(
    (data) => Boolean(data.location.trim() || (data.locations && data.locations.length > 0)),
    'Enter at least one location to search.',
  );

const selectedRowSchema = z
  .object({
    place_id: text(200).default(''),
    name: leadSchema.shape.name,
    website: webUrl.optional().default(''),
    phone: text(80).optional().default(''),
    city: text(120).optional().default(''),
    country: text(120).optional().default(''),
    industry: text(200).optional().default(''),
    rating: z.number().min(0).max(5).nullable().optional(),
    review_count: z.number().int().min(0).max(10_000_000).nullable().optional(),
    google_maps_url: text(400).optional().default(''),
  })
  .strict();

export const discoverySelection = z.array(selectedRowSchema).min(1).max(180);
const importSchema = z
  .object({
    leads: discoverySelection,
    qualify: z.boolean().default(false),
    confirmation_token: z.string().optional(),
    verification_code: z.string().max(64).optional(),
  })
  .strict();

const findingLabels: Record<string, string> = {
  no_website: 'No website',
  no_https: 'HTTP only',
  no_viewport: 'No mobile viewport',
  old_copyright: 'Old copyright',
  heavy_page: 'Heavy page',
  slow: 'Slow',
  no_social: 'No social links',
};

function extractAddressPart(
  components: PlaceAddressComponent[] | undefined,
  types: string[],
): string {
  if (!components?.length) return '';
  for (const type of types) {
    const match = components.find((c) => Array.isArray(c.types) && c.types.includes(type));
    if (match?.longText?.trim()) return match.longText.trim();
  }
  return '';
}

function safeGoogleMapsUrl(raw: string | undefined): string {
  const val = (raw || '').trim();
  if (
    /^https:\/\/(?:www\.google\.com\/maps\/|maps\.google\.com\/)\S+$/i.test(val) &&
    !val.includes('@')
  ) {
    return val;
  }
  return '';
}

async function fetchWithTimeout(
  fetchPage: typeof fetchWebsite,
  url: string,
  timeoutMs: number,
): Promise<WebsitePage> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    fetchPage(url, { measureHealth: true }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out')), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function installDiscovery(
  app: Express,
  deps: {
    db: DB;
    secrets: Secrets;
    getProject: (db: DB, id: number, user?: User) => Project;
    resolveProjectAi: (id: number) => ProjectAiResolution;
    generate: Generate;
    searchPlaces: GooglePlacesSearchFn;
    searchTavily?: TavilySearchFn;
    fetchPage: typeof fetchWebsite;
    confirmQualification: ConfirmCombined;
    startQualificationJob: (project: Project, user: User, leadIds: number[], input: QualificationConfirmation, context: CombinedSelection) => number;
    limit?: RequestHandler;
  },
) {
  const { db, secrets, getProject, searchPlaces, fetchPage, startQualificationJob } = deps;
  const tavilySearch: TavilySearchFn = traceSearch(deps.searchTavily ?? ((params) => searchTavily(params)));
  const plans = searchPlanCache();
  const limitMiddleware: RequestHandler[] = deps.limit ? [deps.limit] : [];

  /** Discovery provider status, live monthly usage & caps, and local Apollo DB size. */
  app.get('/api/projects/:projectId/leads/discover/status', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const keys = searchStatus(db, secrets, project.id);
    const tavilyKey = !!keys.tavilyKey,
      placesKey = !!keys.placesKey;
    const tBudget = remainingMonthlyBudget(db, 'tavily', undefined, keys.client);
    const pBudget = remainingMonthlyBudget(db, 'google_places', undefined, keys.client);
    const apollo = apolloIndexStats(db);
    const body: DiscoveryCapabilities = {
      screening_model: optionalGenerationConfig(deps.resolveProjectAi(project.id))?.model,
      training_version: project.active_version,
      templates_ready: templatesReady(db, project.id, project.active_version),
      services: publishedServices(db, project),
      tavily: {
        configured: tavilyKey,
        usage: { provider: 'tavily', ...tBudget },
      },
      google_places: {
        configured: placesKey,
        usage: { provider: 'google_places', ...pBudget },
      },
      apollo_index_contacts: apollo.total_contacts,
      weak_site_opportunity: Boolean(project.weak_site_opportunity),
    };
    res.json(body);
  });

  app.post('/api/projects/:projectId/leads/discover', ...limitMiddleware, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(await preview(project, req.user, req.body));
  });

  async function preview(
    project: Project,
    user: User,
    raw: unknown,
    onSource?: (website: string, page: string) => void,
    approval?: { executionId: string; checkPrice: () => void },
  ) {
    const input = discoverSchema.parse(raw);
    const { tavilyKey, placesKey, dispatch, client, funding } = projectSearch(
      db,
      secrets,
      project.id,
    );

    const explicitMode = input.mode;
    const useProvider: DiscoveryProvider =
      explicitMode === 'web_services'
        ? 'tavily'
        : explicitMode === 'website_design'
          ? 'google_places'
          : tavilyKey
            ? 'tavily'
            : 'google_places';
    const effectiveMode: DiscoveryMode =
      explicitMode ?? (useProvider === 'tavily' ? 'web_services' : 'website_design');

    const zones = input.locations?.length
      ? [...new Set(input.locations.map((z) => z.trim()).filter(Boolean))].slice(0, 6)
      : [input.location.trim()];

    const services = [...new Set(input.services)];
    if (useProvider === 'google_places' && (services.length || input.other_service)) {
      throw new HttpError(400, 'Choose web search to look for buyers by service.');
    }
    if (services.length) {
      const available = publishedServices(db, project);
      if (
        input.training_version !== project.active_version ||
        services.some((name) => !available.includes(name))
      ) {
        throw new HttpError(
          409,
          'Service choices have changed. Reopen Discover companies to reload published training.',
        );
      }
    }
    const planning = input.prepare_queries || !!input.search_plan;
    if (
      planning &&
      (useProvider !== 'tavily' ||
        input.separate_services ||
        (input.prepare_queries && input.search_plan))
    )
      throw new HttpError(400, 'Use AI planning with web search only.');
    const scope = JSON.stringify([
      project.id,
      user.id,
      project.active_version,
      services,
      input.other_service,
      input.query,
      zones,
      input.buyer_briefs,
    ]);
    const plan = input.search_plan
      ? plans.get(scope, input.search_plan.id, input.search_plan.indices)
      : discoveryPlan(
          services,
          input.other_service,
          input.query,
          zones,
          input.separate_services,
          input.buyer_briefs,
        );
    if (!plan.length) throw new HttpError(400, 'Choose a service or enter a business type.');
    if (input.ai_screen && useProvider !== 'tavily')
      throw new HttpError(400, 'AI screening requires web search.');
    if (useProvider === 'tavily') {
      const config =
        input.ai_screen && !input.prepare_queries
          ? requireGenerationConfig(deps.resolveProjectAi(project.id))
          : null;
      const rubric = input.ai_screen || planning ? publishedRubric(db, project) : undefined;
      if (
        (input.ai_screen || planning) &&
        (!rubric || !project.active_version || input.training_version !== project.active_version)
      ) {
        throw new HttpError(
          409,
          'Publish training and reopen Discover companies before screening.',
        );
      }
      if (input.prepare_queries) {
        if (!tavilyKey)
          throw new HttpError(
            409,
            client ? missingTavily : 'Configure Tavily before planning searches.',
          );
        assertWithinMonthlyCap(db, 'tavily', 1, funding);
        const suggestions = await proposeSearches({
          db,
          projectId: project.id,
          version: project.active_version!,
          actor: user.name,
          services,
          other: input.other_service,
          niche: input.query,
          zones,
          briefs: input.buyer_briefs,
          resolution: deps.resolveProjectAi(project.id),
          generate: deps.generate,
        });
        if (getProject(db, project.id, user).active_version !== project.active_version)
          throw new HttpError(409, 'Training changed. Reopen Discover companies.');
        return plans.put(scope, suggestions);
      }
      const evidence = new Map<string, DiscoveryEvidence>();
      if (plan.length > discoveryQueryLimit)
        throw new HttpError(400, 'Use fewer services or zones, or combine the searches.');
      if (plan.some(({ query }) => query.length > 380)) {
        throw new HttpError(
          400,
          'Shorten the search or select fewer services. Each query can have up to 380 characters.',
        );
      }
      if (!tavilyKey) {
        throw new HttpError(
          409,
          client
            ? missingTavily
            : 'Configure a free Tavily API key in Workspace Settings → Tavily Web Search first (1,000 free credits/month, no credit card).',
        );
      }
      assertWithinMonthlyCap(db, 'tavily', plan.length, funding);

      const candidates: DiscoveryCandidate[] = [];
      const seenHosts = new Set<string>();
      const seenNames = new Set<string>();
      let creditsUsed = 0;
      let filteredListings = 0;
      const filteredProviders = new Set<string>();

      const ranked: {
        zone: string;
        hit: Awaited<ReturnType<TavilySearchFn>>[number];
        rank: number;
      }[] = [];
      const maxPerSearch = Math.min(20, input.max_results);
      for (const { zone, query } of plan) {
        const hits = await withApiReservation(
          db,
          {
            provider: 'tavily',
            action: 'discovery',
            funding,
            units: 1,
            projectId: project.id,
            actor: user.name,
            detail: query,
          },
          () =>
            tavilySearch({
              dispatch,
              apiKey: tavilyKey,
              query,
              maxResults: maxPerSearch,
              excludeDomains: EXCLUDE_TAVILY_DOMAINS,
            }),
          approval,
        );
        creditsUsed++;
        for (const hit of hits)
          ranked.push({ zone, hit, rank: buyerEvidenceRank(hit.title, hit.content, zone) });
      }
      // Deduplicate after ranking so a stronger snippet from a later search wins.
      const counts = new Map<string, number>();
      for (const { zone, hit } of ranked.sort((a, b) => b.rank - a.rank)) {
        const place = parseZonePlace(zone);
        if ((counts.get(zone) ?? 0) >= maxPerSearch) continue;
        let origin = '';
        let host = '';
        let parsed: URL;
        try {
          parsed = checkedUrl(hit.url);
          if (!parsed.hostname.includes('.')) continue;
          host = parsed.hostname.toLowerCase().replace(/^www\./, '');
          origin = parsed.origin;
        } catch {
          continue;
        }
        if (!host || DIRECTORY_DOMAINS.test(host) || seenHosts.has(host)) continue;
        if (looksLikeListingPage(hit.title, parsed)) {
          filteredListings += 1;
          continue;
        }

        if (isServiceProviderTitle(services, hit.title)) {
          filteredProviders.add(host);
          continue;
        }
        // A hosted form title often identifies the document, not the company.
        const name = cleanTitleToCompanyName(
          /\.(pdf|docx?)$/i.test(parsed.pathname) ? '' : hit.title,
          host,
        );
        const normName = name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
        if (!normName || seenNames.has(normName)) continue;
        seenHosts.add(host);
        seenNames.add(normName);

        const dup = findDuplicate(db, project.id, { name, website: origin });
        let existingStatus: string | null = null;
        let existingScore: number | null = null;
        if (dup) {
          const row = db
            .prepare('SELECT status, score FROM leads WHERE id=? AND project_id=?')
            .get(dup.id, project.id) as { status: string; score: number | null } | undefined;
          existingStatus = row?.status ?? null;
          existingScore = row?.score ?? null;
        }

        if (config && !dup)
          evidence.set(origin, {
            snippet: hit.content,
            page: '',
            url: parsed.origin + parsed.pathname,
          });
        onSource?.(origin, parsed.origin + parsed.pathname);
        counts.set(zone, (counts.get(zone) ?? 0) + 1);
        candidates.push({
          place_id: 'tavily:' + host,
          name,
          website: origin,
          phone: extractPhoneFromText(hit.content),
          city: input.search_plan ? '' : place.city,
          country: input.search_plan ? '' : place.country,
          address: zone,
          industry: input.search_plan ? '' : input.query.trim().slice(0, 120),
          rating: null,
          review_count: null,
          google_maps_url: '',
          existing_lead_id: dup?.id ?? null,
          existing_status: existingStatus,
          existing_score: existingScore,
          site_health_findings: [],
          site_health_checked: false,
        });
      }
      if (config)
        candidates.sort(
          (a, b) => Number(a.existing_lead_id !== null) - Number(b.existing_lead_id !== null),
        );

      if (input.search_plan && config) {
        // Rotate markets within the screening budget, retaining the ranking within each one.
        const turns = new Map<string, number>();
        const order = new Map(
          candidates.map((c) => {
            const turn = turns.get(c.address) ?? 0;
            turns.set(c.address, turn + 1);
            return [c, c.existing_lead_id === null ? turn : Number.MAX_SAFE_INTEGER] as const;
          }),
        );
        candidates.sort((a, b) => order.get(a)! - order.get(b)!);
      }
      if (input.check_site_health) {
        const toCheck = candidates.filter((c) => Boolean(c.website)).slice(0, 20);
        let cursor = 0;
        async function worker() {
          while (cursor < toCheck.length) {
            const item = toCheck[cursor++];
            try {
              const page = await fetchWithTimeout(fetchPage, item.website, 5_000);
              const report = siteHealth(page);
              const text = evidence.get(item.website);
              if (
                text &&
                new URL(page.url).hostname.replace(/^www\./, '') ===
                  new URL(item.website).hostname.replace(/^www\./, '')
              ) {
                text.page = page.content;
                text.health = report.findings
                  .filter((f) => ['no_viewport', 'no_https', 'heavy_page', 'slow'].includes(f.id))
                  .map((f) => f.text);
              }
              item.site_health_findings = report.findings.map((f) => findingLabels[f.id] || f.text);
              if (!item.phone) item.phone = extractPhoneFromText(page.content.slice(0, 6000));
            } catch {
              // A site that refuses an automated check is unknown, not weak.
              item.site_health_findings = [];
              item.site_unreachable = true;
            } finally {
              item.site_health_checked = true;
            }
          }
        }
        await Promise.all(Array.from({ length: Math.min(4, toCheck.length) }, worker));
      }

      let screening: DiscoveryPreviewResponse['screening'];
      if (config && rubric && project.active_version) {
        const unavailable = await screenDiscovery({
          config,
          generate: meteredGenerate(db, deps.generate, {
            op: 'discovery',
            feature: 'other',
            task: 'screening',
            projectId: project.id,
            actor: user.name,
          }),
          candidates,
          evidence,
          rubric,
          services,
          other: input.other_service,
          niche: input.query,
        });
        if (getProject(db, project.id, user).active_version !== project.active_version)
          throw new HttpError(
            409,
            'Published training changed during screening. Reopen Discover companies.',
          );
        if (input.search_plan)
          for (const c of candidates) {
            const source = evidence.get(c.website);
            if (
              c.screen?.decision === 'likely' &&
              source &&
              !mentionsMarket(c.address, source.page + ' ' + source.snippet)
            ) {
              c.screen.decision = 'review';
              c.screen.reason =
                'The available evidence does not confirm the requested market. ' + c.screen.reason;
            }
          }
        screening = { model: config.model, version: project.active_version, unavailable };
      }
      await tracePreview(candidates, filteredProviders.size, filteredListings);
      const usage = remainingMonthlyBudget(db, 'tavily', undefined, client);
      const body: DiscoveryPreviewResponse = {
        screening,
        candidates,
        total: candidates.length,
        weak_site_opportunity: Boolean(project.weak_site_opportunity),
        provider: 'tavily',
        mode: 'web_services',
        credits_used: creditsUsed,
        usage: { provider: 'tavily', ...usage },
        ...(filteredProviders.size ? { filtered_out_providers: filteredProviders.size } : {}),
        ...(filteredListings ? { filtered_out_listings: filteredListings } : {}),
        ...(zones.length > 1 ? { zones_searched: zones } : {}),
      };
      return body;
    }

    if (!placesKey) {
      throw new HttpError(
        409,
        client ? missingPlaces : 'Configure a Google Places API key in Settings first.',
      );
    }
    const maxPerZone = Math.min(60, Math.max(20, input.max_results));
    const estPages = zones.length * Math.ceil(maxPerZone / 20);
    assertWithinMonthlyCap(db, 'google_places', estPages, funding);

    const places: Awaited<ReturnType<GooglePlacesSearchFn>> = [];
    let requestsUsed = 0;
    for (const zone of zones) {
      let pages = 0;
      const pageCount = (rows: typeof places) => pages || Math.max(1, Math.ceil(rows.length / 20));
      const hits = await withApiReservation(
        db,
        {
          provider: 'google_places',
          action: 'discovery',
          funding,
          units: Math.ceil(maxPerZone / 20),
          projectId: project.id,
          actor: user.name,
          detail: input.query.trim() + ' · ' + zone,
        },
        () =>
          searchPlaces({
            onPage: () => {
              pages++;
            },
            dispatch,
            apiKey: placesKey,
            query: input.query,
            location: zone,
            maxResults: maxPerZone,
          }),
        approval,
        pageCount,
        () => pages,
      );
      requestsUsed += pageCount(hits);
      places.push(...hits);
    }

    let candidates: DiscoveryCandidate[] = [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();

    for (const place of places) {
      if (place.businessStatus === 'CLOSED_PERMANENTLY') continue;
      const name = (place.displayName?.text || '').trim().slice(0, 160);
      if (!name) continue;
      const placeId = (place.id || name.toLowerCase()).trim();
      const normName = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
      if (seenIds.has(placeId) || (normName && seenNames.has(normName))) continue;
      seenIds.add(placeId);
      if (normName) seenNames.add(normName);

      const parsedWebsite = webUrl.safeParse(place.websiteUri || '');
      const website =
        parsedWebsite.success && parsedWebsite.data && isPublicWebsite(parsedWebsite.data)
          ? parsedWebsite.data
          : '';
      const phone = (place.internationalPhoneNumber || place.nationalPhoneNumber || '')
        .trim()
        .slice(0, 80);
      const city = extractAddressPart(place.addressComponents, [
        'locality',
        'postal_town',
        'administrative_area_level_2',
      ]).slice(0, 120);
      const country = extractAddressPart(place.addressComponents, ['country']).slice(0, 120);
      const industry = (place.primaryTypeDisplayName?.text || '').trim().slice(0, 200);
      const mapsUrl = safeGoogleMapsUrl(place.googleMapsUri);

      const dup = findDuplicate(db, project.id, { name, website });
      let existingStatus: string | null = null;
      let existingScore: number | null = null;
      if (dup) {
        const row = db
          .prepare('SELECT status, score FROM leads WHERE id=? AND project_id=?')
          .get(dup.id, project.id) as { status: string; score: number | null } | undefined;
        existingStatus = row?.status ?? null;
        existingScore = row?.score ?? null;
      }

      candidates.push({
        place_id: placeId,
        name,
        website,
        phone,
        city,
        country,
        address: (place.formattedAddress || '').trim().slice(0, 300),
        industry,
        rating:
          typeof place.rating === 'number' && Number.isFinite(place.rating) ? place.rating : null,
        review_count:
          typeof place.userRatingCount === 'number' && Number.isFinite(place.userRatingCount)
            ? Math.round(place.userRatingCount)
            : null,
        google_maps_url: mapsUrl,
        existing_lead_id: dup?.id ?? null,
        existing_status: existingStatus,
        existing_score: existingScore,
        site_health_findings: website ? [] : ['No website'],
        site_health_checked: !website,
      });
    }

    const shouldCheckHealth =
      input.check_site_health || (explicitMode === 'website_design' && input.include_weak_websites);
    if (shouldCheckHealth) {
      const toCheck = candidates.filter((c) => Boolean(c.website)).slice(0, 20);
      let cursor = 0;
      async function worker() {
        while (cursor < toCheck.length) {
          const item = toCheck[cursor++];
          try {
            const page = await fetchWithTimeout(fetchPage, item.website, 5_000);
            const report = siteHealth(page);
            item.site_health_findings = report.findings.map((f) => findingLabels[f.id] || f.text);
          } catch {
            // A site that refuses an automated check is unknown, not weak.
            item.site_health_findings = [];
            item.site_unreachable = true;
          } finally {
            item.site_health_checked = true;
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, toCheck.length) }, worker));
    }

    // In explicit Website Design mode, keep ONLY companies without a website presence
    // (or weak/broken sites if include_weak_websites is enabled).
    let filteredOutWithWebsite = 0;
    if (explicitMode === 'website_design') {
      const before = candidates.length;
      candidates = candidates.filter((c) =>
        input.include_weak_websites ? !c.website || c.site_health_findings.length > 0 : !c.website,
      );
      filteredOutWithWebsite = before - candidates.length;
    }

    const usage = remainingMonthlyBudget(db, 'google_places', undefined, client);
    const body: DiscoveryPreviewResponse = {
      candidates,
      total: candidates.length,
      weak_site_opportunity: Boolean(project.weak_site_opportunity),
      provider: 'google_places',
      mode: effectiveMode,
      credits_used: requestsUsed,
      usage: { provider: 'google_places', ...usage },
      ...(filteredOutWithWebsite ? { filtered_out_with_website: filteredOutWithWebsite } : {}),
      ...(zones.length > 1 ? { zones_searched: zones } : {}),
    };
    return body;
  }

  app.post('/api/projects/:projectId/leads/discover/import', ...limitMiddleware, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(importSelected(project, req.user, req.body));
  });

  function importSelected(project: Project, user: User, raw: unknown) {
    const input = importSchema.parse(raw);
    if (input.qualify) requireQualificationBudget(db, project.id);

    const mapped = input.leads.map((row) => {
      if (row.website) assertPublicWebsite(row.website);
      const parsedPhone = leadSchema.shape.contact_phone.safeParse(row.phone || '');
      const cleanPhone = parsedPhone.success ? parsedPhone.data : '';
      const rawList: Record<string, unknown> = {};
      if (row.rating !== undefined && row.rating !== null)
        rawList['Google rating'] = String(row.rating);
      if (row.review_count !== undefined && row.review_count !== null)
        rawList['Google reviews'] = String(row.review_count);
      if (row.industry) rawList['Google category'] = row.industry;
      const safeMaps = safeGoogleMapsUrl(row.google_maps_url);
      if (safeMaps) rawList['Google maps'] = safeMaps;
      if (!row.website && (safeMaps || !row.place_id.startsWith('tavily:'))) {
        rawList['Website presence'] = 'Confirmed no website (Google Places)';
      }

      return {
        ...leadSchema.parse({
          name: row.name,
          website: row.website || '',
          city: row.city || '',
          country: row.country || '',
          industry: row.industry || '',
          contact_phone: cleanPhone,
        }),
        list_data: listData(rawList),
      };
    });

    const context = { count: input.leads.length, selection: { leads: input.leads } };
    const outcome = qualificationTransaction(db, () => {
      const imported = importLeads(db, {
        project,
        actor: user.name,
        actorId: user.id,
        via: 'discovery',
        leads: mapped,
        onDuplicate: 'skip',
        notes: ['Imported from Google Places discovery'],
      });

      if (input.qualify)
        deps.confirmQualification(project, user, context, input, imported.created_ids.length);
      const insertCitation = db.prepare(
        `INSERT INTO lead_research_citations
          (project_id, lead_id, field, value, evidence, source_url, source_kind, created_at, created_by)
         VALUES (?, ?, 'contact_phone', ?, 'Listed business phone on Google Places', ?, 'google_places', ?, ?)`,
      );
      const stamp = now();
      for (const leadId of imported.created_ids) {
        const created = db
          .prepare('SELECT contact_phone, list_data FROM leads WHERE id=? AND project_id=?')
          .get(leadId, project.id) as { contact_phone: string; list_data: string } | undefined;
        if (created?.contact_phone) {
          const maps =
            storedListData(created.list_data)['Google maps'] || 'https://maps.google.com/';
          insertCitation.run(project.id, leadId, created.contact_phone, maps, stamp, user.name);
        }
      }
      return imported;
    });

    let jobId: number | null = null;
    let qualifyWarning = '';
    if (input.qualify && outcome.created_ids.length > 0) {
      try {
        jobId = startQualificationJob(
          project,
          user,
          outcome.created_ids,
          input,
          context,
        );
      } catch (err) {
        jobId = null;
        qualifyWarning =
          err instanceof HttpError
            ? err.message
            : 'Leads were imported, but qualification could not be started automatically.';
      }
    }

    const body: DiscoveryImportResponse = {
      created_ids: outcome.created_ids,
      skipped_count: outcome.skipped,
      job_id: jobId,
      qualify_warning: qualifyWarning,
      ...(outcome.contacts_added ? { apollo_matched_contacts: outcome.contacts_added } : {}),
    };
    return body;
  }

  return {
    preview,
    importSelected,
    provider: (id: number): DiscoveryProvider | null => {
      const { tavilyKey, placesKey } = searchStatus(db, secrets, id);
      return tavilyKey ? 'tavily' : placesKey ? 'google_places' : null;
    },
  };
}
