import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AiConfig } from '../ai';
import { audit, type DB } from '../database';
import { HttpError } from '../validation';

export interface AssistantSettings {
  enabled: boolean;
  monthly_tokens: number;
  revision: number;
}

const settingKey = 'assistant_settings';
const schema = z
  .object({
    enabled: z.boolean(),
    monthly_tokens: z.number().int().min(10_000).max(100_000_000),
    revision: z.number().int().positive(),
  })
  .strict();

export function readAssistantSettings(db: DB): AssistantSettings {
  const value = db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(settingKey);
  return typeof value === 'string'
    ? schema.parse(JSON.parse(value))
    : { enabled: false, monthly_tokens: 5_000_000, revision: 1 };
}

/** Raise this when the chat can do something new, so a model must pass the questions again. */
export const testVersion = 10;

export function configKey(config: AiConfig): string {
  return createHash('sha256')
    .update(JSON.stringify([config.provider, config.base_url, config.model, testVersion]))
    .digest('hex');
}

export function assistantReady(
  db: DB,
  config: AiConfig,
): {
  ready: boolean;
  reason: 'locked' | 'wrong_provider' | 'no_key' | 'untested_model' | 'off' | null;
} {
  if (process.env.IMT_ASSISTANT_CHAT !== '1') return { ready: false, reason: 'locked' };
  if (config.provider !== 'openai_compatible') return { ready: false, reason: 'wrong_provider' };
  if (!config.api_key.trim()) return { ready: false, reason: 'no_key' };
  if (process.env.IMT_ASSISTANT_TESTED !== configKey(config))
    return { ready: false, reason: 'untested_model' };
  if (!readAssistantSettings(db).enabled) return { ready: false, reason: 'off' };
  return { ready: true, reason: null };
}

export function saveAssistantSettings(db: DB, body: unknown, actor: string): AssistantSettings {
  const input = schema.parse(body);
  return db
    .transaction(() => {
      if (readAssistantSettings(db).revision !== input.revision)
        throw new HttpError(409, 'This record changed in another session. Refresh before saving.');
      const next = { ...input, revision: input.revision + 1 };
      db.prepare(
        'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      ).run(settingKey, JSON.stringify(next));
      audit(
        db,
        null,
        actor,
        'settings.updated',
        `Assistant chat ${next.enabled ? 'on' : 'off'}. Monthly token limit ${next.monthly_tokens}.`,
      );
      return next;
    })
    .immediate();
}
