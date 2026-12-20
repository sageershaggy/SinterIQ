import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { DB } from './database';
import type { AiConfig } from './ai';
import type { AiFunding } from '../shared/ai-cost';
import { fundingMode, aiSuspended, defaultSource, isInHouse, isSourceAllowed } from './funding';
import type { ProjectAiSource } from '../shared/project-ai';
import { HttpError } from './validation';

export type AgyOp =
  | 'screening'
  | 'qualification'
  | 'dna'
  | 'writing'
  | 'training'
  | 'reply'
  | 'research'
  | 'discovery'
  | 'video';
export type DispatchOp = AgyOp | 'assistant' | 'diagnostic' | 'decisions' | 'search';
const statuses = {
  no_project_key: 409,
  not_allowed: 409,
  settings_changed: 409,
  signed_out: 409,
  quota_exhausted: 429,
  quota_reserved: 429,
  quota_unknown: 503,
  busy: 503,
  unreachable: 503,
  timeout: 504,
  agy_failed: 503,
  cancelled: 409,
  input_too_large: 413,
};
export class AiUnavailable extends HttpError {
  constructor(
    public code: keyof typeof statuses,
    message = 'AI settings changed. Start again.',
    public resetsAt?: string,
  ) {
    super(statuses[code], message);
  }
}
export function jobToken(deadline = Infinity, running = () => true) {
  return { deadline, running, cancelled: false };
}
export type JobToken = ReturnType<typeof jobToken>;
export interface DispatchContext {
  db: DB;
  projectId: number | null;
  projectUid: string | null;
  fingerprint: string;
  op: DispatchOp;
  jobToken?: JobToken;
  source: ProjectAiSource;
  funding: AiFunding;
  inHouse: boolean;
}
const poolDeadline = new AsyncLocalStorage<number>();
export function withDeadline<T>(end: number, work: () => T) {
  return poolDeadline.run(end, work);
}
const pinned = new AsyncLocalStorage<DispatchContext>();
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// One identity covers all task models, including mixed DNA/research/qualification jobs.
// Read encrypted revisions here. A client never needs to open a workspace credential.
function snapshot(
  db: DB,
  projectId: number | null,
  op: DispatchOp,
  token?: JobToken,
): DispatchContext {
  if (!db.open || aiSuspended() || (projectId === null) !== (op === 'diagnostic'))
    throw new AiUnavailable('not_allowed', 'AI is unavailable.');
  const row =
    projectId === null
      ? null
      : (db
          .prepare(
            `SELECT p.ai_uid,s.source,s.revision,s.provider,s.preset,s.base_url,s.model,s.key_binding,s.api_key,s.tavily_key,s.places_key
 FROM projects p LEFT JOIN project_ai_settings s ON s.project_id=p.id WHERE p.id=? AND p.archived_at IS NULL`,
          )
          .get(projectId) as { ai_uid: string; source: ProjectAiSource | null } | undefined);
  if (projectId !== null && !row?.ai_uid) throw new AiUnavailable('not_allowed');
  const inHouse = projectId === null || isInHouse(row);
  const source = projectId === null ? 'workspace_key' : (row?.source ?? defaultSource(row));
  if (projectId !== null && !isSourceAllowed(row, source))
    throw new AiUnavailable('not_allowed', "Use this project's own AI key.");
  const workspace = inHouse
    ? [
        db
          .prepare(
            `SELECT key,value FROM settings WHERE key IN ('provider','preset','base_url','api_key','model','ai_task_models','llm_revision','tavily_api_key','google_places_api_key','jev_api_key','jev_model') ORDER BY key`,
          )
          .all(),
        ...[
          'GEMINI_API_KEY',
          'GEMINI_MODEL',
          'LLM_API_KEY',
          'OPENAI_API_KEY',
          'LLM_MODEL',
          'LLM_BASE_URL',
          'OPENROUTER_API_KEY',
          'TAVILY_API_KEY',
          'GOOGLE_PLACES_API_KEY',
        ].map((k) => process.env[k]),
      ]
    : null;
  let funding: DispatchContext['funding'] = 'workspace';
  if (op === 'assistant' || op === 'search') funding = inHouse ? 'workspace' : 'project';
  else if (op !== 'decisions') {
    if (source === 'project_key') funding = 'project';
    if (source === 'agy') funding = 'agy';
  }
  return {
    db,
    projectId,
    projectUid: row?.ai_uid ?? null,
    source,
    inHouse,
    funding,
    op,
    jobToken: token,
    fingerprint: digest([projectId, row, source, inHouse, workspace]),
  };
}
export function dispatchContext(db: DB, id: number | null, op: DispatchOp, token?: JobToken) {
  const parent = pinned.getStore();
  const ctx = snapshot(db, id, op, token ?? parent?.jobToken);
  if (
    parent &&
    parent.db === db &&
    (parent.projectId !== id || parent.fingerprint !== ctx.fingerprint)
  )
    throw new AiUnavailable('settings_changed');
  return ctx;
}
export function withDispatch<T>(ctx: DispatchContext, run: () => T) {
  guardDispatch(ctx.db, ctx);
  return pinned.run(ctx, run);
}
export function guardDispatch(db: DB, ctx: DispatchContext) {
  if (!ctx || ctx.db !== db) throw new AiUnavailable('not_allowed');
  if (Date.now() >= (poolDeadline.getStore() ?? Infinity))
    throw new AiUnavailable('timeout', 'AI request timed out.');
  const token = ctx.jobToken;
  if (token && Date.now() >= token.deadline)
    throw new AiUnavailable('timeout', 'AI request timed out.');
  if (token && (token.cancelled || !db.open || !token.running()))
    throw new AiUnavailable('cancelled', 'AI request cancelled.');
  const current = snapshot(db, ctx.projectId, ctx.op);
  if (current.projectUid !== ctx.projectUid || current.fingerprint !== ctx.fingerprint)
    throw new AiUnavailable('settings_changed');
}
export function beforeAttempt(ctx?: DispatchContext) {
  if (ctx) guardDispatch(ctx.db, ctx);
  else if (fundingMode() === 'strict' || aiSuspended()) throw new AiUnavailable('not_allowed');
}
export function beforeWorkspaceOnlyAttempt(ctx?: DispatchContext) {
  beforeAttempt(ctx);
  if (ctx && ctx.op !== 'diagnostic' && (!ctx.inHouse || ctx.source !== 'workspace_key'))
    throw new AiUnavailable('not_allowed', 'OpenRouter is unavailable for this project.');
}

// Keep the DB and dispatch identity out of serializable provider inputs.
const bindings = new WeakMap<AiConfig, DispatchContext>();
export function bindConfig(config: AiConfig, ctx: DispatchContext) {
  const bound = Object.freeze({ ...config });
  bindings.set(bound, ctx);
  return bound;
}
export function contextOf(config: AiConfig) {
  return bindings.get(config);
}
// Use the original dispatch identity even if settings change before settlement.
export function fundingOf(config: AiConfig): AiFunding {
  return contextOf(config)?.funding ?? (config.source === 'project' ? 'project' : 'workspace');
}
export function guardConfig(config: AiConfig, projectId?: number | null) {
  const ctx = contextOf(config);
  if (!ctx && config.source === 'project') throw new AiUnavailable('not_allowed');
  if (ctx && projectId !== undefined && ctx.projectId !== projectId)
    throw new AiUnavailable('not_allowed');
  beforeAttempt(ctx);
}
const actual = new WeakMap<AiConfig, string>();
export function setActualModel(config: AiConfig, model: string) {
  actual.set(config, model);
}
export function actualModel(config: AiConfig) {
  return actual.get(config) ?? config.model;
}
