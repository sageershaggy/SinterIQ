import { acceptLanding, latestReviewId, websiteIssues } from './website-moves';
import { AiUnavailable } from './ai-dispatch';
import { isProviderLimit } from './provider-retry';
import zlib from 'node:zlib';
import { evidenceText } from './visible-text';
import { contactCitationSql } from './contact-privacy';
import { hash, now, websiteKey, type DB } from './database';
import { checkedUrl, fetchWebsite, publicRequest, WebsiteHttpError, type WebsitePage } from './network';
import {
  categorize, crawlLimit, followRules, pageKey, parseRobotsTxt, readablePath, readSite,
  RobotsRefusal, type CrawledPage, type UnreadLink,
} from './crawl';
import type { RuleTerms } from './rule-search';
import { crawlCategories } from '../shared/research';
import { upsertSnapshots } from './dna-snapshots';
import { storedListData } from './import';
import {
  namePhrase,
  isGamblingOrHackedText,
  parkedLanding,
  pageNamesCompany,
  safeWebsiteUrl,
  sameSite,
  scrubPublicContacts,
  sensitiveLinkText,
  sensitivePath,
} from './enrich';
import { HttpError } from './validation';
import { isCapturedPost } from '../shared/extension-capture';
import {
  DNA_DEFAULT_MAX_SOURCES,
  DNA_DEFAULT_PAGE_LIMIT,
  DNA_DEFAULT_TOKEN_BUDGET,
  DNA_FETCH_TIMEOUT_MS,
  DNA_MAX_ACTIVE_QUESTIONS,
  DNA_MAX_HTML_BYTES,
  DNA_MAX_SOURCE_TEXT,
  isDnaExampleWebsite,
  isPersonProfileUrl,
  profileSiteInfo,
  type DnaMissingProfile,
  type DnaSourceKind,
  type DnaSourceSummary,
} from '../shared/dna';
import type { Evidence, Lead } from '../shared/types';

export interface DnaLimits {
  pageLimit: number;
  maxSources: number;
  maxSourceChars: number;
  maxHtmlBytes: number;
  maxActiveQuestions: number;
  tokenBudget: number;
}

function readIntSetting(db: DB, key: string, fallback: number, min: number, max: number): number {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key) as
    | { value: string }
    | undefined;
  if (!row) return fallback;
  const parsed = Number(row.value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

export function getDnaLimits(db: DB): DnaLimits {
  return {
    pageLimit: readIntSetting(db, 'dna_page_limit', DNA_DEFAULT_PAGE_LIMIT, 1, 50),
    maxSources: readIntSetting(db, 'dna_max_sources', DNA_DEFAULT_MAX_SOURCES, 1, 100),
    maxSourceChars: readIntSetting(db, 'dna_max_source_chars', DNA_MAX_SOURCE_TEXT, 1000, 200_000),
    maxHtmlBytes: readIntSetting(db, 'dna_max_html_bytes', DNA_MAX_HTML_BYTES, 100_000, DNA_MAX_HTML_BYTES),
    maxActiveQuestions: readIntSetting(
      db,
      'dna_max_active_questions',
      DNA_MAX_ACTIVE_QUESTIONS,
      1,
      50,
    ),
    tokenBudget: readIntSetting(db, 'dna_token_budget', DNA_DEFAULT_TOKEN_BUDGET, 2000, 500_000),
  };
}

export function isProfileSiteUrl(rawUrl: string): boolean {
  return profileSiteInfo(rawUrl) !== null;
}

export function canonicalSourceUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('internal:')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';
    return parsed.href.slice(0, 2000);
  } catch {
    return trimmed.slice(0, 2000);
  }
}

type LeadContactValues = Pick<Lead, 'contact_email' | 'contact_phone' | 'company_email' | 'company_phone' | 'company_linkedin' | 'address'>;

export interface ContactRedactList {
  literals?: string[];
  emails?: string[];
  phones?: string[];
}

export function contactRedactListForLead(
  db: DB,
  projectId: number,
  lead: Partial<LeadContactValues & { id: number }>,
): ContactRedactList {
  const emails: string[] = [];
  const phones: string[] = [];
  if (lead.contact_email?.trim()) emails.push(lead.contact_email.trim());
  if (lead.contact_phone?.trim()) phones.push(lead.contact_phone.trim());
  if (lead.company_email?.trim()) emails.push(lead.company_email.trim());
  if (lead.company_phone?.trim()) phones.push(lead.company_phone.trim());
  if (lead.id) {
    const extra = db
      .prepare(
        "SELECT email, phone FROM lead_contacts WHERE project_id = ? AND lead_id = ? AND (email <> '' OR phone <> '')",
      )
      .all(projectId, lead.id) as Array<{ email: string; phone: string }>;
    for (const c of extra) {
      if (c.email?.trim()) emails.push(c.email.trim());
      if (c.phone?.trim()) phones.push(c.phone.trim());
    }
  }
  return { emails, phones, literals: [lead.company_linkedin || '', lead.address || ''] };
}

/**
 * Strips contact emails and phone numbers from text so DNA answers and route payloads never leak
 * personal contact details. Preserves ISO dates (YYYY-MM-DD) and plain counts/amounts.
 */
export function scrubContactDetails(
  text: string,
  lead?: Partial<Pick<Lead, 'contact_email' | 'contact_phone'>> & ContactRedactList,
): string {
  let out = text;
  const emails = [
    ...(lead?.contact_email?.trim() ? [lead.contact_email.trim()] : []),
    ...(lead?.emails ?? []),
  ];
  const phones = [
    ...(lead?.contact_phone?.trim() ? [lead.contact_phone.trim()] : []),
    ...(lead?.phones ?? []),
  ];

  for (const value of [...emails, ...(lead?.literals ?? [])]) {
    if (!value) continue;
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), '[redacted]');
  }
  for (const phone of phones) {
    if (!phone) continue;
    const escaped = phone.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), '[redacted]');
    const digits = phone.replace(/\D/g, '');
    if (digits.length >= 7) {
      const flex = digits.split('').join('[\\s().-]*');
      out = out.replace(new RegExp('\\+?' + flex, 'g'), '[redacted]');
    }
  }
  return scrubPublicContacts(out);
}

/**
 * Keeps the current version and at most one superseded version per (project, lead, kind, url).
 * Older superseded rows are deleted. Safe to call after any supersede or from a nightly sweep.
 */
export function pruneSupersededDnaSources(
  db: DB,
  scope?: { projectId: number; leadId: number },
): number {
  const groups = (
    scope
      ? db
          .prepare(
            `SELECT project_id, lead_id, kind, url
             FROM dna_sources
             WHERE project_id = ? AND lead_id = ? AND superseded_at IS NOT NULL
             GROUP BY project_id, lead_id, kind, url
             HAVING COUNT(*) > 1`,
          )
          .all(scope.projectId, scope.leadId)
      : db
          .prepare(
            `SELECT project_id, lead_id, kind, url
             FROM dna_sources
             WHERE superseded_at IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = dna_sources.project_id AND p.archived_at IS NOT NULL)
             GROUP BY project_id, lead_id, kind, url
             HAVING COUNT(*) > 1`,
          )
          .all()
  ) as Array<{ project_id: number; lead_id: number; kind: string; url: string }>;

  let deleted = 0;
  const delStmt = db.prepare(
    `DELETE FROM dna_sources
     WHERE project_id = ? AND lead_id = ? AND kind = ? AND url = ?
       AND superseded_at IS NOT NULL
       AND id NOT IN (
         SELECT id FROM dna_sources
         WHERE project_id = ? AND lead_id = ? AND kind = ? AND url = ?
           AND superseded_at IS NOT NULL
         ORDER BY superseded_at DESC, id DESC
         LIMIT 1
       )`,
  );
  for (const g of groups) {
    deleted += delStmt.run(
      g.project_id,
      g.lead_id,
      g.kind,
      g.url,
      g.project_id,
      g.lead_id,
      g.kind,
      g.url,
    ).changes;
  }
  return deleted;
}

interface UpsertSourceInput {
  acceptedForHost?: string;
  projectId: number;
  leadId: number;
  kind: DnaSourceKind;
  url: string;
  title: string;
  pageKind?: string;
  htmlGz?: Buffer | null;
  contentType?: string;
  proofText?: string;
  text: string;
  httpStatus?: number | null;
  fetchedAt: string;
  capturedById?: number | null;
  maxSourceChars: number;
  keepVerdict?: boolean;
  /** A journalled reading must leave the old copy intact for undo. */
  preservePrevious?: boolean;
}

function normalizedSource(text: string, max: number) {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function upsertDnaSource(
  db: DB,
  input: UpsertSourceInput,
): { id: number; inserted: boolean; superseded: boolean } {
  const url = canonicalSourceUrl(input.url);
  const text = normalizedSource(input.text, input.maxSourceChars);
  if (!text) return { id: 0, inserted: false, superseded: false };
  const contentHash = hash(text);
  // NULL means the whole reading is usable. An empty string means none of it is.
  // evidenceText already normalizes HTML whitespace. Preserve its row
  // and list boundaries until Flow has screened each instruction.
  const visible = input.proofText?.slice(0, input.maxSourceChars) ?? text;
  const proof = visible === text ? null : visible;

  const existing = db
    .prepare(
      `SELECT id, content_hash, proof_text
       FROM dna_sources
       WHERE project_id = ? AND lead_id = ? AND kind = ? AND url = ? AND superseded_at IS NULL
       ORDER BY id DESC LIMIT 1`,
    )
    .get(input.projectId, input.leadId, input.kind, url) as
    | { id: number; content_hash: string; proof_text: string | null }
    | undefined;

  if (existing && existing.content_hash === contentHash && existing.proof_text === proof) {
    // Revalidating identical content renews the crawl cache without invalidating a verdict.
    if (input.kind === 'website') {
      db.prepare(`UPDATE dna_sources SET fetched_at=?, html_gz=?, title=?, page_kind=?, http_status=?, accepted_for_host=?, content_type=?
        WHERE project_id=? AND lead_id=? AND id=? AND fetched_at <= ?`).run(
        input.fetchedAt, input.htmlGz ?? null, input.title.trim().slice(0, 500),
        (input.pageKind || '').trim().slice(0, 80), input.httpStatus ?? null,
        input.acceptedForHost ?? '', input.contentType ?? null, input.projectId, input.leadId, existing.id, input.fetchedAt,
      );
    } else {
      // Refresh titles on older, unredacted captures and replies even when the body matches.
      const title = input.title.trim().slice(0, 500);
      db.prepare('UPDATE dna_sources SET title=? WHERE project_id=? AND lead_id=? AND id=? AND title<>?')
        .run(title, input.projectId, input.leadId, existing.id, title);
    }
    return { id: existing.id, inserted: false, superseded: false };
  }

  let superseded = false;
  if (existing) {
    db.prepare('UPDATE dna_sources SET superseded_at=? WHERE project_id=? AND lead_id=? AND id=?')
      .run(now(), input.projectId, input.leadId, existing.id);
    superseded = true;
  }

  const res = db
    .prepare(
      `INSERT INTO dna_sources
        (project_id, lead_id, kind, url, title, page_kind, html_gz, text, content_hash, http_status, fetched_at, captured_by_id, accepted_for_host, content_type, proof_text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.projectId,
      input.leadId,
      input.kind,
      url,
      input.title.trim().slice(0, 500),
      (input.pageKind || '').trim().slice(0, 80),
      input.htmlGz ?? null,
      text,
      contentHash,
      input.httpStatus ?? null,
      input.fetchedAt,
      input.capturedById ?? null,
      input.acceptedForHost ?? '',
      input.contentType ?? null,
      proof,
    );

  // The previous run is immutable. Use the existing stale gate for lists,
  // check decisions, jobs and delivery without changing the lead's stage.
  if (!input.keepVerdict && (input.kind === 'website' || input.kind === 'capture')) {
    db.prepare(`UPDATE leads SET qualified_revision=NULL, reviewed=0
      WHERE project_id=? AND id=? AND latest_run_id IS NOT NULL AND qualified_revision=revision`)
      .run(input.projectId, input.leadId);
  }
  if (superseded && !input.preservePrevious) {
    pruneSupersededDnaSources(db, { projectId: input.projectId, leadId: input.leadId });
  }
  return { id: Number(res.lastInsertRowid), inserted: true, superseded };
}

export function dnaEvidenceVersion(db: DB, projectId: number, leadId: number): number {
  return Number(db.prepare(`SELECT coalesce(max(id),0) FROM dna_sources
    WHERE project_id=? AND lead_id=? AND kind IN ('website','capture') AND superseded_at IS NULL`)
    .pluck().get(projectId, leadId));
}

export function safeUnreadLinks(links: UnreadLink[]): UnreadLink[] {
  return links.flatMap(link => {
    if (sensitivePath(new URL(link.url))) return [];
    const url = safeWebsiteUrl(link.url);
    const text = scrubContactDetails(link.text);
    // A label may itself display a URL. Check escaped ASCII even in a truncated label.
    const decoded = text.replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    return [{ ...link, url, text: sensitiveLinkText(decoded) ? '[redacted]' : text }];
  });
}

// A team capture is a clue, not proof. If the regular crawl missed the URL,
// retrieve it independently. Never elevate the editable text to website evidence.
export async function addDnaCaptures(
  db: DB,
  projectId: number,
  lead: Lead,
  evidence: Evidence[],
  pages: { url: string; category: string }[],
  options: Pick<GuardedCompanyFetchOptions, 'fetchWebsite' | 'fetchText' | 'robotsRequest'>,
  skipVerification: string[] = [],
  truncated?: Set<string>,
) {
  const captures = db.prepare(`SELECT url,title,text,fetched_at FROM dna_sources
    WHERE project_id=? AND lead_id=? AND kind='capture' AND superseded_at IS NULL
    ORDER BY id DESC LIMIT 12`).all(projectId, lead.id) as
    { url: string; title: string; text: string; fetched_at: string }[];
  if (!captures.length || !lead.website) return;
  const contacts = contactRedactListForLead(db, projectId, lead);
  const limits = getDnaLimits(db);
  const seen = new Set(pages.map((page) => page.url));
  const skipped = new Set(skipVerification.map(pageKey));
  const attempts = Math.min(2, Math.max(0, limits.pageLimit - pages.length));
  let count = 0, tried = 0;
  let guarded: GuardedCompanyFetch | undefined;
  let requestedPath = '';
  for (const row of captures) {
    let url: URL;
    try {
      url = checkedUrl(row.url);
      if (!sameCompanyHost(checkedUrl(lead.website), url)) continue;
    } catch {
      continue;
    }
    if (seen.has(url.href) || evidence.some((e) => e.kind === 'website' && e.url === url.href)) continue;
    seen.add(url.href);
    let verified: WebsitePage | undefined;
    // Never replay a query string or follow a browser action link. Do not
    // fetch a public profile, another domain or a downgrade from HTTPS.
    if (readablePath(url) && !skipped.has(pageKey(url.href)) &&
        !url.search && !url.pathname.includes('%') && url.protocol === 'https:' && !isDnaExampleWebsite(url.href) &&
        !/\/(?:logout|signout|unsubscribe|opt-out|delete|remove)(?:[/.]|$)/i.test(url.pathname) &&
        tried < attempts) {
      tried++;
      requestedPath = url.pathname.replace(/\/$/, '');
      try {
        guarded ??= await createGuardedCompanyFetch(lead.website, {
          ...options,
          allowTarget: (target) => target.protocol === 'https:' && !target.search &&
            target.pathname.replace(/\/$/, '') === requestedPath,
          maxBytes: limits.maxHtmlBytes,
          maxContentLength: Math.min(7000, limits.maxSourceChars),
          timeout: 6000,
        });
        const page = await guarded.fetchPage(url.href);
        const final = checkedUrl(page.url);
        if (final.protocol === 'https:' && !final.search && page.content.trim() &&
            (!page.status || (page.status >= 200 && page.status < 300)) &&
            !pages.some((p) => p.url === page.url)) verified = page;
      } catch {
        // An unavailable or disallowed page stays unverified.
      }
    }
    url.search = '';
    if (verified) {
      pages.push({ url: verified.url, category: categorize(verified.url) });
      const content = verified.content.slice(0, 7000);
      if (verified.truncated || content.length < verified.content.length) truncated?.add(content);
      evidence.push({
        id: 'E' + (evidence.length + 1),
        kind: 'website',
        title: 'Verified company page · ' + scrubContactDetails(new URL(safeWebsiteUrl(verified.url)).pathname, contacts),
        url: safeWebsiteUrl(verified.url),
        content,
        captured_at: now(),
      });
    } else {
      evidence.push({
        id: 'E' + (evidence.length + 1),
        kind: 'dna_capture',
        title: 'Company DNA capture (team provided) · ' + scrubContactDetails(row.title, contacts),
        url: safeWebsiteUrl(url.href),
        content: scrubContactDetails(row.text, contacts).slice(0, 5000),
        captured_at: row.fetched_at,
      });
    }
    if (++count === 3) break;
  }
}

export function sameCompanyHost(start: URL, target: URL): boolean {
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
  if (target.username || target.password) return false;
  const host = (url: URL) => url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  return host(start) === host(target) && !isProfileSiteUrl(target.href);
}

export type RobotsRequestFn = (
  url: string,
  options?: {
    robots?: boolean;
    deadline?: number;
    timeout?: number;
    maxBytes?: number;
    allowUrl?: (target: URL) => boolean;
  },
) => Promise<{ status: number; text: string }>;

/** Slow company servers often need more than five seconds for robots.txt. */
const robotsWait = 12_000;

/** A refusal also says whether the company's own host name does not exist, so it is not called blocked. */
export type RobotsPolicy = ((url: string) => boolean) & { missingHost?: boolean };

export async function fetchRobotsPolicy(
  siteUrl: string,
  fetchText?: (url: string) => Promise<string>,
  skipNetwork = false,
  requestFn: RobotsRequestFn = publicRequest,
  deadline?: number,
  deferRetries = false,
  onRobots?: (origin: string, text: string) => void,
): Promise<RobotsPolicy> {
  let robotsUrl: string;
  let robotsOrigin: URL;
  try {
    const parsed = checkedUrl(siteUrl);
    if (isProfileSiteUrl(parsed.href)) return () => false;
    robotsUrl = `${parsed.origin}/robots.txt`;
    robotsOrigin = checkedUrl(robotsUrl);
  } catch {
    return () => false;
  }
  if (!fetchText && skipNetwork) return () => true;
  deadline ??= Date.now() + robotsWait;
  let missingHost = false;
  for (let attempt = 0; attempt < 2 && Date.now() < deadline; attempt++) {
    missingHost = false;
    try {
      let body = '';
      if (fetchText) {
        body = await fetchText(robotsUrl);
      } else {
        // Each attempt, redirects and DNS included, ends in time to leave the retry its share.
        const wait = Math.max(1, Math.min(8000, Math.ceil((deadline - Date.now()) / (2 - attempt))));
        const res = await requestFn(robotsUrl, {
          robots: true,
          deadline: Math.min(deadline, Date.now() + wait),
          timeout: wait,
          maxBytes: 512 * 1024,
          allowUrl: (target) => {
            try {
              checkedUrl(target.href);
            } catch {
              return false;
            }
            // RFC 9309: the rules found at the end of a redirect apply to this host, whoever serves them.
            return sameCompanyHost(robotsOrigin, target) || !isProfileSiteUrl(target.href);
          },
        });
        if (deferRetries && (res.status >= 500 || res.status === 429 || res.status === 403 || res.status === 408))
          throw new WebsiteHttpError(res.status);
        if (res.status >= 500 || res.status === 429) continue;
        if (res.status >= 200 && res.status < 300) body = res.text;
      }
      if (Date.now() >= deadline) break;
      onRobots?.(robotsOrigin.origin, body);
      return body ? parseRobotsTxt(body) : () => true;
    } catch (error) {
      if (deferRetries) throw error;
      const failed = error as { code?: string; hostname?: string };
      missingHost = failed?.code === 'ENOTFOUND' && failed.hostname === robotsOrigin.hostname;
      if (error instanceof HttpError && error.status < 500 && error.status !== 429) break;
    }
  }
  // A network failure still refuses the whole site (RFC 9309), only its reason differs.
  if (deferRetries) throw new HttpError(504, 'Website DNS or robots request timed out.');
  return Object.assign(() => false, missingHost ? { missingHost } : {});
}

export interface GuardedCompanyFetchOptions {
  /** Remaining loads for a sparse landing page, charged to the caller's crawl. */
  fallbackLimit?: number;
  /** The audit queue owns retries and needs the original robots failure. */
  deferRetries?: boolean;
  /** Give the browser the same policy as the document, including after redirects. */
  onRobots?: (origin: string, text: string) => void;
  /** Only checks of a saved homepage can authorize changing sites. */
  landing?: (page: WebsitePage) => string | undefined;
  /** Ordinary research and qualification historically read the saved host directly. */
  skipSavedHostRobots?: boolean;
  measureHealth?: boolean;
  deadline?: number;
  allowTarget?: (target: URL) => boolean;
  fetchWebsite?: typeof fetchWebsite;
  fetchText?: (url: string) => Promise<string>;
  /** Optional publicRequest-compatible transport for robots.txt when fetchText is omitted. */
  robotsRequest?: RobotsRequestFn;
  timeout?: number;
  maxBytes?: number;
  maxContentLength?: number;
  includeHtml?: boolean;
  allowShortPage?: boolean;
}

export interface GuardedCompanyFetch {
  startUrl: URL;
  readonly websiteIssue?: string;
  isAllowed: (url: string) => boolean;
  /** Why a page that isAllowed refuses cannot be read. */
  refusal: (url: string) => string;
  allowUrl: (target: URL, deadline?: number) => Promise<boolean>;
  fetchPage: (targetUrl: string, deadline?: number, allowRedirect?: (target: URL) => boolean) => Promise<WebsitePage>;
}

/**
 * Shared DNA 1.13 safe company-site retriever:
 * - Enforces public HTTP(S) URLs (no private/loopback/metadata hosts, no profile sites).
 * - Loads robots.txt via fetchText or guarded publicRequest (even when fetchText is undefined).
 * - Every hop checks the address. DNA, discovery and new hosts also require robots permission.
 *   Only a saved homepage with a landing decision may probe another host.
 * - Re-verifies the final URL and HTML byte cap after fetch (defense in depth for custom stubs).
 */
export async function createGuardedCompanyFetch(
  rawWebsite: string,
  options: GuardedCompanyFetchOptions = {},
): Promise<GuardedCompanyFetch> {
  const trimmed = rawWebsite.trim();
  if (!trimmed || isProfileSiteUrl(trimmed)) {
    throw new HttpError(400, 'Profile sites are never fetched.');
  }
  const start = checkedUrl(trimmed);
  const isCustomFetch = Boolean(options.fetchWebsite && options.fetchWebsite !== fetchWebsite);
  type Policy = (url: string) => boolean;
  const policies = new Map<string, Policy | Promise<Policy>>();
  function policyFor(target: URL, deadline?: number) {
    if (options.skipSavedHostRobots && target.hostname === start.hostname) return () => true;
    const known = policies.get(target.origin);
    if (known) return known;
    const pending = fetchRobotsPolicy(
      target.href, options.fetchText, isCustomFetch && !options.robotsRequest, options.robotsRequest, deadline,
      options.deferRetries, options.onRobots,
    ).then(policy => {
      policies.set(target.origin, policy);
      return policy;
    });
    policies.set(target.origin, pending);
    return pending;
  }
  await policyFor(start, options.deadline);
  // The synchronous plan can skip known refusals. Every actual request awaits its own policy.
  const isAllowed = (url: string) => {
    const policy = policies.get(new URL(url).origin);
    return typeof policy === 'function' ? policy(url) : true;
  };
  const refusal = (url: string) => {
    const policy = policies.get(new URL(url).origin) as RobotsPolicy | undefined;
    return typeof policy === 'function' && policy.missingHost ? websiteIssues.unreachable : websiteIssues.robots;
  };
  let site = start;
  let websiteIssue: string | undefined;
  const allowUrl = async (target: URL, deadline = options.deadline, landing = false) => {
    try {
      checkedUrl(target.href);
    } catch {
      return false;
    }
    if (isProfileSiteUrl(target.href) || (!landing && !sameCompanyHost(site, target)) ||
      (options.allowTarget && !options.allowTarget(target))) return false;
    if (deadline !== undefined && Date.now() >= deadline) throw new Error('Deadline reached');
    const policy = await policyFor(target, deadline);
    if (deadline !== undefined && Date.now() >= deadline) throw new Error('Deadline reached');
    return policy(target.href);
  };
  const baseFetch = options.fetchWebsite ?? fetchWebsite;
  const maxBytes = options.maxBytes ?? DNA_MAX_HTML_BYTES;
  const timeout = options.timeout ?? DNA_FETCH_TIMEOUT_MS;

  const guardedFetch = async (
    targetUrl: string, deadline = options.deadline, allowRedirect?: (target: URL) => boolean,
  ): Promise<WebsitePage> => {
    const cleanTarget = targetUrl.trim();
    const checked = checkedUrl(cleanTarget);
    const landing = !!options.landing && checked.href === start.href && site === start;
    const fallbackLimit = landing ? options.fallbackLimit ?? 0 : 0;
    if (landing && websiteIssue) throw new HttpError(422, websiteIssue);
    const allowed = async (target: URL) => {
      if (!readablePath(target)) return false;
      const ok = await allowUrl(target, deadline, landing);
      if (!ok && !isAllowed(target.href)) {
        if (landing) websiteIssue = refusal(target.href);
        if (deadline !== undefined) throw new RobotsRefusal();
      }
      return ok;
    };
    if (!(await allowed(checked))) {
      throw new HttpError(400, 'Website address is outside the allowed crawl.');
    }
    const fetchTarget = baseFetch === fetchWebsite ? checked.href : cleanTarget;
    const page = await baseFetch(fetchTarget, {
      deadline,
      timeout,
      fallbackLimit,
      maxBytes,
      ...(options.maxContentLength !== undefined
        ? { maxContentLength: options.maxContentLength }
        : {}),
      ...(options.includeHtml ? { includeHtml: true } : {}),
      ...(options.allowShortPage ? { allowShortPage: true } : {}),
      onShortPage: text => {
        if (!landing) return;
        websiteIssue = parkedLanding(text) || isGamblingOrHackedText(text) ? websiteIssues.refuse : websiteIssues.short;
        if (fallbackLimit && websiteIssue === websiteIssues.refuse) throw new HttpError(422, websiteIssue);
      },
      ...(landing && options.measureHealth ? { measureHealth: true } : {}),
      allowUrl: target => (!allowRedirect || allowRedirect(target)) &&
        (fallbackLimit && target.pathname === '/sitemap.xml'
          ? allowUrl(target, deadline, landing)
          : allowed(target)),
    });
    // Re-check final URL after any redirects (also guards custom test fetch stubs).
    const finalChecked = checkedUrl(page.url);
    if (!(await allowed(finalChecked))) {
      throw new HttpError(400, 'Redirected outside the allowed company site.');
    }
    if (page.html && Buffer.byteLength(page.html, 'utf8') > maxBytes) {
      throw new HttpError(413, 'The remote response is too large.');
    }
    if (landing) {
      websiteIssue = options.landing!(page);
      if (websiteIssue) throw new HttpError(422, websiteIssue);
      site = finalChecked;
    } else if (options.landing && isGamblingOrHackedText(page.content))
      // A hacked site often keeps its home page and adds pages of its own.
      throw new HttpError(422, websiteIssues.refuse);
    return page;
  };

  return {
    get websiteIssue() { return websiteIssue; },
    startUrl: start,
    isAllowed,
    refusal,
    allowUrl,
    fetchPage: guardedFetch,
  };
}

/** The landing page is the sole cross-host probe. All linked pages stay on the accepted site. */
export function companyLanding(db: DB, lead: Lead, actor: string, onMoved: (website: string) => void,
  beforeMove?: () => void) {
  const initialReview = latestReviewId(db, lead);
  return (page: WebsitePage) => {
    if (!page.content.trim()) return websiteIssues.short;
    // A custom reader can return a page below fetchWebsite's readable minimum.
    if (page.content.trim().length < 80 && parkedLanding(page.content)) return websiteIssues.refuse;
    const result = acceptLanding(db, lead, initialReview, page, actor, beforeMove);
    if (result === 'moved') onMoved(new URL(page.url).origin);
    else if (result !== 'same') return websiteIssues[result];
  };
}

export interface CollectSourcesOptions {
  actor?: string;
  terms?: RuleTerms;
  fetchWebsite?: typeof fetchWebsite;
  fetchText?: (url: string) => Promise<string>;
  /** Optional publicRequest-compatible transport for robots.txt when fetchText is omitted. */
  robotsRequest?: RobotsRequestFn;
  /** Optional website-discovery hook when the lead has no website yet (server/enrich.ts). */
  findWebsite?: (lead: Lead) => Promise<void>;
  onPages?: (read: number, total: number) => void;
  /** The company was just checked against this website, so reading it again does not undo that. */
  keepVerdict?: boolean;
}

export interface CollectSourcesResult {
  websiteIssue?: string;
  unread: UnreadLink[];
  attemptedUrls: string[];
  failedUrls: string[];
  website_pages: number;
  internal_sources: number;
  inserted: number;
  superseded: number;
  notes: string[];
}

/** Reuse the DNA robots policy when available. Otherwise load it only for an actual candidate. */
export async function discoverCompanyPages(
  website: string,
  pages: CrawledPage[],
  terms: RuleTerms,
  limits: DnaLimits,
  options: Pick<
    GuardedCompanyFetchOptions,
    'fetchWebsite' | 'fetchText' | 'robotsRequest' | 'includeHtml'
  >,
  guarded?: GuardedCompanyFetch,
) {
  const deadline = Date.now() + 20_000;
  const stored = pages[0]?.storedUrls ?? [];
  const storedHome = pages[0]?.category === 'home' && stored.includes(pages[0].page.url);
  const used = stored.length + (storedHome ? 0 : 1) + (pages[0]?.attemptedUrls?.length ?? 0);
  const loads = Math.min(4, Math.max(0, limits.pageLimit - Math.max(used, pages.length)));
  return followRules(pages, terms, async (url, allowRedirect) => {
    guarded ??= await createGuardedCompanyFetch(website, {
      ...options, deadline, maxBytes: limits.maxHtmlBytes, maxContentLength: limits.maxSourceChars,
    });
    return guarded.fetchPage(url, deadline, allowRedirect);
  }, { loads, deadline });
}

export function sourceMetadataRedactor(db: DB, project: number, id: number) {
  const lead = db
    .prepare('SELECT id, contact_email, contact_phone, company_email, company_phone, company_linkedin, address FROM leads WHERE project_id=? AND id=?')
    .get(project, id) as Lead | undefined;
  const contacts = contactRedactListForLead(db, project, lead ?? { id });
  return <T extends { title: string; url: string }>(source: T): T => ({
    ...source,
    title: scrubContactDetails(source.title, contacts),
    url: source.url.startsWith('internal:') ? source.url : safeWebsiteUrl(source.url),
  });
}

// Also cover stale copies created before the edit/delete triggers were installed.
export function reconcileDnaNotes(db: DB, project: number, id: number) {
  const copies = db
    .prepare(
      `SELECT s.id,s.text,s.superseded_at,
    CASE WHEN s.url='internal:lead-notes' THEN l.notes ELSE c.body END original
    FROM dna_sources s JOIN leads l ON l.id=s.lead_id AND l.project_id=s.project_id
    LEFT JOIN lead_comments c ON c.project_id=s.project_id AND c.lead_id=s.lead_id AND 'internal:comment:' || c.id=s.url
    WHERE s.project_id=? AND s.lead_id=? AND s.kind='note'
      AND (s.url='internal:lead-notes' OR s.url GLOB 'internal:comment:*')`,
    )
    .all(project, id) as {
    id: number;
    text: string;
    superseded_at: string | null;
    original: string | null;
  }[];
  if (!copies.length) return;
  const lead = db
    .prepare('SELECT id, contact_email, contact_phone, company_email, company_phone, company_linkedin, address FROM leads WHERE project_id=? AND id=?')
    .get(project, id) as Lead;
  const redact = contactRedactListForLead(db, project, lead);
  const max = getDnaLimits(db).maxSourceChars;
  // The dna_note_removed trigger also invalidates answers citing the discarded copy.
  const remove = db.prepare('DELETE FROM dna_sources WHERE project_id=? AND lead_id=? AND id=?');
  for (const copy of copies) {
    if (
      copy.superseded_at !== null ||
      !copy.original?.trim() ||
      normalizedSource(scrubContactDetails(copy.original, redact), max) !== copy.text
    )
      remove.run(project, id, copy.id);
  }
}

export async function collectSources(
  db: DB,
  projectId: number,
  leadId: number,
  options: CollectSourcesOptions = {},
): Promise<CollectSourcesResult> {
  const limits = getDnaLimits(db);
  let lead = db
    .prepare('SELECT * FROM leads WHERE id = ? AND project_id = ?')
    .get(leadId, projectId) as Lead | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');

  const notes: string[] = [];

  // Company with no website: run existing "find the website" research step first if available.
  if (!lead.website.trim() && options.findWebsite) {
    try {
      await options.findWebsite(lead);
      const refreshed = db
        .prepare('SELECT * FROM leads WHERE id = ? AND project_id = ?')
        .get(leadId, projectId) as Lead | undefined;
      if (refreshed) lead = refreshed;
    } catch (error) {
      if (error instanceof AiUnavailable || isProviderLimit(error)) throw error;
      notes.push('Website discovery could not run; continuing with internal sources.');
    }
  }

  const crawledPages: CrawledPage[] = [];
  const attemptedUrls: string[] = [];
  const failedUrls: string[] = [];
  let unread: UnreadLink[] = [];
  let reused = 0;
  const rawWebsite = lead.website.trim();
  let expectedWebsite = lead.website;
  let websiteIssue: string | undefined;

  if (rawWebsite) {
    if (isDnaExampleWebsite(rawWebsite)) {
      notes.push('Example website skipped. Use the company website for website evidence.');
    } else if (isProfileSiteUrl(rawWebsite)) {
      notes.push('Profile site URL on record was not fetched. Enter the company website.');
    } else {
      let validStart: URL | null = null;
      try {
        validStart = checkedUrl(rawWebsite);
      } catch {
        notes.push('Enter a public HTTP or HTTPS website and run DNA again.');
      }

      if (validStart) {
        const guarded = await createGuardedCompanyFetch(validStart.href, {
          landing: companyLanding(db,lead,options.actor ?? 'IMT',website => { expectedWebsite = website; }),
          fetchWebsite: options.fetchWebsite,
          fetchText: options.fetchText,
          robotsRequest: options.robotsRequest,
          maxBytes: limits.maxHtmlBytes,
          maxContentLength: limits.maxSourceChars,
          includeHtml: true,
        });

        const reading = await readSite(validStart.href, guarded.fetchPage, {
          limit: options.terms ? Math.min(crawlCategories.length, limits.pageLimit - 1) : limits.pageLimit - 1,
          reuseStored: options.terms
            ? { db, projectId, leadId, companySite: true, terms: options.terms, limit: Math.min(crawlLimit + 4, limits.pageLimit - 1) }
            : undefined,
          isAllowed: guarded.isAllowed,
          onPages: options.onPages,
        });
        websiteIssue = guarded.websiteIssue ?? (!guarded.isAllowed(validStart.href) ? guarded.refusal(validStart.href) : undefined);
        notes.push(...reading.notes);
        attemptedUrls.push(validStart.href, ...(reading.pages[0]?.attemptedUrls ?? []));
        failedUrls.push(...reading.failures);
        // Never renew the age or snapshot of a page that came from the cache.
        const stored = new Set(reading.pages[0]?.storedUrls);
        for (const item of reading.pages) {
          if (stored.has(item.page.url)) reused++;
          else crawledPages.push(item);
        }
        if (options.terms) {
          // A cached home never went through guarded.fetchPage. Start discovery on
          // its accepted host, loading that origin's policy only if a link is tried.
          const home = reading.pages[0]?.page.url ?? validStart.href;
          const cachedRedirect = stored.has(home) && !sameCompanyHost(validStart, new URL(home));
          const extra = await discoverCompanyPages(home, reading.pages, options.terms, limits, { ...options, includeHtml: true },
            cachedRedirect ? undefined : guarded);
          crawledPages.push(...extra.pages);
          attemptedUrls.push(...extra.attemptedUrls);
          unread = extra.unread;
        }
      }
    }
  }

  // The company can be edited while the website is being fetched.
  const refreshed = db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(projectId,leadId) as Lead | undefined;
  if (!refreshed) throw new HttpError(404, 'Lead not found in this project.');
  if (refreshed.website !== expectedWebsite) {
    crawledPages.length = 0;
    reused = 0;
    unread = [];
    websiteIssue = websiteIssues.changed;
  }
  lead = refreshed;
  const redact = contactRedactListForLead(db, projectId, lead);

  let websitePagesStored = 0;
  let internalSourcesStored = 0;
  let inserted = 0;
  let superseded = 0;
  const stamp = now();

  db.transaction(() => {
    reconcileDnaNotes(db, projectId, leadId);
    // 1. Store website pages (raw HTML gzip + clean text) and refresh baseline sentence snapshots.
    const savedHost = websiteKey(expectedWebsite);
    const snapshotPages: CrawledPage[] = [];
    // What was read before the site was sold or hacked is no longer the company's current page.
    if (websiteIssue === websiteIssues.refuse && savedHost) {
      superseded += db
        .prepare(
          `UPDATE dna_sources SET superseded_at=?,accepted_for_host='' WHERE project_id=? AND lead_id=?
           AND kind='website' AND superseded_at IS NULL`,
        )
        .run(stamp, projectId, leadId).changes;
    }
    for (const { page, category } of crawledPages) {
      let htmlGz: Buffer | null = null;
      if (typeof page.html === 'string' && page.html.length > 0) {
        if (Buffer.byteLength(page.html, 'utf8') > limits.maxHtmlBytes) continue;
        const gz = zlib.gzipSync(Buffer.from(page.html, 'utf8'));
        if (gz.length > limits.maxHtmlBytes) continue;
        htmlGz = gz;
      }
      let fallbackTitle = page.url;
      try {
        const u = new URL(page.url);
        fallbackTitle = u.hostname + (u.pathname === '/' ? '' : u.pathname);
      } catch {
        // keep url
      }
      const res = upsertDnaSource(db, {
        projectId,
        leadId,
        kind: 'website',
        acceptedForHost: savedHost,
        url: page.url,
        title: scrubContactDetails(page.title?.trim() || fallbackTitle, redact),
        pageKind: category,
        htmlGz,
        contentType: page.contentType ?? (page.html ? 'text/html' : undefined),
        proofText: page.html ? evidenceText(page.html) :
          page.contentType && page.contentType !== 'text/plain' ? '' : undefined,
        text: page.content,
        httpStatus: page.status ?? 200,
        fetchedAt: stamp,
        maxSourceChars: limits.maxSourceChars,
        keepVerdict: options.keepVerdict,
      });
      if (res.id) {
        websitePagesStored++;
        if (res.inserted) inserted++;
        if (res.superseded) superseded++;
        snapshotPages.push({ page, category });
      }
    }
    if (snapshotPages.length) {
      // Retire the previous landing in the same transaction as its replacement. Both the
      // crawl cache and DNA can otherwise use the old pages under the unchanged saved host.
      const home = snapshotPages.find((item) => item.category === 'home');
      if (home) {
        const landing = websiteKey(home.page.url);
        const active = db
          .prepare(
            `SELECT id,url,accepted_for_host FROM dna_sources WHERE project_id=? AND lead_id=?
             AND kind='website' AND superseded_at IS NULL`,
          )
          .all(projectId, leadId) as { id: number; url: string; accepted_for_host: string }[];
        const retire = db.prepare(
          `UPDATE dna_sources SET superseded_at=?,accepted_for_host=''
           WHERE project_id=? AND lead_id=? AND id=?`,
        );
        for (const row of active) {
          const host = websiteKey(row.url);
          if (host === landing || (host !== savedHost && row.accepted_for_host !== savedHost)) continue;
          retire.run(stamp, projectId, leadId, row.id);
          superseded++;
        }
        if (superseded) pruneSupersededDnaSources(db, { projectId, leadId });
      }
      upsertSnapshots(db, projectId, leadId, snapshotPages, stamp);
    }

    const recordInternal = (
      entry: Omit<UpsertSourceInput, 'projectId' | 'leadId' | 'maxSourceChars'>,
    ) => {
      const res = upsertDnaSource(db, {
        ...entry,
        title: scrubContactDetails(entry.title, redact),
        projectId,
        leadId,
        htmlGz: null,
        httpStatus: null,
        maxSourceChars: limits.maxSourceChars,
      });
      if (res.id) {
        internalSourcesStored++;
        if (res.inserted) inserted++;
        if (res.superseded) superseded++;
      }
    };

    // 2. List data
    const listData = storedListData(lead.list_data);
    const listEntries = Object.entries(listData);
    if (listEntries.length) {
      recordInternal({
        kind: 'list',
        url: 'internal:list',
        title: 'Imported list data',
        text: scrubContactDetails(
          listEntries.map(([k, v]) => `${k}: ${v}`).join('\n'),
          redact,
        ),
        fetchedAt: lead.created_at,
      });
    }

    // 3. Lead notes and basic company profile fields (never personal contact email/phone)
    if (lead.notes.trim()) {
      recordInternal({
        kind: 'note',
        url: 'internal:lead-notes',
        title: 'Company notes',
        text: scrubContactDetails(lead.notes, redact),
        fetchedAt: lead.updated_at || lead.created_at,
      });
    }
    const profileParts = [
      lead.industry.trim() ? `Industry: ${lead.industry.trim()}` : '',
      lead.city.trim() ? `City: ${lead.city.trim()}` : '',
      lead.country.trim() ? `Country: ${lead.country.trim()}` : '',
      lead.employee_count.trim() ? `Employees: ${lead.employee_count.trim()}` : '',
    ].filter(Boolean);
    if (profileParts.length) {
      recordInternal({
        kind: 'note',
        url: 'internal:company-record',
        title: 'Company record',
        text: `Company: ${lead.name}\n` + profileParts.join('\n'),
        fetchedAt: lead.updated_at || lead.created_at,
      });
    }

    // 4. Research citations (non-contact company details only)
    const citations = db
      .prepare(
        `SELECT id, field, value, evidence, source_url, created_at
         FROM lead_research_citations
         WHERE project_id = ? AND lead_id = ? AND NOT ${contactCitationSql}
         ORDER BY id ASC`,
      )
      .all(projectId, leadId) as Array<{
      id: number;
      field: string;
      value: string;
      evidence: string;
      source_url: string;
      created_at: string;
    }>;
    for (const c of citations) {
      const text = scrubContactDetails(
        `${c.field}: ${c.value}` + (c.evidence ? ` — ${c.evidence}` : ''),
        redact,
      );
      recordInternal({
        kind: 'search',
        url: `internal:citation:${c.id}`,
        title: `Research citation (${c.field})`,
        text,
        fetchedAt: c.created_at,
      });
    }

    // 5. Web-search citations & research run findings
    const researchRuns = db
      .prepare(
        `SELECT id, summary_json, created_at
         FROM lead_research_runs
         WHERE project_id = ? AND lead_id = ?
         ORDER BY id ASC`,
      )
      .all(projectId, leadId) as Array<{ id: number; summary_json: string; created_at: string }>;
    for (const run of researchRuns) {
      try {
        const summary = JSON.parse(run.summary_json) as {
          searches?: Array<{ query?: string; results?: Array<{ url?: string; title?: string }> }>;
          facts?: Array<{ rule?: string; quote?: string; source_url?: string }>;
          opportunities?: Array<{ rule?: string; quote?: string; source_url?: string }>;
        };
        const lines: string[] = [];
        for (const opp of summary.opportunities || []) {
          if (opp.quote) lines.push(`Opportunity (${opp.rule || ''}): ${opp.quote}`);
        }
        for (const fact of summary.facts || []) {
          if (fact.quote) lines.push(`Fact (${fact.rule || ''}): ${fact.quote}`);
        }
        for (const s of summary.searches || []) {
          const hits = (s.results || [])
            .map((r) => [r.title, r.url].filter(Boolean).join(' '))
            .filter(Boolean);
          if (hits.length) lines.push(`Search "${s.query || ''}": ${hits.join('; ')}`);
        }
        if (lines.length) {
          recordInternal({
            kind: 'search',
            url: `internal:search-run:${run.id}`,
            title: 'Web search & research findings',
            text: scrubContactDetails(lines.join('\n'), redact),
            fetchedAt: run.created_at,
          });
        }
      } catch {
        // skip malformed summary_json
      }
    }

    // 6. Accepted signals
    const signals = db
      .prepare(
        `SELECT id, source, url, title, posted_at, captured_at, text
         FROM signals
         WHERE project_id = ? AND lead_id = ? AND status = 'ACCEPTED'
         ORDER BY id ASC`,
      )
      .all(projectId, leadId) as Array<{
      id: number;
      source: string;
      url: string;
      title: string;
      posted_at: string | null;
      captured_at: string;
      text: string;
    }>;
    for (const sig of signals) {
      recordInternal({
        kind: 'signal',
        url: sig.url || `internal:signal:${sig.id}`,
        title: sig.title || 'Accepted signal',
        pageKind: sig.source || '',
        text: scrubContactDetails(sig.text, redact),
        fetchedAt: sig.posted_at || sig.captured_at,
      });
    }

    // 7. Call notes
    const calls = db
      .prepare(
        `SELECT id, outcome, notes, created_at
         FROM call_logs
         WHERE project_id = ? AND lead_id = ?
         ORDER BY id ASC`,
      )
      .all(projectId, leadId) as Array<{
      id: number;
      outcome: string;
      notes: string;
      created_at: string;
    }>;
    for (const call of calls) {
      const body = call.notes.trim()
        ? `Call outcome: ${call.outcome}. Notes: ${call.notes.trim()}`
        : `Call outcome: ${call.outcome}.`;
      recordInternal({
        kind: 'call_note',
        url: `internal:call:${call.id}`,
        title: `Call (${call.outcome})`,
        text: scrubContactDetails(body, redact),
        fetchedAt: call.created_at,
      });
    }

    // 8. Incoming replies (no email headers, scrubbed for contact details)
    const replies = db
      .prepare(
        `SELECT id, subject, body, received_at, created_at
         FROM incoming_messages
         WHERE project_id = ? AND lead_id = ?
         ORDER BY id ASC`,
      )
      .all(projectId, leadId) as Array<{
      id: number;
      subject: string;
      body: string;
      received_at: string;
      created_at: string;
    }>;
    for (const msg of replies) {
      const body = [msg.subject.trim(), msg.body.trim()].filter(Boolean).join('\n');
      if (!body) continue;
      recordInternal({
        kind: 'reply',
        url: `internal:reply:${msg.id}`,
        title: msg.subject.trim() || 'Email reply',
        text: scrubContactDetails(body, redact),
        fetchedAt: msg.received_at || msg.created_at,
      });
    }

    // 9. Team comments
    const comments = db
      .prepare(
        `SELECT id, body, created_at, updated_at
         FROM lead_comments
         WHERE project_id = ? AND lead_id = ?
         ORDER BY id ASC`,
      )
      .all(projectId, leadId) as Array<{
      id: number;
      body: string;
      created_at: string;
      updated_at: string | null;
    }>;
    for (const comment of comments) {
      if (!comment.body.trim()) continue;
      recordInternal({
        kind: 'note',
        url: `internal:comment:${comment.id}`,
        title: 'Team comment',
        text: scrubContactDetails(comment.body, redact),
        fetchedAt: comment.updated_at || comment.created_at,
      });
    }
  })();

  return {
    unread,
    attemptedUrls,
    failedUrls,
    websiteIssue: websitePagesStored + reused ? undefined : websiteIssue ??
      (rawWebsite ? notes[0] ?? websiteIssues.unreachable : 'No website is saved. Add the company website and run DNA again.'),
    website_pages: websitePagesStored + reused,
    internal_sources: internalSourcesStored,
    inserted,
    superseded,
    notes,
  };
}

export function captureDnaSource(
  db: DB,
  projectId: number,
  leadId: number,
  userId: number,
  body: unknown,
): { source: DnaSourceSummary; duplicate: boolean } {
  if (!isCapturedPost(body)) {
    throw new HttpError(
      400,
      'Provide a valid URL, title, and page text (up to 20,000 characters).',
    );
  }
  const allowedKeys = new Set(['url', 'title', 'text']);
  if (Object.keys(body as unknown as Record<string, unknown>).some((k) => !allowedKeys.has(k))) {
    throw new HttpError(400, 'Unexpected field in capture request.');
  }

  const limits = getDnaLimits(db);
  const lead = db
    .prepare('SELECT id, name, website_key, contact_email, contact_phone, company_email, company_phone, company_linkedin, address FROM leads WHERE id = ? AND project_id = ?')
    .get(leadId, projectId) as
    | (LeadContactValues & { id: number; name: string | null; website_key: string | null })
    | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');
  if (isPersonProfileUrl(body.url, (u) => matchesCompanyProfile(u, lead.name ?? '', lead.website_key ?? ''))) {
    throw new HttpError(400, "Save the company's page, not a person's profile.");
  }

  const redact = contactRedactListForLead(db, projectId, lead);
  const profile = profileSiteInfo(body.url);
  const pageKind = profile ? profile.site : categorize(body.url);
  const stamp = now();
  const res = db.transaction(() =>
    upsertDnaSource(db, {
      projectId,
      leadId,
      kind: 'capture',
      url: body.url,
      title: scrubContactDetails(body.title, redact),
      pageKind,
      htmlGz: null,
      text: scrubContactDetails(body.text, redact),
      httpStatus: null,
      fetchedAt: stamp,
      capturedById: userId,
      maxSourceChars: limits.maxSourceChars,
    }),
  )();

  const row = db
    .prepare(
      `SELECT id, kind, url, title, page_kind, length(text) AS size, http_status, fetched_at, captured_by_id, superseded_at
       FROM dna_sources WHERE project_id=? AND lead_id=? AND id = ?`,
    )
    .get(projectId, leadId, res.id) as DnaSourceSummary;

  return { source: sourceMetadataRedactor(db, projectId, leadId)(row), duplicate: !res.inserted };
}

export function listDnaSources(db: DB, projectId: number, leadId: number): DnaSourceSummary[] {
  const rows = db
    .prepare(
      `SELECT id, kind, url, title, page_kind, length(text) AS size, http_status, fetched_at, captured_by_id, superseded_at
       FROM dna_sources
       WHERE project_id = ? AND lead_id = ? AND superseded_at IS NULL
       ORDER BY fetched_at DESC, id DESC`,
    )
    .all(projectId, leadId) as DnaSourceSummary[];
  return rows.map(sourceMetadataRedactor(db, projectId, leadId));
}

function extractUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/[^\s<>")'\],;]+/gi) || [];
  return matches.map((u) => u.replace(/[.)]+$/, ''));
}

function extractHtmlHrefs(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/href\s*=\s*["']((?:https?:)?\/\/[^"']+)["']/gi)) {
    const raw = m[1].replace(/&amp;/g, '&');
    out.push(raw.startsWith('//') ? 'https:' + raw : raw);
  }
  return out;
}

// Match the handle itself, never a tracking parameter, post title or the social site's host.
function matchesCompanyProfile(url: URL, name: string, domain: string) {
  const parts = url.pathname.split('/').filter(Boolean);
  const handle = /^(company|people|pages|org)$/i.test(parts[0]) ? parts[1] : parts[0];
  if (!handle) return false;
  const words = decodeURIComponent(handle).replace(/[^\p{L}\p{N}]+/gu, ' ');
  const compact = namePhrase(words).replaceAll(' ', '');
  return [name, domain.split('.')[0]].some((identity) => {
    const key = namePhrase(identity).replaceAll(' ', '');
    return key.length >= 3 && (compact === key || pageNamesCompany(identity, words));
  });
}

function suggestedProfileUrl(url: URL, site: string) {
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return '';
  if (site === 'facebook') {
    // Keep a Page ID only in a recognized Facebook path. The general URL scrubber
    // strips long digit strings as possible phone numbers. Never copy the query.
    const page = /^\/(pages|people)\/([^/]+)\/(\d+)\/?$/i.exec(url.pathname);
    if (page) {
      if (page[1].toLowerCase() === 'pages') return 'https://www.facebook.com/' + page[3];
      if (sensitiveLinkText(decodeURIComponent(page[2]))) return '';
      return 'https://www.facebook.com' + url.pathname;
    }
    if (/^\/pages(?:\/|$)/i.test(url.pathname)) return '';
    if (/^\/\d+\/?$/.test(url.pathname)) return 'https://www.facebook.com' + url.pathname;
  }
  const safe = safeWebsiteUrl(url.href);
  return safe && new URL(safe).pathname !== '/' ? safe : '';
}

function normalizeProfileKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const segments = u.pathname.toLowerCase().replace(/\/+$/, '').split('/').filter(Boolean);
    if (host.endsWith('linkedin.com') && segments[0] === 'company' && segments[1]) {
      return `linkedin.com/company/${segments[1]}`;
    }
    return host + '/' + segments.join('/');
  } catch {
    return '';
  }
}

/**
 * Finds profile links (LinkedIn, Facebook, Instagram, X, etc.) known for a company that do not
 * yet have an extension capture in dna_sources.
 */
export function missingProfilesForLead(
  db: DB,
  projectId: number,
  leadId: number,
): DnaMissingProfile[] {
  const lead = db
    .prepare(
      `SELECT id, name, name_key, website, website_key, notes, list_data, contact_phone, company_phone
       FROM leads WHERE id = ? AND project_id = ?`,
    )
    .get(leadId, projectId) as
    | {
        id: number;
        name: string;
        name_key: string;
        contact_phone: string;
        company_phone: string;
        website: string;
        website_key: string;
        notes: string;
        list_data: string;
      }
    | undefined;
  if (!lead) return [];

  const candidates: string[] = [];
  // Outgoing profile links from the company's crawled website HTML
  const siteHtmlRows = db
    .prepare(
      `SELECT url, html_gz FROM dna_sources
       WHERE project_id = ? AND lead_id = ? AND kind = 'website' AND superseded_at IS NULL AND html_gz IS NOT NULL`,
    )
    .all(projectId, leadId) as Array<{ url: string; html_gz: Buffer }>;
  for (const row of siteHtmlRows) {
    if (!lead.website_key || !sameSite(lead.website_key, row.url)) continue;
    try {
      const html = zlib.gunzipSync(row.html_gz).toString('utf8');
      candidates.push(...extractHtmlHrefs(html));
    } catch {
      // ignore corrupted gzip
    }
  }

  if (lead.website && isProfileSiteUrl(lead.website)) candidates.push(lead.website);
  candidates.push(...extractUrls(lead.notes || ''));
  for (const value of Object.values(storedListData(lead.list_data))) {
    candidates.push(...extractUrls(value));
  }

  // Contacts & Apollo index (filtered by D14 so person /in/ profiles are not nudged by default)
  const contactProfiles = db
    .prepare(
      "SELECT profile_url, phone FROM lead_contacts WHERE project_id = ? AND lead_id = ? AND (profile_url <> '' OR phone <> '')",
    )
    .all(projectId, leadId) as Array<{ profile_url: string; phone: string }>;
  const phones = new Set(
    [lead.contact_phone, lead.company_phone, ...contactProfiles.map((c) => c.phone)]
      .filter(Boolean)
      .map((phone) => phone.replace(/\D/g, '')),
  );
  for (const c of contactProfiles) if (c.profile_url) candidates.push(c.profile_url);

  if (lead.website_key || lead.name_key) {
    const apolloProfiles = db
      .prepare(
        `SELECT profile_url FROM workspace_apollo_contacts
         WHERE profile_url <> '' AND (
           (? <> '' AND website_key = ?) OR (? <> '' AND name_key = ?)
         ) LIMIT 20`,
      )
      .all(lead.website_key, lead.website_key, lead.name_key, lead.name_key) as Array<{
      profile_url: string;
    }>;
    for (const a of apolloProfiles) candidates.push(a.profile_url);
  }

  const searchStart = candidates.length;
  // Profile links from research runs / searches
  const researchRuns = db
    .prepare('SELECT summary_json FROM lead_research_runs WHERE project_id = ? AND lead_id = ?')
    .all(projectId, leadId) as Array<{ summary_json: string }>;
  for (const r of researchRuns) {
    candidates.push(...extractUrls(r.summary_json));
  }
  const searchPasses = db
    .prepare('SELECT searches_json FROM research_log_passes WHERE project_id = ? AND lead_id = ?')
    .all(projectId, leadId) as Array<{ searches_json: string }>;
  for (const p of searchPasses) {
    candidates.push(...extractUrls(p.searches_json));
  }

  // Captures already present for this lead
  const captures = db
    .prepare(
      `SELECT url, page_kind FROM dna_sources
       WHERE project_id = ? AND lead_id = ? AND kind = 'capture' AND superseded_at IS NULL`,
    )
    .all(projectId, leadId) as Array<{ url: string; page_kind: string }>;
  const capturedSites = new Set<string>();
  const capturedKeys = new Set<string>();
  for (const cap of captures) {
    const info = profileSiteInfo(cap.url);
    if (info) capturedSites.add(info.site);
    if (cap.page_kind) capturedSites.add(cap.page_kind.toLowerCase());
    const key = normalizeProfileKey(cap.url);
    if (key) capturedKeys.add(key);
  }

  const seenSites = new Set<string>();
  const missing: DnaMissingProfile[] = [];
  for (const [index, raw] of candidates.entries()) {
    const clean = canonicalSourceUrl(raw);
    const info = profileSiteInfo(clean);
    if (!info || capturedSites.has(info.site) || seenSites.has(info.site)) continue;
    // Ambiguous facebook.com/people/<name>/<id> links count only when they name the company,
    // wherever they were found (a team page can link an employee's personal profile).
    if (isPersonProfileUrl(clean, (u) => matchesCompanyProfile(u, lead.name ?? '', lead.website_key ?? ''))) continue;
    // Skip generic share/intent links like facebook.com/sharer or linkedin.com/shareArticle
    let suggestion: string;
    try {
      const url = new URL(clean);
      const pathLower = url.pathname.toLowerCase();
      if (
        pathLower === '/' ||
        pathLower === '' ||
        /^\/(sharer|share|sharearticle|intent|login|signup|home|hashtag|search)\b/.test(pathLower)
      ) {
        continue;
      }
      if (index >= searchStart && !matchesCompanyProfile(url, lead.name, lead.website_key)) continue;
      suggestion = suggestedProfileUrl(url, info.site);
      if (!suggestion) continue;
      // A numeric Page ID must never restore a known contact number.
      const pageId = info.site === 'facebook' && /\/(\d+)\/?$/.exec(suggestion)?.[1];
      if (pageId && phones.has(pageId)) continue;
    } catch {
      continue;
    }
    if (capturedKeys.has(normalizeProfileKey(suggestion))) continue;
    seenSites.add(info.site);
    missing.push({ site: info.site, label: info.label, url: suggestion });
  }
  return missing;
}

/**
 * Matches a page URL from the browser extension to an existing company in the project by website
 * domain or by a stored LinkedIn/profile company URL.
 */
export function matchLeadForDnaUrl(
  db: DB,
  projectId: number,
  rawUrl: string,
): { id: number; name: string; website: string; assigned_to: number | null } | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;

  const profile = profileSiteInfo(parsed.href);
  if (!profile) {
    const key = websiteKey(parsed.href);
    if (!key) return null;
    const bySite = db
      .prepare(
        `SELECT id, name, website, assigned_to
         FROM leads
         WHERE project_id = ? AND website_key = ?
         ORDER BY CASE WHEN archived_at IS NULL THEN 0 ELSE 1 END, id ASC
         LIMIT 1`,
      )
      .get(projectId, key) as
      | { id: number; name: string; website: string; assigned_to: number | null }
      | undefined;
    return bySite ?? null;
  }

  // Profile page (e.g. linkedin.com/company/acme): match against leads in this project.
  const targetKey = normalizeProfileKey(parsed.href);
  if (!targetKey) return null;

  // SQLite narrows it down first: a project can hold 100,000 companies. The longest plain piece of
  // the page's own name, because an accent may be written as a letter or as %C3%A9.
  const [host, ...segments] = targetKey.split('/');
  const piece = (segments.at(-1) ?? '')
    .split(/(?:%[0-9a-f]{2})+/)
    .reduce((longest, part) => (part.length > longest.length ? part : longest), '');
  const leads = db
    .prepare(
      `SELECT id, name, website, assigned_to, notes, list_data
       FROM leads
       WHERE project_id = ?
         AND instr(lower(website || ' ' || notes || ' ' || list_data), ?) > 0
       ORDER BY CASE WHEN archived_at IS NULL THEN 0 ELSE 1 END, id ASC`,
    )
    .all(projectId, piece || host) as Array<{
    id: number;
    name: string;
    website: string;
    assigned_to: number | null;
    notes: string;
    list_data: string;
  }>;

  for (const lead of leads) {
    if (lead.website && normalizeProfileKey(lead.website) === targetKey) {
      return { id: lead.id, name: lead.name, website: lead.website, assigned_to: lead.assigned_to };
    }
    const urls = [
      ...extractUrls(lead.notes || ''),
      ...Object.values(storedListData(lead.list_data)).flatMap(extractUrls),
    ];
    if (urls.some((u) => normalizeProfileKey(u) === targetKey)) {
      return { id: lead.id, name: lead.name, website: lead.website, assigned_to: lead.assigned_to };
    }
  }

  // Check existing captures / stored DNA sources in this project
  const existingSources = db
    .prepare(
      `SELECT lead_id, url FROM dna_sources
       WHERE project_id = ? AND kind = 'capture' AND superseded_at IS NULL`,
    )
    .all(projectId) as Array<{ lead_id: number; url: string }>;
  for (const s of existingSources) {
    if (normalizeProfileKey(s.url) === targetKey) {
      const lead = db
        .prepare('SELECT id, name, website, assigned_to FROM leads WHERE project_id = ? AND id = ?')
        .get(projectId, s.lead_id) as ReturnType<typeof matchLeadForDnaUrl> | undefined;
      if (lead) return lead;
    }
  }

  return null;
}
