import { setImmediate } from 'node:timers/promises';
import { z } from 'zod';
import { checkEmail, checkPhone } from '../shared/contact-check';
import type { User } from '../shared/types';
import { audit, websiteKey, type DB } from './database';
import { checkImportLead, findDuplicate, importLeads, listNameSchema } from './lead-import';
import type { Position } from './lead-library-csv';
import { LibraryError } from './lead-library-drive';
import { findRequest, otherProjects, type CandidateRow } from './lead-library-find';
import { allowance, checkChoices, overlapReader } from './lead-library-policy';
import { canReach, projectForWork } from './lead-query';
import { notifyProject } from './notifications';
import { HttpError, leadSchema } from './validation';
import { notifyLeadAssignment } from './workspace';

export const addRequest = z
  .object({
    include_overlaps: z.boolean(),
    overlap_exceptions: z.array(z.string().trim().min(1)).max(5000).default([]),
  })
  .strict();

type Candidate = Position & {
  seq: number;
  company_id: string;
  kind: 'fresh' | 'overlap';
  drive_file_id: string;
  row_json: string;
};

type Offset = { drive_file_id: string; drive_modified_at: string; filter_sig: string };
type OverlapReader = ReturnType<typeof overlapReader>;

// Find already normalized the URL, title, mobile fallback and company details.
// Discard invalid optional channels without losing the rest of a usable company.
function checkedRow(row: CandidateRow) {
  const fields = leadSchema.shape;
  const linkedin = (value: string) => {
    const url = value && !/^https?:\/\//i.test(value) ? 'https://' + value : value;
    return fields.company_linkedin.safeParse(url).data ?? '';
  };
  const profile = linkedin(row.contact_linkedin);
  const email = checkEmail(row.contact_email, row.website).ok ? row.contact_email : '';
  const phone = checkPhone(row.contact_phone).ok ? row.contact_phone : '';
  return checkImportLead({
    name: row.name,
    website: row.website,
    country: row.country,
    city: row.city,
    industry: row.industry,
    employee_count: row.employee_count,
    contact_name: row.contact_name,
    contact_role: row.contact_title,
    contact_email: fields.contact_email.safeParse(email).data ?? '',
    contact_phone: fields.contact_phone.safeParse(phone).data ?? '',
    contact_linkedin: row.contact_name && profile.length <= 500 ? profile : '',
    company_email: fields.company_email.safeParse(row.company_email).data ?? '',
    company_phone: fields.company_phone.safeParse(row.company_phone).data ?? '',
    company_linkedin: linkedin(row.company_linkedin),
    address: fields.address.safeParse(row.address).data ?? '',
    list_data: {
      lead_quality: 'Q' + row.quality,
      priority: row.priority,
      sources: row.sources,
      region: row.region,
      revenue: row.revenue,
      founded: row.founded,
    },
  });
}

// Read one row ahead so an exact multiple of 500 can finish in its last
// transaction, even when that transaction consumes the entire day's allowance.
export function selectCandidates(
  db: DB,
  projectId: number,
  id: number,
  viewer: Pick<User, 'id' | 'role'>,
  after: number,
  limit: number,
  includeOverlaps: boolean,
  exceptions: Set<string>,
  review?: {
    reader: OverlapReader;
    visit: (
      candidate: Candidate,
      row: CandidateRow,
      overlap?: ReturnType<OverlapReader['inspect']>,
    ) => void;
  },
) {
  const batch = db
    .prepare(
      `SELECT c.* FROM lead_library_candidates c
    JOIN lead_library_jobs j ON j.id=c.job_id
    WHERE j.project_id=? AND j.id=? AND c.seq>? ORDER BY c.seq LIMIT 501`,
    )
    .all(projectId, id, after) as Candidate[];
  const rows = batch.slice(0, 500).map((candidate) => {
    const row: CandidateRow = JSON.parse(candidate.row_json);
    return { candidate, row, company: candidate.company_id, domain: websiteKey(row.website) };
  });
  const other = otherProjects(db, viewer, projectId, rows);
  const { inspect } = review?.reader ?? overlapReader(db, viewer);
  const ledger = db.prepare(
    'SELECT lead_id FROM lead_library_ledger WHERE project_id=? AND company_id=?',
  );
  const positions = new Map<string, Candidate>();
  const selected = [];
  let last = after;
  let already = 0,
    deleted = 0,
    ambiguous = 0,
    failed = 0,
    processed = 0;
  for (const item of rows) {
    const { row, candidate, company } = item;
    if (!review && selected.length === limit) break;
    last = candidate.seq;
    processed++;
    // Inspect live matches as the approver, including overlaps that appeared after Find.
    const ids = other(item);
    const overlap =
      candidate.kind === 'overlap' || ids.length ? inspect(company, row, ids) : undefined;
    review?.visit(candidate, row, overlap);
    if (selected.length === limit) continue;
    positions.set(candidate.drive_file_id, candidate);
    const prior = ledger.get(projectId, company) as { lead_id: number | null } | undefined;
    if (prior) {
      already++;
      if (prior.lead_id === null) deleted++;
      continue;
    }
    const checked = checkedRow(row);
    if (!checked.ok) {
      failed++;
      continue;
    }
    try {
      if (findDuplicate(db, projectId, checked.value, true)) {
        already++;
        continue;
      }
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 409)) throw error;
      ambiguous++;
      continue;
    }
    if (overlap && (!includeOverlaps || (overlap.restricted && !exceptions.has(company)))) continue;
    selected.push({
      company,
      lead: checked.value,
      websiteOnly: !row.has_contact,
      row,
      hidden: overlap?.unseen,
    });
  }
  return {
    selected,
    last,
    processed,
    more: processed < batch.length,
    positions,
    already,
    deleted,
    ambiguous,
    failed,
  };
}

// A conditional terminal transition makes the summary exactly once, including
// after a restart. Only committed, still-owned leads can produce assignment links.
export function finishAdd(db: DB, project: number, id: number, stamp: string, error = '') {
  db.transaction(() => {
    const job = db
      .prepare(
        `UPDATE lead_library_jobs SET status=?,last_error=?,updated_at=?,finished_at=?
      WHERE project_id=? AND id=? AND status='ADDING'
      RETURNING started_by,added,already_in_project,skipped,ambiguous,failed,in_other_projects`,
      )
      .get(error ? 'FAILED' : 'DONE', error, stamp, stamp, project, id) as
      Record<string, number> | undefined;
    if (!job) return;
    const { started_by, ...counts } = job;
    audit(
      db,
      project,
      'Lead Library',
      'leads.imported',
      JSON.stringify({ job_id: id, ...counts }),
      started_by,
    );
    notifyProject(
      db,
      project,
      'leads_imported',
      `Lead Library${error ? ' stopped' : ''}: ${job.added} added, ${job.skipped} skipped`,
    );
    const groups = db
      .prepare(
        `SELECT p.name,l.assigned_to,min(l.id) AS lead,count(DISTINCT l.id) AS total
      FROM lead_library_ledger g JOIN leads l ON l.project_id=g.project_id AND l.id=g.lead_id
      JOIN projects p ON p.id=l.project_id
      WHERE g.project_id=? AND g.job_id=? AND l.assigned_to IS NOT NULL
        AND p.archived_at IS NULL AND l.archived_at IS NULL GROUP BY l.assigned_to`,
      )
      .all(project, id) as { name: string; assigned_to: number; lead: number; total: number }[];
    for (const group of groups)
      notifyLeadAssignment(
        db,
        { id: project, name: group.name },
        group.lead,
        group.total,
        group.assigned_to,
        'Lead Library',
      );
  }).immediate();
}

export function activeStarter(db: DB, projectId: number, id: number, status: 'READY' | 'ADDING') {
  const starter = db
    .prepare(
      `SELECT a.id,a.role,a.name,j.added FROM accounts a
      JOIN lead_library_jobs j ON j.started_by=a.id JOIN projects p ON p.id=j.project_id
      WHERE j.project_id=? AND j.id=? AND j.status=? AND a.active=1 AND a.password_set=1
      AND a.removed_at IS NULL AND a.role IN ('admin','researcher') AND p.archived_at IS NULL`,
    )
    .get(projectId, id, status) as
    (Pick<User, 'id' | 'role' | 'name'> & { added: number }) | undefined;
  return starter && canReach(db, starter, projectId) ? starter : undefined;
}

export async function runAdd(
  db: DB,
  clock: () => number,
  projectId: number,
  id: number,
  input: z.infer<typeof addRequest>,
  viewer: Pick<User, 'id' | 'role'>,
  bulkReady?: () => boolean,
) {
  const exceptions = new Set(input.overlap_exceptions);
  try {
    const job = db
      .prepare(
        `SELECT filters_json,offsets_json,target,bulk_after FROM lead_library_jobs
      WHERE project_id=? AND id=? AND status='ADDING'`,
      )
      .get(projectId, id) as {
      filters_json: string;
      offsets_json: string;
      bulk_after: number;
      target: number;
    };
    const filters = findRequest.parse(JSON.parse(job.filters_json));
    const offsets: Offset[] = JSON.parse(job.offsets_json);
    const files = new Map(offsets.map((file) => [file.drive_file_id, file]));
    const listName = listNameSchema.parse(('Lead Library · ' + filters.service).slice(0, 120));
    const chunk = db.transaction((after: number) => {
      const now = clock();
      const stamp = new Date(now).toISOString();
      const starter = activeStarter(db, projectId, id, 'ADDING');
      const authorized = db
        .prepare(
          `SELECT 1 FROM accounts WHERE id=? AND role=? AND active=1
        AND password_set=1 AND removed_at IS NULL`,
        )
        .get(viewer.id, viewer.role);
      if (!starter || !authorized || (viewer.id !== starter.id && viewer.role !== 'admin'))
        throw new LibraryError('You no longer have access to this project.');
      const project = projectForWork(db, projectId);
      let assignment;
      try {
        assignment = checkChoices(db, project, starter, filters);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        throw new LibraryError('The assignment, lane or channel is no longer available.');
      }
      const { day, remaining } = allowance(db, starter, now);
      if (remaining === 0) throw new LibraryError('No Lead Library allowance left today.');
      const limit = Math.min(job.target - starter.added, remaining ?? job.target);
      const {
        selected,
        last,
        processed,
        more,
        positions,
        deleted,
        ambiguous,
        failed,
        already: existing,
      } = selectCandidates(
        db,
        projectId,
        id,
        viewer,
        after,
        limit,
        input.include_overlaps,
        exceptions,
      );
      let already = existing;
      const result = importLeads(db, {
        project,
        actor: starter.name,
        actorId: starter.id,
        listName,
        leads: selected.map((item) => item.lead),
        onDuplicate: 'skip',
        ...assignment,
        lane: filters.lane,
        channel: filters.channel,
        matchApollo: false,
        deferSummary: true,
        deferAssignment: !!bulkReady,
        notes: [],
      });
      const record = db.prepare(`INSERT INTO lead_library_ledger
        (project_id,company_id,lead_id,job_id,added_at) VALUES(?,?,?,?,?)`);
      // The contact_find_requested trigger queues the site in this same chunk transaction.
      const finding = db.prepare(
        "UPDATE leads SET contact_status='FINDING' WHERE project_id=? AND id=?",
      );
      for (const outcome of result.outcomes) {
        if (outcome.kind !== 'created') {
          already++;
          continue;
        }
        const item = selected[outcome.index];
        if (!record.run(projectId, item.company, outcome.lead_id, id, stamp).changes)
          throw new LibraryError('The import could not save its progress. Try again.');
        if (item.websiteOnly) finding.run(projectId, outcome.lead_id);
      }
      if (result.created)
        db.prepare(
          `INSERT INTO lead_library_usage(account_id,day,companies_added) VALUES(?,?,?)
          ON CONFLICT(account_id,day) DO UPDATE SET companies_added=companies_added+excluded.companies_added`,
        ).run(starter.id, day, result.created);
      // Use the file identity from Find but only the last processed row of
      // this chunk. Find may have scanned well past the requested target.
      const cursor = db.prepare(`INSERT INTO lead_library_cursors
        (project_id,service,drive_file_id,filter_sig,byte_offset,rows_read,drive_modified_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(project_id,service,drive_file_id,filter_sig)
        DO UPDATE SET byte_offset=excluded.byte_offset,rows_read=excluded.rows_read,
        drive_modified_at=excluded.drive_modified_at,updated_at=excluded.updated_at`);
      for (const [fileId, pos] of positions) {
        // A READY switch may have started beyond the other policy's cursor.
        // Leave both positions intact. The ledger skips committed companies.
        if (input.include_overlaps !== filters.include_overlaps) break;
        const file = files.get(fileId)!;
        cursor.run(
          projectId,
          filters.service,
          fileId,
          file.filter_sig,
          pos.byte_offset,
          pos.rows_read,
          file.drive_modified_at,
          stamp,
        );
      }
      db.prepare(
        `UPDATE lead_library_jobs SET added=added+?, skipped=skipped+?,
        already_in_project=already_in_project+?,deleted_before=deleted_before+?,
        ambiguous=ambiguous+?,failed=failed+?,updated_at=? WHERE project_id=? AND id=? AND status='ADDING'`,
      ).run(
        result.created,
        processed - result.created,
        already,
        deleted,
        ambiguous,
        failed,
        stamp,
        projectId,
        id,
      );
      if (bulkReady)
        db.prepare('UPDATE lead_library_jobs SET bulk_after=? WHERE project_id=? AND id=?').run(
          last,
          projectId,
          id,
        );
      if (starter.added + result.created >= job.target || !more) {
        finishAdd(db, projectId, id, stamp);
        return null;
      }
      return last;
    });

    let after: number | null = job.bulk_after;
    while (after !== null) {
      await setImmediate();
      if (!db.open || (bulkReady && !bulkReady())) return;
      after = chunk.immediate(after);
    }
  } catch (error) {
    if (!db.open) return;
    if (!(error instanceof LibraryError))
      console.error(
        '[lead library] Import failed: ' +
          ((error as { code?: string })?.code ?? (error as Error)?.name ?? 'unknown'),
      );
    finishAdd(
      db,
      projectId,
      id,
      new Date(clock()).toISOString(),
      error instanceof LibraryError
        ? error.message
        : 'The import stopped. Companies already added will be skipped next time.',
    );
  }
}
