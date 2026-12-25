import { readQuota, rememberQuota, startQuotaPoller } from '../server/agy-quota';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash, now } from '../server/database';
import { generate, generateData } from '../server/ai';
import { AiUnavailable, jobToken } from '../server/ai-dispatch';
import { meteredGenerate } from '../server/ai-cost';
import { projectConfig, resolveProjectAi } from '../server/ai-task-config';
import { agyRetry } from '../server/agy';
import { agyGranted } from '../server/funding';
import { qualificationFormat } from '../server/qualification-format';
import { saveProjectAi } from '../server/project-ai';

const op = 'qualification';
agyRetry.waitMs = 1;
const token = 'bc'.repeat(32);
const lease = 'ab'.repeat(32);
const usage = { input: 33, output: 11, thinking: 7, cache_read: 3 };
const model = 'gemini-4-neon-high';
const success = { data: { ok: true }, text: 'answer', model, ms: 100, usage, quota: null };
const reply = (res: ServerResponse, body: unknown, status = 200) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
const format = qualificationFormat(['rule'], ['exclude']);
const options = { op, qualificationFormat: format } as const;
async function fixture(t: TestContext) {
  const calls: { path: string; auth?: string; body: Record<string, unknown> }[] = [];
  const fake = {
    lease: (res: ServerResponse) => {
      reply(res, { lease, expiresAt: new Date(Date.now() + 20000).toISOString() });
    },
    run: (res: ServerResponse) => {
      reply(res, success);
    },
    health: (res: ServerResponse) => {
      reply(res, { healthy: true, auth: 'signed_in', quota: null });
    },
  };
  const server = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    if (req.url === '/imt/lease' && Buffer.byteLength(raw) > 4096)
      return reply(res, { error: 'input_too_large' }, 413);
    calls.push({
      path: req.url!,
      auth: req.headers.authorization,
      body: raw ? JSON.parse(raw) : {},
    });
    if (req.url === '/imt/lease') fake.lease(res);
    else if (req.url === '/imt/run') fake.run(res);
    else if (req.url === '/health') fake.health(res);
    else reply(res, {}, 404);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert(address && typeof address !== 'string');
  process.env.AGY_BRIDGE_TOKEN = token;
  process.env.AGY_BRIDGE_URL = 'http://127.0.0.1:' + address.port;
  const dir = mkdtempSync(resolve('.tmp-agy-'));
  const { app, db, secrets } = createApp({
    dataDir: dir,
    runJobs: false,
    fetchText: async () => 'User-agent: *\nAllow: /',
    fetchWebsite: async (url) => ({
      url,
      content: 'Pump Works manufactures industrial pumps.',
      links: [],
      truncated: false,
    }),
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
    db.close();
    rmSync(dir, { recursive: true, force: true });
    for (const key of [
      'AGY_BRIDGE_URL',
      'AGY_BRIDGE_TOKEN',
      'IMT_AGY_PROJECTS',
      'IMT_INHOUSE_PROJECTS',
      'IMT_FUNDING_MODE',
      'LLM_API_KEY',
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
  const job = jobToken();
  const config = projectConfig(db, secrets, op, 1, op, job);
  const run = (input: unknown = {}) => generate(config, 'rules', input, options);
  return { db, secrets, app, uid, job, config, run, calls, fake };
}

test('qualification leases with reserve, sends inner schema and bearer, meters actual agy model and four token counts at $0', async (t) => {
  const { config, calls, db } = await fixture(t);
  const metered = meteredGenerate(db, generateData, { feature: op, projectId: 1, op });
  const reports: unknown[] = [];
  assert.deepEqual(
    await metered(config, 'rules', { id: 1 }, { ...options, onUsage: (u) => reports.push(u) }),
    success.data,
  );
  assert.deepEqual(calls, [
    {
      path: '/imt/lease',
      auth: 'Bearer ' + token,
      body: { op, reserve: { weekly: 0.3, fiveHour: 0.18 } },
    },
    {
      path: '/imt/run',
      auth: 'Bearer ' + token,
      body: {
        op,
        lease,
        system: 'rules',
        schema: format.json_schema.schema,
        input: { manifest: 'input.json', parts: [{ name: 'input.json', text: '{"id":1}' }] },
      },
    },
  ]);
  assert.deepEqual(reports, [
    { model: 'agy/' + model, input_tokens: 33, output_tokens: 11, thinking: 7, cache_read: 3 },
  ]);
  assert.deepEqual(
    db
      .prepare(
        'SELECT provider,model,funding,input_tokens,output_tokens,cost_micros,cost_source FROM ai_usage_events',
      )
      .get(),
    {
      provider: 'agy',
      model: 'agy/' + model,
      funding: 'agy',
      input_tokens: 33,
      output_tokens: 11,
      cost_micros: 0,
      cost_source: 'none',
    },
  );
  assert.equal(db.prepare('SELECT count(*) FROM qualification_charges').pluck().get(), 0);
});

test('agy rejects embedded bridge and saved credentials before reporting usage', async (t) => {
  const { fake, db, secrets } = await fixture(t);
  const saved = 'private-key-1234';
  db.prepare("UPDATE project_ai_settings SET tavily_key=? WHERE project_id=1").run(
    secrets.encrypt(saved),
  );
  const config = projectConfig(db, secrets, op, 1, op);
  const call = meteredGenerate(db, generateData, { feature: op, projectId: 1, op });
  for (const secret of [token, saved]) {
    fake.run = (res) => {
      reply(res, { ...success, model: 'model-' + secret.toUpperCase() });
    };
    await assert.rejects(
      call(config, 'rules', {}, options),
      (e) => e instanceof AiUnavailable && e.code === 'agy_failed',
    );
  }
  assert.equal(db.prepare('SELECT count(*) FROM ai_usage_events').pluck().get(), 0);
});

test('revoking a grant during the lease prevents run', async (t) => {
  const { fake, calls, run } = await fixture(t);
  const grant = fake.lease;
  fake.lease = (res) => {
    delete process.env.IMT_AGY_PROJECTS;
    grant(res);
  };
  await assert.rejects(run(), (e) => e instanceof AiUnavailable && e.code === 'not_allowed');
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/imt/lease'],
  );
});

test('a full bridge queue or a source change while waiting never starts a run or a paid retry', async (t) => {
  const { fake, calls, run, db } = await fixture(t);
  const grant = fake.lease;
  fake.lease = (res) => {
    reply(res, { error: 'busy' }, 503);
  };
  await assert.rejects(run(), (e) => e instanceof AiUnavailable && e.code === 'busy');
  fake.lease = (res) => {
    db.prepare("UPDATE project_ai_settings SET source='workspace_key' WHERE project_id=1").run();
    grant(res);
  };
  await assert.rejects(run(), (e) => e instanceof AiUnavailable && e.code === 'settings_changed');
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/imt/lease', '/imt/lease', '/imt/lease'],
    'a full queue is tried twice, a changed source once',
  );
});

test('failed runs record only returned usage and non-schema calls parse JSON text', async (t) => {
  const { config, fake, db } = await fixture(t);
  const call = meteredGenerate(db, generateData, { feature: op, projectId: 1, op });
  const invoke = () => call(config, 'rules', {}, { op });
  fake.run = (res) => {
    reply(res, { error: 'agy_failed' }, 502);
  };
  await assert.rejects(invoke(), AiUnavailable);
  const events = db.prepare('SELECT model,funding,cost_micros,input_tokens FROM ai_usage_events');
  assert.deepEqual(events.all(), []);
  fake.run = (res) => {
    reply(res, { ...success, data: undefined, text: 'not JSON' });
  };
  await assert.rejects(invoke(), (e) => e instanceof AiUnavailable && e.code === 'agy_failed');
  assert.deepEqual(events.all(), [
    { model: 'agy/' + model, funding: 'agy', cost_micros: 0, input_tokens: 2 * usage.input },
  ], 'both tries were used');
  fake.run = (res) => {
    reply(res, { ...success, data: undefined, text: '{"ok":true}' });
  };
  assert.deepEqual(await invoke(), success.data);
});

test('bridge errors map to safe AiUnavailable codes, including expired leases and 413', async (t) => {
  const { fake, run } = await fixture(t);
  for (const [error, status, expected = error] of [
    ['busy', 503],
    ['busy', 409],
    ['agy_failed', 502],
    ['cancelled', 409],
    ['signed_out', 409],
    ['quota_unknown', 503],
    ['quota_exhausted', 429],
    ['quota_reserved', 429],
    ['timeout', 504],
    ['unreachable', 503],
    ['input_too_large', 413],
    ['bad_request', 400, 'agy_failed'],
    ['unauthorized', 401, 'unreachable'],
    ['not_found', 404, 'unreachable'],
    ['private', 413, 'input_too_large'],
  ] as const) {
    fake.run = (res) => {
      reply(res, { error, message: 'private' }, status);
    };
    await assert.rejects(
      run(),
      (e) => e instanceof AiUnavailable && e.code === expected && !e.message.includes('private'),
      error,
    );
  }
});

test('125 s lease and 285 s run reply complete, 310 s run aborts', async (t) => {
  const { fake, run } = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const grant = fake.lease;
  fake.lease = (res) => {
    t.mock.timers.tick(125000);
    grant(res);
  };
  fake.run = (res) => {
    t.mock.timers.tick(285000);
    reply(res, success);
  };
  assert.equal((await run()).model, 'agy/' + model);
  fake.run = () => t.mock.timers.tick(310000);
  await assert.rejects(run(), (e) => e instanceof AiUnavailable && e.code === 'timeout');
});

test('job cancellation closes the in-flight request', async (t) => {
  const { fake, run, job } = await fixture(t);
  const closed = new Promise<void>((done) => {
    fake.run = (res) => {
      res.once('close', done);
      job.cancel();
    };
  });
  await assert.rejects(run(), (e) => e instanceof AiUnavailable && e.code === 'cancelled');
  await closed;
});

test('redirects are refused and responses are bounded to 1 MiB', async (t) => {
  const { fake, run, calls } = await fixture(t);
  fake.lease = (res) => {
    res.writeHead(307, { location: '/imt/run' }).end();
  };
  await assert.rejects(run(), AiUnavailable);
  assert.deepEqual(calls.map((c) => c.path), ['/imt/lease', '/imt/lease'], 'tried twice, never redirected');
  fake.lease = (res) => {
    reply(res, { lease, pad: 'z'.repeat(1024 * 1024) });
  };
  await assert.rejects(run(), AiUnavailable);
  assert.equal(calls.length, 4);
});

test('legal maximum multilingual training, feedback and 40 rules fail before lease with input_too_large', async (t) => {
  const { run, calls, config } = await fixture(t);
  const rules = Array.from({ length: 20 }, (_, i) => String(i).padStart(2, '0') + '文'.repeat(798));
  const approved_training = {
    sources: Array.from({ length: 3 }, (_, i) => ({ content: String(i) + '文'.repeat(39999) })),
    feedback: Array.from({ length: 50 }, () => ({ notes: '文'.repeat(4000) })),
    rubric: { summary: '例', criteria: rules, exclusions: rules },
  };
  await assert.rejects(
    run({ approved_training }),
    (e) =>
      e instanceof AiUnavailable &&
      e.code === 'input_too_large' &&
      e.status === 413 &&
      !/key/i.test(e.message),
  );
  for (const attempt of [
    () => run(Array(256).fill('\n'.repeat(600))),
    () => generate(config, '界'.repeat(20481), {}, options),
    () => generate(config, '\u0001'.repeat(61440), { text: '"'.repeat(1020000) }, options),
  ]) {
    await assert.rejects(
      attempt(),
      (e) => e instanceof AiUnavailable && e.code === 'input_too_large',
    );
  }
  assert.equal(calls.length, 0);
});

test('workspace and client routes never reach agy, invalid grants warn once and missing bridge disables grants', async (t) => {
  const { db, secrets, uid, calls } = await fixture(t);
  db.prepare("UPDATE project_ai_settings SET source='workspace_key' WHERE project_id=1").run();
  process.env.LLM_API_KEY = 'fake-workspace';
  const config = projectConfig(db, secrets, op, 1, op);
  assert.equal(config.provider, 'openai_compatible');
  await generate(config, 'rules', {}, options, async () => ({
    status: 200,
    url: 'https://example.org',
    contentType: 'application/json',
    text: JSON.stringify({ choices: [{ message: { content: '{}' } }] }),
  }));
  const warn = t.mock.method(console, 'warn', () => {});
  delete process.env.IMT_INHOUSE_PROJECTS;
  for (let i = 0; i < 2; i++) assert.equal(agyGranted({ ai_uid: uid }), false);
  assert.equal(warn.mock.calls.length, 1);
  db.prepare("UPDATE project_ai_settings SET source='agy' WHERE project_id=1").run();
  assert.equal(resolveProjectAi(db, secrets, op, 1, op).ok, false);
  process.env.IMT_INHOUSE_PROJECTS = uid;
  delete process.env.AGY_BRIDGE_TOKEN;
  assert.equal(agyGranted({ ai_uid: uid }), false);
  process.env.AGY_BRIDGE_TOKEN = token;
  delete process.env.AGY_BRIDGE_URL;
  assert.equal(agyGranted({ ai_uid: uid }), false);
  assert.equal(calls.length, 0);
});

test('/api/agy/quota requires live membership including View as, and runJobs false never polls', async (t) => {
  const { app, db, calls } = await fixture(t);
  db.prepare(
    "INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at) VALUES(2,'sales','Sales','sales','unused',1,?)",
  ).run(now());
  for (const id of [1, 2])
    db.prepare(
      "INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,'csrf',?)",
    ).run(hash(String(id).repeat(64)), id, Date.now() + 3600000);
  const get = (id: number) =>
    request(app)
      .get('/api/agy/quota')
      .set('Cookie', 'innovista_session=' + String(id).repeat(64));
  await get(1)
    .expect(200)
    .expect('Cache-Control', /no-store/);
  await get(2).expect(403);
  db.prepare('UPDATE sessions SET view_as_account_id=2 WHERE account_id=1').run();
  await get(1).expect(403);
  db.prepare(
    "INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(1,2,'Manager',?)",
  ).run(now());
  for (const id of [1, 2]) {
    const res = await get(id).expect(200);
    assert(!res.text.includes(token));
    assert.deepEqual(res.body.projects, [{ id: 1, reserve: { weekly: 0.3, fiveHour: 0.18 } }]);
  }
  const projects = await request(app)
    .get('/api/projects')
    .set('Cookie', 'innovista_session=' + '2'.repeat(64))
    .expect(200);
  assert.equal(projects.body[0].uses_agy, true);
  assert(!projects.text.includes(token));
  db.prepare('UPDATE projects SET archived_at=? WHERE id=1').run(now());
  await get(2).expect(403);
  assert.equal(calls.length, 0);
});

test('health poll saves only newer snapshots and local reserve blocks before lease', async (t) => {
  const { db, run, fake, calls } = await fixture(t);
  // At work all day, so the time of the test run does not open the reserve.
  db.exec(`INSERT INTO settings(key,value) VALUES('team_hours','{"start":0,"end":24,"zone":"UTC"}')`);
  const at = Date.now();
  const bucket = { remaining: 0.3, resetsAt: new Date(at + 3600000).toISOString() };
  const snapshot = { weekly: bucket, fiveHour: bucket, observedAt: new Date(at).toISOString() };
  fake.health = (res) => {
    reply(res, { auth: 'signed_in', healthy: true, quota: snapshot });
  };
  const stop = startQuotaPoller(db);
  try {
    for (let i = 0; i < 100 && !readQuota(db); i++)
      await new Promise((done) => setTimeout(done, 20));
    assert.deepEqual(readQuota(db), snapshot);
    rememberQuota(db, {
      ...snapshot,
      weekly: { ...bucket, remaining: 1 },
      observedAt: new Date(at - 1000).toISOString(),
    });
    assert.deepEqual(readQuota(db), snapshot);
    await assert.rejects(
      run(),
      (e) =>
        e instanceof AiUnavailable && e.code === 'quota_reserved' && e.resetsAt === bucket.resetsAt,
    );
    assert.deepEqual(
      calls.map((c) => c.path),
      ['/health'],
    );
    assert.equal(calls[0].auth, 'Bearer ' + token);
  } finally {
    stop();
  }
});

test('the qualification endpoint saves the actual agy model and combined research usage', async (t) => {
  const { app, db, calls, fake } = await fixture(t);
  const headers = {
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': 'csrf',
    Cookie: 'innovista_session=' + '1'.repeat(64),
  };
  db.prepare(
    "INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,1,'csrf',?)",
  ).run(hash('1'.repeat(64)), Date.now() + 3600000);
  const rubric = {
    summary: 'Makers',
    criteria: ['Manufactures pumps'],
    exclusions: [],
    categories: [],
    questions: [],
  };
  const snapshot = {
    project: { name: 'Example', description: '', website: '' },
    rubric,
    sources: [],
  };
  db.prepare(
    "INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES(1,1,1,?,?,'Manager')",
  ).run(JSON.stringify(snapshot), now());
  db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=1').run();
  const { body } = await request(app)
    .post('/api/projects/1/leads')
    .set(headers)
    .send({ name: 'Pump Works', website: 'https://pumps.example.org' })
    .expect(201);
  fake.run = (res) => {
    const data =
      calls.at(-1)?.body.op === 'research'
        ? { fields: [], notes: [] }
        : {
            decision: 'QUALIFIED',
            score: 100,
            confidence: 90,
            summary: 'Makes pumps.',
            criteria: [
              {
                criterion: 'C1',
                outcome: 'MATCH',
                evidence: 'Pump Works manufactures industrial pumps.',
                source_ids: ['E2'],
              },
            ],
            exclusions: [],
            gaps: [],
            next_steps: [],
          };
    reply(res, { ...success, data });
  };
  const result = await request(app)
    .post('/api/projects/1/leads/' + body.id + '/qualify')
    .set(headers)
    .send({});
  assert.equal(result.status, 200, result.text);
  const runs = calls.filter((c) => c.path === '/imt/run');
  assert(runs.some((c) => c.body.op === 'qualification' && c.body.schema));
  assert.deepEqual(
    db
      .prepare(
        'SELECT provider,model,funding,input_tokens,output_tokens FROM qualification_runs WHERE project_id=1 AND lead_id=?',
      )
      .get(body.id),
    {
      provider: 'agy',
      model: 'agy/' + model,
      funding: 'agy',
      input_tokens: usage.input * runs.length,
      output_tokens: usage.output * runs.length,
    },
  );
  assert.equal(db.prepare('SELECT count(*) FROM qualification_charges').pluck().get(), 0);
});
