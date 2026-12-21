import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, request as httpRequest, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import type { AiConfig } from '../server/ai';
import { createApp } from '../server/app';
import type { ConverseRequest } from '../server/assistant/converse';
import { configKey, engineKey, saveAssistantSettings } from '../server/assistant/settings';
import { hash } from '../server/database';
import { saveProjectAi } from '../server/project-ai';

const at = '2026-12-21T09:00:00.000Z';
const agyToken = 'bc'.repeat(32);
const codexToken = 'cd'.repeat(32);
const question = {
  thread_id: null,
  text: 'What is on my day?',
  context: { view: 'today', company_id: null },
  tz: 'UTC',
};
const workspaceKey: AiConfig = {
  provider: 'openai_compatible',
  preset: 'openrouter',
  model: 'workspace-model',
  base_url: 'https://openrouter.ai/api/v1',
  api_key: 'workspace-paid-key',
  source: 'environment',
};
const clientKey = 'client-project-key-123456';

type Call = { engine: string; path: string; auth: string; body: Record<string, unknown> };
type Step = (seq: number, body: Record<string, unknown>, res: ServerResponse) => void;
type Fake = {
  open: (res: ServerResponse, body: Record<string, unknown>) => void;
  step: Step;
};
const json = (res: ServerResponse, body: unknown, status = 200) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
const ndjson = (res: ServerResponse, events: unknown[]) =>
  res
    .writeHead(200, { 'content-type': 'application/x-ndjson' })
    .end(events.map((e) => JSON.stringify(e) + '\n').join(''));
const session = (engine: string) => (engine === 'agy' ? 'a1' : 'c1').repeat(32);

async function bridge(t: TestContext, engine: 'agy' | 'codex', calls: Call[], model: string) {
  const fake: Fake = {
    open: (res, body) =>
      json(res, { session: session(engine), engine, model: body.model ?? model }),
    step: (seq, _body, res) =>
      seq === 1
        ? ndjson(res, [
            { type: 'usage', model, input_tokens: 100, output_tokens: 10 },
            { type: 'tool_calls', calls: [{ id: 't1', name: 'get_my_day', arguments: '{}' }] },
          ])
        : ndjson(res, [
            { type: 'delta', text: 'Your day ' },
            { type: 'delta', text: 'is clear. [Answer #1]' },
            { type: 'usage', model, input_tokens: 200, output_tokens: 20 },
            { type: 'done', text: 'Your day is clear.' },
          ]),
  };
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    calls.push({ engine, path: req.url ?? '', auth: req.headers.authorization ?? '', body });
    if (req.url === '/imt/chat/open') fake.open(res, body);
    else if (req.url === '/imt/chat/step') fake.step(body.seq, body, res);
    else json(res, { ok: true });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { fake, url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port };
}

async function fixture(
  t: TestContext,
  tested?: string[],
  extra: Partial<Parameters<typeof createApp>[0]> = {},
) {
  const calls: Call[] = [];
  const agy = await bridge(t, 'agy', calls, 'gemini-4-neon');
  const codex = await bridge(t, 'codex', calls, 'gpt-5');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-live-route-'));
  const paid: Array<{ config: AiConfig; request: ConverseRequest }> = [];
  const env = {
    AGY_BRIDGE_URL: agy.url,
    AGY_BRIDGE_TOKEN: agyToken,
    CODEX_BRIDGE_URL: codex.url,
    CODEX_BRIDGE_TOKEN: codexToken,
    IMT_ASSISTANT_CHAT: '1',
    IMT_FUNDING_MODE: 'strict',
  };
  Object.assign(process.env, env);
  const { db, app, secrets } = createApp({
    dataDir: dir,
    runJobs: false,
    assistantConfig: () => ({ ...workspaceKey }),
    // Records every paid request: an in-house agy project must never reach it.
    converse: async (config, input) => {
      paid.push({ config, request: input });
      return { content: 'Paid answer.', tool_calls: [], usage: null };
    },
    ...extra,
  });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const key of [
      ...Object.keys(env),
      'IMT_ASSISTANT_TESTED',
      'IMT_INHOUSE_PROJECTS',
      'IMT_AGY_PROJECTS',
    ])
      delete process.env[key];
  });
  db.prepare(
    `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
     VALUES(1,'manager','Manager','admin','unused',1,?)`,
  ).run(at);
  db.prepare(
    'INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,?,?)',
  ).run(hash('1'.repeat(64)), 1, 'csrf', Date.now() + 600000);
  db.exec(`INSERT INTO projects(id,name,created_at,updated_at) VALUES
    (1,'In-house','${at}','${at}'), (2,'Client','${at}','${at}');`);
  const uid = String(db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get());
  Object.assign(process.env, { IMT_INHOUSE_PROJECTS: uid, IMT_AGY_PROJECTS: uid });
  const manager = { id: 1, name: 'Manager', role: 'admin' as const };
  saveProjectAi(db, secrets, 1, { source: 'agy', revision: 0 }, manager);
  const client = {
    provider: 'openai_compatible' as const,
    preset: 'openrouter' as const,
    base_url: 'https://openrouter.ai/api/v1',
    model: 'client-model',
  };
  process.env.IMT_ASSISTANT_TESTED = (
    tested ?? [engineKey('agy', 'gemini-4-neon'), engineKey('codex', 'gpt-5')]
  )
    .concat(configKey(workspaceKey), configKey({ ...client, api_key: clientKey }))
    .join(',');
  saveProjectAi(
    db,
    secrets,
    2,
    { source: 'project_key', ...client, api_key: clientKey, revision: 0 },
    manager,
  );
  saveProjectAi(
    db,
    secrets,
    2,
    { source: 'project_key', assistant_enabled: true, revision: 1 },
    manager,
  );
  saveAssistantSettings(db, { enabled: true, monthly_tokens: 5000000, revision: 1 }, 'Manager');
  const headers = {
    Cookie: 'innovista_session=' + '1'.repeat(64),
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': 'csrf',
  };
  const ask = (project = 1) =>
    request(app).post(`/api/projects/${project}/assistant/messages`).set(headers).send(question);
  const live = () =>
    request(app)
      .post('/api/projects/1/assistant/messages')
      .set(headers)
      .set('Accept', 'text/event-stream')
      .send(question)
      .buffer(true)
      .parse((res, done) => {
        let text = '';
        res.on('data', (chunk: Buffer) => (text += chunk.toString()));
        res.on('end', () => done(null, text));
      });
  return { app, db, calls, paid, agy: agy.fake, codex: codex.fake, ask, live, headers };
}

const paths = (calls: Call[]) => calls.map((c) => c.engine + ' ' + c.path);
function events(text: string) {
  return text
    .trim()
    .split('\n\n')
    .map((block) => {
      const [event, data] = block.split('\n');
      return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
    });
}

test('agy answers with a tool round trip, streams held-back deltas and meters $0 per model', async (t) => {
  const { db, calls, paid, live } = await fixture(t);
  const res = await live();
  assert.equal(res.status, 200);
  const list = events(res.body as string);
  assert.deepEqual(
    list.map((e) => e.event + (e.data.engine ? ':' + e.data.engine : '')),
    ['ack', 'thinking', 'ack:agy', 'delta_reset', 'step', 'step', 'thinking', 'delta', 'delta', 'final:agy'],
  );
  // Deltas stop at the first citation-like marker; the answer comes in final.
  assert.deepEqual(
    list.filter((e) => e.event === 'delta').map((e) => e.data.text),
    ['Your day ', 'is clear. '],
  );
  assert.equal(list.at(-1)!.data.message.content, 'Your day is clear.');
  assert.deepEqual(paths(calls), [
    'agy /imt/chat/open',
    'agy /imt/chat/step',
    'agy /imt/chat/step',
    'agy /imt/chat/close',
  ]);
  assert.ok(calls.every((c) => c.auth === 'Bearer ' + agyToken));
  const [open, step1, step2] = calls;
  assert.equal(open.body.model, 'gemini-4-neon');
  assert.ok(Array.isArray(open.body.tools) && open.body.tools.length > 0);
  assert.equal(step1.body.seq, 1);
  assert.deepEqual(step1.body.messages, [{ role: 'user', content: question.text }]);
  assert.equal(step2.body.seq, 2);
  const results = step2.body.messages as Array<{ role: string; tool_call_id: string }>;
  assert.deepEqual(
    results.map((m) => [m.role, m.tool_call_id]),
    [['tool', 't1']],
  );
  assert.equal(step2.body.final, undefined);
  assert.equal(paid.length, 0);
  assert.deepEqual(
    db
      .prepare(
        'SELECT provider,model,funding,cost_micros,task,input_tokens,output_tokens FROM ai_usage_events ORDER BY id',
      )
      .all(),
    [
      {
        provider: 'agy',
        model: 'agy/gemini-4-neon',
        funding: 'agy',
        cost_micros: 0,
        task: 'assistant',
        input_tokens: 100,
        output_tokens: 10,
      },
      {
        provider: 'agy',
        model: 'agy/gemini-4-neon',
        funding: 'agy',
        cost_micros: 0,
        task: 'assistant',
        input_tokens: 200,
        output_tokens: 20,
      },
    ],
  );
  // Counted against the in-house (workspace) Assistant cap, settled once each.
  assert.deepEqual(
    db
      .prepare('SELECT funding,project_id,used FROM assistant_budget ORDER BY created_at,id')
      .all()
      .map((r) => JSON.stringify(r))
      .sort(),
    [
      { funding: 'workspace', project_id: null, used: 110 },
      { funding: 'workspace', project_id: null, used: 220 },
    ]
      .map((r) => JSON.stringify(r))
      .sort(),
  );
});

test('an agy open refusal hands the turn to Codex, metered as agy/codex-<model>', async (t) => {
  const { db, calls, paid, agy, ask } = await fixture(t);
  agy.open = (res) => json(res, { error: 'quota_reserved' }, 429);
  const res = await ask().expect(200);
  assert.equal(res.body.engine, 'codex');
  assert.equal(res.body.message.content, 'Your day is clear.');
  assert.deepEqual(paths(calls), [
    'agy /imt/chat/open',
    'codex /imt/chat/open',
    'codex /imt/chat/step',
    'codex /imt/chat/step',
    'codex /imt/chat/close',
  ]);
  assert.ok(
    calls.filter((c) => c.engine === 'codex').every((c) => c.auth === 'Bearer ' + codexToken),
  );
  assert.equal(paid.length, 0);
  assert.deepEqual(
    db.prepare('SELECT DISTINCT model,funding,cost_micros FROM ai_usage_events').all(),
    [{ model: 'agy/codex-gpt-5', funding: 'agy', cost_micros: 0 }],
  );
});

test('when both engines refuse, chat says AI unavailable right now and never tries a paid key', async (t) => {
  const { db, calls, paid, agy, codex, ask } = await fixture(t);
  agy.open = (res) => json(res, { error: 'signed_out' }, 503);
  codex.open = (res) => json(res, { error: 'quota_exhausted' }, 429);
  const res = await ask().expect(502);
  assert.equal(res.body.error, 'AI unavailable right now.');
  assert.deepEqual(paths(calls), ['agy /imt/chat/open', 'codex /imt/chat/open']);
  assert.equal(paid.length, 0);
  assert.equal(db.prepare('SELECT count(*) FROM ai_usage_events').pluck().get(), 0);
  // The reservation is released: no model work happened.
  assert.deepEqual(db.prepare('SELECT used FROM assistant_budget').pluck().all(), [0]);
});

test('a failure after the first step never switches engine', async (t) => {
  const { calls, paid, agy, ask } = await fixture(t);
  agy.step = (_seq, _body, res) =>
    ndjson(res, [
      { type: 'usage', model: 'gemini-4-neon', input_tokens: 5, output_tokens: 1 },
      { type: 'error', code: 'agy_failed' },
    ]);
  await ask().expect(502);
  assert.deepEqual(paths(calls), [
    'agy /imt/chat/open',
    'agy /imt/chat/step',
    'agy /imt/chat/close',
  ]);
  assert.equal(paid.length, 0);
});

test('Stop cancels the running step and closes the session', async (t) => {
  const { app, calls, agy, headers } = await fixture(t);
  let stepStarted!: () => void;
  const started = new Promise<void>((done) => (stepStarted = done));
  agy.step = (_seq, _body, res) => {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write(JSON.stringify({ type: 'delta', text: 'Working' }) + '\n');
    stepStarted();
    // Never finishes: the app must cancel it.
  };
  const server = app.listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await new Promise<void>((done) => server.once('listening', done));
  const payload = JSON.stringify(question);
  const req = httpRequest(
    'http://127.0.0.1:' +
      (server.address() as AddressInfo).port +
      '/api/projects/1/assistant/messages',
    {
      method: 'POST',
      headers: {
        ...headers,
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    },
  );
  req.on('error', () => {});
  req.on('response', (res) => res.resume());
  req.end(payload);
  await started;
  req.destroy();
  for (let i = 0; i < 100 && !calls.some((c) => c.path === '/imt/chat/close'); i++)
    await new Promise((done) => setTimeout(done, 20));
  const list = paths(calls);
  assert.ok(list.includes('agy /imt/chat/cancel'), list.join());
  assert.ok(list.includes('agy /imt/chat/close'), list.join());
  const cancel = calls.find((c) => c.path === '/imt/chat/cancel')!;
  assert.equal(cancel.body.session, session('agy'));
  assert.equal(cancel.body.turn, calls[0].body.turn);
});

test('a client project keeps its own key and never opens an engine', async (t) => {
  const { calls, paid, ask } = await fixture(t);
  const res = await ask(2).expect(200);
  assert.equal(res.body.message.content, 'Paid answer.');
  assert.equal(res.body.engine, undefined);
  assert.equal(calls.length, 0);
  assert.equal(paid.length, 1);
  assert.equal(paid[0].config.api_key, clientKey);
});

test('an untested engine is never used, even when its bridge is configured', async (t) => {
  const { calls, paid, ask } = await fixture(t, [
    engineKey('codex', 'gpt-5'),
    'agy-chat:gemini-4-neon:1',
  ]);
  const res = await ask().expect(200);
  assert.equal(res.body.engine, 'codex');
  assert.ok(calls.every((c) => c.engine === 'codex'));
  assert.equal(paid.length, 0);
});

test('with no tested engine the in-house agy project is locked, never on the workspace key', async (t) => {
  const { app, calls, paid, ask, headers } = await fixture(t, []);
  const status = await request(app)
    .get('/api/projects/1/assistant/status')
    .set(headers)
    .expect(200);
  assert.deepEqual(status.body, {
    ready: false,
    reason: 'unavailable',
    message: 'AI unavailable right now.',
  });
  await ask().expect(409);
  assert.equal(calls.length, 0);
  assert.equal(paid.length, 0);
});

/** Makes the signed-in person a BDA whose chat access comes from Assistant membership. */
function asMember(db: import('../server/database').DB) {
  db.exec("UPDATE accounts SET role='researcher' WHERE id=1");
  db.exec(`INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at)
           VALUES(1,1,'Manager','${at}')`);
  db.exec(`INSERT INTO assistant_members(project_id,account_id,added_by,added_at)
           VALUES(1,1,'Manager','${at}')`);
}

test('membership removed while the engine opens: no question is sent and no text is shown', async (t) => {
  const { db, calls, paid, agy, live } = await fixture(t);
  asMember(db);
  agy.open = (res, body) => {
    db.exec('DELETE FROM assistant_members');
    json(res, { session: session('agy'), engine: 'agy', model: body.model });
  };
  const list = events((await live()).body as string);
  assert.ok(!paths(calls).includes('agy /imt/chat/step'), paths(calls).join());
  assert.equal(list.filter((e) => e.event === 'delta').length, 0);
  assert.equal(list.at(-1)!.event, 'error');
  assert.equal(list.at(-1)!.data.status, 409);
  assert.equal(paid.length, 0);
  // Nothing was asked: the reservation is released.
  assert.deepEqual(db.prepare('SELECT used FROM assistant_budget').pluck().all(), [0]);
});

test('membership removed mid-answer: the step is cancelled and no further text is shown', async (t) => {
  const { db, calls, agy, live } = await fixture(t);
  asMember(db);
  agy.step = (_seq, _body, res) => {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write(JSON.stringify({ type: 'delta', text: 'Your day ' }) + '\n');
    setTimeout(() => {
      db.exec('DELETE FROM assistant_members');
      res.write(JSON.stringify({ type: 'delta', text: 'is clear. ' }) + '\n');
      res.end(JSON.stringify({ type: 'done', text: 'Your day is clear.' }) + '\n');
    }, 50);
  };
  const list = events((await live()).body as string);
  assert.deepEqual(
    list.filter((e) => e.event === 'delta').map((e) => e.data.text),
    ['Your day '],
  );
  assert.equal(list.at(-1)!.event, 'error');
  assert.equal(list.at(-1)!.data.status, 409);
  assert.ok(paths(calls).includes('agy /imt/chat/cancel'), paths(calls).join());
  assert.equal(db.prepare('SELECT count(*) FROM assistant_messages').pluck().get(), 0);
});

test('usage the engine did not report keeps the reservation counted, never zero', async (t) => {
  const { db, agy, ask } = await fixture(t);
  agy.step = (_seq, _body, res) =>
    ndjson(res, [
      { type: 'usage', model: 'gemini-4-neon', reported: false, input_tokens: 0, output_tokens: 0 },
      { type: 'done', text: 'Your day is clear.' },
    ]);
  await ask().expect(200);
  const rows = db.prepare('SELECT reserved,used,settled_at FROM assistant_budget').all() as Array<{
    reserved: number;
    used: number | null;
    settled_at: string | null;
  }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].used, null);
  assert.ok(rows[0].reserved > 0 && rows[0].settled_at);
  assert.deepEqual(
    db.prepare('SELECT input_tokens,output_tokens FROM ai_usage_events').all(),
    [{ input_tokens: null, output_tokens: null }],
  );
  // Omitted counters are unknown too.
  agy.step = (_seq, _body, res) =>
    ndjson(res, [
      { type: 'usage', model: 'gemini-4-neon' },
      { type: 'done', text: 'Your day is clear.' },
    ]);
  await ask().expect(200);
  assert.deepEqual(db.prepare('SELECT used FROM assistant_budget').pluck().all(), [null, null]);
});

for (const [name, text] of [
  ['a full-width citation', 'See ［Answer ＃１２３］ for this. '],
  ['a bearer-like string', 'Bearer abcdefghijklmnopqrstuvwxyz0123 is here. '],
]) {
  test('the shared holdback releases nothing provisional before ' + name, async (t) => {
    const { agy, live } = await fixture(t);
    agy.step = (_seq, _body, res) =>
      ndjson(res, [
        // Split across chunks, the marker comes first so nothing before it is safe text.
        { type: 'delta', text: text.slice(0, 7) },
        { type: 'delta', text: text.slice(7) },
        { type: 'usage', model: 'gemini-4-neon', input_tokens: 5, output_tokens: 5 },
        { type: 'done', text: 'Your day is clear.' },
      ]);
    const list = events((await live()).body as string);
    const deltas = list.filter((e) => e.event === 'delta').map((e) => e.data.text as string);
    const shown = deltas.join('');
    assert.doesNotMatch(shown, /Answer|＃|bearer|abcdefghij/i);
    assert.equal(list.at(-1)!.event, 'final');
    if (name === 'a bearer-like string') assert.deepEqual(deltas, []);
  });
}

test('agy opens with the project quota reserve; a reserved agy falls through to Codex', async (t) => {
  const { db, calls, paid, ask } = await fixture(t);
  db.exec('UPDATE project_ai_settings SET agy_reserve_weekly=0.3, agy_reserve_5h=0.25 WHERE project_id=1');
  await ask().expect(200);
  assert.deepEqual(calls[0].body.reserve, { weekly: 0.3, fiveHour: 0.25 });
  calls.length = 0;
  const later = new Date(Date.now() + 3_600_000).toISOString();
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('agy_quota_state',?)").run(
    JSON.stringify({
      weekly: { remaining: 0.2, resetsAt: later },
      fiveHour: { remaining: 0.9, resetsAt: later },
      observedAt: new Date().toISOString(),
    }),
  );
  const res = await ask().expect(200);
  assert.equal(res.body.engine, 'codex');
  assert.ok(calls.every((c) => c.engine === 'codex'), paths(calls).join());
  assert.equal(calls[0].body.reserve, undefined);
  assert.equal(paid.length, 0);
});

test('Fill details Confirm on an agy project runs research as agy jobs, never on a key', async (t) => {
  const evidence = 'Acme Pumps Ltd provides pump repairs in France.';
  const jobs: Array<{ provider: string; op: string; system: string }> = [];
  const { app, db, calls, paid, agy, headers } = await fixture(t, undefined, {
    generate: async (config, system, _input, options) => {
      jobs.push({ provider: config.provider, op: options.op, system });
      options.onUsage?.({ model: 'agy/gemini-4-neon', input_tokens: 30, output_tokens: 7 });
      return system.includes('domains')
        ? { domains: ['acme.example'] }
        : { fields: [{ field: 'country', value: 'France', evidence }] };
    },
    fetchWebsite: async (url) => ({ url, content: evidence, truncated: false, links: [] }),
  });
  db.exec(`INSERT INTO leads(id,project_id,name,name_key,website,website_key,industry,city,created_at,updated_at)
    VALUES (1,1,'Acme Pumps Ltd','acme','https://acme.example','acme.example','Pumps','Paris','${at}','${at}')`);
  agy.step = (seq, _body, res) =>
    seq === 1
      ? ndjson(res, [
          { type: 'usage', model: 'gemini-4-neon', input_tokens: 10, output_tokens: 2 },
          {
            type: 'tool_calls',
            calls: [{ id: 't1', name: 'propose_fill_details', arguments: '{}' }],
          },
        ])
      : ndjson(res, [
          { type: 'usage', model: 'gemini-4-neon', input_tokens: 10, output_tokens: 2 },
          { type: 'done', text: 'Review and confirm.' },
        ]);
  const asked = await request(app)
    .post('/api/projects/1/assistant/messages')
    .set(headers)
    .send({ ...question, text: 'Fill missing details', context: { view: 'leads', company_id: 1 } })
    .expect(200);
  const action = asked.body.message.action;
  assert.equal(action?.kind, 'fill_details');
  const confirm = (body: object = {}) =>
    request(app)
      .post('/api/projects/1/assistant/actions/' + action.id + '/confirm')
      .set(headers)
      .send(body);
  const first = await confirm();
  assert.equal(first.status, 200, JSON.stringify(first.body) + JSON.stringify(jobs));
  const preview = first.body.action;
  assert.ok(jobs.length > 0);
  assert.ok(jobs.every((job) => job.provider === 'agy' && job.op === 'research'));
  assert.deepEqual(
    preview.company.details[0].changes.map((c: { field: string }) => c.field),
    ['country'],
  );
  await confirm({ selected: ['1/country'] }).expect(200);
  assert.equal(db.prepare('SELECT country FROM leads WHERE id=1').pluck().get(), 'France');
  assert.equal(paid.length, 0);
  assert.ok(calls.every((c) => c.path.startsWith('/imt/chat/')));
});

test('Fill details Confirm on agy fails closed when the agy job route is unavailable', async (t) => {
  const { app, db, paid, agy, headers } = await fixture(t, undefined, {
    fetchWebsite: async (url) => ({ url, content: 'x', truncated: false, links: [] }),
  });
  db.exec(`INSERT INTO leads(id,project_id,name,name_key,website,website_key,industry,city,created_at,updated_at)
    VALUES (1,1,'Acme Pumps Ltd','acme','https://acme.example','acme.example','Pumps','Paris','${at}','${at}')`);
  agy.step = (seq, _body, res) =>
    seq === 1
      ? ndjson(res, [
          { type: 'tool_calls', calls: [{ id: 't1', name: 'propose_fill_details', arguments: '{}' }] },
        ])
      : ndjson(res, [{ type: 'done', text: 'Review and confirm.' }]);
  const asked = await request(app)
    .post('/api/projects/1/assistant/messages')
    .set(headers)
    .send({ ...question, text: 'Fill missing details', context: { view: 'leads', company_id: 1 } })
    .expect(200);
  const action = asked.body.message.action;
  // The bridges stop answering jobs: no lease, so no paid fallback either.
  delete process.env.AGY_BRIDGE_URL;
  delete process.env.CODEX_BRIDGE_URL;
  const res = await request(app)
    .post('/api/projects/1/assistant/actions/' + action.id + '/confirm')
    .set(headers)
    .send({});
  assert.ok(res.status >= 400, String(res.status));
  assert.equal(paid.length, 0);
  assert.equal(db.prepare("SELECT country FROM leads WHERE id=1").pluck().get(), '');
});

test('a streamed answer that fails is recorded in request history with its real status', async (t) => {
  const { db, agy, codex, live } = await fixture(t);
  agy.open = (res) => json(res, { error: 'signed_out' }, 503);
  codex.open = (res) => json(res, { error: 'quota_exhausted' }, 429);
  const res = await live();
  assert.equal(res.status, 200);
  assert.equal(events(res.body as string).at(-1)!.data.status, 502);
  const status = () =>
    db
      .prepare("SELECT status FROM request_history WHERE route='/api/projects/:projectId/assistant/messages'")
      .pluck()
      .all();
  for (let i = 0; i < 50 && !status().length; i++) await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(status(), [502]);
});
