import type { Express } from 'express';
import { z } from 'zod';
import { qualificationSample } from '../shared/cost-planner';
import {
  maxJobLeadIds,
  type QualificationEstimate,
  type QualificationLimits,
} from '../shared/qualification-jobs';
import type { User } from '../shared/types';
import { computeCostMicros, qualificationSpendMicros, getAiPriceTable } from './ai-cost';
import { currentUsageMonth } from './api-usage';
import { adminOnly } from './auth';
import { audit, type DB } from './database';
import { notifyProjectAccount } from './notifications';
import { HttpError } from './validation';

const key = 'qualification_limits';
const schema = z
  .object({
    bda_batch_size: z.number().int().min(1).max(maxJobLeadIds),
    bda_hourly_cap: z.number().int().positive(),
    monthly_limit_usd: z
      .number()
      .positive()
      .multipleOf(0.01)
      .max(Number.MAX_SAFE_INTEGER / 1_000_000)
      .nullable(),
  })
  .strict();

export function qualificationLimits(db: DB): QualificationLimits {
  const raw = db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(key);
  return typeof raw === 'string'
    ? schema.parse(JSON.parse(raw))
    : { bda_batch_size: 10, bda_hourly_cap: 30, monthly_limit_usd: null };
}

export function installQualificationLimits(app: Express, db: DB) {
  const path = '/api/settings/qualification-limits';
  app.get(path, adminOnly, (_req, res) => res.json(qualificationLimits(db)));
  app.put(path, adminOnly, (req, res) => {
    const limits = schema.parse(req.body);
    db.transaction(() => {
      db.prepare(
        'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      ).run(key, JSON.stringify(limits));
      audit(
        db,
        null,
        req.user.name,
        'settings.qualification_limits',
        'Updated qualification limits.',
      );
    })();
    res.json(limits);
  });
}

// Match AI cost, including successful checks in qualification_runs and failed or late
// charges in ai_usage_events. Unpriced usage contributes tokens but no dollars.
function remaining(db: DB, limit: number | null, month: string) {
  if (limit === null) return null;
  const spent = qualificationSpendMicros(db, month);
  return Math.max(0, Math.round(limit * 1_000_000) - spent) / 1_000_000;
}

export function qualificationEstimate(
  db: DB,
  model: string,
  count: number,
  role: User['role'],
): QualificationEstimate {
  const limits = qualificationLimits(db);
  const input = qualificationSample.input * count;
  const output = qualificationSample.output * count;
  const micros = computeCostMicros(input, output, model, getAiPriceTable(db));
  return {
    model,
    tokens: input + output,
    cost_usd: micros === null ? null : micros / 1_000_000,
    remaining_usd: remaining(db, limits.monthly_limit_usd, currentUsageMonth()),
    batch_limit: role === 'researcher' ? limits.bda_batch_size : null,
  };
}

// Called only at write boundaries, never by a read or a preview.
export function qualificationStopReason(db: DB, projectId: number) {
  const limit = qualificationLimits(db).monthly_limit_usd;
  const month = currentUsageMonth();
  if (limit === null || remaining(db, limit, month) !== 0) return '';
  const reason =
    'Monthly qualification limit of $' + limit.toFixed(2) + ' reached for ' + month + ' (UTC).';
  db.transaction(() => {
    const managers = db
      .prepare(
        `SELECT id FROM accounts a WHERE role='admin' AND active=1 AND removed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM project_notifications n WHERE n.account_id=a.id
        AND n.kind='qualification_job' AND n.title=?)`,
      )
      .all(reason) as { id: number }[];
    for (const { id } of managers)
      notifyProjectAccount(db, projectId, id, 'qualification_job', reason);
  }).immediate();
  return reason;
}

export function requireQualificationBudget(db: DB, projectId: number) {
  const reason = qualificationStopReason(db, projectId);
  if (reason) throw new HttpError(409, reason);
}

export function checkBatchSize(db: DB, user: User, count: number) {
  if (user.role === 'sales') throw new HttpError(403, 'Sales cannot run qualification.');
  const cap = qualificationLimits(db).bda_batch_size;
  if (user.role === 'researcher' && count > cap)
    throw new HttpError(
      403,
      'BDAs can check up to ' + cap + ' companies per run. Ask a Manager to run a larger batch.',
    );
}

// Reserve synchronously before DNA or research. Include one-company jobs so switching
// endpoints, sessions or projects cannot reset the rolling hour.
export function reserveSingleCheck(db: DB, user: User) {
  if (user.role !== 'researcher') return;
  db.transaction(() => {
    const at = Date.now();
    const cap = qualificationLimits(db).bda_hourly_cap;
    db.prepare('DELETE FROM qualification_starts WHERE started_at<=?').run(at - 3_600_000);
    const used = db
      .prepare('SELECT COUNT(*) FROM qualification_starts WHERE account_id=?')
      .pluck()
      .get(user.id) as number;
    if (used >= cap)
      throw new HttpError(
        429,
        'BDA limit of ' + cap + ' single-company checks per rolling hour reached.',
      );
    db.prepare('INSERT INTO qualification_starts(account_id,started_at) VALUES(?,?)').run(
      user.id,
      at,
    );
  }).immediate();
}
