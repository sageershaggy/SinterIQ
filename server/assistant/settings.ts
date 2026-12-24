import { fallbackOrder, workerPaused } from '../worker-controls';
import { agyBridge, aiSuspended, codexBridge, isInHouse, type BridgeRoute } from '../funding';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { GenerationConfig } from '../ai';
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
export const testVersion = 12;

export function readToolSettings(db: DB, projectId: number) {
  const row = db
    .prepare(
      'SELECT off, daily_limit, assistant_send_enabled FROM assistant_tool_settings WHERE project_id=?',
    )
    .get(projectId) as
    { off: number; daily_limit: number; assistant_send_enabled: number } | undefined;
  return {
    assistant_send_enabled: !!row?.assistant_send_enabled,
    off: !!row?.off,
    daily_limit: row?.daily_limit ?? 300,
  };
}

type Keyed = {
  provider: string;
  base_url?: string;
  model: string;
  api_key?: string;
  preset?: string;
  source?: string;
};

export function configKey(config: Keyed): string {
  return createHash('sha256')
    .update(JSON.stringify([config.provider, config.base_url, config.model, testVersion]))
    .digest('hex');
}

function testedEntries() {
  return (process.env.IMT_ASSISTANT_TESTED ?? '').split(',').map((v) => v.trim());
}

export function isTestedConnection(config: Keyed): boolean {
  if (config.provider !== 'openai_compatible' || !config.model.trim()) return false;
  return testedEntries().includes(configKey(config));
}

export type LiveEngine = 'agy' | 'codex';
/** Identity of a subscription engine that passed the questions, listed in IMT_ASSISTANT_TESTED. */
export function engineKey(engine: LiveEngine, model: string) {
  return engine + '-chat:' + model + ':' + testVersion;
}
const enginePattern = /^(agy|codex)-chat:([A-Za-z0-9][A-Za-z0-9._-]{0,110}):(\d{1,9})$/;
/**
 * The engines live chat may use, in order: only one that passed the chat test (its key for the
 * current testVersion is listed) and whose bridge is configured. Once agy has passed, Codex answers
 * only when a Manager put it on the fallback list. The first listed model of each is used.
 */
export function testedEngines(): Array<{ engine: LiveEngine; model: string; route: BridgeRoute }> {
  const passed = (engine: LiveEngine) =>
    testedEntries()
      .map((entry) => enginePattern.exec(entry))
      .find((match) => match?.[1] === engine && Number(match[3]) === testVersion)?.[2];
  const agy = passed('agy');
  const backup = fallbackOrder().includes('codex') && !workerPaused('codex');
  const codex = !agy || backup ? passed('codex') : undefined;
  return (
    [
      ['agy', agy, agyBridge()],
      ['codex', codex, codexBridge()],
    ] as const
  ).flatMap(([engine, model, route]) => (model && route ? [{ engine, model, route }] : []));
}

export function assistantBudgetProject(db: DB, id: number) {
  const identity = db.prepare('SELECT ai_uid FROM projects WHERE id=?').get(id) as
    { ai_uid: string } | undefined;
  return isInHouse(identity) ? null : id;
}
export function projectAssistantSettings(db: DB, id?: number) {
  if (id === undefined || assistantBudgetProject(db, id) === null) return readAssistantSettings(db);
  const row = db
    .prepare(
      'SELECT assistant_enabled,assistant_monthly_tokens,revision FROM project_ai_settings WHERE project_id=?',
    )
    .get(id) as
    { assistant_enabled: number; assistant_monthly_tokens: number; revision: number } | undefined;
  return {
    enabled: !!row?.assistant_enabled,
    monthly_tokens: row?.assistant_monthly_tokens ?? 5000000,
    revision: row?.revision ?? 0,
  };
}
export function assistantReady(
  db: DB,
  config: GenerationConfig | null,
  projectId?: number,
): {
  ready: boolean;
  reason: 'locked' | 'wrong_provider' | 'no_key' | 'untested_model' | 'unavailable' | 'off' | null;
} {
  if (aiSuspended() || process.env.IMT_ASSISTANT_CHAT !== '1')
    return { ready: false, reason: 'locked' };
  // In-house project on agy: engine readiness, never the API key (fail closed).
  if (config?.provider === 'agy') {
    if (!testedEngines().length) return { ready: false, reason: 'unavailable' };
    if (!projectAssistantSettings(db, projectId).enabled) return { ready: false, reason: 'off' };
    return { ready: true, reason: null };
  }
  if (!config) {
    if (projectId !== undefined && assistantBudgetProject(db, projectId) !== null) {
      const row = db
        .prepare(
          'SELECT source,provider,base_url,model,api_key,assistant_enabled FROM project_ai_settings WHERE project_id=?',
        )
        .get(projectId) as
        | {
            source: string;
            provider: '' | 'gemini' | 'openai_compatible';
            base_url: string;
            model: string;
            api_key: string;
            assistant_enabled: number;
          }
        | undefined;
      if (
        row &&
        row.source === 'project_key' &&
        row.api_key &&
        row.provider &&
        row.model &&
        !row.assistant_enabled
      ) {
        if (row.provider !== 'openai_compatible') return { ready: false, reason: 'wrong_provider' };
        if (
          !isTestedConnection({ provider: row.provider, base_url: row.base_url, model: row.model })
        )
          return { ready: false, reason: 'untested_model' };
        return { ready: false, reason: 'off' };
      }
    }
    return { ready: false, reason: 'no_key' };
  }
  if (config.provider !== 'openai_compatible') return { ready: false, reason: 'wrong_provider' };
  if (!config.api_key.trim()) return { ready: false, reason: 'no_key' };
  if (!isTestedConnection(config)) return { ready: false, reason: 'untested_model' };
  if (!projectAssistantSettings(db, projectId).enabled) return { ready: false, reason: 'off' };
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
