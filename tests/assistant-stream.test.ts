import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { AiConfig } from '../server/ai';
import {
  AiFailure,
  createConverse,
  effectiveRequest,
  requestBody,
  type ConverseRequest,
} from '../server/assistant/converse';
import { holdback } from '../server/assistant/holdback';
import { configKey, saveAssistantSettings } from '../server/assistant/settings';
import { createTurns, type TurnEvent } from '../server/assistant/turn';
import { openDatabase } from '../server/database';
import { UnsentTimeout } from '../server/network';

const config: AiConfig = {
  provider: 'openai_compatible',
  preset: 'openrouter',
  model: 'example-stream',
  base_url: 'https://openrouter.ai/api/v1',
  api_key: 'private-key-marker',
  source: 'environment',
};
function input(onDelta: (text: string) => void = () => {}): ConverseRequest {
  return {
    system: 'Use tools',
    messages: [],
    tools: [{ name: 'get_my_day', description: 'Read', parameters: { type: 'object' } }],
    max_tokens: 4000,
    deadline: Date.now() + 60_000,
    onDelta,
  };
}

const frame = (data: unknown) => 'data: ' + JSON.stringify(data) + '\r\n\r\n';
const choice = (delta: object, finish_reason: string | null = null) =>
  frame({ choices: [{ index: 0, delta, finish_reason }] });
const usage = { prompt_tokens: 12, completion_tokens: 7 };
const tokens = { input_tokens: 12, output_tokens: 7 };
const done = 'data: [DONE]\r\n\r\n';
const end = frame({ choices: [], usage }) + done;
const response = (text = '', status = 200) => ({
  status,
  text,
  url: config.base_url,
  contentType: text ? 'application/json' : 'text/event-stream',
});

test('pinned POST streams UTF-8 before EOF, combines indexed calls and reads usage last', async (t) => {
  const seen: string[] = [];
  const request = input((text) => seen.push(text));
  const details = [{ type: 'reasoning.encrypted', data: 'opaque' }];
  const first = ': keep-alive\r\n\r\n' + choice({ role: 'assistant', content: 'Café ' });
  const last =
    choice({
      content: 'day',
      reasoning_details: details,
      tool_calls: [
        {
          index: 1,
          id: 'b',
          type: 'function',
          function: { name: 'get_company', arguments: '{"id":' },
        },
        { index: 0, id: 'a', type: 'function', function: { name: 'get_my_day', arguments: '{' } },
      ],
    }) +
    choice(
      {
        tool_calls: [
          { index: 0, function: { arguments: '}' } },
          { index: 1, function: { arguments: '3}' } },
        ],
      },
      'tool_calls',
    ) +
    end;
  let beforeEnd: string[] = [];
  async function* body() {
    for (const byte of Buffer.from(first)) yield Buffer.from([byte]);
    // Readable.from prefetches one item. Let the consumer process that last newline.
    await new Promise<void>((resolve) => setImmediate(resolve));
    beforeEnd = [...seen];
    yield Buffer.from(last);
  }
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  let posted = '';
  t.mock.method(https, 'request', (_url: URL, _options: object, receive: (res: Readable) => void) =>
    Object.assign(new EventEmitter(), {
      end(data: string) {
        posted = data;
        receive(
          Object.assign(Readable.from(body()), {
            statusCode: 200,
            headers: { 'content-type': 'text/event-stream; charset=utf-8' },
          }),
        );
      },
    }),
  );
  const reply = await createConverse()(config, request);
  assert.equal(posted, requestBody(config, request));
  assert.equal(JSON.parse(posted).stream, true);
  assert.deepEqual(JSON.parse(posted).stream_options, { include_usage: true });
  assert.doesNotMatch(posted, /onDelta|signal/);
  assert.deepEqual(beforeEnd, ['Café ']);
  assert.deepEqual(seen, ['Café ', 'day']);
  assert.deepEqual(reply, {
    content: 'Café day',
    tool_calls: [
      { id: 'a', name: 'get_my_day', arguments: '{}' },
      { id: 'b', name: 'get_company', arguments: '{"id":3}' },
    ],
    provider_data: details,
    usage: tokens,
  });
});

test('aborting during a read suppresses subsequent events and charges the attempted request', async () => {
  const controller = new AbortController();
  const seen: string[] = [];
  const request = input((text) => {
    seen.push(text);
    controller.abort();
  });
  request.signal = controller.signal;
  const converse = createConverse(async (_url, options) => {
    assert.equal(options?.signal, controller.signal);
    assert.equal(options.followRedirects, false);
    assert.equal(options.deadline, request.deadline);
    options.onEventStreamChunk!(
      Buffer.from(choice({ content: 'first' }) + choice({ content: 'second' }) + end),
    );
    return response();
  });
  await assert.rejects(converse(config, request), { kind: 'cancelled', charged: true });
  assert.deepEqual(seen, ['first']);
});

test('malformed, incomplete and cut-off streams fail closed and preserve reported usage', async () => {
  for (const [body, reported] of [
    ['data: not-json\n\n' + done, null],
    [choice({ content: 7 }) + done, null],
    [choice({ content: 'cut off' }), null],
    [choice({ content: 'partial' }, 'length') + end, tokens],
    [choice({ tool_calls: [{ index: 0, id: 'a' }] }, 'tool_calls') + end, tokens],
    [choice({ content: 'answer' }, 'tool_calls') + end, tokens],
    [frame({ choices: [], usage }) + 'data: broken\n\n', tokens],
  ] as const) {
    const converse = createConverse(async (_url, options) => {
      options!.onEventStreamChunk!(Buffer.from(body));
      return response();
    });
    await assert.rejects(converse(config, input()), (e) => {
      assert.ok(e instanceof AiFailure);
      assert.equal(e.kind, 'reply');
      assert.equal(e.charged, true);
      assert.deepEqual(e.usage, reported);
      return true;
    });
  }
});

test('streaming keeps refusal, retry, unsent timeout and in-stream error mappings', async () => {
  const openai = { ...config, base_url: 'https://api.openai.com/v1' };
  const refusal = { error: { message: 'Function tools with reasoning_effort are not supported' } };
  const refused = createConverse(async () => response(JSON.stringify(refusal), 400));
  await assert.rejects(refused(openai, input()), { needsReasoningOff: true, charged: false });
  const retry = effectiveRequest(openai, input());
  const wire = JSON.parse(requestBody(openai, retry));
  assert.equal(wire.reasoning_effort, 'none');
  assert.equal(wire.stream, true);
  const streamed = createConverse(async () => ({
    ...response(),
    text: choice({ content: 'Done.' }, 'stop') + end,
  }));
  assert.deepEqual(await streamed(openai, retry), {
    content: 'Done.',
    tool_calls: [],
    usage: tokens,
  });
  const unsent = createConverse(async () => {
    throw new UnsentTimeout('late');
  });
  await assert.rejects(unsent(config, input()), { kind: 'timeout', charged: false });
  const busy = createConverse(async (_url, options) => {
    options!.onEventStreamChunk!(Buffer.from(frame({ error: { code: 429 }, usage })));
    return response();
  });
  await assert.rejects(busy(config, input()), { kind: 'busy', charged: true, usage: tokens });
});

test('holdback releases safe words early, preserves ordinary brackets and withholds split markers', () => {
  for (const marker of [
    '[Answer #123]',
    '［ **An\u200bswer**  ＃ ７］',
    '{"key":1}',
    '[  {"a":1}]',
    '[true]',
    'sk-proj-' + 'x'.repeat(40),
    'ya29.private',
    '1//0' + 'a'.repeat(20),
    'eyJabcdefghij.abcdefghij.abcdefghij',
    'Bearer abc',
    'api key: abc',
    'gsk_abc',
    'a'.repeat(26),
    '[Answer' + ' '.repeat(201) + '#1]',
  ]) {
    let shown = '';
    const filter = holdback((text) => (shown += text));
    filter.push('See [details] here. ');
    assert.equal(shown, 'See [details] here. ');
    for (const char of marker) filter.push(char);
    filter.push(' and more text ');
    filter.finish();
    assert.equal(shown, 'See [details] here. ', marker);
  }
});

test('live chat resets a tool pass, starts a fresh filter and saves only the validated answer', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-stream-'));
  const { db } = openDatabase(dir);
  process.env.IMT_ASSISTANT_CHAT = '1';
  process.env.IMT_ASSISTANT_TESTED = configKey(config);
  t.after(() => {
    delete process.env.IMT_ASSISTANT_CHAT;
    delete process.env.IMT_ASSISTANT_TESTED;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`
    INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
      VALUES(1,'member','Member','admin','unused',1,datetime('now'));
    INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'Project','now','now');
  `);
  db.prepare(
    'INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,1,?,?)',
  ).run('session', 'unused', Date.now() + 60_000);
  saveAssistantSettings(db, { enabled: true, monthly_tokens: 5000000, revision: 1 }, 'Manager');
  const passes = [
    choice({ content: 'Checking now. ' }) +
      choice(
        {
          tool_calls: [
            {
              index: 0,
              id: 'a',
              type: 'function',
              function: { name: 'get_my_day', arguments: '{}' },
            },
          ],
        },
        'tool_calls',
      ) +
      end,
    choice({ content: 'Today is clear. [Ans' }) + choice({ content: 'wer #1]' }, 'stop') + end,
  ];
  const turns = createTurns({
    db,
    clock: Date.now,
    getConfig: () => config,
    operations: () => {
      throw new Error('unused');
    },
    converse: createConverse(async (_url, options) => {
      options!.onEventStreamChunk!(Buffer.from(passes.shift()!));
      return response();
    }),
  });
  const events: TurnEvent[] = [];
  const result = await turns.run(
    1,
    { id: 1, name: 'Member', username: 'member', role: 'admin' },
    'session',
    {
      thread_id: null,
      text: 'What is on my day?',
      context: { view: 'today', company_id: null },
      tz: 'UTC',
    },
    { onEvent: (event) => events.push(event) },
  );
  assert.deepEqual(
    events.map((e) => e.type),
    ['ack', 'thinking', 'delta', 'delta_reset', 'step', 'step', 'thinking', 'delta'],
  );
  assert.deepEqual(
    events.filter((e) => e.type === 'delta').map((e) => e.text),
    ['Checking now. ', 'Today is clear. '],
  );
  assert.equal(
    result.message.content,
    'Ask for an approved answer to look up a verified quotation.',
  );
  assert.equal(
    db
      .prepare("SELECT content FROM assistant_messages WHERE project_id=1 AND author='assistant'")
      .pluck()
      .get(),
    result.message.content,
  );
  assert.deepEqual(db.prepare('SELECT used FROM assistant_budget').pluck().all(), [19, 19]);
});
