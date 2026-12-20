import {
  guardConfig,
  contextOf,
  actualModel,
  setActualModel,
  AiUnavailable,
  type DispatchOp,
} from './ai-dispatch';
import { cleanKey } from '../shared/ai-providers';
import type { AiTaskId } from '../shared/ai-tasks';
import { assertSafeModel, containsCredential, envCredentials } from './ai-model';
import { HttpError } from './validation';
import { withFeature } from './operations';
import { guardGeneration } from './limits';
import { currentTraceId } from './request-telemetry';
import type {
  AiCostFeatureRow,
  AiCostProjectRow,
  AiCostSource,
  AiCostSummary,
  AiFeature,
  AiPriceTable,
  AiUsageEventItem,
  LeadAiCost,
} from '../shared/ai-cost';
import type { AiConfig, Generate } from './ai';
import { currentUsageMonth } from './api-usage';
import { now, type DB, type Secrets } from './database';

export const AI_PRICE_TABLE_KEY = 'ai_price_table';
export const builtInPrices: AiPriceTable = {
  'gpt-6-sol': { in_per_m: 2, out_per_m: 10 },
  'openai/gpt-6-sol': { in_per_m: 2, out_per_m: 10 },
  'gpt-6-luna': { in_per_m: 0.1, out_per_m: 0.5 },
  'openai/gpt-6-luna': { in_per_m: 0.1, out_per_m: 0.5 },
};

// Only untagged historical calls need request telemetry to identify the Assistant.
export const assistantUsageSql = `(u.task='assistant' OR (
  u.task IS NULL AND u.feature='other' AND u.trace_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM assistant_turn_metrics m WHERE m.trace_id=u.trace_id)
    OR EXISTS (SELECT 1 FROM request_operations o WHERE o.trace_id=u.trace_id AND o.operation='Assistant')
    OR EXISTS (SELECT 1 FROM request_history h WHERE h.trace_id=u.trace_id AND h.route='/api/projects/:projectId/assistant/messages')
  )
))`;

export interface RecordAiUsageInput {
  feature: AiFeature;
  task?: AiTaskId;
  projectId: number | null;
  leadId?: number | null;
  provider?: string;
  model?: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  units?: number;
  /** Explicit cost in millionths of USD (e.g. manual video entry or 0 for local resvg work). */
  costMicros?: number | null;
  costSource?: AiCostSource;
  actor?: string;
  createdAt?: string;
  month?: string;
}

export interface MeteredGenerateContext {
  op: DispatchOp;
  feature: AiFeature;
  task?: AiTaskId;
  projectId: number | null;
  leadId?: number | null;
  actor?: string;
  units?: number;
}

// Direct entries (including manual costs) have no provider config. Check the live
// saved key too, without keeping a decrypted credential between calls.
const matchesSavedKey = new WeakMap<DB, (candidate: string) => boolean>();

/**
 * Checks whether a candidate string (such as a model name or custom endpoint address)
 * matches or embeds any workspace credential (environment or saved) or any project's
 * saved credential. Decrypts each stored key individually so a damaged key never breaks
 * checks for other keys.
 */
export function containsSavedCredential(db: DB, candidate: string): boolean {
  if (!candidate) return false;
  if (containsCredential(candidate, envCredentials())) return true;
  return Boolean(matchesSavedKey.get(db)?.(candidate));
}

export function assertUsageModel(
  db: DB,
  model: string,
  apiKey = '',
  options?: { allowAgy?: boolean },
) {
  assertSafeModel(model, apiKey);
  if (!options?.allowAgy && /^agy\//i.test(model.trim())) {
    throw new HttpError(400, 'Model names starting with agy/ are reserved.');
  }
  if (containsSavedCredential(db, model)) throw new HttpError(400, 'Enter a valid model name.');
}

export function installAiCostSchema(db: DB, secrets?: Secrets) {
  if (secrets) {
    const workspaceKeys = db.prepare(
      "SELECT value FROM settings WHERE key IN ('api_key','jev_api_key','tavily_api_key','google_places_api_key') AND value <> ''",
    );
    matchesSavedKey.set(db, (candidate) => {
      const cleaned = cleanKey(candidate);
      if (!cleaned) return false;
      const savedWorkspace: string[] = [];
      for (const row of workspaceKeys.all() as Array<{ value: string }>) {
        if (!row.value) continue;
        try {
          const decrypted = secrets.decrypt(row.value);
          if (decrypted) savedWorkspace.push(decrypted);
        } catch {
          // A damaged workspace key must not disable metering across projects.
        }
      }
      if (savedWorkspace.length && containsCredential(candidate, savedWorkspace)) return true;

      const hasProjectAi = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_ai_settings'")
        .get();
      if (!hasProjectAi) return false;
      const fp = secrets.fingerprint(cleaned);
      if (
        db
          .prepare(
            'SELECT 1 FROM project_ai_settings WHERE api_key_fp=? OR tavily_key_fp=? OR places_key_fp=? LIMIT 1',
          )
          .get(fp, fp, fp)
      ) {
        return true;
      }
      const projectRows = db
        .prepare(
          "SELECT api_key, tavily_key, places_key FROM project_ai_settings WHERE api_key <> '' OR tavily_key <> '' OR places_key <> ''",
        )
        .all() as Array<{ api_key: string; tavily_key: string; places_key: string }>;
      for (const row of projectRows) {
        const rowCreds: string[] = [];
        for (const enc of [row.api_key, row.tavily_key, row.places_key]) {
          if (!enc) continue;
          try {
            const decrypted = secrets.decrypt(enc);
            if (decrypted) rowCreds.push(decrypted);
          } catch {
            // A damaged key in one project must not disable metering in another.
          }
        }
        if (rowCreds.length && containsCredential(candidate, rowCreds)) return true;
      }
      return false;
    });
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month TEXT NOT NULL,
      feature TEXT NOT NULL CHECK(feature IN (
        'qualification',
        'research',
        'drafts',
        'reply_classification',
        'training_analysis',
        'dna',
        'video_script',
        'company_image',
        'video',
        'other'
      )),
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
      provider TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      input_tokens INTEGER,
      output_tokens INTEGER,
      units INTEGER NOT NULL DEFAULT 1,
      cost_micros INTEGER,
      cost_source TEXT NOT NULL DEFAULT 'none'
        CHECK(cost_source IN ('none','price_table','manual')),
      actor TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_usage_project_month
      ON ai_usage_events(project_id, month, feature);
    CREATE INDEX IF NOT EXISTS ai_usage_lead
      ON ai_usage_events(project_id, lead_id);
  `);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('ai_usage_events') WHERE name='trace_id'").get())
    db.exec('ALTER TABLE ai_usage_events ADD COLUMN trace_id TEXT');
  if (!db.prepare("SELECT 1 FROM pragma_table_info('ai_usage_events') WHERE name='task'").get())
    db.exec('ALTER TABLE ai_usage_events ADD COLUMN task TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS ai_usage_month_task ON ai_usage_events(month, task)');
  db.exec('CREATE INDEX IF NOT EXISTS ai_usage_trace ON ai_usage_events(trace_id) WHERE trace_id IS NOT NULL');
  // Keep workspace charges independent of deletable projects, companies and runs.
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS qualification_charges (
        month TEXT NOT NULL, cost_micros INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS qualification_charges_month ON qualification_charges(month);
      CREATE TABLE IF NOT EXISTS qualification_reservations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, month TEXT NOT NULL, cost_micros INTEGER NOT NULL
      );
    `);
    const mark = db.prepare("INSERT OR IGNORE INTO meta(key,value) VALUES(?,'1')");
    const initial = mark.run('qualification_charges_v1').changes;
    const backfill = mark.run('ai_builtin_prices_v1').changes;
    if (!initial && !backfill) return;
    const saved = getSavedAiPriceTable(db);
    const adopt = db.prepare(`INSERT INTO qualification_charges
      SELECT substr(created_at,1,7),round(input_tokens * ? + output_tokens * ?)
      FROM qualification_runs WHERE model=? AND input_tokens>=0 AND output_tokens>=0`);
    // Keep the original migration limited to saved prices when both run on the same boot.
    if (initial) {
      db.exec(`INSERT INTO qualification_charges
        SELECT month,cost_micros FROM ai_usage_events
        WHERE feature='qualification' AND cost_micros IS NOT NULL`);
      for (const [model, rate] of Object.entries(saved))
        adopt.run(rate.in_per_m, rate.out_per_m, model);
    }
    if (backfill) {
      const fill = db.prepare(`UPDATE ai_usage_events
        SET cost_micros=round(input_tokens * ? + output_tokens * ?), cost_source='price_table'
        WHERE model=? AND cost_micros IS NULL AND input_tokens>=0 AND output_tokens>=0`);
      for (const [model, rate] of Object.entries(builtInPrices)) {
        if (Object.hasOwn(saved, model)) continue;
        adopt.run(rate.in_per_m, rate.out_per_m, model);
        fill.run(rate.in_per_m, rate.out_per_m, model);
      }
    }
  }).immediate();
}

function microsToUsd(micros: number): number {
  return Number((micros / 1_000_000).toFixed(6));
}

export function getAiPriceTable(db: DB): AiPriceTable {
  return { ...builtInPrices, ...getSavedAiPriceTable(db) };
}

export function getSavedAiPriceTable(db: DB): AiPriceTable {
  const row = db
    .prepare('SELECT value FROM settings WHERE key=?')
    .get(AI_PRICE_TABLE_KEY) as { value: string } | undefined;
  if (!row?.value) return {};
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: AiPriceTable = {};
    for (const [model, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const inVal = (entry as { in_per_m?: unknown }).in_per_m;
      const outVal = (entry as { out_per_m?: unknown }).out_per_m;
      if (
        typeof inVal === 'number' &&
        Number.isFinite(inVal) &&
        inVal >= 0 &&
        typeof outVal === 'number' &&
        Number.isFinite(outVal) &&
        outVal >= 0
      ) {
        out[model] = { in_per_m: inVal, out_per_m: outVal };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveAiPriceTable(db: DB, prices: AiPriceTable): void {
  db.prepare(
    'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
  ).run(AI_PRICE_TABLE_KEY, JSON.stringify(prices));
}

export function computeCostMicros(
  inputTokens: number | null,
  outputTokens: number | null,
  model: string,
  prices: AiPriceTable,
): number | null {
  if (
    inputTokens === null ||
    outputTokens === null ||
    !Number.isFinite(inputTokens) ||
    !Number.isFinite(outputTokens) ||
    inputTokens < 0 ||
    outputTokens < 0
  ) {
    return null;
  }
  const price = prices[model];
  if (!Object.hasOwn(prices, model) || !price) return null;
  return Math.round(inputTokens * price.in_per_m + outputTokens * price.out_per_m);
}

export function qualificationSpendMicros(db: DB, month: string) {
  return db.prepare(
    'SELECT COALESCE(SUM(cost_micros),0) FROM qualification_charges WHERE month=?',
  ).pluck().get(month) as number;
}

function normalizeTokenCount(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

/**
 * Records one AI usage event in ai_usage_events. Never stores prompt or output text.
 * Shared recorder for all features, including DNA (feature: 'dna'), Phase 4.1 local image
 * rendering (provider: '', model: 'resvg', costMicros: 0, costSource: 'none'), and Phase 4.2
 * video scripts and manual video costs.
 */
export function recordAiUsage(db: DB, event: RecordAiUsageInput): number {
  if (event.feature !== 'qualification') return insertUsage(db, event);
  return db.transaction(() => {
    const id = insertUsage(db, event);
    db.prepare(`INSERT INTO qualification_charges SELECT month,cost_micros
      FROM ai_usage_events WHERE id=? AND cost_micros IS NOT NULL`).run(id);
    return id;
  }).immediate();
}

function insertUsage(db: DB, event: RecordAiUsageInput): number {
  const createdAt = event.createdAt || now();
  const month =
    event.month ||
    (/^\d{4}-\d{2}/.test(createdAt) ? createdAt.slice(0, 7) : currentUsageMonth());
  const provider = (event.provider || '').slice(0, 80);
  const model = event.model ?? '';
  const allowAgy =
    event.provider === 'agy' && event.costMicros === 0 && event.costSource === 'none';
  if (model) assertUsageModel(db, model, '', { allowAgy });
  const inputTokens = normalizeTokenCount(event.inputTokens);
  const outputTokens = normalizeTokenCount(event.outputTokens);
  const units = Math.max(1, Math.round(event.units ?? 1));
  const actor = (event.actor || '').slice(0, 120);

  let costMicros: number | null;
  let costSource: AiCostSource;
  if (event.costMicros !== undefined) {
    costMicros = event.costMicros === null ? null : Math.round(event.costMicros);
    costSource = event.costSource ?? (costMicros !== null ? 'manual' : 'none');
  } else {
    const prices = getAiPriceTable(db);
    costMicros = computeCostMicros(inputTokens, outputTokens, model, prices);
    costSource = costMicros !== null ? 'price_table' : 'none';
  }

  const res = db
    .prepare(
      `INSERT INTO ai_usage_events
        (month,feature,project_id,lead_id,provider,model,input_tokens,output_tokens,units,cost_micros,cost_source,actor,created_at,trace_id,task)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      month,
      event.feature,
      event.projectId ?? null,
      event.leadId ?? null,
      provider,
      model,
      inputTokens,
      outputTokens,
      units,
      costMicros,
      costSource,
      actor,
      createdAt,
      currentTraceId(),
      event.task ?? null,
    );
  return Number(res.lastInsertRowid);
}

/**
 * Wraps a Generate function, summing any repeated onUsage calls in one invocation and recording
 * a single ai_usage_events row on both success and failure. Never records prompt or output text.
 */
export function meteredGenerate(
  db: DB,
  base: Generate,
  ctx: MeteredGenerateContext,
): Generate {
  return async (config, system, input, options) => {
    assertUsageModel(db, config.model, config.api_key);
    guardConfig(config, ctx.projectId);
    if (options.op !== ctx.op || (contextOf(config) && contextOf(config)?.op !== ctx.op))
      throw new AiUnavailable('not_allowed');
    const generate = guardGeneration(db, base);
    let refused = false;
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    try {
      return await withFeature(ctx.feature, () =>
        generate(config, system, input, {
          ...options,
          onUsage: (usage) => {
            if (usage.model) {
              assertUsageModel(db, usage.model, config.api_key);
              setActualModel(config, usage.model);
            }
            inputTokens = (inputTokens ?? 0) + usage.input_tokens;
            outputTokens = (outputTokens ?? 0) + usage.output_tokens;
            options?.onUsage?.(usage);
          },
        }),
      );
    } catch (error) {
      refused = error instanceof AiUnavailable && inputTokens === null;
      throw error;
    } finally {
      if (!refused)
        recordAiUsage(db, {
          feature: ctx.feature,
          task: ctx.task,
          projectId: ctx.projectId,
          leadId: ctx.leadId ?? null,
          provider: config.provider,
          model: actualModel(config),
          inputTokens,
          outputTokens,
          units: ctx.units ?? 1,
          actor: ctx.actor ?? '',
        });
    }
  };
}

/**
 * Research and judgement share one qualification_runs row. Only charges that
 * cannot belong to that row (failed checks or late research) become events.
 */
export function qualificationUsage(
  db: DB,
  base: Generate,
  config: AiConfig,
  projectId: number,
  leadId: number,
  actor: string,
) {
  assertUsageModel(db, config.model, config.api_key);
  const tokens = { input_tokens: null as number | null, output_tokens: null as number | null };
  let settled = false;

  function recordSeparate(usage: typeof tokens) {
    if (!db.open || usage.input_tokens === null) return;
    const lead = db.prepare('SELECT 1 FROM leads WHERE project_id=? AND id=?').get(projectId, leadId);
    // The provider call was already charged. This row is for the usage report only.
    insertUsage(db, {
      feature: 'qualification',
      task: 'qualification',
      actor,
      projectId: lead ? projectId : null,
      leadId: lead ? leadId : null,
      provider: config.provider,
      model: actualModel(config),
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
    });
  }

  const generate: Generate = (_, system, input, options) => {
    guardConfig(config, projectId);
    return withFeature('qualification', () =>
      base(config, system, input, {
        ...options,
        onUsage(usage) {
          if (usage.model) {
            assertUsageModel(db, usage.model, config.api_key);
            setActualModel(config, usage.model);
          }
          if (settled) recordSeparate(usage);
          else {
            tokens.input_tokens = (tokens.input_tokens ?? 0) + usage.input_tokens;
            tokens.output_tokens = (tokens.output_tokens ?? 0) + usage.output_tokens;
          }
          options?.onUsage?.(usage);
        },
      }),
    );
  };

  return {
    tokens,
    generate,
    settle(saved: boolean) {
      if (settled) return;
      settled = true;
      if (!saved) recordSeparate(tokens);
    },
  };
}

interface RawFeatureAgg {
  feature: AiFeature;
  events: number;
  units: number;
  input_tokens: number;
  output_tokens: number;
  priced_count: number;
  total_micros: number;
}

interface QualRunRow {
  id: number;
  project_id: number;
  provider: string;
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  created_at: string;
  created_by: string;
}

function toFeatureRow(agg: RawFeatureAgg): AiCostFeatureRow {
  return {
    feature: agg.feature,
    events: agg.events,
    units: agg.units,
    input_tokens: agg.input_tokens,
    output_tokens: agg.output_tokens,
    cost_usd: agg.priced_count > 0 ? microsToUsd(agg.total_micros) : null,
  };
}

/**
 * Aggregates AI usage by feature for a month across the workspace (projectId = null) or one
 * project. Includes a 'qualification' row synthesized from qualification_runs so qualification
 * runs are counted once and never duplicated into ai_usage_events.
 */
export function costByFeature(
  db: DB,
  projectId: number | null,
  month: string,
): AiCostFeatureRow[] {
  const rows = (
    projectId === null
      ? db
          .prepare(
            `SELECT feature,
                    COUNT(*) AS events,
                    COALESCE(SUM(units), 0) AS units,
                    COALESCE(SUM(input_tokens), 0) AS input_tokens,
                    COALESCE(SUM(output_tokens), 0) AS output_tokens,
                    COUNT(cost_micros) AS priced_count,
                    COALESCE(SUM(cost_micros), 0) AS total_micros
             FROM ai_usage_events
             WHERE month=?
             GROUP BY feature
             ORDER BY feature ASC`,
          )
          .all(month)
      : db
          .prepare(
            `SELECT feature,
                    COUNT(*) AS events,
                    COALESCE(SUM(units), 0) AS units,
                    COALESCE(SUM(input_tokens), 0) AS input_tokens,
                    COALESCE(SUM(output_tokens), 0) AS output_tokens,
                    COUNT(cost_micros) AS priced_count,
                    COALESCE(SUM(cost_micros), 0) AS total_micros
             FROM ai_usage_events
             WHERE month=? AND project_id=?
             GROUP BY feature
             ORDER BY feature ASC`,
          )
          .all(month, projectId)
  ) as RawFeatureAgg[];

  const map = new Map<AiFeature, RawFeatureAgg>();
  for (const row of rows) map.set(row.feature, { ...row });

  const qualRuns = (
    projectId === null
      ? db
          .prepare(
            `SELECT id, project_id, provider, model, input_tokens, output_tokens, created_at, created_by
             FROM qualification_runs
             WHERE substr(created_at, 1, 7) = ?`,
          )
          .all(month)
      : db
          .prepare(
            `SELECT id, project_id, provider, model, input_tokens, output_tokens, created_at, created_by
             FROM qualification_runs
             WHERE substr(created_at, 1, 7) = ? AND project_id = ?`,
          )
          .all(month, projectId)
  ) as QualRunRow[];

  if (qualRuns.length > 0) {
    const prices = getAiPriceTable(db);
    const existing = map.get('qualification') ?? {
      feature: 'qualification' as AiFeature,
      events: 0,
      units: 0,
      input_tokens: 0,
      output_tokens: 0,
      priced_count: 0,
      total_micros: 0,
    };
    for (const run of qualRuns) {
      existing.events += 1;
      existing.units += 1;
      existing.input_tokens += run.input_tokens ?? 0;
      existing.output_tokens += run.output_tokens ?? 0;
      const micros = computeCostMicros(run.input_tokens, run.output_tokens, run.model, prices);
      if (micros !== null) {
        existing.priced_count += 1;
        existing.total_micros += micros;
      }
    }
    map.set('qualification', existing);
  }

  return [...map.values()]
    .sort((a, b) => a.feature.localeCompare(b.feature))
    .map(toFeatureRow);
}

/**
 * Feature breakdown from ai_usage_events alone since an ISO cutoff, used by
 * GET /api/projects/:projectId/usage alongside its qualification_runs totals.
 */
export function costByFeatureSince(
  db: DB,
  projectId: number,
  cutoffIso: string,
): AiCostFeatureRow[] {
  const rows = db
    .prepare(
      `SELECT feature,
              COUNT(*) AS events,
              COALESCE(SUM(units), 0) AS units,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COUNT(cost_micros) AS priced_count,
              COALESCE(SUM(cost_micros), 0) AS total_micros
       FROM ai_usage_events
       WHERE project_id=? AND created_at>=?
       GROUP BY feature
       ORDER BY feature ASC`,
    )
    .all(projectId, cutoffIso) as RawFeatureAgg[];
  return rows.map(toFeatureRow);
}

export function costByProject(db: DB, month: string): AiCostProjectRow[] {
  const projectNames = new Map<number, string>();
  for (const row of db.prepare('SELECT id, name FROM projects').all() as Array<{
    id: number;
    name: string;
  }>) {
    projectNames.set(row.id, row.name);
  }

  const map = new Map<
    number | null,
    {
      project_id: number | null;
      events: number;
      units: number;
      input_tokens: number;
      output_tokens: number;
      priced_count: number;
      total_micros: number;
    }
  >();

  const touch = (pid: number | null) => {
    let entry = map.get(pid);
    if (!entry) {
      entry = {
        project_id: pid,
        events: 0,
        units: 0,
        input_tokens: 0,
        output_tokens: 0,
        priced_count: 0,
        total_micros: 0,
      };
      map.set(pid, entry);
    }
    return entry;
  };

  const eventRows = db
    .prepare(
      `SELECT project_id,
              COUNT(*) AS events,
              COALESCE(SUM(units), 0) AS units,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COUNT(cost_micros) AS priced_count,
              COALESCE(SUM(cost_micros), 0) AS total_micros
       FROM ai_usage_events
       WHERE month=?
       GROUP BY project_id`,
    )
    .all(month) as Array<{
    project_id: number | null;
    events: number;
    units: number;
    input_tokens: number;
    output_tokens: number;
    priced_count: number;
    total_micros: number;
  }>;

  for (const row of eventRows) {
    const entry = touch(row.project_id);
    entry.events += row.events;
    entry.units += row.units;
    entry.input_tokens += row.input_tokens;
    entry.output_tokens += row.output_tokens;
    entry.priced_count += row.priced_count;
    entry.total_micros += row.total_micros;
  }

  const qualRuns = db
    .prepare(
      `SELECT id, project_id, provider, model, input_tokens, output_tokens, created_at, created_by
       FROM qualification_runs
       WHERE substr(created_at, 1, 7) = ?`,
    )
    .all(month) as QualRunRow[];

  if (qualRuns.length > 0) {
    const prices = getAiPriceTable(db);
    for (const run of qualRuns) {
      const entry = touch(run.project_id);
      entry.events += 1;
      entry.units += 1;
      entry.input_tokens += run.input_tokens ?? 0;
      entry.output_tokens += run.output_tokens ?? 0;
      const micros = computeCostMicros(run.input_tokens, run.output_tokens, run.model, prices);
      if (micros !== null) {
        entry.priced_count += 1;
        entry.total_micros += micros;
      }
    }
  }

  return [...map.values()]
    .map((entry) => ({
      project_id: entry.project_id,
      project_name:
        entry.project_id !== null
          ? projectNames.get(entry.project_id) ?? `Project #${entry.project_id}`
          : 'Workspace',
      events: entry.events,
      units: entry.units,
      input_tokens: entry.input_tokens,
      output_tokens: entry.output_tokens,
      cost_usd: entry.priced_count > 0 ? microsToUsd(entry.total_micros) : null,
    }))
    .sort((a, b) => (b.cost_usd ?? -1) - (a.cost_usd ?? -1) || b.events - a.events);
}

export function modelsSeen(db: DB): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT model FROM ai_usage_events WHERE model<>''
       UNION
       SELECT DISTINCT model FROM qualification_runs WHERE model<>''
       ORDER BY model ASC`,
    )
    .all() as Array<{ model: string }>;
  return rows.map((r) => r.model);
}

export function aiCostSummary(db: DB, month: string): AiCostSummary {
  return {
    month,
    by_feature: costByFeature(db, null, month),
    by_project: costByProject(db, month),
    models_seen: modelsSeen(db),
  };
}

export function costForLead(db: DB, projectId: number, leadId: number): LeadAiCost {
  const rawEvents = db
    .prepare(
      `SELECT id, feature, provider, model, input_tokens, output_tokens, units, cost_micros, cost_source, actor, created_at
       FROM ai_usage_events
       WHERE project_id=? AND lead_id=?
       ORDER BY id DESC`,
    )
    .all(projectId, leadId) as Array<{
    id: number;
    feature: AiFeature;
    provider: string;
    model: string;
    input_tokens: number | null;
    output_tokens: number | null;
    units: number;
    cost_micros: number | null;
    cost_source: AiCostSource;
    actor: string;
    created_at: string;
  }>;

  const qualRuns = db
    .prepare(
      `SELECT id, project_id, provider, model, input_tokens, output_tokens, created_at, created_by
       FROM qualification_runs
       WHERE project_id=? AND lead_id=?
       ORDER BY id DESC`,
    )
    .all(projectId, leadId) as QualRunRow[];

  const prices = qualRuns.length > 0 ? getAiPriceTable(db) : {};

  const events: AiUsageEventItem[] = [
    ...rawEvents.map((row) => ({
      id: row.id,
      feature: row.feature,
      provider: row.provider,
      model: row.model,
      input_tokens: row.input_tokens,
      output_tokens: row.output_tokens,
      units: row.units,
      cost_micros: row.cost_micros,
      cost_usd: row.cost_micros !== null ? microsToUsd(row.cost_micros) : null,
      cost_source: row.cost_source,
      actor: row.actor,
      created_at: row.created_at,
    })),
    ...qualRuns.map((run) => {
      const micros = computeCostMicros(run.input_tokens, run.output_tokens, run.model, prices);
      return {
        id: -run.id,
        feature: 'qualification' as AiFeature,
        provider: run.provider,
        model: run.model,
        input_tokens: run.input_tokens,
        output_tokens: run.output_tokens,
        units: 1,
        cost_micros: micros,
        cost_usd: micros !== null ? microsToUsd(micros) : null,
        cost_source: (micros !== null ? 'price_table' : 'none') as AiCostSource,
        actor: run.created_by,
        created_at: run.created_at,
      };
    }),
  ].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);

  const featureMap = new Map<AiFeature, RawFeatureAgg>();
  let totalInput = 0;
  let totalOutput = 0;
  let pricedCount = 0;
  let totalMicros = 0;

  for (const ev of events) {
    totalInput += ev.input_tokens ?? 0;
    totalOutput += ev.output_tokens ?? 0;
    if (ev.cost_micros !== null) {
      pricedCount += 1;
      totalMicros += ev.cost_micros;
    }
    const agg = featureMap.get(ev.feature) ?? {
      feature: ev.feature,
      events: 0,
      units: 0,
      input_tokens: 0,
      output_tokens: 0,
      priced_count: 0,
      total_micros: 0,
    };
    agg.events += 1;
    agg.units += ev.units;
    agg.input_tokens += ev.input_tokens ?? 0;
    agg.output_tokens += ev.output_tokens ?? 0;
    if (ev.cost_micros !== null) {
      agg.priced_count += 1;
      agg.total_micros += ev.cost_micros;
    }
    featureMap.set(ev.feature, agg);
  }

  return {
    events,
    by_feature: [...featureMap.values()]
      .sort((a, b) => a.feature.localeCompare(b.feature))
      .map(toFeatureRow),
    input_tokens: totalInput,
    output_tokens: totalOutput,
    cost_usd: pricedCount > 0 ? microsToUsd(totalMicros) : null,
  };
}
