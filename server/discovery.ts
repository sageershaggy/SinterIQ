import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import type {
  DiscoveryCandidate,
  DiscoveryImportResponse,
  DiscoveryPreviewResponse,
} from '../shared/discovery';
import type { Project, User } from '../shared/types';
import { now, type DB, type Secrets } from './database';
import {
  getGooglePlacesConfig,
  type GooglePlacesSearchFn,
  type PlaceAddressComponent,
} from './google-places';
import { listData, storedListData } from './import';
import { findDuplicate, importLeads } from './lead-import';
import { checkedUrl, type fetchWebsite, type WebsitePage } from './network';
import { siteHealth } from './site-health';
import { HttpError, leadSchema, positiveId, requiredText, text, webUrl } from './validation';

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

const discoverSchema = z
  .object({
    query: requiredText(120),
    location: text(120).optional().default(''),
    locations: z.array(requiredText(120)).min(1).max(6).optional(),
    max_results: z.union([z.literal(20), z.literal(40), z.literal(60)]).default(20),
    check_site_health: z.boolean().default(false),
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

const importSchema = z
  .object({
    leads: z.array(selectedRowSchema).min(1).max(180),
    qualify: z.boolean().default(false),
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

function extractAddressPart(components: PlaceAddressComponent[] | undefined, types: string[]): string {
  if (!components?.length) return '';
  for (const type of types) {
    const match = components.find((c) => Array.isArray(c.types) && c.types.includes(type));
    if (match?.longText?.trim()) return match.longText.trim();
  }
  return '';
}

function safeGoogleMapsUrl(raw: string | undefined): string {
  const val = (raw || '').trim();
  if (/^https:\/\/(?:www\.google\.com\/maps\/|maps\.google\.com\/)\S+$/i.test(val) && !val.includes('@')) {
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
    searchPlaces: GooglePlacesSearchFn;
    fetchPage: typeof fetchWebsite;
    startQualificationJob: (project: Project, user: User, leadIds: number[]) => number;
    limit?: RequestHandler;
  },
) {
  const { db, secrets, getProject, searchPlaces, fetchPage, startQualificationJob } = deps;
  const limitMiddleware: RequestHandler[] = deps.limit ? [deps.limit] : [];

  app.post('/api/projects/:projectId/leads/discover', ...limitMiddleware, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = discoverSchema.parse(req.body);
    const { key } = getGooglePlacesConfig(db, secrets);
    if (!key) {
      throw new HttpError(409, 'Configure a Google Places API key in Settings first.');
    }

    const zones = input.locations?.length
      ? [...new Set(input.locations.map((z) => z.trim()).filter(Boolean))].slice(0, 6)
      : [input.location.trim()];

    const places: Awaited<ReturnType<GooglePlacesSearchFn>> = [];
    for (const zone of zones) {
      const hits = await searchPlaces({
        apiKey: key,
        query: input.query,
        location: zone,
        maxResults: input.max_results,
      });
      places.push(...hits);
    }

    const candidates: DiscoveryCandidate[] = [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();

    for (const place of places) {
      if (place.businessStatus === 'CLOSED_PERMANENTLY') continue;
      const name = (place.displayName?.text || '').trim().slice(0, 160);
      if (!name) continue;
      const placeId = (place.id || name.toLowerCase()).trim();
      const normName = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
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
        rating: typeof place.rating === 'number' && Number.isFinite(place.rating) ? place.rating : null,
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

    if (input.check_site_health) {
      const toCheck = candidates.filter((c) => Boolean(c.website)).slice(0, 20);
      let cursor = 0;
      async function worker() {
        while (cursor < toCheck.length) {
          const item = toCheck[cursor++];
          try {
            const page = await fetchWithTimeout(fetchPage, item.website, 5_000);
            const report = siteHealth(page);
            item.site_health_findings = report.findings.map(
              (f) => findingLabels[f.id] || f.text,
            );
          } catch {
            item.site_health_findings = ['Unreachable'];
          } finally {
            item.site_health_checked = true;
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, toCheck.length) }, worker));
    }

    const body: DiscoveryPreviewResponse = {
      candidates,
      total: candidates.length,
      weak_site_opportunity: Boolean(project.weak_site_opportunity),
      ...(zones.length > 1 ? { zones_searched: zones } : {}),
    };
    res.json(body);
  });

  app.post('/api/projects/:projectId/leads/discover/import', ...limitMiddleware, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = importSchema.parse(req.body);

    const mapped = input.leads.map((row) => {
      if (row.website) assertPublicWebsite(row.website);
      const parsedPhone = leadSchema.shape.contact_phone.safeParse(row.phone || '');
      const cleanPhone = parsedPhone.success ? parsedPhone.data : '';
      const rawList: Record<string, unknown> = {};
      if (row.rating !== undefined && row.rating !== null) rawList['Google rating'] = String(row.rating);
      if (row.review_count !== undefined && row.review_count !== null)
        rawList['Google reviews'] = String(row.review_count);
      if (row.industry) rawList['Google category'] = row.industry;
      const safeMaps = safeGoogleMapsUrl(row.google_maps_url);
      if (safeMaps) rawList['Google maps'] = safeMaps;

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

    const outcome = db.transaction(() => {
      const imported = importLeads(db, {
        project,
        actor: req.user.name,
        leads: mapped,
        onDuplicate: 'skip',
        notes: ['Imported from Google Places discovery'],
      });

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
          const maps = storedListData(created.list_data)['Google maps'] || 'https://maps.google.com/';
          insertCitation.run(
            project.id,
            leadId,
            created.contact_phone,
            maps,
            stamp,
            req.user.name,
          );
        }
      }
      return imported;
    })();

    let jobId: number | null = null;
    let qualifyWarning = '';
    if (input.qualify && outcome.created_ids.length > 0) {
      try {
        jobId = startQualificationJob(project, req.user, outcome.created_ids);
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
    };
    res.json(body);
  });
}
