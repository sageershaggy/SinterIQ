import type { Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { qualificationSample } from '../shared/cost-planner';
import type { User } from '../shared/types';
import { computeCostMicros, getAiPriceTable } from './ai-cost';
import { aiConfigForTask } from './ai-task-config';
import { adminOnly } from './auth';
import { audit, type DB, type Secrets } from './database';
import { LibraryError, type LibraryDrive } from './lead-library-drive';
import { findRequest, planFiles, runFind, type CandidateRow } from './lead-library-find';
import { getProject } from './lead-query';
import { addRequest, finishAdd, runAdd } from './lead-library-add';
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

function estimate(db: DB, secrets: Secrets, count: number) {
  try {
    const { model } = aiConfigForTask(db, secrets, 'qualification');
    const cost = computeCostMicros(
      count * qualificationSample.input,
      count * qualificationSample.output,
      model,
      getAiPriceTable(db),
    );
    return { count, model, cost_usd: cost === null ? null : cost / 1000000 };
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
    FROM lead_library_jobs WHERE project_id=? AND id=?`,
    )
    .get(project, id) as
    | { id: number; started_by: number; status: string; target: number; include_overlaps: number }
    | undefined;
  if (!job) throw new HttpError(404, 'Lead Library job not found.');
  return { ...job, include_overlaps: !!job.include_overlaps };
}

function result(db: DB, secrets: Secrets, project: number, id: number, user: User) {
  const job = readJob(db, project, id);
  if (job.status !== 'READY') return job;
  const { projects, inspect } = overlapReader(db, user);
  const candidates = db.prepare(`SELECT c.seq,c.company_id,c.kind,c.overlap_project_ids,c.row_json
    FROM lead_library_candidates c JOIN lead_library_jobs j ON c.job_id=j.id
    WHERE j.project_id=? AND j.id=? ORDER BY c.seq`);
  const preview = [];
  const details = [];
  const quality: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let hidden = 0;
  let selected = 0;
  for (const c of candidates.iterate(project, id) as Iterable<{
    seq: number;
    company_id: string;
    kind: string;
    overlap_project_ids: string;
    row_json: string;
  }>) {
    const row: CandidateRow = JSON.parse(c.row_json);
    const { name, country, city, industry, priority, contact_title } = row;
    const summary = {
      name,
      country,
      city,
      industry,
      quality: row.quality,
      priority,
      contact_title,
    };
    quality[row.quality]++;
    if (c.kind === 'overlap') {
      const ids: number[] = JSON.parse(c.overlap_project_ids);
      const { matches, restricted, unseen } = inspect(c.company_id, row, ids);
      if (unseen) hidden++;
      if (matches.length)
        details.push({
          seq: c.seq,
          ...(user.role === 'admin' && { company_id: c.company_id }),
          name,
          projects: matches,
          restricted,
        });
      if (!job.include_overlaps || restricted) continue;
      // Count hidden overlaps towards the target and cost without naming them.
      if (unseen) {
        if (selected < job.target) selected++;
        continue;
      }
    }
    if (selected >= job.target) continue;
    selected++;
    if (preview.length < 20) preview.push(summary);
  }
  return {
    ...job,
    quality,
    preview,
    overlap: { projects: [...projects.values()].filter((p) => p.count), hidden, details },
    qualification_estimate: estimate(db, secrets, selected),
  };
}

export function sweepLibraryJobs(db: DB, now: number, startup = false) {
  const stamp = new Date(now).toISOString();
  if (startup) {
    const interrupted = db
      .prepare("SELECT project_id,id FROM lead_library_jobs WHERE status='ADDING'")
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
    WHERE status='READY' AND ready_at<=?`,
  ).run(stamp, stamp, new Date(now - 24 * hour).toISOString());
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
    res.json({ services: catalog(db), daily_cap, remaining });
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
    const starter = { id: req.user.id, role: req.user.role };
    const filters = findRequest.parse(req.body);
    checkChoices(db, getProject(db, project, req.user), req.user, filters);
    const { remaining } = allowance(db, req.user, clock());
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
    const controller = new AbortController();
    running.set(id, controller);
    res.status(202).json(readJob(db, project, id));
    void runFind(db, drive, clock, controller.signal, id, project, starter, filters, countries)
      .catch((error) => {
        if (!db.open) return;
        const message =
          error instanceof LibraryError
            ? error.message
            : 'The Lead Library search failed. Try again.';
        const end = new Date(clock()).toISOString();
        db.prepare(
          `UPDATE lead_library_jobs SET status='FAILED',last_error=?,updated_at=?,finished_at=?
          WHERE project_id=? AND id=? AND status='FINDING'`,
        ).run(message, end, end, project, id);
      })
      .finally(() => running.delete(id));
  });
  app.get(jobs + '/:id', (req, res) => {
    res.json(
      result(db, secrets, positiveId(req.params.projectId), positiveId(req.params.id), req.user),
    );
  });
  app.post(jobs + '/:id/add', (req, res) => {
    const project = positiveId(req.params.projectId);
    const id = positiveId(req.params.id);
    const job = readJob(db, project, id);
    if (job.started_by !== req.user.id && req.user.role !== 'admin')
      throw new HttpError(403, 'Only the starter or a Manager may add these companies.');
    const input = addRequest.parse(req.body);
    if (input.overlap_exceptions.length && req.user.role !== 'admin')
      throw new HttpError(403, 'Only a Manager may allow protected overlaps.');
    const now = clock();
    sweepLibraryJobs(db, now);
    const claim = db
      .prepare(
        `UPDATE lead_library_jobs SET status='ADDING',include_overlaps=?,updated_at=?
      WHERE project_id=? AND id=? AND status='READY'`,
      )
      .run(Number(input.include_overlaps), new Date(now).toISOString(), project, id);
    if (!claim.changes) throw new HttpError(409, 'This search is not ready to add.');
    res.status(202).json(readJob(db, project, id));
    void runAdd(db, clock, project, id, input);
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
