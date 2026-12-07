import { publicRequest, type NetworkResponse } from '../network';

export type AtsSource = 'greenhouse' | 'lever' | 'ashby';

export interface AtsBoardCandidate {
  source: AtsSource;
  board_token: string;
}

export interface DiscoveredBoard extends AtsBoardCandidate {
  lead_id: number;
  company_name: string;
  already_configured: boolean;
}

export type DiscoverAtsBoardsFn = (website: string) => Promise<AtsBoardCandidate[]>;

const VALID_TOKEN = /^[A-Za-z0-9_-]{1,100}$/;
const IGNORED_TOKENS = new Set(['embed', 'jobs', 'v1', 'api', 'static', 'assets', 'job_board']);
const CAREERS_PATH = /\/(careers?|jobs?|join-us|work-with-us|open-roles|hiring)\b/i;

export function extractAtsBoardFromUrl(raw: string): AtsBoardCandidate | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.replace(/\.$/, '').toLowerCase();
    const parts = url.pathname.split('/').filter(Boolean);

    if (
      host === 'boards.greenhouse.io' ||
      host === 'job-boards.greenhouse.io' ||
      host === 'boards.eu.greenhouse.io' ||
      host === 'job-boards.eu.greenhouse.io'
    ) {
      // Handle /embed/job_board?for=<token> as well as /<token>
      const forParam = url.searchParams.get('for')?.trim() || '';
      const token = forParam || parts[0] || '';
      if (VALID_TOKEN.test(token) && !IGNORED_TOKENS.has(token.toLowerCase())) {
        return { source: 'greenhouse', board_token: token };
      }
    }

    if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
      const token = parts[0] || '';
      if (VALID_TOKEN.test(token) && !IGNORED_TOKENS.has(token.toLowerCase())) {
        return { source: 'lever', board_token: token };
      }
    }

    if (host === 'jobs.ashbyhq.com') {
      const token = parts[0] || '';
      if (VALID_TOKEN.test(token) && !IGNORED_TOKENS.has(token.toLowerCase())) {
        return { source: 'ashby', board_token: token };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function extractAtsBoardsFromHtml(html: string, baseUrl: string): AtsBoardCandidate[] {
  const seen = new Set<string>();
  const results: AtsBoardCandidate[] = [];
  let origin: URL;
  try {
    origin = new URL(baseUrl);
  } catch {
    return results;
  }

  const pushCandidate = (candidate: AtsBoardCandidate | null) => {
    if (!candidate) return;
    const key = `${candidate.source}:${candidate.board_token.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push(candidate);
  };

  pushCandidate(extractAtsBoardFromUrl(baseUrl));

  // Scan href and src attributes (covers links and embedded job board iframes)
  for (const match of html.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const rawHref = (match[1] || match[2] || '').replace(/&amp;/g, '&').trim();
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:'))
      continue;
    try {
      const resolved = new URL(rawHref, origin).href;
      pushCandidate(extractAtsBoardFromUrl(resolved));
    } catch {
      // Ignore malformed hrefs
    }
  }

  return results;
}

function findCareersUrl(html: string, baseUrl: string): string | null {
  try {
    const origin = new URL(baseUrl);
    for (const match of html.matchAll(/\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
      const rawHref = (match[1] || match[2] || '').replace(/&amp;/g, '&').trim();
      if (!rawHref) continue;
      try {
        const resolved = new URL(rawHref, origin);
        resolved.hash = '';
        if (
          resolved.origin === origin.origin &&
          resolved.href !== origin.href &&
          CAREERS_PATH.test(resolved.pathname)
        ) {
          return resolved.href;
        }
      } catch {
        // Ignore malformed links
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function scanLeadForAtsBoards(
  website: string,
  request: (
    raw: string,
    options?: Parameters<typeof publicRequest>[1],
  ) => Promise<NetworkResponse> = publicRequest,
): Promise<AtsBoardCandidate[]> {
  const seen = new Set<string>();
  const collected: AtsBoardCandidate[] = [];

  const addAll = (items: AtsBoardCandidate[]) => {
    for (const item of items) {
      const key = `${item.source}:${item.board_token.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(item);
    }
  };

  const opts = { timeout: 6_000, connectTimeout: 4_000, maxBytes: 500_000, followRedirects: true };
  let homeRes: NetworkResponse;
  try {
    homeRes = await request(website, opts);
  } catch {
    return [];
  }

  addAll(extractAtsBoardsFromHtml(homeRes.text, homeRes.url));

  const careersUrl = findCareersUrl(homeRes.text, homeRes.url);
  if (careersUrl) {
    try {
      const careersRes = await request(careersUrl, opts);
      addAll(extractAtsBoardsFromHtml(careersRes.text, careersRes.url));
    } catch {
      // Ignore unreachable careers page
    }
  }

  return collected;
}
