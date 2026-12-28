import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { AgyConfig, GenerateOptions, GenerateResult } from './ai';
import {
  AiUnavailable,
  checkDispatchJob,
  contextOf,
  guardDispatch,
  isKitOp,
  setActualModel,
} from './ai-dispatch';
import { assertUsageModel } from './ai-cost';
import { auditHealth, noteClaudeQuota } from './bridge-slots';
import { parseJson } from './validation';
import { serviceCall } from './service-attempt';
import { bridgeRequest } from './agy-http';
import {
  checkKitCodex, checkKitReading, ClaudeWeekExhausted, exhaustedWeek, kitAfterExhaustion,
  kitAgyWorkers, kitKeep, KitWaiting, kitWorker, type KitChoice,
} from './kit-routing';
import { bridgeKey, type BridgeRoute } from './funding';
import {
  canDo, dailyOrder, hold, kindOf, letGo, look, mainWorker, poolTimes, restAfter, resting, restLeft, stateOf, take,
  waitForPlace, worked, workerOf, workerRoute,
} from './worker-pool';
import { readQuota, rememberQuota, reserveForWindows, reserveNow } from './agy-quota';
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
  const token = ctx.jobToken;
  if (job.op !== op && (isKitOp(op) || isKitOp(job.op)))
    throw new AiUnavailable('not_allowed');
  const choice = isKitOp(op) ? await kitWorker(ctx) : undefined;
  if (choice && token) token.kit = choice;
  const work: Work = { ctx, config, options, reserve, job, op, choice };
  // The worker a job gave this company to. Only qualification-jobs.ts names one.
  const own = choice ? undefined : workerOf(token);
  const audit = job.op.startsWith('audit_');
  if (audit && (!own || !token?.engine || token.fallback || !canDo(own, job.op)))
    throw new AiUnavailable('not_allowed');
  // Kits stay on one engine. Bulk imports keep their attached workers. Only daily
  // work uses the Manager's fallback order when agy is full or fails.
  const daily = !own || !!token?.fallback;
  const left = choice?.engine === 'codex' ? ['codex'] : choice
    ? kitAgyWorkers(choice)
    : daily
    ? [...new Set([own ?? mainWorker, ...dailyOrder()])].filter((key) => canDo(key, job.op))
    : [own];
  let others = left.length > 1;
  let startedWriter = false;
  const begun = Date.now();
  let agyTries = 0;
  let agyError: AiUnavailable | undefined;
  let lastError: AiUnavailable | undefined;
  for (;;) {
    const started = Date.now();
    let place: Place | null = null;
    try {
      place = await findPlace(work, left, own, begun);
      if (op === 'video_kit') startedWriter = true;
      const result = await runPlace(work, place);
      if (others) worked(db, place.key);
      return result;
    } catch (error) {
      place?.release();
      // None: every place on the list stayed taken, or its workers are out.
      const key = place?.key ?? failedOn.get(error as object);
      const main = !!key && kindOf(key) === 'agy';
      if (error instanceof KitWaiting) throw error;
      if (work.choice?.engine === 'codex' && canRunAgain(error) &&
          (!place || ['busy', 'unreachable', 'signed_out', 'quota_reserved', 'quota_exhausted', 'quota_unknown'].includes(error.code)))
        throw new KitWaiting(work.choice.renews);
      // A lost reply, a cancel and a refusal of the request itself end it here.
      // The kit review gets one attempt. A failure leaves the script in draft.
      if (audit || op === 'video_kit_check' || !canRunAgain(error) || token?.signal.aborted) throw error;
      if (key && !place && !startedWriter && op === 'video_kit' && work.choice?.engine === 'agy' &&
          error instanceof ClaudeWeekExhausted) {
        guardDispatch(db, ctx);
        work.choice.exhausted.add(key);
        left.splice(left.indexOf(key), 1);
        work.choice = await kitAfterExhaustion(ctx, work.choice, error.renews, left);
        if (work.choice.engine === 'agy') continue;
        if (token) token.kit = work.choice;
        left.splice(0, left.length, 'codex');
        others = false;
        continue;
      }
      // agy's second try is its own: another agy worker does not use it up.
      if (main && (key === mainWorker || !others) && worthRetrying(error, ctx, started) && !agyTries++) {
        await pause(ctx);
        continue;
      }
      if (others && key) restAfter(db, key, error.code);
      // agy's own reason counts most, then that of another agy worker.
      if (key === mainWorker) agyError = error;
      else if (main) agyError ??= error;
      if (key) lastError = error;
      if (key) left.splice(left.indexOf(key), 1);
      const time = Math.min(begun + chainMs, (token?.deadline ?? Infinity) - shortTimeMs);
      if (!key || !left.length || Date.now() >= time) throw others ? nobody(agyError ?? lastError ?? error) : error;
      checkDispatchJob(ctx);
    } finally {
      if (place && work.choice?.engine === 'codex') work.choice.finishedAt = Date.now();
      place?.release();
    }
  }
}

/** One request, whoever answers it. */
interface Work {
  choice?: KitChoice;
  ctx: NonNullable<ReturnType<typeof contextOf>>;
  config: AgyConfig;
  options: GenerateOptions;
  reserve: AgyReserve;
  job: { op: string; system: string; input: unknown; schema: unknown };
  op: GenerateOptions['op'];
}
/** A lease on one worker. */
interface Place {
  key: string;
  route: BridgeRoute;
  lease: string;
  call: ReturnType<typeof serviceCall>;
  attempt: ReturnType<ReturnType<typeof serviceCall>['attempt']>;
  release(): void;
}
/** Which worker a refused lease came from. */
const failedOn = new WeakMap<object, string>();
/** After this no other worker is asked, so the answer still comes before the page gives up. */
const chainMs = 540_000;

/** Says what agy said. Its limit and reset time matter more than why a fallback could not help. */
function nobody(error: AiUnavailable) {
  return new AiUnavailable(
    error.code, error.message + ' No other worker could take over.', error.resetsAt,
  );
}

/**
 * Gets a lease for this request. agy comes first. While it is full, or slow to give a place, the
 * fallback workers are asked in their order, and the first free place anywhere is used.
 */
async function findPlace(work: Work, left: string[], own: string | undefined, begun: number): Promise<Place> {
  const { ctx } = work;
  const { db } = ctx;
  let main = left.find((key) => key === mainWorker);
  const others = left.filter((key) => key !== main);
  const held = own && left[0] === own;
  if (main && own && own !== main && !held) {
    // The job's own worker failed. agy's pause and limit hold for jobs, so agy is one of the list here.
    await look(db, [main]);
    if (stateOf(db, main, true) === 'free') {
      checkDispatchJob(ctx);
      return askPlace(work, main, { counted: true });
    }
    main = undefined;
    if (!others.length) throw new AiUnavailable('busy');
  }
  // A bulk worker, a job's own fallback worker, or agy with no list: nothing to choose.
  if (!others.length || (held && own !== main)) return askPlace(work, left[0], { counted: !held });
  const taken = (key: string) => {
    try {
      checkDispatchJob(ctx);
    } catch (error) {
      // The job ended while this waited. Nobody else would give the place back.
      letGo(db, key);
      throw error;
    }
    return askPlace(work, key, { counted: true, held: true });
  };
  const signal = ctx.jobToken?.signal;
  const waitForOthers = (most = poolTimes.waitMs) => {
    const ms = Math.min(most, begun + chainMs - Date.now(), (ctx.jobToken?.deadline ?? Infinity) - shortTimeMs - Date.now());
    return waitForPlace(db, others, signal, Math.max(ms, 0));
  };
  if (!main) {
    const key = await waitForOthers();
    if (key) return taken(key);
    checkDispatchJob(ctx);
    throw new AiUnavailable('busy');
  }
  await look(db, [main]);
  // A job already has its place on agy. Resting: agy has just refused, so others go first.
  const full = resting(db, main) || (!held && stateOf(db, main) !== 'free');
  if (full) {
    await look(db, others);
    let key = take(db, others);
    // Asking agy again so soon after it refused gains nothing, and a fallback is only busy.
    const rest = restLeft(db, main);
    if (!key && rest && others.some((one) => stateOf(db, one) === 'full')) key = await waitForOthers(rest);
    if (key) return taken(key);
    checkDispatchJob(ctx);
    // The whole time went by. The page has given up, so nothing new starts.
    if (Date.now() >= begun + chainMs) throw new AiUnavailable('busy');
  }
  // Wait in agy's own line, where people go before jobs, and watch the others meanwhile.
  const stop = new AbortController();
  const asked = askPlace(work, main, { counted: !held, stop: stop.signal }).then(
    (place) => ({ place }),
    (error: unknown) => ({ error }),
  );
  const other = (async () => {
    if (!full) await sleep(poolTimes.graceMs, undefined, { signal: stop.signal });
    return waitForPlace(db, others, stop.signal);
  })().catch(() => null);
  const overflowed = await Promise.race([
    asked.then(() => false),
    other.then((key) => (key ? true : asked.then(() => false))),
  ]);
  stop.abort();
  const [answer, key] = await Promise.all([asked, other]);
  if ('place' in answer) {
    // agy gave a place in the same moment: it is preferred.
    if (key) letGo(db, key);
    return answer.place;
  }
  if (overflowed && key) return taken(key);
  if (key) letGo(db, key);
  throw answer.error;
}

/** Asks one worker for a lease. `counted`: it takes a place of its own; `held`: already taken. */
async function askPlace(
  { ctx, reserve, job, op, options, choice }: Work,
  key: string,
  { counted, held, stop }: { counted: boolean; held?: boolean; stop?: AbortSignal },
): Promise<Place> {
  const { db } = ctx;
  if (counted && !held) hold(db, key);
  let open = true;
  const release = () => {
    if (open && counted) letGo(db, key);
    open = false;
  };
  try {
    const route = workerRoute(key);
    if (!route) throw failure('unreachable');
    if (choice?.engine === 'codex') await checkKitCodex(ctx, choice.renews);
    // Each try is its own line in the service log, matched with the bridge's own record.
    const call = serviceCall(ctx.projectId!);
    const attempt = call.attempt(db, route.engine, op as string, 'lease');
    try {
      const lease = await requestLease(route, ctx, options, reserve, job.op, call.headers, choice, stop, held);
      return { key, route, lease, call, attempt, release };
    } catch (error) {
      // Another worker took the request over while agy was full.
      attempt.finish(stop?.aborted ? 'busy' : error instanceof AiUnavailable ? error.code : 'failed');
      throw error;
    }
  } catch (error) {
    release();
    if (error && typeof error === 'object') failedOn.set(error, key);
    throw error;
  }
}
async function runPlace({ ctx, config, options, reserve, job }: Work, { route, lease, call, attempt }: Place) {
  try {
    const result = await runRoute(route, ctx, config, options, reserve, job, lease, call.headers, attempt);
    attempt.finish('ok', result.model.replace(/^agy\/(?:codex-|claude-(?=claude-))?/, ''));
    return result;
  } catch (error) {
    attempt.finish(error instanceof AiUnavailable ? error.code : 'failed');
    throw error;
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

// A bridge refusing an audit model is distinct from a malformed successful response.
export class AuditModelUnavailable extends AiUnavailable {
  constructor() { super('agy_failed'); }
}

// Only Gemini jobs share the worker's default quota cache. Claude has its own
// weekly window and may have no five-hour window. The bridge checks both at dispatch.
const claudeOp = (op: string) => isKitOp(op) || op === 'audit_sonnet' || op === 'audit_opus';

async function requestLease(
  route: BridgeRoute,
  ctx: NonNullable<ReturnType<typeof contextOf>>,
  options: GenerateOptions,
  reserve: AgyReserve,
  op: string,
  metadata: ReturnType<typeof serviceCall>['headers'],
  choice?: KitChoice,
  stop?: AbortSignal,
  /** IMT counted a free place there, so a long line means something is wrong (not for Codex kits, which wait behind one another). */
  free?: boolean,
): Promise<string> {
  const { db } = ctx;
  const agy = route.engine === 'agy';
  // Quota and reserve are measured for agy only; the other bridges report their own refusals.
  const gemini = agy && !claudeOp(op);
  if (gemini) {
    reserve = reserveNow(db, reserve, Date.now(), bridgeKey(route));
    checkReserve(readQuota(db, bridgeKey(route)), reserve);
  } else if (agy) {
    const health = auditHealth.get(route.origin);
    if (health?.grouped) reserve = reserveForWindows(db, reserve, Date.now(), health.usage);
  }
  const sandbox = isSandboxGuidesOrigin(process.env.INNOVISTA_ORIGIN);
  options.onPhase?.('waiting');
  const ticket = await bridgeRequest(
    '/imt/lease',
    sandbox || (free && choice?.engine !== 'codex') ? 40000 : 130000,
    // A job's worker says so, and the bridge then serves people's checks first.
    JSON.stringify({
      op, reserve, ...(ctx.jobToken?.engine && { bulk: true }),
      ...(choice?.engine === 'codex' && { keep_weekly: kitKeep(ctx) }),
    }),
    ctx,
    stop,
    route,
    metadata,
  );
  if (ticket.status !== 200) {
    if (agy && !gemini) noteClaudeQuota(route, ticket.body.quota);
    if (agy && op === 'video_kit' && ticket.body.error === 'quota_exhausted') {
      const renews = exhaustedWeek(ticket.body.quota);
      if (renews) throw new ClaudeWeekExhausted(renews);
    }
    const q = gemini ? rememberQuota(db, ticket.body.quota, bridgeKey(route)) : null;
    if (op.startsWith('audit_') && ticket.body.error === 'agy_failed' && ticket.body.modelUnavailable === true)
      throw new AuditModelUnavailable();
    // A refusal without a reading still has the last known reset time.
    throw failure(ticket.body.error, gemini ? quotaView(q ?? readQuota(db, bridgeKey(route)), reserve).resetsAt : undefined);
  }
  if (choice?.engine === 'codex') checkKitReading(ctx, choice, ticket.body.usage);
  const lease = ticket.body.lease;
  if (typeof lease !== 'string' || !/^[a-f0-9]{64}$/.test(lease)) throw failure('busy');
  return lease;
}

async function runRoute(
  route: BridgeRoute,
  ctx: NonNullable<ReturnType<typeof contextOf>>,
  config: AgyConfig,
  options: GenerateOptions,
  reserve: AgyReserve,
  job: Work['job'],
  lease: string,
  metadata: ReturnType<typeof serviceCall>['headers'],
  attempt: { phase: string },
): Promise<GenerateResult> {
  const { db } = ctx;
  const agy = route.engine === 'agy';
  const gemini = agy && !claudeOp(job.op);
  if (gemini) reserve = reserveNow(db, reserve, Date.now(), bridgeKey(route));
  if (agy && !job.schema && options.agySchema) job = { ...job, schema: options.agySchema };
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
  if (agy && !gemini) noteClaudeQuota(route, body.quota);
  const q = gemini ? rememberQuota(db, body.quota, bridgeKey(route)) : null;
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
  if (status !== 200 && job.op.startsWith('audit_') && body.error === 'agy_failed' && body.modelUnavailable === true)
    throw new AuditModelUnavailable();
  if (status !== 200) throw failure(body.error, gemini ? quotaView(q, reserve).resetsAt : undefined);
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
