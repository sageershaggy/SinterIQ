import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { AgyConfig, GenerateOptions, GenerateResult } from './ai';
import {
  AiUnavailable,
  checkDispatchJob,
  contextOf,
  guardDispatch,
  setActualModel,
} from './ai-dispatch';
import { assertUsageModel } from './ai-cost';
import { parseJson } from './validation';
import { serviceCall } from './service-attempt';
import { bridgeRequest } from './agy-http';
import { agyBridge, claudeHelper, codexBridge, type BridgeRoute } from './funding';
import { readQuota, rememberQuota } from './agy-quota';
import { quotaView, type AgyReserve, type AgySnapshot } from '../shared/agy-quota-view';
import { isSandboxGuidesOrigin } from './guides';

const partBytes = 30 * 1024;
const partLines = 600;
type Part = { name: string; text: string };
function tooLarge(): never {
  throw new AiUnavailable(
    'input_too_large',
    "This input is too large for agy. Shorten the training, or a Manager changes this project's AI source.",
  );
}
function maxInputBytes() {
  const n = Number(process.env.AGY_MAX_INPUT_BYTES?.trim() || 1024 * 1024);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(2 * n + 256 * 1024) || n < 1)
    throw new AiUnavailable('unreachable', 'The agy input limit is invalid.');
  return n;
}

function fits(text: string) {
  return Buffer.byteLength(text) <= partBytes && text.split(/\r\n?|\n/).length <= partLines;
}

// Count decoded bytes and whole Unicode code points. Reserve the last line for the pointer.
function splitText(base: string, text: string, available: number): Part[] {
  const parts: Part[] = [];
  while (text) {
    if (parts.length >= available) tooLarge();
    const name = base + '-' + (parts.length + 1) + '.md';
    if (text.length <= partBytes && fits(text)) {
      parts.push({ name, text });
      break;
    }
    const marker = '\n(continued in ' + base + '-' + (parts.length + 2) + '.md)';
    const limit = partBytes - Buffer.byteLength(marker);
    let bytes = 0,
      lines = 1,
      end = 0,
      paragraph = 0,
      sentence = 0;
    for (const char of text) {
      bytes += Buffer.byteLength(char);
      const line = char === '\n' || (char === '\r' && text[end + 1] !== '\n');
      if (line) lines++;
      if (bytes > limit || lines >= partLines) break;
      end += char.length;
      if (line) paragraph = end;
      if (/[.!?。！？।]/u.test(char)) sentence = end;
    }
    if (text[end - 1] === '\r' && text[end] === '\n') end--;
    const cut = paragraph || sentence || end;
    parts.push({ name, text: text.slice(0, cut) + marker });
    text = text.slice(cut);
  }
  return parts;
}

export function buildInput(fields: unknown, maxBytes = maxInputBytes()) {
  const files: Part[] = [];
  const names = new Set<string>();
  function visit(value: unknown, key: string): unknown {
    if (typeof value === 'string' && (Buffer.byteLength(value) > 4096 || !fits(value))) {
      if (Buffer.byteLength(value) > maxBytes) tooLarge();
      const stem =
        key
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '-')
          .slice(0, 40)
          .replace(/^[^a-z0-9]+/, '') || 'text';
      let base = stem;
      for (let n = 2; names.has(base); n++) base = stem + '-' + n;
      names.add(base);
      // The bridge accepts 256 parts including input.json.
      const chunks = splitText(base, value, 255 - files.length);
      files.push(...chunks);
      return { $file: chunks[0].name };
    }
    if (Array.isArray(value)) return value.map((v) => visit(v, key));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, k)]));
    return value;
  }
  const parts = [{ name: 'input.json', text: JSON.stringify(visit(fields, 'text')) }, ...files];
  const manifest = parts.map((p) => p.name).join('\n');
  let bytes = Buffer.byteLength(manifest);
  for (const part of parts) {
    bytes += Buffer.byteLength(part.text);
    if (bytes > maxBytes) tooLarge();
  }
  if (parts.some((p) => /[\uD800-\uDFFF]/u.test(p.text))) throw failure('agy_failed');
  return { manifest, parts };
}

function failure(code: unknown, resetsAt?: string): AiUnavailable {
  switch (code) {
    case 'input_too_large':
      return tooLarge();
    case 'quota_exhausted':
    case 'quota_reserved':
      return new AiUnavailable(code, undefined, resetsAt);
    case 'signed_out':
    case 'quota_unknown':
    case 'busy':
    case 'timeout':
    case 'cancelled':
    case 'unreachable':
      return new AiUnavailable(code);
    case 'unauthorized':
    case 'not_found':
      return new AiUnavailable('unreachable');
    default:
      return new AiUnavailable('agy_failed');
  }
}

export function checkReserve(q: AgySnapshot | null, reserve: AgyReserve) {
  // A stale denial could hide a reset. Let the bridge refresh it in the slot.
  if (!q || Date.now() - Date.parse(q.observedAt) > 60000) return;
  const view = quotaView(q, reserve);
  if (view.state === 'exhausted' || view.state === 'reserved')
    throw failure(view.state === 'exhausted' ? 'quota_exhausted' : 'quota_reserved', view.resetsAt);
}
const count = z.number().int().nonnegative();
const usageSchema = z.object({ input: count, output: count, thinking: count, cache_read: count });
export async function generateAgy(
  config: AgyConfig,
  system: string,
  fields: unknown,
  options: GenerateOptions,
): Promise<GenerateResult> {
  const ctx = contextOf(config);
  const { op } = options;
  if (
    !ctx ||
    !ctx.projectId ||
    ctx.funding !== 'agy' ||
    ctx.projectUid !== config.projectUid ||
    (ctx.op !== op && !(ctx.op === 'qualification' && op === 'research')) ||
    // Assistant chat runs on the live chat lane (server/assistant/live.ts), never as a job.
    op === 'assistant' ||
    op === 'diagnostic' ||
    op === 'decisions' ||
    op === 'search'
  )
    throw new AiUnavailable('not_allowed');
  const { db } = ctx;
  guardDispatch(db, ctx);
  const reserve = db
    .prepare(
      "SELECT agy_reserve_weekly weekly,agy_reserve_5h fiveHour FROM project_ai_settings WHERE project_id=? AND source='agy'",
    )
    .get(ctx.projectId) as AgyReserve | undefined;
  if (!reserve) throw new AiUnavailable('settings_changed');
  if (Buffer.byteLength(system) > 60 * 1024) tooLarge();
  if (/[\uD800-\uDFFF]/u.test(system)) throw failure('agy_failed');
  const limit = maxInputBytes();
  const input = buildInput(fields, limit);
  const schema = options.answerSchema ?? options.qualificationFormat?.json_schema.schema;
  const job = { op: options.bridgeOp ?? op, system, input, schema };
  // A lease is 32 random bytes rendered in hex. Account for the full encoded envelope.
  if (Buffer.byteLength(JSON.stringify({ ...job, lease: '0'.repeat(64) })) > 2 * limit + 256 * 1024)
    tooLarge();
  // Every task runs on agy. Codex and Claude only serve the bulk import workers assigned to them,
  // and only qualification-jobs.ts names an engine.
  const engine = ctx.jobToken?.engine ?? 'agy';
  const route =
    engine === 'claude'
      ? claudeHelper(ctx.jobToken?.helper)
      : engine === 'codex'
        ? codexBridge()
        : agyBridge();
  if (!route) throw failure('unreachable');
  for (let tries = 1; ; tries++) {
    const started = Date.now();
    // Each try is its own line in the service log, matched with the bridge's own record.
    const call = serviceCall(ctx.projectId);
    const attempt = call.attempt(db, route.engine, op, 'lease');
    try {
      const result = await runRoute(
        route,
        ctx,
        config,
        options,
        reserve,
        job,
        call.headers,
        attempt,
      );
      attempt.finish('ok', result.model.replace(/^agy\/(?:codex-|claude-(?=claude-))?/, ''));
      return result;
    } catch (error) {
      attempt.finish(error instanceof AiUnavailable ? error.code : 'failed');
      if (tries > 1 || engine !== 'agy' || !worthRetrying(error, ctx, started)) throw error;
      await pause(ctx);
    }
  }
}

/** The wait before agy is tried again. Tests shorten it. */
export const agyRetry = { waitMs: 3000 };
/** Longer than one ordinary request can take: 130 s for a slot and 300 s for the answer. */
const longRunMs = 450_000;
/** Less time than this is not enough for another answer. */
const shortTimeMs = 60_000;

/** A problem that often passes, with time left for a second try. Never falls back to a paid key. */
function worthRetrying(error: unknown, ctx: NonNullable<ReturnType<typeof contextOf>>, started: number) {
  return (
    canRunAgain(error) &&
    passing.has(error.code) &&
    // The job itself ran out of time or was cancelled: report that, start nothing new.
    !ctx.jobToken?.signal.aborted &&
    (ctx.jobToken?.deadline ?? Infinity) - Date.now() > shortTimeMs &&
    // A video plan may already have used its twelve minutes.
    Date.now() - started < longRunMs
  );
}
async function pause(ctx: NonNullable<ReturnType<typeof contextOf>>) {
  const signal = ctx.jobToken?.signal;
  try {
    await sleep(agyRetry.waitMs, undefined, { signal });
  } catch {
    throw signal?.reason instanceof AiUnavailable ? signal.reason : new AiUnavailable('cancelled');
  }
  checkDispatchJob(ctx);
}
const passing = new Set<string>(['busy', 'unreachable', 'quota_unknown', 'agy_failed', 'timeout']);

const ambiguous = new WeakSet<object>();
/**
 * Whether the same work may safely run again, now or later. A run whose reply was lost may still
 * have finished, so it is not repeated.
 */
export function canRunAgain(error: unknown): error is AiUnavailable {
  return error instanceof AiUnavailable && unfinished.has(error.code) && !ambiguous.has(error);
}
const unfinished = new Set<string>([
  'quota_exhausted',
  'quota_reserved',
  'quota_unknown',
  'signed_out',
  'unreachable',
  'busy',
  'agy_failed',
  // The bridge killed the run at its limit, so it cannot also finish.
  'timeout',
]);

/**
 * agy may write its answer more than once, with an empty object in between. The last full one counts.
 * Fragments are never used: each object has to start and end at the top level.
 */
export function readAnswer(text: string): unknown {
  try {
    const value = parseJson(text);
    // An empty object before the answer makes the reader fall back to the list inside the answer.
    if (Array.isArray(value) && text.trimStart().startsWith('{')) throw Error('Not the whole answer');
    return value;
  } catch (error) {
    let depth = 0,
      start = 0,
      quoted = false,
      escaped = false,
      answer: unknown;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = depth > 0;
      else if (c === '{') {
        if (!depth++) start = i;
      } else if (c === '}' && depth && !--depth) {
        try {
          const value = JSON.parse(text.slice(start, i + 1)) as object;
          if (Object.keys(value).length) answer = value;
        } catch {
          // Not an answer. A later one may be.
        }
      }
    }
    if (answer === undefined) throw error;
    return answer;
  }
}

async function runRoute(
  route: BridgeRoute,
  ctx: NonNullable<ReturnType<typeof contextOf>>,
  config: AgyConfig,
  options: GenerateOptions,
  reserve: AgyReserve,
  job: { op: string; system: string; input: unknown; schema: unknown },
  metadata: ReturnType<typeof serviceCall>['headers'],
  attempt: { phase: string },
): Promise<GenerateResult> {
  const { db } = ctx;
  const agy = route.engine === 'agy';
  // Quota and reserve are measured for agy only; the other bridges report their own refusals.
  if (agy) checkReserve(readQuota(db), reserve);
  const sandbox = isSandboxGuidesOrigin(process.env.INNOVISTA_ORIGIN);
  options.onPhase?.('waiting');
  const ticket = await bridgeRequest(
    '/imt/lease',
    sandbox ? 40000 : 130000,
    // A bulk job's worker says so, and the bridge then serves people's checks first.
    JSON.stringify({ op: job.op, reserve, ...(ctx.jobToken?.engine && { bulk: true }) }),
    ctx,
    undefined,
    route,
    metadata,
  );
  if (ticket.status !== 200) {
    const q = agy ? rememberQuota(db, ticket.body.quota) : null;
    // A refusal without a reading still has the last known reset time.
    throw failure(ticket.body.error, agy ? quotaView(q ?? readQuota(db), reserve).resetsAt : undefined);
  }
  if (agy && !job.schema && options.agySchema) job = { ...job, schema: options.agySchema };
  const lease = ticket.body.lease;
  if (typeof lease !== 'string' || !/^[a-f0-9]{64}$/.test(lease)) throw failure('busy');
  const payload = JSON.stringify({ ...job, lease });
  let reply: Awaited<ReturnType<typeof bridgeRequest>>;
  try {
    // The bridge allows a run 180 s, plus up to 50 s before and 50 s after it to clean up and
    // recheck sign-in and quota. Giving up sooner would hide a timeout that can be tried again.
    attempt.phase = 'run';
    options.onPhase?.('running');
    // Video work runs on agy's Orchestrator, which the bridge allows 720 s.
    const wait = agy && job.op === 'video' ? 840000 : 300000;
    reply = await bridgeRequest('/imt/run', wait, payload, ctx, undefined, route, metadata);
  } catch (error) {
    // The job was handed over; without a reply we cannot tell whether it ran.
    if (error instanceof AiUnavailable) ambiguous.add(error);
    throw error;
  }
  const { body, status } = reply;
  const q = agy ? rememberQuota(db, body.quota) : null;
  const model = body.model;
  const usage = usageSchema.safeParse(body.usage).data;
  const schema = job.schema;
  const label = agy ? 'agy/' : 'agy/' + route.engine + '-';
  let actual = '';
  if (
    typeof model === 'string' &&
    /^[a-z0-9][a-z0-9._-]{0,110}$/i.test(model) &&
    !model.toLowerCase().includes(route.token.toLowerCase())
  ) {
    try {
      assertUsageModel(db, label + model, '', { allowAgy: true });
    } catch {
      throw failure('agy_failed');
    }
    actual = label + model;
    setActualModel(config, actual);
    if (usage) {
      const { input, output, thinking, cache_read } = usage;
      options.onUsage?.({
        model: actual,
        input_tokens: input,
        output_tokens: output,
        thinking,
        cache_read,
      });
    }
  }
  if (status !== 200) throw failure(body.error, agy ? quotaView(q, reserve).resetsAt : undefined);
  checkDispatchJob(ctx);
  if (!actual || !usage) throw failure('agy_failed');
  // Without a form agy sends an empty object beside its written answer. That is not the answer.
  if (
    body.data &&
    typeof body.data === 'object' &&
    !Array.isArray(body.data) &&
    (schema || typeof body.text !== 'string' || Object.keys(body.data).length)
  )
    return { data: body.data, model: actual, usage };
  if (schema || typeof body.text !== 'string') throw failure('agy_failed');
  try {
    return { data: readAnswer(body.text), model: actual, usage };
  } catch {
    throw failure('agy_failed');
  }
}
