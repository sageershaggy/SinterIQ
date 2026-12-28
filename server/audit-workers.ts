import { setTimeout as sleep } from 'node:timers/promises';
import { defaultKeepWeekly, keptFor, type KeepWeekly } from '../shared/weekly-keep';
import { generateData } from './ai';
import { meteredGenerate } from './ai-cost';
import { actualModel, AiUnavailable, dispatchContext, jobToken } from './ai-dispatch';
import { projectConfig } from './ai-task-config';
import { AuditModelUnavailable, canRunAgain, checkReserve } from './agy';
import { readQuota, rememberQuota, reserveNow } from './agy-quota';
import { auditHealth, blockAuditModel, weeklySeen } from './bridge-slots';
import type { DB, Secrets } from './database';
import { claudeContainers, extraBridges } from './funding';
import { heldBack, noteWeekly, reservedWeek, weeklyBlocked } from './weekly-keep';
import { loadWorkerControls, workerLimit, workerName, workerPaused } from './worker-controls';
import {
  atLimit,
  canDo,
  kindOf,
  look,
  poolOf,
  releaseAudit,
  restAfter,
  stateOf,
  take,
  workerRoute,
} from './worker-pool';
import {
  auditPrompt,
  readerSchema,
  readerText,
  verifyReader,
  type ReaderInput,
} from './audit-reader';

export class AuditWait extends Error {}
class NoCapacity extends AuditWait {}
export const readerWait = { maxMs: 600_000, pollMs: 2_000 };
export class LostReply extends Error {}
const keys = () => [
  ...claudeContainers().map((c) => workerName(c.key)),
  'agy',
  ...extraBridges('agy').map((c) => c.worker),
];

export async function refreshReaders(db: DB) {
  const workers = keys();
  await look(db, workers);
  // A normal look can use the last answer during a refresh. Spare work waits for the new one.
  await Promise.all(workers.map((k) => poolOf(db).looks.get(k)?.asking));
  if (db.open) loadWorkerControls(db);
  return workers;
}

export function freeReaders(
  db: DB,
  project: number,
  workers: string[],
  planned = new Map<string, number>(),
  reasons = new Set<string>(),
) {
  function wait(reason: string) {
    reasons.add(reason);
    return [];
  }
  // Leave the next place to any queued daily qualification or DNA job.
  if (
    db
      .prepare(
        `SELECT 1 FROM qualification_jobs j WHERE j.status='RUNNING' AND j.bulk_run_id IS NULL
   AND EXISTS (SELECT 1 FROM qualification_job_items i WHERE i.project_id=j.project_id AND i.job_id=j.id
   AND i.status='PENDING' AND i.claim_id IS NULL) LIMIT 1`,
      )
      .get()
  )
    return wait('Daily checks have priority');
  const reserve = db
    .prepare(
      "SELECT agy_reserve_weekly weekly,agy_reserve_5h fiveHour FROM project_ai_settings WHERE project_id=? AND source='agy'",
    )
    .get(project) as { weekly: number; fiveHour: number } | undefined;
  if (!reserve) return wait('Project needs the agy source');
  try {
    if (dispatchContext(db, project, 'dna').funding !== 'agy')
      return wait('Project needs the agy source');
  } catch {
    return wait('Project DNA checks unavailable');
  }
  const retries = db
    .prepare(
      "SELECT worker_retry FROM qualification_jobs WHERE status='RUNNING' AND bulk_run_id IS NOT NULL AND worker_retry<>'{}'",
    )
    .pluck()
    .all() as string[];
  const active = db
    .prepare(
      "SELECT json_extract(config,'$.keep_weekly') FROM bulk_import_runs WHERE project_id=? AND finished_at IS NULL AND started_at IS NOT NULL",
    )
    .pluck()
    .get(project);
  const keep: KeepWeekly = typeof active === 'string' ? JSON.parse(active) : null;
  const now = Date.now();
  return workers.filter((key) => {
    const route = workerRoute(key);
    const blocked = (reason: string) => {
      reasons.add(key + ' — ' + reason);
      return false;
    };
    if (!route || !canDo(key, 'audit_sonnet')) return blocked('reader unavailable');
    const state = stateOf(db, key, true, planned.get(key));
    if (workerPaused(key)) return blocked('paused by Manager');
    if (atLimit(db, key)) return blocked('quota limit or reserve');
    if (state === 'out' || retries.some((raw) => JSON.parse(raw)[key] > now))
      return blocked('offline, resting or unavailable');
    if (state === 'full')
      return blocked(poolOf(db).waiting.get(key) ? 'people waiting' : 'concurrency limit');
    const health = auditHealth.get(route.origin);
    if (!health) return blocked('needs a signed-in worker with audit readers');
    if (health.modelError && health.modelError.retryAt > now)
      return blocked(health.modelError.reason);
    if (health.active + (planned.get(key) ?? 0) >= workerLimit(key, health.slots))
      return blocked('concurrency limit');
    for (const window of ['fiveHour', 'weekly'] as const) {
      const w = health.usage[window];
      if (w && w.used >= 100 && Date.parse(w.resetsAt) > now)
        return blocked(window === 'weekly' ? 'weekly limit' : '5-hour limit');
    }
    if (route.engine === 'agy') {
      rememberQuota(db, health.quota, key);
      const q = readQuota(db, key);
      const floor = reserveNow(db, reserve, now, key);
      try {
        checkReserve(q, floor);
      } catch {
        return blocked(
          q && q.weekly.remaining <= floor.weekly ? 'weekly team reserve' : '5-hour team reserve',
        );
      }
    }
    noteWeekly(db, key, weeklySeen.get(key) ?? undefined);
    const percent = keptFor(keep ?? { percent: defaultKeepWeekly }, key);
    if (weeklyBlocked(db, key, now)) return blocked('weekly limit');
    if (percent && heldBack(db, key, percent, now, reservedWeek(db, project, key), true))
      return blocked('weekly hold (' + percent + '% kept)');
    return true;
  });
}

export async function askReaders(
  db: DB,
  secrets: Secrets,
  projectId: number,
  input: ReaderInput,
  live: () => boolean,
  unchanged: () => boolean,
  waiting: (reason: string) => void,
) {
  const fields = { company: readerText(input) };
  const answerSchema = readerSchema(input);
  const generate = meteredGenerate(db, generateData, {
    op: 'dna',
    task: 'dna',
    feature: 'dna',
    projectId,
    leadId: input.id,
    actor: 'Data audit',
  });
  async function read(bridgeOp: 'audit_sonnet' | 'audit_opus', deadline = Infinity) {
    if (!live() || !unchanged()) throw new AuditWait();
    const workers = await refreshReaders(db);
    if (!live() || !unchanged()) throw new AuditWait();
    if (Date.now() >= deadline) throw new AuditWait('No free worker for the second reader');
    const reasons = new Set<string>();
    const key = take(db, freeReaders(db, projectId, workers, undefined, reasons), true);
    if (!key) throw new NoCapacity([...reasons].join(' · '));
    const family = bridgeOp.slice(6);
    const origin = workerRoute(key)!.origin;
    function unavailable(reason: string): never {
      blockAuditModel(origin, reason);
      throw new AuditWait(key + ' — ' + reason);
    }
    const token = jobToken(Date.now() + 350_000, live);
    token.engine = kindOf(key);
    token.worker = key;
    try {
      if (bridgeOp === 'audit_opus') waiting('');
      const config = projectConfig(db, secrets, 'dna', projectId, 'dna', token);
      if (config.provider !== 'agy') throw new AuditWait();
      const raw = await generate(config, auditPrompt, fields, {
        op: 'dna',
        bridgeOp,
        answerSchema,
      });
      if (
        !actualModel(config).endsWith('/claude-' + family) &&
        !actualModel(config).endsWith('/claude-' + family + '-5-5')
      )
        unavailable('Unexpected audit model. Check access to Claude ' + family + '.');
      return verifyReader(input, raw);
    } catch (e) {
      if (e instanceof AuditModelUnavailable)
        unavailable('Cannot run Claude ' + family + '. Check model access.');
      if (e instanceof AiUnavailable) {
        restAfter(db, key, e.code);
        if (e.code === 'cancelled' || e.code === 'settings_changed' || e.code === 'not_allowed')
          throw new AuditWait();
        if (e.code !== 'input_too_large' && !canRunAgain(e)) throw new LostReply();
        if (!['agy_failed', 'timeout', 'input_too_large'].includes(e.code))
          throw new NoCapacity(key + ' — ' + e.code.replaceAll('_', ' '));
      }
      throw e;
    } finally {
      releaseAudit(db, key);
    }
  }
  // One slot is enough. Release it and compete for a new bulk lease between blind readings.
  const first = await read('audit_sonnet');
  const deadline = Date.now() + readerWait.maxMs;
  for (;;) {
    try {
      return [first, await read('audit_opus', deadline)] as const;
    } catch (error) {
      if (!(error instanceof NoCapacity) || !live() || !unchanged()) throw error;
      const left = deadline - Date.now();
      if (left <= 0) throw error;
      waiting('Second reader · ' + error.message);
      await sleep(Math.min(left, readerWait.pollMs));
    }
  }
}
