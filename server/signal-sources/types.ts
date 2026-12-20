import type { Signal } from '../../shared/signals';
import type {
  UpworkFilters,
  UpworkJobMetadata,
  UpworkPullIntervalMinutes,
} from '../../shared/upwork';
import { publicRequest, type WebsitePage } from '../network';
import type { UpworkGraphqlRequest } from '../upwork';
import type { SearchHit } from '../web-search';

export const pullSources = ['hn', 'greenhouse', 'lever', 'ashby', 'rss', 'web', 'upwork'] as const;
export type PullSource = (typeof pullSources)[number];

export interface SourceQuery {
  id: number;
  project_id: number;
  source: PullSource;
  query: string;
  board_token: string;
  feed_url?: string;
  enabled: boolean;
  interval_minutes?: UpworkPullIntervalMinutes;
  filters?: UpworkFilters;
  last_run_at: string | null;
  last_error: string | null;
}

export interface RawPost {
  source: Signal['source'];
  url: string;
  title: string;
  text: string;
  posted_at: string | null;
  company_hint: string;
  metadata?: UpworkJobMetadata | null;
}

export type FetchJson = (url: string) => Promise<unknown>;
export type FetchText = (url: string) => Promise<string>;
export type FetchPage = (url: string) => Promise<WebsitePage>;
export type Connector = (
  query: SourceQuery,
  deps: {
    fetchJson: FetchJson;
    fetchText?: FetchText;
    fetchPage?: FetchPage;
    webSearch: (input: { query: string; projectId: number }) => Promise<SearchHit[]>;
    upworkGraphql?: () => Promise<{ accessToken: string; graphql: UpworkGraphqlRequest }>;
  },
) => Promise<RawPost[]>;

export const fetchJson: FetchJson = async (url) => {
  const response = await publicRequest(url, { maxBytes: 5_000_000, followRedirects: false });
  if (response.status < 200 || response.status >= 300) throw new Error('Source request failed.');
  return JSON.parse(response.text);
};

export function plainText(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&lt;|&#60;/gi, '<')
    .replace(/&gt;|&#62;/gi, '>')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function postDay(value: string | number | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

export function matchesTerms(query: string, content: string) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const lower = content.toLowerCase();
  return terms.every((term) => lower.includes(term));
}
