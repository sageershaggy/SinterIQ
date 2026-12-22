import { domainToUnicode } from 'node:url';
import { z } from 'zod';
import { isPersonProfileUrl } from '../../shared/dna';
import { flowGuide } from '../../shared/flow';
import type { Lead, Project, User } from '../../shared/types';
import type { DB } from '../database';
import { scrubContactDetails } from '../dna-sources';
import { contactNames, nameKey, namesPerson } from '../person-record';
import { researchSummaryTitle } from '../lead-research';
import { omission } from '../rule-search';
import { currentStage } from '../stages';
import { decisionSchema, HttpError } from '../validation';
import { firstEmailReadySql } from './queues';

export interface SafeCompany {
  id: number;
  name: string;
  city: string;
  country: string;
  industry: string;
  website_host: string;
  stage: string;
  owner: 'you' | 'someone else' | 'nobody';
  brand: string | null;
  next_step: string;
  person_decision: { outcome: string; reason: string } | null;
  /** How many people at the company have an email saved (primary contact included). Never the addresses. */
  contacts_with_email: number;
  /** Whether the company's own general email is saved. Never the address. */
  company_email_saved: boolean;
  check: null | {
    recommendation: string;
    score: number | null;
    current: boolean;
    checked_on: string;
    rules: Array<{
      rule: string;
      kind: 'must' | 'exclude';
      outcome: string;
      explanation: string;
      quote: string | null;
      page: string | null;
    }>;
  };
}

const mask = '[redacted]';

function normalizeText(value: string) {
  return value.normalize('NFKC').replace(/\p{Cf}/gu, '');
}

// Check the whole field before masking or clipping could hide a privacy marker.
export function omitPrivateText(value: string) {
  const text = normalizeText(value);
  return /\bprivate\b/i.test(text.replace(/\p{Default_Ignorable_Code_Point}/gu, '')) ? '' : text;
}

// Free text (including previous answers) needs no links. Only verified citations get a URL.
export function safeText(value: string): string {
  const text = normalizeText(value)
    .replace(/\s*@\s*/g, '@')
    .replace(/\S+/gu, (word) =>
      /@|^\P{L}*www\.|&(?:#\d+|#x[\da-f]+|commat);|%[\da-f]{2}|https?:\/\/|mailto:|tel:|\.\p{L}+[/?#]/iu.test(
        word,
      )
        ? mask
        : word,
    )
    .replace(/\+?\p{Nd}(?:[\s\p{Pd}\p{M}()+./·•∙⋅‧_~*|]*\p{Nd}){4,}/gu, (number) =>
      /^\d{4}-\d{2}-\d{2}$/.test(number) ? number : mask,
    );
  return scrubContactDetails(text);
}

/** Names that are also everyday words in company text. Hiding these in small letters would spoil it. */
const ordinaryWords = new Set(
  (
    'art baker bank banks best bill bishop black brown carpenter chase church clay cook cooper dale dean do drew ' +
    'field fields fischer fisher forest frank gold grace grant gray green hall hill hope hunter iris jack joy king ' +
    'lake lane law little long major mark marks may miller mine page park parks pat penny pierce price rich river ' +
    'rob rock rose sales silver sky smith star stone strong sue summer taylor turner van von walker ward waters ' +
    'weaver west white will win wise wolf wood woods young admin manager example'
  ).split(' '),
);

/**
 * Team and role words that show up in account display names ("Business Development", "Sales
 * Team"). As one part of a longer name they are never masked on their own, because masking them
 * spoils ordinary company text. The whole name is still masked.
 */
const roleWords = new Set(
  (
    'business development sales marketing support team office ops operations admin administrator ' +
    'manager management account accounts service services customer customers success growth ' +
    'partner partners department desk group research lead leads director head executive assistant ' +
    'finance engineering product project projects info contact general enquiries inquiries hr it ' +
    'tech technical new the and of'
  ).split(' '),
);

export function isPersonRecord(db: DB, lead: Lead): boolean {
  return namesPerson(lead, contactNames(db, lead));
}

export function privacy(db: DB, lead: Lead) {
  const names = contactNames(db, lead);
  const person = namesPerson(lead, names);
  if (person) names.push(lead.name);
  const { clean, hideFull } = textMask(db, names);
  const cleanHost = (value: string) => hideFull(value.replace(/^www\./i, ''));
  return {
    person,
    clean,
    cleanHost,
    name: person ? "Person's record #" + lead.id : hideFull(lead.name),
  };
}

// Group labels and campaign names are free text too.
export function textMask(db: DB, names: string[] = []) {
  names.push(...(db.prepare('SELECT name FROM accounts').pluck().all() as string[]));

  // A full name of several words is matched even in slugs, joined words and decomposed Unicode.
  // A single word must stand alone, so "Ali" leaves "quality" as it is. People type names in small
  // letters too, but a name that is also an ordinary word ("Mark") leaves the small form ("mark").
  const anywhere = new Set<string>();
  const whole = new Set<string>();
  const parts = new Set<string>();
  for (const name of names) {
    const words =
      (name || '')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .match(/[\p{L}\p{N}]+/gu) ?? [];
    // Upper case turns "ß" into "SS", so both spellings are needed.
    if (words.length > 1)
      for (const key of [words.join(''), nameKey(name)])
        anywhere.add([...key].join('[^\\p{L}\\p{N}]*'));
    for (const word of words) {
      if (words.length > 1 && [...word].length < 3) continue;
      const small = word.toLowerCase();
      if (words.length > 1 && roleWords.has(small)) continue;
      const forms = [word, word[0].toUpperCase() + word.slice(1), word.toUpperCase()];
      if (!ordinaryWords.has(small)) forms.push(small);
      for (const form of forms)
        (words.length > 1 ? parts : whole).add(
          '(?<![\\p{L}\\p{N}])' + [...form].join('\\p{M}*') + '\\p{M}*(?![\\p{L}\\p{N}])',
        );
    }
  }
  const any = (patterns: Iterable<string>, flags: string) => {
    const source = [...patterns].join('|');
    return source ? new RegExp(source, flags) : null;
  };
  const fullNames = [any(anywhere, 'giu'), any(whole, 'gu')];
  function hide(value: string, patterns: Array<RegExp | null>) {
    let text = safeText(value).normalize('NFKD');
    for (const pattern of patterns) if (pattern) text = text.replace(pattern, mask);
    return text.normalize('NFC');
  }
  const allNames = [...fullNames, any(parts, 'gu')];
  const clean = (value: string) => hide(value, allNames);
  // Many companies carry their owner's family name: "Weber GmbH" stays readable.
  return { clean, hideFull: (value: string) => hide(value, fullNames) };
}

export function modelName(db: DB, lead: Lead): string {
  return privacy(db, lead).name;
}

type Clean = (value: string) => string;

function publicPage(raw: string, clean: Clean, cleanHost: Clean) {
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || isPersonProfileUrl(raw)) return null;
    const host = domainToUnicode(url.hostname);
    if (!host || cleanHost(host) !== host.replace(/^www\./i, '')) return null;
    const path = decodeURIComponent(url.pathname);
    // Never pass credentials, query, fragment or an encoded personal path through.
    return {
      host: url.hostname,
      page: url.origin + (clean(path) === path && !/[%@?#]/.test(path) ? url.pathname : ''),
    };
  } catch {
    return null;
  }
}

// rule.evidence is model reasoning. Only an embedded quotation can be a
// candidate, and only the original website can verify it.
const storedRule = z.object({
  criterion: z.string(),
  outcome: z.enum(['MATCH', 'NO_MATCH', 'UNKNOWN']),
  source_ids: z.array(z.string().min(1)).catch([]),
  trigger_quote: z.string().optional().catch(undefined),
  evidence: z
    .string()
    .transform((value) => /["“]([^"“”]{12,800})["”]/u.exec(value)?.[1])
    .optional()
    .catch(undefined),
});
const storedCheck = z.object({
  decision: decisionSchema,
  score: z.number().min(0).max(100).nullable().catch(null),
  criteria: z.array(storedRule).default([]),
  exclusions: z.array(storedRule).default([]),
});
const storedSources = z
  .array(
    z.object({
      id: z.string(),
      kind: z.string(),
      title: z.string().optional(),
      content: z.string(),
      url: z.string().default(''),
    }),
  )
  .catch([]);

function readCheck(
  db: DB,
  lead: Lead,
  clean: Clean,
  cleanHost: Clean,
  brief: boolean,
): SafeCompany['check'] {
  if (!lead.latest_run_id) return null;
  const row = db
    .prepare(
      'SELECT result_json,evidence_json,created_at FROM qualification_runs WHERE project_id=? AND lead_id=? AND id=?',
    )
    .get(lead.project_id, lead.id, lead.latest_run_id) as
    { result_json: string; evidence_json: string; created_at: string } | undefined;
  if (!row) return null;
  const result = storedCheck.safeParse(JSON.parse(row.result_json)).data;
  if (!result) return null;
  const sources = storedSources.parse(JSON.parse(row.evidence_json));
  // Both old and new research summaries use kind 'website' but combine several pages.
  function capturedPage(id: string) {
    const matches = sources.filter((source) => source.id === id);
    const source = matches[0];
    return matches.length === 1 &&
      source.kind === 'website' &&
      source.title !== researchSummaryTitle
      ? source
      : null;
  }
  /** The first cited page, when every source the rule cites is website evidence. */
  function citedPage(rule: z.infer<typeof storedRule>) {
    let page: string | null = null;
    for (const id of rule.source_ids) {
      const source = capturedPage(id);
      if (!source) return null;
      page ??= publicPage(source.url, clean, cleanHost)?.page ?? null;
    }
    return page;
  }
  function proof(rule: z.infer<typeof storedRule>) {
    const candidate =
      rule.trigger_quote || (brief && rule.outcome === 'MATCH' ? rule.evidence : undefined);
    const quote = candidate?.trim().replace(/\s+/g, ' ');
    if (!quote || quote.includes(omission.trim()) || !rule.source_ids.length) return null;
    const masked = clean(quote);
    let page: string | null = null;
    for (const id of rule.source_ids) {
      const source = capturedPage(id);
      if (!source) return null;
      const content = source.content.replace(/\s+/g, ' ');
      // A substring can stop halfway through a contact detail. Check it again
      // with the surrounding text present when masking.
      if (content.includes(quote) && clean(content).includes(masked)) {
        page ??= publicPage(source.url, clean, cleanHost)?.page ?? null;
      }
    }
    return page ? { quote: masked, page } : null;
  }
  function projectRule(rule: z.infer<typeof storedRule>, kind: 'must' | 'exclude') {
    const citation = proof(rule);
    const page = citation?.page ?? citedPage(rule);
    return {
      rule: clean(rule.criterion),
      kind,
      outcome: rule.outcome,
      explanation: citation
        ? rule.outcome + ': ' + citation.quote
        : page
          ? rule.outcome + '. The check cites this page, but no exact quote was saved.'
          : 'No website proof recorded.',
      quote: citation?.quote ?? null,
      page,
    };
  }
  return {
    recommendation: result.decision,
    score: result.score,
    current: !lead.stale,
    checked_on: row.created_at,
    rules: [
      ...result.criteria.map((rule) => projectRule(rule, 'must')),
      ...result.exclusions.map((rule) => projectRule(rule, 'exclude')),
    ],
  };
}

export function safeCompany(
  db: DB,
  project: Project,
  user: User,
  lead: Lead,
  brief = false,
): SafeCompany {
  if (lead.project_id !== project.id) throw new HttpError(404, 'Lead not found in this project.');
  const { person, name, clean, cleanHost } = privacy(db, lead);
  const stage = lead.stage ?? currentStage(db, project.id, lead.id);
  const sales = db
    .prepare('SELECT owner_id FROM sales_handoffs WHERE project_id=? AND lead_id=?')
    .get(project.id, lead.id) as { owner_id: number | null } | undefined;
  const owner = user.role === 'sales' ? sales?.owner_id : lead.assigned_to;
  const brand = lead.brand_id
    ? (db.prepare('SELECT name FROM brands WHERE id=?').pluck().get(lead.brand_id) as string)
    : null;
  const check = readCheck(db, lead, clean, cleanHost, brief);
  const ready =
    stage === 'QUALIFIED' &&
    check?.current &&
    db
      .prepare(
        `SELECT 1 FROM leads l WHERE l.project_id=? AND l.id=? AND l.archived_at IS NULL
      AND ${firstEmailReadySql(project)}`,
      )
      .get(project.id, lead.id, project.id);
  const guide = flowGuide(
    {
      stage,
      assigned_to: lead.assigned_to,
      brand_id: lead.brand_id,
      has_check: Boolean(check?.current),
      first_email_ready: Boolean(ready),
      sales,
    },
    user,
  );
  // Review notes are private. A review that rejects a company also copies them into the stage reason.
  const decision = db
    .prepare(
      `SELECT outcome,reason FROM (
         SELECT to_status AS outcome,CASE WHEN EXISTS (
             SELECT 1 FROM reviews v JOIN qualification_runs w ON w.id=v.run_id
             WHERE w.project_id=e.project_id AND w.lead_id=e.lead_id AND TRIM(v.notes)=TRIM(e.reason)
           ) THEN '' ELSE reason END AS reason,created_at,1 AS stage_event,id
         FROM lead_status_events e WHERE project_id=? AND lead_id=? AND cause='person'
           AND to_status IN ('QUALIFIED','NOT_A_FIT')
         UNION ALL
         SELECT r.decision,'',r.created_at,0,r.id FROM reviews r
         JOIN qualification_runs q ON q.id=r.run_id
         WHERE q.project_id=? AND q.lead_id=? AND q.id=?
           AND r.decision IN ('QUALIFIED','NOT_A_TARGET','NEEDS_REVIEW')
       ) ORDER BY created_at DESC,stage_event DESC,id DESC LIMIT 1`,
    )
    .get(project.id, lead.id, project.id, lead.id, lead.latest_run_id) as
    SafeCompany['person_decision'] | undefined;
  return {
    id: lead.id,
    name,
    city: clean(lead.city),
    country: clean(lead.country),
    industry: clean(lead.industry),
    website_host: person ? '' : (publicPage(lead.website, clean, cleanHost)?.host ?? ''),
    stage,
    owner: owner == null ? 'nobody' : owner === user.id ? 'you' : 'someone else',
    brand: brand ? clean(brand) : null,
    // Both hand-offs offer Managers "Schedule call". The guide also says whether
    // Sales still needs to take the company, without naming the owner.
    next_step:
      user.role === 'admin' && sales && (stage === 'REPLIED' || stage === 'AUDIT_SENT')
        ? guide.text
        : (guide.action?.label ?? guide.title),
    person_decision: decision
      ? { outcome: decision.outcome, reason: clean(decision.reason) }
      : null,
    // Yes/no facts only, so "no recipient" errors can be explained without any address.
    contacts_with_email:
      (db
        .prepare(
          `SELECT COUNT(*) FROM lead_contacts WHERE project_id=? AND lead_id=? AND trim(email)<>''
             AND lower(trim(email))<>lower(trim(?))`,
        )
        .pluck()
        .get(project.id, lead.id, lead.contact_email ?? '') as number) +
      (lead.contact_email?.trim() ? 1 : 0),
    company_email_saved: !!lead.company_email?.trim(),
    check,
  };
}
