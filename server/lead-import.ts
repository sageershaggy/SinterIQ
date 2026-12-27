import { projectConfig } from './ai-task-config';
import { fundingOf } from './ai-dispatch';
import express, { type Express, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { audit, nameKey, now, websiteKey, type DB, type Secrets } from './database';
import { assertAssignee } from './assign';
import { shareEvenly } from './assign-even';
import { companyCheckedSql } from './company-check';
import { applyAssignmentRulesOnCreate } from './assign-rules';
import { findCrossProjectDomains } from './duplicates';
import { advanceStage, currentStage } from './stages';
import { readChannels, readLanes } from './workspace-lists';
import { type Generate } from './ai';
import { claimScreening } from './limits';
import { meteredGenerate } from './ai-cost';
import { notifyProject } from './notifications';
import { notifyLeadAssignment } from './workspace';
import { checkedUrl } from './network';
import {
  importCompanyName,
  importLimits,
  listData,
  mapImportRows,
  readImportFile,
  storedListData,
  type ImportReadOptions,
} from './import';
import {
  companyContactFields,
  companyContactLabels,
  type CompanyContactField,
} from '../shared/company-contact';
import { checkEmail, checkPhone } from '../shared/contact-check';
import { buildContactFieldSources, classifyRole, parseContactFieldSources } from '../shared/research';
import { matchApolloForLead } from './apollo-index';
import { screenFingerprint, screenRows, type ScreenResult } from './import-screen';
import { titleCase, titleCasedFields } from '../shared/text-format';
import { createScreenCache } from './screen-cache';
import { HttpError, leadSchema, positiveId } from './validation';
import { importMayReplace, recordFieldChanges } from './field-history';
import { resolveContactSearch } from './contact-resolution';
import {
  screenBatchSize,
  type ImportedContact,
  type ImportLead,
  type ImportPreview,
  type ImportProblem,
  type MissingContactField,
  type ScreenVerdict,
} from '../shared/lead-import';
import type { Lead, Project, Rubric, TrainingSnapshot, User } from '../shared/types';

/*
 * Lead import: the checks every row passes and the one transaction every import writes through,
 * plus the preview → quick screen → chosen rows flow the import dialog uses. The one-shot file
 * route in app.ts shares the checks and the write, so the two can never import differently.
 */
const fieldLabels: Record<string, string> = {
  name: 'Company name',
  website: 'Website',
  country: 'Country',
  city: 'City',
  industry: 'Industry',
  employee_count: 'Employees',
  contact_name: 'Contact name',
  contact_role: 'Job title',
  contact_email: 'Contact email',
  contact_phone: 'Contact phone',
  ...companyContactLabels,
  notes: 'Notes',
  list_data: 'The other columns',
};
/**
 * An imported row's list data, which only the import path accepts: leadSchema stays the lead
 * form's contract, so an edit can neither send nor clear it. Whatever arrives is cleaned by the
 * same rule as a file read (listData), so a hand-made request cannot store personal details.
 */
const listDataSchema = z.record(z.string(), z.union([z.string(), z.number()])).transform(listData);
const profileUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((val) => {
    if (!val) return true;
    try {
      const u = new URL(val);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.');
    } catch {
      return false;
    }
  }, 'Profile URL must be a valid http(s) URL.')
  .optional()
  .default('');

const importedContactSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    role: z.string().trim().max(120).default(''),
    email: z.string().trim().max(200).default(''),
    phone: z.string().trim().max(60).default(''),
    profile_url: profileUrlSchema,
  })
  .strict();

/** Database / list name stored in `leads.intake_detail` on upload (1-120 chars, no control chars). */
export const listNameSchema = z
  .string()
  .transform((value) => value.replace(/[\u0000-\u001F\u007F]/g, '').trim())
  .pipe(
    z
      .string()
      .min(1, 'Write which database this list is from.')
      .max(120, 'Database name must be at most 120 characters.'),
  );

/** A row as the import path accepts it: the lead form's fields plus list data and Apollo contacts. */
const importLeadSchema = leadSchema.extend({
  contact_linkedin: profileUrlSchema.optional(),
  list_data: listDataSchema.default({}),
  extra_contacts: z.array(importedContactSchema).max(50).optional(),
});
type NormalizedImportLead = ImportLead & { derived_name?: true };

const contactKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Higher rank = more senior decision-maker, promoted to the lead's primary contact slot. */
function seniorityRank(role: string, hasContact: boolean): number {
  if (!hasContact) return 0;
  const r = role.trim().toLowerCase();
  if (!r) return 1;
  if (/\b(ceo|chief executive|founder|co-founder|owner|managing director|\bmd\b|president|chairman)\b/.test(r))
    return 5;
  if (/\b(general manager|\bgm\b|coo|cfo|cto|cmo|chief|partner|principal)\b/.test(r)) return 4;
  if (/\b(director|vp|vice president|head of|procurement head|commercial head)\b/.test(r)) return 3;
  if (/\b(manager|lead|procurement|purchasing|buyer)\b/.test(r)) return 2;
  return 1;
}

/**
 * Groups multiple decision-maker rows for the same company (e.g., Apollo CSV exports) onto the
 * primary row's `extra_contacts` so none of the company's contacts are discarded on import.
 */
export function groupRepeatedContacts(
  leads: NormalizedImportLead[],
  lines: number[],
  repeats: Array<number | null>,
): number {
  const lineToIndex = new Map<number, number>();
  lines.forEach((line, idx) => lineToIndex.set(line, idx));
  let grouped = 0;

  for (let i = 0; i < leads.length; i++) {
    const parentLine = repeats[i];
    if (parentLine === null) continue;
    const parentIdx = lineToIndex.get(parentLine);
    if (parentIdx === undefined) continue;
    const primary = leads[parentIdx];
    const extra = leads[i];

    // Fill blank company details on the primary row if a later row carries them.
    for (const field of companyContactFields) {
      if (!primary[field] && extra[field]) primary[field] = extra[field];
    }
    if (!primary.website && extra.website) primary.website = extra.website;
    if (!primary.country && extra.country) primary.country = extra.country;
    if (!primary.city && extra.city) primary.city = extra.city;
    if (!primary.industry && extra.industry) primary.industry = extra.industry;
    if (!primary.employee_count && extra.employee_count)
      primary.employee_count = extra.employee_count;

    const personName = extra.contact_name.trim();
    if (!personName) continue;

    const existingList: ImportedContact[] = primary.extra_contacts
      ? [...primary.extra_contacts]
      : [];
    const primaryRank = seniorityRank(
      primary.contact_role,
      Boolean(primary.contact_name.trim() || primary.contact_email.trim()),
    );
    const extraRank = seniorityRank(extra.contact_role, true);

    const candidate: ImportedContact = {
      name: personName,
      role: extra.contact_role.trim(),
      email: extra.contact_email.trim(),
      phone: extra.contact_phone.trim(),
      profile_url: (extra.contact_linkedin || '').trim(),
    };

    const primaryKey = contactKey(primary.contact_name);
    const candKey = contactKey(candidate.name);

    if (primaryKey && primaryKey === candKey) {
      if (!primary.contact_role && candidate.role) primary.contact_role = candidate.role;
      if (!primary.contact_email && candidate.email) primary.contact_email = candidate.email;
      if (!primary.contact_phone && candidate.phone) primary.contact_phone = candidate.phone;
      if (!primary.contact_linkedin && candidate.profile_url)
        primary.contact_linkedin = candidate.profile_url;
      continue;
    }

    if (extraRank > primaryRank) {
      // Promote higher-seniority decision-maker to primary; preserve previous primary in extra_contacts.
      if (primary.contact_name.trim()) {
        existingList.push({
          name: primary.contact_name.trim(),
          role: primary.contact_role.trim(),
          email: primary.contact_email.trim(),
          phone: primary.contact_phone.trim(),
          profile_url: (primary.contact_linkedin || '').trim(),
        });
        grouped++;
      }
      primary.contact_name = candidate.name;
      primary.contact_role = candidate.role;
      primary.contact_email = candidate.email;
      primary.contact_phone = candidate.phone;
      primary.contact_linkedin = candidate.profile_url || undefined;
    } else {
      const existing = existingList.find((c) => contactKey(c.name) === candKey);
      if (existing) {
        if (!existing.role && candidate.role) existing.role = candidate.role;
        if (!existing.email && candidate.email) existing.email = candidate.email;
        if (!existing.phone && candidate.phone) existing.phone = candidate.phone;
        if (!existing.profile_url && candidate.profile_url)
          existing.profile_url = candidate.profile_url;
      } else if (existingList.length < 50) {
        existingList.push(candidate);
        grouped++;
      }
    }
    if (existingList.length) primary.extra_contacts = existingList;
  }
  return grouped;
}

function upsertImportedContacts(
  db: DB,
  projectId: number,
  leadId: number,
  website: string,
  contacts: ImportedContact[],
  actor: string,
): number {
  let added = 0;
  for (const raw of contacts) {
    const cleanName = titleCase(raw.name.trim()).slice(0, 120);
    const key = contactKey(cleanName);
    if (!key) continue;
    const role = titleCase((raw.role || '').trim()).slice(0, 120);
    const emailRes = checkEmail(raw.email || '', website);
    const email = emailRes.ok ? (raw.email || '').trim().slice(0, 200) : '';
    const phoneRes = checkPhone(raw.phone || '');
    const phone = phoneRes.ok ? (raw.phone || '').trim().slice(0, 60) : '';
    const profileUrl = (raw.profile_url || '').trim().slice(0, 500);
    const roleCategory = classifyRole(role);

    const fieldSourcesJson = JSON.stringify(
      buildContactFieldSources(
        { name: cleanName, role, email, phone, profile_url: profileUrl },
        'import',
      ),
    );
    const inserted = db
      .prepare(
        `INSERT OR IGNORE INTO lead_contacts
          (project_id,lead_id,name,name_key,role,role_category,email,phone,profile_url,source_url,source_kind,field_sources_json,evidence,created_at,created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,'import',?,?,?,?)`,
      )
      .run(
        projectId,
        leadId,
        cleanName,
        key,
        role,
        roleCategory,
        email,
        phone,
        profileUrl,
        '',
        fieldSourcesJson,
        'Imported from lead list.',
        now(),
        actor,
      );
    if (inserted.changes > 0) {
      added++;
      continue;
    }
    // Fill any blank fields on an existing imported contact without overwriting website-researched data.
    const existing = db
      .prepare(
        "SELECT id,name,role,buying_role,email,phone,profile_url,source_url,field_sources_json FROM lead_contacts WHERE project_id=? AND lead_id=? AND name_key=? AND source_kind='import'",
      )
      .get(projectId, leadId, key) as
      | {
          id: number;
          name: string;
          role: string;
          buying_role: string | null;
          email: string;
          phone: string;
          profile_url: string;
          source_url: string;
          field_sources_json: string;
        }
      | undefined;
    if (existing) {
      const nextRole = existing.role || role;
      const nextEmail = existing.email || email;
      const nextPhone = existing.phone || phone;
      const nextProfile = existing.profile_url || profileUrl;
      if (
        nextRole !== existing.role ||
        nextEmail !== existing.email ||
        nextPhone !== existing.phone ||
        nextProfile !== existing.profile_url
      ) {
        const sources = parseContactFieldSources(existing.field_sources_json, existing, 'import');
        if (!existing.role && nextRole) sources.role = 'import';
        if (!existing.email && nextEmail) sources.email = 'import';
        if (!existing.phone && nextPhone) sources.phone = 'import';
        if (!existing.profile_url && nextProfile) sources.profile_url = 'import';
        db.prepare(
          'UPDATE lead_contacts SET role=?,role_category=?,email=?,phone=?,profile_url=?,field_sources_json=? WHERE id=? AND project_id=? AND lead_id=?',
        ).run(
          nextRole,
          classifyRole(nextRole),
          nextEmail,
          nextPhone,
          nextProfile,
          JSON.stringify(sources),
          existing.id,
          projectId,
          leadId,
        );
      }
    }
  }
  return added;
}

function contactsFromLead(lead: ImportLead, includePrimary: boolean): ImportedContact[] {
  const list: ImportedContact[] = [];
  if (
    includePrimary &&
    lead.contact_name.trim() &&
    (lead.contact_linkedin || lead.extra_contacts?.length || includePrimary)
  ) {
    list.push({
      name: lead.contact_name.trim(),
      role: lead.contact_role.trim(),
      email: lead.contact_email.trim(),
      phone: lead.contact_phone.trim(),
      profile_url: (lead.contact_linkedin || '').trim(),
    });
  }
  if (lead.extra_contacts?.length) {
    list.push(...lead.extra_contacts);
  }
  return list;
}

/** Turns a validator issue into something a person reading a spreadsheet can act on. */
function friendlyIssue(path: string, message: string) {
  const label = fieldLabels[path] || 'This row';
  if (/expected string to have >=1|too small/i.test(message)) return label + ' is empty.';
  if (/at most|too big|>=?d+ characters/i.test(message)) return label + ' is too long.';
  if (/email/i.test(message)) return label + ' is not a valid email address.';
  if (/phone/i.test(message)) return label + ' is not a valid phone number.';
  if (/http/i.test(message)) return label + ' must be a complete http(s) address.';
  return label + ': ' + message;
}
/**
 * Validates one imported row. Reasons name the field in plain words — never a raw validator
 * message. An unusable website must not cost us the company: blank it, keep the lead, and
 * say so — the researcher can add the real address and qualify it afterwards.
 */
export function checkImportLead(
  candidate: Record<string, unknown>,
): { ok: true; value: NormalizedImportLead; warning: string } | { ok: false; reason: string } {
  const company = importCompanyName(candidate.name, candidate.contact_email);
  if (company.reason) return { ok: false, reason: company.reason };
  const row: Record<string, unknown> = { ...candidate, name: company.name };
  let warning = '';
  if (typeof row.website === 'string' && row.website) {
    const supplied = row.website;
    let usable = false;
    try {
      usable = checkedUrl(supplied).hostname.includes('.');
    } catch {
      usable = false;
    }
    if (!usable) {
      row.website = '';
      warning =
        'Imported without a website: "' +
        supplied.slice(0, 120) +
        '" is not a usable public address. Add the real website, then qualify the lead.';
    }
  }
  const parsed = importLeadSchema.safeParse(row);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, reason: friendlyIssue(String(issue.path[0] ?? ''), issue.message) };
  }
  return {
    ok: true,
    value: { ...parsed.data, ...(company.derived_name && { derived_name: true }) },
    warning,
  };
}
/** A file with nothing importable is refused outright, naming the first problem. */
export function requireImportable(count: number, problems: ImportProblem[]) {
  if (!count)
    throw new HttpError(
      400,
      'Nothing in that file could be imported as a company lead. Each row needs a Company Name (or Name) value or a business email address. ' +
        (problems.length
          ? 'First problem — row ' + problems[0].row + ': ' + problems[0].reason
          : ''),
    );
}
/** The lead in this project a company would duplicate: same name key, or same website domain. */
export function findDuplicate(
  db: DB,
  projectId: number,
  lead: { name: string; website: string },
  requireUnambiguous = false,
) {
  // Two indexed probes rather than one OR across two columns: SQLite cannot use either of
  // leads_project_name / leads_project_website for the OR, so it scanned the whole project
  // once per imported row — 5,000 rows against 1,200 existing leads is six million rows of
  // scanning inside a single transaction.
  type Match = { id: number; name: string };
  const byKey = (column: string, value: string) =>
    value
      ? (db
          .prepare('SELECT id,name FROM leads WHERE project_id=? AND ' + column + '=? LIMIT 2')
          .all(projectId, value) as Match[])
      : [];
  const names = byKey('name_key', nameKey(lead.name));
  const sites = byKey('website_key', websiteKey(lead.website));
  // A verified rename keeps the original derived name as an import alias.
  const aliases = db
    .prepare(
      `SELECT DISTINCT l.id,l.name FROM lead_field_history h JOIN leads l
        ON l.project_id=h.project_id AND l.id=h.lead_id
        WHERE h.project_id=? AND h.field='name' AND h.origin='import'
          AND h.new_value=? COLLATE NOCASE ORDER BY h.id LIMIT 2`,
    )
    .all(projectId, lead.name) as Match[];
  const matches = [...names, ...sites, ...aliases];
  if (requireUnambiguous && matches.some((match) => match.id !== matches[0].id))
    throw new HttpError(409, 'This row matches multiple companies. Review duplicates before importing.');
  return matches[0] as Match | undefined;
}
/**
 * For each row, the file line of an earlier row in the same file that is the same company by the
 * import's own matching (name key or website domain), or null. The import would skip that row as
 * a duplicate of the one before it, so the preview counts it once, the same way every time.
 */
export function repeatedRows(leads: ImportLead[], lines: number[]) {
  const first = new Map<string, number>();
  return leads.map((lead, i) => {
    const keys = ['name:' + nameKey(lead.name), 'site:' + websiteKey(lead.website)].filter(
      (key) => !key.endsWith(':'),
    );
    const earlier = keys.map((key) => first.get(key)).find((line) => line !== undefined) ?? null;
    for (const key of keys) if (!first.has(key)) first.set(key, lines[i]);
    return earlier;
  });
}
/**
 * Where a lead already in the project stands, for an import row that matches it: an import never
 * creates a second lead for it and never touches its qualification, so the preview says what is
 * kept. Stale is the same test the lead list makes (serializeLead in server/app.ts).
 */
export function existingStanding(db: DB, project: Project, match: { id: number; name: string }) {
  const row = db
    .prepare(
      'SELECT status,score,latest_run_id,training_version,qualified_revision,revision,archived_at,assigned_to FROM leads WHERE id=? AND project_id=?',
    )
    .get(match.id, project.id) as
    | {
        status: Lead['status'];
        score: number | null;
        latest_run_id: number | null;
        training_version: number | null;
        qualified_revision: number | null;
        revision: number;
        archived_at: string | null;
        assigned_to: number | null;
      }
    | undefined;
  if (!row) return match;
  return {
    ...match,
    status: row.status,
    score: row.score,
    stale: Boolean(
      row.latest_run_id &&
      (row.training_version !== project.active_version ||
        row.qualified_revision !== row.revision ||
        project.revision !== project.trained_revision),
    ),
    archived: Boolean(row.archived_at),
    stage: currentStage(db, project.id, match.id),
    ...(row.assigned_to !== null ? { assigned_to: row.assigned_to } : {}),
  };
}
/** The list's own text, capitalised for reading; a URL, an email and free notes are untouched. */
export function formatImported<T extends ImportLead>(lead: T): T {
  const formatted = { ...lead };
  for (const field of titleCasedFields) {
    const value = formatted[field];
    if (typeof value === 'string' && value) formatted[field] = titleCase(value);
  }
  return formatted;
}
/**
 * Creates a lead unless the company is already in the project. `provenance` says who supplied the
 * values — the list ('import') or a person on the lead form — and goes into lead_field_history,
 * which decides later whether research may replace a value (server/field-history.ts).
 */
export function insertLead(
  db: DB,
  projectId: number,
  lead: NormalizedImportLead,
  provenance: {
    origin: 'import' | 'person';
    actor: string;
    actorId?: number;
    via?: 'manual' | 'import' | 'extension' | 'discovery' | 'inquiry' | 'campaign';
    intake?: { channel: 'database' | 'inquiry' | 'campaign'; detail: string };
    lane?: string | null;
    channel?: string | null;
  },
) {
  const duplicate = findDuplicate(db, projectId, lead, provenance.origin === 'import');
  if (duplicate) return { duplicate };
  // Scraped lists arrive in lower case. The name, role, industry and place are capitalised as
  // they are stored, so the record reads properly everywhere at once instead of each screen
  // formatting it again. Deduplication is unaffected: name_key and website_key normalise anyway.
  //
  // Only what a list supplied. What a person types is theirs, spelled their way, here and on the
  // lead form afterwards — the CSV export is where every value is presented capitalised.
  if (provenance.origin === 'import') lead = formatImported(lead);
  const channel =
    provenance.channel !== undefined
      ? provenance.channel
      : provenance.via === 'import'
        ? 'Database'
        : provenance.via === 'discovery'
          ? 'Online search'
          : null;
  const lane = provenance.lane ?? null;
  const id = Number(
    db
      .prepare(
        'INSERT INTO leads (project_id,name,name_key,website,website_key,country,city,industry,employee_count,contact_name,contact_role,contact_email,contact_phone,company_email,company_phone,company_linkedin,address,notes,list_data,created_by,created_via,intake_channel,intake_detail,lane,channel,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        projectId,
        lead.name,
        nameKey(lead.name),
        lead.website,
        websiteKey(lead.website),
        lead.country,
        lead.city,
        lead.industry,
        lead.employee_count,
        lead.contact_name,
        lead.contact_role,
        lead.contact_email,
        lead.contact_phone,
        lead.company_email ?? '',
        lead.company_phone ?? '',
        lead.company_linkedin ?? '',
        lead.address ?? '',
        lead.notes,
        JSON.stringify(listData(lead.list_data ?? {})),
        provenance.actorId ?? null,
        provenance.via ?? null,
        provenance.intake?.channel ?? '',
        provenance.intake?.detail ?? '',
        lane,
        channel,
        now(),
        now(),
      ).lastInsertRowid,
  );
  recordFieldChanges(db, {
    projectId,
    leadId: id,
    before: {},
    after: {
      ...lead,
      name: provenance.origin === 'import' && lead.derived_name ? lead.name : undefined,
    },
    origin: provenance.origin,
    actor: provenance.actor,
  });
  return { id };
}

export function resolveImportAssign(
  db: DB,
  project: Project,
  user: Pick<User, 'role'>,
  assignTo: number | null | undefined,
  reassignExisting: boolean | undefined,
  assignMode?: 'even',
) {
  if (assignTo !== undefined || reassignExisting !== undefined || assignMode !== undefined) {
    if (user.role !== 'admin')
      throw new HttpError(403, 'Only an administrator can assign imported leads.');
  }
  const target = assignTo ?? null;
  if (assignMode === 'even' && target !== null) {
    throw new HttpError(400, 'Choose either one person or share evenly, not both.');
  }
  if (target !== null) assertAssignee(db, project, target);
  return {
    assignTo: target,
    assignMode: assignMode ?? null,
    reassignExisting: Boolean(reassignExisting),
  };
}

type ImportOutcome = {
  index: number;
  kind: 'created' | 'updated' | 'matched' | 'skipped';
  lead_id?: number;
  reason?: string;
};

/**
 * Writes validated leads in one transaction. A company already in the project is skipped, or
 * with 'update' given the values this import carries. The file route and the chosen-rows route
 * both write through here, so a screened import can never store, match or record differently
 * from a plain one.
 */
export function importLeads(
  db: DB,
  options: {
    project: Project;
    actor: string;
    actorId?: number;
    via?: 'manual' | 'import' | 'extension' | 'discovery' | 'inquiry';
    listName?: string;
    leads: ImportLead[];
    onDuplicate: 'skip' | 'update';
    matchApollo?: boolean;
    /** The caller aggregates notices and audit across multiple committed chunks. */
    deferSummary?: boolean;
    assignTo?: number | null;
    assignMode?: 'even' | null;
    deferAssignment?: boolean;
    reassignExisting?: boolean;
    lane?: string | null;
    channel?: string | null;
    /** Further counts for the audit line, in words. Counts only: never row contents. */
    notes: string[];
  },
) {
  const { project, leads } = options;
  const assignMode = options.assignMode ?? null;
  const assignTo = assignMode === 'even' ? null : (options.assignTo ?? null);
  const reassignExisting = Boolean(options.reassignExisting);
  const intake = options.listName
    ? { channel: 'database' as const, detail: options.listName }
    : undefined;
  return db.transaction(() => {
    let updated = 0;
    let contactsAdded = 0;
    const outcomes: ImportOutcome[] = [];
    const createdIds: number[] = [];
    const createdRows = new Map<number, ImportLead>();
    const assignedIds: number[] = [];
    const assignedSet = new Set<number>();
    const evenTargetIds: number[] = [];
    const evenTargetSet = new Set<number>();
    const duplicates: string[] = [];
    const queueForEven = (leadId: number) => {
      if (assignMode !== 'even' || evenTargetSet.has(leadId)) return;
      evenTargetSet.add(leadId);
      evenTargetIds.push(leadId);
    };
    const assignOne = (leadId: number, accountId: number) => {
      const stamp = now();
      db.prepare(
        'UPDATE leads SET assigned_to=?,assigned_at=?,updated_at=? WHERE id=? AND project_id=?',
      ).run(accountId, stamp, stamp, leadId, project.id);
      advanceStage(db, { projectId: project.id, leadId, to: 'ASSIGNED' });
    };
    const assignNow = (leadId: number) => {
      if (assignTo === null || assignedSet.has(leadId)) return;
      assignOne(leadId, assignTo);
      assignedSet.add(leadId);
      assignedIds.push(leadId);
    };
    for (const [index, lead] of leads.entries()) {
      const result = insertLead(db, project.id, lead, {
        origin: 'import',
        actor: options.actor,
        actorId: options.actorId,
        via: options.via ?? 'import',
        intake,
        lane: options.lane,
        channel: options.channel,
      });
      if (!result.duplicate) {
        outcomes.push({ index, kind: 'created', lead_id: result.id });
        createdIds.push(result.id);
        createdRows.set(result.id, { ...lead });
        assignNow(result.id);
        queueForEven(result.id);
        // Save decision-makers to lead_contacts when the row carries a LinkedIn URL or grouped extra contacts.
        if (lead.contact_linkedin || lead.extra_contacts?.length) {
          contactsAdded += upsertImportedContacts(
            db,
            project.id,
            result.id,
            lead.website,
            contactsFromLead(lead, Boolean(lead.contact_name.trim())),
            options.actor,
          );
        }
        // Automatically attach any matching decision-makers from the workspace local Apollo DB ($0 cost).
        if (options.matchApollo !== false)
          contactsAdded += matchApolloForLead(db, project.id, result.id, options.actor);
        continue;
      }
      const outcome: ImportOutcome = { index, kind: 'updated', lead_id: result.duplicate.id };
      outcomes.push(outcome);
      const skip = () => {
        outcome.kind = 'skipped';
        outcome.reason = 'Duplicate';
        duplicates.push(lead.name);
      };
      // If a later row in the SAME upload matches a company created earlier in this batch (e.g.
      // multi-contact Apollo CSV uploaded directly via /leads/import), store its decision-maker.
      const firstRow = createdRows.get(result.duplicate.id);
      if (firstRow) {
        // Direct uploads can carry the switchboard or address only on a later person's row.
        const fill = companyContactFields.filter((key) => !firstRow[key] && lead[key]);
        if (fill.length) {
          const assignments = fill.map((key) => key + '=?').join(',');
          db.prepare(`UPDATE leads SET ${assignments} WHERE project_id=? AND id=?`).run(
            ...fill.map((key) => lead[key]),
            project.id,
            result.duplicate.id,
          );
          recordFieldChanges(db, {
            projectId: project.id,
            leadId: result.duplicate.id,
            before: firstRow,
            after: Object.fromEntries(fill.map((key) => [key, lead[key]])),
            origin: 'import',
            actor: options.actor,
          });
          for (const key of fill) firstRow[key] = lead[key];
        }
        const addedHere = upsertImportedContacts(
          db,
          project.id,
          result.duplicate.id,
          lead.website,
          contactsFromLead(lead, Boolean(lead.contact_name.trim())),
          options.actor,
        );
        contactsAdded += addedHere;
        if (addedHere) outcome.kind = 'matched';
        else skip();
        continue;
      }
      // A company already in the project is never created twice, and nothing here touches its
      // status, score, run or review: re-importing a list keeps every earlier qualification.
      if (options.onDuplicate !== 'update') {
        if (assignTo !== null && reassignExisting) {
          const existingOwner = db
            .prepare('SELECT assigned_to FROM leads WHERE id=? AND project_id=?')
            .get(result.duplicate.id, project.id) as { assigned_to: number | null } | undefined;
          if (existingOwner && existingOwner.assigned_to !== assignTo) {
            assignNow(result.duplicate.id);
            updated++;
            continue;
          }
        }
        skip();
        continue;
      }
      // Only fill in values the CSV actually carries, so a sparse row never blanks a lead.
      const current = db
        .prepare('SELECT * FROM leads WHERE id=? AND project_id=?')
        .get(result.duplicate.id, project.id) as Omit<Lead, 'list_data'> & { list_data: string };
      const ownedByOther = current.assigned_to !== null && current.assigned_to !== assignTo;
      const shouldAssign =
        assignTo !== null &&
        current.assigned_to !== assignTo &&
        (!ownedByOther || reassignExisting);
      // Enrich existing lead with decision-makers from the CSV without overwriting qualification.
      const contactsForDup = contactsFromLead(
        lead,
        Boolean(
          lead.contact_name.trim() &&
            (lead.contact_linkedin ||
              contactKey(lead.contact_name) !== contactKey(current.contact_name || '')),
        ),
      );
      const addedForDup = contactsForDup.length
        ? upsertImportedContacts(
            db,
            project.id,
            current.id,
            current.website || lead.website,
            contactsForDup,
            options.actor,
          )
        : 0;
      contactsAdded += addedForDup;
      const stored = storedListData(current.list_data);
      // A value research verified on the company's website, or one a person typed, outranks the
      // list: the same file imported again must not put the old imported value back.
      const fromList = (field: 'website' | 'country' | 'industry' | CompanyContactField) =>
        lead[field] &&
        (!current[field] || importMayReplace(db, project.id, current.id, field, current[field]))
          ? lead[field]
          : current[field];
      const merged = {
        // The same site written another way ("acme.de" for the "https://www.acme.de/" research
        // found) is not a change: it must not make the lead look new and send it back to research.
        website:
          lead.website && websiteKey(lead.website) === websiteKey(current.website)
            ? current.website
            : fromList('website'),
        country: fromList('country'),
        industry: fromList('industry'),
        company_email: fromList('company_email'),
        company_phone: fromList('company_phone'),
        company_linkedin: fromList('company_linkedin'),
        address: fromList('address'),
        // Notes have no field provenance. Only fill a blank, preserving any team edits.
        notes: current.notes.trim() ? current.notes : lead.notes || current.notes,
        // The list's columns merge: a new value replaces the same column, the others stay.
        list_data: JSON.stringify(listData({ ...stored, ...lead.list_data })),
      };
      const changedFields =
        merged.website !== current.website ||
        merged.country !== current.country ||
        merged.industry !== current.industry ||
        companyContactFields.some((field) => merged[field] !== current[field]) ||
        merged.notes !== current.notes ||
        merged.list_data !== JSON.stringify(stored);
      if (!changedFields) {
        if (shouldAssign) assignNow(current.id);
        if (addedForDup > 0 || shouldAssign) updated++;
        else skip();
        continue;
      }
      db.prepare(
        'UPDATE leads SET website=?,website_key=?,country=?,industry=?,company_email=?,company_phone=?,company_linkedin=?,address=?,notes=?,list_data=?,revision=revision+1,reviewed=0,updated_at=? WHERE id=? AND project_id=?',
      ).run(
        merged.website,
        websiteKey(merged.website),
        merged.country,
        merged.industry,
        merged.company_email,
        merged.company_phone,
        merged.company_linkedin,
        merged.address,
        merged.notes,
        merged.list_data,
        now(),
        result.duplicate.id,
        project.id,
      );
      resolveContactSearch(db, project.id, current.id, merged);
      recordFieldChanges(db, {
        projectId: project.id,
        leadId: current.id,
        before: current,
        after: merged,
        origin: 'import',
        actor: options.actor,
      });
      if (shouldAssign) assignNow(current.id);
      updated++;
    }
    const created = createdIds.length;
    const assignedByPerson: Array<{ account_id: number; name: string; count: number }> = [];
    let evenAuditNote = '';
    if (assignMode === 'even' && evenTargetIds.length > 0) {
      const checked = db.prepare(`SELECT l.id FROM json_each(?) ids CROSS JOIN leads l
        WHERE l.id=ids.value AND l.project_id=? AND ${companyCheckedSql}`)
        .pluck().all(JSON.stringify(evenTargetIds), project.id) as number[];
      const plan = shareEvenly(db, project.id, checked);
      const groups = new Map<number, number[]>();
      for (const step of plan) {
        assignOne(step.leadId, step.accountId);
        const list = groups.get(step.accountId);
        if (list) list.push(step.leadId);
        else groups.set(step.accountId, [step.leadId]);
      }
      for (const [accountId, groupIds] of groups) {
        const account = db
          .prepare('SELECT name FROM accounts WHERE id=?')
          .get(accountId) as { name: string } | undefined;
        assignedByPerson.push({
          account_id: accountId,
          name: account?.name ?? '',
          count: groupIds.length,
        });
        if (!options.deferSummary)
          notifyLeadAssignment(db, project, groupIds[0], groupIds.length, accountId, options.actor);
      }
      assignedByPerson.sort((a, b) => a.name.localeCompare(b.name));
      evenAuditNote =
        plan.length +
        ' shared evenly (' +
        assignedByPerson.map((p) => p.name + ' ' + p.count).join(', ') +
        ')';
    } else if (assignTo !== null && assignedIds.length > 0) {
      const account = db
        .prepare('SELECT name FROM accounts WHERE id=?')
        .get(assignTo) as { name: string } | undefined;
      assignedByPerson.push({
        account_id: assignTo,
        name: account?.name ?? '',
        count: assignedIds.length,
      });
      if (!options.deferSummary)
        notifyLeadAssignment(db, project, assignedIds[0], assignedIds.length, assignTo, options.actor);
    } else if (!options.deferAssignment && assignMode === null && assignTo === null && createdIds.length > 0) {
      const ruleResult = applyAssignmentRulesOnCreate(db, project, createdIds, options.deferSummary);
      if (ruleResult.assignedByLead.size > 0) {
        const countsByAcc = new Map<number, number>();
        for (const accId of ruleResult.assignedByLead.values()) {
          countsByAcc.set(accId, (countsByAcc.get(accId) ?? 0) + 1);
        }
        for (const [accId, cnt] of countsByAcc) {
          const account = db.prepare('SELECT name FROM accounts WHERE id=?').get(accId) as
            | { name: string }
            | undefined;
          assignedByPerson.push({ account_id: accId, name: account?.name ?? '', count: cnt });
        }
        assignedByPerson.sort((a, b) => a.name.localeCompare(b.name));
      }
    }
    if (!options.deferSummary) {
      audit(
        db,
        project.id,
        options.actor,
        'leads.imported',
        [
          created + ' created',
          updated + ' updated',
          duplicates.length + ' unchanged duplicates skipped',
          ...(evenAuditNote ? [evenAuditNote] : assignedIds.length ? [assignedIds.length + ' assigned'] : []),
          ...(contactsAdded ? [contactsAdded + ' contacts added'] : []),
          ...options.notes,
        ].join('; ') + '.',
      );
      if (created || updated)
        notifyProject(
          db,
          project.id,
          'leads_imported',
          `Leads imported: ${created} new, ${updated} updated`,
        );
    }
    return {
      updated,
      created,
      skipped: duplicates.length,
      duplicates,
      created_ids: createdIds,
      outcomes,
      assigned_by_person: assignedByPerson,
      contacts_added: contactsAdded,
    };
  })();
}

/**
 * Chosen rows arrive as one JSON body, which for a full 5,000-row file is far above the 1 MB
 * every other route accepts: the file itself may be 4 MB, an .xlsx is compressed, and JSON
 * repeats each field name on every row. That route parses its own body (app.ts skips it), and
 * only after sign-in and a project check, so nobody can make the server read 16 MB anonymously.
 */
export const importRowsPath = /^\/api\/projects\/[^/]+\/leads\/import\/rows\/?$/i;
const importRowsBodyLimit = '16mb';

const rowsSchema = z
  .object({
    leads: z.array(z.record(z.string(), z.unknown())).min(1).max(importLimits.rows),
    list_name: listNameSchema,
    on_duplicate: z.enum(['skip', 'update']).default('skip'),
    assign_to: z.number().int().positive().nullable().optional(),
    assign_mode: z.literal('even').optional(),
    reassign_existing: z.boolean().optional(),
    lane: z.string().trim().min(1).max(40).nullable().optional(),
    channel: z.string().trim().min(1).max(40).nullable().optional(),
    // What the quick screen left out, for the audit line. Counts only: rejected rows are never sent.
    screened: z
      .object({
        rejected: z.number().int().min(0).max(importLimits.rows),
        unclear: z.number().int().min(0).max(importLimits.rows),
      })
      .strict()
      .optional(),
  })
  .strict();

export function installLeadImport(
  app: Express,
  options: {
    db: DB;
    secrets: Secrets;
    getProject: (db: DB, id: number, user: User) => Project;
    generate: Generate;
    /** True when an AI provider can be called: a saved key, or a model a test injected. */
    aiReady: (id: number) => boolean;
    /** The quick screen through Jev when a Jev key is set; null means use the chat model. */
    screenWithJev?: (
      projectId: number,
      rubric: Rubric,
      leads: ImportLead[],
    ) => Promise<ScreenResult[] | null>;
    upload: RequestHandler;
    fileLimit: RequestHandler;
  },
) {
  const { db, getProject } = options;
  const trainingReady = (project: Project) =>
    Boolean(project.active_version) && project.revision === project.trained_revision;
  // Its own budget rather than the shared qualification one: a 600-row file is only 15 batches, but
  // a full 5,000-row file is 125, and screening a list must not use up the qualification that
  // follows it. 150 batches is one full file with room to stop and carry on.
  const screenLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 150,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error:
        'Quick-screen limit reached (150 batches of 40 rows per 15 minutes). Wait, then screen the rest.',
    },
  });

  /**
   * Distinct database names previously uploaded into this project, newest first, for the picker.
   */
  app.get('/api/projects/:projectId/leads/import/lists', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const rows = db
      .prepare(
        `SELECT intake_detail
         FROM leads
         WHERE project_id=? AND intake_channel='database' AND intake_detail<>''
         GROUP BY intake_detail
         ORDER BY MAX(id) DESC
         LIMIT 50`,
      )
      .all(project.id) as Array<{ intake_detail: string }>;
    res.json({ lists: rows.map((row) => row.intake_detail) });
  });

  /**
   * Reads and checks a file exactly as the import does, and saves nothing: the rows that can be
   * imported, the ones that cannot and why, and which companies are already in this project.
   */
  app.post(
    '/api/projects/:projectId/leads/import/preview',
    options.fileLimit,
    options.upload,
    async (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      if (!req.file) throw new HttpError(400, 'Choose a file to import.');
      const parsePositive = (v: unknown) => {
        const n = Number(v);
        return Number.isInteger(n) && n > 0 ? n : undefined;
      };
      const str = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 120) : '');
      const readOpts: ImportReadOptions = {
        sheet: str(req.body?.sheet) || undefined,
        rowStart: parsePositive(req.body?.row_start),
        rowEnd: parsePositive(req.body?.row_end),
        filterCity: str(req.body?.filter_city) || undefined,
        filterIndustry: str(req.body?.filter_industry) || undefined,
        filterRole: str(req.body?.filter_role) || undefined,
        filterQuery: str(req.body?.filter_query) || undefined,
        sliceToLimit: true,
      };
      const fileData = await readImportFile(req.file.originalname, req.file.buffer, readOpts);
      const raw = fileData.rows;
      const { leads, lines: localLines, problems, warnings } = mapImportRows(raw, checkImportLead);
      // Map local row index back to original file line numbers so filtered slices keep real line refs.
      const lines = localLines.map((localLine) => fileData.lineNumbers[localLine - 2] ?? localLine);
      requireImportable(leads.length, problems);
      const columns = [...new Set(raw.flatMap((row) => Object.keys(row)))].filter(Boolean);
      const repeats = repeatedRows(leads, lines);
      const groupedContacts = groupRepeatedContacts(leads, lines, repeats);
      const targetAssignee = parsePositive(req.body?.assign_to);
      const crossProjectByDomain = findCrossProjectDomains(
        db,
        req.user,
        project.id,
        leads.map((l) => websiteKey(l.website)).filter(Boolean),
      );
      const previewRows = leads.map(({ derived_name, ...lead }, i) => {
        const duplicate = findDuplicate(db, project.id, lead);
        const wKey = websiteKey(lead.website);
        const otherProjects = wKey ? (crossProjectByDomain.get(wKey) ?? []) : [];
        const missing: MissingContactField[] = [];
        if (!lead.contact_name.trim()) missing.push('contact_name');
        if (!lead.contact_email.trim()) missing.push('contact_email');
        if (!lead.contact_phone.trim()) missing.push('contact_phone');
        return {
          row: lines[i],
          lead,
          ...(derived_name && { derived_name }),
          cells: columns.map((column) => raw[localLines[i] - 2][column] ?? ''),
          missing,
          // With its current status and score, which the import keeps.
          duplicate: duplicate ? existingStanding(db, project, duplicate) : null,
          ...(otherProjects.length ? { other_projects: otherProjects.map((p) => p.name) } : {}),
          repeat_of: repeats[i],
        };
      });
      const missingCounts = { contact_email: 0, contact_phone: 0 };
      for (const row of previewRows) {
        if (row.duplicate || row.repeat_of) continue;
        if (row.missing.includes('contact_email')) missingCounts.contact_email++;
        if (row.missing.includes('contact_phone')) missingCounts.contact_phone++;
      }
      const ownedIds = new Set<number>();
      for (const row of previewRows) {
        const dup = row.duplicate;
        const owner = dup && 'assigned_to' in dup ? dup.assigned_to : undefined;
        if (!dup || owner == null) continue;
        if (targetAssignee !== undefined && owner === targetAssignee) continue;
        ownedIds.add(dup.id);
      }
      const preview: ImportPreview = {
        total: raw.length,
        total_in_file: fileData.totalInFile,
        matched_count: fileData.matchedCount,
        truncated: fileData.truncated,
        ...(fileData.sheets ? { sheets: fileData.sheets, active_sheet: fileData.activeSheet } : {}),
        ...(groupedContacts ? { grouped_contacts: groupedContacts } : {}),
        columns,
        rows: previewRows,
        missing_counts: missingCounts,
        owned_by_others: ownedIds.size,
        problems,
        warnings,
        screening: !trainingReady(project)
          ? {
              available: false,
              reason:
                'Publish the current training first; the quick screen checks rows against it.',
            }
          : !options.aiReady(project.id)
            ? {
                available: false,
                reason: 'No AI provider is set up yet. An administrator can add one in Settings.',
              }
            : { available: true, reason: '' },
      };
      res.json(preview);
    },
  );

  const screenCache = createScreenCache(db);
  /**
   * Quick-screens one batch of rows against the published training. The browser sends the
   * file in batches so it can show progress and stop. A row that is already in this project is
   * answered from the project's own duplicate matching and never reaches the AI. A row screened
   * before against this published version keeps the verdict it got then (server/screen-cache.ts),
   * and identical rows in one batch are asked about once, so the same rows always give the same
   * counts. Nothing about the row itself is stored: only its fingerprint and verdict.
   */
  app.post('/api/projects/:projectId/leads/import/screen', screenLimit, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const body = z
      .object({
        rows: z
          .array(z.unknown())
          .min(1)
          .refine(
            (rows) => rows.length <= screenBatchSize,
            'Send at most ' + screenBatchSize + ' companies at a time.',
          ),
      })
      .strict()
      .parse(req.body);
    const input = z
      .object({
        rows: z.array(importLeadSchema).min(1),
      })
      .strict()
      .parse(body);
    if (!trainingReady(project))
      throw new HttpError(409, 'Publish the current project training before quick-screening rows.');
    const version = db
      .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
      .get(project.id, project.active_version) as { snapshot_json: string };
    const snapshot = JSON.parse(version.snapshot_json) as TrainingSnapshot;
    const trainingVersion = project.active_version!;
    const verdicts: ScreenVerdict[] = [];
    const fingerprints = input.rows.map(screenFingerprint);
    const remembered = screenCache.read(project.id, trainingVersion, fingerprints);
    // One question per distinct row: identical rows in a batch share one answer.
    const pending = new Map<string, { lead: ImportLead; indexes: number[] }>();
    input.rows.forEach((lead, index) => {
      const duplicate = findDuplicate(db, project.id, lead);
      const fingerprint = fingerprints[index];
      const known = remembered.get(fingerprint);
      if (duplicate)
        verdicts[index] = {
          index,
          verdict: 'DUPLICATE',
          reason: 'Already in this project as ' + duplicate.name + '.',
          rule: '',
          duplicate,
        };
      else if (known) verdicts[index] = { index, ...known, reused: true };
      else {
        const entry = pending.get(fingerprint) ?? { lead, indexes: [] };
        entry.indexes.push(index);
        pending.set(fingerprint, entry);
      }
    });
    if (pending.size) {
      const asked = [...pending.values()];
      const rows = asked.map((item) => item.lead);
      // Jev answers each row in about a second; without a Jev key the chat model screens.
      const fast = await options.screenWithJev?.(project.id, snapshot.rubric, rows);
      let results = fast;
      if (!results) {
        const config = projectConfig(db, options.secrets, 'screening', project.id, 'screening');
        claimScreening(db, fundingOf(config));
        results = await screenRows(
          config,
          snapshot.rubric,
          rows,
          meteredGenerate(db, options.generate, {
            op: 'screening',
            feature: 'other',
            task: 'screening',
            projectId: project.id,
            actor: req.user.name,
          }),
        );
      }
      const answers = screenCache.write(
        project.id,
        trainingVersion,
        new Map([...pending.keys()].map((fingerprint, i) => [fingerprint, results[i]])),
      );
      for (const [fingerprint, item] of pending)
        for (const index of item.indexes)
          verdicts[index] = { index, ...answers.get(fingerprint)! };
    }
    res.json({ verdicts });
  });

  /**
   * Imports the rows the person chose after the preview, through the same validation and the
   * same transaction as a file import. Every row is checked before any is written, so one bad
   * row imports nothing.
   */
  app.post(
    '/api/projects/:projectId/leads/import/rows',
    options.fileLimit,
    (req, _res, next) => {
      getProject(db, positiveId(req.params.projectId), req.user);
      next();
    },
    express.json({ limit: importRowsBodyLimit }),
    (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const input = rowsSchema.parse(req.body);
      const assignment = resolveImportAssign(
        db,
        project,
        req.user,
        input.assign_to,
        input.reassign_existing,
        input.assign_mode,
      );
      if (input.lane !== undefined && input.lane !== null && !readLanes(db).includes(input.lane)) {
        throw new HttpError(400, 'Choose a lane from the workspace lanes list.');
      }
      if (
        input.channel !== undefined &&
        input.channel !== null &&
        !readChannels(db).includes(input.channel)
      ) {
        throw new HttpError(400, 'Choose a channel from the workspace channels list.');
      }
      const leads: ImportLead[] = [];
      const warnings: ImportProblem[] = [];
      input.leads.forEach((candidate, index) => {
        const result = checkImportLead(candidate);
        const name = typeof candidate.name === 'string' ? candidate.name.slice(0, 200) : '';
        if (!result.ok)
          throw new HttpError(
            400,
            'Lead ' +
              (index + 1) +
              (name ? ' (' + name + ')' : '') +
              ': ' +
              result.reason +
              ' Nothing was imported.',
          );
        leads.push(result.value);
        if (result.warning) warnings.push({ row: index + 1, name, reason: result.warning });
      });
      const notes = [warnings.length + ' imported without a usable website'];
      if (input.screened)
        notes.push(
          'quick screen left out ' +
            input.screened.rejected +
            ' rejected and ' +
            input.screened.unclear +
            ' unclear or unscreened rows',
        );
      const { outcomes: _outcomes, ...results } = importLeads(db, {
        project,
        actor: req.user.name,
        actorId: req.user.id,
        via: 'import',
        listName: input.list_name,
        leads,
        onDuplicate: input.on_duplicate,
        assignTo: assignment.assignTo,
        assignMode: assignment.assignMode,
        reassignExisting: assignment.reassignExisting,
        lane: input.lane ?? null,
        channel: input.channel !== undefined ? input.channel : undefined,
        notes,
      });
      res.json({
        ...results,
        total: leads.length,
        warned: warnings.length,
        warnings: warnings.slice(0, 50),
      });
    },
  );
}
