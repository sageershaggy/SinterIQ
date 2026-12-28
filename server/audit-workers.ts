import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { AuditConfig } from '../shared/data-audit';
import { defaultKeepWeekly, keptFor } from '../shared/weekly-keep';
import { generateData } from './ai';
import { meteredGenerate } from './ai-cost';
import { actualModel, AiUnavailable, dispatchContext, jobToken } from './ai-dispatch';
import { projectConfig } from './ai-task-config';
import { AuditModelUnavailable, checkReserve } from './agy';
import { readQuota, rememberQuota, reserveForWindows, reserveNow } from './agy-quota';
import { auditHealth, blockAuditModel, weeklySeen } from './bridge-slots';
import type { DB, Secrets } from './database';
import { claudeContainers, extraBridges } from './funding';
import { heldBack, noteWeekly, reservedWeek, weeklyExhausted } from './weekly-keep';
import { loadWorkerControls, workerLimit, workerName, workerPaused } from './worker-controls';
import {
  atLimit,
  auditUse,
  canDo,
  kindOf,
  look,
  poolOf,
  releaseAudit,
  readerBlocked,
  readerFailed,
  readerSucceeded,
  type ReaderFamily as Family,
  stateOf,
  take,
  workerRoute,
} from './worker-pool';
import {
  auditPrompt,
  InvalidReading,
  readerSchema,
  readerText,
  verifyReader,
  type ReaderInput,
} from './audit-reader';

export class AuditWait extends Error {}
class NoCapacity extends AuditWait {}
export const readerWait = { maxMs: 600_000, pollMs: 2_000 };
type Choice = { worker: string; family: Family };
const workerKey = z.string().regex(/^(?:(?:agy|codex)(?:-[23])?|claude-[1-9]|local-\d{2,5})$/);
const percent = z.int().min(0).max(90);
export const auditConfig = z.strictObject({
  workers: z
    .array(workerKey)
    .min(1)
    .max(11)
    .refine((keys) => new Set(keys).size === keys.length)
    .nullable()
    .default(null),
  keep_weekly: z
    .strictObject({
      percent: percent.default(defaultKeepWeekly),
      workers: z.record(workerKey, percent).optional(),
    })
    .prefault({}),
});

export function readerConfig(db: DB): AuditConfig {
  const raw = db.prepare('SELECT config FROM audit_control WHERE id=1').pluck().get() as string;
  return auditConfig.parse(JSON.parse(raw));
}

const keys = () => [
  ...claudeContainers().map((c) => workerName(c.key)),
  'codex',
  ...extraBridges('codex').map((c) => c.worker),
  'agy',
  ...extraBridges('agy').map((c) => c.worker),
];

function weeklyLimit(origin: string, now: number) {
  const w = auditHealth.get(origin)?.usage.weekly;
  if (!w || w.used < 100 || Date.parse(w.resetsAt) <= now) return;
  const date = new Date(w.resetsAt).toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  });
  return 'weekly limit (renews ' + date + ')';
}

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
  previous?: Family,
  correction?: Choice,
) {
  const reasons = new Set<string>();
  const choices: Choice[] = [];
  let busy = false;
  function wait(reason: string, temporary = false) {
    reasons.add(reason);
    return { choices: [] as Choice[], reasons, busy: temporary };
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
    return wait('Daily checks have priority', true);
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
  const { workers: selected, keep_weekly } = readerConfig(db);
  if (selected && !workers.some((key) => selected.includes(key)))
    return wait('No selected audit worker available');
  const now = Date.now();
  const eligible = (key: string) => {
    if (selected && !selected.includes(key)) return false;
    const route = workerRoute(key);
    const blocked = (reason: string, temporary = false) => {
      reasons.add(key + ' — ' + reason);
      busy ||= temporary;
      return false;
    };
    if (!route || !canDo(key, route.engine === 'codex' ? 'audit_codex' : 'audit_sonnet'))
      return blocked('reader unavailable');
    // Active audit reads are already counted by stateOf. Only reserve the
    // remaining plans here, without taking slots away from daily work.
    const inUse = auditUse(db, key);
    const reserved = Math.max(inUse, planned.get(key) ?? 0);
    const state = stateOf(db, key, true, reserved - inUse);
    if (workerPaused(key)) return blocked('paused by Manager');
    const health = auditHealth.get(route.origin);
    if (!health) return blocked('needs a signed-in worker with audit readers');
    const weeklyKey = health.grouped ? key + ':claude' : key;
    noteWeekly(db, weeklyKey, weeklySeen.get(weeklyKey) ?? undefined);
    if (health.grouped && !health.usage.weekly) return blocked('Claude usage unavailable');
    const limit = weeklyLimit(route.origin, now);
    if (limit) return blocked((route.engine === 'codex' ? 'Codex ' : 'Claude ') + limit);
    const short = health.usage.fiveHour;
    if (short && short.used >= 100 && Date.parse(short.resetsAt) > now)
      return blocked('5-hour limit');
    if (atLimit(db, key)) return blocked('quota limit or reserve');
    if (state === 'out' || retries.some((raw) => JSON.parse(raw)[key] > now))
      return blocked('offline, resting or unavailable');
    if (health.grouped) {
      const floor = reserveForWindows(db, reserve, now, health.usage);
      for (const window of ['weekly', 'fiveHour'] as const) {
        const w = health.usage[window];
        if (w && Date.parse(w.resetsAt) > now && w.used >= (1 - floor[window]) * 100)
          return blocked(window === 'weekly' ? 'weekly team reserve' : '5-hour team reserve');
      }
    } else if (route.engine === 'agy') {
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
    const percent = keptFor(keep_weekly, key);
    if (weeklyExhausted(db, weeklyKey, now)) return blocked('weekly limit');
    if (percent && heldBack(db, weeklyKey, percent, now, reservedWeek(db, project, key), true))
      return blocked('weekly hold (' + percent + '% kept)');
    if (state === 'full' || health.active + reserved >= workerLimit(key, health.slots))
      return blocked(poolOf(db).waiting.get(key) ? 'people waiting' : 'concurrency limit', true);
    return true;
  };
  for (const key of workers) {
    const families: Family[] = kindOf(key) === 'codex' ? ['codex'] : ['sonnet', 'opus'];
    if (correction && correction.worker !== key) continue;
    if (families.every((family) => family === previous)) continue;
    if (eligible(key)) {
      for (const family of families) {
        if (family === previous || (correction && family !== correction.family)) continue;
        const access = auditHealth.get(workerRoute(key)!.origin)?.modelErrors.get(family);
        const reason =
          access && access.retryAt > now ? access.reason : readerBlocked(db, key, family, now);
        if (reason) reasons.add(key + ' — ' + reason);
        else choices.push({ worker: key, family });
      }
    }
  }
  if (
    !previous &&
    !correction &&
    choices.length &&
    !choices.some((c) => c.family !== choices[0].family)
  )
    return wait('Waiting for a second distinct reader');
  return { choices, reasons, busy };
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
  type Retry = Choice & { reason: string };
  async function attempt(previous?: Family, deadline = Infinity, retry?: Retry) {
    if (!live() || !unchanged()) throw new AuditWait();
    const workers = await refreshReaders(db);
    if (!live() || !unchanged()) throw new AuditWait();
    if (Date.now() >= deadline)
      throw new AuditWait(
        retry ? 'Waiting for reader correction' : 'No free worker for the second reader',
      );
    // Every Codex bridge represents the same reader. agy and Claude can each run either Claude model.
    const { choices, reasons, busy } = freeReaders(
      db,
      projectId,
      workers,
      undefined,
      previous,
      retry,
    );
    const key = take(
      db,
      choices.map((c) => c.worker),
      true,
    );
    if (!key && previous === 'codex') reasons.add('Waiting for Sonnet or Opus');
    if (!key) {
      // Keep the first answer for a busy slot, but release the company during an outage.
      const message = [...reasons].join(' · ');
      throw busy ? new NoCapacity(message) : new AuditWait(message);
    }
    const family = choices.find((c) => c.worker === key)!.family;
    const name = family === 'codex' ? 'Codex' : 'Claude ' + family;
    const origin = workerRoute(key)!.origin;
    function unavailable(reason: string): never {
      blockAuditModel(origin, family, reason);
      throw new AuditWait(key + ' — ' + reason);
    }
    const token = jobToken(Date.now() + 350_000, live);
    token.engine = kindOf(key);
    token.worker = key;
    try {
      if (previous || retry) waiting('');
      const config = projectConfig(db, secrets, 'dna', projectId, 'dna', token);
      if (config.provider !== 'agy') throw new AuditWait();
      const prompt = retry
        ? auditPrompt + '\n\nYour last reply was rejected: ' + retry.reason + '. Fix it.'
        : auditPrompt;
      const raw = await generate(config, prompt, fields, {
        op: 'dna',
        bridgeOp: `audit_${family}`,
        answerSchema,
      });
      const model = actualModel(config);
      const expected =
        family === 'codex'
          ? /^agy\/codex-(?!.*\b(?:claude|sonnet|opus)\b).+$/i.test(model)
          : model === 'agy/claude-' + family || model === 'agy/claude-' + family + '-5-5';
      if (!expected || family === previous)
        unavailable('Unexpected audit model. Check access to ' + name + '.');
      try {
        const reading = verifyReader(input, raw);
        readerSucceeded(db, key, family);
        return { reading, family, model };
      } catch (error) {
        if (retry || !(error instanceof InvalidReading)) throw error;
        return { retry: { worker: key, family, reason: error.message } };
      }
    } catch (e) {
      if (e instanceof AuditModelUnavailable)
        unavailable('Cannot run ' + name + '. Check model access.');
      if (
        e instanceof AiUnavailable &&
        ['cancelled', 'settings_changed', 'not_allowed'].includes(e.code)
      )
        throw new AuditWait();
      if (
        e instanceof InvalidReading ||
        (e instanceof AiUnavailable && e.code !== 'input_too_large')
      ) {
        const engine =
          e instanceof InvalidReading || e.code === 'agy_failed' || e.code === 'timeout';
        const reason =
          e instanceof InvalidReading
            ? 'invalid reply'
            : e.code === 'agy_failed'
              ? 'engine failed'
              : e.code.replaceAll('_', ' ');
        const message = readerFailed(db, key, family, name + ' ' + reason, engine);
        poolOf(db).looks.delete(key);
        const limit = weeklyLimit(origin, Date.now());
        if (limit)
          throw new AuditWait(key + ' — ' + (family === 'codex' ? 'Codex ' : 'Claude ') + limit);
        throw new AuditWait(key + ' — ' + message);
      }
      throw e;
    } finally {
      releaseAudit(db, key);
    }
  }
  // Release and recheck capacity, settings and company state even for a correction.
  async function read(previous?: Family) {
    let retry: Retry | undefined;
    let deadline = previous ? Date.now() + readerWait.maxMs : Infinity;
    for (;;) {
      try {
        const result = await attempt(previous, deadline, retry);
        if (!result.retry) return result;
        retry = result.retry;
        deadline = Date.now() + readerWait.maxMs;
      } catch (error) {
        if (!(error instanceof NoCapacity) || !Number.isFinite(deadline) || !live() || !unchanged())
          throw error;
        const left = deadline - Date.now();
        if (left <= 0) throw error;
        waiting((retry ? 'Reader correction · ' : 'Second reader · ') + error.message);
        await sleep(Math.min(left, readerWait.pollMs));
      }
    }
  }
  const first = await read();
  const second = await read(first.family);
  return {
    readings: [first.reading, second.reading],
    models: [first.model, second.model],
  } as const;
}
