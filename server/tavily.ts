import { beforeAttempt, dispatchContext, dispatchRequestOptions, type DispatchContext } from './ai-dispatch';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { cleanKey } from '../shared/ai-providers';
import type { TavilySettings } from '../shared/api-usage';
import { adminOnly } from './auth';
import { withApiReservation, assertWithinMonthlyCap } from './api-usage';
import { audit, hash, type DB, type Secrets } from './database';
import { publicRequest, type NetworkResponse } from './network';
import { HttpError } from './validation';

/**
 * Tavily Web Search client.
 *
 * Strictly uses `search_depth: "basic"` (1 credit per search) and never sends credentials
 * through redirects (`followRedirects: false`). Free tier provides 1,000 credits/month
 * with no credit card required.
 */
export const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';

export interface TavilyResult {
  url: string;
  title: string;
  content: string;
  score?: number;
}

export type TavilySearchFn = (params: {
  dispatch?: DispatchContext;
  apiKey: string;
  query: string;
  maxResults: number;
  excludeDomains?: string[];
}) => Promise<TavilyResult[]>;

export function getTavilyConfig(db: DB, secrets: Secrets) {
  const row = db
    .prepare("SELECT value FROM settings WHERE key='tavily_api_key'")
    .get() as { value: string } | undefined;
  const saved = row?.value ? secrets.decrypt(row.value) : '';
  if (saved) return { key: saved, source: 'saved' as const };
  const env = process.env.TAVILY_API_KEY?.trim() || '';
  if (env) return { key: env, source: 'environment' as const };
  return { key: '', source: 'none' as const };
}

type TavilyStatus = NonNullable<TavilySettings['status']>;
const fingerprint = (key: string) => hash('tavily\n' + key);

function readStatus(db: DB, key: string): TavilyStatus | null {
  if (!key) return null;
  const row = db
    .prepare("SELECT value FROM settings WHERE key='tavily_status'")
    .get() as { value: string } | undefined;
  if (!row) return null;
  try {
    const saved = JSON.parse(row.value) as TavilyStatus & { fingerprint: string };
    if (saved.fingerprint !== fingerprint(key)) return null;
    const { fingerprint: _omit, ...status } = saved;
    return status;
  } catch {
    return null;
  }
}

function recordStatus(db: DB, key: string, status: TavilyStatus) {
  db.prepare(
    "INSERT INTO settings (key,value) VALUES ('tavily_status',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  ).run(JSON.stringify({ ...status, fingerprint: fingerprint(key) }));
}

export function tavilySettings(db: DB, secrets: Secrets): TavilySettings {
  const { key, source } = getTavilyConfig(db, secrets);
  return {
    has_key: Boolean(key),
    key_preview: key ? '••••' + key.slice(-4) : '',
    source,
    status: readStatus(db, key),
  };
}

export async function searchTavily(
  params: {
    dispatch?: DispatchContext;
    apiKey: string;
    query: string;
    maxResults: number;
    excludeDomains?: string[];
  },
  request: (
    raw: string,
    options?: Parameters<typeof publicRequest>[1],
  ) => Promise<NetworkResponse> = publicRequest,
): Promise<TavilyResult[]> {
  const { apiKey, query } = params;
  if (!apiKey) throw new HttpError(409, 'Configure a Tavily API key in Settings first.');
  const maxResults = Math.max(1, Math.min(20, Math.round(params.maxResults || 10)));

  const payload: Record<string, unknown> = {
    query: query.slice(0, 380),
    search_depth: 'basic',
    topic: 'general',
    max_results: maxResults,
    include_answer: false,
    include_raw_content: false,
  };
  if (params.excludeDomains?.length) {
    payload.exclude_domains = params.excludeDomains.slice(0, 50);
  }

  beforeAttempt(params.dispatch);
  const response = await request(TAVILY_SEARCH_URL, {
    ...dispatchRequestOptions(params.dispatch),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + apiKey,
    },
    body: JSON.stringify(payload),
    followRedirects: false,
    timeout: 20_000,
    connectTimeout: 8_000,
    maxBytes: 2_000_000,
  });

  if (response.status === 401 || response.status === 403) {
    throw new HttpError(502, 'Tavily refused the API key. Check the key in Workspace Settings.');
  }
  if (response.status === 429 || response.status === 432 || response.status === 433) {
    throw new HttpError(429, 'Tavily credit limit or rate limit was reached.');
  }
  if (response.status < 200 || response.status >= 300) {
    throw new HttpError(502, 'Tavily search failed (HTTP ' + response.status + ').');
  }

  let parsed: { results?: Array<{ url?: unknown; title?: unknown; content?: unknown; score?: unknown }> };
  try {
    parsed = JSON.parse(response.text);
  } catch {
    throw new HttpError(502, 'Tavily returned an unreadable response.');
  }

  const out: TavilyResult[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(parsed.results) ? parsed.results : []) {
    const url = typeof item?.url === 'string' ? item.url.trim() : '';
    if (!url || url.length > 2000 || seen.has(url)) continue;
    try {
      const u = new URL(url);
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) continue;
    } catch {
      continue;
    }
    seen.add(url);
    out.push({
      url,
      title: typeof item?.title === 'string' ? item.title.trim().slice(0, 200) : '',
      content: typeof item?.content === 'string' ? item.content.trim().slice(0, 1200) : '',
      score: typeof item?.score === 'number' && Number.isFinite(item.score) ? item.score : undefined,
    });
  }
  return out;
}

const tavilyKeySchema = z
  .string()
  .max(200)
  .transform(cleanKey)
  .refine(
    (k) => !k || /^[A-Za-z0-9_.-]{10,200}$/.test(k),
    'Enter a valid Tavily API key (starts with tvly-, no spaces).',
  );

export function installTavilySettings(
  app: Express,
  deps: {
    db: DB;
    secrets: Secrets;
    search: TavilySearchFn;
    limit?: RequestHandler;
  },
) {
  const { db, secrets, search } = deps;
  const limitMiddleware: RequestHandler[] = deps.limit ? [deps.limit] : [];

  app.get('/api/settings/tavily', adminOnly, (_req, res) => {
    res.json(tavilySettings(db, secrets));
  });

  app.put('/api/settings/tavily', adminOnly, (req, res) => {
    const input = z
      .object({
        api_key: tavilyKeySchema.default(''),
        clear_api_key: z.boolean().default(false),
      })
      .strict()
      .parse(req.body ?? {});

    db.transaction(() => {
      if (input.clear_api_key) {
        db.prepare("DELETE FROM settings WHERE key IN ('tavily_api_key','tavily_status')").run();
        audit(db, null, req.user.name, 'settings.tavily_updated', 'Cleared Tavily API key.');
      } else if (input.api_key) {
        db.prepare(
          "INSERT INTO settings (key,value) VALUES ('tavily_api_key',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        ).run(secrets.encrypt(input.api_key));
        db.prepare("DELETE FROM settings WHERE key='tavily_status'").run();
        audit(db, null, req.user.name, 'settings.tavily_updated', 'Saved Tavily API key.');
      }
    })();

    res.json(tavilySettings(db, secrets));
  });

  app.post('/api/settings/tavily/test', adminOnly, ...limitMiddleware, async (req, res) => {
    const { key } = getTavilyConfig(db, secrets);
    if (!key) {
      throw new HttpError(409, 'Save a Tavily API key before testing.');
    }
    assertWithinMonthlyCap(db, 'tavily');
    const checkedAt = new Date().toISOString();
    try {
      const results = await withApiReservation(
        db,
        {
          provider: 'tavily',
          action: 'test',
          units: 1,
          actor: req.user.name,
          detail: 'Connection test',
        },
        () =>
          search({
            dispatch: dispatchContext(db, null, 'diagnostic'),
            apiKey: key,
            query: 'Dubai Chamber of Commerce official website',
            maxResults: 1,
          }),
      );
      recordStatus(db, key, {
        ok: true,
        message: results.length
          ? 'Connected to Tavily Web Search (1 credit used for test).'
          : 'Connected to Tavily Web Search (0 sample hits).',
        checked_at: checkedAt,
      });
    } catch (err) {
      recordStatus(db, key, {
        ok: false,
        message:
          err instanceof HttpError
            ? err.message
            : 'Could not reach Tavily API. Check the key and outbound network.',
        checked_at: checkedAt,
      });
    }
    res.json(tavilySettings(db, secrets));
  });
}
