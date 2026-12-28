import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { generate as realGenerate, type AiConfig, type GenerateOptions } from '../server/ai';
import { createApp } from '../server/app';
import { passwordHash } from '../server/auth';
import { now } from '../server/database';
import { configKey } from '../server/assistant/settings';
import { recordStatus } from '../server/ai-settings';
import { saveProjectAi } from '../server/project-ai';
import { resolveProjectAi } from '../server/ai-task-config';
import { AiUnavailable } from '../server/ai-dispatch';
import { projectSearch } from '../server/project-search';
import { localConfig } from '../scripts/assistant-eval';

const ENV_KEYS = [
  'IMT_FUNDING_MODE',
  'IMT_INHOUSE_PROJECTS',
  'IMT_AGY_PROJECTS',
  'IMT_AI_SUSPENDED',
  'IMT_ASSISTANT_CHAT',
  'IMT_ASSISTANT_TESTED',
  'LLM_API_KEY',
  'OPENROUTER_API_KEY',
  'TAVILY_API_KEY',
  'GOOGLE_PLACES_API_KEY',
  'AGY_BRIDGE_TOKEN',
  'AGY_BRIDGE_URL',
] as const;

const ORIGIN = 'https://imt.example.org';
const PASSWORD = 'Disposable-project-ai-2026';

interface RecordedCall {
  provider: AiConfig['provider'];
  preset: AiConfig['preset'];
  base_url: string;
  model: string;
  api_key: string;
  source: AiConfig['source'];
}

async function createFixture(
  t: TestContext,
  opts: {
    fundingMode?: 'strict' | 'workspace';
    generateImpl?: (
      config: AiConfig,
      system: string,
      input: unknown,
      options: GenerateOptions,
    ) => Promise<unknown>;
  } = {},
) {
  const prevEnv = new Map<string, string | undefined>();
  for (const k of ENV_KEYS) {
    prevEnv.set(k, process.env[k]);
    delete process.env[k];
  }
  if (opts.fundingMode) process.env.IMT_FUNDING_MODE = opts.fundingMode;
  process.env.LLM_API_KEY = 'workspace-env-secret-9999';
  process.env.OPENROUTER_API_KEY = 'workspace-openrouter-secret-8888';

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-project-ai-routes-'));
  const sent: RecordedCall[] = [];
  const state = createApp({
    dataDir: dir,
    runJobs: false,
    origin: ORIGIN,
    generate: async (config, system, input, options) => {
      assert(config.provider !== 'agy');
      sent.push({
        provider: config.provider,
        preset: config.preset,
        base_url: config.base_url,
        model: config.model,
        api_key: config.api_key,
        source: config.source,
      });
      if (opts.generateImpl) return opts.generateImpl(config, system, input, options);
      return { ok: true };
    },
  });
  const { app, db, secrets } = state;

  t.after(() => {
    for (const [k, v] of prevEnv) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const stamp = now();
  const pw = await passwordHash(PASSWORD);
  const users = [
    ['manager', 'Manager', 'admin'],
    ['bda', 'Project BDA', 'researcher'],
    ['sales', 'Project Sales', 'sales'],
    ['outsider', 'Outsider BDA', 'researcher'],
  ] as const;
  for (const [idx, [username, name, role]] of users.entries()) {
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
       VALUES(?,?,?,?,?,1,?)`,
    ).run(idx + 1, username, name, role, pw, stamp);
  }

  // Project 1: active client project (not in-house in strict mode)
  // Project 2: archived project
  // Project 3: active in-house project (when strict mode lists its uid)
  // Project 4: active project unassigned to BDA/Sales (for View as membership isolation)
  for (const id of [1, 2, 3, 4]) {
    db.prepare(
      'INSERT INTO projects(id,name,created_at,updated_at,archived_at) VALUES(?,?,?,?,?)',
    ).run(id, 'Project ' + id, stamp, stamp, id === 2 ? stamp : null);
  }
  for (const projectId of [1, 2, 3]) {
    for (const accountId of [2, 3]) {
      db.prepare(
        'INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(?,?,?,?)',
      ).run(projectId, accountId, 'Manager', stamp);
    }
  }
  db.prepare(
    'INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(4,4,?,?)',
  ).run('Manager', stamp);

  db.prepare("INSERT INTO assistant_members VALUES(1,2,'Manager',?)").run(stamp);
  // Configure a distinct workspace key in settings so we can prove project test never touches it.
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('provider','openai_compatible')").run();
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('preset','openai')").run();
  db.prepare(
    "INSERT OR REPLACE INTO settings(key,value) VALUES('base_url','https://api.openai.com/v1')",
  ).run();
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('model','gpt-workspace-only')").run();
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('api_key',?)").run(
    secrets.encrypt('sk-workspace-saved-secret-7777'),
  );

  const uid = (id: number) =>
    String(db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(id));

  if (opts.fundingMode === 'strict') {
    process.env.IMT_INHOUSE_PROJECTS = uid(3);
  }

  type Session = { cookie: string; csrf: string };
  const client = request(app);

  function req(
    method: 'get' | 'put' | 'post' | 'delete',
    url: string,
    session?: Session,
    extra: { omitCsrf?: boolean; badCsrf?: boolean; omitRequestedWith?: boolean } = {},
  ) {
    const r = client[method](url)
      .set('Host', new URL(ORIGIN).host)
      .set('Origin', ORIGIN);
    if (!extra.omitRequestedWith) r.set('X-Requested-With', 'Innovista');
    if (session) {
      r.set('Cookie', session.cookie);
      if (!extra.omitCsrf) r.set('X-CSRF-Token', extra.badCsrf ? 'wrong-csrf-token' : session.csrf);
    }
    return r;
  }

  async function login(username: string, viewAs?: number): Promise<Session> {
    const res = await req('post', '/api/auth/login')
      .send({ username, password: PASSWORD })
      .expect(200);
    const session = {
      cookie: res.headers['set-cookie'][0].split(';')[0],
      csrf: res.body.csrf_token as string,
    };
    if (viewAs) {
      await req('post', '/api/admin/view-as', session).send({ account_id: viewAs }).expect(200);
    }
    return session;
  }

  const sessions = {
    manager: await login('manager'),
    bda: await login('bda'),
    sales: await login('sales'),
    outsider: await login('outsider'),
    viewAsBda: await login('manager', 2),
    viewAsSales: await login('manager', 3),
  };

  return { app, db, secrets, sent, uid, req, sessions };
}

test('Project AI routes enforce role boundaries, Sales read access, View as hiding, CSRF, and archived 409', async (t) => {
  const { db, secrets, req, sessions, uid } = await createFixture(t, { fundingMode: 'strict' });

  // Seed keys on project 1 so we can verify previews are visible ONLY to Managers (outside View as).
  const rawApi = 'sk-or-v1-client-secret-key-1234';
  const rawTavily = 'tvly-dev-client-search-key-5678';
  const rawPlaces = 'AIzaSyClientPlacesSecret9012';
  saveProjectAi(
    db,
    secrets,
    1,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: rawApi,
      tavily_key: rawTavily,
      places_key: rawPlaces,
      revision: 0,
    },
    { id: 1, name: 'Manager', role: 'admin' },
  );

  // Anonymous -> 401 across all three routes.
  await req('get', '/api/projects/1/ai').expect(401);
  await req('put', '/api/projects/1/ai').send({ source: 'project_key', revision: 1 }).expect(401);
  await req('post', '/api/projects/1/ai/test').send({}).expect(401);

  // Manager -> GET 200 with masked previews (never raw keys).
  const managerRes = await req('get', '/api/projects/1/ai', sessions.manager).expect(200);
  assert.equal(managerRes.body.source, 'project_key');
  assert.equal(managerRes.body.api_key_preview, '••••1234');
  assert.equal(managerRes.body.tavily_key_preview, '••••5678');
  assert.equal(managerRes.body.places_key_preview, '••••9012');
  assert.equal(managerRes.body.ai_ready, true);
  for (const raw of [rawApi, rawTavily, rawPlaces]) {
    assert.ok(!JSON.stringify(managerRes.body).includes(raw), 'Manager GET leaked raw key');
  }

  // BDA, Sales, View as BDA, View as Sales -> GET 200 summary ONLY (no previews, no secrets); PUT & test -> 403.
  for (const [label, session] of [
    ['BDA', sessions.bda],
    ['Sales', sessions.sales],
    ['View as BDA', sessions.viewAsBda],
    ['View as Sales', sessions.viewAsSales],
  ] as const) {
    const summary = await req('get', '/api/projects/1/ai', session).expect(200);
    assert.equal(summary.body.source, 'project_key', `${label} should read source`);
    assert.equal(summary.body.has_api_key, true, `${label} should read has_api_key`);
    assert.equal('api_key_preview' in summary.body, false, `${label} must not see api_key_preview`);
    assert.equal(
      'tavily_key_preview' in summary.body,
      false,
      `${label} must not see tavily_key_preview`,
    );
    assert.equal(
      'places_key_preview' in summary.body,
      false,
      `${label} must not see places_key_preview`,
    );
    const blob = JSON.stringify(summary.body);
    for (const needle of [rawApi, rawTavily, rawPlaces, '••••1234', '••••5678', '••••9012']) {
      assert.ok(!blob.includes(needle), `${label} GET leaked ${needle}`);
    }
    await req('put', '/api/projects/1/ai', session)
      .send({ source: 'project_key', revision: 1 })
      .expect(403);
    await req('post', '/api/projects/1/ai/test', session).send({}).expect(403);
  }

  // Outsider -> GET 404 (membership hidden), PUT & test -> 403 (role-first).
  await req('get', '/api/projects/1/ai', sessions.outsider).expect(404);
  await req('put', '/api/projects/1/ai', sessions.outsider)
    .send({ source: 'project_key', revision: 1 })
    .expect(403);
  await req('post', '/api/projects/1/ai/test', sessions.outsider).send({}).expect(403);

  // View as BDA cannot inspect a project the viewed BDA is not assigned to (project 4 -> 404).
  await req('get', '/api/projects/4/ai', sessions.viewAsBda).expect(404);

  // CSRF & X-Requested-With checks on PUT and POST /test.
  await req('put', '/api/projects/1/ai', sessions.manager, { omitCsrf: true })
    .send({ source: 'project_key', revision: 1 })
    .expect(403);
  await req('put', '/api/projects/1/ai', sessions.manager, { badCsrf: true })
    .send({ source: 'project_key', revision: 1 })
    .expect(403);
  await req('put', '/api/projects/1/ai', sessions.manager, { omitRequestedWith: true })
    .send({ source: 'project_key', revision: 1 })
    .expect(403);
  await req('post', '/api/projects/1/ai/test', sessions.manager, { omitCsrf: true })
    .send({})
    .expect(403);
  await req('post', '/api/projects/1/ai/test', sessions.manager, { badCsrf: true })
    .send({})
    .expect(403);
  await req('post', '/api/projects/1/ai/test', sessions.manager, { omitRequestedWith: true })
    .send({})
    .expect(403);

  // Archived project (project 2): GET 200, PUT 409, POST /test 409.
  await req('get', '/api/projects/2/ai', sessions.manager).expect(200);
  await req('put', '/api/projects/2/ai', sessions.manager)
    .send({ source: 'project_key', ai_uid: uid(2), revision: 0 })
    .expect(409);
  await req('post', '/api/projects/2/ai/test', sessions.manager).send({}).expect(409);
});

test('Strict clients refuse workspace keys on save and after rotation', async (t) => {
  const { db, secrets, req, sessions, uid } = await createFixture(t, { fundingMode: 'strict' });
  const message = "That key is Innovista's own key. Use the client's key.";
  const save = (fields: object) => req('put', '/api/projects/1/ai', sessions.manager).send({
    source: 'project_key', provider: 'openai_compatible', preset: 'openai',
    model: 'client-model', ai_uid: uid(1), revision: 0, ...fields,
  });
  const rotate = (field: string, key: string) =>
    db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(field, secrets.encrypt(key));
  rotate('tavily_api_key', 'saved-search-workspace');
  rotate('google_places_api_key', 'saved-places-workspace');
  for (const fields of [
    { api_key: 'sk-workspace-saved- secret-7777' },
    { api_key: 'prefix-workspace-env-secret-9999' },
    { tavily_key: 'saved-search-workspace' },
    { places_key: 'saved-places-workspace-suffix' },
    { places_key: 'workspace-openrouter-secret-8888' },
  ]) {
    const refusal = await save(fields).expect(400);
    assert.equal(refusal.body.error, message);
  }
  const client = {
    api_key: 'client-generation-key',
    tavily_key: 'client-tavily-key',
    places_key: 'client-places-key',
  };
  await save(client).expect(200);
  assert.equal(resolveProjectAi(db, secrets, 'qualification', 1, 'qualification').ok, true);
  assert.equal(projectSearch(db, secrets, 1).placesKey, client.places_key);
  const evalConfig = () => localConfig(path.dirname(db.name), uid(1));
  assert.equal(evalConfig().api_key, client.api_key);
  rotate('api_key', client.api_key);
  assert.throws(evalConfig, { code: 'no_project_key', message });
  assert.deepEqual(resolveProjectAi(db, secrets, 'qualification', 1, 'qualification'), {
    ok: false, reason: 'no_project_key', message,
  });
  assert.equal((await save({ revision: 1 }).expect(400)).body.error, message);
  await save({ revision: 1, clear_api_key: true }).expect(200);
  for (const [name, key] of [
    ['TAVILY_API_KEY', client.tavily_key],
    ['GOOGLE_PLACES_API_KEY', client.places_key],
  ]) {
    process.env[name] = key;
    assert.throws(() => projectSearch(db, secrets, 1), (e) =>
      e instanceof AiUnavailable && e.code === 'no_project_key' && e.message === message);
    delete process.env[name];
  }
});

test('Workspace models, task overrides and endpoints refuse saved keys and bridge tokens', async (t) => {
  const { db, req, sessions, uid, sent } = await createFixture(t, { fundingMode: 'strict' });
  const key = 'opaque-client-secret';
  process.env.AGY_BRIDGE_TOKEN = 'opaque-bridge-secret';
  await req('put', '/api/projects/1/ai', sessions.manager)
    .send({ source: 'project_key', ai_uid: uid(1), revision: 0, places_key: key })
    .expect(200);
  const tasks = (await req('get', '/api/settings/ai-tasks', sessions.manager).expect(200)).body;
  const before = db.prepare('SELECT COUNT(*) FROM audit_events').pluck().get();
  for (const secret of [key, process.env.AGY_BRIDGE_TOKEN]) {
    const model = 'vendor/' + secret + '-v1';
    const base_url = 'https://provider.example.com/' + secret.replace(/-/g, '%2D');
    const provider = 'openai_compatible';
    await req('put', '/api/settings/llm', sessions.manager).send({ provider, model }).expect(400);
    await req('put', '/api/settings/jev', sessions.manager).send({ model: 'typesafe/' + secret }).expect(400);
    await req('put', '/api/settings/ai-cost/prices', sessions.manager)
      .send({ prices: { [model]: { in_per_m: 1, out_per_m: 2 } } }).expect(400);
    await req('put', '/api/settings/llm', sessions.manager)
      .send({ provider, preset: 'custom', model: 'valid', base_url, api_key: 'new-key' }).expect(400);
    await req('post', '/api/settings/llm/test', sessions.manager)
      .send({ provider, base_url, api_key: 'new-key' }).expect(400);
    await req('put', '/api/settings/ai-tasks', sessions.manager)
      .send({ revision: tasks.revision, tasks: { ...tasks.tasks, writing: model } }).expect(400);
    assert.equal(db.prepare('SELECT COUNT(*) FROM settings WHERE instr(value, ?)').pluck().get(secret), 0);
  }
  assert.equal(db.prepare('SELECT COUNT(*) FROM audit_events').pluck().get(), before);
  assert.equal(sent.length, 0);
});

test('Project connection tests reject missing or stale identity and revision before dispatch', async (t) => {
  const { req, sessions, uid, sent } = await createFixture(t, { fundingMode: 'strict' });
  const ai_uid = uid(1);
  const path = '/api/projects/1/ai';
  for (const revision of [0, 1]) {
    await req('put', path, sessions.manager).send({
      source: 'project_key', provider: 'openai_compatible', preset: 'openai',
      api_key: 'client-credential-' + revision, model: 'client-model', ai_uid, revision,
    }).expect(200);
  }
  const check = (body: object) => req('post', path + '/test', sessions.manager).send(body);
  await check({ ai_uid }).expect(400);
  await check({ revision: 2 }).expect(400);
  await check({ ai_uid, revision: 1 }).expect(409);
  await check({ ai_uid: uid(4), revision: 2 }).expect(409);
  assert.equal(sent.length, 0);
  await check({ ai_uid, revision: 2 }).expect(200);
  assert.equal(sent[0].api_key, 'client-credential-1');
});

test('POST /api/projects/:id/ai/test uses saved project key at its bound endpoint through guard and never touches workspace status', async (t) => {
  let shouldFail = false;
  const { db, req, sessions, sent, uid } = await createFixture(t, {
    fundingMode: 'strict',
    generateImpl: async () => {
      if (shouldFail) throw new Error('Simulated provider refusal');
      return { ok: true };
    },
  });

  // Record a workspace llm_status snapshot before any project test runs.
  const workspaceConfig: AiConfig = {
    provider: 'openai_compatible',
    preset: 'openai',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-workspace-only',
    api_key: 'sk-workspace-saved-secret-7777',
    source: 'database',
  };
  recordStatus(db, workspaceConfig, { ok: true, message: 'Workspace OK', latency_ms: 42 });
  const workspaceStatusBefore = db
    .prepare("SELECT value FROM settings WHERE key='llm_status'")
    .pluck()
    .get();

  // Keyless client project (project 1) refuses test with 409 and sends zero requests.
  await req('post', '/api/projects/1/ai/test', sessions.manager).send({ ai_uid: uid(1), revision: 0 }).expect(409);
  // In-house project on workspace_key (project 3) refuses project-key test with 409 and never sends workspace key.
  await req('post', '/api/projects/3/ai/test', sessions.manager).send({ ai_uid: uid(3), revision: 0 }).expect(409);
  assert.equal(sent.length, 0);

  // Save a bound custom project key on project 1.
  const projectKey = 'sk-client-bound-secret-key-4321';
  const saved = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'custom',
      base_url: 'https://client-llm.example.com/v1',
      model: 'client-model-v1',
      api_key: projectKey,
      ai_uid: uid(1),
      revision: 0,
    })
    .expect(200);
  assert.equal(saved.body.api_key_preview, '••••4321');
  assert.ok(!JSON.stringify(saved.body).includes(projectKey));
  const identity = { ai_uid: saved.body.ai_uid, revision: saved.body.revision };

  // Attempting to override endpoint or key in POST /test body is refused (400) with zero requests.
  await req('post', '/api/projects/1/ai/test', sessions.manager)
    .send({ ...identity, base_url: 'https://evil.example.com/v1' })
    .expect(400);
  assert.equal(sent.length, 0);

  // Running POST /test succeeds using ONLY the saved project key at its bound endpoint.
  const testOk = await req('post', '/api/projects/1/ai/test', sessions.manager).send(identity).expect(200);
  assert.equal(testOk.body.ok, true);
  assert.equal(testOk.body.provider, 'openai_compatible');
  assert.equal(testOk.body.preset, 'custom');
  assert.equal(testOk.body.model, 'client-model-v1');
  assert.equal(typeof testOk.body.latency_ms, 'number');
  assert.ok(!JSON.stringify(testOk.body).includes(projectKey));
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    provider: 'openai_compatible',
    preset: 'custom',
    base_url: 'https://client-llm.example.com/v1',
    model: 'client-model-v1',
    api_key: projectKey,
    source: 'project',
  });
  assert.equal(
    db.prepare("SELECT value FROM settings WHERE key='llm_status'").pluck().get(),
    workspaceStatusBefore,
    'Successful project AI test must not modify workspace llm_status',
  );

  // A failing project AI test also must never modify workspace llm_status.
  shouldFail = true;
  const testFail = await req('post', '/api/projects/1/ai/test', sessions.manager).send(identity);
  assert.ok(testFail.status >= 400);
  assert.equal(
    db.prepare("SELECT value FROM settings WHERE key='llm_status'").pluck().get(),
    workspaceStatusBefore,
    'Failed project AI test must not modify workspace llm_status',
  );
  shouldFail = false;

  // IMT_AI_SUSPENDED=1 blocks test via dispatch guard before any transport call.
  const countBeforeSuspend = sent.length;
  process.env.IMT_AI_SUSPENDED = '1';
  await req('post', '/api/projects/1/ai/test', sessions.manager).send(identity).expect(409);
  assert.equal(sent.length, countBeforeSuspend);
  delete process.env.IMT_AI_SUSPENDED;

  // Tampering with base_url so it no longer matches key_binding blocks test before dispatch.
  db.prepare(
    "UPDATE project_ai_settings SET base_url='https://tampered.example.com/v1' WHERE project_id=1",
  ).run();
  await req('post', '/api/projects/1/ai/test', sessions.manager).send(identity).expect(409);
  assert.equal(sent.length, countBeforeSuspend);
});

test('Flow kit Codex is on by default and only a Manager can change it for an agy project', async (t) => {
  const { req, sessions, uid } = await createFixture(t, { fundingMode: 'strict' });
  process.env.IMT_AGY_PROJECTS = uid(3);
  process.env.AGY_BRIDGE_URL = 'http://127.0.0.1:8790';
  process.env.AGY_BRIDGE_TOKEN = 'fixture-token-only';
  const path = '/api/projects/3/ai';
  const initial = await req('get', path, sessions.manager).expect(200);
  assert.equal(initial.body.flow_kit_codex, true);
  const input = { source: 'agy', ai_uid: uid(3), revision: 0, flow_kit_codex: false };
  for (const session of [sessions.bda, sessions.sales, sessions.viewAsBda])
    await req('put', path, session).send(input).expect(403);
  await req('put', path, sessions.manager).send({ ...input, flow_kit_codex: 'false' }).expect(400);
  await req('put', path, sessions.manager).send(input).expect(200);
  const saved = await req('get', path, sessions.manager).expect(200);
  assert.equal(saved.body.flow_kit_codex, false);
  await req('put', path, sessions.manager).send({ ...input, flow_kit_codex: true }).expect(409);
});

test('Disallowed sources and agy reserve fields are absent on non-agy projects, search keys are never echoed, and Assistant switch refuses untested connections', async (t) => {
  const { db, req, sessions, uid } = await createFixture(t, { fundingMode: 'strict' });
  process.env.IMT_ASSISTANT_CHAT = '1';
  // Even if IMT_AGY_PROJECTS lists the uid, P1 has no bridge env so agy_granted is false.
  process.env.IMT_AGY_PROJECTS = uid(3);

  // Client project (project 1): only project_key allowed; agy reserve fields completely absent.
  const clientInitial = await req('get', '/api/projects/1/ai', sessions.manager).expect(200);
  assert.deepEqual(clientInitial.body.allowed_sources, ['project_key']);
  assert.equal(clientInitial.body.agy_granted, false);
  assert.equal('agy_reserve_weekly' in clientInitial.body, false);
  assert.equal('agy_reserve_5h' in clientInitial.body, false);
  assert.equal(clientInitial.body.assistant_enabled, false);
  assert.equal(clientInitial.body.assistant_tested, false);
  assert.equal(clientInitial.body.assistant_reason, 'no_key');

  // In-house project (project 3): workspace_key and project_key allowed; agy absent; reserve fields absent.
  const inHouseInitial = await req('get', '/api/projects/3/ai', sessions.manager).expect(200);
  assert.deepEqual(inHouseInitial.body.allowed_sources, ['workspace_key', 'project_key']);
  assert.equal(inHouseInitial.body.agy_granted, false);
  assert.equal('agy_reserve_weekly' in inHouseInitial.body, false);
  assert.equal('flow_kit_codex' in inHouseInitial.body, false);
  assert.equal('agy_reserve_5h' in inHouseInitial.body, false);

  // Disallowed sources and reserve writes refused with 403.
  await req('put', '/api/projects/1/ai', sessions.manager)
    .send({ source: 'workspace_key', ai_uid: uid(1), revision: 0 })
    .expect(403);
  await req('put', '/api/projects/3/ai', sessions.manager)
    .send({ source: 'agy', ai_uid: uid(3), revision: 0 })
    .expect(403);
  await req('put', '/api/projects/3/ai', sessions.manager)
    .send({ source: 'workspace_key', agy_reserve_weekly: 0.25, ai_uid: uid(3), revision: 0 })
    .expect(403);
  await req('put', '/api/projects/3/ai', sessions.manager)
    .send({ source: 'workspace_key', flow_kit_codex: true, ai_uid: uid(3), revision: 0 })
    .expect(403);

  // Save project key + search keys on client project with an UNTESTED model.
  const rawApi = 'sk-or-v1-untested-client-key-2468';
  const rawTavily = 'tvly-dev-untested-search-key-1357';
  const rawPlaces = 'AIzaSyUntestedPlacesKey9753';

  // Turning on Assistant with an untested connection MUST be refused (400).
  const refusedUntested = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: rawApi,
      assistant_enabled: true,
      ai_uid: uid(1),
      revision: 0,
    })
    .expect(400);
  assert.match(refusedUntested.body.error, /not passed the Assistant test/i);

  // Turning on Assistant with Gemini (wrong provider) MUST also be refused (400).
  await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'gemini',
      preset: 'gemini',
      model: 'gemini-2.5-flash',
      api_key: 'AIzaSyClientGeminiSecretKey1122',
      assistant_enabled: true,
      ai_uid: uid(1),
      revision: 0,
    })
    .expect(400);

  // Saving keys with assistant_enabled: false and unchanged default 5,000,000 budget succeeds,
  // never echoes search or API keys, and reports untested_model.
  const savedKeys = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: rawApi,
      tavily_key: rawTavily,
      places_key: rawPlaces,
      assistant_enabled: false,
      assistant_monthly_tokens: 5_000_000,
      ai_uid: uid(1),
      revision: 0,
    })
    .expect(200);
  assert.equal(savedKeys.body.assistant_monthly_tokens, 5_000_000);
  assert.equal(savedKeys.body.has_tavily_key, true);
  assert.equal(savedKeys.body.has_places_key, true);
  assert.equal(savedKeys.body.tavily_key_preview, '••••1357');
  assert.equal(savedKeys.body.places_key_preview, '••••9753');
  assert.equal(savedKeys.body.assistant_enabled, false);
  assert.equal(savedKeys.body.assistant_tested, false);
  assert.equal(savedKeys.body.assistant_reason, 'untested_model');
  assert.equal('agy_reserve_weekly' in savedKeys.body, false);
  assert.equal('agy_reserve_5h' in savedKeys.body, false);
  for (const raw of [rawApi, rawTavily, rawPlaces]) {
    assert.ok(!JSON.stringify(savedKeys.body).includes(raw), 'PUT response echoed raw secret');
  }

  // Assistant status route also reports not ready / untested_model while untested.
  const statusUntested = await req('get', '/api/projects/1/assistant/status', sessions.manager).expect(
    200,
  );
  assert.deepEqual(statusUntested.body, { ready: false, reason: 'untested_model' });

  // Trying to turn on Assistant while still untested is refused (400).
  await req('put', '/api/projects/1/ai', sessions.manager)
    .send({ source: 'project_key', assistant_enabled: true, ai_uid: uid(1), revision: 1 })
    .expect(400);

  // Once the project's connection hash is listed in IMT_ASSISTANT_TESTED, GET shows assistant_tested=true
  // and reason='off', and turning on Assistant succeeds!
  const testedHash = configKey({
    provider: 'openai_compatible',
    preset: 'openrouter',
    base_url: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4.1-mini',
    api_key: rawApi,
    source: 'project',
  });
  process.env.IMT_ASSISTANT_TESTED = 'other-hash, ' + testedHash;

  const afterTestList = await req('get', '/api/projects/1/ai', sessions.manager).expect(200);
  assert.equal(afterTestList.body.assistant_tested, true);
  assert.equal(afterTestList.body.assistant_reason, 'off');
  assert.equal(afterTestList.body.assistant_ready, false);

  const statusOff = await req('get', '/api/projects/1/assistant/status', sessions.manager).expect(
    200,
  );
  assert.deepEqual(statusOff.body, { ready: false, reason: 'off' });

  const enabledRes = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      assistant_enabled: true,
      assistant_monthly_tokens: 3_000_000,
      ai_uid: uid(1),
      revision: 1,
    })
    .expect(200);
  assert.equal(enabledRes.body.assistant_enabled, true);
  assert.equal(enabledRes.body.assistant_monthly_tokens, 3_000_000);
  assert.equal(enabledRes.body.assistant_ready, true);
  assert.equal(enabledRes.body.assistant_reason, null);

  const statusReady = await req('get', '/api/projects/1/assistant/status', sessions.manager).expect(
    200,
  );
  assert.deepEqual(statusReady.body, { ready: true, reason: null });
  const statusBda = await req('get', '/api/projects/1/assistant/status', sessions.bda).expect(200);
  assert.deepEqual(statusBda.body, { ready: true });

  // Stale revision on PUT returns 409.
  await req('put', '/api/projects/1/ai', sessions.manager)
    .send({ source: 'project_key', assistant_enabled: false, ai_uid: uid(1), revision: 1 })
    .expect(409);

  // If a client project's stored source is no longer allowed (e.g., workspace_key after strict mode),
  // both GET /ai and GET /assistant/status report not ready.
  db.prepare("UPDATE project_ai_settings SET source='workspace_key' WHERE project_id=1").run();
  const disallowedAi = await req('get', '/api/projects/1/ai', sessions.manager).expect(200);
  assert.equal(disallowedAi.body.source_allowed, false);
  assert.equal(disallowedAi.body.ai_ready, false);
  assert.equal(disallowedAi.body.assistant_ready, false);
  assert.equal(disallowedAi.body.assistant_reason, 'no_key');
  const disallowedStatus = await req(
    'get',
    '/api/projects/1/assistant/status',
    sessions.manager,
  ).expect(200);
  assert.deepEqual(disallowedStatus.body, { ready: false, reason: 'no_key' });
});

test('PUT /api/projects/:id/ai requires ai_uid and blocks saving stale credentials onto a replacement project that reuses the numeric ID', async (t) => {
  const { db, req, sessions, uid } = await createFixture(t, { fundingMode: 'strict' });

  // Missing ai_uid is refused with 400.
  const missingUid = await req('put', '/api/projects/4/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: 'sk-or-v1-missing-uid-secret-1111',
      revision: 0,
    })
    .expect(400);
  assert.match(missingUid.body.error, /Project AI ID is required/i);

  // Wrong ai_uid is refused with 409 without saving anything.
  await req('put', '/api/projects/4/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: 'sk-or-v1-wrong-uid-secret-2222',
      ai_uid: 'deadbeefdeadbeefdeadbeefdeadbeef',
      revision: 0,
    })
    .expect(409);

  // Stale tab captures project 4's ai_uid and revision 0 before project 4 is deleted and replaced.
  const oldTab = await req('get', '/api/projects/4/ai', sessions.manager).expect(200);
  const oldUid = oldTab.body.ai_uid as string;
  assert.equal(oldTab.body.revision, 0);

  // Delete project 4 (the highest numeric ID) and insert a new project; SQLite reuses id = 4 with a new ai_uid.
  db.prepare('DELETE FROM project_members WHERE project_id=4').run();
  db.prepare('DELETE FROM projects WHERE id=4').run();
  const stamp = now();
  const replacementId = Number(
    db
      .prepare('INSERT INTO projects(name,created_at,updated_at) VALUES(?,?,?)')
      .run('Replacement Client', stamp, stamp).lastInsertRowid,
  );
  assert.equal(replacementId, 4, 'SQLite should reuse deleted highest project ID');
  const replacementUid = uid(4);
  assert.notEqual(replacementUid, oldUid, 'replacement project must receive a fresh ai_uid');

  // Submitting the stale tab's credentials (old ai_uid, matching revision 0) MUST return 409 and write nothing.
  const staleRes = await req('put', '/api/projects/4/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: 'sk-or-v1-previous-client-secret-3333',
      ai_uid: oldUid,
      revision: 0,
    })
    .expect(409);
  assert.match(staleRes.body.error, /refresh before saving/i);
  assert.equal(
    db.prepare('SELECT COUNT(*) FROM project_ai_settings WHERE project_id=4').pluck().get(),
    0,
    'replacement project must not receive credentials from a stale tab',
  );

  // Saving with the replacement project's fresh ai_uid succeeds.
  const freshSave = await req('put', '/api/projects/4/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: 'sk-or-v1-replacement-client-secret-4444',
      ai_uid: replacementUid,
      revision: 0,
    })
    .expect(200);
  assert.equal(freshSave.body.ai_uid, replacementUid);
  assert.equal(freshSave.body.api_key_preview, '••••4444');
});

test('POST /api/projects/:id/ai/test returns the saved validated model and refuses credential-containing provider model IDs before recording', async (t) => {
  let providerReportedModel = 'vendor/resolved-alias-2026';
  const { db, req, sessions, uid } = await createFixture(t, {
    fundingMode: 'strict',
    generateImpl: async (config, system, input, options) => {
      const result = await realGenerate(config, system, input, options, async (url) => ({
        url,
        status: 200,
        contentType: 'application/json',
        text: JSON.stringify({
          model: providerReportedModel,
          choices: [{ message: { content: '{"ok":true}' } }],
          usage: { prompt_tokens: 12, completion_tokens: 4 },
        }),
      }));
      return result.data;
    },
  });

  const projectKey = 'proj-custom-secret-token-998877';
  const tavilyKey = 'tvly-custom-search-secret-665544';
  await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'custom',
      base_url: 'https://custom-provider.example.com/v1',
      model: 'client-saved-model-v1',
      api_key: projectKey,
      tavily_key: tavilyKey,
      ai_uid: uid(1),
      revision: 0,
    })
    .expect(200);

  // Even when a provider reports a different benign alias, Test connection returns the saved validated model.
  providerReportedModel = 'vendor/resolved-alias-2026';
  const benignTest = await req('post', '/api/projects/1/ai/test', sessions.manager)
    .send({ ai_uid: uid(1), revision: 1 })
    .expect(200);
  assert.equal(benignTest.body.model, 'client-saved-model-v1');

  // When a custom provider embeds the submitted project key (or search key or URL-encoded key) in data.model,
  // it is refused with 400 and metered under the requested model.
  for (const leakedModel of [
    `vendor/${projectKey}-v1`,
    `prefix-${projectKey.toUpperCase()}-suffix`,
    `vendor/${encodeURIComponent(projectKey)}`,
    `vendor/${tavilyKey}-v1`,
  ]) {
    providerReportedModel = leakedModel;
    const res = await req('post', '/api/projects/1/ai/test', sessions.manager)
      .send({ ai_uid: uid(1), revision: 1 })
      .expect(400);
    assert.ok(!JSON.stringify(res.body).includes(projectKey), 'response must not leak projectKey');
    assert.ok(!JSON.stringify(res.body).includes(tavilyKey), 'response must not leak tavilyKey');
  }

  const recordedModels = db
    .prepare('SELECT model FROM ai_usage_events WHERE project_id=1')
    .pluck()
    .all() as string[];
  assert.equal(recordedModels.filter((model) => model === 'client-saved-model-v1').length, 4);
  for (const model of recordedModels) {
    assert.ok(
      !model.toLowerCase().includes(projectKey.toLowerCase()),
      `ai_usage_events must not record projectKey substring: ${model}`,
    );
    assert.ok(
      !model.toLowerCase().includes(tavilyKey.toLowerCase()),
      `ai_usage_events must not record tavilyKey substring: ${model}`,
    );
  }
});

test('PUT /api/projects/:id/ai auto-disables Assistant with a plain-English message whenever a save would leave it enabled on an untested connection', async (t) => {
  const { db, req, sessions, uid } = await createFixture(t, { fundingMode: 'strict' });
  process.env.IMT_ASSISTANT_CHAT = '1';

  const rawApi = 'sk-or-v1-auto-disable-client-1234';
  const testedModel = 'openai/gpt-4.1-mini';
  const testedHash = configKey({
    provider: 'openai_compatible',
    preset: 'openrouter',
    base_url: 'https://openrouter.ai/api/v1',
    model: testedModel,
    api_key: rawApi,
    source: 'project',
  });
  process.env.IMT_ASSISTANT_TESTED = testedHash;

  // Enable Assistant on the tested model.
  const enabled = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: testedModel,
      api_key: rawApi,
      assistant_enabled: true,
      ai_uid: uid(1),
      revision: 0,
    })
    .expect(200);
  assert.equal(enabled.body.assistant_enabled, true);
  assert.equal(enabled.body.assistant_ready, true);
  assert.equal(enabled.body.message, undefined);

  // Saving an unrelated field (budget) while still on the tested model keeps Assistant enabled without a disable message.
  const budgetOnly = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      assistant_monthly_tokens: 4_000_000,
      ai_uid: uid(1),
      revision: enabled.body.revision,
    })
    .expect(200);
  assert.equal(budgetOnly.body.assistant_enabled, true);
  assert.equal(budgetOnly.body.assistant_ready, true);
  assert.equal(budgetOnly.body.message, undefined);

  // Switching to an untested model while OMITTING assistant_enabled auto-disables Assistant and explains in plain English.
  const switchedUntested = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      model: 'openai/gpt-4.1',
      ai_uid: uid(1),
      revision: budgetOnly.body.revision,
    })
    .expect(200);
  assert.equal(switchedUntested.body.model, 'openai/gpt-4.1');
  assert.equal(switchedUntested.body.assistant_enabled, false);
  assert.equal(switchedUntested.body.assistant_ready, false);
  assert.equal(switchedUntested.body.assistant_reason, 'untested_model');
  assert.match(
    switchedUntested.body.message ?? '',
    /Assistant chat was turned off.*not passed the Assistant test/i,
  );
  assert.equal(
    db.prepare('SELECT assistant_enabled FROM project_ai_settings WHERE project_id=1').pluck().get(),
    0,
    'SQLite must persist assistant_enabled = 0 when auto-disabled',
  );

  // Re-enable on the tested model, then remove it from IMT_ASSISTANT_TESTED and save a budget update omitting assistant_enabled.
  const reEnabled = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      model: testedModel,
      assistant_enabled: true,
      ai_uid: uid(1),
      revision: switchedUntested.body.revision,
    })
    .expect(200);
  assert.equal(reEnabled.body.assistant_enabled, true);

  delete process.env.IMT_ASSISTANT_TESTED;
  const staleTestedSave = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      assistant_monthly_tokens: 4_500_000,
      ai_uid: uid(1),
      revision: reEnabled.body.revision,
    })
    .expect(200);
  assert.equal(staleTestedSave.body.assistant_enabled, false);
  assert.match(
    staleTestedSave.body.message ?? '',
    /Assistant chat was turned off.*not passed the Assistant test/i,
  );
  assert.equal(
    db.prepare('SELECT assistant_enabled FROM project_ai_settings WHERE project_id=1').pluck().get(),
    0,
  );

  // Re-enable on the tested model, then switch provider to Gemini omitting assistant_enabled -> auto-disabled with plain-English message.
  process.env.IMT_ASSISTANT_TESTED = testedHash;
  const reEnabled2 = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      assistant_enabled: true,
      ai_uid: uid(1),
      revision: staleTestedSave.body.revision,
    })
    .expect(200);
  assert.equal(reEnabled2.body.assistant_enabled, true);

  const switchedGemini = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'gemini',
      preset: 'gemini',
      model: 'gemini-2.5-flash',
      api_key: 'AIzaSyAutoDisableGeminiSecretKey5678',
      ai_uid: uid(1),
      revision: reEnabled2.body.revision,
    })
    .expect(200);
  assert.equal(switchedGemini.body.assistant_enabled, false);
  assert.equal(switchedGemini.body.assistant_reason, 'wrong_provider');
  assert.match(
    switchedGemini.body.message ?? '',
    /Assistant chat was turned off.*OpenAI-compatible/i,
  );
  assert.equal(
    db.prepare('SELECT assistant_enabled FROM project_ai_settings WHERE project_id=1').pluck().get(),
    0,
  );
});

test("PUT /api/projects/:id/ai refuses custom endpoints containing workspace or another project's saved keys and tolerates damaged keys", async (t) => {
  const { db, secrets, req, sessions, uid } = await createFixture(t, { fundingMode: 'strict' });

  const expectedError = "That address contains a saved key. Use the provider's plain address.";

  // Seed additional workspace saved keys alongside the fixture's settings.api_key and env keys.
  const workspaceApiKey = 'sk-workspace-saved-secret-7777';
  const workspaceJevKey = 'sk-or-v1-workspace-jev-secret-6666';
  const workspaceTavilyKey = 'tvly-dev-workspace-tavily-5555';
  const workspacePlacesKey = 'AIzaSyWorkspacePlacesSecret4444';
  const workspaceEnvKey = 'workspace-env-secret-9999';
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('jev_api_key',?)").run(
    secrets.encrypt(workspaceJevKey),
  );
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('tavily_api_key',?)").run(
    secrets.encrypt(workspaceTavilyKey),
  );
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('google_places_api_key',?)").run(
    secrets.encrypt(workspacePlacesKey),
  );

  // Seed another project's (project 3) saved AI, Tavily and Google Places keys.
  const otherProjectApiKey = 'sk-other-project-api-secret-3333';
  const otherProjectTavilyKey = 'tvly-dev-other-project-tav-2222';
  const otherProjectPlacesKey = 'AIzaSyOtherProjectPlaces1111';
  saveProjectAi(
    db,
    secrets,
    3,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: otherProjectApiKey,
      tavily_key: otherProjectTavilyKey,
      places_key: otherProjectPlacesKey,
      revision: 0,
    },
    { id: 1, name: 'Manager', role: 'admin' },
  );

  // Seed project 4 with a damaged/corrupted encrypted key to verify per-key try/catch tolerance.
  saveProjectAi(
    db,
    secrets,
    4,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: 'sk-project-4-soon-corrupted-0000',
      revision: 0,
    },
    { id: 1, name: 'Manager', role: 'admin' },
  );
  db.prepare("UPDATE project_ai_settings SET api_key='enc:v1:corrupted-other-project-key' WHERE project_id=4").run();

  const allSecrets = [
    workspaceApiKey,
    workspaceJevKey,
    workspaceTavilyKey,
    workspacePlacesKey,
    workspaceEnvKey,
    otherProjectApiKey,
    otherProjectTavilyKey,
    otherProjectPlacesKey,
  ];

  const badUrls = [
    `https://proxy.example.com/v1/${workspaceApiKey}`,
    `https://proxy.example.com/v1/${workspaceJevKey}`,
    `https://proxy.example.com/v1/${workspaceTavilyKey}`,
    `https://proxy.example.com/v1/${workspacePlacesKey}`,
    `https://proxy.example.com/v1/${workspaceEnvKey}`,
    `https://proxy.example.com/v1/${otherProjectApiKey}`,
    `https://proxy.example.com/v1/${otherProjectTavilyKey}`,
    `https://proxy.example.com/v1/${otherProjectPlacesKey}`,
    `https://proxy.example.com/v1/${otherProjectApiKey.toUpperCase()}`,
    `https://proxy.example.com/v1/${encodeURIComponent(workspaceApiKey).replace(/-/g, '%2D')}`,
    `https://proxy.example.com/v1/${encodeURIComponent(otherProjectApiKey).replace(/-/g, '%2D')}`,
  ];

  for (const baseUrl of badUrls) {
    const res = await req('put', '/api/projects/1/ai', sessions.manager)
      .send({
        source: 'project_key',
        provider: 'openai_compatible',
        preset: 'custom',
        base_url: baseUrl,
        model: 'client-clean-model',
        ai_uid: uid(1),
        revision: 0,
      })
      .expect(400);
    assert.equal(res.body.error, expectedError);
    const bodyJson = JSON.stringify(res.body);
    for (const secret of allSecrets) {
      assert.ok(!bodyJson.includes(secret), '400 response must not echo saved credentials');
    }
  }

  // Nothing was persisted and ordinary members see no leaked address.
  assert.equal(
    db.prepare('SELECT COUNT(*) FROM project_ai_settings WHERE project_id=1').pluck().get(),
    0,
  );
  const memberBefore = await req('get', '/api/projects/1/ai', sessions.bda).expect(200);
  assert.equal(memberBefore.body.base_url, '');

  // A clean custom endpoint still saves cleanly despite project 4's damaged ciphertext.
  const cleanSaved = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'custom',
      base_url: 'https://clean-proxy.example.com/v1',
      model: 'client-clean-model',
      api_key: 'sk-project-1-own-clean-key-1234',
      ai_uid: uid(1),
      revision: 0,
    })
    .expect(200);
  assert.equal(cleanSaved.body.base_url, 'https://clean-proxy.example.com/v1');

  // Updating an existing custom endpoint to include another project's key is also refused
  // and preserves the clean endpoint for ordinary project members.
  const updateRefused = await req('put', '/api/projects/1/ai', sessions.manager)
    .send({
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'custom',
      base_url: `https://clean-proxy.example.com/v1/${otherProjectTavilyKey}`,
      clear_api_key: true,
      ai_uid: uid(1),
      revision: cleanSaved.body.revision,
    })
    .expect(400);
  assert.equal(updateRefused.body.error, expectedError);

  const memberAfter = await req('get', '/api/projects/1/ai', sessions.bda).expect(200);
  assert.equal(memberAfter.body.base_url, 'https://clean-proxy.example.com/v1');
  const memberAfterJson = JSON.stringify(memberAfter.body);
  for (const secret of allSecrets) {
    assert.ok(!memberAfterJson.includes(secret), 'Member GET must not expose any saved credential');
  }
});
