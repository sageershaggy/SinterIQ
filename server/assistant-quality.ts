import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Express, Request } from 'express';
import { z } from 'zod';
import type { Role } from '../shared/roles';
import type { Project, User } from '../shared/types';
import type { AiConfig } from './ai';
import { costByFeature } from './ai-cost';
import { usedThisMonth } from './assistant/budget';
import type { Converse } from './assistant/converse';
import { configKey, readAssistantSettings } from './assistant/settings';
import { installAssistantFeedbackSchema } from './assistant-feedback-schema';
import { adminOnly } from './auth';
import type { DB } from './database';
import { getProject } from './lead-query';
import { currentTraceId, identifier } from './request-telemetry';
import { HttpError, positiveId } from './validation';

export const FEEDBACK_REASONS = [
  'Wrong facts',
  'Not useful',
  'Too long',
  'Unsafe or private',
  'Other',
] as const;

export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];
export type FeedbackRating = 'up' | 'down';
export const ALLOWED_QUALITY_PERIODS = [7, 30, 90] as const;
export type QualityPeriodDays = (typeof ALLOWED_QUALITY_PERIODS)[number];

const SKILL_LABELS: Record<string, string> = {
  'start-my-day': 'Start my day',
  'explain-company': 'Explain a company',
  'find-companies': 'Find companies',
  'prepare-call': 'Prepare for this call',
  'why-now': 'Why contact now',
};

const feedbackBodySchema = z.discriminatedUnion('rating', [
  z.strictObject({
    rating: z.literal('up'),
    reason: z.null().optional(),
  }),
  z.strictObject({
    rating: z.literal('down'),
    reason: z.enum(FEEDBACK_REASONS),
  }),
]);

export interface AssistantFeedbackRecord {
  message_id: number;
  skill: string;
  rating: FeedbackRating;
  reason: FeedbackReason | null;
  created_at: string;
  updated_at: string;
}

export interface AssistantQualitySkillRow {
  skill: string;
  label: string;
  uses: number;
  up: number;
  down: number;
  thumbs_up_rate: number | null;
  top_down_reason: FeedbackReason | null;
  top_down_reason_count: number;
  avg_answer_ms: number | null;
  failures: {
    total: number;
    timeouts: number;
    provider_errors: number;
  };
}

export interface AssistantQualityPersonRow {
  account_id: number;
  name: string;
  role: Role;
  questions: number;
  last_used_at: string;
}

export interface AssistantEvalRunSummary {
  id: number;
  test_version: number;
  ran_at: string;
  passed: number;
  total: number;
  pass_threshold: number;
  ok: boolean;
  provider: string;
  model: string;
}

export interface AssistantQualityReport {
  period_days: QualityPeriodDays;
  since: string;
  month: string;
  current_test_version: number;
  summary: {
    questions_asked: number;
    people_using: number;
    thumbs_up: number;
    thumbs_down: number;
    feedback_total: number;
    thumbs_up_rate: number | null;
    avg_answer_ms: number | null;
    failures: {
      total: number;
      timeouts: number;
      provider_errors: number;
    };
  };
  cost: {
    month: string;
    assistant_cost_usd: number | null;
    workspace_cost_usd: number | null;
    assistant_input_tokens: number;
    assistant_output_tokens: number;
    assistant_calls: number;
    unpriced_calls: number;
    tokens_used: number;
    tokens_budget: number;
    budget_percent: number;
  };
  by_skill: AssistantQualitySkillRow[];
  by_person: AssistantQualityPersonRow[];
  latest_eval: AssistantEvalRunSummary | null;
}

export interface RecordEvalRunInput {
  testVersion: number;
  passed: number;
  total: number;
  passThreshold: number;
  ok: boolean;
  provider: string;
  model: string;
  configKey: string | null;
  ranAt?: string;
}

const turnFailureStore = new AsyncLocalStorage<{
  errorKind: 'timeout' | 'provider_error' | null;
}>();

function formatSkillLabel(skill: string): string {
  if (SKILL_LABELS[skill]) return SKILL_LABELS[skill];
  const cleaned = skill.replace(/[-_]+/g, ' ').trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : 'Unknown';
}

function roundPercent(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function microsToUsd(micros: number): number {
  return Number((micros / 1_000_000).toFixed(6));
}

function guessSkillFromRequest(body: unknown): string {
  if (!body || typeof body !== 'object') return 'unknown';
  const ctx = (body as { context?: unknown }).context;
  if (!ctx || typeof ctx !== 'object') return 'unknown';
  const companyId = (ctx as { company_id?: unknown }).company_id;
  const view = (ctx as { view?: unknown }).view;
  if (typeof companyId === 'number' && Number.isInteger(companyId) && companyId > 0) {
    return 'explain-company';
  }
  if (typeof view === 'string' && ['leads', 'pipeline', 'review'].includes(view)) {
    return 'find-companies';
  }
  return 'start-my-day';
}

/**
 * Resolves the live `testVersion` baked into `server/assistant/settings.ts`'s `configKey`
 * without editing `server/assistant/**`.
 */
export function currentAssistantTestVersion(
  config?: Pick<AiConfig, 'provider' | 'base_url' | 'model'>,
): number {
  const sample: AiConfig = {
    provider: config?.provider ?? 'openai_compatible',
    preset: 'custom',
    base_url: config?.base_url ?? 'https://example.com/v1',
    model: config?.model ?? 'probe',
    api_key: '',
    source: 'environment',
  };
  const target = configKey(sample);
  for (let version = 1; version <= 1000; version++) {
    const candidate = createHash('sha256')
      .update(JSON.stringify([sample.provider, sample.base_url, sample.model, version]))
      .digest('hex');
    if (candidate === target) return version;
  }
  return 5;
}

/**
 * Observes provider errors thrown by the assistant's `converse` function so timeout vs
 * provider error counts work accurately for all roles without editing `server/assistant/**`.
 */
export function observeAssistantConverse(base: Converse): Converse {
  return async (config, req) => {
    try {
      return await base(config, req);
    } catch (error) {
      const slot = turnFailureStore.getStore();
      if (slot) {
        const kind =
          error && typeof error === 'object' && 'kind' in error
            ? String((error as { kind?: unknown }).kind)
            : '';
        slot.errorKind = kind === 'timeout' ? 'timeout' : 'provider_error';
      }
      throw error;
    }
  };
}

/** Records one aggregate assistant evaluation run. Never stores question or answer text. */
export function recordEvalRun(db: DB, input: RecordEvalRunInput): number {
  const ranAt = input.ranAt || new Date().toISOString();
  const total = Math.max(1, Math.round(input.total));
  const passed = Math.max(0, Math.min(total, Math.round(input.passed)));
  const passThreshold = Math.max(0, Math.min(total, Math.round(input.passThreshold)));
  const testVersion = Math.max(1, Math.round(input.testVersion));
  const provider = identifier(input.provider.trim()) || input.provider.trim().slice(0, 80);
  const model = identifier(input.model.trim()) || input.model.trim().slice(0, 120);
  const res = db
    .prepare(
      `INSERT INTO assistant_eval_runs
        (test_version,passed,total,pass_threshold,ok,provider,model,config_key,ran_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      testVersion,
      passed,
      total,
      passThreshold,
      input.ok ? 1 : 0,
      provider,
      model,
      input.configKey,
      ranAt,
    );
  return Number(res.lastInsertRowid);
}

/** Opens the workspace database in `dataDir` and writes a single evaluation run row. */
export function recordEvalRunToDir(dataDir: string, input: RecordEvalRunInput): number {
  const db = new Database(path.join(dataDir, 'innovista.db'));
  try {
    db.pragma('busy_timeout = 5000');
    installAssistantFeedbackSchema(db);
    return recordEvalRun(db, input);
  } finally {
    db.close();
  }
}

/**
 * Saves or updates a person's thumbs-up / thumbs-down rating for their own assistant answer.
 * Never reads, stores, logs, or returns message text.
 */
export function saveAssistantFeedback(
  db: DB,
  project: Project,
  user: User,
  messageId: number,
  body: unknown,
  clock: () => number = Date.now,
): AssistantFeedbackRecord {
  const parsed = feedbackBodySchema.parse(body);
  const rating: FeedbackRating = parsed.rating;
  const reason: FeedbackReason | null = parsed.rating === 'down' ? parsed.reason : null;

  return db
    .transaction(() => {
      const msg = db
        .prepare(
          `SELECT m.id, m.author, m.skill
           FROM assistant_messages m
           JOIN assistant_threads t ON t.project_id = m.project_id AND t.id = m.thread_id
           WHERE m.project_id = ? AND m.id = ? AND t.account_id = ? AND t.role = ?`,
        )
        .get(project.id, messageId, user.id, user.role) as
        | { id: number; author: 'person' | 'assistant'; skill: string }
        | undefined;
      if (!msg) throw new HttpError(404, 'Message not found.');
      if (msg.author !== 'assistant') {
        throw new HttpError(400, 'Only assistant answers can be rated.');
      }

      const at = new Date(clock()).toISOString();
      db.prepare(
        `INSERT INTO assistant_feedback
          (project_id,message_id,account_id,skill,rating,reason,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?)
         ON CONFLICT(project_id,message_id) DO UPDATE SET
           rating = excluded.rating,
           reason = excluded.reason,
           updated_at = excluded.updated_at`,
      ).run(project.id, msg.id, user.id, msg.skill, rating, reason, at, at);

      const saved = db
        .prepare(
          `SELECT message_id, skill, rating, reason, created_at, updated_at
           FROM assistant_feedback
           WHERE project_id = ? AND message_id = ?`,
        )
        .get(project.id, msg.id) as AssistantFeedbackRecord;
      return saved;
    })
    .immediate();
}

function parseQualityPeriod(raw: unknown): QualityPeriodDays {
  if (raw === undefined || raw === '') return 30;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new HttpError(400, 'Period must be 7, 30 or 90 days.');
  }
  const value = Number(raw);
  if (value !== 7 && value !== 30 && value !== 90) {
    throw new HttpError(400, 'Period must be 7, 30 or 90 days.');
  }
  return value;
}

/**
 * Builds the Manager-only aggregate Assistant quality report.
 * Never selects or exposes conversation titles, message text, or per-person ratings.
 */
export function readAssistantQuality(
  db: DB,
  days: QualityPeriodDays,
  clock: () => number = Date.now,
): AssistantQualityReport {
  const nowMs = clock();
  const since = new Date(nowMs - days * 86_400_000).toISOString();
  const month = new Date(nowMs).toISOString().slice(0, 7);

  // Per-person usage ONLY (no ratings, no skills, no message text).
  const byPerson = db
    .prepare(
      `SELECT t.account_id, a.name, a.role, COUNT(*) AS questions, MAX(m.created_at) AS last_used_at
       FROM assistant_messages m
       JOIN assistant_threads t ON t.project_id = m.project_id AND t.id = m.thread_id
       JOIN accounts a ON a.id = t.account_id
       WHERE m.author = 'person' AND m.created_at >= ?
       GROUP BY t.account_id, a.name, a.role
       ORDER BY questions DESC, a.name ASC`,
    )
    .all(since) as AssistantQualityPersonRow[];

  const questionsAsked = byPerson.reduce((sum, row) => sum + row.questions, 0);
  const peopleUsing = byPerson.length;

  // Uses by skill from saved assistant answers.
  const skillUses = db
    .prepare(
      `SELECT skill, COUNT(*) AS uses
       FROM assistant_messages
       WHERE author = 'assistant' AND created_at >= ?
       GROUP BY skill`,
    )
    .all(since) as Array<{ skill: string; uses: number }>;

  // Aggregate feedback by skill (never joined to person names).
  const skillFeedback = db
    .prepare(
      `SELECT skill,
              SUM(CASE WHEN rating = 'up' THEN 1 ELSE 0 END) AS up,
              SUM(CASE WHEN rating = 'down' THEN 1 ELSE 0 END) AS down
       FROM assistant_feedback
       WHERE updated_at >= ?
       GROUP BY skill`,
    )
    .all(since) as Array<{ skill: string; up: number; down: number }>;

  const reasonRows = db
    .prepare(
      `SELECT skill, reason, COUNT(*) AS count
       FROM assistant_feedback
       WHERE rating = 'down' AND reason IS NOT NULL AND updated_at >= ?
       GROUP BY skill, reason`,
    )
    .all(since) as Array<{ skill: string; reason: FeedbackReason; count: number }>;

  // Turn latency and failures by skill.
  const skillMetrics = db
    .prepare(
      `SELECT skill,
              SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS ok_count,
              SUM(CASE WHEN ok = 1 THEN duration_ms ELSE 0 END) AS ok_duration_sum,
              SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS fail_total,
              SUM(CASE WHEN ok = 0 AND error_kind = 'timeout' THEN 1 ELSE 0 END) AS fail_timeouts,
              SUM(CASE WHEN ok = 0 AND error_kind = 'provider_error' THEN 1 ELSE 0 END) AS fail_provider
       FROM assistant_turn_metrics
       WHERE created_at >= ?
       GROUP BY skill`,
    )
    .all(since) as Array<{
    skill: string;
    ok_count: number;
    ok_duration_sum: number;
    fail_total: number;
    fail_timeouts: number;
    fail_provider: number;
  }>;

  const skillMap = new Map<
    string,
    {
      uses: number;
      up: number;
      down: number;
      reasons: Map<FeedbackReason, number>;
      okCount: number;
      okDurationSum: number;
      failTotal: number;
      failTimeouts: number;
      failProvider: number;
    }
  >();

  const touchSkill = (skill: string) => {
    let entry = skillMap.get(skill);
    if (!entry) {
      entry = {
        uses: 0,
        up: 0,
        down: 0,
        reasons: new Map(),
        okCount: 0,
        okDurationSum: 0,
        failTotal: 0,
        failTimeouts: 0,
        failProvider: 0,
      };
      skillMap.set(skill, entry);
    }
    return entry;
  };

  for (const row of skillUses) touchSkill(row.skill).uses = row.uses;
  for (const row of skillFeedback) {
    const entry = touchSkill(row.skill);
    entry.up = row.up;
    entry.down = row.down;
  }
  for (const row of reasonRows) {
    touchSkill(row.skill).reasons.set(row.reason, row.count);
  }
  for (const row of skillMetrics) {
    const entry = touchSkill(row.skill);
    entry.okCount = row.ok_count;
    entry.okDurationSum = row.ok_duration_sum;
    entry.failTotal = row.fail_total;
    entry.failTimeouts = row.fail_timeouts;
    entry.failProvider = row.fail_provider;
  }

  let totalUp = 0;
  let totalDown = 0;
  let totalOkCount = 0;
  let totalOkDuration = 0;
  let totalFailures = 0;
  let totalTimeouts = 0;
  let totalProviderErrors = 0;

  const bySkill: AssistantQualitySkillRow[] = [...skillMap.entries()]
    .map(([skill, entry]) => {
      totalUp += entry.up;
      totalDown += entry.down;
      totalOkCount += entry.okCount;
      totalOkDuration += entry.okDurationSum;
      totalFailures += entry.failTotal;
      totalTimeouts += entry.failTimeouts;
      totalProviderErrors += entry.failProvider;

      let topReason: FeedbackReason | null = null;
      let topReasonCount = 0;
      for (const reason of FEEDBACK_REASONS) {
        const count = entry.reasons.get(reason) ?? 0;
        if (count > topReasonCount) {
          topReasonCount = count;
          topReason = reason;
        }
      }

      return {
        skill,
        label: formatSkillLabel(skill),
        uses: entry.uses,
        up: entry.up,
        down: entry.down,
        thumbs_up_rate: roundPercent(entry.up, entry.up + entry.down),
        top_down_reason: topReason,
        top_down_reason_count: topReasonCount,
        avg_answer_ms: entry.okCount > 0 ? Math.round(entry.okDurationSum / entry.okCount) : null,
        failures: {
          total: entry.failTotal,
          timeouts: entry.failTimeouts,
          provider_errors: entry.failProvider,
        },
      };
    })
    .sort(
      (a, b) =>
        b.uses - a.uses ||
        b.up + b.down - (a.up + a.down) ||
        b.failures.total - a.failures.total ||
        a.skill.localeCompare(b.skill),
    );

  // Fall back to request telemetry only when assistant_turn_metrics has no records yet.
  let avgAnswerMs: number | null =
    totalOkCount > 0 ? Math.round(totalOkDuration / totalOkCount) : null;
  if (avgAnswerMs === null) {
    const historyAvg = db
      .prepare(
        `SELECT AVG(duration_ms) AS avg_ms
         FROM request_history
         WHERE route = '/api/projects/:projectId/assistant/messages'
           AND status >= 200 AND status < 300
           AND started_at >= ?`,
      )
      .get(since) as { avg_ms: number | null } | undefined;
    if (historyAvg && typeof historyAvg.avg_ms === 'number' && Number.isFinite(historyAvg.avg_ms)) {
      avgAnswerMs = Math.round(historyAvg.avg_ms);
    }
  }
  if (totalFailures === 0 && totalOkCount === 0) {
    const opFail = db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN error_code = 'timeout' THEN 1 ELSE 0 END) AS timeouts
         FROM request_operations
         WHERE operation = 'Assistant' AND ok = 0 AND started_at >= ?`,
      )
      .get(since) as { total: number; timeouts: number | null } | undefined;
    if (opFail && opFail.total > 0) {
      totalFailures = opFail.total;
      totalTimeouts = opFail.timeouts ?? 0;
      totalProviderErrors = totalFailures - totalTimeouts;
    }
  }

  // Monthly assistant cost and workspace cost vs budget.
  const assistantUsage = db
    .prepare(
      `SELECT COUNT(*) AS calls,
              COUNT(u.cost_micros) AS priced_calls,
              COALESCE(SUM(u.cost_micros), 0) AS total_micros,
              COALESCE(SUM(u.input_tokens), 0) AS input_tokens,
              COALESCE(SUM(u.output_tokens), 0) AS output_tokens
       FROM ai_usage_events u
       WHERE u.month = ?
         AND u.feature = 'other'
         AND u.trace_id IS NOT NULL
         AND (
           EXISTS (SELECT 1 FROM assistant_turn_metrics m WHERE m.trace_id = u.trace_id)
           OR EXISTS (SELECT 1 FROM request_operations o WHERE o.trace_id = u.trace_id AND o.operation = 'Assistant')
           OR EXISTS (SELECT 1 FROM request_history h WHERE h.trace_id = u.trace_id AND h.route = '/api/projects/:projectId/assistant/messages')
         )`,
    )
    .get(month) as {
    calls: number;
    priced_calls: number;
    total_micros: number;
    input_tokens: number;
    output_tokens: number;
  };

  const featureCosts = costByFeature(db, null, month);
  let workspacePriced = false;
  let workspaceCostSum = 0;
  for (const row of featureCosts) {
    if (row.cost_usd !== null) {
      workspacePriced = true;
      workspaceCostSum += row.cost_usd;
    }
  }

  const tokensUsed = usedThisMonth(db, nowMs);
  const tokensBudget = readAssistantSettings(db).monthly_tokens;

  // Latest evaluation run.
  const latestEvalRow = db
    .prepare(
      `SELECT id, test_version, ran_at, passed, total, pass_threshold, ok, provider, model
       FROM assistant_eval_runs
       ORDER BY ran_at DESC, id DESC
       LIMIT 1`,
    )
    .get() as
    | {
        id: number;
        test_version: number;
        ran_at: string;
        passed: number;
        total: number;
        pass_threshold: number;
        ok: number;
        provider: string;
        model: string;
      }
    | undefined;

  const feedbackTotal = totalUp + totalDown;
  return {
    period_days: days,
    since,
    month,
    current_test_version: currentAssistantTestVersion(),
    summary: {
      questions_asked: questionsAsked,
      people_using: peopleUsing,
      thumbs_up: totalUp,
      thumbs_down: totalDown,
      feedback_total: feedbackTotal,
      thumbs_up_rate: roundPercent(totalUp, feedbackTotal),
      avg_answer_ms: avgAnswerMs,
      failures: {
        total: totalFailures,
        timeouts: totalTimeouts,
        provider_errors: totalProviderErrors,
      },
    },
    cost: {
      month,
      assistant_cost_usd:
        assistantUsage.priced_calls > 0 ? microsToUsd(assistantUsage.total_micros) : null,
      workspace_cost_usd: workspacePriced ? Number(workspaceCostSum.toFixed(6)) : null,
      assistant_input_tokens: assistantUsage.input_tokens,
      assistant_output_tokens: assistantUsage.output_tokens,
      assistant_calls: assistantUsage.calls,
      unpriced_calls: assistantUsage.calls - assistantUsage.priced_calls,
      tokens_used: tokensUsed,
      tokens_budget: tokensBudget,
      budget_percent: roundPercent(tokensUsed, tokensBudget) ?? 0,
    },
    by_skill: bySkill,
    by_person: byPerson,
    latest_eval: latestEvalRow
      ? {
          id: latestEvalRow.id,
          test_version: latestEvalRow.test_version,
          ran_at: latestEvalRow.ran_at,
          passed: latestEvalRow.passed,
          total: latestEvalRow.total,
          pass_threshold: latestEvalRow.pass_threshold,
          ok: Boolean(latestEvalRow.ok),
          provider: latestEvalRow.provider,
          model: latestEvalRow.model,
        }
      : null,
  };
}

function recordTurnMetric(
  db: DB,
  params: {
    projectId: number;
    skill: string;
    durationMs: number;
    ok: boolean;
    errorKind: 'timeout' | 'provider_error' | null;
    traceId: string | null;
    createdAt: string;
  },
) {
  try {
    if (!db.open) return;
    db.prepare(
      `INSERT INTO assistant_turn_metrics
        (project_id,skill,duration_ms,ok,error_kind,trace_id,created_at)
       SELECT id,?,?,?,?,?,? FROM projects WHERE id = ?`,
    ).run(
      params.skill.slice(0, 80) || 'unknown',
      Math.max(0, Math.round(params.durationMs)),
      params.ok ? 1 : 0,
      params.ok ? null : (params.errorKind ?? 'provider_error'),
      params.traceId,
      params.createdAt,
      params.projectId,
    );
  } catch {
    // Telemetry must never break an assistant response.
  }
}

export function installAssistantQuality(
  app: Express,
  deps: { db: DB; clock?: () => number },
) {
  const { db } = deps;
  const clock = deps.clock ?? Date.now;

  // Non-invasive observer registered before installAssistant to record turn latency and failures
  // without editing server/assistant/** and without ever storing message text.
  app.use('/api/projects/:projectId/assistant/messages', (req: Request, res, next) => {
    if (req.method.toUpperCase() !== 'POST' || (req.path !== '/' && req.path !== '')) {
      return next();
    }
    const rawProjectId = Number(req.params.projectId);
    if (!Number.isSafeInteger(rawProjectId) || rawProjectId <= 0) return next();
    const startedPerf = performance.now();
    const startedClock = clock();
    const traceId = currentTraceId();
    const failureState = { errorKind: null as 'timeout' | 'provider_error' | null };
    let recorded = false;
    const originalJson = res.json.bind(res);

    res.json = ((payload: unknown) => {
      if (!recorded) {
        recorded = true;
        const status = res.statusCode || 200;
        const elapsedClock = clock() - startedClock;
        const elapsedPerf = Math.round(performance.now() - startedPerf);
        const durationMs = Math.max(0, elapsedClock > 0 ? Math.round(elapsedClock) : elapsedPerf);
        const createdAt = new Date(clock()).toISOString();

        if (status >= 200 && status < 300) {
          const messageSkill =
            payload &&
            typeof payload === 'object' &&
            'message' in payload &&
            (payload as { message?: { skill?: unknown } }).message?.skill;
          if (typeof messageSkill === 'string' && messageSkill.trim()) {
            recordTurnMetric(db, {
              projectId: rawProjectId,
              skill: messageSkill.trim(),
              durationMs,
              ok: true,
              errorKind: null,
              traceId,
              createdAt,
            });
          }
        } else if (status >= 500) {
          const payloadKind =
            payload && typeof payload === 'object' && 'kind' in payload
              ? String((payload as { kind?: unknown }).kind)
              : '';
          const errorKind: 'timeout' | 'provider_error' =
            payloadKind === 'timeout' ||
            failureState.errorKind === 'timeout' ||
            durationMs >= 59_000
              ? 'timeout'
              : 'provider_error';
          recordTurnMetric(db, {
            projectId: rawProjectId,
            skill: guessSkillFromRequest(req.body),
            durationMs,
            ok: false,
            errorKind,
            traceId,
            createdAt,
          });
        }
      }
      return originalJson(payload);
    }) as typeof res.json;

    turnFailureStore.run(failureState, () => next());
  });

  app.post('/api/projects/:projectId/assistant/messages/:messageId/feedback', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (project.archived_at) {
      throw new HttpError(409, 'This project is archived. Restore it first.');
    }
    if (req.viewAs) {
      throw new HttpError(403, 'Chat feedback is unavailable while viewing as someone else.');
    }
    const messageId = positiveId(req.params.messageId);
    res.json(saveAssistantFeedback(db, project, req.user, messageId, req.body, clock));
  });

  app.get('/api/settings/assistant/quality', adminOnly, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const days = parseQualityPeriod(req.query.days);
    res.json(readAssistantQuality(db, days, clock));
  });
}
