import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import type { AiConfig } from '../server/ai';
import { createApp } from '../server/app';
import { reserve } from '../server/assistant/budget';
import { assistantReady, configKey, engineKey, readAssistantSettings, testedEngines } from '../server/assistant/settings';
import { setFallbacks } from '../server/worker-controls';

const config: AiConfig = {
  provider: 'openai_compatible',
  preset: 'openrouter',
  model: 'example-model',
  base_url: 'https://openrouter.ai/api/v1',
  api_key: 'private-key-marker',
  source: 'database',
};
const url = '/api/settings/assistant';
const input = { enabled: true, monthly_tokens: 10_000, revision: 1 };
const now = Date.parse('2026-12-15T12:00:00Z');

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-assistant-settings-'));
  const current = { ...config };
  const { db, app } = createApp({
    dataDir: dir,
    runJobs: false,
    assistantConfig: () => current,
    clock: () => now,
  });
  t.after(() => {
    delete process.env.IMT_ASSISTANT_CHAT;
    delete process.env.IMT_ASSISTANT_TESTED;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function caller() {
    const agent = request.agent(app);
    let csrf = '';
    return async (method: 'get' | 'post' | 'put', route: string, status: number, body?: object) => {
      const req = agent[method](route)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      const res = await (body ? req.send(body) : req).expect(status);
      if (res.body.csrf_token) csrf = res.body.csrf_token;
      return res.body;
    };
  }
  const manager = caller();
  await manager('post', '/api/auth/setup', 201, {
    name: 'Manager',
    username: 'manager',
    password: 'Disposable-manager-2026',
  });
  return { db, current, manager, caller };
}

test('version 12 invalidates version 11 chat approvals', () => {
  const key = (version: number) =>
    createHash('sha256')
      .update(JSON.stringify([config.provider, config.base_url, config.model, version]))
      .digest('hex');
  assert.notEqual(configKey(config), key(11));
  assert.equal(configKey(config), key(12));
  assert.equal(engineKey('codex', 'test'), 'codex-chat:test:12');
});

test('chat runs on agy once it has passed, and on Codex until then or when Codex is a fallback', async (t) => {
  const { db } = await fixture(t);
  const env = {
    AGY_BRIDGE_URL: 'http://127.0.0.1:9', AGY_BRIDGE_TOKEN: 'a'.repeat(64),
    CODEX_BRIDGE_URL: 'http://127.0.0.1:10', CODEX_BRIDGE_TOKEN: 'b'.repeat(64),
  };
  const keys = [...Object.keys(env), 'IMT_ASSISTANT_TESTED'];
  const before = keys.map((key) => process.env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (before[i] === undefined) delete process.env[key];
    else process.env[key] = before[i];
  }));
  Object.assign(process.env, env);
  const tested = (...list: string[]) => {
    process.env.IMT_ASSISTANT_TESTED = list.join(',');
    return testedEngines().map(({ engine, model }) => engine + ' ' + model);
  };
  const codex = engineKey('codex', 'gpt-5'), agy = engineKey('agy', 'gemini-4-neon');
  assert.deepEqual(tested(codex), ['codex gpt-5']);
  assert.deepEqual(tested(codex, 'agy-chat:gemini-4-neon:11'), ['codex gpt-5'], 'an old agy pass does not count');
  assert.deepEqual(tested(codex, agy), ['agy gemini-4-neon']);
  assert.deepEqual(tested(), []);
  // A Manager put Codex on the fallback list: it may go on when agy refuses, and only if it passed too.
  setFallbacks(db, ['codex']);
  assert.deepEqual(tested(codex, agy), ['agy gemini-4-neon', 'codex gpt-5']);
  assert.deepEqual(tested(agy), ['agy gemini-4-neon']);
  setFallbacks(db, []);
  delete process.env.AGY_BRIDGE_URL;
  assert.deepEqual(tested(codex, agy), [], 'no way back to Codex when agy is not set up');
});

test('locks are checked in order and only a tested configuration with both switches is ready', async (t) => {
  const { db, current, manager } = await fixture(t);
  const unsupported: AiConfig = { ...config, provider: 'gemini', preset: 'gemini', api_key: '' };
  assert.deepEqual(assistantReady(db, unsupported), { ready: false, reason: 'locked' });
  process.env.IMT_ASSISTANT_CHAT = '1';
  assert.equal(assistantReady(db, unsupported).reason, 'wrong_provider');
  assert.equal(assistantReady(db, { ...config, api_key: '' }).reason, 'no_key');
  assert.equal(assistantReady(db, config).reason, 'untested_model');
  const hash = configKey(config);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(configKey({ ...config, api_key: 'rotated' }), hash);
  assert.notEqual(configKey(unsupported), hash);
  process.env.IMT_ASSISTANT_TESTED = hash;
  assert.equal(assistantReady(db, config).reason, 'off');
  await manager('put', url, 200, input);
  assert.deepEqual(assistantReady(db, config), { ready: true, reason: null });
  assert.equal(
    assistantReady(db, { ...config, base_url: 'https://other.example' }).reason,
    'untested_model',
  );
  current.model = 'another-model';
  assert.equal((await manager('get', url, 200)).reason, 'untested_model');
});

test('Manager sees current usage and saves audited settings without exposing the key', async (t) => {
  const { db, manager } = await fixture(t);
  reserve(db, 321, 500, now);
  reserve(db, 100, 500, Date.parse('2026-11-30'));
  const defaults = { enabled: false, monthly_tokens: 5_000_000, revision: 1 };
  assert.deepEqual(readAssistantSettings(db), defaults);
  assert.deepEqual(await manager('get', url, 200), {
    ...defaults,
    used_this_month: 321,
    reason: 'locked',
    provider: config.provider,
    model: config.model,
  });
  const saved = await manager('put', url, 200, input);
  assert.ok(!JSON.stringify(saved).includes(config.api_key));
  assert.equal(saved.revision, 2);
  await manager('put', url, 409, { ...input, enabled: false });
  assert.deepEqual(readAssistantSettings(db), { ...input, revision: 2 });
  const events = db.prepare("SELECT * FROM audit_events WHERE action='settings.updated'").all();
  assert.equal(events.length, 1);
  assert.match(JSON.stringify(events), /assistant/i);
  assert.ok(!JSON.stringify(events).includes(config.api_key));
});

test('saving requires a revision and a whole number of tokens within the inclusive limits', async (t) => {
  const { manager } = await fixture(t);
  await manager('put', url, 400, { enabled: true, monthly_tokens: 10_000 });
  for (const monthly_tokens of [9_999, 100_000_001, 10_000.5]) {
    await manager('put', url, 400, { ...input, monthly_tokens });
  }
  await manager('put', url, 200, { ...input, monthly_tokens: 100_000_000 });
});

test('BDA and Sales cannot read or save settings and View as blocks saving', async (t) => {
  const { manager, caller, db } = await fixture(t);
  for (const role of ['researcher', 'sales']) {
    const login = { username: role, password: 'Disposable-member-2026' };
    const user = await manager('post', '/api/users', 201, { ...login, role, name: role });
    const member = caller();
    await member('post', '/api/auth/login', 200, login);
    await member('get', url, 403);
    await member('put', url, 403, input);
    if (role === 'sales') await manager('post', '/api/admin/view-as', 200, { account_id: user.id });
  }
  await manager('put', url, 403, input);
  assert.equal(readAssistantSettings(db).revision, 1);
});

test('injected Assistant task model overrides workspace default for readiness and locks mid-turn changes before save', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-assistant-midturn-'));
  const current: AiConfig = { ...config, model: 'assistant-task-model' };
  let changeMidTurn = false;
  let converseCalls = 0;
  const { db, app } = createApp({
    dataDir: dir,
    runJobs: false,
    assistantConfig: () => current,
    converse: async (candidate) => {
      converseCalls++;
      assert.equal(candidate.model, 'assistant-task-model');
      if (changeMidTurn) {
        current.model = 'different-assistant-model';
        process.env.IMT_ASSISTANT_TESTED = configKey(current);
      }
      return {
        content: 'Answer that must not be persisted after model change.',
        tool_calls: [],
        usage: { input_tokens: 120, output_tokens: 40 },
      };
    },
    clock: () => now,
  });
  t.after(() => {
    delete process.env.IMT_ASSISTANT_CHAT;
    delete process.env.IMT_ASSISTANT_TESTED;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Save a different workspace default model in DB settings to verify Assistant ignores it
  // and relies solely on the injected effective Assistant config.
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(
    'model',
    'workspace-default-model',
  );
  process.env.IMT_ASSISTANT_CHAT = '1';
  process.env.IMT_ASSISTANT_TESTED = configKey(current);

  const agent = request.agent(app);
  let csrf = '';
  const call = async (method: 'get' | 'post' | 'put', route: string, status: number, body?: object) => {
    const req = agent[method](route)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    const res = await (body ? req.send(body) : req).expect(status);
    if (res.body.csrf_token) csrf = res.body.csrf_token;
    return res.body;
  };
  await call('post', '/api/auth/setup', 201, {
    name: 'Manager',
    username: 'manager',
    password: 'Disposable-manager-2026',
  });
  const project = await call('post', '/api/projects', 201, { name: 'Demo' });
  await call('put', url, 200, { enabled: true, monthly_tokens: 5_000_000, revision: 1 });

  const shown = await call('get', url, 200);
  assert.equal(shown.model, 'assistant-task-model');
  assert.equal(shown.reason, null);
  const statusRes = await call('get', `/api/projects/${project.id}/assistant/status`, 200);
  assert.deepEqual(statusRes, { ready: true, reason: null });

  // Changing the workspace default model does not lock Assistant while its injected override stays the same.
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(
    'model',
    'another-workspace-default',
  );
  assert.equal((await call('get', url, 200)).reason, null);

  // If the Assistant model changes mid-turn (after converse returns, before save commits),
  // refuse the stale reply with 409, settle usage, and save no thread or messages.
  changeMidTurn = true;
  const blocked = await call('post', `/api/projects/${project.id}/assistant/messages`, 409, {
    thread_id: null,
    text: 'What should I work on today?',
    context: { view: 'today', company_id: null },
    tz: 'UTC',
  });
  assert.equal(blocked.error, 'The assistant is not switched on yet.');
  assert.equal(converseCalls, 1);
  assert.equal(db.prepare('SELECT COUNT(*) FROM assistant_threads').pluck().get(), 0);
  assert.equal(db.prepare('SELECT COUNT(*) FROM assistant_messages').pluck().get(), 0);
  const unsettled = db
    .prepare('SELECT COUNT(*) FROM assistant_budget WHERE settled_at IS NULL')
    .pluck()
    .get();
  assert.equal(unsettled, 0);
  const usageRow = db
    .prepare('SELECT model, input_tokens, output_tokens FROM ai_usage_events ORDER BY id DESC LIMIT 1')
    .get() as { model: string; input_tokens: number; output_tokens: number } | undefined;
  assert.deepEqual(usageRow, {
    model: 'assistant-task-model',
    input_tokens: 120,
    output_tokens: 40,
  });
});
