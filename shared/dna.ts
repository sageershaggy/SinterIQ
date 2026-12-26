import type { CompanyBrandView } from './company-brand';

export const DNA_NOT_FOUND = 'Not found in what we have';
export const DNA_MAX_ACTIVE_QUESTIONS = 15;
export const DNA_MAX_QUESTION_LEN = 300;
export const DNA_MAX_GUIDANCE_LEN = 500;
export const DNA_MAX_ANSWER_LEN = 1200;
export const DNA_MAX_SOURCE_TEXT = 60_000;
export const DNA_DEFAULT_PAGE_LIMIT = 12;
export const DNA_DEFAULT_MAX_SOURCES = 30;
export const DNA_DEFAULT_TOKEN_BUDGET = 60_000;
export const DNA_MAX_HTML_BYTES = 2 * 1024 * 1024;
export const DNA_FETCH_TIMEOUT_MS = 10_000;

export const dnaSourceKinds = [
  'website',
  'capture',
  'list',
  'search',
  'signal',
  'call_note',
  'reply',
  'note',
] as const;
export type DnaSourceKind = (typeof dnaSourceKinds)[number];

export interface DnaQuestion {
  id: number;
  project_id: number | null;
  key: string;
  question: string;
  guidance: string;
  built_in: boolean;
  position: number;
  active: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface DnaSourceSummary {
  id: number;
  kind: DnaSourceKind;
  url: string;
  title: string;
  page_kind: string;
  size: number;
  http_status: number | null;
  fetched_at: string;
  captured_by_id: number | null;
  superseded_at: string | null;
}

export interface DnaEvidence {
  source_id: number;
  quote: string;
  url: string;
  title: string;
  kind: DnaSourceKind;
  date: string;
}

export interface DnaAnswerView {
  question_id: number;
  question_key: string;
  question: string;
  answer: string;
  found: boolean;
  evidence: DnaEvidence[];
}

export interface DnaRunView {
  website_issue?: string;
  id: number;
  project_id: number;
  lead_id: number;
  provider: string;
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  created_by: string;
  created_at: string;
  source_count: number;
  /** Snapshot used by this analysis, independent of later captures and refreshes. */
  evidence_counts?: { website: number; captures: number; other: number };
  answers: DnaAnswerView[];
}

export interface DnaMissingProfile {
  site: string;
  label: string;
  url: string;
}

export interface DnaFact {
  text: string;
  source_label: string;
  source_url: string;
  date: string;
  quote?: string;
  stale?: boolean;
}

export interface CompanyDnaSections {
  who_they_are: DnaFact[];
  how_they_sell: DnaFact[];
  what_is_weak: DnaFact[];
  what_changed: DnaFact[];
  what_to_offer: DnaFact[];
}

export interface CompanyDnaSummary {
  ready: boolean;
  score: number | null;
  stale: boolean;
  facts: CompanyDnaSections;
}

export interface LeadDnaResponse {
  run: DnaRunView | null;
  missing: DnaMissingProfile[];
  source_counts: { pages: number; notes: number; total: number };
  brand?: CompanyBrandView | null;
  /** When the check running now began, or null. It goes on after the page that asked is closed. */
  running_since?: string | null;
  ready?: boolean;
  score?: number | null;
  stale?: boolean;
  facts?: CompanyDnaSections;
}

/**
 * Identifies profile sites that require sign-in and are never fetched by the server
 * (matches server/enrich.ts profileSites).
 */
const PROFILE_SITE_RULES: Array<{ pattern: RegExp; site: string; label: string }> = [
  { pattern: /(^|\.)linkedin\.com$/i, site: 'linkedin', label: 'LinkedIn' },
  { pattern: /(^|\.)(facebook|fb)\.com$/i, site: 'facebook', label: 'Facebook' },
  { pattern: /(^|\.)instagram\.com$/i, site: 'instagram', label: 'Instagram' },
  { pattern: /(^|\.)(twitter|x)\.com$/i, site: 'x', label: 'X' },
  { pattern: /(^|\.)xing\.com$/i, site: 'xing', label: 'Xing' },
  { pattern: /(^|\.)tiktok\.com$/i, site: 'tiktok', label: 'TikTok' },
  { pattern: /(^|\.)theorg\.com$/i, site: 'theorg', label: 'The Org' },
];

export function profileSiteInfo(rawUrl: string): { site: string; label: string } | null {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, '');
    for (const rule of PROFILE_SITE_RULES) {
      if (rule.pattern.test(host)) return { site: rule.site, label: rule.label };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * D14: company pages only. Detects person profile URLs (e.g. LinkedIn /in/... or /pub/...,
 * Xing /profile/...) so captures can refuse them even if a stale setting is present.
 */
export function isPersonProfileUrl(rawUrl: string, isCompanyPage?: (url: URL) => boolean): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    const path = decodeURIComponent(parsed.pathname).toLowerCase();
    if (/(^|\.)linkedin\.com$/i.test(host)) {
      return !/^\/company\/[^/]+/.test(path);
    }
    if (/(^|\.)xing\.com$/i.test(host)) {
      return !/^\/pages\/[^/]+/.test(path);
    }
    if (/(^|\.)(facebook|fb)\.com$/.test(host)) {
      // Pages without usernames use /people/<page name>/<page ID>, but so do personal
      // profiles. Treat it as a company Page only when the caller confirms the name
      // matches the company; otherwise it stays a person's profile.
      if (/^\/people\/[^/]+\/\d+\/?$/.test(path)) return !(isCompanyPage?.(parsed) ?? false);
      return /^\/(people|profile\.php)(\/|$)/.test(path);
    }
    if (/(^|\.)theorg\.com$/.test(host)) return /\/org-chart\//.test(path);
    return false;
  } catch {
    return true;
  }
}

/** Loose client-side check that a /people/<name>/<id> Page name matches a company name. */
export function facebookPageNamesCompany(url: URL, companyName: string): boolean {
  const compact = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const segment = url.pathname.split('/').filter(Boolean)[1] ?? '';
  let handle = '';
  try { handle = compact(decodeURIComponent(segment)); } catch { return false; }
  const company = compact(companyName);
  return handle.length >= 3 && company.length >= 3 && (handle === company || handle.startsWith(company) || company.startsWith(handle));
}

/** The sample import files use subdomains of reserved example domains. */
export function isDnaExampleWebsite(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/\.$/, '');
    return /(^|\.)example\.(com|net|org)$/.test(host);
  } catch {
    return false;
  }
}
