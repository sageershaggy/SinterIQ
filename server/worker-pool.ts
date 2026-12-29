import { isKitOp, type JobToken } from './ai-dispatch';
import type { AuditReader } from '../shared/data-audit';
import type { DB } from './database';
import {
  auditHealth, bridgeSlots, claudeCapacity, learnBridgeSlots, learnClaudeContainer, weeklySeen,
} from './bridge-slots';
import {
  bridgeByKey, claudeBridge, claudeContainers, extraBridges, ownComputer, type BridgeRoute,
} from './funding';
import {
  allowedSlots, fallbackOrder, workerControl, workerName, workerPaused,
} from './worker-controls';
import { forgetWeekly } from './weekly-keep';

/*
 * Who does daily AI work: agy and any extra agy workers, and when they are full or fail, the workers
 * a Manager put on the fallback list, in that order. Bulk imports have their own workers and never read this list. Both
 * count the places they take here, so together they stay inside each worker's limit.
 */
export const mainWorker = 'agy';
/**
 * An extra agy worker shares the daily work with agy, unless a Manager put it on the fallback list:
 * then it only helps in its place there.
 */
export function dailyOrder() {
  const listed = fallbackOrder().filter((key) => key !== mainWorker);
  return [mainWorker, ...extraBridges('agy').map((route) => route.worker).filter((key) => !listed.includes(key)), ...listed];
}
/** The worker a job gave its company to. Undefined outside a job. */
export const workerOf = (token: JobToken | undefined) =>
  token?.worker ?? (token?.engine === 'claude' ? workerName(token.helper ?? ownComputer) : token?.engine);

export type WorkerKind = BridgeRoute['engine'];
export const kindOf = (key: string): WorkerKind =>
  /^agy(-\d+)?$/.test(key) ? 'agy' : /^codex(-\d+)?$/.test(key) ? 'codex' : 'claude';
const container = (key: string) => claudeContainers().find((one) => workerName(one.key) === key);
export function workerRoute(key: string): BridgeRoute | null {
  // Bulk imports only: it is not offered as a fallback, because it comes and goes.
  if (key === ownComputer) return claudeBridge();
  return bridgeByKey(key) ?? container(key)?.route ?? null;
}
/** The account a Claude worker's job token names. */
export const helperOf = (key: string) => container(key)?.key;

/**
 * Claude containers handle bulk imports and the Claude audit models. They answer
 * everything else with their small model and stop after three minutes, so they do not get it.
 */
const claudeWork = new Set<string>(['qualification', 'research', 'dna', 'audit_sonnet', 'audit_opus']);
export const canDo = (key: string, op: string) =>
  op === 'audit_gemini' ? kindOf(key) === 'agy' :
  op === 'audit_codex' ? kindOf(key) === 'codex' :
  op.startsWith('audit_') ? kindOf(key) !== 'codex' && claudeWork.has(op) :
  isKitOp(op) ? kindOf(key) === 'agy' || key === 'codex' :
  kindOf(key) !== 'claude' || claudeWork.has(op);

/** Tests shorten these. */
export const poolTimes = {
  /** How often a request looks for a free place while every worker is full. */
  pollMs: 500,
  /** How long agy may take to give a place it seemed to have, before a fallback is asked as well. */
  graceMs: 15_000,
  /** How long a full fallback list is waited for once agy is out. */
  waitMs: 120_000,
  /** How long a worker that is out is left alone while others can work. */
  restMs: 60_000,
  /** The same for a worker other than agy at its limit. agy's own reading is checked at once. */
  limitRestMs: 10 * 60_000,
  lookMs: 15_000,
};

type ReaderFailure = { count: number; engineFailures: number; failedAt: number; until: number; reason: string };

interface Pool {
  readerFailures: Map<string, ReaderFailure>;
  readerOk: Map<string, number>;
  audit: Map<string, number>;
  /** Places taken by daily requests, by worker. A job's own workers are counted by `jobs`. */
  used: Map<string, number>;
  /** Daily requests waiting for this worker. Bulk checks leave the next free place to them. */
  waiting: Map<string, number>;
  rest: Map<string, { until: number; limited: boolean }>;
  looks: Map<string, { at: number; ready: boolean; asking?: Promise<void> }>;
  /** Checks a job has on this worker, and whether the worker rests after failures there. */
  jobs: (key: string) => number;
  resting: (key: string) => boolean;
}
const pools = new WeakMap<DB, Pool>();
export function poolOf(db: DB) {
  let pool = pools.get(db);
  if (!pool)
    pools.set(db, (pool = {
      readerFailures: new Map(), readerOk: new Map(), audit: new Map(), used: new Map(), waiting: new Map(), rest: new Map(), looks: new Map(),
      jobs: () => 0, resting: () => false,
    }));
  return pool;
}
const add = (map: Map<string, number>, key: string, n: number) => map.set(key, (map.get(key) ?? 0) + n);
export const dailyUse = (db: DB, key: string) => poolOf(db).used.get(key) ?? 0;
export const auditUse = (db: DB, key: string) => poolOf(db).audit.get(key) ?? 0;
/** Places a job must leave free: those daily requests have, and those they wait for. */
export const keptForPeople = (db: DB, key: string) =>
  dailyUse(db, key) + (poolOf(db).waiting.get(key) ?? 0);

export const hold = (db: DB, key: string) => void add(poolOf(db).used, key, 1);
export const letGo = (db: DB, key: string) => void add(poolOf(db).used, key, -1);

/** How long this worker is still left alone. */
export const restLeft = (db: DB, key: string) =>
  Math.max((poolOf(db).rest.get(key)?.until ?? 0) - Date.now(), 0);
export const resting = (db: DB, key: string) => restLeft(db, key) > 0;
export const atLimit = (db: DB, key: string) => resting(db, key) && !!poolOf(db).rest.get(key)?.limited;
export function restAfter(db: DB, key: string, code: string) {
  const limited = code === 'quota_exhausted' || code === 'quota_reserved';
  if (!limited && !['signed_out', 'unreachable', 'quota_unknown'].includes(code)) return;
  const ms = limited && kindOf(key) !== 'agy' ? poolTimes.limitRestMs : poolTimes.restMs;
  poolOf(db).rest.set(key, { until: Date.now() + ms, limited });
}
export const worked = (db: DB, key: string) => void poolOf(db).rest.delete(key);
// Reader health is independent of the ordinary job lane and of the other model
// on the same worker. Expiry allows a probe. Only a verified reply resets the count.
/** One slow reply while others keep succeeding is load, not an outage. */
export const readerRecentlyOk = (db: DB, key: string, reader: AuditReader) =>
  Date.now() - (poolOf(db).readerOk.get(key + ':' + reader) ?? -Infinity) < readerSlowGraceMs;
export function readerFailed(db: DB, key: string, reader: AuditReader, reason: string, engine = true) {
  const failures = poolOf(db).readerFailures;
  const id = key + ':' + reader;
  const last = failures.get(id);
  // Calls already running when the reader first failed finish inside the same
  // cooldown; they are the same outage and must not double the wait again.
  if (last && Date.now() < last.until)
    return reason + ' (retry in ' + Math.ceil((last.until - Date.now()) / 60_000) + ' min)';
  const count = (last?.count ?? 0) + 1;
  const engineFailures = engine ? (last?.engineFailures ?? 0) + 1 : 0;
  const failedAt = Date.now();
  const minutes = Math.min(120, 10 * 2 ** (count - 1));
  failures.set(id, { count, engineFailures, failedAt, until: failedAt + minutes * 60_000, reason });
  return reason + ' (retry in ' + minutes + ' min)';
}

export function readerBlocked(db: DB, key: string, reader: AuditReader, now: number) {
  const failure = poolOf(db).readerFailures.get(key + ':' + reader);
  if (!failure) return;
  if (now < failure.until) return failure.reason + ' (cooling down)';
  if (failure.engineFailures < 5) return;
  const route = workerRoute(key);
  const health = route && auditHealth.get(route.origin);
  const usage = reader === 'gemini' ? health?.gemini : health?.usage;
  const fresh = usage?.weekly && Date.parse(usage.weekly.observedAt) > failure.failedAt &&
    Date.parse(usage.weekly.resetsAt) > now && usage.weekly.used < 100 &&
    (!usage.fiveHour || usage.fiveHour.used < 100 || Date.parse(usage.fiveHour.resetsAt) <= now);
  if (!fresh) return failure.reason + ' (waiting for fresh usage)';
}

export const readerSlowGraceMs = 5 * 60_000;
export function readerSucceeded(db: DB, key: string, reader: AuditReader) {
  poolOf(db).readerFailures.delete(key + ':' + reader);
  poolOf(db).readerOk.set(key + ':' + reader, Date.now());
}

/** After a sign-in: what was known about the earlier account no longer counts. */
export function startAfresh(db: DB, key: string) {
  worked(db, key);
  poolOf(db).looks.delete(key);
  for (const name of [key, key + ':claude']) {
    weeklySeen.delete(name);
    forgetWeekly(db, name);
  }
  for (const id of poolOf(db).readerFailures.keys())
    if (id.startsWith(key + ':')) poolOf(db).readerFailures.delete(id);
  for (const id of poolOf(db).readerOk.keys())
    if (id.startsWith(key + ':')) poolOf(db).readerOk.delete(id);
}

/** Asks the workers how much they can take. A recent answer is used again. */
export async function look(db: DB, keys: readonly string[]) {
  const { looks } = poolOf(db);
  await Promise.all(keys.map((key) => {
    const seen = looks.get(key) ?? { at: 0, ready: false };
    looks.set(key, seen);
    if (seen.at && Date.now() - seen.at < poolTimes.lookMs) return;
    const first = !seen.at;
    seen.asking ??= (async () => {
      try {
        const helper = container(key), route = workerRoute(key);
        if (helper) {
          await learnClaudeContainer(helper);
          seen.ready = claudeCapacity(helper.key) > 0;
        } else seen.ready = !!route && (await learnBridgeSlots(route));
      } finally {
        seen.at = Date.now();
        seen.asking = undefined;
      }
    })();
    // The last answer stands while a new one is on its way.
    return first ? seen.asking : undefined;
  }));
}

const capacity = (key: string) => {
  const helper = helperOf(key);
  return helper ? claudeCapacity(helper) : bridgeSlots(workerRoute(key));
};
/** `out`: paused, signed out, away, resting or at its limit. It is skipped. */
export function stateOf(db: DB, key: string, job = false, planned = 0): 'free' | 'full' | 'out' {
  const pool = poolOf(db);
  if (!workerRoute(key) || resting(db, key) || !pool.looks.get(key)?.ready) return 'out';
  // Pausing or limiting agy holds back jobs of many companies only, never a person's request.
  const main = key === mainWorker && !job;
  if (!main && (workerPaused(key) || workerControl(key).removing || pool.resting(key))) return 'out';
  const slots = main ? capacity(key) : allowedSlots(key, capacity(key));
  if (!slots) return 'out';
  const jobs = pool.jobs(key) + auditUse(db, key) + planned;
  const taken = jobs + (job ? keptForPeople(db, key) : dailyUse(db, key));
  // agy's limit is for jobs. Its places are for everyone.
  if (key === mainWorker && job && jobs >= slots) return 'full';
  return taken < (key === mainWorker ? capacity(key) : slots) ? 'free' : 'full';
}
/** Takes a place on the first worker that has one. Give it back with letGo. */
export function take(db: DB, keys: readonly string[], audit = false) {
  const key = keys.find((one) => stateOf(db, one, audit) === 'free');
  if (key) add(audit ? poolOf(db).audit : poolOf(db).used, key, 1);
  return key ?? null;
}
export const releaseAudit = (db: DB, key: string) => void add(poolOf(db).audit, key, -1);

async function untilStopped(work: Promise<void>, signal?: AbortSignal) {
  if (!signal) return work;
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => { stop = resolve; });
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
/** Waits for the first free place. Null once stopped, out of time, or with nobody left to wait for. */
export async function waitForPlace(
  db: DB, keys: readonly string[], signal: AbortSignal | undefined, ms = Infinity,
) {
  const end = Date.now() + ms;
  const { waiting } = poolOf(db);
  for (;;) {
    // A first look may take seconds. It goes on for the next request, but nobody has to stay for it.
    await untilStopped(look(db, keys), signal);
    if (signal?.aborted) return null;
    const key = take(db, keys);
    if (key) return key;
    const full = keys.filter((one) => stateOf(db, one) === 'full');
    if (ms !== Infinity && (!full.length || Date.now() >= end)) return null;
    for (const one of full) add(waiting, one, 1);
    try {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, poolTimes.pollMs);
        signal?.addEventListener('abort', done, { once: true });
      });
    } finally {
      // Taking a place follows in the same turn, so a bulk check cannot slip in between.
      for (const one of full) add(waiting, one, -1);
    }
  }
}

/** The worker for the next company of a job outside bulk import. Null: wait for a place. */
export function chooseForJob(db: DB) {
  const order = dailyOrder();
  if (order.length === 1) return mainWorker;
  const states = order.map((key) => stateOf(db, key, true));
  const free = states.indexOf('free');
  if (free >= 0) return order[free];
  // Nobody can work: agy says why and until when. A paused agy only waits.
  return states.every((state) => state === 'out') && !workerPaused(mainWorker) ? mainWorker : null;
}
/** Somebody on the list can work now, or as soon as a place is free. */
export const someoneCanWork = (db: DB) => dailyOrder().some((key) => stateOf(db, key, true) !== 'out');
