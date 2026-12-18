import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { test } from 'node:test';
import { inspect } from 'node:util';
import type { AiConfig } from '../server/ai';
import {
  AiFailure,
  createConverse,
  effectiveRequest,
  requestBody,
  type ConverseRequest,
} from '../server/assistant/converse';
import { publicRequest } from '../server/network';
import { HttpError } from '../server/validation';

const config: AiConfig = {
  provider: 'openai_compatible',
  preset: 'openrouter',
  model: 'example-model',
  base_url: 'https://openrouter.ai/api/v1',
  api_key: 'private-key-marker',
  source: 'database',
};
const tool = { name: 'get_my_day', description: 'Read my day', parameters: { type: 'object' } };
function request(): ConverseRequest {
  return {
    system: 'Use tools for facts.',
    messages: [{ role: 'user', content: 'private-prompt-marker' }],
    tools: [tool],
    max_tokens: 4000,
    deadline: Date.now() + 60_000,
  };
}
function response(body: unknown, status = 200) {
  return {
    status,
    url: config.base_url + '/chat/completions',
    contentType: 'application/json',
    text: typeof body === 'string' ? body : JSON.stringify(body),
  };
}
const usage = { prompt_tokens: 42, completion_tokens: 12 };
const tokens = { input_tokens: 42, output_tokens: 12 };
const calls = [
  { id: 'a', name: tool.name, arguments: '{}' },
  { id: 'b', name: 'get_company', arguments: '{"company_id":7}' },
];
const tool_calls = calls.map(({ id, name, arguments: args }) => ({
  id,
  type: 'function',
  function: { name, arguments: args },
}));

test('OpenAI and compatible hosts get the exact estimated body, with the limit for that address', async () => {
  assert.equal(
    JSON.parse(requestBody(config, { ...request(), max_tokens: 5000 })).max_tokens,
    4000,
  );
  for (const base_url of ['https://api.openai.com/v1/', config.base_url]) {
    const target = { ...config, base_url, preset: 'custom' as const };
    const input = request();
    const send = async (...args: Parameters<typeof publicRequest>) => {
      const [url, options] = args;
      assert.equal(url, base_url.replace(/\/$/, '') + '/chat/completions');
      assert.equal(options?.method, 'POST');
      assert.equal(options?.followRedirects, false);
      assert.equal(options?.deadline, input.deadline);
      assert.equal(options?.headers?.Authorization, 'Bearer ' + config.api_key);
      assert.equal(options?.headers?.['Content-Type'], 'application/json');
      assert.equal(options?.body, requestBody(target, input));
      assert.deepEqual(JSON.parse(options.body!), {
        model: config.model,
        messages: [{ role: 'system', content: input.system }, ...input.messages],
        tools: [{ type: 'function', function: tool }],
        ...(base_url === config.base_url ? { max_tokens: 4000 } : { max_completion_tokens: 4000 }),
      });
      return response({
        choices: [{ finish_reason: 'stop', message: { content: 'Done' } }],
        usage,
      });
    };
    assert.deepEqual(await createConverse(send)(target, input), {
      content: 'Done',
      tool_calls: [],
      usage: tokens,
    });
  }
});

test('several tool calls round trip with their IDs and reasoning_details only on the assistant message', async () => {
  const reasoning_details = [{ type: 'reasoning.encrypted', data: 'opaque' }];
  const message = { content: null, tool_calls, reasoning_details, reasoning: 'not echoed' };
  const converse = createConverse(async () =>
    response({ choices: [{ finish_reason: 'tool_calls', message }] }),
  );
  const input = request();
  const reply = await converse(config, input);
  assert.equal(reply.content, '');
  assert.deepEqual(reply.tool_calls, calls);
  assert.equal(reply.usage, null);
  const results = calls.map(({ id }) => ({
    role: 'tool' as const,
    tool_call_id: id,
    content: '{}',
  }));
  input.messages.push({ role: 'assistant', ...reply }, ...results);
  input.tools = [];
  const body = JSON.parse(requestBody(config, input));
  assert.equal(body.tools, undefined);
  assert.deepEqual(body.messages.slice(2), [
    { role: 'assistant', content: '', tool_calls, reasoning_details },
    ...results,
  ]);
});

test('provider errors have fixed kinds and messages, never retry or expose the key or prompt', async (t) => {
  const logs = (['log', 'warn', 'error', 'info', 'debug'] as const).map((method) =>
    t.mock.method(console, method, () => {}),
  );
  const secret = config.api_key + ' ' + request().messages[0].content;
  const messages = new Map<string, string>();
  for (const [status, kind] of [
    [401, 'key'],
    [403, 'key'],
    [402, 'credit'],
    [404, 'model'],
    [429, 'busy'],
    [503, 'busy'],
    [504, 'timeout'],
    [0, 'network'],
  ] as const) {
    let sent = 0;
    const converse = createConverse(async () => {
      sent++;
      if (!status) throw new Error(secret);
      return response({ error: { message: secret + status } }, status);
    });
    await assert.rejects(converse(config, request()), (error) => {
      assert.ok(error instanceof AiFailure && error instanceof HttpError);
      assert.equal(error.status, 502);
      assert.equal(error.kind, kind);
      assert.equal(error.usage, null);
      assert.doesNotMatch(inspect(error, { showHidden: true }), /private-key|private-prompt/);
      if (messages.has(kind)) assert.equal(error.message, messages.get(kind));
      messages.set(kind, error.message);
      return true;
    });
    assert.equal(sent, 1);
  }
  for (const log of logs) assert.equal(log.mock.callCount(), 0);
});

test('unsafe addresses, missing credentials and expired requests fail before sending', async () => {
  let sent = 0;
  const converse = createConverse(async () => {
    sent++;
    throw new Error();
  });
  for (const base_url of ['http://api.example', 'https://127.0.0.1', 'https://api.example/?x=1']) {
    await assert.rejects(converse({ ...config, base_url }, request()), AiFailure);
  }
  await assert.rejects(converse({ ...config, api_key: '' }, request()), { kind: 'key' });
  await assert.rejects(converse(config, { ...request(), deadline: Date.now() - 1 }), {
    kind: 'timeout',
    charged: false,
  });
  assert.equal(sent, 0);
});

test('cut-off text and tool calls are charged reply failures even without reported usage', async () => {
  for (const message of [{ content: 'partial' }, { content: null, tool_calls }]) {
    for (const reported of [usage, undefined]) {
      const converse = createConverse(async () =>
        response({ choices: [{ finish_reason: 'length', message }], usage: reported }),
      );
      await assert.rejects(converse(config, request()), {
        kind: 'reply',
        charged: true,
        usage: reported ? tokens : null,
      });
    }
  }
});

test('broken replies fail as a whole and usage survives even an HTTP error', async () => {
  for (const body of [
    'bad JSON',
    { choices: [] },
    { choices: [{ finish_reason: 'error', message: { content: 'partial', tool_calls } }] },
    { choices: [{ message: { content: ' ' } }] },
    { choices: [{ message: { content: 'text', tool_calls: [...tool_calls, { id: 'c' }] } }] },
  ]) {
    await assert.rejects(createConverse(async () => response(body))(config, request()), {
      kind: 'reply',
    });
  }
  const converse = createConverse(async () => response({ error: {}, usage }, 429));
  await assert.rejects(converse(config, request()), { kind: 'busy', charged: true, usage: tokens });
});

test('only a clear refusal or a request that never left is free', async () => {
  const failing = (error: unknown) =>
    createConverse(async () => {
      throw error;
    })(config, request());
  for (const status of [400, 401, 402, 403, 404, 429])
    await assert.rejects(createConverse(async () => response({}, status))(config, request()), {
      charged: false,
    });
  for (const status of [408, 500, 503, 504])
    await assert.rejects(createConverse(async () => response({}, status))(config, request()), {
      charged: true,
      usage: null,
    });
  for (const code of ['ENOTFOUND', 'ECONNREFUSED'])
    await assert.rejects(failing(Object.assign(new Error(), { code })), { charged: false });
  await assert.rejects(failing(Object.assign(new Error(), { code: 'ECONNRESET' })), {
    kind: 'network',
    charged: true,
  });
  await assert.rejects(failing(new DOMException('late', 'TimeoutError')), {
    kind: 'timeout',
    charged: true,
  });
});

test('a slow DNS lookup stops at the absolute deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const lookup = t.mock.method(dns, 'lookup', () => new Promise<never>(() => {}));
  const pending = publicRequest('https://api.example', { deadline: Date.now() + 35 });
  assert.equal(lookup.mock.callCount(), 1);
  t.mock.timers.tick(35);
  await assert.rejects(Promise.race([pending, new Promise((resolve) => setImmediate(resolve))]), {
    status: 504,
  });
});

test('DNS timeouts and deadlines before sending are free, later timeouts stay charged', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const lookup = t.mock.method(dns, 'lookup', () => new Promise<never>(() => {}));
  const pending = createConverse()(config, { ...request(), deadline: 1035 });
  t.mock.timers.tick(35);
  await assert.rejects(pending, { kind: 'timeout', charged: false });
  const delayed = createConverse((url, options) => publicRequest(url, { ...options, deadline: Date.now() }));
  await assert.rejects(delayed(config, request()), { kind: 'timeout', charged: false });
  assert.equal(lookup.mock.callCount(), 1);
  const connected = createConverse(async () => { throw new HttpError(504, 'Timed out'); });
  await assert.rejects(connected(config, request()), { kind: 'timeout', charged: true });
});

test('a TCP connection timeout before sending is free', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  t.mock.method(https, 'request', () => {
    const req = new EventEmitter();
    return Object.assign(req, {
      end: () => req.emit('socket', Object.assign(new EventEmitter(), { connecting: true })),
      destroy: (error: Error) => req.emit('error', error),
    });
  });
  const converse = createConverse((url, options) => publicRequest(url, { ...options, connectTimeout: 1 }));
  await assert.rejects(converse(config, request()), { kind: 'timeout', charged: false });
});

test('a socket timeout is free only before connect', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  for (const connected of [false, true]) {
    const fake = t.mock.method(https, 'request', () => {
      const req = new EventEmitter();
      return Object.assign(req, {
        end() {
          const socket = Object.assign(new EventEmitter(), { connecting: true });
          req.emit('socket', socket);
          if (connected) socket.emit('connect');
          socket.emit('close');
          req.emit('error', Object.assign(new Error(), { code: 'ETIMEDOUT' }));
        },
      });
    });
    await assert.rejects(createConverse()(config, request()), { kind: 'timeout', charged: connected });
    fake.mock.restore();
  }
});

test('reasoning is switched off only for the OpenAI models whose tools need it', () => {
  const effort = (base_url: string, model: string) =>
    JSON.parse(
      requestBody(
        { provider: 'openai_compatible', preset: 'custom', base_url, model, api_key: 'k', source: 'database' },
        { system: '', messages: [], tools: [], max_tokens: 10, deadline: 0 },
      ),
    ).reasoning_effort;
  const openai = 'https://api.openai.com/v1';
  for (const model of ['gpt-6-luna', 'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.4-mini'])
    assert.equal(effort(openai, model), 'none', model);
  for (const model of ['gpt-4.1-mini', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-lunar'])
    assert.equal(effort(openai, model), undefined, model);
  assert.equal(effort('https://model.example/v1', 'gpt-6-luna'), undefined);
});

test('OpenAI tool refusals with reasoning on ask metering for one retry; reasoning-off refusals keep usage', async () => {
  const openai = { ...config, base_url: 'https://api.openai.com/v1', preset: 'custom' as const };
  const needsOff = {
    error: {
      message:
        'Function tools with reasoning_effort are not supported for gpt-6-sol in /v1/chat/completions.',
    },
  };
  const bodies: Record<string, unknown>[] = [];
  const converse = createConverse(async (_url, options) => {
    bodies.push(JSON.parse(options!.body!));
    return response(needsOff, 400);
  });
  await assert.rejects(converse({ ...openai, model: 'gpt-6-sol' }, request()), (error) => {
    assert.ok(error instanceof AiFailure);
    assert.equal(error.needsReasoningOff, true);
    assert.equal(error.charged, false);
    assert.equal(error.usage, null);
    return true;
  });
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].reasoning_effort, undefined);

  // The metered retry sends reasoning off; a model that refuses that too gets a clear message,
  // and any usage the provider reported is kept.
  const sent: Record<string, unknown>[] = [];
  const refused = createConverse(async (_url, options) => {
    sent.push(JSON.parse(options!.body!));
    return response(
      {
        error: { message: "Unsupported value: 'reasoning_effort' does not support 'none' with this model." },
        usage,
      },
      400,
    );
  });
  await assert.rejects(
    refused({ ...openai, model: 'gpt-6.1-sol' }, { ...request(), reasoning_off: true }),
    (error) => {
      assert.ok(error instanceof AiFailure);
      assert.equal(error.kind, 'tools');
      assert.equal(error.needsReasoningOff, false);
      assert.deepEqual(error.usage, tokens);
      assert.match(error.message, /cannot use Assistant tools/);
      return true;
    },
  );
  assert.equal(sent[0].reasoning_effort, 'none');

  // Other 400s, other hosts and requests without tools are ordinary model failures.
  for (const [target, input, body] of [
    [openai, request(), { error: { message: 'Bad request' } }],
    [config, request(), needsOff],
    [openai, { ...request(), tools: [] as ConverseRequest['tools'] }, needsOff],
  ] as const) {
    const once = createConverse(async () => response(body, 400));
    await assert.rejects(once({ ...target, model: 'gpt-6-sol' }, input), (error) => {
      assert.ok(error instanceof AiFailure);
      assert.equal(error.kind, 'model');
      assert.equal(error.needsReasoningOff, false);
      return true;
    });
  }
});

test('after one reasoning refusal the model is sent with reasoning off directly', async () => {
  const openai = { ...config, base_url: 'https://api.openai.com/v1', preset: 'custom' as const };
  const model = 'gpt-6-learned-example';
  const target = { ...openai, model };
  const input = request();
  const sent: string[] = [];
  const converse = createConverse(async (_url, options) => {
    sent.push(options!.body!);
    const body = JSON.parse(options!.body!);
    return body.reasoning_effort === 'none'
      ? response({ choices: [{ finish_reason: 'stop', message: { content: 'Done' } }], usage })
      : response(
          { error: { message: `Function tools with reasoning_effort are not supported for ${model}.` } },
          400,
        );
  });
  await assert.rejects(converse(target, input), { needsReasoningOff: true });
  const estimated = requestBody(target, effectiveRequest(target, input));
  assert.equal((await converse(target, input)).content, 'Done');
  assert.equal(sent[1], estimated);
  assert.equal(input.reasoning_off, undefined);
  assert.equal(effectiveRequest({ ...config, model }, input).reasoning_off, undefined);
  assert.deepEqual(
    sent.map((body) => JSON.parse(body).reasoning_effort),
    [undefined, 'none'],
  );
});
