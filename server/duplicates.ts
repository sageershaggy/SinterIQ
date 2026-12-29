import { untouchedMachineDraft } from './company-check-schema';
import { createHash } from 'node:crypto';
import { discardMovie } from './intro-video-render';
import { mergeCompanyBrands } from './company-brand-store';
import type { Express } from 'express';
import { z } from 'zod';
import { parseContactFieldSources, type ContactProvenanceField, type ContactSourceKind } from '../shared/research';
import { adminOnly } from './auth';
import { audit, nameKey, now, websiteKey, type DB } from './database';
import { currentOrigin, recordFieldChanges } from './field-history';
import { companyContactLabels, type CompanyContact } from '../shared/company-contact';
import { isPrivateContactField, redactContact, stageOpen } from './contact-privacy';
import { listData, storedListData } from './import';
import { currentStage } from './stages';
import { stageSql } from './stage-sql';
import { isValidTaskOwner } from './tasks';
import { HttpError, positiveId } from './validation';
import {
  duplicateReasonLabels,
  mergeableFields,
  type CrossProjectMatch,
  type DuplicateLeadSummary,
  type DuplicatePair,
  type DuplicateReason,
  type DuplicatesResponse,
  type MergeFieldChoice,
  type MergeMoveCounts,
  type MergePreview,
  type MergeResult,
  type MergeableField,
} from '../shared/duplicates';
import { defaultStage, normalizeStageParam, stageRank, type Stage } from '../shared/stages';
import type { LeadStatus, Project, User } from '../shared/types';

const LEGAL_SUFFIXES = new Set([
  'gmbh',
  'co',
  'kg',
  'ag',
  'ltd',
  'limited',
  'inc',
  'incorporated',
  'llc',
  'llp',
  'mbh',
  'plc',
  'corp',
  'corporation',
  'sarl',
  'sas',
  'sa',
  'bv',
  'nv',
  'srl',
  'spa',
  'oy',
  'ab',
  'as',
  'aps',
  'pty',
  'pte',
  'fzco',
  'fze',
  'fzc',
  'dmcc',
  'kk',
  'ug',
  'ohg',
  'gbr',
  'se',
]);

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'yahoo.de',
  'yahoo.fr',
  'ymail.com',
  'outlook.com',
  'hotmail.com',
  'hotmail.co.uk',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'zoho.com',
  'gmx.de',
  'gmx.net',
  'gmx.com',
  'web.de',
  't-online.de',
  'yandex.ru',
  'yandex.com',
  'mail.ru',
  'qq.com',
  '163.com',
  '126.com',
  'fastmail.com',
  'hey.com',
  'mail.com',
  'inbox.com',
]);

const REASON_PRIORITY: Record<DuplicateReason, number> = {
  same_website_domain: 1,
  same_name: 2,
  same_email_domain: 3,
  same_phone: 4,
  similar_name: 5,
};

const FIELD_LABELS: Record<MergeableField, string> = {
  name: 'Company name',
  website: 'Website',
  country: 'Country',
  city: 'City',
  industry: 'Industry',
  employee_count: 'Employees',
  contact_name: 'Contact name',
  contact_role: 'Contact role',
  contact_email: 'Contact email',
  contact_phone: 'Contact phone',
  ...companyContactLabels,
  notes: 'Notes',
  lane: 'Lane',
  channel: 'Channel',
  brand_id: 'Brand',
  assigned_to: 'Owner',
};

const decisionSchema = z
  .object({
    lead_a_id: z.number().int().positive(),
    lead_b_id: z.number().int().positive(),
    decision: z.enum(['DIFFERENT', 'LATER']),
  })
  .strict();

const mergeSchema = z
  .object({
    preview_version: z.string().max(256).optional(),
    keep_id: z.number().int().positive(),
    drop_id: z.number().int().positive(),
    confirm: z.literal(true, { error: 'Confirm before merging these companies.' }),
    field_choices: z
      .partialRecord(z.enum(mergeableFields), z.enum(['keep', 'drop']))
      .optional()
      .default({}),
  })
  .strict();

interface RawLeadRow extends CompanyContact {
  id: number;
  project_id: number;
  name: string;
  name_key: string;
  website: string;
  website_key: string;
  country: string;
  city: string;
  industry: string;
  employee_count: string;
  notes: string;
  list_data: string;
  revision: number;
  status: LeadStatus;
  score: number | null;
  confidence: number | null;
  latest_run_id: number | null;
  partner_run_id: number | null;
  training_version: number | null;
  qualified_revision: number | null;
  reviewed: number;
  service_fit: string;
  contact_name: string;
  contact_role: string;
  contact_email: string;
  contact_phone: string;
  assigned_to: number | null;
  assigned_at: string | null;
  assigned_to_name: string | null;
  brand_id: number | null;
  brand_fixed_at: string | null;
  campaign_id: number | null;
  lane: string | null;
  channel: string | null;
  came_to_us_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  stage: string;
}

export function normalizePhoneKey(raw: string): string {
  const digits = raw.replace(/\D/g, '').replace(/^00/, '');
  return digits.length >= 7 ? digits : '';
}

export function extractBusinessEmailDomain(raw: string): string {
  const clean = raw.trim().toLowerCase();
  const at = clean.lastIndexOf('@');
  if (at <= 0 || at === clean.length - 1) return '';
  const domain = clean.slice(at + 1).replace(/^www\./, '');
  if (!domain.includes('.') || FREE_EMAIL_DOMAINS.has(domain)) return '';
  return domain;
}

export function tokenizeCompanyName(raw: string): string[] {
  const folded = raw
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!folded) return [];
  return folded.split(/\s+/).filter((token) => token.length > 0 && !LEGAL_SUFFIXES.has(token));
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function tokenPairSim(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  return Math.max(0, 1 - levenshtein(a, b) / maxLen);
}

/**
 * Symmetric soft token similarity in [0, 1] ignoring legal suffixes.
 * Exact matches score 1.0; minor singular/plural or spelling differences score high;
 * distinct words score low.
 */
export function companyNameSimilarity(tokensA: readonly string[], tokensB: readonly string[]): number {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  // Guard very short single-token names (e.g. "AB" vs "AC") against accidental fuzzy matches.
  if (
    tokensA.length === 1 &&
    tokensB.length === 1 &&
    Math.min(tokensA[0].length, tokensB[0].length) < 4
  ) {
    return tokensA[0] === tokensB[0] ? 1 : 0;
  }
  let sum = 0;
  for (const a of tokensA) {
    let best = 0;
    for (const b of tokensB) {
      const s = tokenPairSim(a, b);
      if (s > best) best = s;
    }
    sum += best;
  }
  for (const b of tokensB) {
    let best = 0;
    for (const a of tokensA) {
      const s = tokenPairSim(b, a);
      if (s > best) best = s;
    }
    sum += best;
  }
  return sum / (tokensA.length + tokensB.length);
}

/**
 * Finds other unarchived projects the caller can reach that hold a company with one of `domains`.
 * Returns ONLY `{ id, name }` for each matching project — never any company data from that project.
 */
export function findCrossProjectDomains(
  db: DB,
  user: Pick<User, 'id' | 'role'>,
  excludeProjectId: number,
  domains: readonly string[],
): Map<string, CrossProjectMatch[]> {
  const result = new Map<string, CrossProjectMatch[]>();
  const uniqueDomains = [...new Set(domains.map((d) => d.trim().toLowerCase()).filter(Boolean))];
  if (uniqueDomains.length === 0) return result;

  const reachableProjects = (
    user.role === 'admin'
      ? db
          .prepare('SELECT id, name FROM projects WHERE id <> ? AND archived_at IS NULL ORDER BY name ASC')
          .all(excludeProjectId)
      : db
          .prepare(
            `SELECT p.id, p.name
             FROM projects p
             JOIN project_members m ON m.project_id = p.id AND m.account_id = ?
             WHERE p.id <> ? AND p.archived_at IS NULL
             ORDER BY p.name ASC`,
          )
          .all(user.id, excludeProjectId)
  ) as CrossProjectMatch[];

  if (reachableProjects.length === 0) return result;
  const projectMap = new Map(reachableProjects.map((p) => [p.id, p.name]));
  const projectIds = reachableProjects.map((p) => p.id);

  const projPlaceholders = projectIds.map(() => '?').join(',');
  const chunkSize = 300;
  for (let i = 0; i < uniqueDomains.length; i += chunkSize) {
    const chunk = uniqueDomains.slice(i, i + chunkSize);
    const domPlaceholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT DISTINCT website_key, project_id
         FROM leads
         WHERE project_id IN (${projPlaceholders})
           AND archived_at IS NULL
           AND website_key IN (${domPlaceholders})`,
      )
      .all(...projectIds, ...chunk) as Array<{ website_key: string; project_id: number }>;

    for (const row of rows) {
      const pname = projectMap.get(row.project_id);
      if (!pname) continue;
      let list = result.get(row.website_key);
      if (!list) {
        list = [];
        result.set(row.website_key, list);
      }
      if (!list.some((p) => p.id === row.project_id)) {
        list.push({ id: row.project_id, name: pname });
      }
    }
  }

  for (const list of result.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  }
  return result;
}

function summarizeLead(
  row: RawLeadRow,
  crossProject: ReadonlyMap<string, CrossProjectMatch[]>,
): DuplicateLeadSummary {
  const stage = normalizeStageParam(row.stage) ?? defaultStage;
  const redacted = redactContact({
    contact_email: row.contact_email,
    contact_phone: row.contact_phone,
    company_email: row.company_email,
    company_phone: row.company_phone,
    company_linkedin: row.company_linkedin,
    address: row.address,
  }, stage);
  const wKey = row.website_key || websiteKey(row.website);
  return {
    id: row.id,
    name: row.name,
    website: row.website,
    country: row.country,
    city: row.city,
    industry: row.industry,
    stage,
    status: row.status,
    score: row.score,
    assigned_to: row.assigned_to,
    assigned_to_name: row.assigned_to_name,
    contact_name: row.contact_name,
    ...redacted,
    created_at: row.created_at,
    other_projects: wKey ? (crossProject.get(wKey) ?? []) : [],
  };
}

function loadProjectLeads(db: DB, projectId: number): RawLeadRow[] {
  return db
    .prepare(
      `SELECT l.*, a.name AS assigned_to_name, (${stageSql}) AS stage
       FROM leads l
       LEFT JOIN accounts a ON a.id = l.assigned_to
       WHERE l.project_id = ? AND l.archived_at IS NULL
       ORDER BY l.id ASC`,
    )
    .all(projectId) as RawLeadRow[];
}

function loadSingleLead(db: DB, projectId: number, leadId: number): RawLeadRow | undefined {
  return db
    .prepare(
      `SELECT l.*, a.name AS assigned_to_name, (${stageSql}) AS stage
       FROM leads l
       LEFT JOIN accounts a ON a.id = l.assigned_to
       WHERE l.project_id = ? AND l.id = ?`,
    )
    .get(projectId, leadId) as RawLeadRow | undefined;
}

export function findDuplicatePairs(
  db: DB,
  projectId: number,
  user: Pick<User, 'id' | 'role'>,
  options?: { includeLater?: boolean },
): DuplicatesResponse {
  const leads = loadProjectLeads(db, projectId);
  const decisions = db
    .prepare(
      'SELECT lead_a_id, lead_b_id, decision FROM duplicate_decisions WHERE project_id = ?',
    )
    .all(projectId) as Array<{ lead_a_id: number; lead_b_id: number; decision: 'DIFFERENT' | 'LATER' }>;

  const decisionMap = new Map<string, 'DIFFERENT' | 'LATER'>();
  for (const d of decisions) {
    decisionMap.set(`${d.lead_a_id}:${d.lead_b_id}`, d.decision);
  }

  const leadById = new Map(leads.map((l) => [l.id, l]));

  // Load extra contact emails and phones for this project in one query.
  const contactRows = db
    .prepare(
      `SELECT lead_id, email, phone FROM lead_contacts WHERE project_id = ? AND (email <> '' OR phone <> '')`,
    )
    .all(projectId) as Array<{ lead_id: number; email: string; phone: string }>;

  const byWebsite = new Map<string, number[]>();
  const byNameKey = new Map<string, number[]>();
  const byEmailDomain = new Map<string, Set<number>>();
  const byPhone = new Map<string, Set<number>>();
  const byCountry = new Map<string, Array<{ id: number; tokens: string[] }>>();

  const addSet = (map: Map<string, Set<number>>, key: string, id: number) => {
    if (!key) return;
    let s = map.get(key);
    if (!s) {
      s = new Set<number>();
      map.set(key, s);
    }
    s.add(id);
  };

  for (const lead of leads) {
    const wKey = lead.website_key || websiteKey(lead.website);
    if (wKey) {
      const list = byWebsite.get(wKey);
      if (list) list.push(lead.id);
      else byWebsite.set(wKey, [lead.id]);
    }
    const nKey = lead.name_key || nameKey(lead.name);
    if (nKey) {
      const list = byNameKey.get(nKey);
      if (list) list.push(lead.id);
      else byNameKey.set(nKey, [lead.id]);
    }
    addSet(byEmailDomain, extractBusinessEmailDomain(lead.contact_email), lead.id);
    addSet(byPhone, normalizePhoneKey(lead.contact_phone), lead.id);

    const countryKey = lead.country.trim().toLowerCase();
    if (countryKey) {
      const tokens = tokenizeCompanyName(lead.name);
      if (tokens.length > 0) {
        const list = byCountry.get(countryKey);
        if (list) list.push({ id: lead.id, tokens });
        else byCountry.set(countryKey, [{ id: lead.id, tokens }]);
      }
    }
  }

  for (const c of contactRows) {
    if (!leadById.has(c.lead_id)) continue;
    addSet(byEmailDomain, extractBusinessEmailDomain(c.email), c.lead_id);
    addSet(byPhone, normalizePhoneKey(c.phone), c.lead_id);
  }

  interface CandidateAcc {
    aId: number;
    bId: number;
    reasons: Set<DuplicateReason>;
    details: Partial<Record<DuplicateReason, string>>;
    similarity: number | null;
  }

  const pairMap = new Map<string, CandidateAcc>();
  const addPair = (
    id1: number,
    id2: number,
    reason: DuplicateReason,
    detail: string,
    similarity: number | null = null,
  ) => {
    if (id1 === id2) return;
    const aId = Math.min(id1, id2);
    const bId = Math.max(id1, id2);
    const key = `${aId}:${bId}`;
    let acc = pairMap.get(key);
    if (!acc) {
      acc = { aId, bId, reasons: new Set(), details: {}, similarity: null };
      pairMap.set(key, acc);
    }
    acc.reasons.add(reason);
    if (!acc.details[reason]) acc.details[reason] = detail;
    if (similarity !== null && (acc.similarity === null || similarity > acc.similarity)) {
      acc.similarity = similarity;
    }
  };

  const addBucketPairs = (ids: readonly number[], reason: DuplicateReason, detail: string) => {
    if (ids.length < 2) return;
    // Cap huge buckets to avoid runaway O(N^2) on dirty data while still surfacing duplicates.
    const capped = ids.slice(0, 100);
    for (let i = 0; i < capped.length; i++) {
      for (let j = i + 1; j < capped.length; j++) {
        addPair(capped[i], capped[j], reason, detail);
      }
    }
  };

  for (const [domain, ids] of byWebsite) {
    addBucketPairs(ids, 'same_website_domain', domain);
  }
  for (const [key, ids] of byNameKey) {
    addBucketPairs(ids, 'same_name', key);
  }
  for (const [domain, idSet] of byEmailDomain) {
    addBucketPairs([...idSet], 'same_email_domain', domain);
  }
  for (const idSet of byPhone.values()) {
    addBucketPairs([...idSet], 'same_phone', 'Same phone number');
  }

  // Similar names within the same country using prefix bucketing.
  for (const entries of byCountry.values()) {
    if (entries.length < 2) continue;
    const prefixBuckets = new Map<string, number[]>();
    entries.forEach((entry, idx) => {
      const seenPrefixes = new Set<string>();
      for (const tok of entry.tokens) {
        const pref = tok.slice(0, Math.min(3, tok.length));
        if (seenPrefixes.has(pref)) continue;
        seenPrefixes.add(pref);
        const list = prefixBuckets.get(pref);
        if (list) list.push(idx);
        else prefixBuckets.set(pref, [idx]);
      }
    });
    const checked = new Set<string>();
    for (const bucket of prefixBuckets.values()) {
      if (bucket.length < 2) continue;
      const capped = bucket.slice(0, 150);
      for (let i = 0; i < capped.length; i++) {
        for (let j = i + 1; j < capped.length; j++) {
          const e1 = entries[capped[i]];
          const e2 = entries[capped[j]];
          const k = e1.id < e2.id ? `${e1.id}:${e2.id}` : `${e2.id}:${e1.id}`;
          if (checked.has(k)) continue;
          checked.add(k);
          const sim = companyNameSimilarity(e1.tokens, e2.tokens);
          if (sim >= 0.85) {
            const pct = Math.round(sim * 100);
            addPair(e1.id, e2.id, 'similar_name', `${pct}% similar name`, Math.round(sim * 1000) / 1000);
          }
        }
      }
    }
  }

  // Gather domains for cross-project warning badge only for leads that appear in surviving pairs.
  const visibleAccs: Array<{ acc: CandidateAcc; decision: 'LATER' | null }> = [];
  let laterCount = 0;

  for (const [key, acc] of pairMap) {
    const decision = decisionMap.get(key) ?? null;
    if (decision === 'DIFFERENT') continue;
    if (decision === 'LATER') {
      laterCount++;
      if (!options?.includeLater) continue;
    }
    visibleAccs.push({ acc, decision });
  }

  const domainsToCheck: string[] = [];
  for (const { acc } of visibleAccs) {
    const a = leadById.get(acc.aId);
    const b = leadById.get(acc.bId);
    if (a) {
      const w = a.website_key || websiteKey(a.website);
      if (w) domainsToCheck.push(w);
    }
    if (b) {
      const w = b.website_key || websiteKey(b.website);
      if (w) domainsToCheck.push(w);
    }
  }
  const crossProject = findCrossProjectDomains(db, user, projectId, domainsToCheck);

  const pairs: DuplicatePair[] = [];
  for (const { acc, decision } of visibleAccs) {
    const rowA = leadById.get(acc.aId);
    const rowB = leadById.get(acc.bId);
    if (!rowA || !rowB) continue;

    const reasons = [...acc.reasons].sort((x, y) => REASON_PRIORITY[x] - REASON_PRIORITY[y]);
    const primary = reasons[0];
    const newestAt = rowA.created_at >= rowB.created_at ? rowA.created_at : rowB.created_at;

    // Order lead_a as older record (default survivor), lead_b as newer record.
    const aIsOlder =
      rowA.created_at < rowB.created_at ||
      (rowA.created_at === rowB.created_at && rowA.id < rowB.id);
    const olderRow = aIsOlder ? rowA : rowB;
    const newerRow = aIsOlder ? rowB : rowA;

    pairs.push({
      lead_a: summarizeLead(olderRow, crossProject),
      lead_b: summarizeLead(newerRow, crossProject),
      reason: primary,
      reason_label: duplicateReasonLabels[primary],
      reasons,
      detail: acc.details[primary] ?? '',
      similarity: acc.similarity,
      newest_at: newestAt,
      decision,
    });
  }

  pairs.sort((p1, p2) => {
    if (p1.newest_at !== p2.newest_at) return p2.newest_at.localeCompare(p1.newest_at);
    return Math.max(p2.lead_a.id, p2.lead_b.id) - Math.max(p1.lead_a.id, p1.lead_b.id);
  });

  return { pairs, later_count: laterCount };
}

function tableExists(db: DB, tableName: string): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
      .get(tableName),
  );
}

function tableHasColumn(db: DB, tableName: string, column: string): boolean {
  if (!tableExists(db, tableName)) return false;
  return (
    db.prepare('SELECT name FROM pragma_table_info(?)').all(tableName) as Array<{ name: string }>
  ).some((c) => c.name === column);
}

function countChildRows(db: DB, table: string, projectId: number, leadId: number): number {
  if (!tableExists(db, table)) return 0;
  const hasProj = tableHasColumn(db, table, 'project_id');
  const sql = hasProj
    ? `SELECT COUNT(*) n FROM "${table}" WHERE project_id=? AND lead_id=?`
    : `SELECT COUNT(*) n FROM "${table}" WHERE lead_id=?`;
  const row = (hasProj ? db.prepare(sql).get(projectId, leadId) : db.prepare(sql).get(leadId)) as {
    n: number;
  };
  return row.n;
}

function buildMoveCounts(db: DB, projectId: number, keepId: number, dropId: number): MergeMoveCounts {
  const keepHasHandoff = countChildRows(db, 'sales_handoffs', projectId, keepId) > 0;
  const dropHasHandoff = countChildRows(db, 'sales_handoffs', projectId, dropId) > 0;
  const keepHasDeal = countChildRows(db, 'deals', projectId, keepId) > 0;
  const dropHasDeal = countChildRows(db, 'deals', projectId, dropId) > 0;

  return {
    contacts: countChildRows(db, 'lead_contacts', projectId, dropId),
    emails: countChildRows(db, 'email_messages', projectId, dropId),
    incoming_messages: countChildRows(db, 'incoming_messages', projectId, dropId),
    calls: countChildRows(db, 'call_logs', projectId, dropId),
    comments: countChildRows(db, 'lead_comments', projectId, dropId),
    research:
      countChildRows(db, 'qualification_runs', projectId, dropId) +
      countChildRows(db, 'lead_research_runs', projectId, dropId) +
      countChildRows(db, 'lead_research_citations', projectId, dropId),
    dna_sources:
      countChildRows(db, 'dna_sources', projectId, dropId) +
      countChildRows(db, 'dna_runs', projectId, dropId),
    stage_history: countChildRows(db, 'lead_status_events', projectId, dropId),
    handoff: dropHasHandoff && !keepHasHandoff,
    handoff_conflict: dropHasHandoff && keepHasHandoff,
    deal: dropHasDeal && !keepHasDeal,
    deal_conflict: dropHasDeal && keepHasDeal,
    tasks:
      (tableHasColumn(db, 'tasks', 'lead_id') ? countChildRows(db, 'tasks', projectId, dropId) : 0) +
      (tableHasColumn(db, 'lead_tasks', 'lead_id')
        ? countChildRows(db, 'lead_tasks', projectId, dropId)
        : 0),
    sequence_tasks: countChildRows(db, 'sequence_tasks', projectId, dropId),
    intake: countChildRows(db, 'lead_intake', projectId, dropId),
    submissions: countChildRows(db, 'campaign_submissions', projectId, dropId),
  };
}

function buildFieldChoices(
  db: DB,
  keep: RawLeadRow,
  drop: RawLeadRow,
  keepSummary: DuplicateLeadSummary,
  dropSummary: DuplicateLeadSummary,
): MergeFieldChoice[] {
  const brandNames = new Map<number, string>(
    (db.prepare('SELECT id, name FROM brands').all() as Array<{ id: number; name: string }>).map(
      (b) => [b.id, b.name],
    ),
  );
  const accountNames = new Map<number, string>(
    (db.prepare('SELECT id, name FROM accounts').all() as Array<{ id: number; name: string }>).map(
      (a) => [a.id, a.name],
    ),
  );

  const displayOf = (field: MergeableField, rawVal: string, locked: boolean): string => {
    if (!rawVal) return '';
    if (locked) {
      return FIELD_LABELS[field] + ' on file (locked)';
    }
    if (field === 'brand_id') return brandNames.get(Number(rawVal)) ?? `Brand #${rawVal}`;
    if (field === 'assigned_to') return accountNames.get(Number(rawVal)) ?? `Account #${rawVal}`;
    return rawVal;
  };

  const rawOf = (row: RawLeadRow, field: MergeableField): string => {
    const val = row[field];
    return val === null || val === undefined ? '' : String(val);
  };

  return mergeableFields.map((field) => {
    const isContactSecret = isPrivateContactField(field);
    const keepLocked = isContactSecret && keepSummary.contact_locked;
    const dropLocked = isContactSecret && dropSummary.contact_locked;
    const rawKeep = rawOf(keep, field);
    const rawDrop = rawOf(drop, field);
    const fixedOnKeep = field === 'brand_id' && Boolean(keep.brand_fixed_at);
    const fixedOnDrop = field === 'brand_id' && Boolean(drop.brand_fixed_at);
    const keepVisible = keepLocked ? '' : rawKeep;
    const dropVisible = dropLocked ? '' : rawDrop;
    const conflict = Boolean(rawKeep && rawDrop && rawKeep !== rawDrop);
    const defaultChoice: 'keep' | 'drop' = !fixedOnKeep && (fixedOnDrop || (!rawKeep && rawDrop)) ? 'drop' : 'keep';

    return {
      field,
      label: FIELD_LABELS[field],
      keep_value: keepVisible,
      drop_value: dropVisible,
      keep_display: displayOf(field, rawKeep, keepLocked),
      drop_display: displayOf(field, rawDrop, dropLocked),
      conflict,
      locked: keepLocked || dropLocked,
      fixed_on_keep: fixedOnKeep,
      fixed_on_drop: fixedOnDrop,
      default_choice: defaultChoice,
    };
  });
}

function checkMergeConflicts(db: DB, project: number, keep: RawLeadRow, drop: RawLeadRow) {
  if (keep.brand_fixed_at && drop.brand_fixed_at && keep.brand_id !== drop.brand_id)
    throw new HttpError(
      409,
      'These companies have sent email under different fixed brands and cannot be merged.',
    );
  const ids = [project, keep.id, drop.id];
  if (
    db
      .prepare(
        `SELECT 1 FROM lead_audits WHERE project_id=? AND lead_id IN (?,?)
      AND voided_at IS NULL GROUP BY project_id HAVING count(*)=2`,
      )
      .get(...ids)
  )
    throw new HttpError(
      409,
      'Both companies have active audits. A Manager must resolve the audits before merging.',
    );
  return !!db
    .prepare(
      `SELECT 1 FROM lead_videos WHERE project_id=? AND lead_id IN (?,?)
    AND superseded_at IS NULL GROUP BY project_id HAVING count(*)=2`,
    )
    .get(...ids);
}

function introConflicts(db: DB, project: number, keep: number, drop: number) {
  return db.prepare(`SELECT d.id,d.service,d.file,d.revision FROM intro_videos d
    JOIN intro_videos k ON k.project_id=d.project_id AND k.lead_id=? AND k.service=d.service
    WHERE d.project_id=? AND d.lead_id=? ORDER BY d.id`).all(keep, project, drop) as
    { id: number; service: string; file: string | null; revision: number }[];
}

function previewVersion(db: DB, keep: RawLeadRow, drop: RawLeadRow) {
  // The website may correct a detail without moving the revision. The history shows it.
  const changed = db.prepare('SELECT max(id) FROM lead_field_history WHERE project_id=? AND lead_id=?').pluck();
  const companies = [keep, drop].map(row => [row.id, row.created_at, row.revision, changed.get(row.project_id, row.id)]);
  const videos = introConflicts(db, keep.project_id, keep.id, drop.id);
  return createHash('sha256').update(JSON.stringify([companies, videos])).digest('hex');
}

export function buildMergePreview(
  db: DB,
  projectId: number,
  user: Pick<User, 'id' | 'role'>,
  keepId: number,
  dropId: number,
): MergePreview {
  if (keepId === dropId) throw new HttpError(400, 'Choose two different companies to merge.');
  const keep = loadSingleLead(db, projectId, keepId);
  const drop = loadSingleLead(db, projectId, dropId);
  if (!keep || !drop) throw new HttpError(404, 'Both companies must belong to this project.');

  const domains = [keep.website_key || websiteKey(keep.website), drop.website_key || websiteKey(drop.website)].filter(
    Boolean,
  );
  const crossProject = findCrossProjectDomains(db, user, projectId, domains);
  const keepSummary = summarizeLead(keep, crossProject);
  const dropSummary = summarizeLead(drop, crossProject);

  return {
    preview_version: previewVersion(db, keep, drop),
    deleted_intro_services: introConflicts(db, projectId, keep.id, drop.id).map(v => v.service),
    supersede_drop_video: checkMergeConflicts(db, projectId, keep, drop),
    keep: keepSummary,
    drop: dropSummary,
    fields: buildFieldChoices(db, keep, drop, keepSummary, dropSummary),
    moves: buildMoveCounts(db, projectId, keep.id, drop.id),
  };
}

/**
 * Executes a Manager-confirmed duplicate merge in one IMMEDIATE transaction.
 * Moves every child record from `dropId` onto `keepId`, preserves suppression records,
 * prevents stage regression, records field history and an audit entry, and verifies
 * `PRAGMA foreign_key_check` before committing.
 */
export function executeMerge(
  db: DB,
  project: Project,
  user: User,
  input: {
    keepId: number;
    dropId: number;
    fieldChoices: Partial<Record<MergeableField, 'keep' | 'drop'>>;
    previewVersion?: string;
  },
): MergeResult {
  if (input.keepId === input.dropId) {
    throw new HttpError(400, 'Choose two different companies to merge.');
  }

  const deletedFiles: (string | null)[] = [];
  const runMerge = db.transaction(() => {
    const keep = loadSingleLead(db, project.id, input.keepId);
    const drop = loadSingleLead(db, project.id, input.dropId);
    if (!keep || !drop) {
      throw new HttpError(404, 'Both companies must belong to this project.');
    }

    if (input.previewVersion !== undefined && input.previewVersion !== previewVersion(db, keep, drop))
      throw new HttpError(409, 'A company changed. Preview the merge again.');

    const parties = { project:project.id, keep:keep.id, drop:drop.id };
    const both = 'project_id=@project AND lead_id IN (@keep,@drop)';
    const erased = db.prepare(`SELECT id FROM leads WHERE project_id=@project AND id IN (@keep,@drop)
      AND contacts_erased_at IS NOT NULL`).pluck().all(parties);
    for (const id of erased) {
      const other = id === keep.id ? drop : keep;
      if (other.contact_name || other.contact_role || other.contact_email || other.contact_phone ||
          other.company_email || other.company_phone || other.company_linkedin || other.address ||
          db.prepare('SELECT 1 FROM lead_contacts WHERE project_id=? AND lead_id=? LIMIT 1')
            .get(project.id, other.id))
        throw new HttpError(409, 'Merging could restore erased contacts. Remove the duplicate contact details first.');
    }

    // Refuse if either company currently has an email in flight or a running DNA refresh.
    const sending = db
      .prepare(
        "SELECT 1 FROM email_deliveries WHERE project_id=? AND lead_id IN (?,?) AND status='SENDING' LIMIT 1",
      )
      .get(project.id, keep.id, drop.id);
    if (sending) {
      throw new HttpError(
        409,
        'An email is currently being sent for one of these companies. Wait for delivery to finish before merging.',
      );
    }
    const runningRefresh = db
      .prepare(
        "SELECT 1 FROM dna_refresh_runs WHERE project_id=? AND lead_id IN (?,?) AND status='RUNNING' LIMIT 1",
      )
      .get(project.id, keep.id, drop.id);
    if (runningRefresh) {
      throw new HttpError(
        409,
        'A website refresh is currently running for one of these companies. Wait for it to finish before merging.',
      );
    }

    const moves = buildMoveCounts(db, project.id, keep.id, drop.id);
    const stamp = now();

    if (checkMergeConflicts(db, project.id, keep, drop)) {
      db.prepare('UPDATE lead_videos SET superseded_at=? WHERE project_id=? AND lead_id=? AND superseded_at IS NULL')
        .run(stamp, project.id, drop.id);
    }

    for (const video of introConflicts(db, project.id, keep.id, drop.id)) {
      db.prepare(`UPDATE lead_videos SET superseded_at=? WHERE project_id=? AND lead_id IN (?,?)
        AND superseded_at IS NULL AND video_url GLOB ?`)
        .run(stamp, project.id, keep.id, drop.id, 'intro:' + video.id + ':*');
      db.prepare('DELETE FROM intro_videos WHERE project_id=? AND lead_id=? AND id=?')
        .run(project.id, drop.id, video.id);
      deletedFiles.push(video.file);
    }
    // In-flight work is scoped to the old company and cannot finish under the new one.
    const interrupted = 'The companies merged. Check the script and try again.';
    db.prepare(`UPDATE intro_videos SET state='FAILED', error=?, problems_json=?, revision=revision+1,
      updated_at=? WHERE project_id=? AND lead_id=? AND state IN ('WRITING','PLANNING','RENDERING')`)
      .run(interrupted, JSON.stringify([interrupted]), stamp, project.id, drop.id);
    db.prepare('UPDATE intro_videos SET lead_id=? WHERE project_id=? AND lead_id=?')
      .run(keep.id, project.id, drop.id);

    // Compute final merged scalar field values.
    const pick = (field: MergeableField): string | number | null => {
      const keepVal = keep[field];
      const dropVal = drop[field];
      const keepBlank = keepVal === null || keepVal === undefined || String(keepVal).trim() === '';
      const dropBlank = dropVal === null || dropVal === undefined || String(dropVal).trim() === '';
      if (field === 'brand_id' && keep.brand_fixed_at) return keep.brand_id;
      if (field === 'brand_id' && drop.brand_fixed_at) return drop.brand_id;
      const explicit = input.fieldChoices[field];
      if (explicit === 'drop') return dropBlank ? keepVal : dropVal;
      if (explicit === 'keep') return keepBlank ? dropVal : keepVal;
      return keepBlank && !dropBlank ? dropVal : keepVal;
    };

    const nextName = String(pick('name') || keep.name);
    const nextWebsite = String(pick('website') || '');
    const nextCountry = String(pick('country') || '');
    const nextCity = String(pick('city') || '');
    const nextIndustry = String(pick('industry') || '');
    const nextEmployees = String(pick('employee_count') || '');
    const nextContactName = String(pick('contact_name') || '');
    const nextContactRole = String(pick('contact_role') || '');
    const nextContactEmail = String(pick('contact_email') || '');
    const nextContactPhone = String(pick('contact_phone') || '');
    const nextCompanyEmail = String(pick('company_email') || '');
    const nextCompanyPhone = String(pick('company_phone') || '');
    // Read now: the history moves to the company that stays.
    const phoneOfDrop = currentOrigin(db, project.id, drop.id, 'company_phone', drop.company_phone ?? '');
    const nextCompanyLinkedin = String(pick('company_linkedin') || '');
    const nextAddress = String(pick('address') || '');
    const nextNotes = String(pick('notes') || '');
    const nextLane = (pick('lane') as string | null) ?? null;
    const nextChannel = (pick('channel') as string | null) ?? null;
    const nextBrandId = pick('brand_id') !== null && pick('brand_id') !== '' ? Number(pick('brand_id')) : null;
    const nextBrandFixedAt =
      [keep.brand_fixed_at, drop.brand_fixed_at].filter(Boolean).sort()[0] ?? null;
    const nextAssignedTo =
      pick('assigned_to') !== null && pick('assigned_to') !== '' ? Number(pick('assigned_to')) : null;
    const nextAssignedAt =
      nextAssignedTo === null
        ? null
        : nextAssignedTo === keep.assigned_to
          ? keep.assigned_at
          : (drop.assigned_at ?? stamp);
    const nextCampaignId = keep.campaign_id ?? drop.campaign_id ?? null;
    const nextCameToUsAt =
      keep.came_to_us_at && drop.came_to_us_at
        ? keep.came_to_us_at < drop.came_to_us_at
          ? keep.came_to_us_at
          : drop.came_to_us_at
        : (keep.came_to_us_at ?? drop.came_to_us_at ?? null);

    // Merge list_data JSON (keep survivor values on collision).
    const keepList = storedListData(keep.list_data);
    const dropList = storedListData(drop.list_data);
    const mergedListData = JSON.stringify(listData({ ...dropList, ...keepList }));

    // Determine surviving stage so moving stage events never regresses the survivor!
    const keepStage = currentStage(db, project.id, keep.id);
    const dropStage = currentStage(db, project.id, drop.id);
    let targetStage: Stage = keepStage;
    const keepRank = stageRank[keepStage];
    const dropRank = stageRank[dropStage];
    // Moving the duplicate's history must never qualify a locked survivor.
    if (
      keepRank !== undefined &&
      dropRank !== undefined &&
      dropRank > keepRank &&
      (stageOpen(keepStage) || !stageOpen(dropStage))
    ) {
      targetStage = dropStage;
    }

    // 1. Move lead_contacts (handle UNIQUE(project_id, lead_id, name_key) and runtime extra columns).
    const contactCols = (
      db.prepare("SELECT name FROM pragma_table_info('lead_contacts')").all() as Array<{ name: string }>
    )
      .map((c) => c.name)
      .filter(
        (name) =>
          ![
            'id',
            'project_id',
            'lead_id',
            'name',
            'name_key',
            'field_sources_json',
            'source_kind',
            'evidence',
            'created_at',
            'created_by',
          ].includes(name) && /^[a-zA-Z0-9_]+$/.test(name),
      );
    const contactFkRefs: Array<{ table: string; col: string }> = [];
    for (const { name: tbl } of db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>) {
      if (tbl === 'lead_contacts') continue;
      const fks = db
        .prepare('SELECT "table" AS parent, "from" AS col FROM pragma_foreign_key_list(?)')
        .all(tbl) as Array<{ parent: string; col: string }>;
      for (const fk of fks) {
        if (fk.parent === 'lead_contacts' && /^[a-zA-Z0-9_]+$/.test(fk.col)) {
          contactFkRefs.push({ table: tbl, col: fk.col });
        }
      }
    }

    const sourcesOf = (row: Record<string, unknown>) =>
      parseContactFieldSources(
        String(row.field_sources_json ?? '{}'),
        row,
        (row.source_kind ?? 'website') as ContactSourceKind,
      );
    const dropContacts = db
      .prepare('SELECT * FROM lead_contacts WHERE project_id=? AND lead_id=?')
      .all(project.id, drop.id) as Array<Record<string, unknown>>;
    for (const c of dropContacts) {
      const cId = Number(c.id);
      const cNameKey = String(c.name_key ?? '');
      const existing = db
        .prepare('SELECT * FROM lead_contacts WHERE project_id=? AND lead_id=? AND name_key=?')
        .get(project.id, keep.id, cNameKey) as Record<string, unknown> | undefined;
      if (existing) {
        const existingId = Number(existing.id);
        const setParts: string[] = [];
        const setVals: unknown[] = [];
        const sources = sourcesOf(existing);
        const incomingSources = sourcesOf(c);
        for (const col of contactCols) {
          const cur = existing[col];
          const incoming = c[col];
          const curBlank = cur === null || cur === undefined || String(cur).trim() === '';
          const incBlank =
            incoming === null || incoming === undefined || String(incoming).trim() === '';
          if (curBlank && !incBlank) {
            setParts.push(`"${col}"=?`);
            setVals.push(incoming);
            const key = col as ContactProvenanceField;
            if (incomingSources[key]) sources[key] = incomingSources[key];
            if (col === 'source_url' && c.evidence) {
              setParts.push('evidence=?');
              setVals.push(c.evidence);
            }
          }
        }
        if (setParts.length > 0) {
          db.prepare(
            `UPDATE lead_contacts SET ${setParts.join(', ')}, field_sources_json=? WHERE project_id=? AND lead_id=? AND id=?`,
          ).run(...setVals, JSON.stringify(sources), project.id, keep.id, existingId);
        }
        db.prepare('UPDATE whatsapp_consents SET contact_id=? WHERE project_id=? AND contact_id=?').run(
          existingId,
          project.id,
          cId,
        );
        db.prepare('UPDATE funnel_enrollments SET contact_id=? WHERE project_id=? AND contact_id=?').run(
          existingId,
          project.id,
          cId,
        );
        // Mail that names the merged person follows the record that stays.
        db.prepare('UPDATE scheduled_emails SET contact_id=? WHERE project_id=? AND contact_id=?').run(
          existingId,
          project.id,
          cId,
        );
        db.prepare('UPDATE email_deliveries SET contact_id=? WHERE project_id=? AND contact_id=?').run(
          existingId,
          project.id,
          cId,
        );
        db.prepare(
          `UPDATE email_drafts SET document_json=json_set(document_json,'$.contact_id',CAST(? AS INTEGER))
           WHERE project_id=? AND json_extract(document_json,'$.contact_id')=?`,
        ).run(existingId, project.id, cId);
        // A grouped draft stores each picked id in its ordered contacts array.
        db.prepare(
          `UPDATE email_drafts AS draft
             SET document_json=json_set(draft.document_json, person.fullkey || '.id', CAST(? AS INTEGER))
            FROM email_drafts AS source, json_each(source.document_json,'$.contacts') AS person
           WHERE source.project_id=? AND source.lead_id=? AND draft.rowid=source.rowid
             AND json_extract(person.value,'$.id')=?`,
        ).run(existingId, project.id, drop.id, cId);
        for (const ref of contactFkRefs) {
          if (ref.table === 'whatsapp_consents' || ref.table === 'funnel_enrollments') continue;
          db.prepare(`UPDATE OR IGNORE "${ref.table}" SET "${ref.col}"=? WHERE "${ref.col}"=?`).run(
            existingId,
            cId,
          );
        }
        db.prepare('DELETE FROM lead_contacts WHERE project_id=? AND lead_id=? AND id=?').run(project.id, drop.id, cId);
      } else {
        db.prepare('UPDATE lead_contacts SET lead_id=? WHERE project_id=? AND lead_id=? AND id=?').run(keep.id, project.id, drop.id, cId);
      }
    }

    // Histories move together. Neither old check may authorize the merged record.
    db.prepare(`UPDATE company_checks SET voided_at=coalesce(voided_at,@stamp),void_reason='Companies merged.'
      WHERE ${both} AND voided_at IS NULL`).run({...parties,stamp});
    if (erased.length) {
      db.prepare(`UPDATE company_checks SET recipients_json='[]',evidence_json='[]',dna_page_ids_json='[]',reason='' WHERE ${both}`).run(parties);
      db.prepare(`DELETE FROM address_confirmation_history WHERE ${both}`).run(parties);
    } else {
      db.prepare(`INSERT INTO address_confirmation_history(project_id,lead_id,email,confirmed_at,confirmed_by,note,voided_at)
        SELECT project_id,lead_id,email,confirmed_at,confirmed_by,note,@stamp FROM address_confirmations
        WHERE ${both}`).run({...parties,stamp});
    }
    db.prepare(`DELETE FROM address_confirmations WHERE ${both}`).run(parties);
    db.prepare(`UPDATE scheduled_emails SET delivery_approval=NULL,approval_hash=NULL,ai_approved_at=NULL,
      ai_approved_by_id=NULL,revision=revision+1 WHERE ${both} AND status IN ('SCHEDULED','BLOCKED')`).run(parties);
    db.prepare(`UPDATE funnel_enrollments SET delivery_approval=NULL,approved_at=NULL,approved_by=NULL,approved_step=NULL
      WHERE ${both}`).run(parties);
    db.prepare(`DELETE FROM email_drafts WHERE ${both} AND ${untouchedMachineDraft}`).run(parties);
    if (db.prepare(`SELECT 1 FROM email_drafts WHERE ${both}
      GROUP BY account_id HAVING count(DISTINCT document_json)>1 LIMIT 1`).get(parties))
      throw new HttpError(409, 'One sender has different drafts for these companies. Save a copy and remove one draft before merging.');
    db.prepare(`UPDATE email_drafts SET ai_unapproved=1,ai_approved_at=NULL,approval_hash=NULL,machine_written=0,
      revision=revision+1 WHERE ${both}`).run(parties);
    db.prepare('UPDATE lead_website_emails SET last_seen_at=NULL WHERE project_id=? AND lead_id=?')
      .run(project.id,drop.id);

    db.prepare('UPDATE OR IGNORE lead_website_emails SET lead_id=? WHERE project_id=? AND lead_id=?').run(
      keep.id,
      project.id,
      drop.id,
    );
    // None stay when either company had contacts erased: the person may be on the other's list.
    db.prepare(
      `DELETE FROM lead_website_emails WHERE project_id=@project AND (lead_id=@drop OR (lead_id=@keep
        AND EXISTS (SELECT 1 FROM leads WHERE id IN (@keep,@drop) AND contacts_erased_at IS NOT NULL)))`,
    ).run({ project: project.id, keep: keep.id, drop: drop.id });
    // Someone's erased contacts stay erased on the company that is kept.
    db.prepare(
      'UPDATE leads SET contacts_erased_at=coalesce(contacts_erased_at,(SELECT contacts_erased_at FROM leads WHERE id=?)) WHERE id=? AND project_id=?',
    ).run(drop.id, keep.id, project.id);

    // 2. Move sales_handoffs (UNIQUE(project_id, lead_id)) and merge blank forecast fields when both exist.
    const keepHandoff = db
      .prepare('SELECT * FROM sales_handoffs WHERE project_id=? AND lead_id=?')
      .get(project.id, keep.id) as Record<string, unknown> | undefined;
    const dropHandoff = db
      .prepare('SELECT * FROM sales_handoffs WHERE project_id=? AND lead_id=?')
      .get(project.id, drop.id) as Record<string, unknown> | undefined;
    if (dropHandoff) {
      if (!keepHandoff) {
        db.prepare('UPDATE sales_handoffs SET lead_id=? WHERE project_id=? AND lead_id=?').run(
          keep.id,
          project.id,
          drop.id,
        );
      } else {
        const handoffCols = new Set(
          (
            db.prepare("SELECT name FROM pragma_table_info('sales_handoffs')").all() as Array<{
              name: string;
            }>
          ).map((c) => c.name),
        );
        const setParts: string[] = [];
        const setVals: unknown[] = [];

        // expected_value and expected_currency move together only when the kept value is NULL.
        if (handoffCols.has('expected_value')) {
          const keepVal = keepHandoff.expected_value;
          const dropVal = dropHandoff.expected_value;
          if (keepVal == null && dropVal != null) {
            setParts.push('"expected_value"=?');
            setVals.push(dropVal);
            if (handoffCols.has('expected_currency')) {
              setParts.push('"expected_currency"=?');
              setVals.push(dropHandoff.expected_currency ?? null);
            }
          }
        }

        // expected_close_date and close_date_pushes move together when the kept close date is blank.
        if (handoffCols.has('expected_close_date')) {
          const keepClose = keepHandoff.expected_close_date;
          const dropClose = dropHandoff.expected_close_date;
          const keepCloseBlank =
            keepClose === null || keepClose === undefined || String(keepClose).trim() === '';
          const dropCloseBlank =
            dropClose === null || dropClose === undefined || String(dropClose).trim() === '';
          if (keepCloseBlank && !dropCloseBlank) {
            setParts.push('"expected_close_date"=?');
            setVals.push(dropClose);
            if (handoffCols.has('close_date_pushes')) {
              setParts.push('"close_date_pushes"=?');
              setVals.push(Number(dropHandoff.close_date_pushes ?? 0));
            }
          }
        }

        if (handoffCols.has('confidence')) {
          const keepConf = keepHandoff.confidence;
          const dropConf = dropHandoff.confidence;
          const keepConfBlank =
            keepConf === null || keepConf === undefined || String(keepConf).trim() === '';
          const dropConfBlank =
            dropConf === null || dropConf === undefined || String(dropConf).trim() === '';
          if (keepConfBlank && !dropConfBlank) {
            setParts.push('"confidence"=?');
            setVals.push(dropConf);
          }
        }

        if (setParts.length > 0) {
          if (handoffCols.has('updated_at')) {
            setParts.push('"updated_at"=?');
            setVals.push(stamp);
          }
          db.prepare(
            `UPDATE sales_handoffs SET ${setParts.join(', ')} WHERE project_id=? AND lead_id=?`,
          ).run(...setVals, project.id, keep.id);
        }

        // Preserve loser's handoff note as a comment so no context is lost.
        db.prepare(
          'INSERT INTO lead_comments (project_id,lead_id,author_id,author,body,created_at) VALUES (?,?,?,?,?,?)',
        ).run(
          project.id,
          keep.id,
          user.id,
          user.name,
          `Merged hand-off note from ${drop.name}: ${String(dropHandoff.note ?? '')}`,
          stamp,
        );
        db.prepare('DELETE FROM sales_handoffs WHERE project_id=? AND lead_id=?').run(
          project.id,
          drop.id,
        );
      }
    }

    // 3. Move deals (UNIQUE(project_id, lead_id)) and merge any runtime deal fields when both have deals.
    if (tableExists(db, 'deals')) {
      const keepDeal = db
        .prepare('SELECT * FROM deals WHERE project_id=? AND lead_id=?')
        .get(project.id, keep.id) as Record<string, unknown> | undefined;
      const dropDeal = db
        .prepare('SELECT * FROM deals WHERE project_id=? AND lead_id=?')
        .get(project.id, drop.id) as Record<string, unknown> | undefined;
      if (dropDeal) {
        if (!keepDeal) {
          db.prepare('UPDATE deals SET lead_id=? WHERE project_id=? AND lead_id=?').run(
            keep.id,
            project.id,
            drop.id,
          );
        } else {
          // Inspect live `deals` columns at runtime so fields added by sibling streams
          // (expected_close_date, confidence, next_step, won_reason, competitor, etc.) merge cleanly.
          const dealCols = (
            db.prepare("SELECT name FROM pragma_table_info('deals')").all() as Array<{ name: string }>
          )
            .map((c) => c.name)
            .filter(
              (name) =>
                ![
                  'id',
                  'project_id',
                  'lead_id',
                  'outcome',
                  'created_by_id',
                  'created_by',
                  'created_at',
                  'updated_by',
                  'updated_at',
                ].includes(name) && /^[a-zA-Z0-9_]+$/.test(name),
            );
          const setParts: string[] = [];
          const setVals: unknown[] = [];
          for (const col of dealCols) {
            const cur = keepDeal[col];
            const incoming = dropDeal[col];
            const curBlank = cur === null || cur === undefined || String(cur).trim() === '';
            const incBlank =
              incoming === null || incoming === undefined || String(incoming).trim() === '';
            if (curBlank && !incBlank) {
              setParts.push(`"${col}"=?`);
              setVals.push(incoming);
            }
          }
          if (setParts.length > 0) {
            if (tableHasColumn(db, 'deals', 'updated_by')) {
              setParts.push('"updated_by"=?');
              setVals.push(user.name);
            }
            if (tableHasColumn(db, 'deals', 'updated_at')) {
              setParts.push('"updated_at"=?');
              setVals.push(stamp);
            }
            db.prepare(
              `UPDATE deals SET ${setParts.join(', ')} WHERE project_id=? AND lead_id=?`,
            ).run(...setVals, project.id, keep.id);
          }
          db.prepare('DELETE FROM deals WHERE project_id=? AND lead_id=?').run(project.id, drop.id);
        }
      }
    }

    // W4-A1. Each opportunity keeps its identity, owner and linked history.
    db.prepare('UPDATE opportunities SET lead_id=? WHERE project_id=? AND lead_id=?').run(
      keep.id,
      project.id,
      drop.id,
    );

    // 4. Move sales_calls (partial UNIQUE(project_id, lead_id) WHERE status='SCHEDULED').
    const keepHasScheduledCall = Boolean(
      db
        .prepare("SELECT 1 FROM sales_calls WHERE project_id=? AND lead_id=? AND status='SCHEDULED'")
        .get(project.id, keep.id),
    );
    if (keepHasScheduledCall) {
      db.prepare(
        "UPDATE sales_calls SET status='CANCELLED', closed_at=? WHERE project_id=? AND lead_id=? AND status='SCHEDULED'",
      ).run(stamp, project.id, drop.id);
    }
    db.prepare('UPDATE sales_calls SET lead_id=? WHERE project_id=? AND lead_id=?').run(
      keep.id,
      project.id,
      drop.id,
    );

    // 5. Move unique-constrained auxiliary tables cleanly.
    // The old lead's revision cannot authorize delivery for the surviving company.
    db.prepare(
      `UPDATE scheduled_emails SET lead_id=?, revision=revision+1,
         status=CASE WHEN status='SCHEDULED' THEN 'BLOCKED' ELSE status END,
         blocked_reason=CASE WHEN status='SCHEDULED' THEN 'Company merged. Review the message again.' ELSE blocked_reason END
       WHERE project_id=? AND lead_id=?`,
    ).run(keep.id, project.id, drop.id);
    db.prepare('UPDATE OR IGNORE email_drafts SET lead_id=? WHERE project_id=? AND lead_id=?').run(
      keep.id,
      project.id,
      drop.id,
    );
    db.prepare('DELETE FROM email_drafts WHERE project_id=? AND lead_id=?').run(project.id, drop.id);

    db.prepare(
      'UPDATE OR IGNORE funnel_enrollments SET lead_id=? WHERE project_id=? AND lead_id=?',
    ).run(keep.id, project.id, drop.id);
    db.prepare('DELETE FROM funnel_enrollments WHERE project_id=? AND lead_id=?').run(
      project.id,
      drop.id,
    );

    db.prepare(
      'UPDATE OR IGNORE lead_quick_decisions SET lead_id=? WHERE project_id=? AND lead_id=?',
    ).run(keep.id, project.id, drop.id);
    db.prepare('DELETE FROM lead_quick_decisions WHERE project_id=? AND lead_id=?').run(
      project.id,
      drop.id,
    );

    db.prepare(
      'UPDATE OR IGNORE company_page_snapshots SET lead_id=? WHERE project_id=? AND lead_id=?',
    ).run(keep.id, project.id, drop.id);
    db.prepare('DELETE FROM company_page_snapshots WHERE project_id=? AND lead_id=?').run(
      project.id,
      drop.id,
    );

    db.prepare(
      'UPDATE OR IGNORE qualification_job_items SET lead_id=? WHERE project_id=? AND lead_id=?',
    ).run(keep.id, project.id, drop.id);
    db.prepare('DELETE FROM qualification_job_items WHERE project_id=? AND lead_id=?').run(
      project.id,
      drop.id,
    );

    if (tableExists(db, 'inbound_escalations')) {
      db.prepare(
        'UPDATE OR IGNORE inbound_escalations SET lead_id=? WHERE project_id=? AND lead_id=?',
      ).run(keep.id, project.id, drop.id);
      db.prepare('DELETE FROM inbound_escalations WHERE project_id=? AND lead_id=?').run(
        project.id,
        drop.id,
      );
    }

    // Transfer duplicate_decisions referencing dropId to keepId (with canonical ordering).
    const dropDecisions = db
      .prepare(
        'SELECT lead_a_id, lead_b_id, decision, decided_by_id, decided_by, decided_at FROM duplicate_decisions WHERE project_id=? AND (lead_a_id=? OR lead_b_id=?)',
      )
      .all(project.id, drop.id, drop.id) as Array<{
      lead_a_id: number;
      lead_b_id: number;
      decision: string;
      decided_by_id: number | null;
      decided_by: string;
      decided_at: string;
    }>;
    db.prepare(
      'DELETE FROM duplicate_decisions WHERE project_id=? AND (lead_a_id=? OR lead_b_id=?)',
    ).run(project.id, drop.id, drop.id);
    const insDecision = db.prepare(
      `INSERT OR IGNORE INTO duplicate_decisions (project_id, lead_a_id, lead_b_id, decision, decided_by_id, decided_by, decided_at)
       VALUES (?,?,?,?,?,?,?)`,
    );
    for (const d of dropDecisions) {
      const otherId = d.lead_a_id === drop.id ? d.lead_b_id : d.lead_a_id;
      if (otherId === keep.id) continue;
      insDecision.run(
        project.id,
        Math.min(keep.id, otherId),
        Math.max(keep.id, otherId),
        d.decision,
        d.decided_by_id,
        d.decided_by,
        d.decided_at,
      );
    }

    // 6. Move all standard multi-row child tables (including `tasks` if present!).
    // Prefer an eligible assignee, then a click, then the surviving company's reminder.
    if (tableHasColumn(db, 'tasks', 'email_activity')) {
      const pair = { project: project.id, keep: keep.id, drop: drop.id };
      const reminders = db
        .prepare(
          `SELECT id,owner_id FROM tasks WHERE project_id=@project AND lead_id IN (@keep,@drop)
             AND done_at IS NULL AND email_activity IS NOT NULL
           ORDER BY email_activity='click' DESC, lead_id=@keep DESC`,
        )
        .all(pair) as { id: number; owner_id: number }[];
      if (reminders.length > 1) {
        const preferred =
          reminders.find((task) => isValidTaskOwner(db, project.id, task.owner_id)) ?? reminders[0];
        db.prepare(
          `UPDATE tasks SET done_at=@stamp,updated_at=@stamp
           WHERE project_id=@project AND lead_id IN (@keep,@drop)
             AND done_at IS NULL AND email_activity IS NOT NULL AND id<>@preferred`,
        ).run({ ...pair, stamp, preferred: preferred.id });
      }
    }
    const standardTables = [
      'email_messages',
      'email_deliveries',
      'email_bounces',
      'incoming_messages',
      'call_logs',
      'lead_comments',
      'lead_status_events',
      'qualification_runs',
      'lead_feedback',
      'lead_field_history',
      'lead_research_runs',
      'lead_research_citations',
      'research_log_passes',
      'preserved_research',
      'dna_sources',
      'dna_runs',
      'company_checks',
      'address_confirmation_history',
      'dna_refresh_runs',
      'company_changes',
      'outreach_events',
      'funnel_message_opens',
      'email_links',
      'email_link_clicks',
      'sequence_tasks',
      'lead_intake',
      'campaign_submissions',
      'lead_audits',
      'lead_videos',
      'company_images',
      'whatsapp_consents',
      'whatsapp_chats',
      'signals',
      'notifications',
      'extension_capture_events',
      'ai_usage_events',
      'tasks',
      'lead_tasks',
    ];
    for (const table of standardTables) {
      if (!tableHasColumn(db, table, 'lead_id')) continue;
      if (tableHasColumn(db, table, 'project_id')) {
        db.prepare(`UPDATE "${table}" SET lead_id=? WHERE project_id=? AND lead_id=?`).run(
          keep.id,
          project.id,
          drop.id,
        );
      } else {
        db.prepare(`UPDATE "${table}" SET lead_id=? WHERE lead_id=?`).run(keep.id, drop.id);
      }
    }

    // Keep the domain cooldown, but detach its composite FK before moving task history.
    // A worker reading the discarded lead cannot finish against the survivor.
    db.prepare(
      `UPDATE contact_find_sites SET source_project=NULL,source_lead=NULL,task_id=NULL
       WHERE source_project=? AND source_lead=?`,
    ).run(project.id, drop.id);
    db.prepare(
      `UPDATE contact_find_tasks SET status='FAILED',reason='Company merged.'
       WHERE project_id=? AND lead_id=? AND status IN ('QUEUED','READING')`,
    ).run(project.id, drop.id);
    db.prepare('UPDATE contact_find_tasks SET lead_id=? WHERE project_id=? AND lead_id=?')
      .run(keep.id, project.id, drop.id);

    mergeCompanyBrands(db, project.id, keep.id, drop.id, nextWebsite);

    // 7. Dynamic FK sweep for any future tables referencing leads(id) added by sibling streams.
    // Workspace-wide suppression tables are never touched by a project lead merge.
    const untouchedSuppressionTables = new Set([
      'email_suppressions',
      'whatsapp_suppressions',
      'unsubscribe_tokens',
    ]);
    const allTables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    for (const { name: tbl } of allTables) {
      if (tbl === 'leads' || tbl === 'contact_find_tasks' || untouchedSuppressionTables.has(tbl)) continue;
      const fks = db
        .prepare('SELECT "table" AS parent, "from" AS col FROM pragma_foreign_key_list(?)')
        .all(tbl) as Array<{ parent: string; col: string }>;
      for (const fk of fks) {
        if (fk.parent !== 'leads') continue;
        const col = fk.col;
        if (!/^[a-zA-Z0-9_]+$/.test(col)) continue;
        db.prepare(`UPDATE OR IGNORE "${tbl}" SET "${col}"=? WHERE "${col}"=?`).run(
          keep.id,
          drop.id,
        );
        db.prepare(`DELETE FROM "${tbl}" WHERE "${col}"=?`).run(drop.id);
      }
    }

    // 8. Ensure survivor stage matches targetStage after moving lead_status_events.
    const newestStage = currentStage(db, project.id, keep.id);
    if (newestStage !== targetStage) {
      db.prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,?,?,?,?,?,'person',?)`,
      ).run(
        project.id,
        keep.id,
        newestStage,
        targetStage,
        user.id,
        user.name,
        stamp,
        `Merged duplicate company #${drop.id}`,
      );
    }

    // 9. Preserve loser's latest qualification run on survivor if survivor had never been checked.
    const adoptQual = keep.latest_run_id === null && drop.latest_run_id !== null;
    const nextLatestRunId = adoptQual ? drop.latest_run_id : keep.latest_run_id;
    const nextStatus = adoptQual ? drop.status : keep.status;
    const nextScore = adoptQual ? drop.score : keep.score;
    const nextConfidence = adoptQual ? drop.confidence : keep.confidence;
    const nextTrainingVer = adoptQual ? drop.training_version : keep.training_version;
    const nextQualRev = adoptQual ? null : keep.qualified_revision;
    const nextServiceFit =
      keep.service_fit && keep.service_fit !== '[]' ? keep.service_fit : drop.service_fit;

    // 10. Record field changes on survivor and update survivor row.
    const coreChanged =
      nextName !== keep.name ||
      nextWebsite !== keep.website ||
      nextCountry !== keep.country ||
      nextCity !== keep.city ||
      nextIndustry !== keep.industry ||
      nextEmployees !== keep.employee_count ||
      nextContactName !== keep.contact_name ||
      nextContactRole !== keep.contact_role ||
      nextContactEmail !== keep.contact_email ||
      nextContactPhone !== keep.contact_phone ||
      nextCompanyEmail !== keep.company_email ||
      nextCompanyPhone !== keep.company_phone ||
      nextCompanyLinkedin !== keep.company_linkedin ||
      nextAddress !== keep.address ||
      nextNotes !== keep.notes ||
      mergedListData !== keep.list_data;

    const changedTracked = recordFieldChanges(db, {
      projectId: project.id,
      leadId: keep.id,
      before: keep,
      after: {
        name: nextName,
        website: nextWebsite,
        country: nextCountry,
        city: nextCity,
        industry: nextIndustry,
        employee_count: nextEmployees,
        company_email: nextCompanyEmail,
        company_phone: nextCompanyPhone,
        company_linkedin: nextCompanyLinkedin,
        address: nextAddress,
      },
      origin: 'person',
      actor: user.name,
      evidence: `Merged from duplicate company #${drop.id} (${drop.name})`,
    });

    // A number the website gave stays the website's, so it still goes when its person is erased.
    if (
      nextCompanyPhone !== keep.company_phone &&
      nextCompanyPhone === drop.company_phone &&
      phoneOfDrop === 'website'
    )
      recordFieldChanges(db, {
        projectId: project.id,
        leadId: keep.id,
        before: { company_phone: keep.company_phone },
        after: { company_phone: nextCompanyPhone },
        origin: 'website',
        actor: user.name,
      });
    const changedExtra: string[] = [...changedTracked];
    if ((keep.lane ?? '') !== (nextLane ?? '')) {
      changedExtra.push('lane');
      db.prepare(
        `INSERT INTO lead_field_history
          (project_id,lead_id,field,previous_value,new_value,origin,evidence,source_url,changed_at,changed_by)
         VALUES (?,?,?,?,?,'person',?,'',?,?)`,
      ).run(
        project.id,
        keep.id,
        'lane',
        keep.lane ?? '',
        nextLane ?? '',
        `Merged from duplicate company #${drop.id}`,
        stamp,
        user.name,
      );
    }
    if ((keep.channel ?? '') !== (nextChannel ?? '')) {
      changedExtra.push('channel');
      db.prepare(
        `INSERT INTO lead_field_history
          (project_id,lead_id,field,previous_value,new_value,origin,evidence,source_url,changed_at,changed_by)
         VALUES (?,?,?,?,?,'person',?,'',?,?)`,
      ).run(
        project.id,
        keep.id,
        'channel',
        keep.channel ?? '',
        nextChannel ?? '',
        `Merged from duplicate company #${drop.id}`,
        stamp,
        user.name,
      );
    }
    if (keep.notes !== nextNotes) changedExtra.push('notes');
    if (keep.brand_id !== nextBrandId) changedExtra.push('brand_id');
    if (keep.assigned_to !== nextAssignedTo) changedExtra.push('assigned_to');

    db.prepare(
      `UPDATE leads
       SET country_checked_by=NULL,country_checked_at=NULL,market_score_exception=0,
           name=?, name_key=?, website=?, website_key=?, country=?, city=?, industry=?,
           employee_count=?, contact_name=?, contact_role=?, contact_email=?, contact_phone=?,
           company_email=?, company_phone=?, company_linkedin=?, address=?,
           notes=?, list_data=?, lane=?, channel=?, brand_id=?, brand_fixed_at=?,
           assigned_to=?, assigned_at=?, campaign_id=?, came_to_us_at=?,
           latest_run_id=?, partner_run_id=?, status=?, score=?, confidence=?, training_version=?,
           qualified_revision=?, service_fit=?,
           revision=revision+?, updated_at=?
       WHERE id=? AND project_id=?`,
    ).run(
      nextName,
      nameKey(nextName),
      nextWebsite,
      websiteKey(nextWebsite),
      nextCountry,
      nextCity,
      nextIndustry,
      nextEmployees,
      nextContactName,
      nextContactRole,
      nextContactEmail,
      nextContactPhone,
      nextCompanyEmail,
      nextCompanyPhone,
      nextCompanyLinkedin,
      nextAddress,
      nextNotes,
      mergedListData,
      nextLane,
      nextChannel,
      nextBrandId,
      nextBrandFixedAt,
      nextAssignedTo,
      nextAssignedAt,
      nextCampaignId,
      nextCameToUsAt,
      nextLatestRunId,
      adoptQual ? drop.partner_run_id : keep.partner_run_id,
      nextStatus,
      nextScore,
      nextConfidence,
      nextTrainingVer,
      nextQualRev,
      nextServiceFit,
      coreChanged ? 1 : 0,
      stamp,
      keep.id,
      project.id,
    );

    // 10b. Preserve runtime extra columns on `leads` (UTM columns + W1-D `sales_next_step` /
    // `sales_next_step_at` + any deal fields added by sibling streams) whenever the survivor has
    // a blank value and the dropped record has a value.
    const runtimeLeadCols = [
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_content',
      'utm_term',
      'deal_value',
      'expected_value',
      'expected_close_date',
      'close_date',
      'deal_confidence',
      'confidence_pct',
      'won_reason',
      'lost_reason',
      'competitor',
      'deal_currency',
    ];
    const leadSchemaCols = new Set(
      (db.prepare("SELECT name FROM pragma_table_info('leads')").all() as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    const keepRawRecord = keep as unknown as Record<string, unknown>;
    const dropRawRecord = drop as unknown as Record<string, unknown>;
    const extraSet: string[] = [];
    const extraVals: unknown[] = [];
    for (const col of runtimeLeadCols) {
      if (!leadSchemaCols.has(col)) continue;
      const cur = keepRawRecord[col];
      const inc = dropRawRecord[col];
      const curBlank = cur === null || cur === undefined || String(cur).trim() === '';
      const incBlank = inc === null || inc === undefined || String(inc).trim() === '';
      if (curBlank && !incBlank) {
        extraSet.push(`"${col}"=?`);
        extraVals.push(inc);
      }
    }
    if (leadSchemaCols.has('sales_next_step')) {
      const keepStep = keepRawRecord.sales_next_step;
      const dropStep = dropRawRecord.sales_next_step;
      const keepStepBlank =
        keepStep === null || keepStep === undefined || String(keepStep).trim() === '';
      const dropStepBlank =
        dropStep === null || dropStep === undefined || String(dropStep).trim() === '';
      if (keepStepBlank && !dropStepBlank) {
        extraSet.push('"sales_next_step"=?');
        extraVals.push(dropStep);
        if (leadSchemaCols.has('sales_next_step_at')) {
          extraSet.push('"sales_next_step_at"=?');
          extraVals.push(dropRawRecord.sales_next_step_at ?? null);
        }
      }
    }
    if (extraSet.length > 0) {
      db.prepare(`UPDATE leads SET ${extraSet.join(', ')} WHERE id=? AND project_id=?`).run(
        ...extraVals,
        keep.id,
        project.id,
      );
    }

    // 11. Detach latest_run_id on dropped lead and remove dropped lead.
    db.prepare('UPDATE leads SET latest_run_id=NULL WHERE id=? AND project_id=?').run(
      drop.id,
      project.id,
    );
    db.prepare('UPDATE lead_library_ledger SET lead_id=? WHERE project_id=? AND lead_id=?').run(
      keep.id, project.id, drop.id,
    );
    db.prepare('DELETE FROM leads WHERE id=? AND project_id=?').run(drop.id, project.id);

    // 12. Verify foreign key integrity before committing.
    const fkIssues = db.pragma('foreign_key_check') as unknown[];
    if (fkIssues.length > 0) {
      throw new HttpError(500, 'Merge could not be completed safely because of linked records.');
    }

    audit(
      db,
      project.id,
      user.name,
      'leads.merged',
      `Merged "${drop.name}" (#${drop.id}) into "${nextName}" (#${keep.id}).`,
    );

    return {
      kept_id: keep.id,
      dropped_id: drop.id,
      moved: moves,
      changed_fields: changedExtra,
    };
  });

  const result = runMerge.immediate();
  for (const file of deletedFiles) discardMovie(db, file);
  return result;
}

export function installDuplicates(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
  },
): void {
  const { db, getProject } = deps;

  app.get('/api/projects/:projectId/duplicates', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const includeLater = req.query.include_later === '1' || req.query.include_later === 'true';
    res.json(findDuplicatePairs(db, project.id, req.user, { includeLater }));
  });

  app.post('/api/projects/:projectId/duplicates/decision', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = decisionSchema.parse(req.body);
    if (input.lead_a_id === input.lead_b_id) {
      throw new HttpError(400, 'Choose two different companies.');
    }
    const aId = Math.min(input.lead_a_id, input.lead_b_id);
    const bId = Math.max(input.lead_a_id, input.lead_b_id);

    const foundCount = (
      db
        .prepare('SELECT COUNT(*) n FROM leads WHERE project_id=? AND id IN (?,?)')
        .get(project.id, aId, bId) as { n: number }
    ).n;
    if (foundCount !== 2) throw new HttpError(404, 'Both companies must belong to this project.');

    db.transaction(() => {
      db.prepare(
        `INSERT INTO duplicate_decisions (project_id, lead_a_id, lead_b_id, decision, decided_by_id, decided_by, decided_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(project_id, lead_a_id, lead_b_id) DO UPDATE SET
           decision=excluded.decision, decided_by_id=excluded.decided_by_id,
           decided_by=excluded.decided_by, decided_at=excluded.decided_at`,
      ).run(project.id, aId, bId, input.decision, req.user.id, req.user.name, now());
      audit(
        db,
        project.id,
        req.user.name,
        input.decision === 'DIFFERENT' ? 'duplicates.marked_different' : 'duplicates.decided_later',
        `Pair #${aId} and #${bId}`,
      );
    })();

    res.json({ lead_a_id: aId, lead_b_id: bId, decision: input.decision });
  });

  app.get('/api/projects/:projectId/duplicates/merge-preview', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    let keepId: number;
    let dropId: number;
    if (req.query.keep_id && req.query.drop_id) {
      keepId = positiveId(req.query.keep_id);
      dropId = positiveId(req.query.drop_id);
    } else {
      const idA = positiveId(req.query.lead_a);
      const idB = positiveId(req.query.lead_b);
      if (idA === idB) throw new HttpError(400, 'Choose two different companies to merge.');
      const rowA = loadSingleLead(db, project.id, idA);
      const rowB = loadSingleLead(db, project.id, idB);
      if (!rowA || !rowB) throw new HttpError(404, 'Both companies must belong to this project.');
      const aIsOlder =
        rowA.created_at < rowB.created_at ||
        (rowA.created_at === rowB.created_at && rowA.id < rowB.id);
      keepId = aIsOlder ? rowA.id : rowB.id;
      dropId = aIsOlder ? rowB.id : rowA.id;
    }
    res.json(buildMergePreview(db, project.id, req.user, keepId, dropId));
  });

  app.post('/api/projects/:projectId/duplicates/merge', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = mergeSchema.parse(req.body);
    const result = executeMerge(db, project, req.user, {
      keepId: input.keep_id,
      dropId: input.drop_id,
      fieldChoices: input.field_choices,
      previewVersion: input.preview_version,
    });
    res.json(result);
  });

  app.get('/api/projects/:projectId/duplicates/cross-project', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const raw = typeof req.query.domain === 'string' ? req.query.domain.trim() : '';
    const domain = raw.includes('://') ? websiteKey(raw) : raw.toLowerCase().replace(/^www\./, '');
    if (!domain) return res.json({ projects: [] });
    const matches = findCrossProjectDomains(db, req.user, project.id, [domain]);
    res.json({ projects: matches.get(domain) ?? [] });
  });
}
