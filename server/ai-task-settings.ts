import type { Express } from 'express';
import {
  aiTaskIds,
  type AiTaskModels,
  type AiTaskSettingsResponse,
  type AiTaskEstimatesResponse,
  type AiTaskId,
} from '../shared/ai-tasks';
import { plannerDefaults } from '../shared/cost-planner';
import { aiProviderIdentity, getAiConfig, type AiConfig } from './ai';
import { assertTaskModel } from './ai-model';
import { assistantUsageSql, checkModelCredentials, computeCostMicros, getAiPriceTable } from './ai-cost';
import {
  defaultTasks,
  providerBinding,
  readTaskModels,
  taskSettingsKey,
  taskSettingsSchema,
} from './ai-task-config';
import { currentUsageMonth } from './api-usage';
import { adminOnly } from './auth';
import { audit, type DB, type Secrets } from './database';
import { HttpError } from './validation';

function settings(db: DB, config: AiConfig): AiTaskSettingsResponse {
  const { tasks, revision } = readTaskModels(db, config);
  const effective = {} as AiTaskSettingsResponse['effective'];
  for (const task of aiTaskIds) effective[task] = tasks[task] ?? config.model;
  return { revision, provider: config.provider, default_model: config.model, tasks, effective };
}

function save(
  db: DB,
  config: AiConfig,
  actor: string,
  before: AiTaskSettingsResponse,
  tasks: AiTaskModels,
  automatic = false,
) {
  const revision = before.revision + 1;
  db.prepare(
    'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
  ).run(taskSettingsKey, JSON.stringify({ revision, tasks, binding: providerBinding(config) }));
  const changes = aiTaskIds
    .filter((task) => before.tasks[task] !== tasks[task])
    .map((task) => ({
      task,
      previous: before.tasks[task],
      model: tasks[task],
      restored_default: tasks[task] === null,
    }));
  audit(db, null, actor, 'settings.ai_task_models_updated', JSON.stringify({ automatic, changes }));
}

// Called inside the provider save transaction. Invalidate stale forms even with no overrides.
export function clearIncompatibleTasks(db: DB, before: AiConfig, after: AiConfig, actor: string) {
  if (providerBinding(before) !== providerBinding(after))
    save(db, after, actor, settings(db, before), defaultTasks, true);
}

const examples: Record<AiTaskId, [string, string]> = {
  screening: ['Candidate screening', 'candidate assessments'],
  qualification: ['Research + qualification', 'company checks'],
  writing: ['Email drafts', 'email drafts'],
  dna: ['Company DNA', 'DNA checks'],
  assistant: ['', 'chat turns'],
};

const measuredUnits: Partial<Record<AiTaskId, string>> = {
  screening: 'replies sorted',
  writing: 'drafting requests including funnels',
  dna: 'DNA requests including website refreshes',
};

type TokenUsage = {
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_micros?: number | null;
};

function estimates(db: DB, { effective }: AiTaskSettingsResponse): AiTaskEstimatesResponse {
  const prices = getAiPriceTable(db);
  const month = currentUsageMonth();
  const totals = new Map<AiTaskId, number | null>();
  const samples = new Map<AiTaskId, { count: number; input: number; output: number }>();
  function add(task: AiTaskId, row: TokenUsage) {
    const input = row.input_tokens ?? 0;
    const output = row.output_tokens ?? 0;
    // Preserve recorded charges. Only unpriced usage needs today's model price.
    const cost =
      row.cost_micros ??
      (input === 0 && output === 0 ? 0 : computeCostMicros(input, output, row.model, prices));
    const previous = totals.get(task);
    totals.set(task, previous === null || cost === null ? null : (previous ?? 0) + cost);
  }

  // Historical 'other' events include connection tests. Only a verified Assistant
  // trace distinguishes a chat turn. A turn may span multiple provider calls.
  const usage = db
    .prepare(
      `
    WITH classified AS (
      SELECT u.*, COALESCE(u.task, CASE
        WHEN feature IN ('research','qualification') THEN 'qualification'
        WHEN feature IN ('drafts','video_script') THEN 'writing'
        WHEN feature IN ('dna','training_analysis') THEN 'dna'
        WHEN feature='reply_classification' THEN 'screening'
        WHEN ${assistantUsageSql} THEN 'assistant' END) AS category
      FROM ai_usage_events u WHERE month=? AND funding='workspace'
    )
    SELECT category, model, input_tokens, output_tokens, cost_micros, feature,
      CASE WHEN category='assistant' AND EXISTS (
        SELECT 1 FROM assistant_turn_metrics m WHERE m.trace_id=c.trace_id AND m.ok=1
      ) THEN trace_id END AS completed_turn
    FROM classified c WHERE category IS NOT NULL
  `,
    )
    .iterate(month) as Iterable<
    TokenUsage & {
      category: AiTaskId;
      completed_turn: string | null;
      feature: string;
    }
  >;
  // Price each call separately, but sample only complete turns for the chat average.
  const turns = new Map<string, { input: number; output: number } | null>();
  for (const row of usage) {
    add(row.category, row);
    const { input_tokens: input, output_tokens: output, completed_turn: trace } = row;
    if (trace !== null) {
      const turn = turns.get(trace);
      if (input === null || output === null) turns.set(trace, null);
      else if (turn !== null)
        turns.set(trace, {
          input: (turn?.input ?? 0) + input,
          output: (turn?.output ?? 0) + output,
        });
    } else if (
      input !== null &&
      output !== null &&
      (row.feature === 'drafts' || row.feature === 'dna' || row.feature === 'reply_classification')
    ) {
      sample(row.category, input, output);
    }
  }
  for (const turn of turns.values()) {
    if (turn) sample('assistant', turn.input, turn.output);
  }

  function sample(task: AiTaskId, input: number, output: number) {
    const group = samples.get(task) ?? { count: 0, input: 0, output: 0 };
    group.count++;
    group.input += input;
    group.output += output;
    samples.set(task, group);
  }

  const runs = db
    .prepare(
      `SELECT model,input_tokens,output_tokens FROM qualification_runs
    WHERE substr(created_at,1,7)=? AND funding='workspace'`,
    )
    .iterate(month) as Iterable<TokenUsage>;
  for (const run of runs) {
    add('qualification', run);
    if (run.input_tokens !== null && run.output_tokens !== null)
      sample('qualification', run.input_tokens, run.output_tokens);
  }

  const planner = plannerDefaults();
  return {
    estimates: aiTaskIds.map((task) => {
      const model = effective[task];
      const [feature, label] = examples[task];
      const workload = planner.features.find((item) => item.name === feature) ?? {
        input: 4000,
        output: 500,
      };
      const measured = samples.get(task);
      const recent = measured && measured.count >= 5 ? measured : null;
      // A drafting call may generate a whole funnel. DNA also includes website refreshes.
      const unit = recent ? (measuredUnits[task] ?? label) : label;
      const input = recent ? recent.input / recent.count : Math.round(workload.input);
      const output = recent ? recent.output / recent.count : Math.round(workload.output);
      const unit_micros = computeCostMicros(100 * input, 100 * output, model, prices);
      return {
        task,
        model,
        unit_micros,
        unit_label: `100 ${unit} (${recent ? 'monthly average' : 'assumption'})`,
        month_micros: totals.has(task)
          ? (totals.get(task) ?? null)
          : unit_micros === null
            ? null
            : 0,
        missing_price: unit_micros === null,
      };
    }),
  };
}

export function installAiTaskSettings(app: Express, db: DB, secrets: Secrets) {
  // Bind revision 1 before the first form loads, even if nobody has saved an override.
  db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)').run(
    taskSettingsKey,
    JSON.stringify({
      revision: 1,
      tasks: defaultTasks,
      binding: providerBinding(aiProviderIdentity(db)),
    }),
  );
  const read = () => settings(db, getAiConfig(db, secrets));
  app.get('/api/settings/ai-tasks', adminOnly, (_req, res) => {
    res.json(read());
  });
  app.get('/api/settings/ai-tasks/estimates', adminOnly, (_req, res) => {
    res.json(estimates(db, read()));
  });
  app.put('/api/settings/ai-tasks', adminOnly, (req, res) => {
    const parsed = taskSettingsSchema.safeParse(req.body);
    if (!parsed.success)
      throw new HttpError(400, 'Enter a valid model or the workspace default for each task.');
    const { revision, tasks } = parsed.data;
    const result = db
      .transaction(() => {
        const config = getAiConfig(db, secrets);
        const before = settings(db, config);
        if (revision !== before.revision)
          throw new HttpError(409, 'AI task settings changed. Reload before saving.');
        for (const model of Object.values(tasks)) {
          if (model === null) continue;
          assertTaskModel(model, config.api_key);
          checkModelCredentials(db, model);
        }
        save(db, config, req.user.name, before, tasks);
        return settings(db, config);
      })
      .immediate();
    res.json(result);
  });
}
