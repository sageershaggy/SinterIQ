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
  const calls: string[] = [];
  const instance = createApp({
    dataDir,
    runJobs: false,
    generate: async ({ model }) => {
      calls.push(model);
      return { ok: true };
    },
    createDecision: async () => assert.fail('unexpected decision call'),
  });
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
  const post = (route: string, payload: object) =>
    admin
      .post(route)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', body.csrf_token)
      .send(payload);
  return { ...instance, admin, put, post, calls, dataDir };
}

test('testing and saving reject credentials and malformed models before any call or charge', async (t) => {
  const { db, put, post, calls } = await fixture(t);
  const llm = '/api/settings/llm';
  const setup = { provider: 'gemini', model: 'safe-model', api_key: 'opaque-saved-key' };
  await put(setup, llm).expect(200);
  for (const model of [
    setup.api_key,
    'sk-or-private',
    'gsk_private',
    'bad name',
    '',
    'x'.repeat(121),
    'typesafe/jev',
  ]) {
    await post(llm + '/test', { model }).expect(400);
    await post(llm + '/test', { mode: 'chat', model, api_key: 'different-key' }).expect(400);
    await put({ ...setup, model }, llm).expect(400);
  }
  await post(llm + '/test', { model: 'typed-key', api_key: 'typed-key' }).expect(400);
  await post(llm + '/test', { mode: 'decisions', model: 'sk-or-jev' }).expect(400);
  await put({ revision: 1, tasks: { ...tasks, assistant: setup.api_key } }).expect(400);
  assert.deepEqual(calls, []);
  assert.equal(db.prepare('SELECT COUNT(*) FROM ai_usage_events').pluck().get(), 0);
  await post(llm + '/test', { mode: 'chat', model: 'writer/v2' }).expect(200);
  assert.deepEqual(calls, ['writer/v2']);
});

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

test('failed calls without token usage leave monthly spend intact', async (t) => {
  const { admin, put, db } = await fixture(t);
  await put({ revision: 1, tasks }).expect(200);
  const price = { in_per_m: 2, out_per_m: 4 };
  saveAiPriceTable(db, { [tasks.writing]: price, [tasks.assistant]: price });
  const draft = {
    projectId: null,
    feature: 'drafts',
    task: 'writing',
    model: tasks.writing,
  } as const;
  recordAiUsage(db, { ...draft, inputTokens: 100, outputTokens: 20 });
  recordAiUsage(db, draft);
  recordAiUsage(db, { ...draft, model: 'unknown', inputTokens: 0, outputTokens: 0 });
  const chat = {
    projectId: null,
    feature: 'other',
    task: 'assistant',
    model: tasks.assistant,
  } as const;
  recordAiUsage(db, { ...chat, inputTokens: 30, outputTokens: 5 });
  recordAiUsage(db, chat);
  db.prepare("UPDATE ai_usage_events SET trace_id='turn' WHERE task='assistant'").run();

  const { estimates } = (await admin.get(url + '/estimates').expect(200))
    .body as AiTaskEstimatesResponse;
  assert.equal(estimates.find((e) => e.task === 'writing')!.month_micros, 280);
  assert.equal(estimates.find((e) => e.task === 'assistant')!.month_micros, 80);
});

test('saving a price recovers earlier usage at read time and preserves stored charges', async (t) => {
  const { admin, put, db } = await fixture(t);
  await put({ revision: 1, tasks }).expect(200);
  const draft = {
    projectId: null,
    feature: 'drafts',
    model: tasks.writing,
    inputTokens: 3000,
    outputTokens: 250,
  } as const;
  recordAiUsage(db, draft);
  recordAiUsage(db, { ...draft, model: 'unknown', month: '2000-01' });
  recordAiUsage(db, { ...draft, costMicros: 22 });
  const writing = async () => {
    const { estimates } = (await admin.get(url + '/estimates').expect(200))
      .body as AiTaskEstimatesResponse;
    return estimates.find((e) => e.task === 'writing')!;
  };
  const before = await writing();
  assert.equal(before.month_micros, null);
  assert.equal(before.missing_price, true);

  saveAiPriceTable(db, { [tasks.writing]: { in_per_m: 2, out_per_m: 4 } });
  const after = await writing();
  assert.equal(after.month_micros, 7022);
  assert.equal(after.missing_price, false);
  recordAiUsage(db, draft);
  saveAiPriceTable(db, { [tasks.writing]: { in_per_m: 1, out_per_m: 2 } });
  assert.equal((await writing()).month_micros, 3500 + 22 + 7000);
});

test('environment endpoint changes ignore incompatible models and measured samples use the selected price', async (t) => {
  const { admin, put, db, secrets } = await fixture(t);
  db.prepare("INSERT INTO settings(key,value) VALUES('provider','openai_compatible')").run();
  const revision = (await admin.get(url).expect(200)).body.revision;
  const saved = (await put({ revision, tasks }).expect(200)).body;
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
  assert.match(writing.unit_label, /drafting requests including funnels/);
  process.env.LLM_BASE_URL = 'https://other.example.org/v1';
  try {
    assert.deepEqual(aiConfigForTask(db, secrets, 'writing'), getAiConfig(db, secrets));
    const reset = (await admin.get(url).expect(200)).body;
    assert.deepEqual(reset.tasks, empty);
    await put({ revision: saved.revision, tasks }).expect(409);
    process.env.LLM_BASE_URL = 'https://third.example.org/v1';
    await put({ revision: reset.revision, tasks }).expect(409);
    const fresh = (await admin.get(url).expect(200)).body;
    await put({ revision: fresh.revision, tasks }).expect(200);
    assert.equal(aiConfigForTask(db, secrets, 'writing').model, tasks.writing);
  } finally {
    delete process.env.LLM_BASE_URL;
  }
});

test('an endpoint change before the first task save invalidates even the initial form', async (t) => {
  const { admin, put } = await fixture(t);
  const { revision } = (await admin.get(url).expect(200)).body;
  process.env.LLM_BASE_URL = 'https://other.example.org/v1';
  try {
    await put({ revision, tasks }).expect(409);
  } finally {
    delete process.env.LLM_BASE_URL;
  }
});

test('DNA monthly samples describe mixed operations including short refreshes', async (t) => {
  const { admin, put, db } = await fixture(t);
  await put({ revision: 1, tasks }).expect(200);
  saveAiPriceTable(db, { [tasks.dna]: { in_per_m: 1, out_per_m: 2 } });
  for (let i = 0; i < 5; i++)
    recordAiUsage(db, {
      feature: 'dna',
      task: 'dna',
      projectId: null,
      model: tasks.dna,
      inputTokens: 15,
      outputTokens: 5,
    });
  const { estimates } = (await admin.get(url + '/estimates').expect(200))
    .body as AiTaskEstimatesResponse;
  const dna = estimates.find((e) => e.task === 'dna')!;
  assert.equal(dna.unit_micros, 2500);
  assert.match(dna.unit_label, /DNA requests including website refreshes.*monthly average/);
});

test('Assistant prices each model separately but averages complete turns', async (t) => {
  const { admin, post, put, db } = await fixture(t);
  await put({ revision: 1, tasks }).expect(200);
  const projectId = (await post('/api/projects', { name: 'Chat costs' }).expect(201)).body.id;
  const event = { projectId, feature: 'other', model: tasks.assistant } as const;
  for (let i = 0; i < 6; i++) {
    const trace = `turn-${i}`;
    const first = recordAiUsage(db, {
      ...event,
      task: 'assistant',
      inputTokens: 10,
      outputTokens: 2,
    });
    const second = recordAiUsage(db, {
      ...event,
      model: 'legacy',
      inputTokens: i === 5 ? null : 20,
      outputTokens: i === 5 ? null : 3,
    });
    db.prepare('UPDATE ai_usage_events SET trace_id=? WHERE id IN (?,?)').run(trace, first, second);
    db.prepare(
      `INSERT INTO assistant_turn_metrics(project_id,skill,duration_ms,ok,trace_id,created_at)
      VALUES (?,'start-my-day',10,1,?,?)`,
    ).run(projectId, trace, new Date().toISOString());
  }
  saveAiPriceTable(db, {
    [tasks.assistant]: { in_per_m: 1, out_per_m: 2 },
    legacy: { in_per_m: 2, out_per_m: 4 },
  });
  const { estimates } = (await admin.get(url + '/estimates').expect(200))
    .body as AiTaskEstimatesResponse;
  const chat = estimates.find((e) => e.task === 'assistant')!;
  assert.equal(chat.month_micros, 6 * 14 + 5 * 52);
  assert.equal(chat.unit_micros, 4000);
  assert.match(chat.unit_label, /100 chat turns .*monthly average/);
});

test('both reports honor Assistant tags without telemetry and use traces only for historical rows', async (t) => {
  const { admin, post, db } = await fixture(t);
  const projectId = (await post('/api/projects', { name: 'Assistant usage' }).expect(201)).body.id;
  const event = { projectId, feature: 'other' as const, model: 'example', costMicros: 2000 };
  recordAiUsage(db, { ...event, task: 'assistant' });
  const legacy = recordAiUsage(db, event);
  const other = recordAiUsage(db, { ...event, task: 'screening' });
  db.prepare("UPDATE ai_usage_events SET trace_id='legacy' WHERE id IN (?,?)").run(legacy, other);
  db.prepare(
    `INSERT INTO assistant_turn_metrics(project_id,skill,duration_ms,ok,trace_id,created_at)
    VALUES (?,'start-my-day',10,1,'legacy',?)`,
  ).run(projectId, new Date().toISOString());
  const check = async (count: number) => {
    const { estimates } = (await admin.get(url + '/estimates').expect(200))
      .body as AiTaskEstimatesResponse;
    assert.equal(estimates.find((e) => e.task === 'assistant')!.month_micros, count * 2000);
    const { cost } = (await admin.get('/api/settings/assistant/quality').expect(200)).body;
    assert.equal(cost.assistant_calls, count);
    assert.equal(cost.assistant_cost_usd, count * 0.002);
  };
  await check(2);
  db.exec('DELETE FROM assistant_turn_metrics');
  await check(1);
});
