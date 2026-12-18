import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { getAiConfig } from '../server/ai';
import { aiConfigForTask } from '../server/ai-task-config';
import { recordAiUsage, saveAiPriceTable } from '../server/ai-cost';
import { aiTaskIds, type AiTaskEstimatesResponse } from '../shared/ai-tasks';

const url = '/api/settings/ai-tasks';
const empty = { screening: null, qualification: null, writing: null, dna: null, assistant: null };
const tasks = {
  screening: 'sort:1',
  qualification: 'judge/2',
  writing: 'draft-3',
  dna: 'facts_4',
  assistant: 'chat.5',
};
async function fixture(t: TestContext) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-task-settings-'));
  const instance = createApp({ dataDir, runJobs: false });
  t.after(() => {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const admin = request.agent(instance.app);
  const { body } = await admin
    .post('/api/auth/setup')
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Manager', username: 'manager', password: 'Disposable-Manager-2026' })
    .expect(201);
  const put = (payload: object, route = url) =>
    admin
      .put(route)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', body.csrf_token)
      .send(payload);
  return { ...instance, admin, put, dataDir };
}

test('defaults, strict model map, credentials, CSRF, revision conflicts and audit', async (t) => {
  const { admin, put, db, secrets } = await fixture(t);
  const config = getAiConfig(db, secrets);
  const { body } = await admin.get(url).expect(200);
  assert.deepEqual(body, {
    provider: config.provider,
    default_model: config.model,
    tasks: empty,
    revision: 1,
    effective: Object.fromEntries(aiTaskIds.map((task) => [task, config.model])),
  });
  const payload = { tasks, revision: 1 };
  await admin.put(url).set('X-Requested-With', 'Innovista').send(payload).expect(403);
  await put({ ...payload, api_key: 'fake-key' }).expect(400);
  await put({ ...payload, tasks: { ...tasks, extra: 'foo' } }).expect(400);
  await put({ ...payload, tasks: { writing: 'foo' } }).expect(400);
  for (const writing of [
    '',
    'bad name',
    'sk-or-fake',
    'typesafe/jev',
    'https://example.org',
    'invalid\n',
    'x'.repeat(129),
    42,
  ]) {
    await put({ revision: 1, tasks: { ...tasks, writing } }).expect(400);
  }
  const saved = await put(payload).expect(200);
  assert.deepEqual(saved.body, { ...body, tasks, effective: tasks, revision: 2 });
  assert.equal(
    (await admin.get('/api/settings/assistant').expect(200)).body.model,
    tasks.assistant,
  );
  await put(payload).expect(409);
  for (const task of aiTaskIds)
    assert.deepEqual(aiConfigForTask(db, secrets, task), { ...config, model: tasks[task] });
  await put({ revision: 2, tasks: empty }).expect(200);
  for (const task of aiTaskIds) assert.deepEqual(aiConfigForTask(db, secrets, task), config);
  const audits = db
    .prepare(
      "SELECT detail FROM audit_events WHERE action='settings.ai_task_models_updated' ORDER BY id",
    )
    .pluck()
    .all() as string[];
  assert.equal(audits.length, 2);
  assert.match(audits[1], /restored_default":true/);
  assert.doesNotMatch(audits.join(''), /sk-or|https:|api_key/);
});

test('key rotation and default changes preserve overrides, provider and endpoint changes clear them', async (t) => {
  const { admin, put, db, secrets } = await fixture(t);
  const llm = '/api/settings/llm';
  await put({ revision: 1, tasks }).expect(200);
  await put({ provider: 'gemini', model: 'new-default', api_key: 'fixture-secret' }, llm).expect(
    200,
  );
  assert.deepEqual(aiConfigForTask(db, secrets, 'writing'), {
    ...getAiConfig(db, secrets),
    model: tasks.writing,
  });
  const custom = {
    provider: 'openai_compatible',
    preset: 'custom',
    model: 'custom-default',
    base_url: 'https://example.org/v1',
    api_key: 'fixture-secret-2',
  };
  await put(custom, llm).expect(200);
  const reset = (await admin.get(url).expect(200)).body;
  assert.equal(reset.revision, 3);
  assert.deepEqual(reset.tasks, empty);
  await put({ revision: 2, tasks }).expect(409);
  await put({ revision: 3, tasks }).expect(200);
  await put({ ...custom, base_url: custom.base_url + '/' }, llm).expect(200);
  assert.deepEqual((await admin.get(url)).body.tasks, tasks);
  await put({ ...custom, base_url: 'https://example.org/v2' }, llm).expect(200);
  assert.deepEqual((await admin.get(url)).body.tasks, empty);
  const row = db.prepare("SELECT value FROM settings WHERE key='ai_task_models'").pluck().get();
  assert.doesNotMatch(String(row), /fixture-secret|example.org/);
});

test('upgrade keeps old usage and is repeatable on disk', async (t) => {
  const { db, dataDir } = await fixture(t);
  recordAiUsage(db, { feature: 'drafts', model: 'legacy', projectId: null, costMicros: 45 });
  db.exec('DROP INDEX ai_usage_month_task; ALTER TABLE ai_usage_events DROP COLUMN task');
  db.close();
  for (let pass = 0; pass < 2; pass++) {
    const reopened = createApp({ dataDir, runJobs: false });
    try {
      assert.deepEqual(
        reopened.db.prepare('SELECT task,model,cost_micros FROM ai_usage_events').all(),
        [{ task: null, model: 'legacy', cost_micros: 45 }],
      );
      assert.deepEqual(
        aiConfigForTask(reopened.db, reopened.secrets, 'writing'),
        getAiConfig(reopened.db, reopened.secrets),
      );
    } finally {
      reopened.db.close();
    }
  }
});

test('estimates use actual monthly charges across models, legacy features and explicit prices', async (t) => {
  const { admin, put, db } = await fixture(t);
  await put({ revision: 1, tasks }).expect(200);
  const price = { in_per_m: 2, out_per_m: 4 };
  saveAiPriceTable(db, { [tasks.writing]: price, [tasks.screening]: price, [tasks.dna]: price });
  const event = { projectId: null, model: tasks.writing, inputTokens: 100, outputTokens: 20 };
  recordAiUsage(db, { ...event, feature: 'other', task: 'screening', model: tasks.screening });
  recordAiUsage(db, { ...event, feature: 'drafts' });
  recordAiUsage(db, { ...event, feature: 'video_script', model: 'old', costMicros: 22 });
  recordAiUsage(db, { ...event, feature: 'drafts', month: '2000-01' });
  recordAiUsage(db, { ...event, feature: 'other' });
  recordAiUsage(db, { ...event, feature: 'other', task: 'assistant', model: tasks.assistant });
  recordAiUsage(db, { ...event, feature: 'training_analysis' });
  recordAiUsage(db, { ...event, feature: 'dna', model: 'unpriced' });
  const { estimates } = (await admin.get(url + '/estimates').expect(200))
    .body as AiTaskEstimatesResponse;
  assert.deepEqual(
    estimates.map((e) => e.task),
    aiTaskIds,
  );
  assert.deepEqual(
    estimates.map((e) => e.month_micros),
    [280, null, 302, null, null],
  );
  assert.deepEqual(
    estimates.map((e) => e.unit_micros),
    [360000, null, 700000, 1532400, null],
  );
  assert.deepEqual(
    estimates.map((e) => e.missing_price),
    [false, true, false, false, true],
  );
});

test('environment endpoint changes ignore incompatible models and measured samples use the selected price', async (t) => {
  const { admin, put, db, secrets } = await fixture(t);
  db.prepare("INSERT INTO settings(key,value) VALUES('provider','openai_compatible')").run();
  await put({ revision: 1, tasks }).expect(200);
  saveAiPriceTable(db, { [tasks.writing]: { in_per_m: 1, out_per_m: 2 } });
  for (let i = 0; i < 5; i++)
    recordAiUsage(db, {
      projectId: null,
      task: 'writing',
      feature: 'drafts',
      model: 'old-model',
      inputTokens: 200,
      outputTokens: 15,
      costMicros: 99,
    });
  const { estimates } = (await admin.get(url + '/estimates').expect(200))
    .body as AiTaskEstimatesResponse;
  const writing = estimates.find((e) => e.task === 'writing')!;
  assert.equal(writing.month_micros, 495);
  assert.equal(writing.unit_micros, 23000);
  assert.match(writing.unit_label, /monthly average/);
  process.env.LLM_BASE_URL = 'https://other.example.org/v1';
  try {
    assert.deepEqual(aiConfigForTask(db, secrets, 'writing'), getAiConfig(db, secrets));
    assert.deepEqual((await admin.get(url)).body.tasks, empty);
  } finally {
    delete process.env.LLM_BASE_URL;
  }
});
