import { randomUUID } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { Express } from 'express';
import { z } from 'zod';
import {
  auditBlocked,
  auditSteps,
  maxAuditCompanies,
  repairStep,
  type AuditProgress,
} from '../shared/data-audit';
import { bulkRunning } from './bulk-import-schema';
import {
  activeCompany,
  AuditWebsiteFailure,
  applyAudit,
  collectAudit,
  companyVersion,
  saveAuditReadings,
  type Company,
  type Transport,
} from './audit-company';
import { combineReaders, InvalidReading } from './audit-reader';
import { auditRechecks, repairPriority } from './audit-rechecks';
import { auditConfig, readerConfig } from './audit-config';
import {
  askReaders,
  AuditWait,
  ReaderTimedOut,
  freeReaders,
  refreshReaders,
} from './audit-workers';
import { BrowserBusy } from './page-reader';
/** How long a company waits when the browser reader is busy. */
export const browserRetryMs = 10 * 60_000;
import { adminOnly } from './auth';
import { AiUnavailable } from './ai-dispatch';
import { companyCheckedSql } from './company-check';
import { sameCountry } from './country-proof.mjs';
import { audit, type DB, type Secrets } from './database';
import { HttpError } from './validation';
import { workerDay } from './worker-controls';

type Control = {
  project_id: number;
  running: number;
  at_once: number;
  owner: string;
  expires: number;
  cursor: number;
  repair_cursor: number | null;
  ceiling: number;
  started: number;
  last_error: string;
  waiting: string;
};
type Entry = {
  project_id: number;
  lead_id: number;
  priority: number;
  attempts: number;
  retry_until: number | null;
  repair_key: string | null;
};
const leaseMs = 60_000;
const hour = 3_600_000;
const expired = (row: Entry) => row.retry_until !== null && row.retry_until <= Date.now();
const control = (db: DB) => db.prepare('SELECT * FROM audit_control WHERE id=1').get() as Control;
const settings = z.strictObject({
  running: z.boolean(),
  at_once: z.int().min(1).max(maxAuditCompanies),
  project_id: z.int().positive().optional(),
  config: auditConfig.optional(),
});
const configure = z.union([settings, z.strictObject({ config: auditConfig })]);

export function configureAudit(db: DB, body: unknown) {
  const change = configure.parse(body);
  db.transaction(() => {
    if (change.config)
      db.prepare('UPDATE audit_control SET config=? WHERE id=1').run(JSON.stringify(change.config));
    // A worker edit must never replay a stale pause/start or invalidate an in-flight lease.
    if (!('running' in change)) return;
    const { running, at_once, project_id } = change;
    if (running && bulkRunning(db)) throw new HttpError(409, auditBlocked);
    const c = control(db);
    const project = project_id ?? c.project_id;
    if (project !== c.project_id && c.running)
      throw new HttpError(409, 'Pause the audit before changing projects.');
    if (
      (running || project !== c.project_id) &&
      !db.prepare('SELECT 1 FROM projects WHERE id=? AND archived_at IS NULL').get(project)
    )
      throw new HttpError(404, 'Active project required.');
    if (!running) {
      // Revoke the lease even on a quick pause/resume. A late result must not finish a new claim.
      db.prepare("UPDATE audit_control SET owner='',expires=0 WHERE id=1").run();
      db.prepare(
        `UPDATE audit_queue SET state='queued', attempts=max(0,attempts-1),updated_at=?
        WHERE project_id=? AND state='working'`,
      ).run(Date.now(), c.project_id);
    }
    if (project !== c.project_id)
      db.prepare(
        "UPDATE audit_control SET project_id=?,cursor=0,ceiling=0,started=0,last_error='' WHERE id=1",
      ).run(project);
    db.prepare(
      `UPDATE audit_control SET running=?,at_once=?,waiting='',
      repair_cursor=CASE WHEN running=0 THEN 0 ELSE repair_cursor END,
      ceiling=CASE WHEN running=0 AND ? THEN coalesce((SELECT max(id) FROM leads WHERE project_id=? AND archived_at IS NULL),0) ELSE ceiling END,
      started=CASE WHEN running=0 AND ? THEN ? ELSE started END WHERE id=1`,
    ).run(+running, at_once, +running, project, +running, Date.now());
  }).immediate();
}

export function auditProgress(db: DB): AuditProgress {
  const c = control(db);
  const stages = auditSteps.map((name) => ({ name, done: 0, total: 0 }));
  const rechecks = { done: 0, pending: 0 };
  const counts = { queued: 0, working: 0, checked: 0, held: 0, failed: 0 };
  // One covering index pass for the whole card. Exclude skipped and reversed work.
  const groups = db
    .prepare(
      `SELECT state,priority,count(*) n FROM audit_queue
    WHERE project_id=? AND state IN ('queued','working','checked','held','failed') GROUP BY state,priority`,
    )
    .all(c.project_id) as { state: keyof typeof counts; priority: number; n: number }[];
  for (const { state, priority, n } of groups) {
    counts[state] += n;
    if (priority === repairPriority) {
      if (state === 'queued' || state === 'working') rechecks.pending += n;
      else rechecks.done += n;
      continue;
    }
    stages[priority].total += n;
    if (state !== 'working' && state !== 'queued') stages[priority].done += n;
  }
  const { queued, working, checked, held, failed } = counts;
  const done = checked + held + failed;
  const position = stages.findIndex((stage) => stage.done < stage.total);
  const now = Date.now(),
    since = Math.max(c.started, now - 3600000);
  const recent = Number(
    db
      .prepare(
        'SELECT count(*) FROM audit_queue WHERE project_id=? AND done_day IS NOT NULL AND updated_at>=?',
      )
      .pluck()
      .get(c.project_id, since),
  );
  const filling = c.cursor < c.ceiling || (c.running && c.repair_cursor !== null);
  const speed =
    c.running && !filling && recent && now > since ? (recent * 3600000) / (now - since) : null;
  return {
    config: readerConfig(db),
    project_id: c.project_id,
    projects: db
      .prepare('SELECT id,name FROM projects WHERE archived_at IS NULL ORDER BY name,id')
      .all() as AuditProgress['projects'],
    running: !!c.running,
    bulk_running: bulkRunning(db),
    at_once: c.at_once,
    total: done + queued + working,
    stages,
    rechecks,
    done,
    companies_per_hour: speed,
    queued,
    working,
    failed,
    checked,
    held: held + failed,
    today: Number(
      db
        .prepare('SELECT count(*) FROM audit_queue WHERE project_id=? AND done_day=?')
        .pluck()
        .get(c.project_id, workerDay(db)),
    ),
    position: filling
      ? 'Preparing queue'
      : rechecks.pending
        ? repairStep
        : (auditSteps[position] ??
          (c.running ? 'Watching for repairs' : c.started ? 'Complete' : 'Ready')),
    last_error: c.last_error,
    waiting: c.waiting,
    finish:
      speed && queued + working ? Math.round(now + ((queued + working) * 3600000) / speed) : null,
  };
}

// The repair queue owns voided and inconclusive checks. The regular plan must
// never pick them up just because time passed or an earlier check expired.
const readAlready = `EXISTS (SELECT 1 FROM company_checks r WHERE r.project_id=l.project_id AND r.lead_id=l.id
 AND r.id=(SELECT max(k.id) FROM company_checks k WHERE k.project_id=l.project_id AND k.lead_id=l.id)
 AND (r.method='person' OR r.voided_at IS NOT NULL OR r.result<>'checked' OR ${companyCheckedSql}))`;

// Advance by primary key, committing a small slice even when every company in it is skipped.
function fill(db: DB, c: Control) {
  const rows = db
    .prepare(
      `SELECT l.project_id,l.id,l.country,l.score,l.website,
   (p.archived_at IS NOT NULL OR ${readAlready}) skip
   FROM leads l CROSS JOIN projects p ON p.id=l.project_id
   WHERE l.project_id=? AND l.archived_at IS NULL AND l.id>? AND l.id<=? ORDER BY l.id LIMIT 256`,
    )
    .all(c.project_id, c.cursor, c.ceiling) as {
    project_id: number;
    id: number;
    country: string;
    score: number | null;
    website: string;
    skip: number;
  }[];
  const add = db.prepare(
    'INSERT OR IGNORE INTO audit_queue(project_id,lead_id,priority,updated_at) VALUES(?,?,?,?)',
  );
  const countries = new Map<string, boolean>();
  for (const row of rows) {
    if (row.skip) continue;
    const gcc =
      countries.get(row.country) ??
      ['AE', 'SA', 'QA', 'KW', 'BH', 'OM'].some((code) => sameCountry(code, row.country));
    countries.set(row.country, gcc);
    const high = (row.score ?? 0) >= 70;
    add.run(
      row.project_id,
      row.id,
      gcc ? (high ? 0 : row.website.trim() ? 1 : 2) : high ? 3 : 4,
      Date.now(),
    );
  }
  db.prepare('UPDATE audit_control SET cursor=? WHERE id=1').run(
    rows.length < 256 ? c.ceiling : rows.at(-1)!.id,
  );
}

export function createAuditRunner(db: DB, secrets: Secrets, transport: Transport = {}) {
  let owner = randomUUID();
  let busy = false,
    stopped = false;
  const live = (lease: string) =>
    !stopped &&
    db.open &&
    lease === owner &&
    !!db
      .prepare('SELECT 1 FROM audit_control WHERE id=1 AND owner=? AND expires>? AND running=1')
      .get(lease, Date.now());
  const waiting = (note: string) =>
    db.prepare('UPDATE audit_control SET waiting=? WHERE id=1 AND owner=?').run(note, owner);
  // Keep the admission plan across ticks, including time spent crawling or
  // waiting for the second reader. A new lease must not inherit old plans.
  let planned = new Map<string, number>();
  let fetching = 0;
  const websites: { lease: string; start: (ok: boolean) => void }[] = [];
  function drainWebsites() {
    while (websites.length) {
      const next = websites[0];
      const active = live(next.lease);
      if (active && fetching >= Math.min(control(db).at_once, 12)) break;
      websites.shift();
      if (active) fetching++;
      next.start(active);
    }
  }
  async function collect(lease: string, lead: Company) {
    const admitted = await new Promise<boolean>((start) => {
      websites.push({ lease, start });
      drainWebsites();
    });
    if (!admitted) throw new AuditWait();
    try {
      if (!live(lease)) throw new AuditWait();
      return await collectAudit(db, lead, { ...transport, active: () => live(lease) });
    } finally {
      fetching--;
      drainWebsites();
    }
  }
  const repairs = auditRechecks(db);
  const next =
    db.prepare(`SELECT project_id,lead_id,attempts,priority,repair_key,retry_until FROM audit_queue INDEXED BY audit_project_next
    WHERE project_id=? AND state='queued' AND (retry_at IS NULL OR retry_at<=?) ORDER BY priority,lead_id LIMIT 1`);
  const nextWebsite =
    db.prepare(`SELECT project_id,lead_id,attempts,priority,repair_key,retry_until FROM audit_queue INDEXED BY audit_website_next
    WHERE project_id=? AND state='queued' AND needs_reader IS NOT 1 AND (retry_at IS NULL OR retry_at<=?)
    ORDER BY priority,lead_id LIMIT 1`);
  const working = db
    .prepare("SELECT count(*) FROM audit_queue WHERE project_id=? AND state='working'")
    .pluck();
  const acquire = db.transaction(() => {
    const c = control(db);
    if (!c.running || (c.owner !== owner && c.expires > Date.now())) return;
    if (c.expires <= Date.now() || c.owner !== owner) {
      owner = randomUUID();
      planned = new Map();
      db.prepare(
        "UPDATE audit_queue SET state='queued',updated_at=? WHERE project_id=? AND state='working'",
      ).run(Date.now(), c.project_id);
    }
    if (c.owner !== owner || c.expires <= Date.now() + (leaseMs * 2) / 3)
      db.prepare('UPDATE audit_control SET owner=?,expires=? WHERE id=1').run(
        owner,
        Date.now() + leaseMs,
      );
    const moreRepairs = repairs.collect(c.project_id, c.repair_cursor);
    if (c.cursor < c.ceiling) fill(db, c);
    if (c.cursor < c.ceiling || moreRepairs) return;
    const count = Number(working.get(c.project_id));
    if (count >= c.at_once) return;
    const first = next.get(c.project_id, Date.now()) as Entry | undefined;
    if (!first && !count && c.waiting) waiting('');
    return first;
  });
  const change =
    db.prepare(`UPDATE audit_queue SET state=?,needs_reader=0,attempts=?,last_error=?,updated_at=?,done_day=?,retry_at=?,retry_until=?
    WHERE project_id=? AND lead_id=?`);
  function update(
    row: Entry,
    state: string,
    attempts: number,
    error = '',
    retryAt: number | null = null,
  ) {
    const done = ['held', 'checked', 'failed'].includes(state);
    change.run(
      state,
      attempts,
      error,
      Date.now(),
      done ? workerDay(db) : null,
      retryAt,
      state === 'queued' ? row.retry_until : null,
      row.project_id,
      row.lead_id,
    );
    if (error && state !== 'held')
      db.prepare('UPDATE audit_control SET last_error=? WHERE id=1').run(error);
  }
  const claim = db.transaction((lease: string, workers: string[]) => {
    if (!live(lease)) return;
    const c = control(db);
    if (Number(working.get(c.project_id)) >= c.at_once) return;
    let row = next.get(c.project_id, Date.now()) as Entry | undefined;
    if (!row) return;
    let reader: string | undefined;
    let readerWait = '';
    if (row.attempts < 3 && !expired(row)) {
      const { choices, reasons } = freeReaders(db, c.project_id, workers, planned);
      reader = choices[0]?.worker;
      if (!reader) {
        readerWait = [...reasons].join(' · ') || 'No free audit worker';
        waiting(readerWait);
        // Skip sites already found readable, even if they head the repair queue.
        row = nextWebsite.get(c.project_id, Date.now()) as Entry | undefined;
        if (!row) return;
      }
    }
    const { project_id: p, lead_id: id } = row;
    const lead = activeCompany(db, p, id);
    if (
      !lead ||
      (row.priority === repairPriority
        ? repairs.key.get(p, id) !== row.repair_key
        : db
            .prepare(`SELECT 1 FROM leads l WHERE l.project_id=? AND l.id=? AND ${readAlready}`)
            .get(p, id))
    ) {
      update(row, 'skipped', row.attempts);
      waiting('');
      return;
    }
    if (expired(row)) {
      update(
        row,
        'failed',
        row.attempts,
        'The website was unavailable during the 24-hour retry window.',
      );
      waiting('');
      return;
    }
    if (!readerWait) waiting('');
    if (!lead.website.trim()) reader = undefined;
    const version = companyVersion(db, lead);
    db.prepare(
      `UPDATE audit_queue SET state='working',prior_check_id=?,attempts=?,updated_at=?
      WHERE project_id=? AND lead_id=?`,
    ).run(lead.check_id, Math.min(3, row.attempts + 1), Date.now(), p, id);
    return { lead, row, version, lease, reader, readerWait, started: Date.now() };
  });

  async function work({
    lead,
    row,
    version,
    lease,
    readerWait,
    started,
  }: NonNullable<ReturnType<typeof claim>>) {
    const { project_id: p, id } = lead;
    const attempts = Math.min(3, row.attempts + 1);
    const active = () => live(lease);
    const repairChanged = () =>
      lead.check_id !== null && (repairs.key.get(p, id) ?? null) !== row.repair_key;
    const unchanged = () => {
      const current = activeCompany(db, p, id);
      return !!current && companyVersion(db, current) === version && !repairChanged();
    };
    type Outcome = Parameters<typeof applyAudit>[2];
    let outcome: Outcome | undefined;
    let error = '';
    let wait = false;
    let retryLater = false;
    let readerTimeout = false;
    let browserBusy = false;
    let terminal = row.attempts >= 3;
    let step = 'The website could not be read. Check the address and access permissions.';
    try {
      if (terminal) error = 'Three audit attempts were interrupted. Check the company manually.';
      else if (!lead.website.trim())
        outcome = { reason: 'Find and save the company’s own website.' };
      else {
        const { data, reason, move } = await collect(lease, lead);
        if (!data) outcome = { reason, move };
        else {
          if (readerWait) throw new AuditWait(readerWait);
          step = 'The readers could not verify all evidence. Review the website and DNA.';
          const pair = await askReaders(db, secrets, p, data.input, active, unchanged, waiting);
          if (!active() || !unchanged()) throw new AuditWait();
          const combined = combineReaders(data.input, ...pair.readings);
          outcome = {
            reading: { data, result: combined, models: pair.models },
            reason: combined.reason,
          };
        }
      }
    } catch (e) {
      wait = e instanceof AuditWait;
      terminal = false;
      if (e instanceof AuditWebsiteFailure) {
        error = e.message;
        retryLater = e.retry;
        terminal = !e.retry;
      } else if (e instanceof AuditWait) error = e.message;
      else if (e instanceof BrowserBusy) {
        browserBusy = true;
        error = 'Waiting for the browser reader.';
      } else if (e instanceof ReaderTimedOut) {
        readerTimeout = true;
        error = 'The AI reader timed out on this company three times. Check the company manually.';
      }
      else if (e instanceof InvalidReading) {
        terminal = true;
        error = step;
      } else if (e instanceof AiUnavailable) error = 'The website is too large for the reader.';
      else error = step;
    }
    if (!active()) return;
    let result;
    try {
      result = db
        .transaction(() => {
          if (!active()) return;
          const current = activeCompany(db, p, id);
          if (!current) return update(row, 'skipped', attempts);
          if (current.check_id !== lead.check_id) return update(row, 'skipped', attempts);
          if (companyVersion(db, current) !== version || repairChanged())
            return update(row, 'queued', row.attempts);
          if (wait) {
            // Website retries end on a readable crawl. A long worker outage must
            // never turn a past website timeout into a 24-hour failure.
            db.prepare(
              `UPDATE audit_queue SET state='queued',attempts=?,needs_reader=1,
              retry_at=NULL,retry_until=NULL WHERE project_id=? AND lead_id=?`,
            ).run(row.attempts, p, id);
            waiting(error || 'Worker availability changed');
            return;
          }
          if (!outcome) {
            if (retryLater && attempts < 3) {
              row.retry_until ??= started + 24 * hour;
              const due = Date.now() + (attempts === 1 ? 2 : 18) * hour;
              if (due < row.retry_until) return update(row, 'queued', attempts, error, due);
              terminal = true;
            }
            // The browser was busy: try again later without using an attempt or the website window.
            if (browserBusy) {
              // Waiting for the browser must not use up the website retry window.
              if (row.retry_until != null) row.retry_until += browserRetryMs;
              return update(row, 'queued', row.attempts, error, Date.now() + browserRetryMs);
            }
            if (readerTimeout && attempts < 3) {
              // The website was read this time: an older website deadline is over,
              // and the next try needs only a reader, not another crawl.
              db.prepare(
                `UPDATE audit_queue SET state='queued',attempts=?,needs_reader=1,last_error=?,updated_at=?,
                retry_at=NULL,retry_until=NULL WHERE project_id=? AND lead_id=?`,
              ).run(attempts, error, Date.now(), p, id);
              return;
            }
            if (!terminal && attempts < 3) return update(row, 'queued', attempts, error);
            update(row, 'failed', attempts, error);
            return 'failed';
          }
          const state = applyAudit(db, current, outcome);
          update(row, state, attempts, outcome.reading ? '' : outcome.reason);
          return state;
        })
        .immediate();
    } catch (cause) {
      // The entire evidence transaction rolled back. Do not repeat an unsavable verdict.
      const reason =
        cause instanceof HttpError && cause.status === 409
          ? cause.message
          : 'Review the company manually.';
      result = db
        .transaction(() => {
          if (!active()) return;
          if (outcome?.reading && unchanged()) saveAuditReadings(db, lead, null, outcome.reading);
          update(row, 'failed', attempts, 'The website evidence could not be saved. ' + reason);
          return 'failed';
        })
        .immediate();
    }
    if (result) console.info('[data-audit]', { project: p, lead: id, attempts, result });
  }

  // Serialize only admission. Each finished company frees a place on the next tick.
  async function dispatch() {
    const jobs: Promise<void>[] = [];
    if (stopped || busy || !db.open) return jobs;
    busy = true;
    try {
      if (!control(db).running) return jobs;
      const first = acquire.immediate();
      if (!first) return jobs;
      const lease = owner;
      const workers = await refreshReaders(db);
      if (!live(lease)) return jobs;
      const plan = planned;
      const count = control(db).at_once - Number(working.get(first.project_id));
      for (let i = 0; i < count; i++) {
        if (i) await yieldTurn();
        if (stopped || !db.open) break;
        const job = claim.immediate(lease, workers);
        if (!job) break;
        const { reader } = job;
        if (reader) plan.set(reader, (plan.get(reader) ?? 0) + 1);
        jobs.push(
          work(job)
            .catch(() => interrupt(lease))
            .finally(() => {
              if (reader) plan.set(reader, plan.get(reader)! - 1);
            }),
        );
      }
      return jobs;
    } finally {
      busy = false;
    }
  }
  function interrupt(lease: string) {
    if (!db.open || stopped) return;
    try {
      db.prepare(
        "UPDATE audit_control SET last_error='Audit interrupted. Retrying after lease expiry.', expires=0 WHERE owner=?",
      ).run(lease);
    } catch {
      /* Expiry recovers work even if the database is temporarily busy. */
    }
  }
  async function runNext() {
    await Promise.all(await dispatch());
  }
  function start() {
    let timer: NodeJS.Timeout;
    async function tick() {
      if (stopped || !db.open) return;
      let delay = 5000;
      try {
        await dispatch();
        if (live(owner)) {
          const c = control(db);
          if (
            !c.waiting &&
            (c.cursor < c.ceiling ||
              c.repair_cursor !== null ||
              (Number(working.get(c.project_id)) < c.at_once && next.get(c.project_id, Date.now())))
          )
            delay = 1000;
        }
      } catch {
        interrupt(owner);
      }
      if (!stopped) timer = setTimeout(tick, delay).unref();
    }
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }
  return { runNext, start };
}

export function installAuditRunner(app: Express, db: DB, secrets: Secrets, enabled: boolean) {
  const path = '/api/settings/data-audit';
  app.use(path, adminOnly, (req, res, next) => {
    if (req.viewAs) throw new HttpError(403, 'Manager access required.');
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get(path, (_req, res) => res.json(auditProgress(db)));
  app.put(path, (req, res) => {
    db.transaction(() => {
      configureAudit(db, req.body);
      audit(
        db,
        null,
        req.user.name,
        'audit.configure',
        req.body.running === undefined
          ? 'Data audit workers updated.'
          : `Data audit ${req.body.running ? 'started' : 'paused'}, ${req.body.at_once} at once.`,
        req.user.id,
      );
    }).immediate();
    res.json(auditProgress(db));
  });
  return enabled ? createAuditRunner(db, secrets).start() : undefined;
}
