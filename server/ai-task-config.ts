import { z } from 'zod';
import { aiTaskIds, type AiTaskId, type AiTaskModels } from '../shared/ai-tasks';
import { getAiConfig, type AiConfig } from './ai';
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
