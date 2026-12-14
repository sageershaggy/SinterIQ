import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { setImmediate as turn } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../server/app';
import { currentTraceId } from '../server/request-telemetry';
import { recordAiUsage } from '../server/ai-cost';

const historyPath = '/api/admin/request-history';
const password = () => randomBytes(20).toString('hex') + 'Qa!';
async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-telemetry-'));
  const traces: (string | null)[] = [];
  const { app, db } = createApp({
    dataDir: dir,
    runJobs: false,
    generate: async () => {
      const trace = currentTraceId();
      await turn();
      assert.equal(currentTraceId(), trace);
      traces.push(trace);
      recordAiUsage(db, { feature: 'other', projectId: null, model: 'fixture' });
      return { ok: true };
    },
  });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = request.agent(app);
  function post(url: string, body: object, csrf = '') {
    return agent
      .post('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf)
      .send(body);
  }
  const setup = await post('/auth/setup', {
    name: 'Test Manager',
    username: 'test-manager',
    password: password(),
  }).expect(201);
  const write = (url: string, body: object) => post(url, body, setup.body.csrf_token);
  return { app, db, agent, write, traces, actor: setup.body.user.id };
}

test('Manager-only request history refuses unauthenticated, BDA, Sales and View as', async (t) => {
  const { app, agent, write } = await fixture(t);
  await request(app).get(historyPath).expect(401);
  for (const role of ['researcher', 'sales']) {
    const credentials = { username: 'member-' + role, password: password() };
    const account = await write('/users', { name: 'Member ' + role, role, ...credentials }).expect(
      201,
    );
    const member = request.agent(app);
    await member
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send(credentials)
      .expect(200);
    await member.get(historyPath).expect(403);
    await member.get(historyPath + '/capture').expect(403);
    await member.get(historyPath + '/2/' + 'a'.repeat(32) + '/operations').expect(403);
    if (role === 'sales') {
      await write('/admin/view-as', { account_id: account.body.id }).expect(200);
      await agent.get(historyPath).expect(403);
      await agent.get(historyPath + '/capture').expect(403);
      await agent.get(historyPath + '/2/' + 'a'.repeat(32) + '/operations').expect(403);
    }
  }
});

test('Request context survives awaits, ignores incoming trace headers and excludes raw values', async (t) => {
  const { agent, db, traces, write } = await fixture(t);
  const marker = 'canary-' + randomBytes(8).toString('hex');
  const supplied = 'f'.repeat(32);
  await write('/settings/llm/test?provider=' + marker, {
    provider: 'gemini',
    api_key: marker,
    model: 'fake-model',
  })
    .set('Authorization', 'Bearer ' + marker)
    .set('traceparent', '00-' + supplied + '-1111111111111111-01')
    .expect(200);
  await agent.get('/api/unknown/' + marker).expect(404);
  await turn();
  assert.equal(traces.length, 1);
  assert.match(traces[0]!, /^[0-9a-f]{32}$/);
  assert.notEqual(traces[0], supplied);
  assert.equal(currentTraceId(), null);
  const result = await agent.get(historyPath).query({ trace_id: traces[0] }).expect(200);
  assert.equal(result.body.items.length, 1);
  const row = result.body.items[0];
  assert.equal(row.route, '/api/settings/llm/test');
  assert.match(row.span_id, /^[0-9a-f]{16}$/);
  assert.equal(row.method, 'POST');
  assert.equal(row.status, 200);
  assert.deepEqual(row.usage, []);
  assert.equal(
    db.prepare("SELECT trace_id FROM ai_usage_events WHERE feature='other'").pluck().get(),
    row.trace_id,
  );
  assert.equal(result.body.capture_payloads, false);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM request_history').all()).includes(marker));
  const failed = await agent.get(historyPath).query({ outcome: 'error' }).expect(200);
  assert.ok(failed.body.items.some((r: { status: number }) => r.status === 404));
});

test('Project and lead filters scope matching usage and suppress sensitive model names', async (t) => {
  const { db, agent, write, actor } = await fixture(t);
  const project = (await write('/projects', { name: 'One' }).expect(201)).body.id;
  const second = (await write('/projects', { name: 'Two' }).expect(201)).body.id;
  const lead = (await write('/projects/' + project + '/leads', { name: 'Alpha' }).expect(201)).body
    .id;
  const other = (await write('/projects/' + project + '/leads', { name: 'Beta' }).expect(201)).body
    .id;
  const route = '/api/projects/' + project + '/leads/' + lead;
  await agent.get(route).expect(200);
  await agent.get(route).expect(200);
  await turn();
  const q = { project_id: project, lead_id: lead, actor_id: actor, limit: 1 };
  const first = (await agent.get(historyPath).query(q).expect(200)).body;
  assert.equal(first.items.length, 1);
  const row = first.items[0];
  assert.equal(row.route, '/api/projects/:projectId/leads/:leadId');
  assert.equal(first.next_before, row.id);
  const secondPage = await agent
    .get(historyPath)
    .query({ ...q, before: row.id })
    .expect(200);
  assert.ok(secondPage.body.items[0].id < row.id);
  const insert = db.prepare(
    "INSERT INTO ai_usage_events (trace_id,month,feature,project_id,lead_id,model,input_tokens,created_at) VALUES (?,'2026-12','dna',?,?,?,15,'2026-12-12')",
  );
  const aiOnly = { ...q, ai_only: 1 };
  assert.deepEqual((await agent.get(historyPath).query(aiOnly).expect(200)).body.items, []);
  insert.run(row.trace_id, project, lead, 'fixture-model');
  assert.equal(
    (await agent.get(historyPath).query(aiOnly).expect(200)).body.items[0].trace_id,
    row.trace_id,
  );
  insert.run(row.trace_id, project, lead, 'private@example.org');
  insert.run(row.trace_id, project, other, 'wrong-lead');
  insert.run(row.trace_id, second, null, 'other-project');
  insert.run(row.trace_id, null, null, 'detached');
  const result = await agent.get(historyPath).query({ trace_id: row.trace_id }).expect(200);
  assert.deepEqual(
    result.body.items[0].usage.map((u: { model: string }) => u.model),
    ['fixture-model', ''],
  );
  assert.equal(result.body.items[0].usage[0].input_tokens, 15);
  assert.equal(
    (
      await agent
        .get(historyPath)
        .query({ ...q, feature: 'dna', model: 'fixture-model' })
        .expect(200)
    ).body.items[0].id,
    row.id,
  );
  assert.deepEqual(
    (
      await agent
        .get(historyPath)
        .query({ ...q, model: 'other-project' })
        .expect(200)
    ).body.items,
    [],
  );
  assert.equal(result.body.items[0].usage[0].output_tokens, null);
  const wrong = await agent
    .get(historyPath)
    .query({ ...q, project_id: second })
    .expect(200);
  assert.deepEqual(wrong.body.items, []);
  for (const invalid of [
    { lead_id: lead },
    { limit: 101 },
    { trace_id: 'bad' },
    { since: 'not-a-date' },
  ]) {
    await agent.get(historyPath).query(invalid).expect(400);
  }
});

test('A failed local history write leaves business reads available and reports lost records', async (t) => {
  const { agent, db } = await fixture(t);
  db.exec(
    "CREATE TRIGGER reject_telemetry BEFORE INSERT ON request_history BEGIN SELECT RAISE(ABORT, 'private failure text'); END",
  );
  await agent.get('/api/projects').expect(200);
  await turn();
  const result = await agent.get(historyPath).expect(200);
  assert.ok(result.body.dropped >= 1);
  assert.ok(!result.text.includes('private failure text'));
});
