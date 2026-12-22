import { contextOf, dispatchContext, fundingOf, guardConfig } from './ai-dispatch';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { GenerationConfig, Generate } from './ai';
import type { Express } from 'express';
import { z } from 'zod';
import { qualificationSample } from '../shared/cost-planner';
import {
  maxJobLeadIds,
  missingQualificationPrice,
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
    email_code_required: z.boolean().default(true),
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
    : {
        email_code_required: true,
        bda_batch_size: 10,
        bda_hourly_cap: 30,
        monthly_limit_usd: null,
      };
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

export class QualificationStop extends HttpError {}

export function requireQualificationPrice(
  db: DB,
  config: GenerationConfig,
  bulk = false,
  limit = qualificationLimits(db).monthly_limit_usd,
) {
  const prices = getAiPriceTable(db);
  const { model } = config;
  if (
    fundingOf(config) === 'workspace' &&
    (bulk || limit !== null) &&
    !Object.hasOwn(prices, model)
  )
    throw new QualificationStop(409, missingQualificationPrice(model));
  return prices;
}

export function requireActiveProject(db: DB, projectId: number) {
  if (!db.prepare('SELECT 1 FROM projects WHERE id=? AND archived_at IS NULL').get(projectId))
    throw new QualificationStop(409, 'Project was archived or removed.');
}

function heldMicros(db: DB, month: string) {
  return db
    .prepare('SELECT COALESCE(SUM(cost_micros),0) FROM qualification_reservations WHERE month=?')
    .pluck()
    .get(month) as number;
}

function remainingMicros(db: DB, limit: number | null, month: string) {
  if (limit === null) return null;
  const spent = qualificationSpendMicros(db, month) + heldMicros(db, month);
  return Math.max(0, Math.round(limit * 1_000_000) - spent);
}

// Restarting invalidates outstanding estimates. Jobs retain only the configuration fingerprint.
const signingKey = randomBytes(32);
export const reviewEstimate = 'Review the new qualification estimate and confirm again.';

export function qualificationPricing(db: DB, config: GenerationConfig, prices = getAiPriceTable(db)) {
  const { provider, preset, base_url, model } = config;
  return createHash('sha256')
    .update(
      JSON.stringify([
        provider,
        preset,
        base_url,
        model,
        prices[model],
        fundingOf(config),
        contextOf(config)?.fingerprint,
      ]),
    )
    .digest('hex');
}

// Include the resolved count so changes to eligibility also invalidate a quote.
export function selectionDigest(count: number, selection: object) {
  return createHmac('sha256', signingKey)
    .update(JSON.stringify([count, selection]))
    .digest('hex');
}

function signEstimate(
  userId: number,
  projectId: number,
  digest: string,
  pricing: string,
  expires: number,
  nonce = randomBytes(16).toString('hex'),
) {
  const signature = createHmac('sha256', signingKey)
    .update(JSON.stringify([userId, projectId, digest, pricing, expires, nonce]))
    .digest('hex');
  return expires + '.' + nonce + '.' + digest + '.' + signature;
}

export function verifyEstimate(
  userId: number,
  projectId: number,
  digest: string,
  pricing: string,
  token?: string,
  withCode = false,
) {
  if (!token || !/^[1-9]\d{12}\.[a-f0-9]{32}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(token))
    throw new HttpError(409, reviewEstimate);
  const [timestamp, nonce, signedDigest] = token.split('.');
  const expires = Number(timestamp);
  const expected = signEstimate(userId, projectId, signedDigest, pricing, expires, nonce);
  if (
    (!withCode && expires <= Date.now()) ||
    !timingSafeEqual(Buffer.from(token), Buffer.from(expected))
  )
    throw new HttpError(409, reviewEstimate);
  if (signedDigest !== digest)
    throw new HttpError(409, 'The selection changed; review the new estimate.');
}

export function qualificationEstimate(
  db: DB,
  config: GenerationConfig | null,
  count: number,
  user: Pick<User, 'id' | 'role'>,
  projectId: number,
  digest?: string,
): QualificationEstimate {
  const limits = qualificationLimits(db);
  if (!config)
    return {
      model: '',
      tokens: 0,
      cost_usd: null,
      remaining_usd: null,
      count,
      code_required: false,
      confirmation_token: '',
      batch_limit: user.role === 'researcher' ? limits.bda_batch_size : null,
    };
  const { model } = config;
  const prices = requireQualificationPrice(db, config, count > 1, limits.monthly_limit_usd);
  const funding = fundingOf(config);
  const remaining =
    funding === 'workspace'
      ? remainingMicros(db, limits.monthly_limit_usd, currentUsageMonth())
      : null;
  const input = qualificationSample.input * count;
  const output = qualificationSample.output * count;
  const micros = funding === 'agy' ? 0 : computeCostMicros(input, output, model, prices);
  return {
    model,
    tokens: input + output,
    cost_usd: micros === null ? null : micros / 1_000_000,
    remaining_usd: remaining === null ? null : remaining / 1_000_000,
    count,
    code_required: count > 1 && limits.email_code_required,
    // Count-only previews cannot authorize a code or a job.
    confirmation_token: digest
      ? signEstimate(
          user.id,
          projectId,
          digest,
          qualificationPricing(db, config, prices),
          Date.now() + 5 * 60_000,
        )
      : '',
    batch_limit: user.role === 'researcher' ? limits.bda_batch_size : null,
  };
}

// Called only at write boundaries, never by a read or a preview.
export function qualificationStopReason(db: DB, projectId: number) {
  if (dispatchContext(db, projectId, 'qualification').funding !== 'workspace') return '';
  return workspaceStopReason(db, projectId);
}

function workspaceStopReason(db: DB, projectId: number) {
  const limit = qualificationLimits(db).monthly_limit_usd;
  const month = currentUsageMonth();
  if (limit === null || qualificationSpendMicros(db, month) < Math.round(limit * 1_000_000))
    return '';
  const reason =
    'Monthly qualification limit of $' + limit.toFixed(2) + ' reached for ' + month + ' (UTC).';
  db.transaction(() => {
    const managers = db
      .prepare(
        `SELECT id FROM accounts a WHERE role='admin' AND active=1 AND removed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM project_notifications n WHERE n.account_id=a.id
        AND n.kind='qualification_budget' AND n.title=?)`,
      )
      .all(reason) as { id: number }[];
    for (const { id } of managers)
      notifyProjectAccount(db, projectId, id, 'qualification_budget', reason);
  }).immediate();
  return reason;
}

export function requireQualificationBudget(db: DB, projectId: number) {
  requireActiveProject(db, projectId);
  const reason = qualificationStopReason(db, projectId);
  if (reason) throw new QualificationStop(409, reason);
}

// Runs inside the platform allowance queue, immediately before each provider request.
// A compatibility retry follows a rejected HTTP 400 and replaces its uncharged hold.
export function budgetedQualification(
  db: DB,
  projectId: number,
  base: Generate,
  pricing?: string,
): Generate {
  return async (config, system, input, options) => {
    // Project keys and agy still require a live route and the confirmed quote.
    if (fundingOf(config) !== 'workspace') {
      const check = () => {
        requireActiveProject(db, projectId);
        guardConfig(config, projectId);
        if (pricing && pricing !== qualificationPricing(db, config))
          throw new QualificationStop(409, reviewEstimate);
      };
      check();
      return base(config, system, input, { ...options, beforeRetry: check });
    }
    const reserve = db.transaction((previous?: number) => {
      if (previous) db.prepare('DELETE FROM qualification_reservations WHERE id=?').run(previous);
      requireQualificationBudget(db, projectId);
      const limit = qualificationLimits(db).monthly_limit_usd;
      // Only multi-company jobs carry a pricing fingerprint.
      const prices = requireQualificationPrice(db, config, !!pricing, limit);
      if (pricing && pricing !== qualificationPricing(db, config, prices))
        throw new QualificationStop(409, reviewEstimate);
      const month = currentUsageMonth();
      const estimate =
        computeCostMicros(
          qualificationSample.input,
          qualificationSample.output,
          config.model,
          prices,
        ) ?? 0;
      const left = remainingMicros(db, limit, month) ?? Infinity;
      // A final call can use the last fraction of an estimate, but never share it.
      if (left === 0 || (left < estimate && heldMicros(db, month) > 0))
        throw new QualificationStop(
          409,
          'Remaining qualification budget is reserved by checks in progress. Try again later.',
        );
      const id = Number(
        db
          .prepare('INSERT INTO qualification_reservations(month,cost_micros) VALUES(?,?)')
          .run(month, Math.min(estimate, left)).lastInsertRowid,
      );
      return { id, prices, month };
    });
    let hold = reserve.immediate();
    const release = db.prepare('DELETE FROM qualification_reservations WHERE id=?');
    // Settle when usage arrives, even if parsing the reply later fails. Some
    // connectors can report several usage deltas in one generation.
    const charge = db.transaction((inputTokens: number, outputTokens: number) => {
      release.run(hold.id);
      const cost = computeCostMicros(inputTokens, outputTokens, config.model, hold.prices);
      if (cost) {
        db.prepare('INSERT INTO qualification_charges(month,cost_micros) VALUES(?,?)').run(
          hold.month,
          cost,
        );
        workspaceStopReason(db, projectId);
      }
    });
    try {
      return await base(config, system, input, {
        ...options,
        beforeRetry() {
          hold = reserve.immediate(hold.id);
        },
        onUsage(usage) {
          if (db.open) charge.immediate(usage.input_tokens, usage.output_tokens);
          options?.onUsage?.(usage);
        },
      });
    } finally {
      // A rejected request may finish without a usage report.
      if (db.open) release.run(hold.id);
    }
  };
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

// Preflight gives combined imports an immediate warning. Only the worker consumes a slot.
export function checkHourlyAllowance(db: DB, user: Pick<User, 'role' | 'id'>, at = Date.now()) {
  if (user.role !== 'researcher') return;
  const cap = qualificationLimits(db).bda_hourly_cap;
  const used = db
    .prepare('SELECT COUNT(*) FROM qualification_starts WHERE account_id=? AND started_at>?')
    .pluck()
    .get(user.id, at - 3_600_000) as number;
  if (used >= cap)
    throw new QualificationStop(
      429,
      'BDA limit of ' + cap + ' company checks per rolling hour reached.',
    );
}

// Match the analysis pool lifetime, including DNA collection and the pool deadline.
// A queued single-company job also reserves its starter's slot until it ends.
const activeSingles = new WeakMap<DB, Set<number>>();
export const singleBusy = 'One check at a time';

export function requireSingleSlot(db: DB, accountId: number) {
  if (
    activeSingles.get(db)?.has(accountId) ||
    db
      .prepare(
        "SELECT 1 FROM qualification_jobs WHERE status='RUNNING' AND total=1 AND created_by_id=?",
      )
      .get(accountId)
  )
    throw new HttpError(429, singleBusy);
}

export async function runSingleCheck<T>(
  db: DB,
  accountId: number,
  work: () => Promise<T>,
  queued = false,
) {
  if (!queued) requireSingleSlot(db, accountId);
  const active = activeSingles.get(db) ?? new Set<number>();
  if (active.has(accountId)) throw new HttpError(429, singleBusy);
  activeSingles.set(db, active);
  active.add(accountId);
  try {
    return await work();
  } finally {
    active.delete(accountId);
  }
}

/** A company paused by a provider limit keeps its place, so its next go must not count again. */
export function releaseCompanyCheck(db: DB, user: Pick<User, 'role' | 'id'>) {
  if (user.role !== 'researcher') return;
  db.prepare(
    `DELETE FROM qualification_starts WHERE rowid=(
      SELECT rowid FROM qualification_starts WHERE account_id=? ORDER BY started_at DESC,rowid DESC LIMIT 1)`,
  ).run(user.id);
}

export function reserveCompanyCheck(db: DB, user: Pick<User, 'role' | 'id'>) {
  if (user.role !== 'researcher') return;
  db.transaction(() => {
    const at = Date.now();
    checkHourlyAllowance(db, user, at);
    db.prepare('DELETE FROM qualification_starts WHERE started_at<=?').run(at - 3_600_000);
    db.prepare('INSERT INTO qualification_starts(account_id,started_at) VALUES(?,?)').run(
      user.id,
      at,
    );
  }).immediate();
}
