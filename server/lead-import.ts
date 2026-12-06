import express, { type Express, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { audit, nameKey, now, websiteKey, type DB, type Secrets } from './database';
import { getAiConfig, type Generate } from './ai';
import { notifyProject } from './notifications';
import { checkedUrl } from './network';
import {
  importCompanyName,
  importLimits,
  listData,
  mapImportRows,
  readImportRows,
  storedListData,
} from './import';
import { screenFingerprint, screenRows, type ScreenResult } from './import-screen';
import { titleCase, titleCasedFields } from '../shared/text-format';
import { createScreenCache } from './screen-cache';
import { HttpError, leadSchema, positiveId } from './validation';
import { importMayReplace, recordFieldChanges } from './field-history';
import {
  screenBatchSize,
  type ImportLead,
  type ImportPreview,
  type ImportProblem,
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
  notes: 'Notes',
  list_data: 'The other columns',
};
/**
 * An imported row's list data, which only the import path accepts: leadSchema stays the lead
 * form's contract, so an edit can neither send nor clear it. Whatever arrives is cleaned by the
 * same rule as a file read (listData), so a hand-made request cannot store personal details.
 */
const listDataSchema = z.record(z.string(), z.union([z.string(), z.number()])).transform(listData);
/** A row as the import path accepts it: the lead form's fields plus its list data. */
const importLeadSchema = leadSchema.extend({ list_data: listDataSchema.default({}) });
type NormalizedImportLead = ImportLead & { derived_name?: true };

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
export function findDuplicate(db: DB, projectId: number, lead: { name: string; website: string }) {
  // Two indexed probes rather than one OR across two columns: SQLite cannot use either of
  // leads_project_name / leads_project_website for the OR, so it scanned the whole project
  // once per imported row — 5,000 rows against 1,200 existing leads is six million rows of
  // scanning inside a single transaction.
  const byKey = (column: string, value: string) =>
    value
      ? (db
          .prepare('SELECT id,name FROM leads WHERE project_id=? AND ' + column + '=? LIMIT 1')
          .get(projectId, value) as { id: number; name: string } | undefined)
      : undefined;
  return (
    byKey('name_key', nameKey(lead.name)) ||
    byKey('website_key', websiteKey(lead.website)) ||
    // A verified rename keeps the original derived name as an import alias.
    (db
      .prepare(
        `SELECT l.id,l.name FROM lead_field_history h JOIN leads l
        ON l.project_id=h.project_id AND l.id=h.lead_id
        WHERE h.project_id=? AND h.field='name' AND h.origin='import'
          AND h.new_value=? COLLATE NOCASE ORDER BY h.id LIMIT 1`,
      )
      .get(projectId, lead.name) as { id: number; name: string } | undefined)
  );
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
      'SELECT status,score,latest_run_id,training_version,qualified_revision,revision,archived_at FROM leads WHERE id=? AND project_id=?',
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
  provenance: { origin: 'import' | 'person'; actor: string },
) {
  const duplicate = findDuplicate(db, projectId, lead);
  if (duplicate) return { duplicate };
  // Scraped lists arrive in lower case. The name, role, industry and place are capitalised as
  // they are stored, so the record reads properly everywhere at once instead of each screen
  // formatting it again. Deduplication is unaffected: name_key and website_key normalise anyway.
  //
  // Only what a list supplied. What a person types is theirs, spelled their way, here and on the
  // lead form afterwards — the CSV export is where every value is presented capitalised.
  if (provenance.origin === 'import') lead = formatImported(lead);
  const id = Number(
    db
      .prepare(
        'INSERT INTO leads (project_id,name,name_key,website,website_key,country,city,industry,employee_count,contact_name,contact_role,contact_email,contact_phone,notes,list_data,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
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
        lead.notes,
        JSON.stringify(lead.list_data ?? {}),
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
    leads: ImportLead[];
    onDuplicate: 'skip' | 'update';
    /** Further counts for the audit line, in words. Counts only: never row contents. */
    notes: string[];
  },
) {
  const { project, leads } = options;
  return db.transaction(() => {
    let updated = 0;
    const createdIds: number[] = [];
    const duplicates: string[] = [];
    for (const lead of leads) {
      const result = insertLead(db, project.id, lead, { origin: 'import', actor: options.actor });
      if (!result.duplicate) {
        createdIds.push(result.id);
        continue;
      }
      // A company already in the project is never created twice, and nothing here touches its
      // status, score, run or review: re-importing a list keeps every earlier qualification.
      if (options.onDuplicate !== 'update') {
        duplicates.push(lead.name);
        continue;
      }
      // Only fill in values the CSV actually carries, so a sparse row never blanks a lead.
      const current = db
        .prepare('SELECT * FROM leads WHERE id=? AND project_id=?')
        .get(result.duplicate.id, project.id) as Omit<Lead, 'list_data'> & { list_data: string };
      const stored = storedListData(current.list_data);
      // A value research verified on the company's website, or one a person typed, outranks the
      // list: the same file imported again must not put the old imported value back.
      const fromList = (field: 'website' | 'country' | 'industry') =>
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
        notes: lead.notes || current.notes,
        // The list's columns merge: a new value replaces the same column, the others stay.
        list_data: JSON.stringify(listData({ ...stored, ...lead.list_data })),
      };
      const changedFields =
        merged.website !== current.website ||
        merged.country !== current.country ||
        merged.industry !== current.industry ||
        merged.notes !== current.notes ||
        merged.list_data !== JSON.stringify(stored);
      if (!changedFields) {
        duplicates.push(lead.name);
        continue;
      }
      db.prepare(
        'UPDATE leads SET website=?,website_key=?,country=?,industry=?,notes=?,list_data=?,revision=revision+1,reviewed=0,updated_at=? WHERE id=? AND project_id=?',
      ).run(
        merged.website,
        websiteKey(merged.website),
        merged.country,
        merged.industry,
        merged.notes,
        merged.list_data,
        now(),
        result.duplicate.id,
        project.id,
      );
      recordFieldChanges(db, {
        projectId: project.id,
        leadId: current.id,
        before: current,
        after: { website: merged.website, country: merged.country, industry: merged.industry },
        origin: 'import',
        actor: options.actor,
      });
      updated++;
    }
    const created = createdIds.length;
    audit(
      db,
      project.id,
      options.actor,
      'leads.imported',
      [
        created + ' created',
        updated + ' updated',
        duplicates.length + ' unchanged duplicates skipped',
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
    return { updated, created, skipped: duplicates.length, duplicates, created_ids: createdIds };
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
    on_duplicate: z.enum(['skip', 'update']).default('skip'),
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
    aiReady: () => boolean;
    /** The quick screen through Jev when a Jev key is set; null means use the chat model. */
    screenWithJev?: (rubric: Rubric, leads: ImportLead[]) => Promise<ScreenResult[] | null>;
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
      const raw = await readImportRows(req.file.originalname, req.file.buffer);
      const { leads, lines, problems, warnings } = mapImportRows(raw, checkImportLead);
      requireImportable(leads.length, problems);
      const columns = [...new Set(raw.flatMap((row) => Object.keys(row)))].filter(Boolean);
      const repeats = repeatedRows(leads, lines);
      const preview: ImportPreview = {
        total: raw.length,
        columns,
        rows: leads.map(({ derived_name, ...lead }, i) => {
          const duplicate = findDuplicate(db, project.id, lead);
          return {
            row: lines[i],
            lead,
            ...(derived_name && { derived_name }),
            // Header is line 1, so line n is raw row n - 2.
            cells: columns.map((column) => raw[lines[i] - 2][column] ?? ''),
            // With its current status and score, which the import keeps.
            duplicate: duplicate ? existingStanding(db, project, duplicate) : null,
            repeat_of: repeats[i],
          };
        }),
        problems,
        warnings,
        screening: !trainingReady(project)
          ? {
              available: false,
              reason:
                'Publish the current training first; the quick screen checks rows against it.',
            }
          : !options.aiReady()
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
    const input = z
      .object({
        rows: z
          .array(importLeadSchema)
          .min(1)
          .max(screenBatchSize, 'Send at most ' + screenBatchSize + ' rows per quick screen.'),
      })
      .strict()
      .parse(req.body);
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
      const fast = await options.screenWithJev?.(snapshot.rubric, rows);
      if (!fast && !options.aiReady())
        throw new HttpError(409, 'Configure an AI provider or a Jev key in Settings first.');
      const results =
        fast ?? (await screenRows(getAiConfig(db, options.secrets), snapshot.rubric, rows, options.generate));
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
      const results = importLeads(db, {
        project,
        actor: req.user.name,
        leads,
        onDuplicate: input.on_duplicate,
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
