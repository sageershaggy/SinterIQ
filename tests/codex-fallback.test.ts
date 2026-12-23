import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../server/app';
import { now } from '../server/database';
import { generateData } from '../server/ai';
import { AiUnavailable, jobToken } from '../server/ai-dispatch';
import { meteredGenerate } from '../server/ai-cost';
import { projectConfig } from '../server/ai-task-config';
import { readAnswer } from '../server/agy';
import { videoWriter } from '../server/intro-video-script';
import { agyGranted } from '../server/funding';
import { qualificationFormat } from '../server/qualification-format';
import { saveProjectAi } from '../server/project-ai';

const op = 'qualification';
const agyToken = 'bc'.repeat(32);
const codexToken = 'cd'.repeat(32);
const lease = 'ab'.repeat(32);
const usage = { input: 40, output: 12, thinking: 5, cache_read: 9 };
const format = qualificationFormat(['rule'], ['exclude']);
const options = { op, qualificationFormat: format } as const;
const reply = (res: ServerResponse, body: unknown, status = 200) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

type Fake = { lease: (res: ServerResponse, body?: string) => void; run: (res: ServerResponse, body?: string) => void };
async function bridge(t: TestContext, name: string, calls: string[], model: string) {
  const fake: Fake = {
    lease: (res) => reply(res, { lease, expiresAt: new Date(Date.now() + 20000).toISOString() }),
    run: (res) => reply(res, { data: { from: name }, text: '', model, ms: 5, usage, quota: null }),
  };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.match(String(req.headers['x-imt-trace-id']), /^[a-f0-9]{32}$/);
    assert.match(String(req.headers['x-imt-call-id']), /^[a-f0-9]{32}$/);
    assert.equal(req.headers['x-imt-project-id'], '1');
    calls.push(name + ' ' + req.url + ' ' + req.headers.authorization);
    if (req.url === '/imt/lease') fake.lease(res, body);
    else if (req.url === '/imt/run') fake.run(res, body);
    else reply(res, { healthy: true, auth: 'signed_in', quota: null });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  return { fake, url: 'http://127.0.0.1:' + address.port };
}

async function fixture(t: TestContext, withAgy = true) {
  const calls: string[] = [];
  const agy = await bridge(t, 'agy', calls, 'gemini-4-neon-high');
  const codex = await bridge(t, 'codex', calls, 'gpt-5');
  if (withAgy) Object.assign(process.env, { AGY_BRIDGE_URL: agy.url, AGY_BRIDGE_TOKEN: agyToken });
  Object.assign(process.env, { CODEX_BRIDGE_URL: codex.url, CODEX_BRIDGE_TOKEN: codexToken });
  const dir = mkdtempSync(resolve('.tmp-codex-'));
  const { db, secrets } = createApp({ dataDir: dir, runJobs: false, fetchText: async () => '' });
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    for (const key of [
      'AGY_BRIDGE_URL',
      'AGY_BRIDGE_TOKEN',
      'CODEX_BRIDGE_URL',
      'CODEX_BRIDGE_TOKEN',
      'IMT_AGY_PROJECTS',
      'IMT_INHOUSE_PROJECTS',
      'IMT_FUNDING_MODE',
    ])
      delete process.env[key];
  });
  db.prepare(
    "INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at) VALUES(1,'manager','Manager','admin','unused',1,?)",
  ).run(now());
  db.prepare("INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'Example',?,?)").run(
    now(),
    now(),
  );
  const uid = String(db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get());
  Object.assign(process.env, {
    IMT_FUNDING_MODE: 'strict',
    IMT_AGY_PROJECTS: uid,
    IMT_INHOUSE_PROJECTS: uid,
  });
  saveProjectAi(
    db,
    secrets,
    1,
    { source: 'agy', revision: 0, agy_reserve_weekly: 0.3, agy_reserve_5h: 0.18 },
    { id: 1, name: 'Manager', role: 'admin' },
  );
  const config = projectConfig(db, secrets, op, 1, op, jobToken());
  return { db, secrets, config, calls, agy: agy.fake, codex: codex.fake };
}

test('agy quota refusal hands the same job to the Codex bridge and meters it as a $0 subscription run', async (t) => {
  const { db, config, calls, agy } = await fixture(t);
  agy.lease = (res) => reply(res, { error: 'quota_reserved', quota: null }, 429);
  const metered = meteredGenerate(db, generateData, { feature: op, projectId: 1, op });
  assert.deepEqual(await metered(config, 'rules', { id: 1 }, options), { from: 'codex' });
  assert.deepEqual(calls, [
    'agy /imt/lease Bearer ' + agyToken,
    'codex /imt/lease Bearer ' + codexToken,
    'codex /imt/run Bearer ' + codexToken,
  ]);
  assert.deepEqual(
    db.prepare('SELECT provider,model,funding,cost_micros FROM ai_usage_events').get(),
    { provider: 'agy', model: 'agy/codex-gpt-5', funding: 'agy', cost_micros: 0 },
  );
});

test('bulk workers only lease their own bridge, including during research', async (t) => {
  const { db, secrets, calls, agy } = await fixture(t);
  const run = (engine: 'agy' | 'codex') => {
    const token = jobToken();
    token.engine = engine;
    const child = jobToken(Infinity, undefined, token);
    const config = projectConfig(db, secrets, op, 1, op, child);
    return generateData(config, 'rules', {}, { op: 'research' });
  };
  agy.lease = (res) => reply(res, { error: 'busy' }, 503);
  await assert.rejects(run('agy'), { code: 'busy' });
  assert.deepEqual(await run('codex'), { from: 'codex' });
  assert.deepEqual(calls.map((call) => call.split(' Bearer')[0]), [
    'agy /imt/lease',
    'codex /imt/lease',
    'codex /imt/run',
  ]);
});

test('agy success never touches the Codex bridge', async (t) => {
  const { config, calls } = await fixture(t);
  assert.deepEqual(await generateData(config, 'rules', { id: 1 }, options), { from: 'agy' });
  assert.ok(calls.every((c) => c.startsWith('agy ')));
});

test('failed agy runs, sign-outs and unreachable agy fall back; cancellation and oversize input do not', async (t) => {
  const { config, calls, agy } = await fixture(t);
  for (const [status, error, falls] of [
    [502, 'agy_failed', true],
    [503, 'signed_out', true],
    [503, 'busy', true],
    [499, 'cancelled', false],
  ] as const) {
    calls.length = 0;
    agy.run = (res) => reply(res, { error, quota: null }, status);
    const result = generateData(config, 'rules', { id: 1 }, options);
    if (falls) assert.deepEqual(await result, { from: 'codex' }, error);
    else await assert.rejects(result, (e: unknown) => e instanceof AiUnavailable && e.code === error);
    assert.equal(calls.some((c) => c.startsWith('codex ')), falls, error);
  }
});

test('when both bridges refuse, the Codex refusal is reported and no paid key is tried', async (t) => {
  const { config, agy, codex } = await fixture(t);
  agy.lease = (res) => reply(res, { error: 'quota_reserved', quota: null }, 429);
  codex.lease = (res) => reply(res, { error: 'quota_exhausted', quota: null }, 429);
  await assert.rejects(
    generateData(config, 'rules', { id: 1 }, options),
    (e: unknown) => e instanceof AiUnavailable && e.code === 'quota_exhausted',
  );
});

test('a Codex-only install still grants agy projects and routes to Codex', async (t) => {
  const { db, config, calls } = await fixture(t, false);
  const uid = String(db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get());
  assert.equal(agyGranted({ ai_uid: uid }), true);
  assert.deepEqual(await generateData(config, 'rules', { id: 1 }, options), { from: 'codex' });
  assert.ok(calls.every((c) => c.startsWith('codex ')));
});

test('a lost agy run reply is not retried on Codex, so a job never runs twice', async (t) => {
  const { config, calls, agy } = await fixture(t);
  agy.run = (res) => res.destroy();
  await assert.rejects(
    generateData(config, 'rules', { id: 1 }, options),
    (e: unknown) => e instanceof AiUnavailable && e.code === 'unreachable',
  );
  assert.ok(!calls.some((c) => c.startsWith('codex ')));
});

test('usage from a failed agy answer and the Codex answer are recorded under their own models', async (t) => {
  const { db, config, agy } = await fixture(t);
  // agy is charged but returns an answer that is not the required structured output.
  agy.run = (res) =>
    reply(res, { text: 'not json', model: 'gemini-4-neon-high', ms: 5, usage, quota: null });
  const metered = meteredGenerate(db, generateData, { feature: op, projectId: 1, op });
  assert.deepEqual(await metered(config, 'rules', { id: 1 }, options), { from: 'codex' });
  assert.deepEqual(
    db.prepare('SELECT model,input_tokens,output_tokens FROM ai_usage_events ORDER BY id').all(),
    [
      { model: 'agy/gemini-4-neon-high', input_tokens: 40, output_tokens: 12 },
      { model: 'agy/codex-gpt-5', input_tokens: 40, output_tokens: 12 },
    ],
  );
});

test('a run the agy bridge stopped at its time limit is handed to Codex once', async (t) => {
  const { db, config, calls, agy, codex } = await fixture(t);
  agy.run = (res) => reply(res, { error: 'timeout', quota: null }, 504);
  assert.deepEqual(await generateData(config, 'rules', { id: 1 }, options), { from: 'codex' });
  assert.equal(calls.filter((c) => c.startsWith('codex /imt/run')).length, 1);
  const attempts = db.prepare('SELECT * FROM ai_service_attempts ORDER BY id').all() as {
    engine: string;
    outcome: string;
    duration_ms: number;
    call_id: string;
  }[];
  assert.deepEqual(
    attempts.map((r) => [r.engine, r.outcome]),
    [
      ['agy', 'timeout'],
      ['codex', 'ok'],
    ],
  );
  assert.equal(attempts[0].call_id, attempts[1].call_id);
  assert.ok(attempts.every((r) => r.duration_ms >= 0));
  codex.run = (res) => reply(res, { error: 'timeout', quota: null }, 504);
  await assert.rejects(
    generateData(config, 'rules', { id: 1 }, options),
    (e: unknown) => e instanceof AiUnavailable && e.code === 'timeout',
  );
});

test('a job whose own deadline passes while agy is busy stops with that timeout and never reaches Codex', async (t) => {
  const { db, secrets, calls, agy } = await fixture(t);
  const token = jobToken();
  const config = projectConfig(db, secrets, op, 1, op, token);
  let reason: unknown;
  agy.lease = () => {
    reason = token.expire();
  };
  await assert.rejects(
    generateData(config, 'rules', { id: 1 }, options),
    (e: unknown) => e === reason,
  );
  assert.ok(!calls.some((c) => c.startsWith('codex ')));
});

test('a job that switched to Codex stays there, and the next job tries agy first again', async (t) => {
  const { db, secrets, calls, agy, codex } = await fixture(t);
  const run = (handover: { done: boolean; record(): void }) => {
    const token = jobToken();
    token.handover = handover;
    // Research runs under a child token, which must follow the same choice.
    return generateData(
      projectConfig(db, secrets, op, 1, op, jobToken(Infinity, undefined, token)),
      'rules',
      { id: 1 },
      options,
    );
  };
  const job = () => {
    const handover = { done: false, record: () => void (handover.done = true) };
    return handover;
  };
  const engines = () => calls.splice(0).filter((c) => c.includes('/imt/run')).map((c) => c.split(' ')[0]);
  agy.run = (res) => reply(res, { error: 'timeout', quota: null }, 504);
  const answer = codex.run;
  const first = job();
  codex.run = (res) => reply(res, { error: 'agy_failed', quota: null }, 502);
  await assert.rejects(run(first));
  assert.equal(first.done, false, 'a Codex failure is no reason to stay with Codex');
  codex.run = answer;
  calls.length = 0;
  await run(first);
  assert.deepEqual(engines(), ['agy', 'codex']);
  await run(first);
  await run(first);
  assert.deepEqual(engines(), ['codex', 'codex']);
  await run(job());
  assert.deepEqual(engines(), ['agy', 'codex']);
});

test('a video script names its exact shape, and Codex repairs what agy got wrong', async (t) => {
  const { db, secrets, calls, agy, codex } = await fixture(t);
  const lead = db.prepare('SELECT * FROM leads WHERE project_id=1 LIMIT 1').get() ?? { id: null, project_id: 1 };
  const shapes: unknown[] = [];
  for (const fake of [agy, codex]) {
    const answer = fake.run;
    fake.run = (res, body) => {
      shapes.push(JSON.parse(body!).schema?.properties.scenes.minItems);
      answer(res);
    };
  }
  const write = videoWriter({ db, secrets, generate: generateData }, lead as never, 'Tester');
  const engines = () => calls.splice(0).filter((c) => c.includes('/imt/run')).map((c) => c.split(' ')[0]);
  await write('rules', { facts: [] });
  assert.deepEqual(engines(), ['agy']);
  await write('rules', { facts: [], problems: ['Scene 2 needs 2 sentences.'] });
  assert.deepEqual(engines(), ['codex']);
  assert.deepEqual(shapes, [5, 5]);
});

test('a scene plan agy writes as text is used, not the empty form beside it', async (t) => {
  const { db, secrets, calls, agy } = await fixture(t);
  const lead = db.prepare('SELECT * FROM leads WHERE project_id=1 LIMIT 1').get() ?? { id: null, project_id: 1 };
  agy.run = (res) => reply(res, { data: {}, text: '{"scenes":[1]}', model: 'gemini-4-neon-high', ms: 5, usage, quota: null });
  const plan = videoWriter({ db, secrets, generate: generateData }, lead as never, 'Tester', true);
  assert.deepEqual(await plan('rules', { facts: [] }), { scenes: [1] });
  assert.ok(!calls.some((c) => c.startsWith('codex')));
});

test('a form for agy alone is not sent to Codex', async (t) => {
  const { config, agy, codex } = await fixture(t);
  const forms: unknown[] = [];
  const refuse = (res: ServerResponse) => reply(res, { error: 'agy_failed', quota: null }, 502);
  agy.run = (res, body) => { forms.push(JSON.parse(body!).schema); refuse(res); };
  const answer = codex.run;
  codex.run = (res, body) => { forms.push(JSON.parse(body!).schema); answer(res); };
  await generateData(config, 'rules', { id: 1 }, { op, agySchema: { type: 'object' } });
  assert.deepEqual(forms, [{ type: 'object' }, undefined]);
});

test('video plans use the video planner, and a short draft can ask for the faster model', async (t) => {
  const { db, secrets, agy } = await fixture(t);
  const ops: string[] = [];
  const answer = agy.lease;
  agy.lease = (res, body) => {
    ops.push(JSON.parse(body!).op);
    answer(res);
  };
  const config = projectConfig(db, secrets, 'writing', 1, 'video', jobToken());
  await generateData(config, 'rules', {}, { op: 'video' });
  await generateData(config, 'rules', {}, { op: 'video', bridgeOp: 'writing' });
  assert.deepEqual(ops, ['video', 'writing']);
});

test('an answer agy writes twice, with an empty one between, is read once', () => {
  const first = '{"scenes":[{"text":"A } in quotes \\" stays"}]}';
  assert.deepEqual(readAnswer(first + '\n{}' + first), JSON.parse(first));
  assert.deepEqual(readAnswer('{"a":1}{"a":2}{}'), { a: 2 }, 'the last full one counts');
  assert.throws(() => readAnswer('{"scenes":[{"a":1}'), 'a cut-off answer is not used');
  assert.throws(() => readAnswer('nothing here'));
  assert.deepEqual(readAnswer('{}\n{"answers":[{"key":"a"},{"key":"b"}]}'), { answers: [{ key: 'a' }, { key: 'b' }] });
  assert.deepEqual(readAnswer('[{"a":1},{"a":2}]'), [{ a: 1 }, { a: 2 }]);
});

test('only a bulk worker asks the bridge to let people go first', async (t) => {
  const { db, secrets, config, agy } = await fixture(t);
  const asked: unknown[] = [];
  const answer = agy.lease;
  agy.lease = (res, body) => {
    asked.push(JSON.parse(body!).bulk);
    answer(res);
  };
  await generateData(config, 'rules', { id: 1 }, options);
  const token = jobToken();
  token.engine = 'agy';
  // Research runs under a child token of the worker.
  const child = jobToken(Infinity, undefined, token);
  await generateData(projectConfig(db, secrets, op, 1, op, child), 'rules', { id: 1 }, options);
  assert.deepEqual(asked, [undefined, true]);
});
