import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import type { AiConfig } from '../server/ai';
import { createApp } from '../server/app';
import type { Converse, ConverseRequest } from '../server/assistant/converse';
import { configKey, saveAssistantSettings } from '../server/assistant/settings';
import { hash } from '../server/database';
import { roles } from '../shared/roles';

const at = '2026-12-17T21:00:00.000Z';
const base = '/api/projects/1/assistant';
const question = {
  thread_id: null,
  text: 'What is on my day?',
  context: { view: 'today', company_id: null },
  tz: 'Asia/Dubai',
};
const answer = { content: 'Your day is clear.', tool_calls: [], usage: null };
const toolCall = {
  content: '',
  tool_calls: [{ id: 'c1', name: 'get_my_day', arguments: '{}' }],
  usage: null,
};

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-live-'));
  const config: AiConfig = {
    provider: 'openai_compatible',
    preset: 'openrouter',
    model: 'test',
    base_url: 'https://example.org/v1',
    api_key: 'private-key',
    source: 'environment',
  };
  process.env.IMT_ASSISTANT_CHAT = '1';
  process.env.IMT_ASSISTANT_TESTED = configKey(config);
  const inputs: ConverseRequest[] = [];
  const script = { reply: (async () => answer) as Converse };
  const { db, app } = createApp({
    dataDir: dir,
    runJobs: false,
    clock: () => Date.parse(at),
    assistantConfig: () => ({ ...config }),
    converse: async (current, input) => {
      inputs.push(input);
      return script.reply(current, input);
    },
  });
  t.after(() => {
    delete process.env.IMT_ASSISTANT_CHAT;
    delete process.env.IMT_ASSISTANT_TESTED;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  saveAssistantSettings(db, { enabled: true, monthly_tokens: 5000000, revision: 1 }, 'Manager');
  for (const [i, role] of roles.entries())
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
       VALUES(?,?,?,?,'unused',1,?)`,
    ).run(i + 1, role, role, role, at);
  db.prepare('INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,?,?)').run(
    hash('1'.repeat(64)),
    1,
    'csrf',
    Date.now() + 120000,
  );
  db.exec(`INSERT INTO projects(id,name,created_at,updated_at) VALUES (1,'First','${at}','${at}');`);
  const headers = {
    Cookie: 'innovista_session=' + '1'.repeat(64),
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': 'csrf',
  };
  const live = (body: object = {}) =>
    request(app)
      .post(base + '/messages')
      .set(headers)
      .set('Accept', 'text/event-stream')
      .send({ ...question, ...body })
      .buffer(true)
      .parse((res, done) => {
        let text = '';
        res.on('data', (chunk: Buffer) => (text += chunk.toString()));
        res.on('end', () => done(null, text));
      });
  const plain = (body: object = {}) =>
    request(app).post(base + '/messages').set(headers).send({ ...question, ...body });
  return { app, db, script, inputs, live, plain, headers };
}

function events(text: string) {
  return text
    .trim()
    .split('\n\n')
    .map((block) => {
      const [event, data] = block.split('\n');
      return { event: event.slice('event: '.length), data: JSON.parse(data.slice('data: '.length)) };
    });
}

test('a live answer streams ack, thinking and tool steps, then the same final body as the JSON route', async (t) => {
  const { live, script, inputs, db } = fixture(t);
  script.reply = async () => (inputs.length === 1 ? toolCall : answer);
  const res = await live();
  assert.equal(res.status, 200);
  assert.match(String(res.headers['content-type']), /text\/event-stream/);
  assert.equal(res.headers['x-accel-buffering'], 'no');
  const list = events(res.body as string);
  assert.deepEqual(
    list.map((e) => e.event + (e.data.tool ? ':' + e.data.tool + ':' + e.data.state : '')),
    ['ack', 'thinking', 'delta_reset', 'step:get_my_day:running', 'step:get_my_day:done', 'thinking', 'final'],
  );
  const final = list.at(-1)!.data;
  assert.equal(final.message.content, 'Your day is clear.');
  assert.ok(final.thread_id);
  // Tool steps carry no arguments or results.
  for (const e of list.filter((x) => x.event === 'step'))
    assert.deepEqual(Object.keys(e.data).sort(), ['state', 'tool', 'type']);
  assert.equal(
    (db.prepare('SELECT count(*) n FROM assistant_turn_metrics WHERE ok=1').get() as { n: number }).n,
    1,
  );
});

test('a question id answers once: a repeat or a lookup returns the saved answer without the AI', async (t) => {
  const { live, plain, inputs, app, headers } = fixture(t);
  const id = 'turn-0001-abcd';
  const first = events((await live({ client_turn_id: id })).body as string).at(-1)!.data;
  const calls = inputs.length;
  const again = await plain({ client_turn_id: id }).expect(200);
  assert.equal(inputs.length, calls);
  assert.equal(again.body.message.id, first.message.id);
  const looked = await request(app).get(base + '/turns/' + id).set(headers).expect(200);
  assert.equal(looked.body.message.id, first.message.id);
  await request(app).get(base + '/turns/turn-unknown-1').set(headers).expect(404);
  await request(app).get(base + '/turns/bad!').set(headers).expect(400);
});

test('stopping a live answer cancels the AI call, saves nothing and frees the person to ask again', async (t) => {
  const { app, headers, script, db, plain } = fixture(t);
  let seen: AbortSignal | undefined;
  let started!: () => void;
  const running = new Promise<void>((resolve) => (started = resolve));
  script.reply = (_config, input) =>
    new Promise((_, reject) => {
      seen = input.signal;
      started();
      input.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
  const server = app.listen(0);
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const controller = new AbortController();
  const pending = fetch(`http://127.0.0.1:${port}${base}/messages`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(question),
    signal: controller.signal,
  }).then((r) => r.text()).catch(() => '');
  await running;
  controller.abort();
  await pending;
  for (let i = 0; i < 50 && !seen?.aborted; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen?.aborted, true);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((db.prepare('SELECT count(*) n FROM assistant_messages').get() as { n: number }).n, 0);
  script.reply = async () => answer;
  await plain().expect(200);
});

test('a refused live question ends with an error event, not a hung stream', async (t) => {
  const { live } = fixture(t);
  const list = events((await live({ text: '' })).body as string);
  assert.equal(list.at(-1)!.event, 'error');
  assert.equal(list.at(-1)!.data.status, 400);
});
