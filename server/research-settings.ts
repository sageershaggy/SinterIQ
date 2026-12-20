import { projectSearch, missingTavily } from './project-search';
import type { Express } from 'express';
import { z } from 'zod';
import { audit, type DB, type Secrets } from './database';
import { adminOnly } from './auth';
import { getJevKey } from './jev';
import { canSpendWithinCap, withApiReservation } from './api-usage';
import { getTavilyConfig, searchTavily, type TavilySearchFn } from './tavily';
import { searchMaxResults, searchModel, type SearchHit, type WebSearch } from './web-search';
import type { ResearchSearchSettings } from '../shared/research';

/**
 * Settings → Fast decisions → "Use web search in research". On by default whenever an OpenRouter
 * key is available (the Jev key, OPENROUTER_API_KEY, or a saved OpenRouter chat key — the order
 * getJevKey uses); an administrator can turn it off, because each search is charged per result.
 */
const settingKey = 'research_web_search';

export function researchSearchSettings(db: DB, secrets: Secrets): ResearchSearchSettings {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(settingKey) as
    | { value: string }
    | undefined;
  const enabled = row?.value !== '0';
  const has_key = Boolean(getTavilyConfig(db, secrets).key || getJevKey(db, secrets).key);
  return {
    enabled,
    has_key,
    active: enabled && has_key,
    model: searchModel,
    max_results: searchMaxResults,
  };
}

/** What research may search with: a search bound to the key, or the reason there is none. */
export interface ResearchSearch {
  search?: (query: string) => Promise<SearchHit[]>;
  /** Said in the research notes when search is not used. */
  off: string;
}
/**
 * Tavily-first web search waterfall for Lead Research:
 * 1. Uses Tavily (1 free credit/search out of 1,000/mo) whenever configured and under its monthly cap.
 * 2. Falls back to OpenRouter web search if Tavily is not configured or has reached its monthly cap.
 * Records every consumed search in api_usage_events.
 */
export function researchSearch(
  db: DB,
  secrets: Secrets,
  search: WebSearch,
  tavily: TavilySearchFn = searchTavily,
  context: { projectId: number; actor?: string },
): ResearchSearch {
  if (db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(settingKey) === '0')
    return {
      off: 'Web search is turned off in Settings, so only the record’s own clues were checked.',
    };

  const keys = projectSearch(db, secrets, context.projectId);
  const { tavilyKey, dispatch, funding, client } = keys;
  const openRouterKey = keys.openRouterKey();
  if (client && !tavilyKey) return { off: missingTavily };

  if (!tavilyKey && !openRouterKey) {
    return {
      off: 'No OpenRouter key is set up for web search (and no Tavily key is configured), so likely addresses were checked instead.',
    };
  }

  if (tavilyKey && !canSpendWithinCap(db, 'tavily', 1, funding) && !openRouterKey) {
    return {
      off: 'Tavily reached its monthly credit cap in Settings and no OpenRouter fallback key is configured, so likely addresses were checked instead.',
    };
  }

  return {
    search: async (query) => {
      if (tavilyKey && canSpendWithinCap(db, 'tavily', 1, funding)) {
        const results = await withApiReservation(
          db,
          {
            provider: 'tavily',
            action: 'lead_research',
            funding,
            units: 1,
            projectId: context?.projectId ?? null,
            actor: context?.actor ?? '',
            detail: query.slice(0, 120),
          },
          () => tavily({ dispatch, apiKey: tavilyKey, query, maxResults: searchMaxResults }),
        );
        return results.map((r) => ({ url: r.url, title: r.title }));
      }
      if (openRouterKey && canSpendWithinCap(db, 'openrouter_web', 1)) {
        const hits = await withApiReservation(
          db,
          {
            provider: 'openrouter_web',
            action: 'lead_research',
            funding,
            units: 1,
            projectId: context?.projectId ?? null,
            actor: context?.actor ?? '',
            detail: query.slice(0, 120),
          },
          () => search({ dispatch, query, apiKey: openRouterKey }),
        );
        return hits;
      }
      return [];
    },
    off: '',
  };
}

export function installResearchSettings(app: Express, deps: { db: DB; secrets: Secrets }) {
  const { db, secrets } = deps;
  app.get('/api/settings/research', adminOnly, (_req, res) => {
    res.json(researchSearchSettings(db, secrets));
  });
  app.put('/api/settings/research', adminOnly, (req, res) => {
    const input = z.object({ web_search: z.boolean() }).strict().parse(req.body);
    db.transaction(() => {
      db.prepare(
        'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      ).run(settingKey, input.web_search ? '1' : '0');
      audit(
        db,
        null,
        req.user.name,
        'settings.updated',
        input.web_search ? 'Web search in research turned on.' : 'Web search in research turned off.',
      );
    })();
    res.json(researchSearchSettings(db, secrets));
  });
}
