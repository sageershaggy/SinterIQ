import type { Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { qualificationSample } from '../shared/cost-planner';
import type {
  LibraryCatalog,
  LibraryOverlapDetail,
  LibraryPreviewRow,
} from '../shared/lead-library';
import type { User } from '../shared/types';
import { computeCostMicros, getAiPriceTable } from './ai-cost';
import { qualificationModelHint } from './ai-task-config';
import { adminOnly } from './auth';
import { audit, type DB, type Secrets } from './database';
import { LibraryError, type LibraryDrive } from './lead-library-drive';
import { findRequest, planFiles, runFind } from './lead-library-find';
import { canReach, getProject, projectForWork } from './lead-query';
import { activeStarter, addRequest, finishAdd, runAdd, selectCandidates } from './lead-library-add';
import { allowance, cap, capKey, checkChoices, overlapReader } from './lead-library-policy';
import { HttpError, positiveId } from './validation';

const capInput = z.object({ [capKey]: z.int().nonnegative() }).strict();
const jobs = '/api/projects/:projectId/lead-library/jobs';
const capPath = '/api/lead-library/settings/daily-cap';
const hour = 3600000;

function catalog(db: DB) {
  const files = db
    .prepare(
      `SELECT service,country,has_contact,rows,counts_json FROM lead_library_files
    ORDER BY service,country,has_contact DESC`,
    )
    .all() as {
    service: string;
    country: string;
    has_contact: number;
    rows: number;
    counts_json: string;
  }[];
  const services = new Map<
    string,
    Map<
      string,
      {
        country: string;
        rows: number;
        with: number;
        website_only: number;
        counts: Record<string, number>;
      }
    >
  >();
  for (const f of files) {
    if (!services.has(f.service)) services.set(f.service, new Map());
    const countries = services.get(f.service)!;
    if (!countries.has(f.country))
      countries.set(f.country, {
        country: f.country,
        rows: 0,
        with: 0,
        website_only: 0,
        counts: {},
      });
    const c = countries.get(f.country)!;
    c.rows += f.rows;
    c[f.has_contact ? 'with' : 'website_only'] += f.rows;
    for (const [key, n] of Object.entries(JSON.parse(f.counts_json) as Record<string, number>))
      c.counts[key] = (c.counts[key] ?? 0) + n;
  }
  return [...services].map(([service, countries]) => ({
    service,
    countries: [...countries.values()],
  }));
}

// Nearly every search covers one country, so its key is exact. For the others the company's own
// country name is matched to the catalog key by its letters.
function takenByProject(db: DB, projectId: number) {
  return db
    .prepare(
      `SELECT json_extract(j.filters_json,'$.service') service,
        CASE json_array_length(j.filters_json,'$.countries')
          WHEN 1 THEN json_extract(j.filters_json,'$.countries[0]')
          -- Read the company only when its search does not already name the country.
          ELSE COALESCE((SELECT lower(replace(replace(replace(l.country,' ',''),'-',''),'_',''))
            FROM leads l WHERE l.id=g.lead_id),'') END country,
        count(*) count
      FROM lead_library_ledger g JOIN lead_library_jobs j ON j.id=g.job_id
      WHERE g.project_id=? GROUP BY 1,2`,
    )
    .all(projectId) as NonNullable<LibraryCatalog['taken']>;
}

export function libraryQualificationEstimate(db: DB, model: string, count: number) {
  if (!model) return { count, model, cost_usd: null };
  if (model.startsWith('agy/')) return { count, model, cost_usd: 0 };
  const cost = computeCostMicros(
    count * qualificationSample.input,
    count * qualificationSample.output,
    model,
    getAiPriceTable(db),
  );
  return { count, model, cost_usd: cost === null ? null : cost / 1000000 };
}

function estimate(db: DB, secrets: Secrets, project: number, count: number) {
  try {
    return libraryQualificationEstimate(db, qualificationModelHint(db, secrets, project), count);
  } catch {
    return null; // An unconfigured qualification model must not prevent a library search.
  }
}

function readJob(db: DB, project: number, id: number) {
  const job = db
    .prepare(
      `SELECT id,started_by,status,target,include_overlaps,files_read,scanned,matched,
    already_in_project,deleted_before,in_other_projects,blocked_contacts,added,skipped,ambiguous,
    failed,fresh,overlaps,last_error,started_at,updated_at,ready_at,finished_at
    FROM lead_library_jobs WHERE project_id=? AND id=? AND bulk_run_id IS NULL`,
    )
    .get(project, id) as
    | { id: number; started_by: number; status: string; target: number; include_overlaps: number }
    | undefined;
  if (!job) throw new HttpError(404, 'Lead Library job not found.');
  return { ...job, include_overlaps: !!job.include_overlaps };
}

function result(
  db: DB,
  secrets: Secrets,
  project: number,
  id: number,
  user: User,
  now: number,
  input?: z.infer<typeof addRequest>,
) {
  const job = readJob(db, project, id);
  if (job.status !== 'READY') return job;
  const starter = activeStarter(db, project, id, 'READY');
  const remaining = starter ? allowance(db, starter, now).remaining : 0;
  const limit = Math.min(job.target, remaining ?? job.target);
  const include = input?.include_overlaps ?? job.include_overlaps;
  const exceptions = new Set(input?.overlap_exceptions);
  const reader = overlapReader(db, user);
  const preview: LibraryPreviewRow[] = [];
  const details: LibraryOverlapDetail[] = [];
  const quality: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let hidden = 0;
  let eligible = 0;
  let after = 0;
  for (;;) {
    const batch = selectCandidates(
      db,
      project,
      id,
      user,
      after,
      limit - eligible,
      include,
      exceptions,
      {
        reader,
        visit(candidate, row, overlap) {
          quality[row.quality]++;
          if (!overlap) return;
          const { matches, restricted, unseen } = overlap;
          if (unseen) hidden++;
          if (matches.length)
            details.push({
              seq: candidate.seq,
              ...(user.role === 'admin' && { company_id: candidate.company_id }),
              name: row.name,
              projects: matches,
              restricted,
            });
        },
      },
    );
    eligible += batch.selected.length;
    for (const { row, hidden } of batch.selected) {
      // Hidden overlaps count towards the target and cost without naming them.
      if (hidden || preview.length >= 20) continue;
      const { name, country, city, industry, quality, priority, contact_title } = row;
      preview.push({ name, country, city, industry, quality, priority, contact_title });
    }
    if (!batch.more) break;
    after = batch.last;
  }
  return {
    ...job,
    include_overlaps: include,
    eligible,
    quality,
    preview,
    overlap: { projects: [...reader.projects.values()].filter((p) => p.count), hidden, details },
    qualification_estimate: estimate(db, secrets, project, eligible),
  };
}

export function sweepLibraryJobs(db: DB, now: number, startup = false) {
  const stamp = new Date(now).toISOString();
  if (startup) {
    // A bulk Find can be replayed from the last committed cursor. A bulk Add
    // already has an atomic chunk checkpoint, so keep its candidates.
    db.prepare(
      `UPDATE lead_library_jobs SET status='CANCELLED',updated_at=?,finished_at=?
      WHERE bulk_run_id IS NOT NULL AND status='FINDING'`,
    ).run(stamp, stamp);
    const interrupted = db
      .prepare(
        "SELECT project_id,id FROM lead_library_jobs WHERE status='ADDING' AND bulk_run_id IS NULL",
      )
      .all() as { project_id: number; id: number }[];
    for (const job of interrupted)
      finishAdd(
        db,
        job.project_id,
        job.id,
        stamp,
        'The app restarted. Start the import again. Companies already added will be skipped.',
      );
    db.prepare(
      `UPDATE lead_library_jobs SET status='FAILED',updated_at=?,finished_at=?,
    last_error='The app restarted. Start the import again. Companies already added will be skipped.'
    WHERE status='FINDING'`,
    ).run(stamp, stamp);
  }
  db.prepare(
    `UPDATE lead_library_jobs SET status='EXPIRED',updated_at=?,finished_at=?
    WHERE status='READY' AND bulk_run_id IS NULL AND ready_at<=?`,
  ).run(stamp, stamp, new Date(now - 24 * hour).toISOString());
}

export function reserveSearch(
  db: DB,
  clock: () => number,
  connect: () => LibraryDrive,
  project: number,
  user: User,
  body: unknown,
) {
  const starter = { id: user.id, role: user.role };
  const filters = findRequest.parse(body);
  checkChoices(db, projectForWork(db, project, user), user, filters);
  const { remaining } = allowance(db, user, clock());
  if (remaining === 0) throw new HttpError(409, 'No Lead Library allowance left today.');
  filters.target = Math.min(filters.target, remaining ?? filters.target);
  const drive = connect();
  const countries = planFiles(db, filters);
  const stamp = new Date(clock()).toISOString();
  const created = db
    .prepare(
      `INSERT INTO lead_library_jobs
      (project_id,started_by,status,filters_json,target,include_overlaps,started_at,updated_at)
      VALUES(?,?,'FINDING',?,?,?,?,?) ON CONFLICT DO NOTHING`,
    )
    .run(
      project,
      starter.id,
      JSON.stringify(filters),
      filters.target,
      Number(filters.include_overlaps),
      stamp,
      stamp,
    );
  if (!created.changes)
    throw new HttpError(409, 'You or this project already have an active Lead Library job.');
  const id = Number(created.lastInsertRowid);

  return {
    id,
    run(signal: AbortSignal) {
      return runFind(db, drive, clock, signal, id, project, starter, filters, countries).catch(
        (error) => {
          if (!db.open) return;
          const known = error instanceof LibraryError;
          if (!known && !signal.aborted)
            console.error(
              '[lead library] Search failed: ' +
                (error?.code ?? error?.cause?.code ?? error?.name ?? 'unknown'),
            );
          const message = known ? error.message : 'The Lead Library search failed. Try again.';
          const end = new Date(clock()).toISOString();
          db.prepare(
            `UPDATE lead_library_jobs SET status='FAILED',last_error=?,updated_at=?,finished_at=?
          WHERE project_id=? AND id=? AND status='FINDING'`,
          ).run(message, end, end, project, id);
        },
      );
    },
  };
}

export function claimAdd(db: DB, project: number, id: number, include: boolean, now: number) {
  const claim = db
    .prepare(
      `UPDATE lead_library_jobs SET status='ADDING',include_overlaps=?,updated_at=?
      WHERE project_id=? AND id=? AND status='READY'`,
    )
    .run(Number(include), new Date(now).toISOString(), project, id);
  if (!claim.changes) throw new HttpError(409, 'This search is not ready to add.');
}

export function installLibraryJobs(
  app: Express,
  db: DB,
  secrets: Secrets,
  clock: () => number,
  connect: () => LibraryDrive,
  runTimers: boolean,
) {
  sweepLibraryJobs(db, clock(), true);
  if (runTimers) {
    const timer = setInterval(() => {
      if (!db.open) clearInterval(timer);
      else sweepLibraryJobs(db, clock());
    }, hour);
    timer.unref();
  }
  const running = new Map<number, AbortController>();
  const limit = rateLimit({
    windowMs: hour,
    limit: 10,
    skipFailedRequests: true,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many Lead Library searches. Try again in an hour.' },
  });
  app.get(capPath, adminOnly, (_req, res) => res.json({ [capKey]: cap(db) }));
  app.put(capPath, adminOnly, (req, res) => {
    const input = capInput.parse(req.body);
    db.transaction(() => {
      db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(
        capKey,
        String(input[capKey]),
      );
      audit(db, null, req.user.name, 'settings.lead_library_bda_daily_cap', String(input[capKey]));
    })();
    res.json(input);
  });
  app.get('/api/lead-library/catalog', (req, res) => {
    if (req.user.role === 'sales')
      throw new HttpError(403, 'Sales cannot search the Lead Library.');
    const { daily_cap, remaining } = allowance(db, req.user, clock());
    const asked = req.query.project;
    const taken =
      asked === undefined
        ? undefined
        : takenByProject(db, getProject(db, positiveId(asked), req.user).id);
    res.json({ services: catalog(db), daily_cap, remaining, taken });
  });
  app.get('/api/lead-library/jobs/active', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (req.user.role === 'sales')
      throw new HttpError(403, 'Sales cannot search the Lead Library.');
    const active = db
      .prepare(
        `SELECT j.project_id,j.id FROM lead_library_jobs j
      JOIN projects p ON p.id=j.project_id WHERE j.started_by=? AND p.archived_at IS NULL
      AND j.bulk_run_id IS NULL AND j.status IN ('FINDING','READY','ADDING')`,
      )
      .get(req.user.id) as { project_id: number; id: number } | undefined;
    if (!active || !canReach(db, req.user, active.project_id)) return res.json(null);
    res.json({
      project_id: active.project_id,
      job: result(db, secrets, active.project_id, active.id, req.user, clock()),
    });
  });
  app.use(jobs, (req, res, next) => {
    // salesGuard already refuses these routes; this keeps them closed if that list changes.
    if (req.user.role === 'sales')
      throw new HttpError(403, 'Sales cannot search the Lead Library.');
    res.set('Cache-Control', 'no-store');
    getProject(db, positiveId(req.params.projectId), req.user);
    next();
  });
  app.post(jobs, limit, (req, res) => {
    const project = positiveId(req.params.projectId);
    const { id, run } = reserveSearch(db, clock, connect, project, req.user, req.body);
    const controller = new AbortController();
    running.set(id, controller);
    res.status(202).json(readJob(db, project, id));
    void run(controller.signal).finally(() => running.delete(id));
  });
  app.get(jobs + '/:id', (req, res) => {
    res.json(
      result(
        db,
        secrets,
        positiveId(req.params.projectId),
        positiveId(req.params.id),
        req.user,
        clock(),
      ),
    );
  });
  function approval(project: number, id: number, user: User, body: unknown) {
    const job = readJob(db, project, id);
    if (job.started_by !== user.id && user.role !== 'admin')
      throw new HttpError(403, 'Only the starter or a Manager may add these companies.');
    const input = addRequest.parse(body);
    if (input.overlap_exceptions.length && user.role !== 'admin')
      throw new HttpError(403, 'Only a Manager may allow protected overlaps.');
    return input;
  }
  app.post(jobs + '/:id/preview', (req, res) => {
    const project = positiveId(req.params.projectId);
    const id = positiveId(req.params.id);
    const input = approval(project, id, req.user, req.body);
    res.json(result(db, secrets, project, id, req.user, clock(), input));
  });
  app.post(jobs + '/:id/add', (req, res) => {
    const project = positiveId(req.params.projectId);
    const id = positiveId(req.params.id);
    const input = approval(project, id, req.user, req.body);
    const now = clock();
    sweepLibraryJobs(db, now);
    claimAdd(db, project, id, input.include_overlaps, now);
    res.status(202).json(readJob(db, project, id));
    void runAdd(db, clock, project, id, input, req.user);
  });
  app.post(jobs + '/:id/cancel', (req, res) => {
    const project = positiveId(req.params.projectId);
    const id = positiveId(req.params.id);
    const job = readJob(db, project, id);
    if (job.started_by !== req.user.id && req.user.role !== 'admin')
      throw new HttpError(403, 'Only the starter or a Manager may cancel this search.');
    const end = new Date(clock()).toISOString();
    if (
      !db
        .prepare(
          `UPDATE lead_library_jobs SET status='CANCELLED',updated_at=?,finished_at=?
      WHERE project_id=? AND id=? AND status IN ('FINDING','READY')`,
        )
        .run(end, end, project, id).changes
    )
      throw new HttpError(409, 'This search cannot be cancelled.');
    running.get(id)?.abort();
    res.json(readJob(db, project, id));
  });
  return () => {
    for (const controller of running.values()) controller.abort();
  };
}
