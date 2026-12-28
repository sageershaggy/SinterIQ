import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { DB } from './database';
import type { GenerationConfig } from './ai';
import type { AiFunding } from '../shared/ai-cost';
import { fundingMode, aiSuspended, defaultSource, isInHouse, isSourceAllowed } from './funding';
import type { ProjectAiSource } from '../shared/project-ai';
import { HttpError } from './validation';
import { envCredentials, workspaceKeyRows } from './ai-credentials';

export type AgyOp =
  | 'screening'
  | 'qualification'
  | 'dna'
  | 'writing'
  | 'training'
  | 'reply'
  | 'research'
  | 'discovery'
  | 'video'
  | 'video_kit'
  | 'video_kit_check';
export type DispatchOp = AgyOp | 'assistant' | 'diagnostic' | 'decisions' | 'search';
export const isKitOp = (op: string) => op === 'video_kit' || op === 'video_kit_check';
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
function untilTime(resetsAt?: string) {
  if (!resetsAt || !Number.isFinite(Date.parse(resetsAt))) return '';
  const at = new Date(resetsAt).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
  });
  return ' until ' + at + ' UTC';
}
function unavailableMessage(code: keyof typeof statuses, resetsAt?: string) {
  switch (code) {
    case 'no_project_key': return "Add this project's AI key in Project settings.";
    case 'settings_changed': return "This project's AI settings changed. Confirm the job again.";
    case 'not_allowed': return 'AI is unavailable for this operation.';
    case 'signed_out': return 'agy is signed out. The owner signs it in again on the server.';
    case 'quota_exhausted': return 'The agy limit is reached' + untilTime(resetsAt) + '.';
    case 'quota_reserved': return 'agy is paused' + untilTime(resetsAt) + ' to keep quota for other tools.';
    case 'quota_unknown': return 'agy usage could not be checked; try again shortly.';
    case 'busy': return 'agy is busy; try again in a minute.';
    case 'unreachable': return 'The agy service is not reachable.';
    case 'agy_failed': return 'agy could not finish this request. Try again.';
    case 'timeout': return 'AI request timed out.';
    case 'cancelled': return 'AI request cancelled.';
    case 'input_too_large': return 'The input is too large for this AI request.';
  }
}
export class AiUnavailable extends HttpError {
  constructor(
    public code: keyof typeof statuses,
    message?: string,
    public resetsAt?: string,
  ) {
    super(statuses[code], message ?? unavailableMessage(code, resetsAt));
  }
}
export interface JobToken {
  deadline: number;
  running: () => boolean;
  parent?: JobToken;
  signal: AbortSignal;
  /** Share routing and the freshness boundary, never a model session. */
  kit?: { engine: 'agy'; exhausted: Set<string> } | { engine: 'codex'; renews: string; finishedAt?: number };
  /**
   * Set only by a job's workers (server/qualification-jobs.ts), which keep one engine through
   * research, judgement and repairs. Everything else starts on agy.
   */
  engine?: 'agy' | 'codex' | 'claude';
  /** Which Claude account, when the engine is claude. The owner's computer if left out. */
  helper?: string;
  /** The name of that worker, such as agy-2, when it is not simply its engine. */
  worker?: string;
  /** The job is daily work: when its worker fails, the fallback list goes on. Never in a bulk import. */
  fallback?: boolean;
  readonly cancelled: boolean;
  cancel(): void;
  expire(): AiUnavailable;
}
export function jobToken(deadline = Infinity, running = () => true, parent?: JobToken): JobToken {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent.signal, controller.signal]) : controller.signal;
  return {
    deadline,
    running,
    parent,
    signal,
    engine: parent?.engine,
    helper: parent?.helper,
    worker: parent?.worker,
    fallback: parent?.fallback,
    get cancelled() {
      return signal.aborted;
    },
    cancel: () => controller.abort(),
    expire() {
      const error = new AiUnavailable('timeout');
      controller.abort(error);
      return error;
    },
  };
}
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
const pinned = new AsyncLocalStorage<DispatchContext>();
const activeToken = new AsyncLocalStorage<JobToken>();

// A research deadline cancels only research. Its parent pool and the persisted
// job can still cancel all of its work, including calls waiting for admission.
export async function withDeadline<T, U>(ms: number, work: () => Promise<T>, expired: () => U) {
  const parent = activeToken.getStore() ?? pinned.getStore()?.jobToken;
  const token = jobToken(
    Math.min(Date.now() + ms, parent?.deadline ?? Infinity),
    parent?.running,
    parent,
  );
  let timer: NodeJS.Timeout | undefined;
  let stop: () => void = () => {};
  try {
    if (parent?.cancelled) throw new AiUnavailable('cancelled');
    const timeout = new Promise<never>((_, reject) => {
      stop = () => reject(new AiUnavailable('cancelled'));
      parent?.signal.addEventListener('abort', stop, { once: true });
      timer = setTimeout(() => reject(token.expire()), ms);
      // The pool timer may be the only live handle for a background job.
      // An abandoned research pass must not keep the process alive.
      if (activeToken.getStore()) timer.unref();
    });
    return await Promise.race([activeToken.run(token, work), timeout]);
  } catch (error) {
    // Synchronous work can hit the guard before the timer fires. Handle our
    // own expiry identically in either order. Provider timeouts still stop jobs.
    if (error instanceof AiUnavailable && error === token.signal.reason) return expired();
    if (error instanceof AiUnavailable) token.cancel();
    throw error;
  } finally {
    clearTimeout(timer);
    parent?.signal.removeEventListener('abort', stop);
  }
}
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
    throw new AiUnavailable(
      'not_allowed',
      source === 'agy' ? 'agy is not allowed for this project.' : "Use this project's own AI key.",
    );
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
    // Invalidate an admitted client request if a workspace rotation could make its key ineligible.
    : [workspaceKeyRows(db), ...envCredentials()];
  let funding: DispatchContext['funding'] = 'workspace';
  // Assistant chat: client projects use their own key; an in-house project on agy uses the live
  // engine route (server/assistant/live.ts) and never the workspace key.
  if (op === 'assistant') funding = !inHouse ? 'project' : source === 'agy' ? 'agy' : 'workspace';
  else if (op === 'search') funding = inHouse ? 'workspace' : 'project';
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
    fingerprint: digest([
      projectId,
      row,
      source,
      inHouse,
      workspace,
      ...(source === 'agy'
        ? [
            process.env.AGY_BRIDGE_URL,
            process.env.AGY_BRIDGE_TOKEN,
            process.env.CODEX_BRIDGE_URL,
            process.env.CODEX_BRIDGE_TOKEN,
          ]
        : []),
    ]),
  };
}
export function dispatchContext(db: DB, id: number | null, op: DispatchOp, token?: JobToken) {
  const parent = pinned.getStore();
  const ctx = snapshot(db, id, op, token ?? activeToken.getStore() ?? parent?.jobToken);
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
// Before saving the final judgement, allow a human stop to finish its current
// lead, but discard a reply abandoned by the pool or from a superseded route.
export function checkQualificationResult(db: DB, projectId: number) {
  const { jobToken: token } = dispatchContext(db, projectId, 'qualification');
  if (token && Date.now() >= token.deadline) throw token.expire();
  if (token && (token.cancelled || !token.running())) throw new AiUnavailable('cancelled');
}
export function guardDispatch(db: DB, ctx: DispatchContext) {
  if (!ctx || ctx.db !== db) throw new AiUnavailable('not_allowed');
  checkDispatchJob(ctx);
  const current = snapshot(db, ctx.projectId, ctx.op);
  if (current.projectUid !== ctx.projectUid || current.fingerprint !== ctx.fingerprint)
    throw new AiUnavailable('settings_changed');
}
export function checkDispatchJob(ctx: DispatchContext) {
  const { db } = ctx;
  // A config may have been bound before entering a narrower research deadline.
  const active = activeToken.getStore();
  for (const token of new Set([active, ctx.jobToken])) {
    if (!token) continue;
    if (Date.now() >= token.deadline) throw token.expire();
    if (token.cancelled || !db.open || !token.running()) {
      token.cancel();
      throw new AiUnavailable('cancelled');
    }
  }
}
export function beforeAttempt(ctx?: DispatchContext) {
  if (ctx) guardDispatch(ctx.db, ctx);
  else if (fundingMode() === 'strict' || aiSuspended()) throw new AiUnavailable('not_allowed');
}

// DNS can outlive the job or its funding authorization. Check again on every socket open.
export function dispatchRequestOptions(ctx?: DispatchContext, deadline?: number) {
  const token = activeToken.getStore() ?? ctx?.jobToken;
  const end = Math.min(deadline ?? Infinity, token?.deadline ?? Infinity);
  return {
    beforeOpen: () => beforeAttempt(ctx),
    signal: token?.signal,
    ...(Number.isFinite(end) && { deadline: end }),
  };
}
export function beforeWorkspaceOnlyAttempt(ctx?: DispatchContext) {
  beforeAttempt(ctx);
  if (ctx && ctx.op !== 'diagnostic' && (!ctx.inHouse || ctx.source !== 'workspace_key'))
    throw new AiUnavailable('not_allowed', 'OpenRouter is unavailable for this project.');
}

// Keep the DB and dispatch identity out of serializable provider inputs.
const bindings = new WeakMap<GenerationConfig, DispatchContext>();
export function bindConfig<T extends GenerationConfig>(config: T, ctx: DispatchContext) {
  const bound: T = { ...config };
  Object.freeze(bound);
  bindings.set(bound, ctx);
  return bound;
}
export function contextOf(config: GenerationConfig) {
  const ctx = bindings.get(config);
  // Research reuses the pool's model. Expose its shorter-lived signal to the
  // transport without changing the binding used for the final judgement.
  const active = activeToken.getStore();
  return ctx?.jobToken && active?.parent === ctx.jobToken ? { ...ctx, jobToken: active } : ctx;
}
// Use the original dispatch identity even if settings change before settlement.
export function fundingOf(config: GenerationConfig): AiFunding {
  return contextOf(config)?.funding ?? (config.source === 'project' ? 'project' : 'workspace');
}
export function guardConfig(config: GenerationConfig, projectId?: number | null) {
  const ctx = contextOf(config);
  if (!ctx && (config.source === 'project' || config.provider === 'agy'))
    throw new AiUnavailable('not_allowed');
  if (ctx && projectId !== undefined && ctx.projectId !== projectId)
    throw new AiUnavailable('not_allowed');
  beforeAttempt(ctx);
}
const actual = new WeakMap<GenerationConfig, string>();
export function setActualModel(config: GenerationConfig, model: string) {
  actual.set(config, model);
}
export function actualModel(config: GenerationConfig) {
  return actual.get(config) ?? config.model;
}
