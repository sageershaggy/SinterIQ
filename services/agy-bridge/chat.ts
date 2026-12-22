import { chatMetrics } from './request-log.ts';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import {
  cliEngine,
  type ChatEngine,
  type EngineEvent,
  type EngineName,
  type Failure,
  type Message,
  type Session,
} from './chat-engine.ts';
import { streamRedactor } from './chat-redaction.ts';
import { listenRelay, type Reply } from './mcp-relay.ts';
import type { Caller } from './queue.ts';
import { reserveFor, type Reserve } from './quota.ts';

type Body = Record<string, unknown>;
type AdmissionError = 'quota_reserved' | 'quota_exhausted' | 'unreachable' | 'signed_out';
type ErrorCode =
  | AdmissionError
  | 'agy_failed'
  | 'bad_step'
  | 'bad_request'
  | 'busy'
  | 'not_found'
  | 'input_too_large';
type Reject = (code: ErrorCode) => void;
type Options = {
  engine: EngineName;
  create?: () => ChatEngine;
  model?: string;
  root: string;
  secrets: string[];
  env: NodeJS.ProcessEnv;
  floor: number;
  admit: (reserve: Reserve) => AdmissionError | undefined;
  homeReady: () => Promise<void> | undefined;
  failure: (code: Failure) => void;
  unhealthy: () => void;
  /** Called when the last session has closed, so skipped home cleanup can run. */
  idle?: () => void;
};
type Call = { id: string; name: string; arguments: string; reply: (result: Reply) => void };
type Open = Session & { turn: string; deadline: number };

function object(value: unknown): value is Body {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function plain(value: unknown): value is string {
  return typeof value === 'string' && !/[\uD800-\uDFFF]/u.test(value);
}
function modelName(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,100}$/i.test(value);
}
function validOpen(b: Body): b is Body & Omit<Open, 'dir' | 'model'> & { model?: string } {
  return (
    typeof b.turn === 'string' &&
    /^[A-Za-z0-9-]{8,64}$/.test(b.turn) &&
    (b.model === undefined || modelName(b.model)) &&
    plain(b.system) &&
    Number.isSafeInteger(b.max_tokens) &&
    Number(b.max_tokens) > 0 &&
    Number.isSafeInteger(b.deadline) &&
    Number(b.deadline) > Date.now() &&
    Array.isArray(b.tools) &&
    b.tools.every(
      (t) =>
        object(t) &&
        typeof t.name === 'string' &&
        /^[\w-]{1,128}$/.test(t.name) &&
        plain(t.description) &&
        object(t.parameters),
    ) &&
    new Set(b.tools.map((t) => t.name)).size === b.tools.length
  );
}
function conversation(messages: unknown[]): messages is Message[] {
  const last = messages.at(-1);
  return (
    object(last) &&
    last.role === 'user' &&
    messages.every(
      (m) =>
        object(m) &&
        (m.role === 'user' || m.role === 'assistant') &&
        plain(m.content) &&
        Object.keys(m).length === 2,
    )
  );
}
function results(messages: unknown[], calls: Call[]) {
  const values = new Map<string, string>();
  for (const m of messages) {
    if (
      !object(m) ||
      m.role !== 'tool' ||
      typeof m.tool_call_id !== 'string' ||
      !plain(m.content) ||
      Object.keys(m).length !== 3
    )
      return;
    values.set(m.tool_call_id, m.content);
  }
  if (messages.length === calls.length && calls.every((call) => values.has(call.id))) return values;
}
// A bad value turns the chat lane off; it must never stop the job lane from starting.
function slots(value = '1') {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return 0;
  return Number(value);
}
function json(res: ServerResponse, body: object) {
  res
    .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    .end(JSON.stringify(body));
}

export function chatLane(options: Options) {
  const { env, engine, root } = options;
  const limit = {
    production: slots(env.CHAT_SLOTS_PRODUCTION),
    sandbox: slots(env.CHAT_SLOTS_SANDBOX),
  };
  const sessions = new Map<string, ReturnType<typeof create>>();
  let cleaning = 0;

  function create(id: string, caller: Caller, s: Open, opening: ServerResponse, reject: Reject) {
    const worker = options.create?.() ?? cliEngine(engine);
    const { dir, turn, deadline, tools } = s;
    const redactor = streamRedactor([...options.secrets, id]);
    let closed: 'done' | Failure | undefined;
    let ready = false,
      seq = 0,
      final = false;
    let stream: ServerResponse | undefined;
    let stopRelay: (() => void) | undefined;
    let setup: Promise<void>;
    let idle: NodeJS.Timeout,
      batch: NodeJS.Timeout,
      startup: NodeJS.Timeout,
      expiry: NodeJS.Timeout;
    let calls: Call[] = [],
      waiting: Call[] = [];
    let usage: { input_tokens: number; output_tokens: number } | undefined;
    let model = s.model,
      size = 0;

    function write(event: object) {
      if (stream && !stream.destroyed) stream.write(JSON.stringify(event) + '\n');
    }
    function terminal(
      event:
        | { type: 'tool_calls'; calls: Omit<Call, 'reply'>[] }
        | { type: 'error'; code: Failure }
        | { type: 'done'; text: string },
    ) {
      if (stream) chatMetrics(stream, s.model, event.type === 'error' ? event.code : undefined);
      const tail = redactor.push('', true);
      if (tail && event.type !== 'error') write({ type: 'delta', text: tail });
      write({ type: 'usage', model, ...(usage ?? { reported: false }) });
      write(event);
      stream?.end();
      stream = undefined;
      usage = undefined;
    }
    function finish(event: { type: 'error'; code: Failure } | { type: 'done'; text: string }) {
      if (closed) return;
      closed = event.type === 'error' ? event.code : 'done';
      sessions.delete(id);
      for (const timer of [idle, batch, startup, expiry]) clearTimeout(timer);
      if (event.type === 'error') {
        options.failure(event.code);
        worker.cancel();
        if (!ready && !opening.destroyed)
          reject(
            event.code === 'quota_exhausted' || event.code === 'signed_out'
              ? event.code
              : 'agy_failed',
          );
      }
      if (stream) terminal(event);
      for (const call of [...calls, ...waiting])
        call.reply({ text: 'Session closed', isError: true });
      cleaning++;
      void (async () => {
        try {
          await setup;
          stopRelay?.();
          await worker.close();
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      })()
        .catch(options.unhealthy)
        .finally(() => {
          cleaning--;
          if (!sessions.size && !cleaning) options.idle?.();
        });
    }
    const fail = (code: Failure = 'agy_failed') => finish({ type: 'error', code });
    const cancel = () => fail('cancelled');
    function resetIdle() {
      clearTimeout(idle);
      idle = setTimeout(() => fail('timeout'), 90_000).unref();
    }
    function deliverCalls() {
      if (!stream || closed) return;
      waiting = calls;
      calls = [];
      terminal({
        type: 'tool_calls',
        calls: waiting.map(({ id, name, arguments: args }) => ({ id, name, arguments: args })),
      });
      resetIdle();
    }
    // Neither stdio protocol has an end-of-parallel-calls frame. Coalesce
    // concurrent arrivals until quiet and retain late calls for the next pass.
    function scheduleBatch() {
      clearTimeout(batch);
      batch = setTimeout(deliverCalls, 25);
    }
    async function invoke(name: string, args: Body): Promise<Reply> {
      if (closed || !seq || final || !tools.some((t) => t.name === name) || !object(args)) {
        fail();
        return { text: 'Tool unavailable', isError: true };
      }
      if (calls.length + waiting.length >= 4)
        return { text: 'Tool call limit reached', isError: true };
      const data = JSON.stringify(redactor.scrub(args));
      return new Promise((reply) => {
        calls.push({ id: randomBytes(16).toString('hex'), name, arguments: data, reply });
        if (stream) scheduleBatch();
      });
    }
    function onEvent(event: EngineEvent) {
      if (closed) {
        // A final diagnostic may still be buffered when the generic failure closes the stream.
        if (
          closed === 'agy_failed' &&
          engine === 'codex' &&
          event.type === 'error' &&
          (event.code === 'quota_exhausted' || event.code === 'signed_out')
        ) {
          closed = event.code;
          options.failure(event.code);
        }
        return;
      }
      if (Date.now() >= deadline) return fail('timeout');
      if (event.type === 'error') return fail(event.code);
      // Neither CLI can list its effective tools before input (agy's init lists its global
      // registry; codex exec starts only with the prompt). Native tools are removed by the locked
      // configuration, and parseEvents ends the session on any tool use outside the relay.
      if (event.type === 'init') return;
      if (!stream) return fail();
      resetIdle();
      if (event.type === 'usage') {
        if (modelName(event.model)) model = redactor.scrub(event.model);
        usage = { input_tokens: event.input, output_tokens: event.output };
      } else if (event.type === 'delta') {
        if ((size += event.text.length) > 1024 * 1024) return fail('bad_output');
        const text = redactor.push(event.text, event.complete);
        if (stream) chatMetrics(stream, s.model, undefined, event.text.length);
        if (text) write({ type: 'delta', text });
      } else {
        if (calls.length || !event.text.trim() || event.text.length > 1024 * 1024)
          return fail('bad_output');
        chatMetrics(stream, s.model, undefined, event.text.length, true);
        finish({ type: 'done', text: redactor.scrub(event.text) });
      }
    }
    function start() {
      opening.once('close', () => {
        if (!opening.writableEnded) cancel();
      });
      startup = setTimeout(() => fail(), 10_000).unref();
      expiry = setTimeout(
        () => fail('timeout'),
        Math.min(deadline - Date.now(), 2147483647),
      ).unref();
      worker.onEvent(onEvent);
      setup = (async () => {
        await options.homeReady();
        if (closed) return;
        await mkdir(root, { recursive: true, mode: 0o710 });
        await mkdir(dir, { mode: 0o710 });
        await chmod(dir, 0o710);
        await writeFile(join(dir, 'tools.json'), JSON.stringify(tools), { mode: 0o640 });
        stopRelay = await listenRelay(dir, invoke, () => fail());
        if (closed) return;
        await worker.start(s);
        if (closed || ready) return;
        ready = true;
        clearTimeout(startup);
        resetIdle();
        json(opening, { session: id, engine, model });
      })().catch(() => fail());
    }
    function step(b: Body, res: ServerResponse, bad: Reject) {
      if (
        !ready ||
        stream ||
        b.seq !== seq + 1 ||
        !Array.isArray(b.messages) ||
        (b.final !== undefined && typeof b.final !== 'boolean')
      )
        return bad('bad_step');
      const messages = b.messages;
      const replies = seq ? results(messages, waiting) : undefined;
      if (seq ? !replies : !conversation(messages)) return bad('bad_step');
      seq++;
      stream = res;
      final = b.final === true;
      res.once('close', () => {
        if (!res.writableEnded) cancel();
      });
      res.writeHead(200, {
        'content-type': 'application/x-ndjson',
        'cache-control': 'no-store',
        'x-accel-buffering': 'no',
      });
      res.flushHeaders();
      resetIdle();
      if (Date.now() >= deadline) return fail('timeout');
      try {
        if (!replies) worker.send(messages, final);
        else {
          if (final && calls.length) return fail();
          for (const call of waiting) call.reply({ text: replies.get(call.id)!, final });
          waiting = [];
          if (calls.length) scheduleBatch();
        }
      } catch {
        fail();
      }
    }
    return { caller, turn, start, step, cancel };
  }

  function handle(action: string, caller: Caller, body: Body, res: ServerResponse, reject: Reject) {
    if (action === 'open') {
      if ((env.CHAT_ENABLED ?? '1') !== '1') return reject('agy_failed');
      if (!validOpen(body)) return reject('bad_request');
      chatMetrics(res, body.model ?? options.model ?? 'default');
      const reserve = reserveFor(body.reserve, options.floor);
      if (Buffer.byteLength(body.system) > 60 * 1024) return reject('input_too_large');
      if ([...sessions.values()].filter((s) => s.caller === caller).length >= limit[caller])
        return reject('busy');
      const denied = options.admit(reserve);
      if (denied) return reject(denied);
      const id = randomBytes(32).toString('hex');
      const dir = join(root, randomBytes(20).toString('hex'));
      const session = create(
        id,
        caller,
        { ...body, dir, model: body.model ?? options.model ?? 'default' },
        res,
        reject,
      );
      sessions.set(id, session);
      session.start();
      return;
    }
    if (typeof body.session !== 'string' || typeof body.turn !== 'string')
      return reject('bad_request');
    const session = sessions.get(body.session);
    if (!session && action === 'close') return json(res, { ok: true });
    if (!session || session.caller !== caller || session.turn !== body.turn)
      return reject('not_found');
    if (action === 'step') return session.step(body, res, reject);
    session.cancel();
    json(res, { ok: true });
  }
  return {
    handle,
    get active() {
      return sessions.size > 0 || cleaning > 0;
    },
    close() {
      for (const s of sessions.values()) s.cancel();
    },
  };
}
