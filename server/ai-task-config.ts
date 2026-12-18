import { z } from 'zod';
import { presetsForKey } from '../shared/ai-providers';
import {
  aiTaskIds,
  aiTaskModelPattern,
  type AiTaskId,
  type AiTaskModels,
} from '../shared/ai-tasks';
import { getAiConfig, type AiConfig } from './ai';
import { hash, type DB, type Secrets } from './database';
import { isDecisionsModel } from './decisions';

export const taskSettingsKey = 'ai_task_models';
export const defaultTasks: AiTaskModels = {
  screening: null,
  qualification: null,
  writing: null,
  dna: null,
  assistant: null,
};

// Keep identifiers within the price table and usage recorder's 120-character limit.
const model = z
  .string()
  .regex(aiTaskModelPattern)
  .max(120)
  .refine(
    (id) =>
      !id.includes('://') &&
      !isDecisionsModel(id) &&
      !presetsForKey(id).length &&
      !/^sk-/i.test(id),
  );
export const taskSettingsSchema = z
  .object({
    revision: z.number().int().positive(),
    tasks: z.record(z.enum(aiTaskIds), model.nullable()),
  })
  .strict();
const storedSchema = taskSettingsSchema.extend({ binding: z.string() });

export function providerBinding(config: AiConfig) {
  const base = config.base_url.trim();
  const endpoint = URL.canParse(base) ? new URL(base).href : base;
  return hash(JSON.stringify([config.provider, config.preset, endpoint.replace(/\/+$/, '')]));
}

export function readTaskModels(db: DB, config: AiConfig) {
  const raw = db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(taskSettingsKey);
  if (typeof raw === 'string') {
    // An unreadable value never stops AI work: every task falls back to the default model.
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    const result = storedSchema.safeParse(parsed);
    if (!result.success) return { revision: 1, tasks: defaultTasks };
    const saved = result.data;
    if (saved.binding === providerBinding(config)) return saved;
    // Provider settings may also have changed outside IMT, through the environment.
    return { revision: saved.revision, tasks: defaultTasks };
  }
  return { revision: 1, tasks: defaultTasks };
}

export function aiConfigForTask(db: DB, secrets: Secrets, task: AiTaskId): AiConfig {
  const config = getAiConfig(db, secrets);
  const { tasks } = readTaskModels(db, config);
  return { ...config, model: tasks[task] ?? config.model };
}
