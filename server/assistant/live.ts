// Live Assistant chat for in-house projects whose AI source is agy. It runs on agy, and on Codex until
// agy has passed the chat test or when Codex is on the fallback list. Implements the app side of
// docs/superpowers/specs/2026-12-21-assistant-chat-bridge-protocol.md.
import { randomUUID } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AgyConfig } from '../ai';
import { contextOf, guardConfig, AiUnavailable } from '../ai-dispatch';
import { checkReserve } from '../agy';
import { serviceCall } from '../service-attempt';
import { readQuota, reserveNow } from '../agy-quota';
import type { AgyReserve } from '../../shared/agy-quota-view';
import { assertUsageModel, recordAiUsage } from '../ai-cost';
import type { DB } from '../database';
import type { BridgeRoute } from '../funding';
import { HttpError } from '../validation';
import { estimateTokens, reserve, settle } from './budget';
import { holdback } from './holdback';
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
  call: ReturnType<typeof serviceCall>,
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
        ...call.headers,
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
  /**
   * Rechecks only the person's live access (session, View as, Assistant membership). Runs right
   * before each step is sent and before any provisional text is released; throws when it is gone.
   */
  access?: () => void;
  onEvent: (event: TurnEvent) => void;
}

/**
 * One live chat session per Assistant turn. `send` has the shape of the metered converse used by
 * the pass loop: the first call opens the session on the tested engine and sends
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

  function agyReserve(): AgyReserve {
    const row = db
      .prepare(
        "SELECT agy_reserve_weekly weekly,agy_reserve_5h fiveHour FROM project_ai_settings WHERE project_id=? AND source='agy'",
      )
      .get(projectId) as AgyReserve | undefined;
    if (!row) throw new AiUnavailable('settings_changed');
    return reserveNow(db, row);
  }

  async function open(
    request: ConverseRequest,
    call: ReturnType<typeof serviceCall>,
  ): Promise<Session> {
    const engines = testedEngines();
    for (const { engine, model, route } of engines) {
      check(request);
      const attempt = call.attempt(db, engine, 'assistant', 'chat_open');
      let reserveBody: { reserve: AgyReserve } | undefined;
      if (engine === 'agy') {
        // The same quota reserve the agy job route keeps (server/agy.ts runRoute): a reserved or
        // exhausted agy is an open refusal: Codex goes on if it may, or the turn ends.
        const reserve = agyReserve();
        try {
          checkReserve(readQuota(db), reserve);
        } catch (error) {
          attempt.finish(error instanceof AiUnavailable ? error.code : 'failed', model);
          continue;
        }
        reserveBody = { reserve };
      }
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
            ...reserveBody,
          },
          remaining(request),
          call,
          request.signal,
        );
        status = res.statusCode ?? 0;
        body = await readJson(res);
      } catch (error) {
        attempt.finish(
          request.signal?.aborted
            ? 'cancelled'
            : error instanceof AiFailure
              ? error.kind
              : 'unreachable',
          model,
        );
        if (request.signal?.aborted) throw new AiFailure('cancelled');
        if (error instanceof AiFailure && error.kind === 'timeout') throw error;
        // Nothing was sent to a model, so the next allowed engine may take the turn.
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
      attempt.finish(body.error, model);
    }
    throw liveUnavailable();
  }

  async function closeSession(target: Session) {
    try {
      const res = await post(
        target.route,
        '/imt/chat/close',
        { session: target.id, turn },
        3000,
        serviceCall(projectId),
      );
      res.resume();
    } catch {
      // The bridge also closes idle sessions after 90 s.
    }
  }
  function cancelSession(target: Session) {
    void post(
      target.route,
      '/imt/chat/cancel',
      { session: target.id, turn },
      3000,
      serviceCall(projectId),
    )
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
    call: ReturnType<typeof serviceCall>,
    diagnostics: { failure?: unknown },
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
    // Provisional text passes the shared holdback (NFKC, citations, JSON, secrets), and is only
    // released while the person still has access.
    let revoked: unknown = null;
    const forward = holdback((text) => {
      if (revoked || controller.signal.aborted) return;
      try {
        options.access?.();
      } catch (error) {
        revoked = error;
        return;
      }
      options.onEvent({ type: 'delta', text });
    });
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
        call,
        controller.signal,
      );
      if (res.statusCode !== 200) {
        const body = await readJson(res).catch(() => ({}) as Json);
        diagnostics.failure = body.error;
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
              if (stream) forward.push(event.text);
              if (revoked) {
                // Access was withdrawn: stop the engine and show nothing more.
                cancelSession(current);
                throw revoked;
              }
              break;
            case 'usage': {
              usageModel = typeof event.model === 'string' ? event.model : null;
              // The engine did not report usage: leave it unknown so the reservation stays
              // counted, never released as zero.
              if (
                event.reported === false ||
                (event.input_tokens === undefined && event.output_tokens === undefined)
              ) {
                usage = null;
                break;
              }
              const input = count(event.input_tokens);
              const output = count(event.output_tokens);
              if (input === null || output === null) throw new AiFailure('reply', true);
              usage = { input_tokens: input, output_tokens: output };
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
              diagnostics.failure = event.code;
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
      if (revoked) throw revoked;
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
    const call = serviceCall(projectId);
    let current: Session;
    try {
      current = session ?? (session = await open(request, call));
    } catch (error) {
      // No model work happened: release the reservation.
      settle(db, id, 0);
      throw error;
    }
    try {
      // Opening awaited the bridge: membership, View as or the session may have changed.
      options.access?.();
    } catch (error) {
      settle(db, id, 0);
      cancelSession(current);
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
    const attempt = call.attempt(db, current.engine, 'assistant', 'chat_step');
    const diagnostics: { failure?: unknown } = {};
    try {
      const result = await step(current, request, !prepare, call, diagnostics);
      attempt.finish('ok', current.model);
      usage = result.reply.usage;
      usageModel = result.usageModel;
      sent = request.messages.length;
      return result.reply;
    } catch (error) {
      attempt.finish(
        diagnostics.failure ?? (error instanceof AiFailure ? error.kind : 'failed'),
        current.model,
      );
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
