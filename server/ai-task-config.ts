import { checkResolvedClientKeys, readProjectAiSecrets, UNREADABLE_PROJECT_AI_KEY_MESSAGE } from './project-ai';
import {
  AiUnavailable,
  bindConfig,
  dispatchContext,
  type DispatchOp,
  type DispatchContext,
  isKitOp,
  jobToken,
  type JobToken,
} from './ai-dispatch';
import { fundingMode } from './funding';
import { z } from 'zod';
import { aiTaskIds, type AiTaskId, type AiTaskModels } from '../shared/ai-tasks';
import { getAiConfig, type AiConfig, type AiRoute } from './ai';
import { hash, type DB, type Secrets } from './database';
import { assertSafeModel, taskModel } from './ai-model';

export const taskSettingsKey = 'ai_task_models';
export const defaultTasks: AiTaskModels = {
  screening: null,
  qualification: null,
  writing: null,
  dna: null,
  assistant: null,
};

export const taskSettingsSchema = z
  .object({
    revision: z.number().int().positive(),
    tasks: z.record(z.enum(aiTaskIds), taskModel.nullable()),
  })
  .strict();
const storedSchema = taskSettingsSchema.extend({ binding: z.string() });

export function providerBinding(config: Pick<AiConfig, 'provider' | 'preset' | 'base_url'>) {
  const base = config.base_url.trim();
  const endpoint = URL.canParse(base) ? new URL(base).href : base;
  return hash(JSON.stringify([config.provider, config.preset, endpoint.replace(/\/+$/, '')]));
}

export function readTaskModels(db: DB, config: AiConfig) {
  const raw = db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(taskSettingsKey);
  const binding = providerBinding(config);
  if (typeof raw === 'string') {
    // An unreadable value never stops AI work: every task falls back to the default model.
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    const result = storedSchema.safeParse(parsed);
    if (result.success && result.data.binding === binding) return result.data;
  }
  // An environment change has no save transaction to advance the counter. Bind the
  // fallback revision to both the current endpoint and the previous settings, even
  // across consecutive endpoint changes. Use 52 bits to leave room for increments.
  const revision = 1 + Number.parseInt(hash(JSON.stringify([binding, raw])).slice(0, 13), 16);
  return { revision, tasks: defaultTasks };
}

export function aiConfigForTask(db: DB, secrets: Secrets, task: AiTaskId): AiConfig {
  const config = getAiConfig(db, secrets);
  const { tasks } = readTaskModels(db, config);
  const model = tasks[task] ?? config.model;
  assertSafeModel(model, config.api_key);
  return { ...config, model };
}

// Only the injected workspace test transport can simulate a connection without a key.
const fixtures = new WeakSet<DB>();
export function registerGenerationFixture(db: DB) {
  fixtures.add(db);
}

export function routeForDispatch(
  db: DB,
  secrets: Secrets,
  task: AiTaskId,
  projectId: number | null,
  op: DispatchOp,
  token?: JobToken,
  assistantOverride?: () => AiConfig,
): AiRoute & { ctx: DispatchContext; fingerprint: string; modelHint: string } {
  const ctx = dispatchContext(
    db,
    projectId,
    op,
    token ?? (op === 'discovery' ? jobToken() : undefined),
  );
  if ((task === 'assistant') !== (op === 'assistant')) throw new AiUnavailable('not_allowed');
  // Codex kit calls still require an authorized agy project and keep its funding classification.
  if (isKitOp(op) && ctx.funding !== 'agy')
    throw new AiUnavailable('not_allowed', 'Make kit requires the agy bridge for this project.');
  if (ctx.funding === 'agy') {
    if (!ctx.projectUid) throw new AiUnavailable('not_allowed');
    const modelHint = 'agy/' + op;
    return {
      kind: 'agy',
      config: bindConfig(
        {
          provider: 'agy',
          projectUid: ctx.projectUid,
          modelHint,
          model: modelHint,
          source: 'agy',
          api_key: '',
        },
        ctx,
      ),
      funding: 'agy',
      ctx,
      fingerprint: ctx.fingerprint,
      modelHint,
    };
  }
  const projectFunded = ctx.funding === 'project';
  let config: AiConfig;
  if (projectFunded) {
    if (projectId === null) throw new AiUnavailable('not_allowed');
    const { row, api_key, unreadable } = readProjectAiSecrets(db, secrets, projectId);
    if (!ctx.inHouse) checkResolvedClientKeys(db, secrets, api_key);
    if (unreadable.api_key)
      throw new AiUnavailable('no_project_key', UNREADABLE_PROJECT_AI_KEY_MESSAGE);
    if (!row?.provider || !row.preset || !api_key || !row.model)
      throw new AiUnavailable('no_project_key', "Add this project's AI key in Project settings.");
    if (task === 'assistant' && !row.assistant_enabled)
      throw new AiUnavailable('not_allowed', 'The Assistant is off for this project.');
    config = {
      provider: row.provider,
      preset: row.preset,
      base_url: row.base_url,
      model: row.model,
      api_key,
      source: 'project',
    };
  } else {
    config =
      assistantOverride && task === 'assistant'
        ? assistantOverride()
        : aiConfigForTask(db, secrets, task);
    if (
      !config.api_key &&
      !(fixtures.has(db) && fundingMode() === 'workspace' && task !== 'assistant' && op !== 'video')
    )
      throw new AiUnavailable('no_project_key', 'Configure an AI provider in Settings first.');
  }
  assertSafeModel(config.model, config.api_key);
  const funding: 'project' | 'workspace' = projectFunded ? 'project' : 'workspace';
  return {
    kind: 'api' as const,
    config: bindConfig(config, ctx),
    funding,
    ctx,
    fingerprint: ctx.fingerprint,
    modelHint: config.model,
  };
}
export function resolveProjectAi(...args: Parameters<typeof routeForDispatch>) {
  try {
    return { ok: true as const, route: routeForDispatch(...args) };
  } catch (e) {
    const err =
      e instanceof AiUnavailable
        ? e
        : new AiUnavailable('not_allowed', 'AI configuration is unavailable.');
    return { ok: false as const, reason: err.code, message: err.message };
  }
}
export type ProjectAiResolution = ReturnType<typeof resolveProjectAi>;

export function optionalGenerationConfig(result: ProjectAiResolution) {
  return result.ok ? result.route.config : null;
}
export function requireGenerationConfig(result: ProjectAiResolution) {
  if (!result.ok) throw new AiUnavailable(result.reason, result.message);
  return result.route.config;
}
export function availableConfig(...args: Parameters<typeof routeForDispatch>) {
  return optionalGenerationConfig(resolveProjectAi(...args));
}
export function projectConfig(...args: Parameters<typeof routeForDispatch>) {
  const route = routeForDispatch(...args);
  return route.config;
}

/** A quote may show the workspace model before a key is installed. It cannot authorize a call. */
export function qualificationModelHint(db: DB, secrets: Secrets, id: number): string {
  const result = resolveProjectAi(db, secrets, 'qualification', id, 'qualification');
  if (result.ok) return result.route.modelHint;
  if (result.reason !== 'no_project_key') return '';
  try {
    const ctx = dispatchContext(db, id, 'qualification');
    return ctx.funding === 'workspace' ? aiConfigForTask(db, secrets, 'qualification').model : '';
  } catch {
    return '';
  }
}
