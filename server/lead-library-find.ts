import { setImmediate } from 'node:timers/promises';
import { z } from 'zod';
import { publicUrl } from '../shared/public-url';
import type { User } from '../shared/types';
import { hash, nameKey, websiteKey, type DB } from './database';
import { findCrossProjectDomains } from './duplicates';
import { findDuplicate } from './lead-import';
import { canReach } from './lead-query';
import { libraryRows, type LibraryFile, type LibraryRow, type Position } from './lead-library-csv';
import { LibraryError, type LibraryDrive } from './lead-library-drive';
import { HttpError } from './validation';

const label = z.string().trim().min(1).max(255);
const text = z.string().trim().max(255).toLowerCase().default('');
export const findRequest = z
  .object({
    service: label,
    countries: z.array(label).min(1).max(1000),
    contact: z.enum(['with', 'website_only', 'both']),
    quality: z.array(z.int().min(1).max(5)).min(1).max(5),
    priority: z
      .array(z.enum(['A', 'B', 'C']))
      .min(1)
      .max(3),
    text: z.object({ city: text, industry: text }).strict().prefault({}),
    target: z.int().min(1).max(5000),
    lane: z.string().trim().min(1).max(40).nullable().optional(),
    channel: z.string().trim().min(1).max(40).nullable().optional(),
    assign_to: z.int().positive().nullable().optional(),
    assign_mode: z.literal('even').optional(),
    include_overlaps: z.boolean().default(false),
  })
  .strict();
export type Filters = z.infer<typeof findRequest>;
type Starter = Pick<User, 'id' | 'role'>;

export function planFiles(db: DB, filters: Filters) {
  const files = db
    .prepare(
      `SELECT * FROM lead_library_files WHERE service=?
    ORDER BY country,has_contact DESC,part,file_name`,
    )
    .all(filters.service) as LibraryFile[];
  const groups = new Map(
    [...new Set(filters.countries)].map((country) => [
      country,
      { rows: 0, files: [] as LibraryFile[] },
    ]),
  );
  for (const file of files) {
    const group = groups.get(file.country);
    if (
      !group ||
      (filters.contact !== 'both' && Boolean(file.has_contact) !== (filters.contact === 'with'))
    )
      continue;
    group.rows += file.rows;
    group.files.push(file);
  }
  const countries = [...groups.values()].sort((a, b) => a.rows - b.rows);
  if (!countries.some((group) => group.files.length))
    throw new HttpError(409, 'No files match this selection. Check the Lead Library catalog.');
  return countries;
}

function mapped(row: LibraryRow, file: LibraryFile, filters: Filters) {
  const quality = Number(row.lead_quality.trim()[0]);
  const priority = row.priority.trim()[0] as Filters['priority'][number];
  if (
    !filters.quality.includes(quality) ||
    !filters.priority.includes(priority) ||
    !row.city.toLowerCase().includes(filters.text.city) ||
    !(
      row.industry.toLowerCase().includes(filters.text.industry) ||
      row.category.toLowerCase().includes(filters.text.industry)
    )
  )
    return;
  let website = '';
  for (const raw of [row.website.trim(), row.domain.trim()]) {
    if (!raw) continue;
    website = publicUrl(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw)?.href ?? '';
    if (website) break;
  }
  if (!file.has_contact && !website) return;
  return {
    name: row.company_name.trim(),
    website,
    country: row.country.trim(),
    city: row.city.trim(),
    industry: row.industry.trim() || row.category.trim(),
    employee_count: row.size.trim(),
    has_contact: !!file.has_contact,
    contact_name: row.contact_name.trim(),
    contact_title: row.contact_title.trim(),
    contact_email: row.contact_email.trim(),
    contact_phone: row.contact_phone.trim() || row.contact_mobile.trim(),
    contact_linkedin: row.contact_linkedin.trim(),
    company_email: row.company_email.trim(),
    company_phone: row.company_phone.trim(),
    company_linkedin: row.company_linkedin.trim(),
    address: row.address.trim(),
    quality,
    priority,
    region: row.region.trim(),
    revenue: row.revenue.trim(),
    founded: row.founded.trim(),
    sources: row.sources.trim(),
  };
}
export type CandidateRow = NonNullable<ReturnType<typeof mapped>>;
type Match = Position & { company: string; domain: string; row: CandidateRow; keys: string[] };

export const hiddenDomainsSql = `SELECT l.website_key AS key,p.id FROM projects p JOIN leads l ON l.project_id=p.id
      WHERE p.id<>? AND p.archived_at IS NULL AND l.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.account_id=?)
      AND l.website_key IN (SELECT value FROM json_each(?))`;

// Retain IDs internally so an overlap through both keys counts once and visibility can
// be checked against the actual viewer again on every poll. Never return this map.
export function otherProjects(
  db: DB,
  viewer: Starter,
  project: number,
  batch: Pick<Match, 'company' | 'domain'>[],
) {
  const domains = batch.map((m) => m.domain).filter(Boolean);
  const visible = findCrossProjectDomains(db, viewer, project, domains);
  const byDomain = new Map<string, Set<number>>();
  for (const [domain, projects] of visible)
    byDomain.set(domain, new Set(projects.map((p) => p.id)));
  const byCompany = new Map<string, Set<number>>();
  function collect(map: Map<string, Set<number>>, rows: unknown[]) {
    for (const { key, id } of rows as { key: string; id: number }[]) {
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(id);
    }
  }
  // findCrossProjectDomains deliberately omits even the existence of hidden projects.
  if (viewer.role !== 'admin' && domains.length)
    collect(
      byDomain,
      db.prepare(hiddenDomainsSql).all(project, viewer.id, JSON.stringify(domains)),
    );
  collect(
    byCompany,
    db
      .prepare(
        `SELECT g.company_id AS key,p.id FROM lead_library_ledger g JOIN projects p ON p.id=g.project_id
    WHERE p.id<>? AND p.archived_at IS NULL AND g.company_id IN (SELECT value FROM json_each(?))`,
      )
      .all(project, JSON.stringify(batch.map((m) => m.company))),
  );
  return (m: Pick<Match, 'company' | 'domain'>) => [
    ...new Set([...(byDomain.get(m.domain) ?? []), ...(byCompany.get(m.company) ?? [])]),
  ];
}

export async function runFind(
  db: DB,
  drive: LibraryDrive,
  clock: () => number,
  signal: AbortSignal,
  job: number,
  project: number,
  starter: Starter,
  filters: Filters,
  countries: ReturnType<typeof planFiles>,
) {
  const counts = {
    files_read: 0,
    scanned: 0,
    matched: 0,
    already_in_project: 0,
    deleted_before: 0,
    in_other_projects: 0,
    blocked_contacts: 0,
    skipped: 0,
    ambiguous: 0,
    failed: 0,
    fresh: 0,
    overlaps: 0,
  };
  const progress = db.prepare(`UPDATE lead_library_jobs SET
    ${Object.keys(counts)
      .map((k) => k + '=@' + k)
      .join(',')}, updated_at=@now
    WHERE project_id=@project AND id=@job AND status='FINDING'`);
  const stamp = () => new Date(clock()).toISOString();
  const save = () => progress.run({ ...counts, now: stamp(), project, job });
  const live = db.prepare(`SELECT 1 FROM lead_library_jobs j JOIN projects p ON p.id=j.project_id
    JOIN accounts a ON a.id=j.started_by WHERE j.project_id=? AND j.id=? AND j.status='FINDING'
    AND p.archived_at IS NULL AND a.active=1 AND a.password_set=1 AND a.removed_at IS NULL AND a.role=?`);
  function check() {
    signal.throwIfAborted();
    if (!live.get(project, job, starter.role) || !canReach(db, starter, project))
      throw new LibraryError('You no longer have access to this project.');
  }
  const cursor = db.prepare(`SELECT byte_offset, rows_read FROM lead_library_cursors
    WHERE project_id=? AND service=? AND drive_file_id=? AND filter_sig=? AND drive_modified_at=?`);
  const signature = hash(
    JSON.stringify([
      filters.contact,
      [...new Set(filters.quality)].sort(),
      [...new Set(filters.priority)].sort(),
      filters.text.city,
      filters.text.industry,
      filters.include_overlaps,
    ]),
  );
  const offsets: (Position &
    Pick<LibraryFile, 'service' | 'drive_file_id' | 'drive_modified_at'> & {
      filter_sig: string;
    })[] = [];
  const ledger = db.prepare(
    'SELECT lead_id FROM lead_library_ledger WHERE project_id=? AND company_id=?',
  );
  const blocked = db.prepare(`SELECT 1 FROM email_suppressions WHERE recipient=?
    UNION ALL SELECT 1 FROM email_bounces WHERE recipient=? LIMIT 1`);
  const insert = db.prepare(`INSERT INTO lead_library_candidates
    (job_id,seq,company_id,kind,overlap_project_ids,row_json,drive_file_id,byte_offset,rows_read)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  const seen = new Set<string>();
  function match(row: LibraryRow, file: LibraryFile, position: Position): Match | undefined {
    const data = mapped(row, file, filters);
    if (!data) return;
    counts.matched++;
    const company = row.company_id.trim();
    const domain = websiteKey(data.website);
    const name = nameKey(data.name);
    const keys = [
      'id:' + company,
      ...(name ? ['name:' + name] : []),
      ...(domain ? ['site:' + domain] : []),
    ];
    if (keys.some((key) => seen.has(key))) {
      counts.skipped++;
      return;
    }
    const prior = ledger.get(project, company) as { lead_id: number | null } | undefined;
    if (prior) {
      counts.already_in_project++;
      if (prior.lead_id === null) counts.deleted_before++;
      return;
    }
    try {
      if (findDuplicate(db, project, data, true)) {
        counts.already_in_project++;
        return;
      }
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 409)) throw error;
      counts.ambiguous++;
      return;
    }
    for (const key of keys) seen.add(key);
    return {
      company,
      domain,
      keys,
      row: data,
      byte_offset: position.byte_offset,
      rows_read: position.rows_read,
    };
  }

  let shortfall = 0;
  let lastYield = performance.now();
  try {
    for (const [index, country] of countries.entries()) {
      const share =
        Math.floor(filters.target / countries.length) +
        Number(index < filters.target % countries.length) +
        shortfall;
      let needed = share;
      let overlapSlots = Math.min(share, filters.target - counts.overlaps);
      for (const file of country.files) {
        if (!needed) break;
        const { drive_file_id, drive_modified_at, service } = file;
        const previous = cursor.get(
          project,
          service,
          drive_file_id,
          signature,
          drive_modified_at,
        ) as Position | undefined;
        const position = {
          drive_file_id,
          drive_modified_at,
          service,
          filter_sig: signature,
          ...(previous ?? { byte_offset: 0, rows_read: 0 }),
        };
        offsets.push(position);
        const batch: Match[] = [];
        const flush = db.transaction(() => {
          check();
          if (!batch.length) return;
          const overlaps = otherProjects(db, starter, project, batch);
          for (const m of batch) {
            const ids = overlaps(m);
            if (ids.length) {
              counts.in_other_projects++;
              if (!overlapSlots) {
                // Bound the set to retained candidates and the current batch, even
                // if every remaining match in a large file is an overlap.
                for (const key of m.keys) seen.delete(key);
                continue;
              }
              overlapSlots--;
              counts.overlaps++;
            } else {
              needed--;
              counts.fresh++;
            }
            const email = m.row.contact_email.toLowerCase();
            if (email && blocked.get(email, email)) counts.blocked_contacts++;
            insert.run(
              job,
              counts.fresh + counts.overlaps,
              m.company,
              ids.length ? 'overlap' : 'fresh',
              JSON.stringify(ids),
              JSON.stringify(m.row),
              drive_file_id,
              m.byte_offset,
              m.rows_read,
            );
          }
          batch.length = 0;
        });
        for await (const row of libraryRows(drive, file, position, clock, signal, check)) {
          counts.scanned++;
          if (!row) counts.failed++;
          else {
            const candidate = match(row, file, position);
            if (candidate) batch.push(candidate);
          }
          // Never read beyond the row that can fill the fresh share.
          if (batch.length >= Math.min(300, needed) || counts.scanned % 5000 === 0) flush();
          if (counts.scanned % 5000 === 0) save();
          if (!needed) break;
          // Indexed duplicate probes can be much more expensive than skipping
          // a filtered row. Let other requests run sooner on a busy database.
          if (
            counts.scanned % 2000 === 0 ||
            (counts.scanned % 50 === 0 && performance.now() - lastYield >= 25)
          ) {
            await setImmediate();
            check();
            lastYield = performance.now();
          }
        }
        flush();
        counts.files_read++;
      }
      shortfall = needed;
    }
    db.transaction(() => {
      check();
      save();
      db.prepare(
        `UPDATE lead_library_jobs SET status='READY',ready_at=updated_at,offsets_json=?
        WHERE project_id=? AND id=? AND status='FINDING'`,
      ).run(JSON.stringify(offsets), project, job);
    }).immediate();
  } catch (error) {
    if (db.open) save();
    throw error;
  }
}
