import { AiUnavailable, contextOf, dispatchRequestOptions, guardConfig } from '../ai-dispatch';
import { z } from 'zod';
import type { AiConfig } from '../ai';
import { assertSafeModel } from '../ai-model';
import { assertProviderBase } from '../ai-settings';
import { isEventStream, publicRequest, UnsentTimeout } from '../network';
import { HttpError } from '../validation';
import type { ChatMessage, ToolCall, ToolSpec } from './types';

export interface ConverseRequest {
  system: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  max_tokens: number;
  deadline: number;
  /** Set for the retry and subsequent calls after OpenAI refused tools with reasoning on. */
  reasoning_off?: boolean;
  /** Aborted when the person presses Stop or leaves; never serialised to the provider. */
  signal?: AbortSignal;
  /** Provisional content only. Tool arguments and reasoning stay on the server. */
  onDelta?: (text: string) => void;
}
export interface ConverseReply {
  content: string;
  tool_calls: ToolCall[];
  provider_data?: unknown;
  usage: { input_tokens: number; output_tokens: number } | null;
}
export type Converse = (config: AiConfig, request: ConverseRequest) => Promise<ConverseReply>;

const messages = {
  key: 'The AI provider did not accept the key.',
  credit: 'The AI provider has insufficient credit.',
  model: 'The selected AI model is unavailable.',
  busy: 'The AI provider is busy. Try again later.',
  timeout: 'The AI request timed out.',
  reply: 'The AI provider returned an incomplete or invalid reply.',
  network: 'Could not reach the AI provider.',
  cancelled: 'The answer was stopped.',
  tools:
    'The selected AI model cannot use Assistant tools. Choose another model for Assistant chat.',
};
export class AiFailure extends HttpError {
  /** OpenAI refused tools with reasoning on: metering may retry once with reasoning off. */
  public needsReasoningOff = false;
  constructor(
    public kind: keyof typeof messages,
    public charged = false,
    public usage: ConverseReply['usage'] = null,
  ) {
    super(502, messages[kind]);
  }
}

function wireMessage(message: ChatMessage) {
  if (message.role !== 'assistant') return message;
  const { role, content, tool_calls, provider_data } = message;
  if (!tool_calls.length) return { role, content };
  return {
    role,
    content,
    tool_calls: tool_calls.map(({ id, name, arguments: args }) => ({
      id,
      type: 'function',
      function: { name, arguments: args },
    })),
    reasoning_details: provider_data,
  };
}

// OpenAI's Chat Completions refuses tools on GPT-6 Luna unless reasoning is off, and its own tool
// examples switch it off for GPT-5.6. Other models may reject the field, so it is sent only here.
// Other OpenAI models that refuse tools with reasoning on get one retry with reasoning off.
const reasoningOff = /^gpt-(?:5\.[46]|6-luna)(?:-|$)/;
const toolsNeedReasoningOff = /function tools with reasoning_effort are not supported/i;
const reasoningOffRefused = /reasoning_effort.{0,40}does not support 'none'/i;
// Models OpenAI told us need reasoning off for tools, so later calls skip the refused attempt.
const learnedReasoningOff = new Set<string>();
const modelKey = (config: AiConfig) => new URL(config.base_url).origin + ' ' + config.model;

function isOpenAi(config: AiConfig) {
  return new URL(config.base_url).hostname === 'api.openai.com';
}

// Resolve the learned setting before reserving either budget, including on later turns.
export function effectiveRequest(config: AiConfig, request: ConverseRequest): ConverseRequest {
  return !request.reasoning_off && isOpenAi(config) && learnedReasoningOff.has(modelKey(config))
    ? { ...request, reasoning_off: true }
    : request;
}

export function requestBody(config: AiConfig, request: ConverseRequest): string {
  const openai = isOpenAi(config);
  return JSON.stringify({
    model: config.model,
    ...(request.onDelta && { stream: true, stream_options: { include_usage: true } }),
    messages: [{ role: 'system', content: request.system }, ...request.messages.map(wireMessage)],
    tools: request.tools.length
      ? request.tools.map((tool) => ({ type: 'function', function: tool }))
      : undefined,
    reasoning_effort:
      openai && (request.reasoning_off || reasoningOff.test(config.model)) ? 'none' : undefined,
    [openai ? 'max_completion_tokens' : 'max_tokens']: Math.min(request.max_tokens, 4000),
  });
}

const tokenCounts = z.object({
  prompt_tokens: z.int().nonnegative(),
  completion_tokens: z.int().nonnegative(),
});
const assistantMessage = z.object({
  content: z.string().nullish(),
  reasoning_details: z.unknown().optional(),
  tool_calls: z
    .array(
      z.object({
        id: z.string().min(1),
        type: z.literal('function'),
        function: z.object({ name: z.string().min(1), arguments: z.string() }),
      }),
    )
    .nullish(),
});

function failureKind(status: number, code: unknown): AiFailure['kind'] {
  if (status === 401 || status === 403) return 'key';
  if (status === 402 || code === 'insufficient_quota') return 'credit';
  if (status === 400 || status === 404 || status === 422) return 'model';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 429 || status >= 500) return 'busy';
  return 'network';
}

function parseBody(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    // Keep the HTTP failure kind even when the provider did not send JSON.
  }
}

function readUsage(value: unknown) {
  const counts = tokenCounts.safeParse(value);
  return counts.success
    ? { input_tokens: counts.data.prompt_tokens, output_tokens: counts.data.completion_tokens }
    : null;
}

function readReply(
  status: number,
  data: { usage?: unknown; error?: { code?: unknown }; choices?: unknown } | undefined,
): ConverseReply {
  const usage = readUsage(data?.usage);
  if (status < 200 || status >= 300 || data?.error) {
    const code = data?.error?.code;
    const kind = failureKind(status === 200 && typeof code === 'number' ? code : status, code);
    // A 4xx answer is a refusal before any work. After a server error, work may have been done.
    throw new AiFailure(
      kind,
      usage !== null || status === 408 || status >= 500 || status < 300,
      usage,
    );
  }
  // A successful generation may have cost tokens even if its reply cannot be used.
  const choice = Array.isArray(data?.choices) ? data.choices[0] : undefined;
  const parsed = assistantMessage.safeParse(choice?.message);
  // In particular, 'length' can leave valid-looking text or tool calls cut short.
  if (
    !parsed.success ||
    (choice.finish_reason !== undefined && !['stop', 'tool_calls'].includes(choice.finish_reason))
  )
    throw new AiFailure('reply', true, usage);
  const content = parsed.data.content ?? '';
  const tool_calls = (parsed.data.tool_calls ?? []).map(({ id, function: fn }) => ({ id, ...fn }));
  if (!tool_calls.length && (!content.trim() || choice.finish_reason === 'tool_calls'))
    throw new AiFailure('reply', true, usage);
  return {
    content,
    tool_calls,
    ...(tool_calls.length && parsed.data.reasoning_details !== undefined
      ? { provider_data: parsed.data.reasoning_details }
      : {}),
    usage,
  };
}

const callFragment = z.object({
  index: z.int().nonnegative(),
  id: z.string().nullish(),
  type: z.literal('function').nullish(),
  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
});
const streamChunk = z.object({
  choices: z
    .array(
      z.object({
        index: z.literal(0).optional(),
        delta: z.object({
          content: z.string().nullish(),
          reasoning_details: z.array(z.unknown()).nullish(),
          tool_calls: z.array(callFragment).nullish(),
        }),
        finish_reason: z.string().nullish(),
      }),
    )
    .max(1),
});

function replyStream(onDelta: (text: string) => void, signal?: AbortSignal) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let afterCR = false;
  let lines: string[] = [];
  let done = false;
  let content = '';
  let usage: unknown;
  let finish_reason: string | undefined;
  let reasoning_details: unknown[] | undefined;
  const calls = new Map<
    number,
    {
      id?: string;
      type?: string;
      function: { name?: string; arguments?: string };
    }
  >();
  const invalid = () => new AiFailure('reply', true, readUsage(usage));

  function event(payload: string) {
    if (done) throw invalid();
    if (payload.trim() === '[DONE]') {
      done = true;
      return;
    }
    const data = parseBody(payload);
    if (data?.usage != null) usage = data.usage;
    if (data?.error) return readReply(200, { error: data.error, usage });
    const parsed = streamChunk.safeParse(data);
    if (!parsed.success) throw invalid();
    const choice = parsed.data.choices[0];
    if (!choice) return; // The usage event has no choices.
    if (finish_reason !== undefined) throw invalid();
    finish_reason = choice.finish_reason ?? undefined;
    const { delta } = choice;
    if (delta.reasoning_details) (reasoning_details ??= []).push(...delta.reasoning_details);
    for (const part of delta.tool_calls ?? []) {
      const call = calls.get(part.index) ?? { function: {} };
      if (part.id != null) {
        if (call.id !== undefined && call.id !== part.id) throw invalid();
        call.id = part.id;
      }
      if (part.type) call.type = part.type;
      const fn = part.function;
      if (fn?.name != null) call.function.name = (call.function.name ?? '') + fn.name;
      if (fn?.arguments != null)
        call.function.arguments = (call.function.arguments ?? '') + fn.arguments;
      calls.set(part.index, call);
    }
    if (delta.content) {
      content += delta.content;
      onDelta(delta.content);
      signal?.throwIfAborted();
    }
  }

  // A network read can split a UTF-8 character, a CRLF, or any part of an SSE event.
  function push(chunk?: Buffer) {
    if (signal?.aborted) throw new AiFailure('cancelled', true, readUsage(usage));
    let text;
    try {
      text = decoder.decode(chunk, { stream: chunk !== undefined });
    } catch {
      throw invalid();
    }
    if (!text) return;
    if (afterCR && text.startsWith('\n')) text = text.slice(1);
    afterCR = text.endsWith('\r');
    const parts = text.split(/\r\n?|\n/);
    parts[0] = pending + parts[0];
    pending = parts.pop()!;
    for (const line of parts) {
      if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''));
      else if (!line && lines.length) {
        event(lines.join('\n'));
        lines = [];
      }
    }
  }

  function finish(status: number) {
    push();
    if (!done || lines.length || pending.trim()) throw invalid();
    const tool_calls = Array.from({ length: calls.size }, (_, i) => calls.get(i));
    const message = { content, tool_calls, reasoning_details };
    return readReply(status, { choices: [{ message, finish_reason }], usage });
  }
  return { push, finish };
}

export function createConverse(send: typeof publicRequest = publicRequest): Converse {
  return async (config, request) => {
    assertSafeModel(config.model, config.api_key);
    if (!config.api_key) throw new AiFailure('key');
    if (config.provider !== 'openai_compatible') throw new AiFailure('model');
    if (request.deadline <= Date.now()) throw new AiFailure('timeout');
    request = effectiveRequest(config, request);
    const stream = request.onDelta && replyStream(request.onDelta, request.signal);
    const response = await post(send, config, request, stream?.push);
    if (response.status === 400 && isOpenAi(config) && request.tools.length > 0) {
      const message = errorMessage(response.text);
      if (request.reasoning_off && reasoningOffRefused.test(message)) {
        const failure = toolFailure(response.text);
        throw failure;
      }
      if (
        !request.reasoning_off &&
        !reasoningOff.test(config.model) &&
        toolsNeedReasoningOff.test(message)
      ) {
        // Metering decides whether to retry, so the retry passes its live checks and budget.
        const failure = refusal(response.text);
        failure.needsReasoningOff = true;
        learnedReasoningOff.add(modelKey(config));
        throw failure;
      }
    }
    if (stream && isEventStream(response.status, response.contentType)) {
      if (response.text) stream.push(Buffer.from(response.text));
      return stream.finish(response.status);
    }
    return readReply(response.status, parseBody(response.text));
  };
}

function refusal(text: string): AiFailure {
  try {
    readReply(400, parseBody(text));
  } catch (error) {
    if (error instanceof AiFailure) return error;
  }
  return new AiFailure('model');
}

function toolFailure(text: string): AiFailure {
  const { usage, charged } = refusal(text);
  return new AiFailure('tools', charged, usage);
}

function errorMessage(text: string): string {
  try {
    const message = JSON.parse(text)?.error?.message;
    return typeof message === 'string' ? message : '';
  } catch {
    return '';
  }
}

async function post(
  send: typeof publicRequest,
  config: AiConfig,
  request: ConverseRequest,
  onEventStreamChunk?: (chunk: Buffer) => void,
) {
  let response;
  guardConfig(config);
  try {
    response = await send(assertProviderBase(config.base_url) + '/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + config.api_key,
        'Content-Type': 'application/json',
      },
      body: requestBody(config, request),
      followRedirects: false,
      ...dispatchRequestOptions(contextOf(config), request.deadline),
      timeout: 60_000,
      ...(onEventStreamChunk && { onEventStreamChunk }),
      ...(request.signal ? { signal: request.signal } : {}),
    });
  } catch (error) {
    if (error instanceof AiUnavailable || error instanceof AiFailure) throw error;
    if (request.signal?.aborted)
      throw new AiFailure('cancelled', !(error instanceof UnsentTimeout));
    const timedOut =
      (error instanceof HttpError && error.status === 504) ||
      (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) ||
      (error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT';
    // Unless the request certainly never left, the provider may have done and charged the work.
    const neverSent =
      error instanceof UnsentTimeout ||
      (error instanceof HttpError && error.status === 400) ||
      ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'].includes(
        (error as NodeJS.ErrnoException)?.code ?? '',
      );
    throw new AiFailure(timedOut ? 'timeout' : 'network', !neverSent);
  }
  return response;
}
