// Live Assistant chat on the subscription engines (agy first, then Codex) for in-house projects
// whose AI source is agy. Implements the app side of
// docs/superpowers/specs/2026-12-21-assistant-chat-bridge-protocol.md.
import { randomUUID } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AgyConfig } from '../ai';
import { contextOf, guardConfig, AiUnavailable } from '../ai-dispatch';
import { assertUsageModel, recordAiUsage } from '../ai-cost';
import type { DB } from '../database';
import type { BridgeRoute } from '../funding';
import { HttpError } from '../validation';
import { estimateTokens, reserve, settle } from './budget';
import { AiFailure, type ConverseReply, type ConverseRequest } from './converse';
import { testedEngines, type LiveEngine } from './settings';
import type { TurnEvent } from './turn';
import type { ToolCall } from './types';

export const AI_UNAVAILABLE = 'AI unavailable right now.';
const unavailableErrors = new WeakSet<object>();
/** Both engines refused, or the engine became unusable: never a paid key instead. */
export function liveUnavailable(): AiFailure {
  const error = new AiFailure('busy');
  error.message = AI_UNAVAILABLE;
  unavailableErrors.add(error);
  return error;
}
export function isLiveUnavailable(error: unknown) {
  return !!error && typeof error === 'object' && unavailableErrors.has(error);
}

const modelPattern = /^[a-z0-9][a-z0-9._-]{0,110}$/i;
const sessionPattern = /^[a-f0-9]{64}$/;
const maxJson = 64 * 1024;
const maxStream = 2 * 1024 * 1024;

type Json = Record<string, unknown>;
type Session = { id: string; route: BridgeRoute; engine: LiveEngine; model: string; turn: string };

function post(
  route: BridgeRoute,
  path: string,
  body: Json,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<IncomingMessage> {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AiFailure('cancelled'));
    // node:http never follows redirects; the origin is the private compose service only.
    const req = httpRequest(route.origin + path, {
      method: 'POST',
      signal,
      headers: {
        Authorization: 'Bearer ' + route.token,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    });
    const timer = setTimeout(
      () => req.destroy(new AiFailure('timeout', true)),
      Math.max(1, timeoutMs),
    );
    req.once('response', (res) => {
      clearTimeout(timer);
      resolve(res);
    });
    req.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    req.end(payload);
  });
}

async function readJson(res: IncomingMessage): Promise<Json> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > maxJson) {
      res.destroy();
      throw new AiUnavailable('unreachable');
    }
    chunks.push(chunk);
  }
  const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new AiUnavailable('unreachable');
  return body as Json;
}

/** Releases streamed text only up to the first citation-like or JSON-like marker. */
function holdback(emit: (text: string) => void) {
  let stopped = false;
  return (chunk: string) => {
    if (stopped || !chunk) return;
    const at = chunk.search(/[[{<]/);
    if (at >= 0) stopped = true;
    const text = at >= 0 ? chunk.slice(0, at) : chunk;
    if (text) emit(text);
  };
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

function parseCalls(value: unknown): ToolCall[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 4) return null;
  const calls: ToolCall[] = [];
  for (const call of value) {
    if (!call || typeof call !== 'object') return null;
    const { id, name, arguments: args } = call as Json;
    if (
      typeof id !== 'string' ||
      !id ||
      id.length > 200 ||
      typeof name !== 'string' ||
      !/^[a-z_][a-z0-9_]{0,63}$/i.test(name) ||
      typeof args !== 'string' ||
      args.length > 100_000
    )
      return null;
    calls.push({ id, name, arguments: args });
  }
  return calls;
}

function stepFailure(code: unknown): AiFailure {
  switch (code) {
    case 'timeout':
      return new AiFailure('timeout', true);
    case 'cancelled':
      return new AiFailure('cancelled', true);
    case 'quota_exhausted':
    case 'signed_out':
      return liveUnavailable();
    default:
      return new AiFailure('reply', true);
  }
}

export interface LiveTransportOptions {
  db: DB;
  /** The agy route config bound to the turn's dispatch identity (funding agy). */
  config: AgyConfig;
  projectId: number;
  actor: string;
  clock: () => number;
  /** Rechecks live access and readiness; returns the in-house monthly token cap. */
  beforeSend: () => { monthlyTokens: number };
  onEvent: (event: TurnEvent) => void;
}

/**
 * One live chat session per Assistant turn. `send` has the shape of the metered converse used by
 * the pass loop: the first call opens the session (agy, then Codex on any open refusal) and sends
 * step 1 with the conversation; later calls send only the tool results for the previous
 * tool_calls. A call without tools is the final pass. There is no engine switch after step 1.
 */
export function liveTransport(options: LiveTransportOptions) {
  const { db, config, projectId, actor, clock } = options;
  const turn = randomUUID();
  let session: Session | null = null;
  let seq = 0;
  let sent = 0;
  let pending: Set<string> | null = null;
  let closed = false;

  function check(request: ConverseRequest) {
    if (request.signal?.aborted) throw new AiFailure('cancelled');
    if (clock() >= request.deadline) throw new AiFailure('timeout');
    const ctx = contextOf(config);
    if (!ctx || ctx.funding !== 'agy' || ctx.projectId !== projectId)
      throw new AiUnavailable('not_allowed');
    guardConfig(config, projectId);
  }
  const remaining = (request: ConverseRequest) => request.deadline - clock();

  async function open(request: ConverseRequest): Promise<Session> {
    const engines = testedEngines();
    for (const { engine, model, route } of engines) {
      check(request);
      let body: Json;
      let status: number;
      try {
        const res = await post(
          route,
          '/imt/chat/open',
          {
            turn,
            model,
            system: request.system,
            tools: request.tools,
            max_tokens: Math.min(request.max_tokens, 4000),
            // Wall-clock epoch ms for the bridge, whatever clock the app runs on.
            deadline: Date.now() + remaining(request),
          },
          remaining(request),
          request.signal,
        );
        status = res.statusCode ?? 0;
        body = await readJson(res);
      } catch (error) {
        if (request.signal?.aborted) throw new AiFailure('cancelled');
        if (error instanceof AiFailure && error.kind === 'timeout') throw error;
        // Nothing was sent to a model yet, so the next engine may take the turn.
        continue;
      }
      const id = body.session;
      if (status === 200 && typeof id === 'string' && sessionPattern.test(id)) {
        const opened: Session = { id, route, engine, model, turn };
        if (
          body.engine === engine &&
          body.model === model &&
          !model.toLowerCase().includes(route.token.toLowerCase())
        )
          return opened;
        // A different engine or model than the one that passed the questions: refuse it.
        await closeSession(opened);
      }
    }
    throw liveUnavailable();
  }

  async function closeSession(target: Session) {
    try {
      const res = await post(target.route, '/imt/chat/close', { session: target.id, turn }, 3000);
      res.resume();
    } catch {
      // The bridge also closes idle sessions after 90 s.
    }
  }
  function cancelSession(target: Session) {
    void post(target.route, '/imt/chat/cancel', { session: target.id, turn }, 3000)
      .then((res) => res.resume())
      .catch(() => {});
  }

  function stepMessages(request: ConverseRequest) {
    if (seq === 0) {
      // History and the question as plain text; threads never store tool results.
      return request.messages.flatMap((message) =>
        message.role === 'tool' ? [] : [{ role: message.role, content: message.content }],
      );
    }
    const results = request.messages
      .slice(sent)
      .filter((message) => message.role === 'tool')
      .map((message) => ({
        role: 'tool' as const,
        tool_call_id: message.tool_call_id,
        content: message.content,
      }));
    const ids = new Set(results.map((result) => result.tool_call_id));
    if (
      !pending ||
      ids.size !== results.length ||
      ids.size !== pending.size ||
      [...ids].some((id) => !pending!.has(id))
    )
      throw new AiFailure('reply');
    return results;
  }

  async function step(
    current: Session,
    request: ConverseRequest,
    stream: boolean,
  ): Promise<{ reply: ConverseReply; usageModel: string | null }> {
    const messages = stepMessages(request);
    const final = !request.tools.length;
    seq++;
    const controller = new AbortController();
    const onAbort = () => {
      cancelSession(current);
      controller.abort(new AiFailure('cancelled', true));
    };
    request.signal?.addEventListener('abort', onAbort, { once: true });
    const deadline = setTimeout(
      () => {
        cancelSession(current);
        controller.abort(new AiFailure('timeout', true));
      },
      Math.max(1, remaining(request)),
    );
    const forward = holdback((text) => options.onEvent({ type: 'delta', text }));
    let usage: ConverseReply['usage'] = null;
    let usageModel: string | null = null;
    let text = '';
    try {
      const res = await post(
        current.route,
        '/imt/chat/step',
        {
          session: current.id,
          turn,
          seq,
          messages,
          ...(final && { final: true }),
        },
        remaining(request),
        controller.signal,
      );
      if (res.statusCode !== 200) {
        const body = await readJson(res).catch(() => ({}) as Json);
        throw stepFailure(body.error);
      }
      let buffer = '';
      let bytes = 0;
      const decoder = new TextDecoder('utf-8', { fatal: true });
      for await (const chunk of res as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        if (bytes > maxStream) throw new AiFailure('reply', true);
        buffer += decoder.decode(chunk, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          let event: Json;
          try {
            event = JSON.parse(line);
          } catch {
            throw new AiFailure('reply', true);
          }
          if (!event || typeof event !== 'object') throw new AiFailure('reply', true);
          switch (event.type) {
            case 'delta':
              if (typeof event.text !== 'string') throw new AiFailure('reply', true);
              text += event.text;
              if (stream) forward(event.text);
              break;
            case 'usage': {
              const input = count(event.input_tokens);
              const output = count(event.output_tokens);
              if (input === null || output === null) throw new AiFailure('reply', true);
              usage = { input_tokens: input, output_tokens: output };
              usageModel = typeof event.model === 'string' ? event.model : null;
              break;
            }
            case 'tool_calls': {
              const calls = parseCalls(event.calls);
              if (!calls || final) throw new AiFailure('reply', true);
              pending = new Set(calls.map((call) => call.id));
              return { reply: { content: text, tool_calls: calls, usage }, usageModel };
            }
            case 'done':
              if (typeof event.text !== 'string') throw new AiFailure('reply', true);
              pending = null;
              return { reply: { content: event.text, tool_calls: [], usage }, usageModel };
            case 'error':
              throw stepFailure(event.code);
            default:
              throw new AiFailure('reply', true);
          }
        }
      }
      // The stream ended without a terminal event: the model may have run.
      throw new AiFailure('network', true);
    } catch (error) {
      if (controller.signal.aborted && controller.signal.reason instanceof AiFailure)
        throw Object.assign(controller.signal.reason, { usage });
      if (error instanceof AiFailure) {
        error.usage ??= usage;
        throw error;
      }
      if (request.signal?.aborted) throw new AiFailure('cancelled', true, usage);
      throw new AiFailure('network', true, usage);
    } finally {
      clearTimeout(deadline);
      request.signal?.removeEventListener('abort', onAbort);
    }
  }

  function label(current: Session, reported: string | null) {
    const prefix = current.engine === 'agy' ? 'agy/' : 'agy/codex-';
    if (
      reported &&
      modelPattern.test(reported) &&
      !reported.toLowerCase().includes(current.route.token.toLowerCase())
    ) {
      try {
        assertUsageModel(db, prefix + reported, '', { allowAgy: true });
        return prefix + reported;
      } catch {
        // Fall back to the model the session opened with.
      }
    }
    return prefix + current.model;
  }

  async function send(
    _config: unknown,
    initial: ConverseRequest,
    prepare?: () => ConverseRequest,
  ): Promise<ConverseReply> {
    if (closed) throw new AiFailure('reply');
    // Admission first: live access, readiness and the cap; then the isolated input is prepared.
    const { request, id, now } = db
      .transaction(() => {
        const { monthlyTokens } = options.beforeSend();
        const request = prepare?.() ?? initial;
        check(request);
        const estimate = estimateTokens(
          JSON.stringify({
            system: request.system,
            tools: request.tools,
            messages: request.messages,
          }),
          Math.min(request.max_tokens, 4000),
        );
        const now = clock();
        // In-house chat counts against the workspace Assistant monthly token cap.
        const id = reserve(db, estimate, monthlyTokens, now, undefined, null);
        return { request, id, now };
      })
      .immediate();
    let current: Session;
    try {
      current = session ?? (session = await open(request));
    } catch (error) {
      // No model work happened: release the reservation.
      settle(db, id, 0);
      throw error;
    }
    if (seq === 0) options.onEvent({ type: 'ack', engine: current.engine });
    else if (
      !testedEngines().some((e) => e.engine === current.engine && e.model === current.model)
    ) {
      settle(db, id, 0);
      throw new HttpError(409, 'The assistant is not switched on yet.');
    }
    try {
      check(request);
    } catch (error) {
      settle(db, id, 0);
      throw error;
    }
    let usage: ConverseReply['usage'] = null;
    let usageModel: string | null = null;
    try {
      const result = await step(current, request, !prepare);
      usage = result.reply.usage;
      usageModel = result.usageModel;
      sent = request.messages.length;
      return result.reply;
    } catch (error) {
      if (error instanceof AiFailure) usage = error.usage;
      throw error;
    } finally {
      // Settle once. Without reported usage the reservation stays counted (ambiguous).
      settle(db, id, usage ? usage.input_tokens + usage.output_tokens : null);
      recordAiUsage(db, {
        projectId,
        funding: 'agy',
        actor,
        feature: 'other',
        task: 'assistant',
        provider: 'agy',
        model: label(current, usageModel),
        inputTokens: usage?.input_tokens,
        outputTokens: usage?.output_tokens,
        createdAt: new Date(now).toISOString(),
      });
    }
  }

  return {
    send,
    engine: () => session?.engine ?? null,
    async close() {
      closed = true;
      if (session) await closeSession(session);
    },
  };
}
export type LiveTransport = ReturnType<typeof liveTransport>;
