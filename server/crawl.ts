import { canonicalHostname } from '../shared/public-url';
import { AsyncLocalStorage } from 'node:async_hooks';
import zlib from 'node:zlib';
import { HttpError } from './validation';
import { checkedUrl, extractSiteLinks, websiteText, type SiteLink, type WebsitePage } from './network';
import { rankLinks, type RuleTerms } from './rule-search';
import { DNA_MAX_HTML_BYTES } from '../shared/dna';
import type { DB } from './database';
import { siteHealthMeasurements } from './site-health';
import { crawlCategories, type CrawlCategory, type PageRead } from '../shared/research';

/**
 * Reading more of a company's own site than its home page.
 *
 * A home page rarely says what a company actually does in enough detail to judge it: the
 * services, products, industries, careers, news and references pages do, and a "Not a target"
 * built on a home page alone is a verdict on a banner. Research and the qualification evidence
 * both read the same pages, chosen here by category in the owner's priority order — About,
 * Services, Products, Industries, Careers, News, Case studies, Contact — one page per category
 * before a second of any, so seven pages cover seven different things rather than seven news
 * posts. Only links the home page really carries are followed, only on the same site, and a
 * page that redirects off the site or repeats one already read is not used.
 */

/** Pages read besides the home page. */
export const crawlLimit = 7;
/** Pages fetched at once: a small company site should not see a burst of requests. */
const concurrency = 3;

/** Path patterns per category, in priority order (shared/research.ts holds the order). */
const categoryPatterns: Record<CrawlCategory, RegExp> = {
  about:
    /\b(about|about-us|aboutus|company|our-company|who-we-are|our-story|profile|unternehmen|ueber-uns|uber-uns|ueber|firma|qui-sommes-nous|chi-siamo|empresa|nosotros)\b/i,
  services:
    /\b(services?|solutions?|what-we-do|capabilities|expertise|offerings?|leistungen|dienstleistungen|loesungen|losungen|servicios|soluciones)\b/i,
  products:
    /\b(products?|produkte?|catalog(ue)?|range|portfolio|applications?|anwendungen|produits|productos|prodotti|technology|technologies)\b/i,
  industries:
    /\b(industr(y|ies)|markets?|sectors?|branchen?|maerkte|markte|segments?|clients?)\b/i,
  careers: /\b(careers?|jobs?|vacanc(y|ies)|karriere|stellen(angebote)?|join-us|work-with-us|hiring)\b/i,
  news: /\b(news|press|blog|media|aktuelles|neuigkeiten|presse|insights?|articles?|events?|newsroom)\b/i,
  cases:
    /\b(case-stud(y|ies)|casestud(y|ies)|cases|references?|referenzen|projects?|projekte|success-stor(y|ies)|customers?|kunden)\b/i,
  contact:
    /\b(contact|contact-us|kontakt|imprint|impressum|legal|legal-notice|team|our-team|people|staff|leadership|management|board|vorstand|geschaeftsfuehrung)\b/i,
};
/** Files and feeds, which are not pages about the company. */
const notAPage = /\.(pdf|jpe?g|png|gif|svg|webp|zip|docx?|xlsx?|pptx?|mp4|mp3|xml|rss|json|css|js)$/i;

function hostOf(url: string) {
  try {
    return canonicalHostname(new URL(url).hostname).replace(/^www\./, '');
  } catch {
    return '';
  }
}
/** A link reduced to what identifies the page, so /about and /about/ are read once. */
export function pageKey(url: string) {
  try {
    const parsed = new URL(url);
    return (hostOf(url) + parsed.pathname.replace(/\/+$/, '') + parsed.search).toLowerCase();
  } catch {
    return url;
  }
}

/**
 * The category a link belongs to, from its own path. The last path segment decides first
 * ("/company/news" is news, not about); the whole path only when the last segment says nothing.
 */
export function categorize(url: string): CrawlCategory | 'other' {
  let path: string;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return 'other';
  }
  const segments = path.split('/').filter(Boolean);
  const last = segments[segments.length - 1] || '';
  for (const text of [last, path])
    for (const category of crawlCategories)
      if (categoryPatterns[category].test(text)) return category;
  return 'other';
}

/**
 * Parses a robots.txt body (RFC 9309 subset) and returns an allow predicate for URLs on that site.
 * Matches a group naming `userAgent` (default InnovistaResearchAI) first, falling back to `*`.
 * Longest matching path rule wins; ties go to Allow.
 */
/** robots.txt is read up to 512 KB. These bounds keep matching cheap. */
const maxRobotsLines = 40_000;
const maxRobotsRules = 5_000;

export function parseRobotsTxt(
  text: string,
  userAgent = 'InnovistaResearchAI',
): (url: string) => boolean {
  interface Rule {
    allow: boolean;
    pattern: string;
    length: number;
  }
  const agentToken = userAgent.toLowerCase().split('/')[0];
  const specific: Rule[] = [];
  const wildcard: Rule[] = [];

  let activeAgents: string[] = [];
  let seenRuleInGroup = false;

  // A file larger than these limits is refused whole: a rule past a limit must never be lost.
  const lines = text.split(/\r?\n/);
  if (lines.length > maxRobotsLines && lines.slice(maxRobotsLines).some(line => line.trim())) return () => false;
  for (const rawLine of lines) {
    const clean = rawLine.replace(/#.*$/, '').trim();
    if (!clean) continue;
    const colon = clean.indexOf(':');
    if (colon <= 0) continue;
    const field = clean.slice(0, colon).trim().toLowerCase();
    const value = clean.slice(colon + 1).trim();

    if (field === 'user-agent') {
      if (seenRuleInGroup) {
        activeAgents = [];
        seenRuleInGroup = false;
      }
      if (value) activeAgents.push(value.toLowerCase());
      continue;
    }

    if (field !== 'allow' && field !== 'disallow') continue;
    seenRuleInGroup = true;
    if (!activeAgents.length) continue;
    if (!value) continue;

    const rule: Rule = {
      allow: field === 'allow',
      pattern: value,
      length: value.length,
    };
    const matchesSpecific = activeAgents.some(
      (a) => a !== '*' && (agentToken.startsWith(a) || a.startsWith(agentToken)),
    );
    const matchesWildcard = activeAgents.includes('*');
    if (matchesSpecific) specific.push(rule);
    if (matchesWildcard) wildcard.push(rule);
  }
  const rules = specific.length ? specific : wildcard;
  if (rules.length > maxRobotsRules) return () => false;
  if (!rules.length) return () => true;

  const matchesRule = (target: string, pattern: string): boolean => {
    const collapsed = pattern.replace(/\*+/g, '*');
    const anchoredEnd = collapsed.endsWith('$');
    const body = anchoredEnd ? collapsed.slice(0, -1) : collapsed;
    if (!body.includes('*')) {
      return anchoredEnd ? target === body : target.startsWith(body);
    }
    const parts = body.split('*');
    let pos = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) continue;
      if (i === 0) {
        if (!target.startsWith(part)) return false;
        pos = part.length;
      } else if (anchoredEnd && i === parts.length - 1) {
        return target.length - part.length >= pos && target.endsWith(part);
      } else {
        const idx = target.indexOf(part, pos);
        if (idx < 0) return false;
        pos = idx + part.length;
      }
    }
    return anchoredEnd ? pos === target.length || body.endsWith('*') : true;
  };

  return (rawUrl: string) => {
    let target: string;
    try {
      const parsed = new URL(rawUrl);
      target = parsed.pathname + parsed.search;
    } catch {
      return false;
    }
    let best: Rule | null = null;
    for (const rule of rules) {
      if (!matchesRule(target, rule.pattern)) continue;
      if (
        !best ||
        rule.length > best.length ||
        (rule.length === best.length && rule.allow && !best.allow)
      ) {
        best = rule;
      }
    }
    return best ? best.allow : true;
  };
}

export interface ReuseStoredPagesOptions {
  terms?: RuleTerms;
  limit?: number;
  db: DB;
  projectId: number;
  leadId: number;
  /** Reuse pages from a landing verified for this saved host. */
  companySite?: boolean;
  /** Reuse stored website pages fetched within this many days (default 7). */
  maxAgeDays?: number;
  /** Measure website health from stored gzipped HTML on the home page when available. */
  measureHealth?: boolean;
  /** Keep bounded HTML and only contact-related pages for offline extraction. */
  contactOnly?: boolean;
  nowMs?: number;
}

const readAgainSince = new AsyncLocalStorage<string>();
/**
 * Everything inside `work` reads the company's website again. A page counts as stored only when it
 * was fetched during `work`, so the steps of one repair still share a single reading.
 */
export const withFreshPages = <T>(work: () => Promise<T>) =>
  readAgainSince.run(new Date().toISOString(), work);
/** The oldest fetch time a stored page may have to stand for the page as it is now. */
export function pagesSince(days: number, nowMs = Date.now()) {
  const oldest = new Date(nowMs - days * 86_400_000).toISOString();
  const asked = readAgainSince.getStore();
  return asked && asked > oldest ? asked : oldest;
}

export function loadFreshStoredPages(
  startUrl: string,
  opts: ReuseStoredPagesOptions,
  limit = crawlLimit,
  ensure: CrawlCategory[] = [],
): CrawledPage[] {
  const site = hostOf(startUrl);
  if (!site) return [];
  const maxAgeDays = opts.maxAgeDays ?? 7;
  const cutoff = pagesSince(maxAgeDays, opts.nowMs);
  const rows = opts.db
    .prepare(
      `SELECT url, title, page_kind, html_gz, text, http_status, accepted_for_host
       FROM dna_sources
       WHERE project_id = ? AND lead_id = ? AND kind = 'website'
         AND superseded_at IS NULL AND fetched_at >= ?
       ORDER BY id ASC`,
    )
    .all(opts.projectId, opts.leadId, cutoff) as Array<{
    url: string;
    title: string;
    page_kind: string;
    html_gz: Buffer | null;
    text: string;
    http_status: number | null;
    accepted_for_host: string;
  }>;
  const matching = rows.filter((row) =>
    (site === hostOf(row.url) || (opts.companySite && row.accepted_for_host === site)) &&
    row.text.trim().length > 0);
  if (!matching.length) return [];

  const startKey = pageKey(startUrl);
  const rank = (category: string) => {
    if (category === 'home') return -1;
    const index = crawlCategories.indexOf(category as CrawlCategory);
    return index < 0 ? crawlCategories.length : index;
  };
  const categorized = matching.map((row) => {
    const isHome = row.page_kind === 'home' || pageKey(row.url) === startKey;
    const category: CrawledPage['category'] = isHome
      ? 'home'
      : crawlCategories.includes(row.page_kind as CrawlCategory)
        ? (row.page_kind as CrawlCategory)
        : categorize(row.url);
    let archivedHtml: string | undefined;
    let site_links: SiteLink[] = [];
    let truncated = false;
    let health: WebsitePage['health'];
    if (row.html_gz) {
      try {
        const html = zlib.gunzipSync(row.html_gz, { maxOutputLength: DNA_MAX_HTML_BYTES }).toString('utf8');
        if (opts.contactOnly) archivedHtml = html;
        site_links = extractSiteLinks(html, row.url);
        truncated = websiteText(html).length > row.text.length;
        if (opts.measureHealth && category === 'home')
          health = siteHealthMeasurements(html, row.url, Buffer.byteLength(html), 0, row.text);
      } catch {
        // A damaged archive does not invalidate the stored text.
      }
    }
    return { row, category, site_links, truncated, health, archivedHtml };
  }).filter(({category}) => !opts.contactOnly || category === 'home' || category === 'about' || category === 'contact');
  categorized.sort((a, b) => rank(a.category) - rank(b.category));

  const homes = categorized.filter((item) => item.category === 'home');
  const rest = categorized.filter((item) => item.category !== 'home');
  const first: typeof rest = [];
  const more: typeof rest = [];
  const covered = new Set<string>();
  for (const item of rest) {
    if (item.category !== 'other' && !covered.has(item.category)) {
      covered.add(item.category);
      first.push(item);
    } else {
      more.push(item);
    }
  }
  if (opts.terms) {
    const labels = new Map<string, string>();
    for (const { site_links } of categorized)
      for (const link of site_links) labels.set(pageKey(link.url), link.text);
    const ranked = rankLinks(more.map(({ row }) => ({
      url: row.url,
      text: (labels.get(pageKey(row.url)) ?? '') + ' ' + row.title + ' ' + row.text,
    })), opts.terms);
    const positions = new Map(ranked.map((link, i) => [link.url, i]));
    more.sort((a, b) => (positions.get(a.row.url) ?? ranked.length) - (positions.get(b.row.url) ?? ranked.length));
  }
  const subPlan = [...first, ...more].slice(0, Math.max(0, limit));
  for (const category of ensure) {
    if (!subPlan.length || subPlan.some((item) => item.category === category)) continue;
    const kept = first.find((item) => item.category === category);
    if (kept) subPlan[subPlan.length - 1] = kept;
  }
  const chosen = [...homes.slice(0, 1), ...subPlan];

  const pages: CrawledPage[] = [];
  const maxPages = Math.max(1, 1 + limit);
  for (const { row, category, site_links, truncated, health, archivedHtml } of chosen) {
    if (pages.length >= maxPages) break;
    if (pages.some((known) => known.page.content === row.text)) continue;
    pages.push({
      category,
      page: {
        url: row.url,
        content: row.text,
        ...(archivedHtml ? { html: archivedHtml } : {}),
        truncated,
        site_links,
        title: row.title || undefined,
        status: row.http_status ?? undefined,
        links: [],
        contact_links: [],
        ...(health ? { health } : {}),
      },
    });
  }
  if (pages.length) pages[0].storedUrls = matching.map(row => row.url);
  return pages;
}

/**
 * The same-site pages to read after the home page, in reading order: one per category in
 * priority order, then second pages of a category, then links of no known category (a test or
 * an unusual site may offer only those). `ensure` keeps a category in the plan even past the
 * limit — research keeps a contact or team page, because that is where people are named.
 */
export function crawlPlan(
  home: Pick<WebsitePage, 'url' | 'links' | 'contact_links'>,
  options: { limit?: number; ensure?: CrawlCategory[]; isAllowed?: (url: string) => boolean } = {},
): PageRead[] {
  const limit = options.limit ?? crawlLimit;
  const site = hostOf(home.url);
  const seen = new Set([pageKey(home.url)]);
  const candidates: PageRead[] = [];
  for (const url of [...(home.links || []), ...(home.contact_links || [])]) {
    if (!url || hostOf(url) !== site || !readablePath(new URL(url))) continue;
    if (options.isAllowed && !options.isAllowed(url)) continue;
    const key = pageKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ url, category: categorize(url) });
  }
  const rank = (category: string) => {
    const index = crawlCategories.indexOf(category as CrawlCategory);
    return index < 0 ? crawlCategories.length : index;
  };
  const ordered = [...candidates].sort((a, b) => rank(a.category) - rank(b.category));
  const first: PageRead[] = [];
  const more: PageRead[] = [];
  const covered = new Set<string>();
  for (const item of ordered) {
    if (item.category !== 'other' && !covered.has(item.category)) {
      covered.add(item.category);
      first.push(item);
    } else more.push(item);
  }
  const plan = [...first, ...more].slice(0, limit);
  // A category left out can only have been cut by the limit, so it takes the last place.
  for (const category of options.ensure || []) {
    if (!plan.length || plan.some((item) => item.category === category)) continue;
    const kept = first.find((item) => item.category === category);
    if (kept) plan[plan.length - 1] = kept;
  }
  return plan;
}

export interface CrawledPage {
  page: WebsitePage;
  category: CrawlCategory | 'home' | 'other';
  /** Retained on the first page when research hands its reading to qualification. */
  storedUrls?: string[];
  failedUrls?: string[];
  attemptedUrls?: string[];
}
export interface SiteReading {
  /** Home first when available. Fresh subpages survive a failed home refresh. */
  pages: CrawledPage[];
  /** Addresses that could not be read. */
  failures: string[];
  /** What was skipped and why, in the system's own words. */
  notes: string[];
}

/** Reads a fixed list with a few requests at a time, keeping the list's order in the result. */
async function readAll<T>(items: T[], read: (item: T) => Promise<void>, serial = false) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await read(items[next++]);
  };
  if (serial) return worker();
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

/**
 * Reads a company site: the given home page (already fetched, or fetched here) and up to
 * `limit` category pages from its links. Never follows a page off the site.
 */
const transientCodes = /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)$/;

/** A dropped connection or TLS handshake, worth one retry. Refusals and HTTP errors are not. */
function transientNetworkError(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof HttpError) return false;
  const code = (error as { code?: unknown }).code ?? (error.cause as { code?: unknown } | undefined)?.code;
  return (typeof code === 'string' && transientCodes.test(code))
    || /socket disconnected|secure TLS connection|socket hang up/i.test(error.message);
}

export async function readSite(
  start: string | WebsitePage,
  fetchPage: (url: string) => Promise<WebsitePage>,
  options: {
    limit?: number;
    ensure?: CrawlCategory[];
    isAllowed?: (url: string) => boolean;
    contactOnly?: boolean;
    /** A caller with a shared site budget can keep each site to one request at a time. */
    serial?: boolean;
    /** Optional reuse of stored DNA website pages younger than 7 days (default off). */
    reuseStored?: ReuseStoredPagesOptions;
    /** Told after the home page and after each page tried. */
    onPages?: (read: number, total: number) => void;
  } = {},
): Promise<SiteReading> {
  const reading: SiteReading = { pages: [], failures: [], notes: [] };
  const startUrl = typeof start === 'string' ? start : start.url;
  if (options.reuseStored) {
    const stored = loadFreshStoredPages(
      startUrl,
      options.reuseStored,
      options.reuseStored.limit ?? options.limit ?? crawlLimit,
      options.ensure ?? [],
    );
    reading.pages.push(...stored);
    if (stored[0]?.category === 'home') return reading;
  }
  let home: WebsitePage | undefined;
  if (typeof start === 'string') {
    if (options.isAllowed && !options.isAllowed(start)) {
      reading.notes.push(start + ' is disallowed by robots.txt, so it was not read.');
      return reading;
    }
    try {
      home = await fetchPage(start);
    } catch (error) {
      // Some company hosts drop a share of TLS handshakes. One retry of the home page keeps a
      // single network blip from leaving the whole crawl empty. Refusals are not retried.
      home = transientNetworkError(error) ? await fetchPage(start).catch(() => undefined) : undefined;
    }
    if (!home) {
      reading.failures.push(start);
      if (reading.pages.length) reading.pages[0].failedUrls = reading.failures;
      return reading;
    }
  } else home = start;
  // A refreshed home may have moved. Previously loaded subpages must not cross sites.
  if (reading.pages.some(item => hostOf(item.page.url) !== hostOf(home.url))) reading.pages = [];
  const storedUrls = reading.pages[0]?.storedUrls;
  reading.pages.unshift({ page: home, category: 'home', storedUrls });
  const site = hostOf(home.url);
  if (options.isAllowed) {
    for (const url of [...(home.links || []), ...(home.contact_links || [])]) {
      if (url && hostOf(url) === site && !options.isAllowed(url)) {
        reading.notes.push(url + ' is disallowed by robots.txt, so it was not read.');
      }
    }
  }
  const stored = new Set(storedUrls?.map(pageKey));
  const plan = crawlPlan(home, {
    ...options,
    limit: Math.max(0, (options.limit ?? crawlLimit) - stored.size),
    isAllowed: url => !stored.has(pageKey(url)) && (options.isAllowed?.(url) ?? true)
      && (!options.contactOnly || ['about', 'contact'].includes(categorize(url))),
  });
  reading.pages[0].attemptedUrls = plan.map(item => item.url);
  reading.pages[0].failedUrls = reading.failures;
  const results: Array<CrawledPage | null> = plan.map(() => null);
  let tried = 1;
  options.onPages?.(tried, plan.length + 1);
  await readAll(
    plan.map((item, index) => ({ ...item, index })),
    async (item) => {
      try {
        const page = await fetchPage(item.url);
        if (hostOf(page.url) !== site) {
          reading.notes.push(item.url + ' redirected off the company site, so it was not read.');
          return;
        }
        if (options.isAllowed && !options.isAllowed(page.url)) {
          reading.notes.push(page.url + ' is disallowed by robots.txt, so it was not read.');
          return;
        }
        results[item.index] = { page, category: item.category as CrawlCategory | 'other' };
      } catch {
        reading.failures.push(item.url);
      } finally {
        options.onPages?.(++tried, plan.length + 1);
      }
    },
    options.serial,
  );
  for (const result of results) {
    if (!result) continue;
    // The same text under two addresses (a language redirect, a tracking parameter) is one page.
    if (reading.pages.some((known) => known.page.content === result.page.content &&
      (!options.contactOnly || known.page.html === result.page.html))) continue;
    reading.pages.push(result);
  }
  return reading;
}

/** What a run says it read: each page and the category it was chosen for. */
export const pagesRead = (reading: Pick<SiteReading, 'pages'>): PageRead[] =>
  reading.pages.map(({ page, category }) => ({ url: page.url, category }));

export interface UnreadLink extends SiteLink {
  reason: 'PDF' | 'failed' | 'robots' | 'no place left';
}

export class RobotsRefusal extends Error {}

const indexPage = /\b(resources|forms|downloads|documents|support|customers|partners|formulare|dokumente|service|kunden)\b/i;
const pdf = /\.pdf(?:\/|$)/i;

export function readablePath(url: URL) {
  try {
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, '');
    return !notAPage.test(path) && !pdf.test(path);
  } catch {
    return false;
  }
}

/** Two rounds only. Every attempt shares the same absolute deadline, including robots and DNS. */
export async function followRules(
  pages: CrawledPage[],
  terms: RuleTerms,
  fetchPage: (url: string, allowRedirect: (target: URL) => boolean) => Promise<WebsitePage>,
  options: { loads: number; deadline: number; failures?: string[] },
): Promise<{ pages: CrawledPage[]; unread: UnreadLink[]; attemptedUrls: string[] }> {
  const added: CrawledPage[] = [];
  const attemptedUrls: string[] = [];
  if (!pages.length || !terms.words.size) return { pages: added, unread: [], attemptedUrls };
  const site = hostOf(pages[0].page.url);
  const seen = new Set(pages.map(({ page }) => pageKey(page.url)));
  const stored = new Set(pages[0].storedUrls?.map(pageKey));
  const reasons = new Map<string, UnreadLink['reason']>();
  for (const url of pages[0].attemptedUrls ?? []) seen.add(pageKey(url));
  for (const url of options.failures ?? pages[0].failedUrls ?? []) {
    seen.delete(pageKey(url));
    reasons.set(pageKey(url), 'failed');
  }
  const links = new Map<string, SiteLink>();
  function collect(items: CrawledPage[]) {
    for (const { page } of items) {
      const extracted = page.site_links ?? (page.html ? extractSiteLinks(page.html, page.url) : []);
      for (const link of extracted) {
        const key = pageKey(link.url);
        if (links.has(key) || hostOf(link.url) !== site) continue;
        try {
          const url = checkedUrl(link.url);
          if (pdf.test(decodeURIComponent(url.pathname))) reasons.set(key, 'PDF');
          else if (!readablePath(url)) continue;
          links.set(key, link);
        } catch {
          // Do not offer unsafe URLs for manual checks either.
        }
      }
    }
  }
  let remaining = Math.min(4, options.loads);
  const availableKey = (key: string) => !seen.has(key) && !stored.has(key) && !reasons.has(key);
  const available = ({ url }: SiteLink) => availableKey(pageKey(url));
  const ranked = () => rankLinks([...links.values()], terms);
  async function visit(plan: SiteLink[]) {
    for (const link of plan) {
      const ms = options.deadline - Date.now();
      if (remaining <= 0 || ms <= 0) break;
      if (!available(link)) continue;
      remaining--;
      attemptedUrls.push(link.url);
      const hops = new Set([pageKey(link.url)]);
      const requested = new Set<string>();
      // A link that leads to a page we already have is covered, not unread.
      let covered = false;
      const alreadyRead = (key: string) => seen.has(key) || stored.has(key);
      const allowRedirect = (target: URL) => {
        const next = pageKey(target.href);
        covered ||= alreadyRead(next);
        if (!availableKey(next) || requested.has(target.href)) return false;
        requested.add(target.href);
        if (target.href !== link.url) attemptedUrls.push(target.href);
        hops.add(next);
        return true;
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const page = await Promise.race([
          fetchPage(link.url, allowRedirect),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              remaining = 0;
              reject(new Error('Deadline reached'));
            }, ms);
          }),
        ]);
        covered ||= alreadyRead(pageKey(page.url));
        if (hostOf(page.url) !== site || !readablePath(checkedUrl(page.url)) || !availableKey(pageKey(page.url)))
          throw new Error('Outside crawl');
        for (const hop of hops) seen.add(hop);
        seen.add(pageKey(page.url));
        if (![...pages, ...added].some(p => p.page.content === page.content))
          added.push({ page, category: categorize(page.url) });
      } catch (error) {
        if (covered) for (const hop of hops) seen.add(hop);
        else for (const hop of hops) reasons.set(hop, error instanceof RobotsRefusal ? 'robots' : 'failed');
      } finally {
        clearTimeout(timer);
      }
    }
  }

  collect(pages);
  const first = ranked().filter(available).slice(0, 2);
  const index = [...links.values()].find(link => available(link) && !first.includes(link) &&
    indexPage.test(link.text + ' ' + new URL(link.url).pathname));
  if (index) first.push(index);
  await visit(first);
  collect(added);
  const second = ranked().filter(available);
  const previous = added.length;
  await visit(second);
  collect(added.slice(previous));
  const promising = ranked();
  if (index && reasons.has(pageKey(index.url)) && !promising.includes(index)) promising.push(index);
  const unread = promising.filter(link => !seen.has(pageKey(link.url)))
    .map((link): UnreadLink => ({ ...link, reason: reasons.get(pageKey(link.url)) ?? 'no place left' }));
  return { pages: added, unread, attemptedUrls };
}
