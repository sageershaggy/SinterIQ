import crypto from 'node:crypto';
import { z } from 'zod';
import { HttpError } from './validation';
import type { CompanyDnaSections, CompanyDnaSummary, DnaFact } from '../shared/dna';
import { countWords, unfilledPlaceholders } from '../shared/first-email-guards';

/** Structural input ceilings from task 4.2 (not pending workspace defaults). */
export const VIDEO_HOSTS_MAX = 30;
export const VIDEO_HOST_MAX_LENGTH = 253;
export const VIDEO_URL_MAX_LENGTH = 500;
export const VIDEO_MAX_WEAK_FACTS = 2;
export const VIDEO_SCRIPT_GREETING_PLACEHOLDER = '{{contact_first_name|there}}';

const CONTROL_CHARS_ANY = /[\u0000-\u001F\u007F]/;
const CONTROL_CHARS_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const HOST_FORBIDDEN_CHARS = /[:/?#\\@*]/;
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DNS_TLD_PATTERN = /^(?:[a-z]{2,}|xn--[a-z0-9-]{2,})$/;
const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const RESERVED_LOCAL_TLD = /\.(?:localhost|local|internal|invalid|home\.arpa)$/i;
const ISO_DATE_PREFIX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const SCENE_TIMESTAMP_EXACT = /^(\d):([0-5]\d)$/;
const SCENE_TIMESTAMP_INLINE = /(?<!\d)\d:[0-5]\d(?!\d)/g;
const NUMERIC_TOKEN_PATTERN = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
const GENERAL_EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const GENERAL_PHONE_PATTERN =
  /(?<!\d)(?:\+\d{1,3}[\s.-]?)(?:\(?\d{1,4}\)?[\s.-]?){2,4}\d{2,5}(?!\d)|(?<!\d)(?:\(\d{2,4}\)[\s.-]?)\d{3,4}[\s.-]\d{3,4}(?!\d)|(?<!\d)\d{3}[\s.-]\d{3}[\s.-]\d{4}(?!\d)/g;

const sceneSchema = z
  .object({
    at: z.string(),
    text: z.string(),
  })
  .strict();

const scenesWrapperSchema = z
  .object({
    scenes: z.array(sceneSchema),
  })
  .strict();

export interface ParsedVideoUrl {
  url: string;
  host: string;
}

export interface VideoContactRedaction {
  name?: string;
  email?: string;
  phone?: string;
  extraNames?: readonly string[];
  extraEmails?: readonly string[];
  extraPhones?: readonly string[];
}

export interface ContactPiiLeak {
  kind: 'email' | 'phone' | 'contact_name';
  value: string;
}

export interface VerifiedVideoWeakFact {
  text: string;
  quote: string;
  source_label: string;
  source_url: string;
  date: string;
}

export interface VerifiedVideoOffer {
  name: string;
  why: string;
  source_label?: string;
  source_url?: string;
  date?: string;
}

export interface ValidatedVideoDnaEvidence {
  brand_name: string;
  company_name: string;
  company_website: string;
  weak_facts: VerifiedVideoWeakFact[];
  offer: VerifiedVideoOffer;
  facts_hash: string;
}

export interface VideoDnaEvidenceInput {
  dna?: Pick<CompanyDnaSections, 'what_is_weak' | 'what_to_offer'> | CompanyDnaSummary;
  weak_facts?: readonly DnaFact[];
  offer_facts?: readonly DnaFact[];
  offer?: { name: string; why: string };
  brand_name: string;
  company_name?: string;
  company_website?: string;
  contact?: VideoContactRedaction;
  allow_stale?: boolean;
  max_weak_facts?: number;
}

export type ExtractStoredVideoDnaResult =
  | {
      ok: true;
      evidence: ValidatedVideoDnaEvidence;
      skipped_weak_facts: number;
      skipped_offer_facts: number;
    }
  | {
      ok: false;
      errors: string[];
    };

export interface VideoScriptScene {
  at: string;
  text: string;
}

/**
 * Explicit script validation limits supplied by the caller.
 * Kept required rather than hardcoded because duration / word-count defaults are pending review.
 */
export interface VideoScriptLimits {
  minScenes: number;
  maxScenes: number;
  maxSceneChars: number;
  maxWords: number;
  maxDurationSeconds?: number;
}

export type VideoScriptProblemCode =
  | 'SCHEMA'
  | 'SCENE_COUNT'
  | 'TIMESTAMP_FORMAT'
  | 'FIRST_TIMESTAMP'
  | 'TIMESTAMP_ORDER'
  | 'DURATION'
  | 'SCENE_LENGTH'
  | 'WORD_COUNT'
  | 'INVENTED_NUMBERS'
  | 'CONTACT_PII'
  | 'PLACEHOLDER'
  | 'GREETING_PLACEHOLDER';

export interface VideoScriptProblem {
  code: VideoScriptProblemCode;
  message: string;
  sceneIndex?: number;
  offendingNumbers?: string[];
}

export interface VideoScriptValidationResult {
  ok: boolean;
  scenes: VideoScriptScene[];
  wordCount: number;
  durationSeconds: number;
  offendingNumbers: string[];
  problems: VideoScriptProblem[];
}

export type VideoScriptFactSource = Pick<
  ValidatedVideoDnaEvidence,
  'brand_name' | 'company_name' | 'company_website' | 'offer' | 'weak_facts'
>;

export interface ValidateVideoScriptOptions {
  limits: VideoScriptLimits;
  evidence?: VideoScriptFactSource;
  contact?: VideoContactRedaction;
  requireGreetingPlaceholder?: boolean;
}

// ---------------------------------------------------------------------------
// 1. Configured host list validation
// ---------------------------------------------------------------------------

/**
 * Validates and normalizes one configured video hostname.
 * Rejects schemes, paths, spaces, control characters, ports, credentials, wildcards,
 * single-label hosts, IP literals and local/internal pseudo-TLDs.
 */
export function normalizeVideoHost(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new HttpError(400, 'Each video host must be a hostname string.');
  }
  if (!raw || raw.length > VIDEO_HOST_MAX_LENGTH) {
    throw new HttpError(400, 'Enter a valid video hostname.');
  }
  if (CONTROL_CHARS_ANY.test(raw) || /\s/.test(raw)) {
    throw new HttpError(400, 'Video hostnames cannot contain spaces or control characters.');
  }
  if (HOST_FORBIDDEN_CHARS.test(raw)) {
    throw new HttpError(400, 'Enter a bare hostname without a scheme, port, credentials or path.');
  }
  if (raw.startsWith('.') || raw.endsWith('.') || raw.includes('..') || !raw.includes('.')) {
    throw new HttpError(400, 'Enter a full domain hostname such as example.com.');
  }

  let parsed: URL;
  try {
    parsed = new URL('https://' + raw);
  } catch {
    throw new HttpError(400, 'Enter a valid video hostname.');
  }

  if (
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash ||
    parsed.port ||
    parsed.username ||
    parsed.password
  ) {
    throw new HttpError(400, 'Enter a bare hostname without a scheme, port, credentials or path.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname.length > VIDEO_HOST_MAX_LENGTH ||
    hostname.startsWith('[') ||
    hostname.includes(':') ||
    IPV4_PATTERN.test(hostname) ||
    RESERVED_LOCAL_TLD.test(hostname)
  ) {
    throw new HttpError(400, 'Video host must be a public domain name.');
  }

  const labels = hostname.split('.');
  if (
    labels.length < 2 ||
    !labels.every((label) => DNS_LABEL_PATTERN.test(label)) ||
    !DNS_TLD_PATTERN.test(labels[labels.length - 1])
  ) {
    throw new HttpError(400, 'Enter a valid video hostname.');
  }

  return hostname;
}

/**
 * Validates a configured host list (at most 30 entries, normalized and deduplicated).
 * Never substitutes a hardcoded default host list.
 */
export function validateVideoHosts(rawHosts: unknown): string[] {
  if (!Array.isArray(rawHosts)) {
    throw new HttpError(400, 'Video hosts must be a list of hostnames.');
  }
  if (rawHosts.length > VIDEO_HOSTS_MAX) {
    throw new HttpError(400, `At most ${VIDEO_HOSTS_MAX} video hosts are allowed.`);
  }

  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const entry of rawHosts) {
    const host = normalizeVideoHost(entry);
    if (!seen.has(host)) {
      seen.add(host);
      normalized.push(host);
    }
  }
  return normalized;
}

/**
 * Parses a stored JSON host list setting (e.g. `video_hosts`) with no hardcoded fallback list.
 * Empty/null/undefined input returns `[]` so callers fail closed until hosts are configured.
 */
export function parseConfiguredVideoHosts(rawJson: string | null | undefined): string[] {
  if (rawJson == null || rawJson.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new HttpError(400, 'Configured video hosts must be valid JSON.');
  }
  return validateVideoHosts(parsed);
}

// ---------------------------------------------------------------------------
// 2. Video URL validation (pure, never fetched)
// ---------------------------------------------------------------------------

/**
 * Validates a pasted video link against an explicit configured host list.
 * Pure string/URL validation only: the URL is never fetched and no default hosts are assumed.
 */
export function parseVideoUrl(raw: string, hosts: readonly string[]): ParsedVideoUrl {
  const allowedHosts = validateVideoHosts(hosts);
  if (allowedHosts.length === 0) {
    throw new HttpError(400, 'No allowed video hosts are configured.');
  }

  if (typeof raw !== 'string') {
    throw new HttpError(400, 'Enter a valid https:// video link.');
  }
  if (CONTROL_CHARS_ANY.test(raw)) {
    throw new HttpError(400, 'Video link cannot contain control characters.');
  }

  const trimmed = raw.replace(/^ +| +$/g, '');
  if (!trimmed) {
    throw new HttpError(400, 'Enter a valid https:// video link.');
  }
  if (trimmed.length > VIDEO_URL_MAX_LENGTH) {
    throw new HttpError(
      400,
      `Video link must be ${VIDEO_URL_MAX_LENGTH} characters or fewer.`,
    );
  }
  if (/\s/.test(trimmed)) {
    throw new HttpError(400, 'Video link cannot contain spaces.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, 'Enter a valid https:// video link.');
  }

  if (parsed.protocol !== 'https:') {
    throw new HttpError(400, 'Video link must use https://.');
  }

  // Reject malformed multi-slash authorities (e.g. https:///loom.com) and credentials / empty userinfo (@).
  if (!/^https:\/\/[^/\\]/i.test(trimmed)) {
    throw new HttpError(400, 'Enter a valid https:// video link.');
  }
  const afterScheme = trimmed.slice('https://'.length);
  const authority = afterScheme.split(/[/?#\\]/, 1)[0] ?? '';
  if (parsed.username || parsed.password || authority.includes('@')) {
    throw new HttpError(400, 'Video link cannot contain a username or password.');
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    throw new HttpError(400, 'Video link cannot use a custom port.');
  }

  const hostname = parsed.hostname.toLowerCase();
  let matchedHost = '';
  for (const host of allowedHosts) {
    if (hostname === host || hostname.endsWith('.' + host)) {
      if (host.length > matchedHost.length) matchedHost = host;
    }
  }
  if (!matchedHost) {
    throw new HttpError(400, 'Video link host is not on the allowed list.');
  }

  parsed.hash = '';
  const url = parsed.href;
  if (url.length > VIDEO_URL_MAX_LENGTH) {
    throw new HttpError(
      400,
      `Video link must be ${VIDEO_URL_MAX_LENGTH} characters or fewer.`,
    );
  }

  return { url, host: matchedHost };
}

// ---------------------------------------------------------------------------
// 3. Contact PII & company-email leak detection
// ---------------------------------------------------------------------------

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    if (value) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return;
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStrings(entry, out);
    }
  }
}

function tokenizeWords(values: readonly string[]): Set<string> {
  const tokens = new Set<string>();
  for (const value of values) {
    for (const m of value.matchAll(/[\p{L}\p{N}]{2,}/gu)) {
      tokens.add(m[0].toLowerCase());
    }
  }
  return tokens;
}

/**
 * Inspects any string or structured payload for contact PII or company email addresses:
 * - any email address (contact or generic company email)
 * - phone numbers (preserving ISO dates YYYY-MM-DD and normal counts/amounts)
 * - explicit contact email, phone (including digit-sequence variants) and contact name
 */
export function findContactPiiLeaks(
  input: unknown,
  contact?: VideoContactRedaction,
  options?: { ignoreNameTokens?: readonly string[] },
): ContactPiiLeak[] {
  const strings: string[] = [];
  collectStrings(input, strings);
  if (strings.length === 0) return [];

  const leaks: ContactPiiLeak[] = [];
  const seen = new Set<string>();
  const addLeak = (kind: ContactPiiLeak['kind'], value: string) => {
    const clean = value.trim();
    if (!clean) return;
    const key = `${kind}:${clean.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      leaks.push({ kind, value: clean });
    }
  };

  const explicitEmails = [
    ...(contact?.email?.trim() ? [contact.email.trim()] : []),
    ...(contact?.extraEmails ?? []).map((e) => e.trim()).filter(Boolean),
  ];
  const explicitPhones = [
    ...(contact?.phone?.trim() ? [contact.phone.trim()] : []),
    ...(contact?.extraPhones ?? []).map((p) => p.trim()).filter(Boolean),
  ];
  const explicitNames = [
    ...(contact?.name?.trim() ? [contact.name.trim()] : []),
    ...(contact?.extraNames ?? []).map((n) => n.trim()).filter(Boolean),
  ];

  const ignoredTokens = tokenizeWords(options?.ignoreNameTokens ?? []);

  for (const text of strings) {
    // 1. General email addresses (covers contact and company emails alike).
    for (const m of text.matchAll(GENERAL_EMAIL_PATTERN)) {
      addLeak('email', m[0]);
    }
    // 2. Explicit emails (in case an unusual address format bypassed the general pattern).
    const lower = text.toLowerCase();
    for (const email of explicitEmails) {
      if (lower.includes(email.toLowerCase())) addLeak('email', email);
    }

    // 3. General phone patterns, preserving ISO dates YYYY-MM-DD.
    for (const m of text.matchAll(GENERAL_PHONE_PATTERN)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(m[0])) addLeak('phone', m[0]);
    }
    // 4. Explicit phone numbers (raw substring or flexible digit sequence for >= 7 digits).
    for (const phone of explicitPhones) {
      if (lower.includes(phone.toLowerCase())) addLeak('phone', phone);
      const digits = phone.replace(/\D/g, '');
      if (digits.length >= 7) {
        const flex = digits.split('').join('[\\s().-]*');
        const re = new RegExp(`(?<!\\d)\\+?${flex}(?!\\d)`);
        if (re.test(text)) addLeak('phone', phone);
      }
    }

    // 5. Explicit contact names (full normalized name and distinct name parts >= 3 chars).
    for (const rawName of explicitNames) {
      const normalizedName = rawName.replace(/\s+/g, ' ').trim();
      if (!normalizedName) continue;
      const fullPattern = new RegExp(
        `(?<![\\p{L}\\p{N}])${normalizedName
          .split(' ')
          .map(escapeRegExp)
          .join('\\s+')}(?![\\p{L}\\p{N}])`,
        'iu',
      );
      if (fullPattern.test(text)) addLeak('contact_name', normalizedName);

      const parts = normalizedName.split(' ').filter((part) => part.length >= 3);
      for (const part of parts) {
        if (ignoredTokens.has(part.toLowerCase())) continue;
        const partPattern = new RegExp(
          `(?<![\\p{L}\\p{N}])${escapeRegExp(part)}(?![\\p{L}\\p{N}])`,
          'iu',
        );
        if (partPattern.test(text)) addLeak('contact_name', part);
      }
    }
  }

  return leaks;
}

// ---------------------------------------------------------------------------
// 4. Stored DNA evidence validation & deterministic hashing
// ---------------------------------------------------------------------------

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || !ISO_DATE_PREFIX.test(trimmed)) return false;
  return !Number.isNaN(Date.parse(trimmed));
}

function normalizeOptionalPublicHttpUrl(value: unknown): string | null {
  if (value == null) return '';
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (
    trimmed.length > 2000 ||
    CONTROL_CHARS_ANY.test(trimmed) ||
    /\s/.test(trimmed) ||
    !/^https?:\/\/[^/\\]/i.test(trimmed)
  ) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const afterScheme = trimmed.slice(parsed.protocol.length + 2);
    const authority = afterScheme.split(/[/?#\\]/, 1)[0] ?? '';
    if (parsed.username || parsed.password || authority.includes('@')) return null;
    parsed.hash = '';
    return parsed.href;
  } catch {
    return null;
  }
}

function cleanSingleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function isSpeakToContactFact(text: string): boolean {
  return /^speak\s+to\s+/i.test(text.trim());
}

function parseOfferFromDnaFact(fact: DnaFact): { name: string; why: string } | null {
  const text = cleanSingleLine(fact.text);
  if (!text || isSpeakToContactFact(text)) return null;

  // Format emitted by server/company-dna.ts for service fits:
  // "<Category> (Good fit) — <reason>" or "<Category> (Possible fit) — <reason>"
  const serviceFitMatch = text.match(/^(.+?)\s+\((?:Good|Possible)\s+fit\)\s*(?:[—–-]\s*(.+))?$/i);
  if (serviceFitMatch) {
    const name = cleanSingleLine(serviceFitMatch[1]);
    const why = cleanSingleLine(serviceFitMatch[2] || fact.quote || '');
    if (name && why) return { name, why };
  }

  // Fallback for "<Offer name>: <why>" or "<Offer name> — <why>" stored offer facts.
  const splitMatch = text.match(/^([^:—–]{2,120})(?::\s+|\s+[—–]\s+)(.+)$/);
  if (splitMatch) {
    const name = cleanSingleLine(splitMatch[1]);
    const why = cleanSingleLine(splitMatch[2]);
    if (name && why) return { name, why };
  }

  return null;
}

/**
 * Computes the deterministic SHA-256 hash (`script_facts_hash`) of validated video DNA facts.
 */
export function hashVideoDnaEvidence(
  evidence: Omit<ValidatedVideoDnaEvidence, 'facts_hash'>,
): string {
  const canonical = {
    brand_name: evidence.brand_name,
    company_name: evidence.company_name,
    company_website: evidence.company_website,
    offer: {
      name: evidence.offer.name,
      why: evidence.offer.why,
    },
    weak_facts: evidence.weak_facts.map((fact) => ({
      text: fact.text,
      quote: fact.quote,
      source_label: fact.source_label,
      source_url: fact.source_url,
      date: fact.date,
    })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function extractSectionsFromInput(
  dna: VideoDnaEvidenceInput['dna'],
): Pick<CompanyDnaSections, 'what_is_weak' | 'what_to_offer'> | undefined {
  if (!dna) return undefined;
  if ('facts' in dna && dna.facts) return dna.facts;
  return dna as Pick<CompanyDnaSections, 'what_is_weak' | 'what_to_offer'>;
}

/**
 * Pure validator/extractor for stored Company DNA evidence used to draft a video script.
 * - Selects up to the first two verified `what_is_weak` facts that carry a quote, source label and ISO date.
 * - Validates or extracts the offer (`name` and `why`), ignoring `"Speak to ..."` contact facts.
 * - Rejects or skips any personal contact details (name, email, phone) and generic company emails.
 * - Produces a deterministic SHA-256 `facts_hash`.
 */
export function extractStoredVideoDnaEvidence(
  input: VideoDnaEvidenceInput,
): ExtractStoredVideoDnaResult {
  const errors: string[] = [];

  const maxWeakFacts = input.max_weak_facts ?? VIDEO_MAX_WEAK_FACTS;
  if (!Number.isInteger(maxWeakFacts) || maxWeakFacts < 1 || maxWeakFacts > VIDEO_MAX_WEAK_FACTS) {
    return { ok: false, errors: [`Choose between 1 and ${VIDEO_MAX_WEAK_FACTS} weak facts.`] };
  }

  const brandName =
    typeof input.brand_name === 'string' && !CONTROL_CHARS_ANY.test(input.brand_name)
      ? cleanSingleLine(input.brand_name)
      : '';
  if (!brandName || brandName.length > 120) {
    errors.push('A valid brand name is required.');
  }

  const rawCompanyName = input.company_name ?? '';
  if (typeof rawCompanyName !== 'string' || CONTROL_CHARS_ANY.test(rawCompanyName)) {
    errors.push('Company name contains invalid characters.');
  }
  const companyName =
    typeof rawCompanyName === 'string' ? cleanSingleLine(rawCompanyName) : '';
  if (companyName.length > 200) {
    errors.push('Company name must be 200 characters or fewer.');
  }

  const normalizedWebsite = normalizeOptionalPublicHttpUrl(input.company_website);
  if (normalizedWebsite === null) {
    errors.push('Company website must be a valid http:// or https:// URL without credentials.');
  }
  const companyWebsite = (normalizedWebsite ?? '').replace(/\/$/, '');

  const ignoreNameTokens = [brandName, companyName].filter(Boolean);

  if (
    brandName &&
    findContactPiiLeaks(brandName, input.contact, { ignoreNameTokens }).length > 0
  ) {
    errors.push('Brand name cannot contain contact details or email addresses.');
  }
  if (
    companyName &&
    findContactPiiLeaks(companyName, input.contact, { ignoreNameTokens }).length > 0
  ) {
    errors.push('Company name cannot contain contact details or email addresses.');
  }
  if (
    companyWebsite &&
    findContactPiiLeaks(companyWebsite, input.contact, { ignoreNameTokens }).length > 0
  ) {
    errors.push('Company website cannot contain contact details or email addresses.');
  }

  const sections = extractSectionsFromInput(input.dna);
  const weakCandidates = input.weak_facts ?? sections?.what_is_weak ?? [];
  const offerCandidates = input.offer_facts ?? sections?.what_to_offer ?? [];
  const allowStale = input.allow_stale === true;

  const weakFacts: VerifiedVideoWeakFact[] = [];
  let skippedWeak = 0;

  for (const candidate of weakCandidates) {
    if (weakFacts.length >= maxWeakFacts) break;
    if (!candidate || typeof candidate !== 'object') {
      skippedWeak++;
      continue;
    }
    if (candidate.stale && !allowStale) {
      skippedWeak++;
      continue;
    }
    if (
      typeof candidate.text !== 'string' ||
      typeof candidate.quote !== 'string' ||
      typeof candidate.source_label !== 'string' ||
      CONTROL_CHARS_TEXT.test(candidate.text) ||
      CONTROL_CHARS_TEXT.test(candidate.quote) ||
      CONTROL_CHARS_ANY.test(candidate.source_label)
    ) {
      skippedWeak++;
      continue;
    }
    const text = cleanSingleLine(candidate.text);
    const quote = cleanSingleLine(candidate.quote);
    const sourceLabel = cleanSingleLine(candidate.source_label);
    const sourceUrl = normalizeOptionalPublicHttpUrl(candidate.source_url);
    if (!text || !quote || !sourceLabel || !isValidIsoDate(candidate.date) || sourceUrl === null) {
      skippedWeak++;
      continue;
    }
    if (
      findContactPiiLeaks([text, quote, sourceLabel, sourceUrl], input.contact, {
        ignoreNameTokens,
      }).length > 0
    ) {
      skippedWeak++;
      continue;
    }
    weakFacts.push({
      text,
      quote,
      source_label: sourceLabel,
      source_url: sourceUrl,
      date: candidate.date.trim(),
    });
  }

  if (weakFacts.length === 0) {
    errors.push('At least one verified "What is weak" DNA fact with a quote is required.');
  }

  let offer: VerifiedVideoOffer | null = null;
  let skippedOffer = 0;

  if (input.offer) {
    const rawName = input.offer.name;
    const rawWhy = input.offer.why;
    if (
      typeof rawName !== 'string' ||
      typeof rawWhy !== 'string' ||
      CONTROL_CHARS_ANY.test(rawName) ||
      CONTROL_CHARS_TEXT.test(rawWhy)
    ) {
      errors.push('Offer name and reason must be plain text.');
    } else {
      const name = cleanSingleLine(rawName);
      const why = cleanSingleLine(rawWhy);
      if (!name || name.length > 200 || !why || why.length > 1000) {
        errors.push('Offer name and reason are required.');
      } else if (
        findContactPiiLeaks([name, why], input.contact, { ignoreNameTokens }).length > 0
      ) {
        errors.push('Offer details cannot contain contact details or email addresses.');
      } else {
        offer = { name, why };
      }
    }
  } else {
    for (const candidate of offerCandidates) {
      if (!candidate || typeof candidate !== 'object') {
        skippedOffer++;
        continue;
      }
      if (candidate.stale && !allowStale) {
        skippedOffer++;
        continue;
      }
      if (
        typeof candidate.text !== 'string' ||
        typeof candidate.source_label !== 'string' ||
        CONTROL_CHARS_TEXT.test(candidate.text) ||
        CONTROL_CHARS_ANY.test(candidate.source_label)
      ) {
        skippedOffer++;
        continue;
      }
      if (isSpeakToContactFact(candidate.text)) {
        skippedOffer++;
        continue;
      }
      const sourceLabel = cleanSingleLine(candidate.source_label);
      const sourceUrl = normalizeOptionalPublicHttpUrl(candidate.source_url);
      if (!sourceLabel || !isValidIsoDate(candidate.date) || sourceUrl === null) {
        skippedOffer++;
        continue;
      }
      const parsedOffer = parseOfferFromDnaFact(candidate);
      if (!parsedOffer) {
        skippedOffer++;
        continue;
      }
      if (
        findContactPiiLeaks(
          [parsedOffer.name, parsedOffer.why, sourceLabel, sourceUrl],
          input.contact,
          { ignoreNameTokens },
        ).length > 0
      ) {
        skippedOffer++;
        continue;
      }
      offer = {
        name: parsedOffer.name,
        why: parsedOffer.why,
        source_label: sourceLabel,
        source_url: sourceUrl,
        date: candidate.date.trim(),
      };
      break;
    }
    if (!offer) {
      errors.push('A verified offer with a name and reason is required from stored DNA.');
    }
  }

  if (errors.length > 0 || !offer) {
    return { ok: false, errors };
  }

  const baseEvidence: Omit<ValidatedVideoDnaEvidence, 'facts_hash'> = {
    brand_name: brandName,
    company_name: companyName,
    company_website: companyWebsite,
    weak_facts: weakFacts,
    offer,
  };

  if (findContactPiiLeaks(baseEvidence, input.contact, { ignoreNameTokens }).length > 0) {
    return {
      ok: false,
      errors: ['Validated DNA evidence still contains contact details or email addresses.'],
    };
  }

  return {
    ok: true,
    evidence: {
      ...baseEvidence,
      facts_hash: hashVideoDnaEvidence(baseEvidence),
    },
    skipped_weak_facts: skippedWeak,
    skipped_offer_facts: skippedOffer,
  };
}

/**
 * Throwing convenience wrapper around `extractStoredVideoDnaEvidence`.
 */
export function validateStoredVideoDnaEvidence(
  input: VideoDnaEvidenceInput,
): ValidatedVideoDnaEvidence {
  const result = extractStoredVideoDnaEvidence(input);
  if (!result.ok) {
    throw new HttpError(400, result.errors[0] || 'Stored DNA evidence is incomplete.');
  }
  return result.evidence;
}

// ---------------------------------------------------------------------------
// 5. Video script validation & invented-number grounding
// ---------------------------------------------------------------------------

/**
 * Parses a scene timestamp in `m:ss` format (`0:00`..`9:59`) into whole seconds, or `null`.
 */
export function parseSceneTimestampSeconds(at: string): number | null {
  if (typeof at !== 'string') return null;
  const match = at.match(SCENE_TIMESTAMP_EXACT);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Counts words across all script scenes, excluding timestamps.
 * Merge tags such as `{{contact_first_name|there}}` count as one word.
 */
export function countVideoScriptWords<T extends Pick<VideoScriptScene, 'text'>>(scenes: readonly T[]): number {
  let total = 0;
  for (const scene of scenes) {
    total += countWords(scene.text);
  }
  return total;
}

function extractNumericTokens(text: string, stripTimestamps: boolean): string[] {
  const cleaned = stripTimestamps ? text.replace(SCENE_TIMESTAMP_INLINE, ' ') : text;
  const tokens: string[] = [];
  for (const m of cleaned.matchAll(NUMERIC_TOKEN_PATTERN)) {
    tokens.push(m[0].replace(/,/g, ''));
  }
  return tokens;
}

/** Only these fields from validated DNA belong in a script prompt. */
export function videoScriptFacts(evidence: VideoScriptFactSource) {
  return {
    brand_name: evidence.brand_name,
    weak_facts: evidence.weak_facts.map(({ text, quote }) => ({ text, quote })),
    offer: { name: evidence.offer.name, why: evidence.offer.why },
  };
}

/**
 * Collects the normalized numeric tokens present in the human-facing supplied DNA facts.
 * Metadata timestamps (`date`) and `source_url` / `source_label` are deliberately excluded so
 * dates or URL IDs cannot legitimize invented numbers in a drafted script.
 */
export function extractFactNumbers(evidence: VideoScriptFactSource): Set<string> {
  const allowed = new Set<string>();
  const factStrings: string[] = [];
  collectStrings(videoScriptFacts(evidence), factStrings);
  for (const value of factStrings) {
    if (!value) continue;
    for (const token of extractNumericTokens(value, false)) {
      allowed.add(token);
    }
  }
  return allowed;
}

/**
 * Finds numeric tokens in script scenes that do not appear in the supplied DNA facts
 * and are not valid `m:ss` timestamps. Returned deduplicated in order of first appearance.
 */
export function findInventedNumbers(
  scenes: readonly Pick<VideoScriptScene, 'text'>[],
  evidence: VideoScriptFactSource,
): string[] {
  const allowed = extractFactNumbers(evidence);
  const offending: string[] = [];
  const seen = new Set<string>();

  for (const scene of scenes) {
    for (const token of extractNumericTokens(scene.text, true)) {
      if (!allowed.has(token) && !seen.has(token)) {
        seen.add(token);
        offending.push(token);
      }
    }
  }
  return offending;
}

function assertValidLimits(limits: VideoScriptLimits): void {
  if (
    !limits ||
    !Number.isInteger(limits.minScenes) ||
    limits.minScenes < 1 ||
    !Number.isInteger(limits.maxScenes) ||
    limits.maxScenes < limits.minScenes ||
    !Number.isInteger(limits.maxSceneChars) ||
    limits.maxSceneChars < 1 ||
    !Number.isInteger(limits.maxWords) ||
    limits.maxWords < 1 ||
    (limits.maxDurationSeconds !== undefined &&
      (!Number.isInteger(limits.maxDurationSeconds) || limits.maxDurationSeconds < 0))
  ) {
    throw new HttpError(400, 'Invalid video script validation limits.');
  }
}

function findScriptPlaceholders(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    if (!seen.has(value)) {
      seen.add(value);
      found.push(value);
    }
  };

  for (const ph of unfilledPlaceholders(text, { allowMergeTags: true })) {
    add(ph);
  }
  for (const m of text.matchAll(/\{\{([^{}\r\n]*)\}\}/g)) {
    if (m[0] !== VIDEO_SCRIPT_GREETING_PLACEHOLDER) {
      add(m[0]);
    }
  }
  const withoutAllowedMerge = text.split(VIDEO_SCRIPT_GREETING_PLACEHOLDER).join('');
  if (withoutAllowedMerge.includes('{{') || withoutAllowedMerge.includes('}}')) {
    add('{{...}}');
  }
  return found;
}

/**
 * Validates a video script (either `{ scenes: [...] }` from an AI response or a bare scene array
 * from a manual edit) against explicit caller-supplied limits, optional stored DNA facts
 * (for invented-number checks), and contact PII / placeholder rules.
 */
export function validateVideoScript(
  input: unknown,
  options: ValidateVideoScriptOptions,
): VideoScriptValidationResult {
  assertValidLimits(options.limits);

  const parsedInput = Array.isArray(input)
    ? z.array(sceneSchema).safeParse(input)
    : scenesWrapperSchema.safeParse(input);

  if (!parsedInput.success) {
    return {
      ok: false,
      scenes: [],
      wordCount: 0,
      durationSeconds: 0,
      offendingNumbers: [],
      problems: [{ code: 'SCHEMA', message: 'Script must be a list of { at, text } scenes.' }],
    };
  }

  const rawScenes = Array.isArray(parsedInput.data)
    ? parsedInput.data
    : parsedInput.data.scenes;

  const { limits } = options;
  const problems: VideoScriptProblem[] = [];

  if (rawScenes.length < limits.minScenes || rawScenes.length > limits.maxScenes) {
    problems.push({
      code: 'SCENE_COUNT',
      message: `Script must have between ${limits.minScenes} and ${limits.maxScenes} scenes.`,
    });
  }

  const ignoreNameTokens = options.evidence
    ? [options.evidence.brand_name, options.evidence.company_name].filter(Boolean)
    : [];

  const normalizedScenes: VideoScriptScene[] = [];
  let prevSeconds = -1;
  let durationSeconds = 0;

  for (let i = 0; i < rawScenes.length; i++) {
    const raw = rawScenes[i];
    const trimmedText = raw.text.trim();
    normalizedScenes.push({ at: raw.at, text: trimmedText });

    if (CONTROL_CHARS_TEXT.test(raw.text)) {
      problems.push({
        code: 'SCENE_LENGTH',
        sceneIndex: i,
        message: `Scene ${i + 1} contains invalid control characters.`,
      });
    } else if (!trimmedText || trimmedText.length > limits.maxSceneChars) {
      problems.push({
        code: 'SCENE_LENGTH',
        sceneIndex: i,
        message: `Scene ${i + 1} text must be 1 to ${limits.maxSceneChars} characters.`,
      });
    }

    const seconds = parseSceneTimestampSeconds(raw.at);
    if (seconds === null) {
      problems.push({
        code: 'TIMESTAMP_FORMAT',
        sceneIndex: i,
        message: `Scene ${i + 1} timestamp must use m:ss format with valid seconds.`,
      });
    } else {
      if (i === 0 && seconds !== 0) {
        problems.push({
          code: 'FIRST_TIMESTAMP',
          sceneIndex: 0,
          message: 'The first scene must start at 0:00.',
        });
      } else if (i > 0 && prevSeconds >= 0 && seconds <= prevSeconds) {
        problems.push({
          code: 'TIMESTAMP_ORDER',
          sceneIndex: i,
          message: `Scene ${i + 1} timestamp must be later than scene ${i}.`,
        });
      }
      if (limits.maxDurationSeconds !== undefined && seconds > limits.maxDurationSeconds) {
        problems.push({
          code: 'DURATION',
          sceneIndex: i,
          message: `Scene ${i + 1} timestamp exceeds the ${limits.maxDurationSeconds}-second limit.`,
        });
      }
      prevSeconds = seconds;
      if (seconds > durationSeconds) durationSeconds = seconds;
    }

    const placeholders = findScriptPlaceholders(trimmedText);
    if (placeholders.length > 0) {
      problems.push({
        code: 'PLACEHOLDER',
        sceneIndex: i,
        message: `Scene ${i + 1} contains an unfilled placeholder (${placeholders[0]}).`,
      });
    }

    const leaks = findContactPiiLeaks(trimmedText, options.contact, { ignoreNameTokens });
    if (leaks.length > 0) {
      problems.push({
        code: 'CONTACT_PII',
        sceneIndex: i,
        message: `Scene ${i + 1} cannot contain contact details or email addresses.`,
      });
    }
  }

  const wordCount = countVideoScriptWords(normalizedScenes);
  if (wordCount > limits.maxWords) {
    problems.push({
      code: 'WORD_COUNT',
      message: `Script must be at most ${limits.maxWords} words. This one is ${wordCount}.`,
    });
  }

  if (
    options.requireGreetingPlaceholder &&
    normalizedScenes.length > 0 &&
    !normalizedScenes[0].text.includes(VIDEO_SCRIPT_GREETING_PLACEHOLDER)
  ) {
    problems.push({
      code: 'GREETING_PLACEHOLDER',
      sceneIndex: 0,
      message: `The opening scene must keep ${VIDEO_SCRIPT_GREETING_PLACEHOLDER} unresolved.`,
    });
  }

  let offendingNumbers: string[] = [];
  if (options.evidence) {
    offendingNumbers = findInventedNumbers(normalizedScenes, options.evidence);
    if (offendingNumbers.length > 0) {
      problems.push({
        code: 'INVENTED_NUMBERS',
        offendingNumbers,
        message: `Script contains numbers not in the verified DNA facts: ${offendingNumbers.join(', ')}.`,
      });
    }
  }

  return {
    ok: problems.length === 0,
    scenes: normalizedScenes,
    wordCount,
    durationSeconds,
    offendingNumbers,
    problems,
  };
}

/**
 * Throwing convenience wrapper around `validateVideoScript`.
 */
export function parseVideoScript(
  input: unknown,
  options: ValidateVideoScriptOptions,
): { scenes: VideoScriptScene[]; wordCount: number; durationSeconds: number } {
  const result = validateVideoScript(input, options);
  if (!result.ok) {
    throw new HttpError(400, result.problems[0]?.message || 'Invalid video script.');
  }
  return {
    scenes: result.scenes,
    wordCount: result.wordCount,
    durationSeconds: result.durationSeconds,
  };
}
