import { badWorkerName, cleanWorkerName } from '../shared/ai-workers';
import { calendarDayInTimeZone } from '../shared/lead-filters';
import type { DB } from './database';
import { resolveScorecardTimeZone } from './scorecard';

/*
 * What a Manager set for each worker that does bulk company checks. Kept in the settings table and
 * in memory, because every waiting worker asks. One server process owns the analysis pool.
 */
export type WorkerControl = { paused?: boolean; limit?: number; removing?: boolean; name?: string };
type Controls = {
  all: boolean;
  workers: Record<string, WorkerControl>;
  /** Who takes daily work when agy can't, first choice first. Empty: agy only. */
  fallbacks: string[];
  /** Goes up with each saved order, so two Managers cannot overwrite each other. */
  fallback_revision: number;
};

const key = 'ai_workers';
const none: Controls = { all: false, workers: {}, fallbacks: [], fallback_revision: 0 };
let controls = none;

export function loadWorkerControls(db: DB) {
  controls = none;
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined;
  try {
    const saved = JSON.parse(row?.value ?? '{}');
    const workers: Record<string, WorkerControl> = {};
    for (const [worker, raw] of Object.entries((saved.workers ?? {}) as Record<string, WorkerControl>)) {
      if (!raw || typeof raw !== 'object') continue;
      const name = typeof raw.name === 'string' && !badWorkerName(raw.name) ? cleanWorkerName(raw.name) : '';
      const next: WorkerControl = { ...raw };
      if (name && name.length <= 40) next.name = name;
      else delete next.name;
      if (Object.keys(next).length) workers[worker] = next;
    }
    controls = {
      all: saved.all === true,
      workers,
      fallbacks: Array.isArray(saved.fallbacks)
        ? [...new Set<string>(saved.fallbacks.filter((one: unknown) => typeof one === 'string'))]
        : [],
      fallback_revision: Number.isSafeInteger(saved.fallback_revision) ? saved.fallback_revision : 0,
    };
  } catch {
    // An unreadable setting must not stop the checks.
  }
}
function save(db: DB, next: Controls) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, JSON.stringify(next));
  controls = next;
}
export const allPaused = () => controls.all;
export const workerControl = (worker: string): WorkerControl => controls.workers[worker] ?? {};
export const removingWorkers = () =>
  Object.keys(controls.workers).filter((worker) => controls.workers[worker].removing);
export const pauseAll = (db: DB, all: boolean) => save(db, { ...controls, all });
export function setWorkerControl(db: DB, worker: string, change: WorkerControl) {
  const next: WorkerControl = { ...workerControl(worker), ...change };
  if (!next.name) delete next.name;
  const { [worker]: _prev, ...rest } = controls.workers;
  save(db, { ...controls, workers: Object.keys(next).length ? { ...rest, [worker]: next } : rest });
}
export function forgetWorker(db: DB, worker: string) {
  const { [worker]: _gone, ...workers } = controls.workers;
  save(db, { ...controls, workers });
  dropFallback(db, worker);
}
/** Only a Manager's saved order puts a worker here. Nothing adds one by itself. */
export const fallbackOrder = (): readonly string[] => controls.fallbacks;
export const fallbackRevision = () => controls.fallback_revision;
export const setFallbacks = (db: DB, fallbacks: string[]) =>
  save(db, { ...controls, fallbacks, fallback_revision: controls.fallback_revision + 1 });
export function dropFallback(db: DB, worker: string) {
  if (controls.fallbacks.includes(worker))
    setFallbacks(db, controls.fallbacks.filter((one) => one !== worker));
}

/** Checks a worker starts with until a Manager sets a number. It never exceeds what it reports. */
const usual: Record<string, number> = { agy: 20, codex: 20 };
export const workerLimit = (worker: string, reported: number) =>
  Math.min(workerControl(worker).limit ?? usual[worker] ?? 8, reported);
/** Paused by itself, or with all the others. */
export const workerPaused = (worker: string) => controls.all || !!workerControl(worker).paused;
/** Bulk checks this worker may run at once now, given what it reports. */
export const allowedSlots = (worker: string, reported: number) =>
  workerPaused(worker) ? 0 : workerLimit(worker, reported);

/** claude-1 for http://imt-claude-1:8790. A local test server is named after its port. */
export const workerName = (helper: string) =>
  /^http:\/\/imt-(claude-[1-9]):/.exec(helper)?.[1] ?? helper.replace('http://127.0.0.1:', 'local-');

export function installWorkerDays(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS ai_worker_days (
    worker TEXT NOT NULL,
    day TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(worker, day)
  )`);
}
/** Today in the workspace's own time zone. */
export const workerDay = (db: DB) => calendarDayInTimeZone(Date.now(), resolveScorecardTimeZone(db, undefined));
export function countResult(db: DB, worker: string, result: 'done' | 'failed') {
  db.prepare(`INSERT INTO ai_worker_days(worker,day,${result}) VALUES(?,?,1)
    ON CONFLICT(worker,day) DO UPDATE SET ${result}=${result}+1`).run(worker, workerDay(db));
}
