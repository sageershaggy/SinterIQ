import {
  fundingOf,
  guardConfig,
  contextOf,
  actualModel,
  setActualModel,
  AiUnavailable,
  type DispatchOp,
} from './ai-dispatch';
import { addFundingColumn } from './ai-usage-schema';
import { cleanKey } from '../shared/ai-providers';
import type { AiTaskId } from '../shared/ai-tasks';
import { assertSafeModel, containsCredential } from './ai-model';
import { envCredentials, savedWorkspaceKeys } from './ai-credentials';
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
  AiFunding,
  AiPriceTable,
  AiUsageEventItem,
  LeadAiCost,
} from '../shared/ai-cost';
import type { GenerationConfig, Generate } from './ai';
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
  funding?: AiFunding;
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

export function checkModelCredentials(db: DB, model: string) {
  if (containsSavedCredential(db, model)) throw new HttpError(400, 'Enter a valid model name.');
}

export function assertUsageModel(
  db: DB,
  model: string,
  apiKey = '',
  options?: { allowAgy?: boolean },
) {
  assertSafeModel(model, apiKey);
  if (options?.allowAgy) {
    if (!model.startsWith('agy/')) throw new HttpError(400, 'Invalid agy model.');
    // The bridge prefix must not disguise a credential as the model identifier.
    assertUsageModel(db, model.slice(4), apiKey);
  } else if (/^agy\//i.test(model.trim())) {
    throw new HttpError(400, 'Model names starting with agy/ are reserved.');
  }
  checkModelCredentials(db, model);
}

export function installAiCostSchema(db: DB, secrets?: Secrets) {
  if (secrets) {
    matchesSavedKey.set(db, (candidate) => {
      const cleaned = cleanKey(candidate);
      if (!cleaned) return false;
      if (containsCredential(candidate, savedWorkspaceKeys(db, secrets))) return true;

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
  // SQLite cannot extend a CHECK constraint in place. Keep the existing columns
  // (including funding and trace IDs) and rebuild the indexes below.
  const previous = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ai_usage_events'").pluck().get() as string | undefined;
  if (previous && !previous.includes("'intro_video_script'")) {
    db.transaction(() => {
      const expanded = previous.replace("'video_script'", "'video_script','intro_video_script','intro_video_storyboard'");
      if (expanded === previous) throw new Error('Unrecognized AI usage schema.');
      db.exec('ALTER TABLE ai_usage_events RENAME TO prior_ai_usage_events');
      db.exec(expanded);
      db.exec('INSERT INTO ai_usage_events SELECT * FROM prior_ai_usage_events; DROP TABLE prior_ai_usage_events');
    })();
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
        'intro_video_script',
        'intro_video_storyboard',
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
  addFundingColumn(db, 'ai_usage_events');
  db.exec('CREATE INDEX IF NOT EXISTS ai_usage_month_task ON ai_usage_events(month, task)');
  db.exec(
    'CREATE INDEX IF NOT EXISTS ai_usage_trace ON ai_usage_events(trace_id) WHERE trace_id IS NOT NULL',
  );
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
      FROM qualification_runs WHERE funding='workspace' AND model=? AND input_tokens>=0 AND output_tokens>=0`);
    // Keep the original migration limited to saved prices when both run on the same boot.
    if (initial) {
      db.exec(`INSERT INTO qualification_charges
        SELECT month,cost_micros FROM ai_usage_events
        WHERE funding='workspace' AND feature='qualification' AND cost_micros IS NOT NULL`);
      for (const [model, rate] of Object.entries(saved))
        adopt.run(rate.in_per_m, rate.out_per_m, model);
    }
    if (backfill) {
      const fill = db.prepare(`UPDATE ai_usage_events
        SET cost_micros=round(input_tokens * ? + output_tokens * ?), cost_source='price_table'
        WHERE funding<>'agy' AND model=? AND cost_micros IS NULL AND input_tokens>=0 AND output_tokens>=0`);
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
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(AI_PRICE_TABLE_KEY) as
    { value: string } | undefined;
  if (!row?.value) return {};
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: AiPriceTable = {};
    for (const [model, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (/^agy\//i.test(model.trim())) continue;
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
  for (const model of Object.keys(prices)) {
    if (/^agy\//i.test(model.trim()) || containsSavedCredential(db, model))
      throw new HttpError(400, 'Enter a valid model name.');
  }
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
  if (model.startsWith('agy/')) return 0;
  const price = prices[model];
  if (!Object.hasOwn(prices, model) || !price) return null;
  return Math.round(inputTokens * price.in_per_m + outputTokens * price.out_per_m);
}

export function qualificationSpendMicros(db: DB, month: string) {
  return db
    .prepare('SELECT COALESCE(SUM(cost_micros),0) FROM qualification_charges WHERE month=?')
    .pluck()
    .get(month) as number;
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
  return db
    .transaction(() => {
      const id = insertUsage(db, event);
      db.prepare(
        `INSERT INTO qualification_charges SELECT month,cost_micros
      FROM ai_usage_events WHERE id=? AND funding='workspace' AND cost_micros IS NOT NULL`,
      ).run(id);
      return id;
    })
    .immediate();
}

function insertUsage(db: DB, event: RecordAiUsageInput): number {
  const createdAt = event.createdAt || now();
  const month =
    event.month || (/^\d{4}-\d{2}/.test(createdAt) ? createdAt.slice(0, 7) : currentUsageMonth());
  const funding = event.funding ?? (event.provider === 'agy' ? 'agy' : 'workspace');
  const allowAgy = funding === 'agy';
  const provider = allowAgy ? 'agy' : (event.provider || '').slice(0, 80);
  const model = event.model ?? '';
  if (
    allowAgy &&
    (!model ||
      (event.costMicros ?? 0) !== 0 ||
      (event.costSource ?? 'none') !== 'none')
  )
    throw new HttpError(400, 'Invalid agy usage.');
  if (model) assertUsageModel(db, model, '', { allowAgy });
  const inputTokens = normalizeTokenCount(event.inputTokens);
  const outputTokens = normalizeTokenCount(event.outputTokens);
  const units = Math.max(1, Math.round(event.units ?? 1));
  const actor = (event.actor || '').slice(0, 120);

  let costMicros: number | null;
  let costSource: AiCostSource;
  if (allowAgy) {
    costMicros = 0;
    costSource = 'none';
  } else if (event.costMicros !== undefined) {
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
        (month,feature,project_id,lead_id,provider,model,input_tokens,output_tokens,units,cost_micros,cost_source,actor,created_at,trace_id,task,funding)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
      funding,
    );
  return Number(res.lastInsertRowid);
}

/**
 * Wraps a Generate function, summing any repeated onUsage calls in one invocation and recording
 * a single ai_usage_events row on both success and failure. Never records prompt or output text.
 */
export function meteredGenerate(db: DB, base: Generate, ctx: MeteredGenerateContext): Generate {
  return async (config, system, input, options) => {
    const funding = fundingOf(config);
    const allowAgy = config.provider === 'agy' && funding === 'agy';
    assertUsageModel(db, config.model, config.api_key, { allowAgy });
    guardConfig(config, ctx.projectId);
    if (options.op !== ctx.op || (contextOf(config) && contextOf(config)?.op !== ctx.op))
      throw new AiUnavailable('not_allowed');
    const generate = guardGeneration(db, base);
    let skipUsage = false;
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    let bucket = '';
    const row = (model: string, input: number | null, output: number | null) =>
      recordAiUsage(db, {
        feature: ctx.feature,
        task: ctx.task,
        projectId: ctx.projectId,
        leadId: ctx.leadId ?? null,
        funding,
        provider: config.provider,
        model,
        inputTokens: input,
        outputTokens: output,
        units: ctx.units ?? 1,
        actor: ctx.actor ?? '',
      });
    try {
      return await withFeature(ctx.feature, () =>
        generate(config, system, input, {
          ...options,
          onUsage: (usage) => {
            if (usage.model) {
              assertUsageModel(db, usage.model, config.api_key, { allowAgy });
              // A fallback engine answered after another one was charged: keep each model's row.
              if (inputTokens !== null && bucket && usage.model !== bucket) {
                row(bucket, inputTokens, outputTokens);
                inputTokens = outputTokens = null;
              }
              bucket = usage.model;
              setActualModel(config, usage.model);
            }
            inputTokens = (inputTokens ?? 0) + usage.input_tokens;
            outputTokens = (outputTokens ?? 0) + usage.output_tokens;
            options?.onUsage?.(usage);
          },
        }),
      );
    } catch (error) {
      skipUsage = inputTokens === null && (allowAgy || error instanceof AiUnavailable);
      throw error;
    } finally {
      if (!skipUsage) row(actualModel(config), inputTokens, outputTokens);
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
  config: GenerationConfig,
  projectId: number,
  leadId: number,
  actor: string,
) {
  const funding = fundingOf(config);
  const allowAgy = config.provider === 'agy' && funding === 'agy';
  assertUsageModel(db, config.model, config.api_key, { allowAgy });
  const tokens = { input_tokens: null as number | null, output_tokens: null as number | null };
  let settled = false;
  let bucket = '';

  function recordSeparate(usage: typeof tokens, model = actualModel(config)) {
    if (!db.open || usage.input_tokens === null) return;
    const lead = db
      .prepare('SELECT 1 FROM leads WHERE project_id=? AND id=?')
      .get(projectId, leadId);
    // The provider call was already charged. This row is for the usage report only.
    insertUsage(db, {
      feature: 'qualification',
      task: 'qualification',
      actor,
      projectId: lead ? projectId : null,
      leadId: lead ? leadId : null,
      funding,
      provider: config.provider,
      model,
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
            assertUsageModel(db, usage.model, config.api_key, { allowAgy });
            // The run row carries one model: usage from an earlier engine becomes its own event.
            if (!settled && tokens.input_tokens !== null && bucket && usage.model !== bucket) {
              recordSeparate({ ...tokens }, bucket);
              tokens.input_tokens = tokens.output_tokens = null;
            }
            bucket = usage.model;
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
  funding: AiFunding;
  events: number;
  units: number;
  input_tokens: number;
  output_tokens: number;
  priced_count: number;
  total_micros: number;
}

interface QualRunRow {
  funding: AiFunding;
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
    funding: agg.funding,
    events: agg.events,
    units: agg.units,
    input_tokens: agg.input_tokens,
    output_tokens: agg.output_tokens,
    cost_usd: agg.priced_count > 0 ? microsToUsd(agg.total_micros) : null,
  };
}

type UsageGroup = Omit<RawFeatureAgg, 'feature' | 'funding'>;
type MonthlyUsage = RawFeatureAgg & {
  model: string;
  project_id: number | null;
};

// Keep the payer recorded at dispatch. A project can switch keys within a month.
function* monthlyUsage(db: DB, month: string, projectId: number | null, funding?: AiFunding) {
  const where = (projectId === null ? '' : ' AND project_id=?') + (funding ? ' AND funding=?' : '');
  const args = [month, ...(projectId === null ? [] : [projectId]), ...(funding ? [funding] : [])];
  yield* db
    .prepare(
      `SELECT project_id, model, funding, feature,
      COUNT(*) AS events, SUM(units) AS units,
      COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens,
      CASE WHEN funding='agy' THEN COUNT(*) ELSE COUNT(cost_micros) END AS priced_count,
      CASE WHEN funding='agy' THEN 0 ELSE COALESCE(SUM(cost_micros),0) END AS total_micros
    FROM ai_usage_events WHERE month=?${where}
    GROUP BY project_id, model, funding, feature`,
    )
    .iterate(...args) as Iterable<MonthlyUsage>;

  // Price each successful qualification once, rounding per run as in the spend ledger.
  const prices = getAiPriceTable(db);
  const runs = db
    .prepare(
      `SELECT project_id, funding, model, input_tokens, output_tokens
    FROM qualification_runs WHERE substr(created_at,1,7)=?${where}`,
    )
    .iterate(...args) as Iterable<
    Pick<QualRunRow, 'project_id' | 'funding' | 'model' | 'input_tokens' | 'output_tokens'>
  >;
  for (const run of runs) {
    const micros =
      run.funding === 'agy'
        ? 0
        : computeCostMicros(run.input_tokens, run.output_tokens, run.model, prices);
    yield {
      project_id: run.project_id,
      model: run.model,
      funding: run.funding,
      feature: 'qualification' as const,
      events: 1,
      units: 1,
      input_tokens: run.input_tokens ?? 0,
      output_tokens: run.output_tokens ?? 0,
      priced_count: micros === null ? 0 : 1,
      total_micros: micros ?? 0,
    };
  }
}

function accumulate<K, T extends object>(
  map: Map<K, T & UsageGroup>,
  key: K,
  fields: T,
  row: UsageGroup,
) {
  const total = map.get(key) ?? {
    ...fields,
    events: 0,
    units: 0,
    input_tokens: 0,
    output_tokens: 0,
    priced_count: 0,
    total_micros: 0,
  };
  total.events += row.events;
  total.units += row.units;
  total.input_tokens += row.input_tokens;
  total.output_tokens += row.output_tokens;
  total.priced_count += row.priced_count;
  total.total_micros += row.total_micros;
  map.set(key, total);
}

function addFeature(totals: Map<string, RawFeatureAgg>, row: RawFeatureAgg) {
  const { feature, funding } = row;
  accumulate(totals, `${feature}:${funding}`, { feature, funding }, row);
}

export function costByFeature(
  db: DB,
  projectId: number | null,
  month: string,
  funding?: AiFunding,
) {
  const totals = new Map<string, RawFeatureAgg>();
  for (const row of monthlyUsage(db, month, projectId, funding)) addFeature(totals, row);
  return [...totals.values()].sort((a, b) => a.feature.localeCompare(b.feature)).map(toFeatureRow);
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
      `SELECT feature, funding,
              COUNT(*) AS events,
              COALESCE(SUM(units), 0) AS units,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COUNT(CASE WHEN funding='agy' THEN 0 ELSE cost_micros END) AS priced_count,
              COALESCE(SUM(CASE WHEN funding='agy' THEN 0 ELSE cost_micros END), 0) AS total_micros
       FROM ai_usage_events
       WHERE project_id=? AND created_at>=?
       GROUP BY feature, funding
       ORDER BY feature, funding`,
    )
    .all(projectId, cutoffIso) as RawFeatureAgg[];
  return rows.map(toFeatureRow);
}

type ModelTotals = Map<string, UsageGroup & Pick<MonthlyUsage, 'project_id' | 'model' | 'funding'>>;

export function costByProject(db: DB, month: string, models?: ModelTotals): AiCostProjectRow[] {
  const projectNames = new Map<number, string>();
  for (const row of db.prepare('SELECT id, name FROM projects').all() as Array<{
    id: number;
    name: string;
  }>) {
    projectNames.set(row.id, row.name);
  }

  const map = new Map<string, UsageGroup & Pick<MonthlyUsage, 'project_id' | 'funding'>>();
  for (const row of monthlyUsage(db, month, null)) {
    const { project_id, model, funding } = row;
    accumulate(map, `${project_id}:${funding}`, { project_id, funding }, row);
    if (models && model)
      accumulate(
        models,
        JSON.stringify([project_id, model, funding]),
        { project_id, model, funding },
        row,
      );
  }

  return [...map.values()]
    .map((entry) => ({
      project_id: entry.project_id,
      funding: entry.funding,
      project_name:
        entry.project_id !== null
          ? (projectNames.get(entry.project_id) ?? `Project #${entry.project_id}`)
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
      `SELECT DISTINCT model FROM ai_usage_events WHERE model<>'' AND funding<>'agy' AND model NOT LIKE 'agy/%'
       UNION
       SELECT DISTINCT model FROM qualification_runs WHERE model<>'' AND funding<>'agy' AND model NOT LIKE 'agy/%'
       ORDER BY model ASC`,
    )
    .all() as Array<{ model: string }>;
  return rows.map((r) => r.model);
}

export function aiCostSummary(db: DB, month: string): AiCostSummary {
  const models: ModelTotals = new Map();
  const by_project = costByProject(db, month, models);
  return {
    month,
    by_feature: costByFeature(db, null, month),
    by_project,
    by_model: [...models.values()]
      .sort((a, b) => a.model.localeCompare(b.model) || a.funding.localeCompare(b.funding))
      .map(({ priced_count, total_micros, ...row }) => ({
        ...row,
        cost_usd: priced_count ? microsToUsd(total_micros) : null,
      })),
    models_seen: modelsSeen(db),
  };
}

export function costForLead(db: DB, projectId: number, leadId: number): LeadAiCost {
  const rawEvents = db
    .prepare(
      `SELECT id, feature, funding, provider, model, input_tokens, output_tokens, units,
              CASE WHEN funding='agy' THEN 0 ELSE cost_micros END AS cost_micros,
              CASE WHEN funding='agy' THEN 'none' ELSE cost_source END AS cost_source, actor, created_at
       FROM ai_usage_events
       WHERE project_id=? AND lead_id=?
       ORDER BY id DESC`,
    )
    .all(projectId, leadId) as Array<{
    id: number;
    feature: AiFeature;
    funding: AiFunding;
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
      `SELECT id, project_id, funding, provider, model, input_tokens, output_tokens, created_at, created_by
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
      funding: row.funding,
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
      const micros =
        run.funding === 'agy'
          ? 0
          : computeCostMicros(run.input_tokens, run.output_tokens, run.model, prices);
      return {
        id: -run.id,
        feature: 'qualification' as AiFeature,
        funding: run.funding,
        provider: run.provider,
        model: run.model,
        input_tokens: run.input_tokens,
        output_tokens: run.output_tokens,
        units: 1,
        cost_micros: micros,
        cost_usd: micros !== null ? microsToUsd(micros) : null,
        cost_source: (run.funding !== 'agy' && micros !== null
          ? 'price_table'
          : 'none') as AiCostSource,
        actor: run.created_by,
        created_at: run.created_at,
      };
    }),
  ].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);

  const featureMap = new Map<string, RawFeatureAgg>();
  let totalInput = 0;
  let totalOutput = 0;
  let hasPricedUsage = false;
  let agyOnly = events.length > 0;
  let totalMicros = 0;

  for (const ev of events) {
    totalInput += ev.input_tokens ?? 0;
    totalOutput += ev.output_tokens ?? 0;
    // Subscription events alone cost zero, but cannot price another payer's usage.
    if (ev.funding !== 'agy') {
      agyOnly = false;
      if (ev.cost_micros !== null) {
        hasPricedUsage = true;
        totalMicros += ev.cost_micros;
      }
    }
    addFeature(featureMap, {
      feature: ev.feature,
      funding: ev.funding,
      events: 1,
      units: ev.units,
      input_tokens: ev.input_tokens ?? 0,
      output_tokens: ev.output_tokens ?? 0,
      priced_count: ev.cost_micros === null ? 0 : 1,
      total_micros: ev.cost_micros ?? 0,
    });
  }

  return {
    events,
    by_feature: [...featureMap.values()]
      .sort((a, b) => a.feature.localeCompare(b.feature))
      .map(toFeatureRow),
    input_tokens: totalInput,
    output_tokens: totalOutput,
    cost_usd: hasPricedUsage || agyOnly ? microsToUsd(totalMicros) : null,
  };
}
