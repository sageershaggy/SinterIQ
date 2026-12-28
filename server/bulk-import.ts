import type { Express, Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { adminOnly } from './auth';
import { audit, type DB } from './database';
import { applyShares, assertAssignee } from './assign';
import { companyCheckedSql } from './company-check';
import { projectForWork } from './lead-query';
import { claimAdd, reserveSearch } from './lead-library-jobs';
import { finishAdd, runAdd } from './lead-library-add';
import type { installLeadLibrarySettings } from './lead-library-settings';
import type { createQualificationJobs } from './qualification-jobs';
import { resolveScorecardTimeZone } from './scorecard';
import { HttpError, positiveId } from './validation';
import { calendarDayInTimeZone } from '../shared/lead-filters';
import type { User } from '../shared/types';
import type { BulkTask } from '../shared/qualification-jobs';
import { auditRunning, bulkBlock, bulkHeld } from './bulk-import-schema';
import { bulkBlocked } from '../shared/data-audit';
import { keptFor } from '../shared/weekly-keep';
import { workerControl } from './worker-controls';
import { heldBack, reservedWeek } from './weekly-keep';
import { bulkStop, nextBulk, pairKey, splitBulk } from './bulk-import-plan';
import {
  bulkAction,
  bulkDelete,
  bulkEdit,
  bulkList,
  bulkPreview,
  bulkSave,
  bulkStart,
  bulkRuns,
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
  last_date: string | null;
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
  finished_at: string | null;
};
const root = '/api/bulk-imports';
const minute = 60000;
const hour = 60 * minute;
// Wait before a non-stop import tries again after a fault, or after finding nothing new.
const retryAfter = { fault: 15 * minute, empty: hour };
const stamp = (at: number) => new Date(at).toISOString();
const savedView = ({ id, owner_id, revision, config, next_at, zone }: Saved): BulkImport => ({
  dna: null,
  keep_weekly: null,
  ...JSON.parse(config),
  id,
  owner_id,
  revision,
  next_at,
  time_zone: zone,
});

// Pairs with at least one library file for the chosen contact kind.
function stockedPairs(db: DB, { services, countries, contact }: BulkSelection['criteria']) {
  const rows = db
    .prepare(
      `SELECT DISTINCT service,country FROM lead_library_files
 WHERE service IN (SELECT value FROM json_each(?)) AND country IN (SELECT value FROM json_each(?))
 AND (?='both' OR has_contact=?)`,
    )
    .all(
      JSON.stringify(services),
      JSON.stringify(countries),
      contact,
      Number(contact === 'with'),
    ) as { service: string; country: string }[];
  return new Set(rows.map((r) => pairKey(r.service, r.country)));
}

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
    const key = pairKey(file.service, file.country);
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
  const pairs = splitBulk(input, stockedPairs(db, c)).map((p) => ({
    ...p,
    matching: matching.get(pairKey(p.service, p.country)) ?? 0,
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
 JOIN qualification_jobs j ON j.project_id=r.project_id AND j.bulk_run_id=r.id AND j.task='qualification'
 WHERE r.project_id=? AND r.status='finished' AND r.finished_at>r.started_at
 GROUP BY r.id HAVING sum(j.done)>0 ORDER BY r.id DESC LIMIT 10)`,
      )
      .pluck()
      .get(project) as number | null) ??
    (db
      .prepare(
        `SELECT sum(done)*60000.0/sum(duration) FROM (
 SELECT done,(julianday(finished_at)-julianday(created_at))*86400000 AS duration
 FROM qualification_jobs WHERE project_id=? AND task='qualification' AND status='DONE' AND done>0 AND finished_at>created_at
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

/** Who checks now. A batch keeps the workers it started with, also after an edit. */
function keysOf(db: DB, r: Run, config: BulkConfig) {
  const batch = db
    .prepare(
      "SELECT workers_json FROM qualification_jobs WHERE project_id=? AND bulk_run_id=? AND status='RUNNING'",
    )
    .get(r.project_id, r.id) as { workers_json: string | null } | undefined;
  const workers: BulkConfig['workers'] = batch
    ? JSON.parse(batch.workers_json ?? 'null')
    : config.workers;
  return workers?.map((w) => w.key) ?? (['agy'] as const);
}
function keptBack(db: DB, r: Run, config: BulkConfig, now: number) {
  return keysOf(db, r, config).flatMap((key) => {
    const percent = keptFor(config.keep_weekly, key);
    if (!percent) return [];
    const hold = heldBack(db, key, percent, now, reservedWeek(db, r.project_id, key));
    return hold ? [{ key, name: workerControl(key).name, percent, until: hold.until }] : [];
  });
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
  const config: BulkConfig = JSON.parse(r.config);
  const { name, dna: chosen } = config;
  const pairs = pairProgress(db, r);
  const imported = pairs.reduce((n, p) => n + p.imported, 0);
  const carried = JSON.parse(r.carry_ids).length;
  const end = finished_at ?? now;
  // Checks and DNA take turns, so a run with both is measured over a full round of them.
  const since = Math.max(started_at ?? end, end - (chosen ? 60 : 10) * minute);
  const counts = db
    .prepare(
      `SELECT count(*) FILTER(WHERE i.status='DONE') checked,
 count(*) FILTER(WHERE i.decision='QUALIFIED') qualified,
 count(*) FILTER(WHERE i.decision='NEEDS_REVIEW') needs_review,
 count(*) FILTER(WHERE i.bulk_partner=1) potential_partner,
 count(*) FILTER(WHERE i.decision='NOT_A_TARGET' AND i.bulk_partner=0) not_a_target,
 count(*) FILTER(WHERE i.status='FAILED') failed,
 count(*) FILTER(WHERE i.status='DONE' AND i.updated_at>=?) recent
 FROM qualification_jobs j CROSS JOIN qualification_job_items i ON i.job_id=j.id AND i.project_id=j.project_id
 WHERE j.project_id=? AND j.bulk_run_id=? AND j.task='qualification'`,
    )
    .get(stamp(since), project_id, id) as Record<string, number>;
  const { checked, qualified, needs_review, potential_partner, not_a_target, failed, recent } =
    counts;
  const unresolved = carried + imported - checked - failed;
  const waiting = unresolved > 0 ? pending(db, r, 'count') : 0;
  const handled_elsewhere = Math.max(0, unresolved - waiting);
  const speed = recent && end > since ? (recent * minute) / (end - since) : null;
  const dna = chosen ? dnaProgress(db, r, chosen.from_score, stamp(since)) : null;
  const dnaSpeed = dna?.recent && end > since ? (dna.recent * minute) / (end - since) : null;
  const outstanding = pairs.reduce((n, p) => n + (p.reason ? 0 : p.wanted - p.imported), waiting);
  function finish() {
    if (r.paused || finished_at !== null) return null;
    // Until the last company is scored, its speed already includes the DNA checks in between.
    if (outstanding || !dna?.waiting)
      return speed ? now + Math.ceil((outstanding * minute) / speed) : null;
    return dnaSpeed ? now + Math.ceil((dna.waiting * minute) / dnaSpeed) : null;
  }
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
    handled_elsewhere,
    ...(dna && {
      dna: {
        from_score: chosen!.from_score,
        done: dna.done,
        failed: dna.failed,
        waiting: dna.waiting,
        running: !!dna.running,
      },
    }),
    ...(finished_at === null && started_at !== null && config.keep_weekly &&
      { kept_back: keptBack(db, r, config, now) }),
    companies_per_minute: speed,
    estimated_finish: finish(),
  };
}

// The ledger is the authority, including after a partial Add. A timed-out run
// gives only untouched companies to its next run. Failed checks are terminal.
// Drive the lookup from this run's ledger or its frozen carry list. In
// particular, never search every historical job for each company.
const importedIds = `SELECT g.lead_id FROM lead_library_jobs j
 CROSS JOIN lead_library_ledger g ON g.project_id=j.project_id AND g.job_id=j.id
 WHERE j.project_id=@project AND j.bulk_run_id=@run`;
/** The database was busy for a moment. The run stays open and the next tick tries again. */
const busy = (error: unknown) =>
  String((error as { code?: unknown } | null)?.code).startsWith('SQLITE_BUSY');
const searchTries = 3;
const searchWait = 60_000;
const carryIds = 'SELECT value AS lead_id FROM json_each(@carry)';
const priorIds = `SELECT g.lead_id FROM bulk_import_runs b
 CROSS JOIN lead_library_jobs j ON j.project_id=b.project_id AND j.bulk_run_id=b.id
 CROSS JOIN lead_library_ledger g ON g.project_id=j.project_id AND g.job_id=j.id
 WHERE b.project_id=@project AND b.import_id=@saved AND b.status='stopped' AND b.id<@run`;

/** At the end of a batch most workers wait for its last companies, so a small one wastes their time. */
const batchSize = 2000;
type Batch = 'prior' | 'carry' | 'checking';
function pending(db: DB, r: Run, phase: 'count'): number;
function pending(db: DB, r: Run, phase: Batch): number[];
function pending(db: DB, r: Run, phase: Batch | 'count') {
  const source = {
    prior: priorIds,
    carry: carryIds,
    checking: importedIds,
    count: importedIds + ' UNION ALL ' + carryIds,
  }[phase];
  const waiting = `FROM (${source}) s CROSS JOIN leads l ON l.id=s.lead_id
 WHERE l.project_id=@project AND l.archived_at IS NULL AND l.latest_run_id IS NULL
 AND NOT EXISTS (SELECT 1 FROM qualification_job_items i INDEXED BY qualification_job_items_lead
 CROSS JOIN qualification_jobs q ON q.id=i.job_id AND q.project_id=i.project_id
 WHERE i.lead_id=l.id AND i.project_id=@project AND q.bulk_run_id IS NOT NULL AND i.status<>'PENDING')`;
  const args = { project: r.project_id, run: r.id, saved: r.import_id, carry: r.carry_ids };
  if (phase === 'count')
    return db
      .prepare('SELECT count(*) ' + waiting)
      .pluck()
      .get(args) as number;
  return db
    .prepare(
      `SELECT DISTINCT l.id ${waiting} ORDER BY l.id ${phase === 'prior' ? '' : 'LIMIT ' + batchSize}`,
    )
    .pluck()
    .all(args) as number[];
}

/**
 * Companies of this run that scored enough and have no DNA yet. A run that ran out of time also
 * leaves its DNA checks to the next run. A failed check is not repeated.
 */
function pendingDna(db: DB, r: Run, from: number, phase: 'count'): number;
function pendingDna(db: DB, r: Run, from: number): number[];
function pendingDna(db: DB, r: Run, from: number, phase?: 'count') {
  const waiting = `FROM (${importedIds} UNION ${carryIds}
 UNION ${priorIds} AND json_type(b.config,'$.dna')='object') s
 CROSS JOIN leads l ON l.id=s.lead_id
 WHERE l.project_id=@project AND l.archived_at IS NULL AND l.latest_run_id IS NOT NULL
 AND l.score>=@from
 AND NOT EXISTS (SELECT 1 FROM dna_runs d WHERE d.project_id=l.project_id AND d.lead_id=l.id)
 AND NOT EXISTS (SELECT 1 FROM qualification_job_items i INDEXED BY qualification_job_items_lead
 CROSS JOIN qualification_jobs q ON q.id=i.job_id AND q.project_id=i.project_id
 WHERE i.lead_id=l.id AND i.project_id=@project AND q.task='dna' AND i.status<>'PENDING')`;
  const args = { project: r.project_id, run: r.id, saved: r.import_id, carry: r.carry_ids, from };
  const query = db.prepare(
    phase ? 'SELECT count(*) ' + waiting : `SELECT l.id ${waiting} ORDER BY l.score DESC,l.id LIMIT ${batchSize}`,
  );
  return phase ? (query.pluck().get(args) as number) : (query.pluck().all(args) as number[]);
}

function dnaProgress(db: DB, r: Run, from: number, since: string) {
  const counts = db
    .prepare(
      `SELECT count(*) FILTER(WHERE i.status='DONE') done,
 count(*) FILTER(WHERE i.status='FAILED') failed,
 count(*) FILTER(WHERE i.status='DONE' AND i.updated_at>=?) recent,
 max(j.status='RUNNING') running
 FROM qualification_jobs j CROSS JOIN qualification_job_items i ON i.job_id=j.id AND i.project_id=j.project_id
 WHERE j.project_id=? AND j.bulk_run_id=? AND j.task='dna'`,
    )
    .get(since, r.project_id, r.id) as {
    done: number;
    failed: number;
    recent: number;
    running: number | null;
  };
  return { ...counts, waiting: r.finished_at === null ? pendingDna(db, r, from, 'count') : 0 };
}

const nonstop = (s: Pick<Saved, 'config'>) =>
  (JSON.parse(s.config) as BulkConfig).schedule.kind === 'nonstop';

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
    const p = projectForWork(db, id, user);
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
  function snapshot(r: Run) {
    db.prepare(
      `UPDATE bulk_import_runs SET final_json=?,
      history_id=(SELECT coalesce(max(history_id),0)+1 FROM bulk_import_runs)
      WHERE project_id=? AND id=?`,
    ).run(JSON.stringify(progress(db, r, clock())), r.project_id, r.id);
  }
  function enqueue(s: Saved, at: number, actor: string, scheduled = false) {
    const config: BulkConfig = JSON.parse(s.config);
    const { schedule } = config;
    const stop = bulkStop(
      at,
      zone(),
      schedule.stop_time,
      scheduled && 'time' in schedule ? schedule.time : undefined,
    );
    const missed =
      stop !== null && stop <= clock()
        ? 'Scheduled stop time has already passed.'
        : clock() - at >= hour
          ? 'Scheduled start missed by at least an hour.'
          : null;
    const pairs = splitBulk(config, stockedPairs(db, config.criteria)).map((p) => ({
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
        stop,
        missed ? clock() : null,
        missed,
      ).lastInsertRowid;
    const r = readRun(Number(id));
    if (missed) snapshot(r);
    event(r, r.status, '', actor);
    return r;
  }
  const openRun = (s: Saved) =>
    !!db
      .prepare(
        'SELECT 1 FROM bulk_import_runs WHERE project_id=? AND import_id=? AND finished_at IS NULL',
      )
      .get(s.project_id, s.id);
  function allowStart() {
    if (auditRunning(db)) throw new HttpError(409, bulkBlocked);
  }
  function schedule() {
    if (auditRunning(db)) return;
    const tz = zone();
    const rows = db
      .prepare(
        `SELECT s.* FROM bulk_imports s JOIN projects p ON p.id=s.project_id
    WHERE s.deleted=0 AND s.next_at IS NOT NULL AND (s.next_at<=? OR s.zone<>?) ORDER BY s.next_at,s.id`,
      )
      .all(clock(), tz.raw) as Saved[];
    for (const s of rows) {
      const { schedule }: BulkConfig = JSON.parse(s.config);
      if (schedule.kind === 'nonstop') {
        // One open run at a time. The end of that run sets the next start.
        const due = s.next_at !== null && s.next_at <= clock();
        if (due && !openRun(s) && !bulkBlock(db, s.project_id, s.owner_id))
          enqueue(s, clock(), 'IMT', true);
        db.prepare('UPDATE bulk_imports SET next_at=?,zone=? WHERE project_id=? AND id=?').run(
          due ? null : s.next_at,
          tz.raw,
          s.project_id,
          s.id,
        );
        continue;
      }
      let last = s.last_date;
      let next = s.next_at;
      if (s.zone !== tz.raw && next !== null)
        next = nextBulk(schedule, tz, Math.min(clock(), next), last);
      // Bound catch-up per tick even after an extended outage.
      for (let n = 0; next !== null && next <= clock() && n < 32; n++) {
        const date = calendarDayInTimeZone(next, tz);
        if (!last || date > last) {
          enqueue(s, next, 'IMT', true);
          last = date;
        }
        next = schedule.kind === 'weekdays' ? nextBulk(schedule, tz, next + 1, last) : null;
      }
      db.prepare(
        'UPDATE bulk_imports SET last_date=?,next_at=?,zone=? WHERE project_id=? AND id=?',
      ).run(last, next, tz.raw, s.project_id, s.id);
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
  // A non-stop import queues again when its run ends, unless a person stopped it.
  function again(r: Run, reason: string | null) {
    const s = db
      .prepare('SELECT * FROM bulk_imports WHERE project_id=? AND id=? AND deleted=0')
      .get(r.project_id, r.import_id) as Saved | undefined;
    if (!s || !nonstop(s)) return;
    const halted = reason?.startsWith('Stopped by ') || bulkBlock(db, s.project_id, s.owner_id);
    const { imported, carried } = progress(db, r, clock());
    const wait = reason ? retryAfter.fault : imported + carried ? 0 : retryAfter.empty;
    db.prepare('UPDATE bulk_imports SET next_at=? WHERE project_id=? AND id=?').run(
      halted ? null : clock() + wait,
      r.project_id,
      r.import_id,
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
    ) {
      snapshot(readRun(r.id));
      event(r, status, reason ?? '', actor);
      again(readRun(r.id), reason);
    }
  }

  function importing(r: Run, config: BulkConfig, user: User): (() => Promise<void>) | undefined {
    const p = r.project_id;
    const latest = db
      .prepare(
        `SELECT id,status,bulk_pair,target,fresh,added,last_error,finished_at FROM lead_library_jobs
   WHERE project_id=? AND bulk_run_id=? AND status<>'CANCELLED' ORDER BY id DESC LIMIT 1`,
      )
      .get(p, r.id) as Search | undefined;
    const failed = latest?.status === 'FAILED';
    if (failed) {
      // One bad moment (a busy database, a dropped download) must not end a long run.
      const recent = db
        .prepare(
          `SELECT status FROM lead_library_jobs
     WHERE project_id=? AND bulk_run_id=? AND status<>'CANCELLED' ORDER BY id DESC LIMIT ?`,
        )
        .pluck()
        .all(p, r.id, searchTries) as string[];
      if (recent.length === searchTries && recent.every((status) => status === 'FAILED')) {
        end(r, latest.last_error || 'Lead Library import failed.');
        return;
      }
      if (clock() < Date.parse(latest.finished_at ?? '') + searchWait) {
        note(r, 'The Lead Library import failed. Trying again in a minute.');
        return;
      }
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
    if (latest?.status === 'FINDING') {
      // No work is active for this run here, so this search ended without saving its result.
      const at = stamp(clock());
      db.prepare(
        `UPDATE lead_library_jobs SET status='FAILED',last_error=?,updated_at=?,finished_at=?
     WHERE project_id=? AND id=? AND status='FINDING'`,
      ).run('The Lead Library search failed. Try again.', at, at, p, latest.id);
      return;
    }
    const pairs = pairProgress(db, r);
    if (latest && !failed && latest.fresh < latest.target) {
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

  function share(r: Run, people: BulkConfig['afterwards'], only?: 'checked') {
    if (people === 'unassigned') return;
    const leads = db
      .prepare(
        `SELECT DISTINCT l.id FROM (${importedIds} UNION ALL ${carryIds}) s
         CROSS JOIN leads l ON l.id=s.lead_id
         WHERE l.project_id=@project AND l.assigned_to IS NULL AND l.archived_at IS NULL
         AND ${companyCheckedSql} ${only ? 'AND l.latest_run_id IS NOT NULL' : ''} ORDER BY l.id`,
      )
      .pluck()
      .all({ project: r.project_id, run: r.id, carry: r.carry_ids }) as number[];
    if (!leads.length) return;
    const user = db
      .prepare('SELECT id,name,username,role FROM accounts WHERE id=?')
      .get(r.owner_id) as User;
    applyShares(
      db,
      project(r.project_id, user),
      leads.map((leadId, i) => ({ leadId, accountId: people[i % people.length] })),
      user,
    );
  }

  function advance(r: Run): (() => Promise<void>) | undefined {
    const p = r.project_id;
    const blocked = bulkBlock(db, p, r.owner_id);
    if (blocked) {
      end(r, blocked);
      return;
    }
    if (r.stop_at !== null && clock() >= r.stop_at) {
      const { dna, afterwards }: BulkConfig = JSON.parse(r.config);
      // DNA makes a run longer. The companies it has already checked still go to their people.
      if (dna) share(r, afterwards, 'checked');
      end(r, 'Stop time reached.', true);
      return;
    }
    if (r.paused || active.has(r.id) || auditRunning(db)) return;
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
        `SELECT status,last_error,worker_retry,task FROM qualification_jobs WHERE project_id=? AND bulk_run_id=?
    ORDER BY id DESC LIMIT 1`,
      )
      .get(p, r.id) as
      { status: string; last_error: string; worker_retry: string; task: BulkTask } | undefined;
    if (last?.status === 'RUNNING') {
      const retry = JSON.parse(last.worker_retry);
      const kept = keptBack(db, r, config, clock()).map((w) => w.key);
      const out = keysOf(db, r, config).every((k) => retry[k] > clock() || kept.includes(k));
      note(
        r,
        !out
          ? null
          : kept.length
            ? 'Waiting. Each worker is resting or keeping part of its week. The run goes on by itself.'
            : 'Waiting for workers to become available.',
      );
      return;
    }
    if (last?.status === 'STOPPED') {
      end(r, last.last_error || 'Qualification stopped.');
      return;
    }
    if (
      db.prepare("SELECT 1 FROM qualification_jobs WHERE project_id=? AND status='RUNNING'").get(p)
    ) {
      note(r, 'Waiting for another qualification job.');
      return;
    }
    // Take turns, so the companies scored so far have their DNA even if the time runs out.
    const dna =
      config.dna && r.status === 'checking' ? pendingDna(db, r, config.dna.from_score) : [];
    const checks = dna.length && last?.task !== 'dna' ? [] : pending(db, r, r.status);
    const task: BulkTask = checks.length ? 'qualification' : 'dna';
    const ids = checks.length ? checks : dna;
    if (ids.length) {
      try {
        jobs.startBulk(project(p, user), user, ids, r.id, config.workers, task);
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
    share(r, config.afterwards);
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
      try {
        const { r, work } = db
          .transaction(() => {
            const r = readRun(id);
            return { r, work: r.finished_at === null ? advance(r) : undefined };
          })
          .immediate();
        if (!work) continue;
        active.set(id, new AbortController());
        tasks.push(
          work()
            .catch((error) => {
              if (busy(error)) console.error('[bulk import] Database busy. Trying again.');
              else if (db.open) db.transaction(() => end(r, 'Bulk import failed.')).immediate();
            })
            .finally(() => {
              active.delete(id);
              wake();
            }),
        );
      } catch (error) {
        if (busy(error)) {
          console.error('[bulk import] Database busy. Trying again.');
          continue;
        }
        db.transaction(() =>
          end(
            readRun(id),
            error instanceof HttpError ? error.message : 'Bulk import could not continue.',
          ),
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
      // Nor does a non-stop import carry on by itself with whatever library comes next.
      db.exec(
        "UPDATE bulk_imports SET next_at=NULL WHERE json_extract(config,'$.schedule.kind')='nonstop'",
      );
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

  const limiter = (limit: number) =>
    rateLimit({
      windowMs: 15 * minute,
      limit,
      keyGenerator: (req) => String(req.user.id),
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many bulk import changes. Try again later.' },
    });
  const limit = limiter(60),
    controls = limiter(120);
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
    const { project: id, cursor } = bulkRuns.parse(req.query);
    if (id) project(id, req.user);
    const where = 'p.archived_at IS NULL' + (id ? ' AND r.project_id=@id' : '');
    const args = { id: id ?? null, cursor: cursor ?? Number.MAX_SAFE_INTEGER };
    const open = cursor
      ? []
      : (db
          .prepare(
            `SELECT r.* FROM bulk_import_runs r
      JOIN projects p ON p.id=r.project_id WHERE ${where} AND r.finished_at IS NULL ORDER BY r.id DESC`,
          )
          .all(args) as Run[]);
    const history = db
      .prepare(
        `SELECT r.history_id,r.final_json FROM bulk_import_runs r
      JOIN projects p ON p.id=r.project_id WHERE ${where} AND r.history_id<@cursor
      ORDER BY r.history_id DESC LIMIT 21`,
      )
      .all(args) as { history_id: number; final_json: string }[];
    res.json({
      audit_running: auditRunning(db),
      runs: [
        ...open.map((r) => progress(db, r, clock())),
        ...history.slice(0, 20).map((r) => JSON.parse(r.final_json)),
      ],
      next_cursor: history.length > 20 ? history[19].history_id : null,
    });
  });
  app.post(root + '/preview', limiter(300), (req, res) => {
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
    // An edit never restarts a non-stop import that was stopped, nor cuts its wait short.
    if (config.schedule.kind === 'nonstop' && !(previous && nonstop(previous))) allowStart();
    const next =
      previous && nonstop(previous) && config.schedule.kind === 'nonstop'
        ? previous.next_at
        : nextBulk(config.schedule, tz, clock(), previous?.last_date);
    // A date that already ran never runs again by schedule. Say so when someone picks a new time on it.
    if (
      next === null &&
      config.schedule.kind === 'once' &&
      previous &&
      JSON.stringify(config.schedule) !== JSON.stringify(JSON.parse(previous.config).schedule)
    )
      throw new HttpError(
        409,
        'This import already ran on that date. Choose a later date, or press Run now.',
      );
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
    // The run in progress follows: the weekly setting at once, the workers from its next batch.
    if (previous)
      db.prepare(
        `UPDATE bulk_import_runs SET config=json_set(config,'$.workers',json(?),'$.keep_weekly',json(?))
     WHERE project_id=? AND import_id=? AND finished_at IS NULL`,
      ).run(JSON.stringify(config.workers), JSON.stringify(config.keep_weekly), p.id, id);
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
  // meta's unique key keeps the original answer even after another edit or
  // a finished run. The project suffix participates in project deletion.
  function once<T>(req: Request, projectId: number, requestId: string, write: () => T): T {
    project(projectId, req.user);
    const key = `bulk-request:${req.user.id}:${requestId}:${projectId}`;
    const previous = db.prepare('SELECT value FROM meta WHERE key=?').pluck().get(key) as
      string | undefined;
    if (previous) return JSON.parse(previous);
    const result = write();
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(key, JSON.stringify(result));
    return result;
  }
  app.post(root, limit, (req, res) => {
    const { request_id, ...input } = bulkSave.parse(req.body);
    res
      .status(201)
      .json(
        db
          .transaction(() => once(req, input.project_id, request_id, () => save(input, req.user)))
          .immediate(),
      );
    wake();
  });
  app.put(root + '/:id', limit, (req, res) => {
    const { revision, request_id, ...config } = bulkEdit.parse(req.body);
    res.json(
      db
        .transaction(() =>
          once(req, config.project_id, request_id, () =>
            save(config, req.user, current(req, revision)),
          ),
        )
        .immediate(),
    );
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
    const result = db
      .transaction(() => {
        const s = load(positiveId(req.params.id), req.user);
        const { request_id, revision } = bulkStart.parse(req.body);
        return once(req, s.project_id, request_id, () => {
          if (s.revision !== revision)
            throw new HttpError(409, 'This import changed. Check it and start again.');
          allowStart();
          if (nonstop(s)) {
            if (openRun(s)) throw new HttpError(409, 'This non-stop import is already running.');
            db.prepare('UPDATE bulk_imports SET next_at=NULL WHERE project_id=? AND id=?').run(
              s.project_id,
              s.id,
            );
          }
          return progress(db, enqueue(s, clock(), req.user.name), clock());
        });
      })
      .immediate();
    res.status(202).json(result);
    wake();
  });
  for (const action of ['pause', 'resume', 'stop'] as const) {
    app.post(root + '/runs/:id/' + action, controls, (req, res) => {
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
            if (!pause) allowStart();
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
