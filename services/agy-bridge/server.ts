import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  agyArgs,
  agyMessage,
  childOptions,
  ModelAccessError,
  modelFor,
  operations,
  parseAgyOutput,
  parseLogin,
  redactSecrets,
  runAgy,
  timeoutFor,
} from './agy.ts';
import { requestLog } from './request-log.ts';
import { serviceModel, serviceOutcome } from '../../shared/ai-service-log.ts';
import { CliTimeout, type CliMetrics, runTimeout } from './cli.ts';
import { chatLane } from './chat.ts';
import type { ChatEngine, Failure } from './chat-engine.ts';
import {
  codexArgs,
  CodexFailure,
  codexOptions,
  codexPrompt,
  codexSecrets,
  parseCodexOutput,
  parseRateLimits,
  rateLimitArgs,
  rateLimitRequest,
  runCodex,
  type CodexUsage,
} from './codex.ts';
import { loginLane, type LoginCommand } from './login.ts';
import { defaultMaxInputBytes, schemaGuard, TooLarge, validateInput, type Input } from './input.ts';
import { freeMemory, Queue, type Caller, type Gate } from './queue.ts';
import {
  fallbackAllowed,
  geminiSnapshot,
  jobsNear,
  needsRefresh,
  parseGroups,
  type WindowSet,
  usageFor,
  refusal,
  reserveFor,
  stale,
  type Reserve,
} from './quota.ts';

type Status = {
  auth: 'signed_in' | 'signed_out' | 'unknown';
  quota: WindowSet | null;
  claude?: WindowSet | null;
};
interface Dependencies {
  tokens: string;
  jobs: string;
  logDir?: string;
  spawn?: typeof runCodex;
  cleanHome?: () => Promise<void>;
  chatEngine?: () => ChatEngine;
  /** Ends the process. Docker starts it again. */
  restart?: () => void;
  login?: LoginCommand;
  initial?: Status;
  floor?: number;
  maxInputBytes?: number;
  /** Megabytes the server can still give out. */
  freeMemory?: () => number;
}
interface Lease {
  id: string;
  gate?: Gate;
  caller: Caller;
  op: string;
  reserve: Reserve;
  expires: number;
  timer: NodeJS.Timeout;
}
interface Job {
  op: string;
  system: string;
  input: Input;
  schema?: unknown;
}

/** Each agy run needs about 150 MB, each Codex run about 70 MB. deploy/agy and deploy/codex size the containers for this. */
const maxSlots = 50;
/** How long a home folder may stay uncleaned under constant load. Each drain costs every slot about a minute. */
const drainAfterMs = 30 * 60_000;
/** While a video is planned a drain would hold every slot for up to 12 minutes, so it waits for the video first. */
const drainAtLatestMs = 60 * 60_000;

const errors = {
  bad_request: 400,
  bad_step: 409,
  unauthorized: 401,
  signed_out: 409,
  not_found: 404,
  input_too_large: 413,
  quota_exhausted: 429,
  quota_reserved: 429,
  cancelled: 409,
  agy_failed: 502,
  busy: 503,
  quota_unknown: 503,
  unreachable: 503,
  timeout: 504,
};

function credentials(config: string) {
  const entries = new Map<Caller, Buffer>();
  for (const entry of config.split(',')) {
    const match = /^(production|sandbox):([a-f0-9]{32,})$/i.exec(entry.trim());
    if (!match) throw Error('Invalid AGY_BRIDGE_TOKENS');
    entries.set(match[1] as Caller, Buffer.from(match[2]));
  }
  if (
    config.split(',').length !== 2 ||
    !entries.has('production') ||
    !entries.has('sandbox') ||
    entries.get('production')!.equals(entries.get('sandbox')!)
  )
    throw Error('Expected two distinct bridge credentials');
  return entries;
}

async function readBody(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  if (Number(req.headers['content-length']) > limit) throw new TooLarge();
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) throw new TooLarge();
    chunks.push(chunk);
  }
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid body');
  return value as Record<string, unknown>;
}

function validateJob(body: Record<string, unknown> & { op: string }, maxBytes: number): Job {
  const { op, system, schema } = body;
  if (typeof system !== 'string' || /[\uD800-\uDFFF]/u.test(system)) throw Error('Invalid system');
  if (Buffer.byteLength(system) > 60 * 1024) throw new TooLarge();
  if (schema !== undefined && !schemaGuard(schema)) throw Error('Invalid schema');
  return { op, system, input: validateInput(body.input, maxBytes), schema };
}

export function createBridge(deps: Dependencies, env: NodeJS.ProcessEnv = process.env) {
  const engine = env.BRIDGE_ENGINE ?? 'agy';
  if (engine !== 'agy' && engine !== 'codex') throw Error('Invalid BRIDGE_ENGINE');
  const codex = engine === 'codex';
  const model = (codex && env.CODEX_MODEL?.trim()) || undefined;
  const validModel = (m: string) => /^[a-z0-9][a-z0-9._-]{0,100}$/i.test(m);
  if (model !== undefined && !validModel(model)) throw Error('Invalid CODEX_MODEL');
  // Per-task overrides, e.g. CODEX_TASK_MODELS=screening=gpt-6-luna,qualification=gpt-6-luna
  const taskModels = new Map<string, string>();
  for (const entry of (codex ? (env.CODEX_TASK_MODELS ?? '') : '').split(',')) {
    if (!entry.trim()) continue;
    const [op, m, extra] = entry.split('=').map((x) => x.trim());
    if (!modelFor(op) || taskModels.has(op) || extra !== undefined || !m || !validModel(m))
      throw Error('Invalid CODEX_TASK_MODELS');
    taskModels.set(op, m);
  }
  // Use the same model as bulk DNA, with an audit-specific lease and error handling.
  const codexModel = (op: string) => taskModels.get(op === 'audit_codex' ? 'dna' : op) ?? model;
  function supports(op: string) {
    if (codex && op.startsWith('audit_')) return op === 'audit_codex';
    return !!modelFor(op);
  }
  const spawn: typeof runCodex = deps.spawn ?? (codex ? runCodex : runAgy);
  const tokens = credentials(deps.tokens);
  const floor = codex ? 0.05 : (deps.floor ?? 0.05);
  const maxBytes = deps.maxInputBytes ?? defaultMaxInputBytes;
  const bodyLimit = 2 * maxBytes + 256 * 1024;
  if (!Number.isFinite(floor) || floor < 0.05 || floor > 0.9)
    throw Error('Invalid AGY_RESERVE_FLOOR');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(bodyLimit))
    throw Error('Invalid AGY_MAX_INPUT_BYTES');
  const slots = Number(env.JOB_SLOTS?.trim() || 1);
  if (!Number.isInteger(slots) || slots < 1 || slots > maxSlots) throw Error('Invalid JOB_SLOTS');
  const logs = requestLog(engine, deps.logDir);
  const queue = new Queue(slots, deps.freeMemory ?? freeMemory, codex ? 80 : 170);
  const kitGate: Gate = { busy: false };
  const status: Status = {
    auth: deps.initial?.auth ?? 'unknown',
    quota: codex ? null : (deps.initial?.quota ?? null),
    claude: codex ? null : deps.initial?.claude,
  };
  let quotaBlockedUntil = 0;
  let codexUsage: CodexUsage | null = null;
  let nextUsage = 0;
  let healthy = true;
  const requests: Record<string, { health: number; lease: number; run: number }> = {};
  let refreshFailed = false;
  const leases = new Map<string, Lease>();
  let rewriting: Promise<void> | undefined;
  /** CLI processes of the job lane, probes included, that are using the home folder. */
  let using = 0;
  // The home rewrite is skipped while a chat or another job runs. It catches up when chat is
  // idle, when a job ends with nothing beside it, or at the latest through a drain.
  let dirtySince: number | undefined;
  let videos = 0;
  /** Jobs that got their lease accepted, until their slot is free again. */
  const running = new Set<{ op: string; at: number }>();
  let refreshing: Promise<void> | undefined;
  let nextRefresh: Promise<void> | undefined;

  function recordFailure(code: Failure) {
    if (codex && code === 'quota_exhausted') quotaBlockedUntil = Date.now() + 15 * 60_000;
    if (code === 'signed_out') status.auth = 'signed_out';
  }
  const chat = chatLane({
    engine,
    env,
    model,
    create: deps.chatEngine,
    root: join(dirname(deps.jobs), 'chat'),
    secrets: [...tokens.values()].map((token) => token.toString()),
    homeReady: () => rewriting,
    floor,
    failure: recordFailure,
    unhealthy: () => {
      healthy = false;
    },
    idle: () => {
      if (dirtySince) void probe();
    },
    // Only the job lane may probe (it owns the home cleanup). Use its most
    // recent snapshot, applying the same conservative fallback on stale data.
    admit(reserve) {
      const reason = blocked(reserve);
      if (reason === 'quota_unknown') return 'unreachable';
      if (reason) return reason;
      if (status.quota && stale(status.quota) && !fallbackAllowed(status.quota, reserve))
        return 'unreachable';
    },
  });

  /** Runs a CLI that reads and writes the home folder, never during a rewrite of it. */
  async function withHome<T>(work: () => Promise<T>) {
    while (rewriting) await rewriting.catch(() => {});
    using++;
    try {
      return await work();
    } finally {
      using--;
    }
  }

  // Only containers made from the AI workers page. The first ones are signed in by the operator.
  const login = env.PAGE_SIGN_IN === '1' ? loginLane(engine, deps.jobs, withHome, deps.login) : null;
  async function signIn(action: string, body: Record<string, unknown>): Promise<[number, object]> {
    if (action === 'check') {
      const state = login!.check(body.attempt);
      if (state !== 'finished') return [200, { state }];
      await refresh();
      return [200, { state: status.auth === 'signed_in' ? 'signed_in' : 'failed' }];
    }
    if (action === 'code') {
      // Being signed in already says nothing about this code.
      if (!(await login!.finish(body.code, body.attempt, refresh))) return [400, { error: 'bad_code' }];
      return status.auth === 'signed_in' ? [200, { signed_in: true }] : [400, { error: 'bad_code' }];
    }
    // Work may be running on the present sign-in. Another account means another worker.
    if (status.auth === 'signed_in') return [409, { error: 'signed_in' }];
    const link = await login!.start();
    return link ? [200, link] : [502, { error: 'no_link' }];
  }

  const execute = (job: Job, signal: AbortSignal, metrics: CliMetrics) =>
    withHome(async () => {
      if (!healthy) throw Error('Unhealthy');
      const dir = await mkdtemp(join(deps.jobs, 'job-'));
      try {
        // The root-owned job is readable but not writable by uid 10001.
        await chmod(dir, 0o755);
        const path = job.schema ? join(dir, 'schema.json') : undefined;
        if (path) await writeFile(path, JSON.stringify(job.schema));
        signal.throwIfAborted();
        if (codex) {
          const prompt = codexPrompt(job.system, job.input);
          const args = codexArgs(dir, codexModel(job.op), path);
          const output = await spawn(args, dir, runTimeout, signal, prompt, metrics);
          return parseCodexOutput(output, !!path);
        }
        const message = agyMessage(job.system, job.input);
        const args = agyArgs(job.op, path);
        const output = await spawn(args, dir, timeoutFor(job.op), signal, message, metrics);
        return parseAgyOutput(output, !!path, job.op.startsWith('audit_'));
      } finally {
        // Other jobs may be running, so each one removes only its own folder.
        await rm(dir, { recursive: true, force: true }).catch(() => {
          healthy = false;
        });
      }
    });

  /** Clears the home folder and leftover job folders, unless a job or chat is using them. */
  async function clean() {
    // Nothing can have used the home since this rewrite began.
    if (rewriting) return void (await rewriting.catch(() => {}));
    if (using) {
      dirtySince ??= Date.now();
      return;
    }
    // Assigned before the first await: a job or chat that starts now waits for it.
    rewriting = (async () => {
      for (const entry of await readdir(deps.jobs))
        await rm(join(deps.jobs, entry), { recursive: true, force: true });
      if (chat.active) {
        dirtySince ??= Date.now();
        return;
      }
      if (deps.cleanHome) await deps.cleanHome();
      else
        await promisify(execFile)(
          process.execPath,
          [fileURLToPath(new URL('./cleanup.ts', import.meta.url))],
          { ...(codex ? codexOptions : childOptions), timeout: 5000 },
        );
      dirtySince = undefined;
    })();
    try {
      await rewriting;
    } catch {
      healthy = false;
    } finally {
      rewriting = undefined;
    }
  }

  // One status probe at a time. A caller that needs a result from after its own run gets the
  // next probe, shared with everyone else who asked meanwhile.
  function refresh(join = false): Promise<void> {
    if (!refreshing)
      return (refreshing = checkStatus().finally(() => {
        refreshing = undefined;
      }));
    if (join) return refreshing;
    return (nextRefresh ??= refreshing.then(() => {
      nextRefresh = undefined;
      return refresh(true);
    }));
  }

  // Status probes also write CLI history. They always run under a slot.
  async function checkStatus() {
    await clean();
    if (!healthy) return;
    if (codex) {
      try {
        const login = await withHome(() => spawn(['login', 'status'], deps.jobs, 20_000));
        status.auth = /^Logged in using ChatGPT(?:\r?\n)?$/.test(login)
          ? 'signed_in'
          : 'signed_out';
      } catch {
        status.auth = 'signed_out';
      }
      if (status.auth === 'signed_out') {
        // The next sign-in may be another account.
        codexUsage = null;
        nextUsage = 0;
      }
      await clean();
      return;
    }
    let auth: Status['auth'] = 'unknown';
    let readings: ReturnType<typeof parseGroups> | undefined;
    try {
      const ask = (args: string[]) => withHome(() => spawn(args, deps.jobs, 20_000));
      auth = parseLogin(await ask(['login', '--status']));
      if (auth === 'signed_in') readings = parseGroups(JSON.parse(await ask(['usage', '--json'])));
    } catch {
      // A usage failure must not change the timestamp of the last good snapshot.
    }
    status.auth = auth;
    refreshFailed = !readings?.quota && !readings?.claude;
    if (!refreshFailed || auth === 'signed_out') {
      status.quota = readings?.quota ?? null;
      status.claude = readings?.claude ?? null;
    }
    // More of the line may start on the new reading.
    queue.grant();
    await clean();
  }

  // The workers page can show a previous reading. A kit lease needs its own successful probe.
  async function readCodexUsage(force = false) {
    if (!codex || !healthy || status.auth !== 'signed_in' || (!force && Date.now() < nextUsage)) return;
    let reading: CodexUsage | undefined;
    // After a failure it waits longer, so a broken reading costs the jobs next to nothing.
    nextUsage = Date.now() + 10 * 60_000;
    try {
      const output = await withHome(() =>
        spawn(rateLimitArgs, deps.jobs, 10_000, undefined, rateLimitRequest),
      );
      reading = parseRateLimits(output);
      codexUsage = reading;
      nextUsage = Date.now() + 2 * 60_000;
    } catch {
      // The page shows how old the last reading is.
    }
    await clean();
    return reading;
  }

  function statusRefusal() {
    if (!healthy) return 'unreachable';
    if (codex && Date.now() < quotaBlockedUntil) return 'quota_exhausted';
    if (status.auth === 'signed_out') return 'signed_out';
  }

  const usesClaude = (op?: string) => !!op && /^(claude|gpt)-/.test(modelFor(op) ?? '');
  const current = (op?: string) =>
    usesClaude(op) ? status.claude ?? null : geminiSnapshot(status.quota);

  function blocked(reserve: Reserve, op?: string) {
    const denied = statusRefusal();
    if (denied) return denied;
    if (status.auth !== 'signed_in') return 'unreachable';
    if (codex) return;
    const q = current(op);
    if (!q || (refreshFailed && !fallbackAllowed(q, reserve)))
      return 'quota_unknown';
    return refusal(q, reserve);
  }

  function immediateRefusal(reserve: Reserve, op: string) {
    const denied = statusRefusal();
    if (denied) return denied;
    const q = current(op);
    if (q && !refreshFailed && !stale(q)) return refusal(q, reserve);
  }

  async function admit(reserve: Reserve, op: string) {
    const denied = immediateRefusal(reserve, op);
    if (denied) return denied;
    const q = current(op);
    if (codex ? status.auth === 'unknown' : !q || refreshFailed || needsRefresh(q, reserve))
      await refresh(true);
    return blocked(reserve, op);
  }

  /** Close to its reserve a caller runs fewer jobs at once, so each is admitted on what the others left. */
  function mostFor(reserve: Reserve, op: string) {
    const q = current(op);
    return q ? jobsNear(q, reserve) : Infinity;
  }

  /**
   * Gives a slot back. Under constant load some job is always using the home folder, which keeps
   * conversations with company text, so once it has waited long enough no new job starts until
   * the running ones end and it is cleaned.
   */
  function releaseSlot(gate?: Gate) {
    const video = videos > 0 || [...leases.values()].some((lease) => lease.op === 'video');
    if (dirtySince && Date.now() - dirtySince >= (video ? drainAtLatestMs : drainAfterMs) && !chat.active)
      queue.pause();
    queue.release(gate);
    if (queue.paused && (!queue.active || !dirtySince)) void finishDrain();
  }
  async function finishDrain() {
    if (dirtySince) await clean();
    // A chat that opened meanwhile keeps the home. Try again after another interval.
    if (dirtySince) dirtySince = Date.now();
    queue.resume();
  }

  function releaseLease(lease: Lease) {
    clearTimeout(lease.timer);
    if (leases.delete(lease.id)) releaseSlot(lease.gate);
  }

  const server = createServer(async (req, res) => {
    let op = '';
    function send(code: number, value: unknown) {
      if (res.destroyed || res.writableEnded) return;
      const body = JSON.stringify(value);
      if (Buffer.byteLength(body) > (phase === 'logs' ? 4 : 1) * 1024 * 1024)
        return sendError('agy_failed');
      res
        .writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        .end(body);
    }
    function sendError(error: keyof typeof errors, code: number = errors[error], modelUnavailable?: boolean): void {
      log.outcome = serviceOutcome(error);
      send(code, { error, quota: current(op), modelUnavailable });
    }
    const given = Buffer.from(req.headers.authorization?.match(/^Bearer ([a-f0-9]+)$/i)?.[1] ?? '');
    const caller = [...tokens].find(
      ([, token]) => token.length === given.length && timingSafeEqual(token, given),
    )?.[0];

    // Per-caller request counts (no payloads), so operators can prove a window made no lease or run.
    const counted =
      req.method === 'GET' && req.url === '/health'
        ? 'health'
        : req.method === 'POST' && req.url === '/imt/lease'
          ? 'lease'
          : req.method === 'POST' && req.url === '/imt/run'
            ? 'run'
            : undefined;
    const action = /^\/imt\/chat\/(open|step|cancel|close)$/.exec(req.url ?? '')?.[1];
    const reading = req.method === 'GET' && req.url?.split('?')[0] === '/logs';
    const phase = counted ?? (reading ? 'logs' : action ? 'chat_' + action : 'unknown');
    const log = logs.start(req, res, caller ?? null, phase);
    if (!caller) {
      log.outcome = 'unauthorized';
      return send(401, { error: 'unauthorized' });
    }
    for (const token of tokens.values()) {
      if (log.trace_id === token.toString()) log.trace_id = null;
      if (log.call_id === token.toString()) log.call_id = null;
    }
    if (reading) {
      const entries = logs.list(caller, new URLSearchParams(req.url!.slice(6)));
      return entries ? send(200, { entries }) : sendError('bad_request');
    }
    if (counted) {
      const counts = (requests[caller] ??= { health: 0, lease: 0, run: 0 });
      counts[counted]++;
    }
    if (req.method === 'GET' && req.url === '/health') {
      return send(200, {
        auth: status.auth,
        quota: current(),
        ...(codex
          ? { usage: status.auth === 'signed_in' ? codexUsage : null }
          : {
              usageByOp: Object.fromEntries(
                operations.map((name) => [
                  name,
                  usageFor(usesClaude(name) ? status.claude ?? null : status.quota),
                ]),
              ),
            }),
        auditReaders: true,
        busy: queue.busy,
        slots,
        active: queue.active,
        queued: queue.queued,
        version: codex ? '0.178.0' : (env.AGY_VERSION ?? '1.6.1'),
        healthy,
        requests,
      });
    }
    if (req.method === 'POST' && action) {
      const reject = (error: keyof typeof errors) => {
        log.outcome = serviceOutcome(error);
        send(errors[error], { error });
      };
      try {
        const body = await readBody(req, maxBytes);
        log.input_chars = JSON.stringify(body.messages ?? body.system ?? '').length;
        if (!res.destroyed) chat.handle(action, caller, body, res, reject);
      } catch (error) {
        req.resume();
        reject(error instanceof TooLarge ? 'input_too_large' : 'bad_request');
      }
      return;
    }
    // IMT asks this when nothing has finished here for a long time. Docker starts the bridge again.
    if (req.method === 'POST' && req.url === '/imt/restart' && caller === 'production') {
      req.resume();
      const now = Date.now();
      // Past its time limit, and the probes after it, a job is not running but stuck.
      if (chat.active || leases.size || [...running].some(({ op, at }) => now - at < timeoutFor(op) + 180_000))
        return send(409, { error: 'busy' });
      log.outcome = 'ok';
      res.once('finish', deps.restart ?? (() => process.exit(1)));
      return send(200, { restarting: true });
    }
    const step = /^\/imt\/login(?:\/(code|check))?$/.exec(req.url ?? '');
    if (req.method === 'POST' && step && login && caller === 'production') {
      try {
        const [code, answer] = await signIn(step[1] ?? 'start', await readBody(req, 4096));
        log.outcome = code === 200 ? 'ok' : log.outcome;
        send(code, answer);
      } catch {
        req.resume();
        send(400, { error: 'bad_request' });
      }
      return;
    }
    if (req.method !== 'POST' || (req.url !== '/imt/lease' && req.url !== '/imt/run'))
      return sendError('not_found');
    const controller = new AbortController();
    const signal = controller.signal;
    res.once('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    let reserve: Reserve | undefined, job: Job | undefined;
    let kitKeep: number | undefined;
    let granted: Lease | undefined;
    let bulk = false;
    try {
      const body = await readBody(req, req.url === '/imt/lease' ? 4096 : bodyLimit);
      if (typeof body.op !== 'string' || !supports(body.op)) throw Error('Invalid op');
      op = body.op;
      log.op = op;
      log.model = serviceModel(codex ? (codexModel(op) ?? 'default') : modelFor(op));
      if (req.url === '/imt/lease') {
        reserve = reserveFor(codex ? undefined : body.reserve, floor);
        if (codex && (op === 'video_kit' || op === 'video_kit_check')) {
          const keep = body.keep_weekly;
          if (typeof keep !== 'number' || !Number.isInteger(keep) || keep < 0 || keep > 100)
            return sendError('quota_unknown');
          kitKeep = keep;
        }
        bulk = body.bulk === true;
      } else {
        const lease = typeof body.lease === 'string' ? leases.get(body.lease) : undefined;
        if (
          !lease ||
          lease.caller !== caller ||
          lease.op !== body.op ||
          Date.now() >= lease.expires
        )
          return sendError('busy', 409);
        granted = lease;
        try {
          job = validateJob({ ...body, op }, maxBytes);
          log.input_chars =
            job.system.length +
            job.input.manifest.length +
            job.input.parts.reduce((n, p) => n + p.text.length, 0);
        } catch (error) {
          releaseLease(lease);
          throw error;
        }
      }
    } catch (error) {
      req.resume();
      return sendError(error instanceof TooLarge ? 'input_too_large' : 'bad_request');
    }
    if (signal.aborted) return;
    if (reserve) {
      const error = immediateRefusal(reserve, op);
      if (error) return sendError(error);
      const waiting = Date.now(), kept = reserve;
      // Hold this gate from the fresh usage probe through lease expiry or run cleanup.
      const gate = kitKeep === undefined ? undefined : kitGate;
      for (let waited: number | undefined; ; waited = Date.now() - waiting) {
        const acquired = await queue.acquire(caller, signal, bulk, waited, () => mostFor(kept, op), gate);
        log.queue_ms = Date.now() - waiting;
        if (!acquired) return sendError('busy');
        let lease: Lease | undefined;
        try {
          if (signal.aborted) return;
          const denied = await admit(reserve, op);
          if (denied) return sendError(denied);
          if (signal.aborted) return;
          // Give the slot back and queue again until the other jobs have ended.
          if (queue.active > mostFor(reserve, op)) continue;
          let usage: CodexUsage | undefined;
          if (kitKeep !== undefined) {
            usage = await readCodexUsage(true);
            if (signal.aborted) return;
            if (!usage?.weekly || Date.parse(usage.weekly.resetsAt) <= Date.now())
              return sendError('quota_unknown');
            if (usage.weekly.used >= 100 - kitKeep) return sendError('quota_reserved');
            if (usage.fiveHour && usage.fiveHour.used >= 100 && Date.parse(usage.fiveHour.resetsAt) > Date.now())
              return sendError('quota_exhausted');
          }
          const expires = Date.now() + 20_000;
          const issued: Lease = {
            caller,
            gate,
            op,
            reserve,
            expires,
            id: randomBytes(32).toString('hex'),
            timer: setTimeout(() => releaseLease(issued), 20_000).unref(),
          };
          lease = issued;
          leases.set(lease.id, lease);
          return send(200, {
            lease: lease.id,
            expiresAt: new Date(expires).toISOString(),
            ...(codex && { quota: null }),
            ...(usage && { usage }),
          });
        } finally {
          if (!lease) releaseSlot(gate);
        }
      }
    }

    // Consume before the first await. Only this request can own the slot now.
    if (!granted || !job || !leases.delete(granted.id)) return sendError('busy', 409);
    clearTimeout(granted.timer);
    if (granted.op === 'video') videos++;
    const mine = { op: granted.op, at: Date.now() };
    running.add(mine);
    try {
      const q = current(op);
      const refreshNeeded = !codex && (!q || stale(q));
      if (refreshNeeded) await refresh(true);
      const denied = blocked(granted.reserve, op);
      if (denied) return sendError(denied);
      if (!refreshNeeded) await clean();
      if (!healthy) return sendError('unreachable');
      const start = Date.now();
      let result;
      let failure: keyof typeof errors = 'agy_failed';
      let modelUnavailable: boolean | undefined;
      try {
        result = await execute(job, signal, log);
        log.output_chars = result.text?.length || JSON.stringify(result.data)?.length || 0;
      } catch (error) {
        if (signal.aborted) failure = 'cancelled';
        else if (error instanceof CliTimeout) failure = 'timeout';
        else if (codex && error instanceof CodexFailure) {
          failure = error.code;
          recordFailure(failure);
        }
        if (job.op.startsWith('audit_') && failure === 'agy_failed')
          modelUnavailable = error instanceof ModelAccessError ||
            (error instanceof CodexFailure && error.modelUnavailable);
      }
      const ms = Date.now() - start;
      if (failure === 'timeout' || failure === 'cancelled') {
        // The probes cannot change this answer, and the caller has waited long enough.
        sendError(failure);
        return await refresh();
      }
      if (result || codex) await clean();
      else await refresh();
      // A finished answer is still returned: refusing it would make the caller run the work again.
      if (!result) {
        if (!healthy) return sendError('unreachable');
        if (status.auth === 'signed_out') return sendError('signed_out');
        if (failure === 'agy_failed' && blocked(granted.reserve, op) === 'quota_exhausted')
          return sendError('quota_exhausted');
        return sendError(failure, errors[failure], modelUnavailable);
      }
      const safe = redactSecrets(
        { ...result, model: codex ? (codexModel(job.op) ?? 'default') : modelFor(job.op) },
        [...tokens.values()].map((token) => token.toString()),
        codex ? codexSecrets : undefined,
      );
      send(200, { ...safe, ms, quota: current(op) });
      // Keep the slot through the probes so the next lease sees the latest quota.
      await refresh();
      await readCodexUsage();
    } catch {
      sendError('agy_failed');
    } finally {
      if (granted.op === 'video') videos--;
      running.delete(mine);
      releaseSlot(granted.gate);
    }
  });

  async function probe() {
    if (queue.busy || queue.paused || !healthy) return;
    queue.active++;
    try {
      await refresh(true);
      await readCodexUsage();
    } finally {
      releaseSlot();
    }
  }
  server.once('listening', () => {
    if (!deps.initial) void probe();
    const timer = setInterval(probe, 60_000).unref();
    server.once('close', () => {
      chat.close();
      login?.close();
      clearInterval(timer);
      for (const { timer } of leases.values()) clearTimeout(timer);
    });
  });
  return server;
}

if (import.meta.main) {
  const jobs = '/tmp/jobs';
  // Chat sockets inherit the worker group. CAP_CHOWN is deliberately absent.
  if (process.getuid?.() === 0) process.setgid!(10001);
  const server = createBridge({
    jobs,
    logDir: '/var/lib/imt-logs',
    tokens: process.env.AGY_BRIDGE_TOKENS ?? '',
    floor: Number(process.env.AGY_RESERVE_FLOOR ?? 0.05),
    maxInputBytes: Number(process.env.AGY_MAX_INPUT_BYTES ?? defaultMaxInputBytes),
  });
  await mkdir(jobs, { recursive: true });
  server.listen(8790);
}
