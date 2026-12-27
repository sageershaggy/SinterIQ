import type { Express, RequestHandler } from 'express';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import type {
  ApolloIndexSource,
  ApolloIndexStats,
  ApolloIndexUploadResult,
  ApolloMatchResult,
} from '../shared/apollo-index';
import { checkEmail, checkPhone } from '../shared/contact-check';
import { buildContactFieldSources, classifyRole } from '../shared/research';
import { titleCase } from '../shared/text-format';
import type { Project, User } from '../shared/types';
import { adminOnly } from './auth';
import { contactsErased } from './contact-owner';
import { resolveContactSearch } from './contact-resolution';
import { audit, nameKey, now, websiteKey, type DB } from './database';
import { recordFieldChanges } from './field-history';
import { parseWorkbookWithSheets } from './import';
import { HttpError, positiveId } from './validation';

/**
 * Workspace-local Apollo Contact Index.
 *
 * Lets an administrator upload purchased offline Apollo CSV/XLSX databases once into SQLite.
 * Indexed by normalized company website domain and company name so every newly discovered or
 * imported lead automatically receives matching MD/CEO/GM contacts (email, phone, LinkedIn)
 * in milliseconds with $0 external API cost and zero PII sent to any AI model.
 */
export function installApolloIndexSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_apollo_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      website TEXT NOT NULL DEFAULT '',
      website_key TEXT NOT NULL DEFAULT '',
      contact_name TEXT NOT NULL,
      contact_key TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '',
      role_category TEXT NOT NULL DEFAULT 'other',
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      profile_url TEXT NOT NULL DEFAULT '',
      source_file TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE(name_key, website_key, contact_key)
    );
    CREATE INDEX IF NOT EXISTS apollo_idx_website ON workspace_apollo_contacts(website_key);
    CREATE INDEX IF NOT EXISTS apollo_idx_name ON workspace_apollo_contacts(name_key);
    CREATE INDEX IF NOT EXISTS apollo_idx_source ON workspace_apollo_contacts(source_file);
  `);
  // Some installations already ran the lead-only hostname migration. Keep
  // the canonical contact on conflict and fill its gaps before dropping a copy.
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM meta WHERE key='canonical_apollo_keys_v1'").get()) return;
    db.exec(`UPDATE OR IGNORE workspace_apollo_contacts
      SET website_key=rtrim(website_key,'.') WHERE website_key LIKE '%.'`);
    const merge = db.prepare(`
      UPDATE workspace_apollo_contacts AS keep SET
        email=coalesce(nullif(keep.email,''),old.email),
        phone=coalesce(nullif(keep.phone,''),old.phone),
        profile_url=coalesce(nullif(keep.profile_url,''),old.profile_url),
        role=coalesce(nullif(keep.role,''),old.role),
        role_category=CASE WHEN keep.role='' THEN old.role_category ELSE keep.role_category END,
        website=coalesce(nullif(keep.website,''),old.website),
        source_file=coalesce(nullif(keep.source_file,''),old.source_file)
      FROM workspace_apollo_contacts AS old
      WHERE old.id=? AND keep.website_key=rtrim(old.website_key,'.')
        AND keep.name_key=old.name_key AND keep.contact_key=old.contact_key`);
    const remove = db.prepare('DELETE FROM workspace_apollo_contacts WHERE id=?');
    const collisions = db
      .prepare("SELECT id FROM workspace_apollo_contacts WHERE website_key LIKE '%.' ORDER BY id")
      .pluck()
      .all();
    for (const id of collisions) {
      if (merge.run(id).changes !== 1) throw new Error('Apollo hostname migration conflict.');
      remove.run(id);
    }
    db.exec("INSERT INTO meta(key,value) VALUES('canonical_apollo_keys_v1','1')");
  }).immediate();
}

const normalizeHeader = (header: string) =>
  header
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

const firstOf = (value: string) => value.split(/[,;|]/)[0].trim();

const contactKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function seniorityScore(role: string): number {
  const r = role.toLowerCase();
  if (/\b(ceo|chief executive|founder|co-founder|owner|managing director|\bmd\b|president|chairman)\b/.test(r))
    return 5;
  if (/\b(general manager|\bgm\b|coo|cfo|cto|cmo|chief|partner|principal)\b/.test(r)) return 4;
  if (/\b(director|vp|vice president|head of|procurement head|commercial head)\b/.test(r)) return 3;
  if (/\b(manager|lead|procurement|purchasing|buyer)\b/.test(r)) return 2;
  return 1;
}

const ALIASES = {
  company: ['company_name', 'company', 'name', 'organisation', 'organization', 'account_name', 'company_name_for_emails'],
  website: ['website', 'company_website', 'url', 'domain', 'web', 'company_url'],
  contact_name: ['contact_name', 'contact_person', 'full_name', 'person_name', 'contact'],
  first_name: ['first_name', 'contact_first_name', 'given_name'],
  last_name: ['last_name', 'contact_last_name', 'family_name', 'surname'],
  role: ['title', 'designation', 'job_title', 'contact_role', 'role', 'position', 'person_title'],
  email: ['email', 'work_email', 'contact_email', 'corporate_email', 'personal_email', 'direct_email', 'email_address', 'emails'],
  phone: ['mobile_phone', 'work_direct_phone', 'direct_phone', 'direct_mobile', 'contact_phone', 'mobile', 'corporate_phone', 'phone', 'company_phone', 'telephone'],
  linkedin: ['person_linkedin_url', 'linkedin_url', 'contact_linkedin', 'linkedin_profile', 'linkedin_profile_url', 'linkedin', 'profile_url'],
};

function pickField(row: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    const v = row[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function cleanProfile(raw: string): string {
  const val = firstOf(raw);
  if (!val) return '';
  const withScheme = /^https?:\/\//i.test(val) ? val : 'https://' + val;
  try {
    const u = new URL(withScheme);
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.')) return '';
    return u.href.slice(0, 500);
  } catch {
    return '';
  }
}

export function apolloIndexStats(db: DB): ApolloIndexStats {
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS total_contacts,
              COUNT(DISTINCT COALESCE(NULLIF(website_key, ''), name_key)) AS total_companies
       FROM workspace_apollo_contacts`,
    )
    .get() as { total_contacts: number; total_companies: number };
  const sources = db
    .prepare(
      `SELECT source_file,
              COUNT(*) AS contacts,
              COUNT(DISTINCT COALESCE(NULLIF(website_key, ''), name_key)) AS companies,
              MAX(created_at) AS uploaded_at
       FROM workspace_apollo_contacts
       GROUP BY source_file
       ORDER BY uploaded_at DESC`,
    )
    .all() as ApolloIndexSource[];
  return {
    total_contacts: Number(totals?.total_contacts || 0),
    total_companies: Number(totals?.total_companies || 0),
    sources,
  };
}

export async function indexApolloFile(
  db: DB,
  filename: string,
  buffer: Buffer,
  actor: string,
): Promise<ApolloIndexUploadResult> {
  const ext = (/\.[a-z0-9]+$/i.exec(filename)?.[0] || '').toLowerCase();
  if (!['.csv', '.tsv', '.txt', '.xlsx'].includes(ext)) {
    throw new HttpError(400, 'Upload an Apollo CSV, TSV, or Excel (.xlsx) file.');
  }
  if (buffer.length > 50_000_000) {
    throw new HttpError(413, 'Apollo index files must be smaller than 50 MB.');
  }

  let rawRows: Record<string, string>[];
  if (ext === '.xlsx') {
    rawRows = (await parseWorkbookWithSheets(buffer, { maxRows: 100_000 })).rows;
  } else {
    let decoded: string;
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      throw new HttpError(400, 'CSV file must be UTF-8 encoded.');
    }
    try {
      rawRows = parse(decoded, {
        columns: (headers: string[]) => headers.map(normalizeHeader),
        delimiter: ext === '.tsv' ? ['\t'] : [',', ';', '\t'],
        bom: true,
        trim: true,
        skip_empty_lines: true,
        relax_column_count: true,
        max_record_size: 100_000,
      }) as Record<string, string>[];
    } catch {
      throw new HttpError(400, 'Could not parse the CSV table. Check headers and quoting.');
    }
  }

  if (!rawRows.length) throw new HttpError(400, 'That file has no data rows.');

  const sourceFile = filename.trim().slice(0, 180) || 'apollo.csv';
  const stamp = now();
  let contactsAdded = 0;
  let rowsSkipped = 0;

  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO workspace_apollo_contacts
      (company_name,name_key,website,website_key,contact_name,contact_key,role,role_category,email,phone,profile_url,source_file,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );

  db.transaction(() => {
    for (const row of rawRows) {
      const company = pickField(row, ALIASES.company).slice(0, 200);
      const nk = nameKey(company);
      let site = pickField(row, ALIASES.website);
      if (site && !/^https?:\/\//i.test(site)) site = 'https://' + site;
      const wk = websiteKey(site);
      if (!nk && !wk) {
        rowsSkipped++;
        continue;
      }

      let person = pickField(row, ALIASES.contact_name);
      if (!person) {
        const first = pickField(row, ALIASES.first_name);
        const last = pickField(row, ALIASES.last_name);
        person = [first, last].filter(Boolean).join(' ').trim();
      }
      const emailRaw = firstOf(pickField(row, ALIASES.email));
      const emailCheck = checkEmail(emailRaw, site);
      const email = emailCheck.ok ? emailRaw.slice(0, 200) : '';
      if (!person && !email) {
        rowsSkipped++;
        continue;
      }
      const displayPerson = titleCase(person || email.split('@')[0].replace(/[._-]+/g, ' ')).slice(0, 120);
      const ck = contactKey(displayPerson);
      if (!ck) {
        rowsSkipped++;
        continue;
      }

      const role = titleCase(pickField(row, ALIASES.role)).slice(0, 120);
      const phoneRaw = firstOf(pickField(row, ALIASES.phone));
      const phoneCheck = checkPhone(phoneRaw);
      const phone = phoneCheck.ok ? phoneRaw.slice(0, 60) : '';
      const profileUrl = cleanProfile(pickField(row, ALIASES.linkedin));

      const res = insertStmt.run(
        titleCase(company || wk).slice(0, 200),
        nk || wk,
        site.slice(0, 253),
        wk,
        displayPerson,
        ck,
        role,
        classifyRole(role),
        email,
        phone,
        profileUrl,
        sourceFile,
        stamp,
      );
      if (res.changes > 0) contactsAdded++;
    }
    audit(
      db,
      null,
      actor,
      'settings.apollo_index_uploaded',
      `Indexed ${contactsAdded} contacts from ${sourceFile} (${rawRows.length} rows read).`,
    );
  })();

  const stats = apolloIndexStats(db);
  return {
    ...stats,
    rows_read: rawRows.length,
    contacts_added: contactsAdded,
    rows_skipped: rowsSkipped,
  };
}

interface IndexedContactRow {
  contact_name: string;
  contact_key: string;
  role: string;
  role_category: string;
  email: string;
  phone: string;
  profile_url: string;
  source_file: string;
}

/**
 * Matches one project lead against the local Apollo index by website domain first, then
 * normalized company name. Appends matched contacts into `lead_contacts` (source_kind='import')
 * and fills blank primary contact slots on the lead without overwriting any existing values or
 * touching qualification status/score.
 */
export function matchApolloForLead(
  db: DB,
  projectId: number,
  leadId: number,
  actor: string,
): number {
  const lead = db
    .prepare(
      'SELECT id,name,name_key,website,website_key,contact_name,contact_role,contact_email,contact_phone FROM leads WHERE id=? AND project_id=?',
    )
    .get(leadId, projectId) as
    | {
        id: number;
        name: string;
        name_key: string;
        website: string;
        website_key: string;
        contact_name: string;
        contact_role: string;
        contact_email: string;
        contact_phone: string;
      }
    | undefined;
  // Erased people do not come back from the list.
  if (!lead || contactsErased(db, projectId, leadId)) return 0;

  let matches: IndexedContactRow[] = [];
  if (lead.website_key) {
    matches = db
      .prepare(
        'SELECT contact_name,contact_key,role,role_category,email,phone,profile_url,source_file FROM workspace_apollo_contacts WHERE website_key=? LIMIT 25',
      )
      .all(lead.website_key) as IndexedContactRow[];
  }
  if (!matches.length && lead.name_key) {
    matches = db
      .prepare(
        'SELECT contact_name,contact_key,role,role_category,email,phone,profile_url,source_file FROM workspace_apollo_contacts WHERE name_key=? LIMIT 25',
      )
      .all(lead.name_key) as IndexedContactRow[];
  }
  if (!matches.length) return 0;

  // Sort highest-seniority decision-makers first.
  matches.sort((a, b) => seniorityScore(b.role) - seniorityScore(a.role));

  let added = 0;
  const stamp = now();
  const insertContact = db.prepare(
    `INSERT OR IGNORE INTO lead_contacts
      (project_id,lead_id,name,name_key,role,role_category,email,phone,profile_url,source_url,source_kind,field_sources_json,evidence,created_at,created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,'import',?,?,?,?)`,
  );

  for (const m of matches) {
    const fieldSourcesJson = JSON.stringify(
      buildContactFieldSources(
        { name: m.contact_name, role: m.role, email: m.email, phone: m.phone, profile_url: m.profile_url },
        'import',
      ),
    );
    const res = insertContact.run(
      projectId,
      leadId,
      m.contact_name,
      m.contact_key,
      m.role,
      m.role_category || classifyRole(m.role),
      m.email,
      m.phone,
      m.profile_url,
      '',
      fieldSourcesJson,
      'Matched from local Apollo database' + (m.source_file ? ` (${m.source_file})` : '') + '.',
      stamp,
      actor,
    );
    if (res.changes > 0) added++;
  }

  // If the lead's primary contact is still blank, fill it from the top decision-maker.
  if (!lead.contact_name.trim() && !lead.contact_email.trim() && matches[0]) {
    const top = matches[0];
    db.prepare(
      'UPDATE leads SET contact_name=?,contact_role=?,contact_email=?,contact_phone=?,updated_at=? WHERE id=? AND project_id=?',
    ).run(
      top.contact_name,
      top.role || lead.contact_role,
      top.email,
      top.phone || lead.contact_phone,
      stamp,
      leadId,
      projectId,
    );
    recordFieldChanges(db, {
      projectId,
      leadId,
      before: { contact_email: lead.contact_email },
      after: { contact_email: top.email },
      origin: 'import',
      actor,
    });
    resolveContactSearch(db, projectId, leadId, {
      contact_email: top.email,
      contact_phone: top.phone || lead.contact_phone,
    });
  }

  return added;
}

export function matchApolloForLeads(
  db: DB,
  projectId: number,
  leadIds: number[],
  actor: string,
): ApolloMatchResult {
  if (!leadIds.length) return { leads_checked: 0, leads_enriched: 0, contacts_added: 0 };
  const hasIndex = db.prepare('SELECT 1 FROM workspace_apollo_contacts LIMIT 1').get();
  if (!hasIndex) return { leads_checked: leadIds.length, leads_enriched: 0, contacts_added: 0 };

  let leadsEnriched = 0;
  let contactsAdded = 0;
  db.transaction(() => {
    for (const id of leadIds) {
      const added = matchApolloForLead(db, projectId, id, actor);
      if (added > 0) {
        leadsEnriched++;
        contactsAdded += added;
      }
    }
  })();
  return {
    leads_checked: leadIds.length,
    leads_enriched: leadsEnriched,
    contacts_added: contactsAdded,
    leads_erased: leadIds.filter((id) => contactsErased(db, projectId, id)).length,
  };
}

export function installApolloIndex(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user?: User) => Project;
    upload: RequestHandler;
    fileLimit: RequestHandler;
  },
) {
  const { db, getProject, upload, fileLimit } = deps;

  app.get('/api/settings/apollo-index', adminOnly, (_req, res) => {
    res.json(apolloIndexStats(db));
  });

  app.post(
    '/api/settings/apollo-index/upload',
    adminOnly,
    fileLimit,
    upload,
    async (req, res) => {
      if (!req.file) throw new HttpError(400, 'Choose an Apollo CSV or XLSX file to index.');
      const result = await indexApolloFile(db, req.file.originalname, req.file.buffer, req.user.name);
      res.status(201).json(result);
    },
  );

  app.delete('/api/settings/apollo-index', adminOnly, (req, res) => {
    const sourceFile = typeof req.query.source_file === 'string' ? req.query.source_file.trim() : '';
    db.transaction(() => {
      if (sourceFile) {
        const resDel = db
          .prepare('DELETE FROM workspace_apollo_contacts WHERE source_file=?')
          .run(sourceFile);
        audit(
          db,
          null,
          req.user.name,
          'settings.apollo_index_cleared',
          `Removed ${resDel.changes} indexed contacts from ${sourceFile}.`,
        );
      } else {
        const resDel = db.prepare('DELETE FROM workspace_apollo_contacts').run();
        audit(
          db,
          null,
          req.user.name,
          'settings.apollo_index_cleared',
          `Cleared local Apollo contact database (${resDel.changes} contacts removed).`,
        );
      }
    })();
    res.json(apolloIndexStats(db));
  });

  /** Project-scoped on-demand matcher: enriches selected leads (or all uncontacted leads) from local Apollo DB. */
  app.post('/api/projects/:projectId/leads/match-apollo', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = z
      .object({
        lead_ids: z.array(z.number().int().positive()).max(500).optional(),
      })
      .strict()
      .parse(req.body ?? {});

    const ids = input.lead_ids?.length
      ? (
          db
            .prepare(
              `SELECT id FROM leads WHERE project_id=? AND id IN (${input.lead_ids.map(() => '?').join(',')})`,
            )
            .all(project.id, ...input.lead_ids) as Array<{ id: number }>
        ).map((r) => r.id)
      : (
          db
            .prepare('SELECT id FROM leads WHERE project_id=? AND archived_at IS NULL LIMIT 500')
            .all(project.id) as Array<{ id: number }>
        ).map((r) => r.id);

    const result = matchApolloForLeads(db, project.id, ids, req.user.name);
    if (result.contacts_added > 0) {
      audit(
        db,
        project.id,
        req.user.name,
        'leads.apollo_matched',
        `Matched ${result.contacts_added} decision-maker(s) across ${result.leads_enriched} lead(s) from local Apollo database.`,
      );
    }
    res.json(result);
  });
}
