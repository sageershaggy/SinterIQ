import { sourceFromUrl } from '../../shared/signals';
import type { Connector, RawPost } from './types';

const INTENT_WORDS =
  /\b(hiring|rfp|agency|freelance|redesign|looking for|seeking|need|tender|quote)\b/i;

const BLOCKED_DOMAINS = [
  'twitter.com',
  'x.com',
  'facebook.com',
  'instagram.com',
  'youtube.com',
  'tiktok.com',
  'pinterest.com',
  'glassdoor.com',
  'ziprecruiter.com',
  'monster.com',
  'simplyhired.com',
  'crunchbase.com',
  'clutch.co',
  'yelp.com',
];

const MAX_FETCHES = 5;
const CONCURRENCY = 2;
const MAX_BODY_CHARS = 12_000;

function isBlockedUrl(raw: string): boolean {
  if (['linkedin', 'upwork', 'indeed'].includes(sourceFromUrl(raw))) return true;
  try {
    const host = new URL(raw).hostname.replace(/\.$/, '').toLowerCase();
    return BLOCKED_DOMAINS.some((domain) => host === domain || host.endsWith('.' + domain));
  } catch {
    return true;
  }
}

export const web: Connector = async (query, { webSearch, fetchPage }) => {
  const trimmed = query.query.trim();
  const searchTerm = INTENT_WORDS.test(trimmed) ? trimmed : 'hiring ' + trimmed;
  const hits = await webSearch({ query: searchTerm, projectId: query.project_id });

  const candidates = hits
    .filter(({ url, title }) => Boolean(title.trim()) && !isBlockedUrl(url))
    .slice(0, MAX_FETCHES);

  if (!fetchPage) {
    return candidates.map(({ url, title }) => ({
      source: 'web',
      url,
      title,
      text: title,
      posted_at: null,
      company_hint: '',
    }));
  }

  const results: Array<RawPost | null> = new Array(candidates.length).fill(null);
  let cursor = 0;

  async function worker() {
    while (cursor < candidates.length) {
      const idx = cursor++;
      const { url, title } = candidates[idx];
      try {
        const page = await fetchPage!(url);
        const body = page.content.trim().slice(0, MAX_BODY_CHARS);
        if (body) {
          results[idx] = {
            source: 'web',
            url,
            title,
            text: body,
            posted_at: null,
            company_hint: '',
          };
          continue;
        }
      } catch {
        // Fall through to descriptive-title fallback below.
      }
      if (title.trim().length > 20) {
        results[idx] = {
          source: 'web',
          url,
          title,
          text: title.trim(),
          posted_at: null,
          company_hint: '',
        };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, worker));
  return results.filter((post): post is RawPost => post !== null);
};
