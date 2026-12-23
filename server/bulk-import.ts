import type { Express, Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { adminOnly } from './auth';
import { audit, type DB } from './database';
import { applyShares, assertAssignee } from './assign';
import { getProject } from './lead-query';
import { claimAdd, reserveSearch } from './lead-library-jobs';
import { finishAdd, runAdd } from './lead-library-add';
import type { installLeadLibrarySettings } from './lead-library-settings';
import type { createQualificationJobs } from './qualification-jobs';
import { resolveScorecardTimeZone } from './scorecard';
import { HttpError, positiveId } from './validation';
import type { User } from '../shared/types';
import { bulkBlock, bulkHeld } from './bulk-import-schema';
import { bulkStop, nextBulk, splitBulk } from './bulk-import-plan';
import {
  bulkAction,
  bulkDelete,
  bulkEdit,
  bulkList,
  bulkPreview,
  bulkSave,
  type BulkConfig,
  type BulkImport,
  type BulkPairProgress,
  type BulkRun,
  type BulkStatus,
  type BulkPreviewResponse,
  type BulkSelection,
} from '../shared/bulk-import';

type Saved = {
  id: number;
  project_id: number;
  owner_id: number;
  revision: number;
  config: string;
  next_at: number | null;
  zone: string;
};
type Run = Pick<
  BulkRun,
  | 'id'
  | 'project_id'
  | 'owner_id'
  | 'import_id'
  | 'status'
  | 'reason'
  | 'scheduled_at'
  | 'started_at'
  | 'stop_at'
  | 'finished_at'
> & { config: string; pairs: string; paused: number; carry_ids: string };
type Search = {
  id: number;
  status: string;
  bulk_pair: number;
  target: number;
  fresh: number;
  added: number;
  last_error: string;
};
const root = '/api/bulk-imports';
const minute = 60000;
const hour = 60 * minute;
const stamp = (at: number) => new Date(at).toISOString();
const savedView = ({ id, owner_id, revision, config, next_at, zone }: Saved): BulkImport => ({
  ...JSON.parse(config),
  id,
  owner_id,
  revision,
  next_at,
  time_zone: zone,
});

function preview(db: DB, input: BulkSelection): BulkPreviewResponse {
  const { criteria: c, project_id: project, total } = input;
  const matching = new Map<string, number>();
  const files = db
    .prepare(
      `SELECT service,country,rows,counts_json FROM lead_library_files
 WHERE service IN (SELECT value FROM json_each(?)) AND country IN (SELECT value FROM json_each(?))
 AND (?='both' OR has_contact=?)`,
    )
    .all(
      JSON.stringify(c.services),
      JSON.stringify(c.countries),
      c.contact,
      Number(c.contact === 'with'),
    ) as { service: string; country: string; rows: number; counts_json: string }[];
  for (const file of files) {
    const key = JSON.stringify([file.service, file.country]);
    let n = file.rows;
    // Unclassified rows are possible matches until the CSV itself is read.
    for (const [bucket, count] of Object.entries(
      JSON.parse(file.counts_json) as Record<string, number>,
    )) {
      const [q, p] = bucket.split('|');
      if (
        (q !== '?' && !c.quality.includes(Number(q))) ||
        (p !== '?' && !c.priority.some((x) => x === p))
      )
        n -= count;
    }
    matching.set(key, (matching.get(key) ?? 0) + Math.max(0, n));
  }
  const pairs = splitBulk(input).map((p) => ({
    ...p,
    matching: matching.get(JSON.stringify([p.service, p.country])) ?? 0,
  }));
  const unchecked = db
    .prepare(
      'SELECT count(*) FROM leads WHERE project_id=? AND archived_at IS NULL AND latest_run_id IS NULL',
    )
    .pluck()
    .get(project) as number;
  const speed =
    (db
      .prepare(
        `SELECT sum(done)*60000.0/sum(duration) FROM (
 SELECT sum(j.done) done, r.finished_at-r.started_at duration FROM bulk_import_runs r
 JOIN qualification_jobs j ON j.project_id=r.project_id AND j.bulk_run_id=r.id
 WHERE r.project_id=? AND r.status='finished' AND r.finished_at>r.started_at
 GROUP BY r.id HAVING sum(j.done)>0 ORDER BY r.id DESC LIMIT 10)`,
      )
      .pluck()
      .get(project) as number | null) ??
    (db
      .prepare(
        `SELECT sum(done)*60000.0/sum(duration) FROM (
 SELECT done,(julianday(finished_at)-julianday(created_at))*86400000 AS duration
 FROM qualification_jobs WHERE project_id=? AND status='DONE' AND done>0 AND finished_at>created_at
 ORDER BY id DESC LIMIT 10)`,
      )
      .pluck()
      .get(project) as number | null);
  return {
    pairs,
    unchecked,
    upper_limit: true,
    note: 'Catalog upper limit before removing duplicates or checking city and industry.',
    estimated_minutes: speed && speed > 0 ? Math.ceil(total / speed) : null,
  };
}

function pairProgress(db: DB, r: Run): BulkPairProgress[] {
  const pairs: BulkPairProgress[] = JSON.parse(r.pairs);
  const rows = db
    .prepare(
      `SELECT bulk_pair,sum(fresh) found,sum(added) imported FROM lead_library_jobs
 WHERE project_id=? AND bulk_run_id=? AND status<>'CANCELLED' GROUP BY bulk_pair`,
    )
    .all(r.project_id, r.id) as { bulk_pair: number; found: number; imported: number }[];
  for (const { bulk_pair, found, imported } of rows) {
    const p = pairs[bulk_pair];
    p.found = found;
    p.imported = imported;
  }
  for (const p of pairs)
    if (p.reason || r.finished_at !== null) {
      p.missing = p.wanted - p.imported;
      if (p.missing) p.reason ??= r.reason;
    }
  return pairs;
}

function progress(db: DB, r: Run, now: number): BulkRun {
  const {
    id,
    import_id,
    project_id,
    owner_id,
    status,
    reason,
    scheduled_at,
    started_at,
    stop_at,
    finished_at,
  } = r;
  const { name }: BulkConfig = JSON.parse(r.config);
  const pairs = pairProgress(db, r);
  const imported = pairs.reduce((n, p) => n + p.imported, 0);
  const carried = JSON.parse(r.carry_ids).length;
  const end = finished_at ?? now;
  const since = Math.max(started_at ?? end, end - 10 * minute);
  const counts = db
    .prepare(
      `SELECT count(*) FILTER(WHERE i.status='DONE') checked,
 count(*) FILTER(WHERE i.decision='QUALIFIED') qualified,
 count(*) FILTER(WHERE i.decision='NEEDS_REVIEW') needs_review,
 count(*) FILTER(WHERE i.decision='POTENTIAL_PARTNER') potential_partner,
 count(*) FILTER(WHERE i.decision='NOT_A_TARGET') not_a_target,
 count(*) FILTER(WHERE i.status='FAILED') failed,
 count(*) FILTER(WHERE i.status='SKIPPED') skipped,
 count(*) FILTER(WHERE i.status='DONE' AND i.updated_at>=?) recent
 FROM qualification_jobs j JOIN qualification_job_items i ON i.job_id=j.id AND i.project_id=j.project_id
 WHERE j.project_id=? AND j.bulk_run_id=?`,
    )
    .get(stamp(since), project_id, id) as Record<string, number>;
  const {
    checked,
    qualified,
    needs_review,
    potential_partner,
    not_a_target,
    failed,
    skipped,
    recent,
  } = counts;
  const waiting = Math.max(0, carried + imported - checked - failed - skipped);
  const speed = recent && end > since ? (recent * minute) / (end - since) : null;
  const outstanding = pairs.reduce((n, p) => n + (p.reason ? 0 : p.wanted - p.imported), waiting);
  return {
    id,
    import_id,
    project_id,
    owner_id,
    name,
    status,
    reason,
    paused: !!r.paused,
    scheduled_at,
    started_at,
    stop_at,
    finished_at,
    pairs,
    imported,
    carried,
    checked,
    qualified,
    needs_review,
    potential_partner,
    not_a_target,
    failed,
    waiting,
    companies_per_minute: speed,
    estimated_finish:
      speed && !r.paused && finished_at === null
        ? now + Math.ceil((outstanding * minute) / speed)
        : null,
  };
}

// The ledger is the authority, including after a partial Add. A timed-out run
// gives only untouched companies to its next run. Failed checks are terminal.
function pending(db: DB, r: Run, phase: 'prior' | 'carry' | 'checking') {
  const source = `
 SELECT g.lead_id FROM lead_library_ledger g
 JOIN lead_library_jobs j ON j.project_id=g.project_id AND j.id=g.job_id
 JOIN bulk_import_runs b ON b.project_id=j.project_id AND b.id=j.bulk_run_id
 WHERE g.project_id=@project AND ${phase === 'checking' ? 'b.id=@run' : 'b.import_id=@saved AND b.timed_out=1 AND b.id<@run'}
 ${phase === 'carry' ? 'AND g.lead_id IN (SELECT value FROM json_each(@carry))' : ''}`;
  return db
    .prepare(
      `SELECT DISTINCT l.id FROM (${source}) s JOIN leads l ON s.lead_id=l.id
 WHERE l.project_id=@project AND l.archived_at IS NULL AND l.latest_run_id IS NULL
 AND NOT EXISTS (SELECT 1 FROM qualification_job_items i JOIN qualification_jobs q ON q.id=i.job_id AND q.project_id=i.project_id
 WHERE i.lead_id=l.id AND i.project_id=@project AND q.bulk_run_id IS NOT NULL AND i.status<>'PENDING')
 ORDER BY l.id ${phase === 'prior' ? '' : 'LIMIT 500'}`,
    )
    .pluck()
    .all({ project: r.project_id, run: r.id, saved: r.import_id, carry: r.carry_ids }) as number[];
}

export function installBulkImports(
  app: Express,
  db: DB,
  clock: () => number,
  library: ReturnType<typeof installLeadLibrarySettings>,
  jobs: ReturnType<typeof createQualificationJobs>,
  auto: boolean,
) {
  const zone = () => resolveScorecardTimeZone(db, undefined);
  const active = new Map<number, AbortController>();
  function project(id: number, user: User) {
    const p = getProject(db, id, user);
    if (p.archived_at) throw new HttpError(409, 'This project is archived.');
    return p;
  }
  function load(id: number, user: User) {
    const row = db.prepare('SELECT * FROM bulk_imports WHERE id=? AND deleted=0').get(id) as
      Saved | undefined;
    if (!row) throw new HttpError(404, 'Bulk import not found.');
    project(row.project_id, user);
    return row;
  }
  function readRun(id: number) {
    const row = db.prepare('SELECT * FROM bulk_import_runs WHERE id=?').get(id) as Run | undefined;
    if (!row) throw new HttpError(404, 'Bulk import run not found.');
    return row;
  }
  function event(r: Run, action: string, detail = '', actor = 'IMT') {
    audit(
      db,
      r.project_id,
      actor,
      'bulk_import.' + action,
      'Run ' + r.id + ' of import ' + r.import_id + '. ' + detail,
    );
  }
  function enqueue(s: Saved, at: number, actor: string) {
    const config: BulkConfig = JSON.parse(s.config);
    const missed = clock() - at >= hour;
    const pairs = splitBulk(config).map((p) => ({
      ...p,
      found: 0,
      imported: 0,
      missing: 0,
      reason: null,
    }));
    const id = db
      .prepare(
        `INSERT INTO bulk_import_runs(project_id,import_id,owner_id,config,pairs,status,scheduled_at,stop_at,finished_at,reason)
    VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        s.project_id,
        s.id,
        s.owner_id,
        s.config,
        JSON.stringify(pairs),
        missed ? 'missed' : 'queued',
        at,
        bulkStop(at, zone(), config.schedule.stop_time),
        missed ? clock() : null,
        missed ? 'Scheduled start missed by at least an hour.' : null,
      ).lastInsertRowid;
    const r = readRun(Number(id));
    event(r, r.status, '', actor);
    return r;
  }
  function schedule() {
    const tz = zone();
    const rows = db
      .prepare(
        `SELECT s.* FROM bulk_imports s JOIN projects p ON p.id=s.project_id
    WHERE s.deleted=0 AND s.next_at IS NOT NULL AND (s.next_at<=? OR s.zone<>?) ORDER BY s.next_at,s.id`,
      )
      .all(clock(), tz.raw) as Saved[];
    for (const s of rows) {
      const { schedule }: BulkConfig = JSON.parse(s.config);
      let next = s.next_at;
      if (s.zone !== tz.raw && next !== null)
        next = nextBulk(schedule, tz, Math.min(clock(), next));
      // Bound catch-up per tick even after an extended outage.
      for (let n = 0; next !== null && next <= clock() && n < 32; n++) {
        enqueue(s, next, 'IMT');
        next = schedule.kind === 'weekdays' ? nextBulk(schedule, tz, next + 1) : null;
      }
      db.prepare('UPDATE bulk_imports SET next_at=?,zone=? WHERE project_id=? AND id=?').run(
        next,
        tz.raw,
        s.project_id,
        s.id,
      );
    }
  }
  function note(r: Run, reason: string | null) {
    if (reason !== r.reason)
      db.prepare('UPDATE bulk_import_runs SET reason=? WHERE project_id=? AND id=?').run(
        reason,
        r.project_id,
        r.id,
      );
  }
  function phase(r: Run, status: BulkStatus) {
    db.prepare('UPDATE bulk_import_runs SET status=?,reason=NULL WHERE project_id=? AND id=?').run(
      status,
      r.project_id,
      r.id,
    );
  }
  function end(r: Run, reason: string | null, timed = false, actor = 'IMT') {
    const p = r.project_id;
    const now = clock();
    if (reason) {
      active.get(r.id)?.abort();
      const adding = db
        .prepare(
          "SELECT id FROM lead_library_jobs WHERE project_id=? AND bulk_run_id=? AND status='ADDING'",
        )
        .pluck()
        .get(p, r.id) as number | undefined;
      if (adding) finishAdd(db, p, adding, stamp(now), reason);
      db.prepare(
        `UPDATE lead_library_jobs SET status='CANCELLED',finished_at=?,updated_at=?
      WHERE project_id=? AND bulk_run_id=? AND status IN ('READY','FINDING')`,
      ).run(stamp(now), stamp(now), p, r.id);
      jobs.stopBulk(p, r.id, reason, timed);
      if (
        timed &&
        db
          .prepare(
            "SELECT 1 FROM qualification_jobs WHERE project_id=? AND bulk_run_id=? AND status='RUNNING'",
          )
          .get(p, r.id)
      ) {
        note(r, reason);
        return;
      }
    }
    const status = reason ? 'stopped' : 'finished';
    if (
      db
        .prepare(
          `UPDATE bulk_import_runs SET status=?,reason=?,finished_at=?,paused=0,timed_out=?
     WHERE project_id=? AND id=? AND finished_at IS NULL`,
        )
        .run(status, reason, now, Number(timed), p, r.id).changes
    )
      event(r, status, reason ?? '', actor);
  }

  function importing(r: Run, config: BulkConfig, user: User): (() => Promise<void>) | undefined {
    const p = r.project_id;
    const latest = db
      .prepare(
        `SELECT id,status,bulk_pair,target,fresh,added,last_error FROM lead_library_jobs
   WHERE project_id=? AND bulk_run_id=? AND status<>'CANCELLED' ORDER BY id DESC LIMIT 1`,
      )
      .get(p, r.id) as Search | undefined;
    if (latest?.status === 'FAILED') {
      end(r, latest.last_error || 'Lead Library import failed.');
      return;
    }
    if (latest && (latest.status === 'READY' || latest.status === 'ADDING')) {
      if (latest.status === 'READY') claimAdd(db, p, latest.id, false, clock());
      return () =>
        runAdd(
          db,
          clock,
          p,
          latest.id,
          { include_overlaps: false, overlap_exceptions: [] },
          user,
          () => !bulkHeld(db, p, r.id, clock()) && !bulkBlock(db, p, user.id),
        );
    }
    if (latest?.status === 'FINDING') return;
    const pairs = pairProgress(db, r);
    if (latest && latest.fresh < latest.target) {
      const pair = pairs[latest.bulk_pair];
      pair.reason = 'No more matching companies after filters, duplicates and overlaps.';
    }
    if (library.refreshing()) {
      note(r, 'Waiting for the library refresh.');
      return;
    }
    const exists = db.prepare(`SELECT 1 FROM lead_library_files WHERE service=? AND country=?
   AND (?='both' OR has_contact=?) LIMIT 1`);
    const { contact, city, industry, quality, priority } = config.criteria;
    const index = pairs.findIndex((pair) => {
      if (pair.reason || pair.imported >= pair.wanted) return false;
      if (exists.get(pair.service, pair.country, contact, Number(contact === 'with'))) return true;
      pair.reason = 'No catalog files match this service, country and contact selection.';
      return false;
    });
    db.prepare('UPDATE bulk_import_runs SET pairs=? WHERE project_id=? AND id=?').run(
      JSON.stringify(pairs),
      p,
      r.id,
    );
    if (index < 0) {
      phase(r, 'checking');
      return;
    }
    if (
      db
        .prepare(
          `SELECT 1 FROM lead_library_jobs WHERE (project_id=? OR started_by=?)
    AND status IN ('FINDING','READY','ADDING')`,
        )
        .get(p, user.id)
    ) {
      note(r, 'Waiting for another Lead Library job.');
      return;
    }
    const pair = pairs[index];
    const search = reserveSearch(db, clock, library.connect, p, user, {
      service: pair.service,
      countries: [pair.country],
      contact,
      quality,
      priority,
      text: { city, industry },
      target: Math.min(5000, pair.wanted - pair.imported),
    });
    db.prepare(
      'UPDATE lead_library_jobs SET bulk_run_id=?,bulk_pair=? WHERE project_id=? AND id=?',
    ).run(r.id, index, p, search.id);
    note(r, null);
    return () => search.run(active.get(r.id)!.signal);
  }

  function advance(r: Run): (() => Promise<void>) | undefined {
    const p = r.project_id;
    const blocked = bulkBlock(db, p, r.owner_id);
    if (blocked) {
      end(r, blocked);
      return;
    }
    if (r.stop_at !== null && clock() >= r.stop_at) {
      end(r, 'Stop time reached.', true);
      return;
    }
    if (r.paused || active.has(r.id)) return;
    const config: BulkConfig = JSON.parse(r.config);
    const user = db
      .prepare('SELECT id,name,username,role FROM accounts WHERE id=?')
      .get(r.owner_id) as User;
    if (r.status === 'queued') {
      if (
        db
          .prepare(
            `SELECT 1 FROM bulk_import_runs WHERE project_id=? AND finished_at IS NULL
       AND (started_at IS NOT NULL OR id<?)`,
          )
          .get(p, r.id)
      )
        return;
      const carry = pending(db, r, 'prior');
      db.prepare(
        `UPDATE bulk_import_runs SET started_at=?,carry_ids=?,status=? WHERE project_id=? AND id=?`,
      ).run(clock(), JSON.stringify(carry), carry.length ? 'carry' : 'importing', p, r.id);
      event(r, 'started');
      return;
    }
    if (r.status === 'importing') return importing(r, config, user);
    if (r.status !== 'checking' && r.status !== 'carry') return;
    const last = db
      .prepare(
        `SELECT status,last_error,worker_retry FROM qualification_jobs WHERE project_id=? AND bulk_run_id=?
    ORDER BY id DESC LIMIT 1`,
      )
      .get(p, r.id) as { status: string; last_error: string; worker_retry: string } | undefined;
    if (last?.status === 'RUNNING') {
      const retry = JSON.parse(last.worker_retry);
      const keys = config.workers?.map((w) => w.key) ?? ['agy', 'codex'];
      note(
        r,
        keys.every((k) => retry[k] > clock()) ? 'Waiting for workers to become available.' : null,
      );
      return;
    }
    if (last?.status === 'STOPPED') {
      end(r, last.last_error || 'Qualification stopped.');
      return;
    }
    const ids = pending(db, r, r.status);
    if (ids.length) {
      if (
        db
          .prepare("SELECT 1 FROM qualification_jobs WHERE project_id=? AND status='RUNNING'")
          .get(p)
      ) {
        note(r, 'Waiting for another qualification job.');
        return;
      }
      try {
        jobs.startBulk(project(p, user), user, ids, r.id, config.workers);
      } catch (error) {
        if (error instanceof HttpError && error.status === 429) {
          note(r, 'Waiting for a qualification slot.');
          return;
        }
        throw error;
      }
      note(r, null);
      return async () => jobs.kick(p);
    }
    if (r.status === 'carry') {
      phase(r, 'importing');
      return;
    }
    const people = config.afterwards;
    if (people !== 'unassigned') {
      const leads = db
        .prepare(
          `SELECT DISTINCT l.id FROM leads l WHERE l.project_id=? AND l.assigned_to IS NULL
       AND l.archived_at IS NULL AND l.id IN (
         SELECT g.lead_id FROM lead_library_ledger g JOIN lead_library_jobs j ON j.id=g.job_id AND j.project_id=g.project_id
         JOIN bulk_import_runs b ON b.project_id=j.project_id AND b.id=j.bulk_run_id
         WHERE g.project_id=? AND (b.id=? OR (b.import_id=? AND b.timed_out=1 AND
           g.lead_id IN (SELECT value FROM json_each(?))))) ORDER BY l.id`,
        )
        .pluck()
        .all(p, p, r.id, r.import_id, r.carry_ids) as number[];
      if (leads.length)
        applyShares(
          db,
          project(p, user),
          leads.map((leadId, i) => ({ leadId, accountId: people[i % people.length] })),
          user,
        );
    }
    end(r, null);
  }

  // Reserve one durable transition per run under an immediate transaction.
  // Never hold the transaction across Drive or worker I/O.
  async function tick() {
    if (!db.open) return;
    db.transaction(schedule).immediate();
    const rows = db
      .prepare('SELECT id FROM bulk_import_runs WHERE finished_at IS NULL ORDER BY id')
      .pluck()
      .all() as number[];
    const tasks: Promise<void>[] = [];
    for (const id of rows) {
      const r = readRun(id);
      try {
        const work = db.transaction(() => advance(r)).immediate();
        if (!work) continue;
        active.set(id, new AbortController());
        tasks.push(
          work()
            .catch(() => {
              if (db.open) db.transaction(() => end(r, 'Bulk import failed.')).immediate();
            })
            .finally(() => {
              active.delete(id);
              wake();
            }),
        );
      } catch (error) {
        db.transaction(() =>
          end(r, error instanceof HttpError ? error.message : 'Bulk import could not continue.'),
        ).immediate();
      }
    }
    await Promise.all(tasks);
  }
  function wake() {
    if (auto && db.open)
      setImmediate(
        () => void tick().catch(() => console.error('[bulk import] Could not advance the queue.')),
      );
  }
  jobs.onBulkFinish(wake);
  library.onDisconnect(() => {
    const rows = db
      .prepare('SELECT * FROM bulk_import_runs WHERE finished_at IS NULL')
      .all() as Run[];
    db.transaction(() => {
      for (const r of rows) end(r, 'The Lead Library was disconnected or replaced.');
    }).immediate();
  });
  if (auto) {
    const timer = setInterval(() => {
      if (!db.open) clearInterval(timer);
      else wake();
    }, 2000);
    timer.unref();
    wake();
  }

  const limit = rateLimit({
    windowMs: 15 * minute,
    limit: 60,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many bulk import changes. Try again later.' },
  });
  app.use(root, adminOnly, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.viewAs) throw new HttpError(403, 'Leave View as to manage bulk imports.');
    if (req.method !== 'GET' && req.method !== 'HEAD') bulkAction.parse(req.query);
    next();
  });
  function filter(req: Request) {
    const { project: id } = bulkList.parse(req.query);
    if (id) project(id, req.user);
    return id ?? null;
  }
  app.get(root, (req, res) => {
    const id = filter(req);
    const rows = db
      .prepare(
        `SELECT s.* FROM bulk_imports s JOIN projects p ON p.id=s.project_id
    WHERE s.deleted=0 AND p.archived_at IS NULL AND (? IS NULL OR p.id=?) ORDER BY s.id DESC`,
      )
      .all(id, id) as Saved[];
    res.json(rows.map(savedView));
  });
  app.get(root + '/runs', (req, res) => {
    const id = filter(req);
    const rows = db
      .prepare(
        `SELECT r.* FROM bulk_import_runs r JOIN projects p ON p.id=r.project_id
    WHERE p.archived_at IS NULL AND (? IS NULL OR p.id=?) ORDER BY r.id DESC`,
      )
      .all(id, id) as Run[];
    res.json(rows.map((r) => progress(db, r, clock())));
  });
  app.post(root + '/preview', limit, (req, res) => {
    const input = bulkPreview.parse(req.body);
    project(input.project_id, req.user);
    res.json(preview(db, input));
  });
  function save(config: BulkConfig, user: User, previous?: Saved) {
    const p = project(config.project_id, user);
    if (previous && previous.project_id !== p.id)
      throw new HttpError(409, 'Create a separate import for another project.');
    if (config.afterwards !== 'unassigned')
      for (const account of config.afterwards) assertAssignee(db, p, account);
    const tz = zone();
    const previousSchedule: BulkConfig['schedule'] | undefined =
      previous && JSON.parse(previous.config).schedule;
    const alreadyRan =
      previous?.next_at === null &&
      previousSchedule?.kind === 'once' &&
      config.schedule.kind === 'once' &&
      config.schedule.date === previousSchedule.date &&
      config.schedule.time === previousSchedule.time;
    const next = alreadyRan ? null : nextBulk(config.schedule, tz, clock());
    const params = [user.id, JSON.stringify(config), next, tz.raw, p.id];
    let id = previous?.id;
    if (id)
      db.prepare(
        `UPDATE bulk_imports SET owner_id=?,config=?,next_at=?,zone=?,revision=revision+1
     WHERE project_id=? AND id=?`,
      ).run(...params, id);
    else
      id = Number(
        db
          .prepare(
            'INSERT INTO bulk_imports(owner_id,config,next_at,zone,project_id) VALUES(?,?,?,?,?)',
          )
          .run(...params).lastInsertRowid,
      );
    audit(
      db,
      p.id,
      user.name,
      previous ? 'bulk_import.edited' : 'bulk_import.created',
      'Import ' + id,
    );
    return savedView(load(id, user));
  }
  function current(req: Request, revision: number) {
    const s = load(positiveId(req.params.id), req.user);
    if (s.revision !== revision)
      throw new HttpError(409, 'This import changed. Reload before saving.');
    return s;
  }
  app.post(root, limit, (req, res) => {
    const input = bulkSave.parse(req.body);
    res.status(201).json(db.transaction(() => save(input, req.user)).immediate());
    wake();
  });
  app.put(root + '/:id', limit, (req, res) => {
    const { revision, ...config } = bulkEdit.parse(req.body);
    res.json(db.transaction(() => save(config, req.user, current(req, revision))).immediate());
    wake();
  });
  app.delete(root + '/:id', limit, (req, res) => {
    const { revision } = bulkDelete.parse(req.body);
    db.transaction(() => {
      const s = current(req, revision);
      if (
        db
          .prepare(
            'SELECT 1 FROM bulk_import_runs WHERE project_id=? AND import_id=? AND finished_at IS NULL',
          )
          .get(s.project_id, s.id)
      )
        throw new HttpError(409, 'Stop active and queued runs before deleting this import.');
      db.prepare('UPDATE bulk_imports SET deleted=1,next_at=NULL WHERE project_id=? AND id=?').run(
        s.project_id,
        s.id,
      );
      audit(db, s.project_id, req.user.name, 'bulk_import.deleted', 'Import ' + s.id);
    }).immediate();
    res.json({ deleted: true });
  });
  app.post(root + '/:id/run', limit, (req, res) => {
    bulkAction.parse(req.body ?? {});
    const r = db
      .transaction(() => enqueue(load(positiveId(req.params.id), req.user), clock(), req.user.name))
      .immediate();
    res.status(202).json(progress(db, r, clock()));
    wake();
  });
  for (const action of ['pause', 'resume', 'stop'] as const) {
    app.post(root + '/runs/:id/' + action, limit, (req, res) => {
      bulkAction.parse(req.body ?? {});
      const r = db
        .transaction(() => {
          const row = readRun(positiveId(req.params.id));
          const p = row.project_id;
          project(p, req.user);
          if (row.finished_at !== null) throw new HttpError(409, 'This run has ended.');
          if (action === 'stop') end(row, 'Stopped by a Manager.', false, req.user.name);
          else {
            const pause = action === 'pause';
            if (pause === !!row.paused) throw new HttpError(409, 'The run has already changed.');
            db.prepare('UPDATE bulk_import_runs SET paused=? WHERE project_id=? AND id=?').run(
              Number(pause),
              p,
              row.id,
            );
            if (pause) {
              active.get(row.id)?.abort();
              db.prepare(
                `UPDATE lead_library_jobs SET status='CANCELLED',updated_at=?,finished_at=?
             WHERE project_id=? AND bulk_run_id=? AND status='FINDING'`,
              ).run(stamp(clock()), stamp(clock()), p, row.id);
            }
            event(row, pause ? 'paused' : 'resumed', '', req.user.name);
          }
          return readRun(row.id);
        })
        .immediate();
      res.json(progress(db, r, clock()));
      if (action === 'resume') jobs.kick(r.project_id);
      wake();
    });
  }
  return { tick };
}
