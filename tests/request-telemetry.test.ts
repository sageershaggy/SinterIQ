import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { installAttempts, serviceCall } from '../server/service-attempt';
import type { ServicePage } from '../shared/ai-service-log';
import { randomBytes } from 'node:crypto';
import { setImmediate as turn } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../server/app';
import { pruneInspection } from '../server/inspection';
import type { AiConfig } from '../server/ai';
import {
  extraTokens,
  markRedirect,
  tracePlaces,
  traceGeneration,
  traceNetwork,
  traceQualification,
  withFeature,
} from '../server/operations';
import { currentTraceId, tracedJob } from '../server/request-telemetry';
import { meteredGenerate, recordAiUsage } from '../server/ai-cost';
import { bindConfig, dispatchContext } from '../server/ai-dispatch';

const logPath = '/api/admin/ai-service-logs';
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
  const toggle = (enabled: boolean) =>
    agent
      .put(historyPath + '/capture')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', setup.body.csrf_token)
      .send({ enabled })
      .expect(200);
  return {
    app,
    db,
    agent,
    write,
    traces,
    toggle,
    csrf: setup.body.csrf_token,
    actor: setup.body.user.id,
  };
}

test('Manager-only request history refuses unauthenticated, BDA, Sales and View as', async (t) => {
  const { app, agent, write } = await fixture(t);
  await request(app).get(logPath).expect(401);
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
    await member.get(logPath).expect(403);
    await member.get(historyPath).expect(403);
    await member.get(historyPath + '/capture').expect(403);
    await member.get(historyPath + '/2/' + 'a'.repeat(32) + '/operations').expect(403);
    if (role === 'sales') {
      await write('/admin/view-as', { account_id: account.body.id }).expect(200);
      await agent.get(logPath).expect(403);
      await agent.get(historyPath).expect(403);
      await agent.get(historyPath + '/capture').expect(403);
      await agent.get(historyPath + '/2/' + 'a'.repeat(32) + '/operations').expect(403);
    }
  }
});

test('AI service logs merge a handover with project-scoped history and tolerate old and offline bridges', async (t) => {
  const { db, agent, write } = await fixture(t);
  const project = (await write('/projects', { name: 'Log project' }).expect(201)).body.id;
  const other = (await write('/projects', { name: 'Other project' }).expect(201)).body.id;
  const call = await tracedJob(db, { name: 'qualification', project }, async () => {
    const call = serviceCall(project);
    call.attempt(db, 'agy', 'qualification', 'run').finish('timeout');
    call.attempt(db, 'codex', 'qualification', 'run').finish('ok', 'gpt-5');
    return call;
  });
  await turn();
  installAttempts(db);
  const row = {
    started_at: new Date().toISOString(),
    duration_ms: 180000,
    op: 'qualification',
    phase: 'run',
    model: 'gemini-4-neon-high',
    project_id: project,
    trace_id: call.headers['X-IMT-Trace-Id'],
    call_id: call.headers['X-IMT-Call-Id'],
    outcome: 'timeout',
    queue_ms: 0,
    input_chars: 100,
    output_chars: null,
    exit_code: null,
    first_output_ms: null,
    error_message: 'private-sentinel',
    prompt: 'private-sentinel',
  };
  const agy = 'ab'.repeat(32);
  const codex = 'cd'.repeat(32);
  let offline = false;
  const fake = createServer((req, res) => {
    assert.match(req.url!, /^\/logs\?since=/);
    if (req.headers.authorization === 'Bearer ' + codex) return res.writeHead(404).end('old');
    assert.equal(req.headers.authorization, 'Bearer ' + agy);
    if (offline) return req.socket.destroy();
    res.end(
      JSON.stringify({
        entries: [
          row,
          { ...row, phase: 'lease', outcome: 'ok', queue_ms: 23 },
          { ...row, project_id: other },
          { ...row, project_id: 99999 },
          { ...row, op: 'private-sentinel' },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const address = fake.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  Object.assign(process.env, {
    AGY_BRIDGE_URL: url,
    AGY_BRIDGE_TOKEN: agy,
    CODEX_BRIDGE_URL: url,
    CODEX_BRIDGE_TOKEN: codex,
  });
  t.after(() => {
    fake.close();
    fake.closeAllConnections();
    for (const key of [
      'AGY_BRIDGE_URL',
      'AGY_BRIDGE_TOKEN',
      'CODEX_BRIDGE_URL',
      'CODEX_BRIDGE_TOKEN',
    ])
      delete process.env[key];
  });
  const response = await agent.get(logPath).expect(200).expect('cache-control', 'no-store');
  assert.doesNotMatch(response.text, /private-sentinel/);
  const { entries, bridges } = response.body as ServicePage;
  assert.equal(entries.length, 3);
  assert.deepEqual(bridges, { agy: 'online', codex: 'log not available yet' });
  const joined = entries.find((r) => r.imt && r.engine === 'agy')!;
  assert.equal(joined.project, 'Log project');
  assert.equal(joined.job, 'JOB qualification');
  assert.equal(joined.bridge?.queue_ms, 23);
  assert.equal(joined.bridge?.duration_ms, 180000);
  assert.equal(entries.find((r) => r.project_id === other)?.job, null);
  assert.ok(entries.every((r, i) => !i || entries[i - 1].started_at >= r.started_at));
  offline = true;
  const local = (await agent.get(logPath + '?range=7d').expect(200)).body as ServicePage;
  assert.equal(local.bridges.agy, 'unreachable');
  assert.equal(local.entries.length, 2);
  assert.ok(
    local.entries.every((r) => r.handover === 'agy (timeout) \u2192 Codex (ok)' && !r.bridge),
  );
  await agent.get(logPath + '?range=bad').expect(400);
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

const testConfig: AiConfig = {
  provider: 'gemini',
  preset: 'gemini',
  api_key: 'not-a-real-key',
  model: 'fixture-model',
  source: 'fixture',
  base_url: '',
};
const operationsPath = (project: number, trace: string) =>
  historyPath + '/' + project + '/' + trace + '/operations';
const canary = 'private-canary@example.org';

test('failed agy calls record only usage reported by the provider', async (t) => {
  const { db, write } = await fixture(t);
  const projectId = (await write('/projects', { name: 'Usage' }).expect(201)).body.id;
  const config = bindConfig(
    { provider: 'agy' as const, projectUid: 'test-uid', modelHint: 'agy/dna', model: 'agy/dna', source: 'agy' as const, api_key: '' },
    { ...dispatchContext(db, projectId, 'dna'), funding: 'agy' },
  );
  for (const reported of [false, true]) {
    const generate = meteredGenerate(
      db,
      async (_config, _system, _input, opts) => {
        if (reported) opts.onUsage?.({ model: 'agy/actual', input_tokens: 120, output_tokens: 10 });
        throw new Error('Invalid reply');
      },
      { op: 'dna', feature: 'dna', projectId },
    );
    await assert.rejects(generate(config, '', {}, { op: 'dna' }), /Invalid reply/);
  }
  assert.deepEqual(
    db.prepare('SELECT model,input_tokens,cost_micros FROM ai_usage_events WHERE project_id=?').all(projectId),
    [{ model: 'agy/actual', input_tokens: 120, cost_micros: 0 }],
  );
});

test('agy inspection and usage keep the actual model and tokens at zero cost', async (t) => {
  const { db, agent, write } = await fixture(t);
  const project = (await write('/projects', { name: 'Metering' }).expect(201)).body.id;
  const config = bindConfig(
    { provider: 'agy' as const, projectUid: 'test-uid', modelHint: 'agy/dna', model: 'agy/dna', source: 'agy' as const, api_key: '' },
    { ...dispatchContext(db, project, 'dna'), funding: 'agy' },
  );
  const generate = meteredGenerate(
    db,
    traceGeneration(async (_config, _system, _input, opts) => {
      opts.onUsage?.({ model: 'agy/actual', input_tokens: 120, output_tokens: 10 });
      return {};
    }),
    { op: 'dna', feature: 'dna', projectId: project },
  );
  const trace = await tracedJob(db, { name: 'dna-refresh', project }, async () => {
    await generate(config, '', {}, { op: 'dna' });
    return currentTraceId()!;
  });
  await turn();
  const history = await agent.get(historyPath).query({ trace_id: trace }).expect(200);
  const operations = await agent.get(operationsPath(project, trace)).expect(200);
  const usage = history.body.items[0].usage[0];
  assert.equal(usage.cost_source, 'none');
  for (const item of [usage, operations.body.items[0]]) {
    assert.equal(item.provider, 'agy');
    assert.equal(item.funding, 'agy');
    assert.equal(item.model, 'agy/actual');
    assert.equal(item.cost_micros, 0);
    assert.equal(item.input_tokens, 120);
    assert.equal(item.output_tokens, 10);
  }
  assert.equal(operations.body.totals.cost_micros, 0);
});

test('Worker traces group fallback HTTP attempts under the right model calls and reconcile usage without double charging', async (t) => {
  const { db, agent, write, toggle } = await fixture(t);
  const project = (await write('/projects', { name: 'Worker one' })).body.id;
  const second = (await write('/projects', { name: 'Worker two' })).body.id;
  const lead = (await write('/projects/' + project + '/leads', { name: 'Alpha' })).body.id;
  const { body: settings } = await toggle(true);
  assert.equal(settings.enabled, true);
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(
    'ai_price_table',
    JSON.stringify({ 'fixture-model': { in_per_m: 1, out_per_m: 3 } }),
  );
  const parent = 'b'.repeat(32);
  let i = 0;
  const invoke = traceGeneration(async (_provider, _template, _input, opts) => {
    await traceNetwork(
      'POST',
      async () => ({ status: 429 }),
      'https://api.openai.com/query?secret=' + canary,
    );
    await traceNetwork(
      'POST',
      async () => ({ status: 200 }),
      'https://api.openai.com/v1/responses',
    );
    extraTokens(3, 1);
    opts?.onUsage?.({ input_tokens: 10, output_tokens: 5 });
    if (i++ === 0) throw new Error('Invalid JSON ' + canary);
    return {
      decision: 'QUALIFIED',
      score: 86,
      thoughts: canary,
      notes: '<script>alert(1)</script>',
      criteria: [{ outcome: 'MATCH', source_ids: ['E1'], quote: canary }],
    };
  });
  const input = {
    lead: { contact_name: 'Sensitive person' },
    documents: ['Secret report'],
    evidence_index: [{ id: 'E1', kind: 'website', url: canary }],
  };
  const trace = await tracedJob(db, { name: 'qualification', project, lead, parent }, async () => {
    const call = () =>
      withFeature('qualification', () =>
        invoke(testConfig, 'Plan short public web searches ' + canary, input, { op: 'diagnostic' }),
      );
    await assert.rejects(call(), /Invalid JSON/);
    await call();
    await traceQualification({ score: 50, decision: 'NEEDS_REVIEW', criteria: [], exclusions: [] });
    return currentTraceId()!;
  });
  await turn();
  assert.notEqual(trace, parent);
  assert.equal(currentTraceId(), null);
  const { body: list } = await agent
    .get(historyPath)
    .query({
      project_id: project,
      lead_id: lead,
      ai_only: 1,
      model: 'fixture-model',
      provider: 'gemini',
      feature: 'qualification',
    })
    .expect(200);
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].parent_trace_id, parent);
  assert.equal(list.items[0].method, 'JOB');
  const children = await agent
    .get(historyPath)
    .query({ project_id: project, parent_trace_id: parent })
    .expect(200);
  assert.equal(children.body.items.length, 1);
  assert.equal(children.body.items[0].trace_id, trace);
  await agent.get(historyPath).query({ parent_trace_id: 'bad' }).expect(400);
  assert.equal(list.items[0].trace_id, trace);
  await agent.get(operationsPath(second, trace)).expect(404);
  await agent.get(operationsPath(0, trace)).expect(404);
  const { body, text } = await agent.get(operationsPath(project, trace)).expect(200);
  assert.deepEqual(body.totals, {
    calls: 2,
    input_tokens: 20,
    output_tokens: 10,
    cost_micros: 50,
    units: null,
  });
  const models = body.items.filter((x: { operation: string }) => x.operation === 'AI generation');
  assert.equal(models.length, 2);
  assert.equal(models[0].error_code, 'invalid_response');
  assert.equal(models[1].attempt, 2);
  assert.equal(models[1].reasoning_tokens, 1);
  assert.equal(models[1].cached_tokens, 3);
  assert.equal(models[1].payload.result.decision, 'QUALIFIED');
  assert.equal(models[1].payload.input.evidence_index[0].id, 'E1');
  assert.equal(
    body.items.find((x: { operation: string }) => x.operation === 'Saved qualification').payload
      .result.decision,
    'NEEDS_REVIEW',
  );
  for (const model of models) {
    const http = body.items.filter(
      (x: { parent_span_id: string }) => x.parent_span_id === model.span_id,
    );
    assert.deepEqual(
      http.map((x: { status: number }) => x.status),
      [429, 200],
    );
    assert.equal(http[0].error_code, 'throttled');
    assert.equal(http[1].destination, 'api.openai.com');
    assert.equal(http[1].attempt, 2);
  }
  assert.doesNotMatch(text, /private-canary|Secret report|Sensitive person|<script>|thoughts/);
  const stored = db
    .prepare('SELECT ciphertext FROM inspection_payloads WHERE project_id=? AND trace_id=?')
    .pluck()
    .all(project, trace);
  assert.equal(stored.length, 3);
  assert.ok(stored.every((x) => String(x).startsWith('enc:v1:')));
  await toggle(false);
  assert.equal(
    db.prepare('SELECT COUNT(*) FROM inspection_payloads WHERE project_id=?').pluck().get(project),
    0,
  );
  assert.doesNotMatch((await agent.get(operationsPath(project, trace))).text, /"payload"/);
});

test('Missing attempt usage stays unknown even when another attempt reported zero and a timeout still has a trace', async (t) => {
  const { db, agent, write } = await fixture(t);
  const project = (await write('/projects', { name: 'Timeout fixture' })).body.id;
  let trace = '';
  await assert.rejects(
    tracedJob(db, { project, name: 'signals' }, async () => {
      trace = currentTraceId()!;
      await traceGeneration(async (_c, _s, _i, options) => {
        options?.onUsage?.({ input_tokens: 0, output_tokens: 0 });
        return {};
      })(testConfig, 'first', {}, { op: 'diagnostic' });
      await traceGeneration(async () => {
        throw new Error('Timeout ' + canary);
      })(testConfig, 'second', {}, { op: 'diagnostic' });
    }),
    /Timeout/,
  );
  await turn();
  const { body } = await agent
    .get(historyPath)
    .query({ project_id: project, outcome: 'error', trace_id: trace })
    .expect(200);
  assert.equal(body.items.length, 1);
  const details = await agent.get(operationsPath(project, trace)).expect(200);
  assert.equal(details.body.totals.calls, 2);
  assert.equal(details.body.totals.input_tokens, null);
  assert.equal(details.body.totals.output_tokens, null);
  assert.equal(details.body.totals.cost_micros, null);
  assert.equal(details.body.items[0].input_tokens, 0);
  assert.equal(details.body.items[1].error_code, 'timeout');
  assert.doesNotMatch(details.text, /private-canary|payload/);
});

test('Workspace calls cannot expose content, including when workspace capture is enabled', async (t) => {
  const { db, agent, toggle } = await fixture(t);
  await toggle(true);
  const trace = await tracedJob(db, { project: null, name: 'mail-sync' }, async () => {
    await traceGeneration(async () => ({ ok: true, subject: canary }))(testConfig, 'inbox', {
      body: canary,
    }, { op: 'diagnostic' });
    return currentTraceId()!;
  });
  await turn();
  const details = await agent.get(operationsPath(0, trace)).expect(200);
  assert.equal(details.body.totals.calls, 1);
  assert.doesNotMatch(details.text, /private-canary|payload/);
  assert.equal(details.headers['cache-control'], 'no-store');
});

test('Contact erasure invalidates pending batch captures only inside the affected project', async (t) => {
  const { db, agent, write, toggle, csrf } = await fixture(t);
  const project = (await write('/projects', { name: 'Erasure fixture' })).body.id;
  const second = (await write('/projects', { name: 'Unaffected fixture' })).body.id;
  const lead = (await write('/projects/' + project + '/leads', { name: 'Example supplier' })).body
    .id;
  await toggle(true);
  const record = (project: number) =>
    tracedJob(db, { project, name: 'signals' }, async () => {
      await traceGeneration(async () => ({ score: 80 }))(testConfig, 'fixture', {}, { op: 'diagnostic' });
    });
  const count = (id: number) =>
    db.prepare('SELECT count(*) FROM inspection_payloads WHERE project_id=?').pluck().get(id);
  await Promise.all([record(project), record(second)]);
  await turn();
  assert.equal(count(project), 1);
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const active = tracedJob(db, { project, name: 'qualification' }, async () => {
    await paused;
    await traceGeneration(async () => ({ score: 90 }))(testConfig, 'fixture', {}, { op: 'diagnostic' });
  });
  await agent
    .delete('/api/projects/' + project + '/leads/' + lead + '/contact')
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', csrf)
    .expect(200);
  resume();
  await active;
  await turn();
  assert.equal(count(project), 0);
  assert.equal(count(second), 1);
  await record(project);
  await turn();
  assert.equal(count(project), 1);
});

test('Disable then re-enable never republishes an in-flight response from the previous consent session', async (t) => {
  const { db, write, toggle } = await fixture(t);
  const project = (await write('/projects', { name: 'Consent fixture' })).body.id;
  await toggle(true);
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const active = tracedJob(db, { project, name: 'dna-refresh' }, async () => {
    await wait;
    await traceGeneration(async () => ({ ok: true }))(testConfig, 'fixture', {}, { op: 'diagnostic' });
  });
  await toggle(false);
  await toggle(true);
  resume();
  await active;
  await turn();
  assert.equal(
    db.prepare('SELECT count(*) FROM inspection_payloads WHERE project_id=?').pluck().get(project),
    0,
  );
  assert.equal(
    db.prepare('SELECT count(*) FROM request_operations WHERE project_id=?').pluck().get(project),
    1,
  );
});

test('History truncates its timeline but still accounts for all stored attempts and expires metadata with payloads', async (t) => {
  const { agent, db, write, toggle } = await fixture(t);
  const project = (await write('/projects', { name: 'Retention fixture' })).body.id;
  await toggle(true);
  const trace = await tracedJob(db, { project, name: 'signals' }, async () => {
    const generate = traceGeneration(async (_c, _s, _i, opts) => {
      opts?.onUsage?.({ input_tokens: 2, output_tokens: 1 });
      return { ok: true };
    });
    for (let i = 0; i < 201; i++) await generate(testConfig, 'fixture', {}, { op: 'diagnostic' });
    return currentTraceId()!;
  });
  await turn();
  const details = await agent.get(operationsPath(project, trace)).expect(200);
  assert.equal(details.body.items.length, 200);
  assert.equal(details.body.truncated, true);
  assert.equal(details.body.totals.calls, 201);
  assert.equal(details.body.totals.input_tokens, 402);
  pruneInspection(db, Date.now() + 2 * 86400000);
  const afterExpiry = await agent.get(operationsPath(project, trace)).expect(200);
  assert.doesNotMatch(afterExpiry.text, /"payload"/);
  pruneInspection(db, Date.now() + 31 * 86400000);
  await agent.get(operationsPath(project, trace)).expect(404);
  for (const table of ['request_operations', 'inspection_payloads'])
    assert.equal(
      db
        .prepare('SELECT count(*) FROM ' + table + ' WHERE project_id=? AND trace_id=?')
        .pluck()
        .get(project, trace),
      0,
    );
});

test('A failed operation collector leaves business output intact and exposes only a dropped counter', async (t) => {
  const { db, write, agent } = await fixture(t);
  const project = (await write('/projects', { name: 'Unavailable collector' })).body.id;
  db.exec(
    "CREATE TRIGGER outage BEFORE INSERT ON request_operations BEGIN SELECT RAISE(ABORT,'sensitive failure'); END",
  );
  const result = await tracedJob(db, { project, name: 'signals' }, () =>
    traceGeneration(async () => ({ ok: true }))(testConfig, 'fixture', {}, { op: 'diagnostic' }),
  );
  await turn();
  assert.deepEqual(result, { ok: true });
  const health = await agent.get(historyPath + '/capture').expect(200);
  assert.ok(health.body.dropped > 0);
  assert.doesNotMatch(health.text, /sensitive failure/);
});

test('Redirect metadata preserves the first status and Places page units agree with the API ledger', async (t) => {
  const { agent, db, write, toggle } = await fixture(t);
  const project = (await write('/projects', { name: 'Redirect fixture' })).body.id;
  await toggle(true);
  const trace = await tracedJob(db, { project, name: 'signals' }, async () => {
    const response = await traceNetwork(
      'GET',
      async () => {
        markRedirect(302);
        return traceNetwork(
          'GET',
          async () => ({ status: 200 }),
          'https://private-canary.example/destination',
        );
      },
      'https://private-canary.example/?token=abc',
    );
    assert.equal(response.status, 200);
    await tracePlaces(async () =>
      Array.from({ length: 21 }, () => ({ websiteUri: 'https://supplier.example/path' })),
    )({
      query: 'Suppliers',
      location: 'Dubai',
      maxResults: 40,
      apiKey: canary,
    });
    return currentTraceId()!;
  });
  await turn();
  const { body, text } = await agent.get(operationsPath(project, trace)).expect(200);
  const redirect = body.items.find((item: { status: number }) => item.status === 302);
  const final = body.items.find((item: { status: number }) => item.status === 200);
  assert.equal(final.parent_span_id, redirect.span_id);
  assert.equal(body.totals.units, 2);
  assert.equal(body.totals.calls, 0);
  assert.match(text, /Suppliers in Dubai/);
  assert.doesNotMatch(text, /private-canary|token=abc|destination\//);
});
