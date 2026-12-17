import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import type { AiConfig } from '../server/ai';
import { createApp } from '../server/app';
import { reserve } from '../server/assistant/budget';
import { assistantReady, configKey, readAssistantSettings } from '../server/assistant/settings';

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
