import crypto from 'node:crypto';
import type { DB } from './database';
import { checkSteps, type CheckProgress, type CheckStep } from '../shared/check-progress';

interface Entry extends Omit<CheckProgress, 'step_ms' | 'usual_ms'> {
  since: number;
  usual: { answering: number; scoring: number };
}

/** What usually happens on this server, or a sensible guess before it has done any. */
function usualMs(db: DB, op: 'dna' | 'qualification', guess: number) {
  const recent = db
    .prepare(
      `SELECT duration_ms FROM ai_service_attempts
       WHERE op=? AND engine='agy' AND outcome='ok' ORDER BY id DESC LIMIT 20`,
    )
    .pluck()
    .all(op) as number[];
  if (recent.length < 3) return guess;
  return recent.sort((a, b) => a - b)[Math.floor(recent.length / 2)];
}

/** Where each company check that a person started is now. Bulk jobs are not followed here. */
function create(db: DB) {
  const entries = new Map<number, Entry>();
  function step(leadId: number, next: CheckStep, waiting = false) {
    const entry = entries.get(leadId);
    // Only forwards: a bulk job may be on the same company, and its steps are not this check's.
    if (!entry || checkSteps.indexOf(next) < checkSteps.indexOf(entry.step)) return;
    if (!entry.qualify && checkSteps.indexOf(next) > 2) return;
    if (entry.qualify && next === 'research' && entry.step !== 'saving') return;
    if (next === 'scoring' && !['research', 'scoring'].includes(entry.step)) return;
    if (next === entry.step && waiting === entry.waiting) return;
    Object.assign(entry, { step: next, waiting, since: Date.now() });
  }
  return {
    /** Follows `work`. A check inside a followed one keeps the outer one's record. */
    async during<T>(leadId: number, qualify: boolean, work: () => Promise<T>) {
      if (entries.has(leadId)) return work();
      entries.set(leadId, {
        id: crypto.randomUUID(),
        qualify,
        step: 'reading',
        waiting: false,
        pages: null,
        since: Date.now(),
        usual: {
          answering: usualMs(db, 'dna', 110_000),
          scoring: usualMs(db, 'qualification', 60_000),
        },
      });
      try {
        return await work();
      } finally {
        entries.delete(leadId);
      }
    },
    step,
    /** For `GenerateOptions.onPhase`: the wait for a slot, then the run. */
    phase: (leadId: number, at: 'answering' | 'scoring') => (phase: 'waiting' | 'running') =>
      step(leadId, at, phase === 'waiting'),
    pages(leadId: number, read: number, total: number) {
      const entry = entries.get(leadId);
      if (entry?.step === 'reading') entry.pages = { read, total };
    },
    get(leadId: number): CheckProgress | null {
      const entry = entries.get(leadId);
      if (!entry) return null;
      const { since, usual, ...rest } = entry;
      return {
        ...rest,
        step_ms: Date.now() - since,
        usual_ms: entry.step === 'scoring' ? usual.scoring : usual.answering,
      };
    },
  };
}

const byDatabase = new WeakMap<DB, ReturnType<typeof create>>();
export function checkProgress(db: DB) {
  let progress = byDatabase.get(db);
  if (!progress) byDatabase.set(db, (progress = create(db)));
  return progress;
}
