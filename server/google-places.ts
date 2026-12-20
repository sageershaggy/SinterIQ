import { beforeAttempt, dispatchContext, dispatchRequestOptions, type DispatchContext } from './ai-dispatch';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { cleanKey } from '../shared/ai-providers';
import type { GooglePlacesSettings } from '../shared/discovery';
import { adminOnly } from './auth';
import { withApiReservation, assertWithinMonthlyCap } from './api-usage';
import { audit, hash, type DB, type Secrets } from './database';
import { publicRequest, type NetworkResponse } from './network';
import { HttpError } from './validation';

const PLACES_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
const PLACES_FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.addressComponents',
  'places.websiteUri',
  'places.nationalPhoneNumber',
  'places.internationalPhoneNumber',
  'places.primaryTypeDisplayName',
  'places.rating',
  'places.userRatingCount',
  'places.businessStatus',
  'places.googleMapsUri',
  'nextPageToken',
].join(',');

export interface PlaceAddressComponent {
  longText?: string;
  shortText?: string;
  types?: string[];
}

export interface PlaceResult {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  addressComponents?: PlaceAddressComponent[];
  websiteUri?: string;
  nationalPhoneNumber?: string;
  internationalPhoneNumber?: string;
  primaryTypeDisplayName?: { text?: string };
  rating?: number;
  userRatingCount?: number;
  businessStatus?: string;
  googleMapsUri?: string;
}

export type GooglePlacesSearchFn = (params: {
  dispatch?: DispatchContext;
  apiKey: string;
  query: string;
  location: string;
  maxResults: number;
  onPage?: () => void;
}) => Promise<PlaceResult[]>;

export function getGooglePlacesConfig(db: DB, secrets: Secrets) {
  const row = db
    .prepare("SELECT value FROM settings WHERE key='google_places_api_key'")
    .get() as { value: string } | undefined;
  const saved = row?.value ? secrets.decrypt(row.value) : '';
  if (saved) return { key: saved, source: 'saved' as const };
  const env = process.env.GOOGLE_PLACES_API_KEY?.trim() || '';
  if (env) return { key: env, source: 'environment' as const };
  return { key: '', source: 'none' as const };
}

type PlacesStatus = NonNullable<GooglePlacesSettings['status']>;
const fingerprint = (key: string) => hash('gplaces\n' + key);

function readStatus(db: DB, key: string): PlacesStatus | null {
  if (!key) return null;
  const row = db
    .prepare("SELECT value FROM settings WHERE key='google_places_status'")
    .get() as { value: string } | undefined;
  if (!row) return null;
  try {
    const saved = JSON.parse(row.value) as PlacesStatus & { fingerprint: string };
    if (saved.fingerprint !== fingerprint(key)) return null;
    const { fingerprint: _omit, ...status } = saved;
    return status;
  } catch {
    return null;
  }
}

function recordStatus(db: DB, key: string, status: PlacesStatus) {
  db.prepare(
    "INSERT INTO settings (key,value) VALUES ('google_places_status',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  ).run(JSON.stringify({ ...status, fingerprint: fingerprint(key) }));
}

export function googlePlacesSettings(db: DB, secrets: Secrets): GooglePlacesSettings {
  const { key, source } = getGooglePlacesConfig(db, secrets);
  return {
    has_key: Boolean(key),
    key_preview: key ? '••••' + key.slice(-4) : '',
    source,
    status: readStatus(db, key),
  };
}

export async function searchGooglePlaces(
  params: Parameters<GooglePlacesSearchFn>[0],
  request: (
    raw: string,
    options?: Parameters<typeof publicRequest>[1],
  ) => Promise<NetworkResponse> = publicRequest,
): Promise<PlaceResult[]> {
  const { apiKey, query, location } = params;
  if (!apiKey) throw new HttpError(409, 'Configure a Google Places API key in Settings first.');
  const limit = Math.max(1, Math.min(60, Math.round(params.maxResults || 20)));
  const maxPages = Math.min(3, Math.ceil(limit / 20));
  const textQuery = [query.trim(), location.trim()].filter(Boolean).join(' in ');

  const results: PlaceResult[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < maxPages; page++) {
    const payload: Record<string, unknown> = {
      textQuery,
      pageSize: Math.min(20, limit - results.length),
    };
    if (pageToken) payload.pageToken = pageToken;

    beforeAttempt(params.dispatch);
    params.onPage?.();
    const response = await request(PLACES_SEARCH_URL, {
      ...dispatchRequestOptions(params.dispatch),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': PLACES_FIELD_MASK,
      },
      body: JSON.stringify(payload),
      followRedirects: false,
      timeout: 15_000,
      connectTimeout: 8_000,
      maxBytes: 2_000_000,
    });

    if (response.status === 401 || response.status === 403) {
      throw new HttpError(
        502,
        'Google Places refused the API key. Check that Places API (New) is enabled.',
      );
    }
    if (response.status === 429) {
      throw new HttpError(429, 'Google Places quota or rate limit was reached.');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new HttpError(502, 'Google Places search failed (HTTP ' + response.status + ').');
    }

    let parsed: { places?: PlaceResult[]; nextPageToken?: string };
    try {
      parsed = JSON.parse(response.text) as { places?: PlaceResult[]; nextPageToken?: string };
    } catch {
      throw new HttpError(502, 'Google Places returned an unreadable response.');
    }

    if (Array.isArray(parsed.places)) {
      results.push(...parsed.places);
    }
    if (!parsed.nextPageToken || results.length >= limit) break;
    pageToken = parsed.nextPageToken;
  }

  return results.slice(0, limit);
}

const apiKeySchema = z
  .string()
  .max(200)
  .transform(cleanKey)
  .refine(
    (k) => !k || /^[A-Za-z0-9_.-]{10,200}$/.test(k),
    'Enter a valid Google Places API key (no spaces).',
  );

export function installGooglePlacesSettings(
  app: Express,
  deps: {
    db: DB;
    secrets: Secrets;
    search: GooglePlacesSearchFn;
    limit?: RequestHandler;
  },
) {
  const { db, secrets, search } = deps;
  const limitMiddleware: RequestHandler[] = deps.limit ? [deps.limit] : [];

  app.get('/api/settings/google-places', adminOnly, (_req, res) => {
    res.json(googlePlacesSettings(db, secrets));
  });

  app.put('/api/settings/google-places', adminOnly, (req, res) => {
    const input = z
      .object({
        api_key: apiKeySchema.default(''),
        clear_api_key: z.boolean().default(false),
      })
      .strict()
      .parse(req.body ?? {});

    db.transaction(() => {
      if (input.clear_api_key) {
        db.prepare("DELETE FROM settings WHERE key IN ('google_places_api_key','google_places_status')").run();
        audit(db, null, req.user.name, 'settings.google_places_updated', 'Cleared Google Places API key.');
      } else if (input.api_key) {
        db.prepare(
          "INSERT INTO settings (key,value) VALUES ('google_places_api_key',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        ).run(secrets.encrypt(input.api_key));
        db.prepare("DELETE FROM settings WHERE key='google_places_status'").run();
        audit(db, null, req.user.name, 'settings.google_places_updated', 'Saved Google Places API key.');
      }
    })();

    res.json(googlePlacesSettings(db, secrets));
  });

  app.post('/api/settings/google-places/test', adminOnly, ...limitMiddleware, async (req, res) => {
    const { key } = getGooglePlacesConfig(db, secrets);
    if (!key) {
      throw new HttpError(409, 'Save a Google Places API key before testing.');
    }
    assertWithinMonthlyCap(db, 'google_places');
    const checkedAt = new Date().toISOString();
    try {
      const places = await withApiReservation(
        db,
        {
          provider: 'google_places',
          action: 'test',
          units: 1,
          actor: req.user.name,
          detail: 'Connection test',
        },
        () =>
          search({
            dispatch: dispatchContext(db, null, 'diagnostic'),
            apiKey: key,
            query: 'coffee',
            location: 'London',
            maxResults: 1,
          }),
      );
      recordStatus(db, key, {
        ok: true,
        message: places.length
          ? 'Connected to Google Places API (New).'
          : 'Connected to Google Places API (New) (0 sample hits).',
        checked_at: checkedAt,
      });
    } catch (err) {
      recordStatus(db, key, {
        ok: false,
        message:
          err instanceof HttpError
            ? err.message
            : 'Could not reach Google Places API. Check the key and outbound network.',
        checked_at: checkedAt,
      });
    }
    res.json(googlePlacesSettings(db, secrets));
  });
}
