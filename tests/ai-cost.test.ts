import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { getProject } from '../server/lead-query';
import { libraryQualificationEstimate } from '../server/lead-library-jobs';
import { computeTrainingImpact } from '../server/rule-suggestions';
import { now, type DB } from '../server/database';
import { budgetedQualification } from '../server/qualification-limits';
import type { AiConfig, Generate } from '../server/ai';
import {
  aiCostSummary,
  assertUsageModel,
  costByFeatureSince,
  costForLead,
  getAiPriceTable,
  installAiCostSchema,
  qualificationSpendMicros,
  meteredGenerate,
  recordAiUsage,
  saveAiPriceTable,
} from '../server/ai-cost';

const adminPassword = 'Disposable-aicost-admin-2026';
const bdaPassword = 'Disposable-aicost-bda-2026';
const salesPassword = 'Disposable-aicost-sales-2026';

const sampleConfig: AiConfig = {
  provider: 'gemini',
  preset: 'gemini',
  model: 'gemini-2.5-flash',
  base_url: 'https://api.openai.com/v1',
  api_key: 'fake-key',
  source: 'database',
};

function makeFixture(options?: { generate?: Generate }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-aicost-'));
  const instance = createApp({
    dataDir,
    runJobs: false,
    fetchWebsite: async (url) => ({
      url,
      content: 'Pump Works GmbH manufactures industrial pumps in Pune, India.',
      truncated: false,
      links: [],
    }),
    generate: options?.generate,
  });
  return {
    dataDir,
    ...instance,
    cleanup() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function setupUsers(app: ReturnType<typeof createApp>['app']) {
  const admin = request.agent(app);
  const setup = await admin
    .post('/api/auth/setup')
    .set('X-Requested-With', 'Innovista')
    .send({
      username: 'cost-admin',
      name: 'Cost Manager',
      password: adminPassword,
    })
    .expect(201);
  const adminCsrf = setup.body.csrf_token as string;
  const adminReq = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
    const req = admin[method]('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', adminCsrf);
    return body === undefined ? req : req.send(body);
  };

  const { body: bdaUser } = await adminReq('post', '/users', {
    name: 'Cost BDA',
    username: 'cost-bda',
    password: bdaPassword,
    role: 'researcher',
  }).expect(201);
  const bda = request.agent(app);
  const bdaLogin = await bda
    .post('/api/auth/login')
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'cost-bda', password: bdaPassword })
    .expect(200);
  const bdaCsrf = bdaLogin.body.csrf_token as string;
  const bdaReq = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
    const req = bda[method]('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', bdaCsrf);
    return body === undefined ? req : req.send(body);
  };

  const { body: salesUser } = await adminReq('post', '/users', {
    name: 'Cost Sales',
    username: 'cost-sales',
    password: salesPassword,
    role: 'sales',
  }).expect(201);
  const sales = request.agent(app);
  const salesLogin = await sales
    .post('/api/auth/login')
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'cost-sales', password: salesPassword })
    .expect(200);
  const salesCsrf = salesLogin.body.csrf_token as string;
  const salesReq = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
    const req = sales[method]('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', salesCsrf);
    return body === undefined ? req : req.send(body);
  };

  return {
    adminReq,
    bdaReq,
    salesReq,
    bdaId: bdaUser.id as number,
    salesId: salesUser.id as number,
  };
}

async function createTrainedProject(
  adminReq: Awaited<ReturnType<typeof setupUsers>>['adminReq'],
  db: DB,
  name: string,
  criterion = 'Manufactures pumps',
) {
  const project = { name, description: 'Find pump makers', website: 'https://example.org' };
  const {
    body: { id, revision },
  } = await adminReq('post', '/projects', project).expect(201);
  db.prepare(
    'INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,?,?,?,?)',
  ).run(
    id,
    revision,
    JSON.stringify({ project, rubric: { criteria: [criterion], exclusions: [] }, sources: [] }),
    now(),
    'fixture',
  );
  db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(id);
  return id as number;
}

async function createLead(
  adminReq: Awaited<ReturnType<typeof setupUsers>>['adminReq'],
  projectId: number,
  name = 'Pump Works',
) {
  const {
    body: { id },
  } = await adminReq('post', `/projects/${projectId}/leads`, {
    name,
    website: `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example.org`,
    country: 'India',
    city: 'Pune',
    industry: 'Industrial pumps',
    employee_count: '50',
    contact_name: 'Test Contact',
    contact_role: 'Engineer',
    contact_email: 'contact@example.org',
    contact_phone: '+91 1234567890',
  }).expect(201);
  return id as number;
}

test('same model under two payers stays separate and only workspace usage is charged', async (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);
  const { db } = fx;
  const { adminReq } = await setupUsers(fx.app);
  const projectId = await createTrainedProject(adminReq, db, 'Changing payer');
  const month = now().slice(0, 7);
  for (const funding of ['workspace', 'project', 'agy'] as const) {
    recordAiUsage(db, {
      projectId, funding, feature: 'qualification', month,
      provider: funding === 'agy' ? 'agy' : 'openai_compatible',
      model: funding === 'agy' ? 'agy/x' : 'gpt-6-sol',
      inputTokens: 100, outputTokens: 10,
    });
  }
  assert.equal(qualificationSpendMicros(db, month), 300);
  const report = aiCostSummary(db, month);
  assert.deepEqual(report.models_seen, ['gpt-6-sol']);
  assert.deepEqual(
    report.by_model.map(r => [r.model, r.funding, r.input_tokens, r.cost_usd]),
    [['agy/x', 'agy', 100, 0], ['gpt-6-sol', 'project', 100, 0.0003], ['gpt-6-sol', 'workspace', 100, 0.0003]],
  );
  assert.deepEqual(db.prepare("SELECT cost_source,cost_micros FROM ai_usage_events WHERE funding='agy'").get(),
    { cost_source: 'none', cost_micros: 0 });
});

test('cost reports separate payers and agy never masks unpriced usage', async (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);
  const { db } = fx;
  const { adminReq } = await setupUsers(fx.app);
  const projectId = await createTrainedProject(adminReq, db, 'Mixed funding');
  const leadId = await createLead(adminReq, projectId);
  const createdAt = now();
  const event = { projectId, leadId, createdAt, feature: 'dna', inputTokens: 100, outputTokens: 10 } as const;
  recordAiUsage(db, { ...event, funding: 'agy', model: 'agy/dna' });
  assert.equal(costForLead(db, projectId, leadId).cost_usd, 0);
  for (const funding of ['workspace', 'project'] as const) {
    recordAiUsage(db, { ...event, funding, model: 'unpriced-model' });
  }

  const report = aiCostSummary(db, createdAt.slice(0, 7));
  const lead = costForLead(db, projectId, leadId);
  assert.equal(lead.cost_usd, null);
  assert.equal(lead.input_tokens, 300);
  for (const rows of [
    report.by_feature,
    report.by_project,
    costByFeatureSince(db, projectId, createdAt),
    lead.by_feature,
  ]) {
    assert.equal(rows.length, 3);
    assert.deepEqual(
      Object.fromEntries(rows.map((row) => [row.funding, [row.events, row.cost_usd]])),
      { agy: [1, 0], project: [1, null], workspace: [1, null] },
    );
  }
});

test('training impact and Lead Library estimate agy at zero and unknown models at null', async (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);
  const { db } = fx;
  const { adminReq } = await setupUsers(fx.app);
  const id = await createTrainedProject(adminReq, db, 'Subscription estimates');
  const lead = await createLead(adminReq, id);
  const project = getProject(db, id);
  const model = 'agy/qualification';
  assert.equal(computeTrainingImpact(db, project, model).estimate.cost_usd, 0);
  const run = db.prepare(
    `INSERT INTO qualification_runs
       (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,
        provider,model,created_at,created_by,input_tokens,output_tokens)
     VALUES (?,?,1,1,'{}','[]','gemini','previous-model',?,'fixture',100,50)`,
  ).run(id, lead, now());
  db.prepare('UPDATE leads SET latest_run_id=? WHERE project_id=? AND id=?')
    .run(run.lastInsertRowid, id, lead);
  const { estimate } = computeTrainingImpact(db, project, model);
  assert.equal(estimate.input_tokens, 100);
  assert.equal(estimate.cost_usd, 0);
  assert.deepEqual(libraryQualificationEstimate(db, model, 2), { count: 2, model, cost_usd: 0 });
  assert.equal(computeTrainingImpact(db, project, 'unknown').estimate.cost_usd, null);
  assert.equal(libraryQualificationEstimate(db, 'unknown', 2).cost_usd, null);
});

test('agy/x price save returns 400', async (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);
  const { adminReq } = await setupUsers(fx.app);
  for (const model of ['agy/x', ' AGY/x ']) {
    await adminReq('put', '/settings/ai-cost/prices', {
      prices: { [model]: { in_per_m: 1, out_per_m: 2 } },
    }).expect(400);
  }
});

test('invalid models fail before dispatch and before any usage insert', async (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const ctx = { op:'diagnostic' as const, feature: 'other' as const, projectId: null };
  const send = meteredGenerate(fx.db, async () => assert.fail('unexpected dispatch'), ctx);
  fx.db.prepare("INSERT INTO settings(key,value) VALUES('api_key',?)").run(fx.secrets.encrypt('opaque-key'));
  await assert.rejects(send({ ...sampleConfig, model: sampleConfig.api_key }, 'sys', {}, { op: 'diagnostic' }), { status: 400 });
  for (const model of [
    'opaque-key',
    '  opaque-key  ',
    '\topaque-key\n',
    'sk-or-private',
    'hf_private',
    'typesafe/jev',
    'bad name',
    'x'.repeat(121),
  ]) {
    assert.throws(() => assertUsageModel(fx.db, model), { status: 400 });
    await assert.rejects(send({ ...sampleConfig, model }, 'sys', {}, { op: 'diagnostic' }), { status: 400 });
    assert.throws(() => recordAiUsage(fx.db, { ...ctx, model }), { status: 400 });
  }
  // A saved workspace key that itself carried padding is still refused with or without spaces on model.
  fx.db
    .prepare("UPDATE settings SET value=? WHERE key='api_key'")
    .run(fx.secrets.encrypt('  padded-workspace-key  '));
  for (const model of ['padded-workspace-key', '  padded-workspace-key  ']) {
    assert.throws(() => assertUsageModel(fx.db, model), { status: 400 });
    assert.throws(() => recordAiUsage(fx.db, { ...ctx, model }), { status: 400 });
  }
  assert.equal(fx.db.prepare('SELECT COUNT(*) FROM ai_usage_events').pluck().get(), 0);
});

test('1-4. meteredGenerate sums repeated onUsage, handles missing usage, records on throw, and computes cost_micros', async (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const { adminReq } = await setupUsers(fx.app);
  const projectId = await createTrainedProject(adminReq, fx.db, 'Wrapper project');
  const leadId = await createLead(adminReq, projectId, 'Alpha Pumps');

  // Install schema twice to verify idempotency on existing DB
  installAiCostSchema(fx.db);
  installAiCostSchema(fx.db);

  // 1. Repeated onUsage calls in one generate invocation -> one row with summed tokens
  const twice: Generate = async (_cfg, _sys, _in, opts) => {
    opts?.onUsage?.({ input_tokens: 1000, output_tokens: 200 });
    opts?.onUsage?.({ input_tokens: 500, output_tokens: 150 });
    return { ok: true };
  };
  const wrappedTwice = meteredGenerate(fx.db, twice, { op: 'video',
    feature: 'video_script',
    projectId,
    leadId,
    actor: 'Cost Manager',
  });
  await wrappedTwice(sampleConfig, 'SECRET_PROMPT_TEXT', { secret: 'INPUT_DATA' }, { op: 'video' });

  const rowsAfter1 = fx.db
    .prepare('SELECT * FROM ai_usage_events WHERE project_id=? ORDER BY id')
    .all(projectId) as Array<Record<string, unknown>>;
  assert.equal(rowsAfter1.length, 1);
  assert.equal(rowsAfter1[0].feature, 'video_script');
  assert.equal(rowsAfter1[0].input_tokens, 1500);
  assert.equal(rowsAfter1[0].output_tokens, 350);
  assert.equal(rowsAfter1[0].cost_micros, null);
  assert.equal(rowsAfter1[0].cost_source, 'none');
  // Never stores prompt or output text
  assert.ok(!JSON.stringify(rowsAfter1[0]).includes('SECRET_PROMPT_TEXT'));
  assert.ok(!JSON.stringify(rowsAfter1[0]).includes('INPUT_DATA'));

  // 2. Fake that never calls onUsage -> NULL tokens and NULL cost
  const silent: Generate = async () => ({ ok: true });
  await meteredGenerate(fx.db, silent, { op: 'dna',
    feature: 'dna',
    projectId,
    leadId,
    actor: 'Cost Manager',
  })(sampleConfig, 'sys', {}, { op: 'dna' });

  const rowsAfter2 = fx.db
    .prepare('SELECT * FROM ai_usage_events WHERE project_id=? ORDER BY id')
    .all(projectId) as Array<Record<string, unknown>>;
  assert.equal(rowsAfter2.length, 2);
  assert.equal(rowsAfter2[1].feature, 'dna');
  assert.equal(rowsAfter2[1].input_tokens, null);
  assert.equal(rowsAfter2[1].output_tokens, null);
  assert.equal(rowsAfter2[1].cost_micros, null);
  assert.equal(rowsAfter2[1].cost_source, 'none');

  // 3. Call that throws still records a row (feature, no text) and rethrows the same error
  const boom = new Error('provider boom');
  const failing: Generate = async (_cfg, _sys, _in, opts) => {
    opts?.onUsage?.({ input_tokens: 400, output_tokens: 50 });
    throw boom;
  };
  await assert.rejects(
    () =>
      meteredGenerate(fx.db, failing, { op: 'video',
        feature: 'video_script',
        projectId,
        leadId,
        actor: 'Cost Manager',
      })(sampleConfig, 'PRIVATE_SYSTEM_PROMPT', { private: 'BODY' }, { op: 'video' }),
    (err: unknown) => err === boom,
  );
  const rowsAfter3 = fx.db
    .prepare('SELECT * FROM ai_usage_events WHERE project_id=? ORDER BY id')
    .all(projectId) as Array<Record<string, unknown>>;
  assert.equal(rowsAfter3.length, 3);
  assert.equal(rowsAfter3[2].feature, 'video_script');
  assert.equal(rowsAfter3[2].input_tokens, 400);
  assert.equal(rowsAfter3[2].output_tokens, 50);
  assert.ok(!JSON.stringify(rowsAfter3[2]).includes('PRIVATE_SYSTEM_PROMPT'));

  // 4. With a price entry for the model, cost_micros equals hand-computed value; without it, NULL and 'none'
  saveAiPriceTable(fx.db, {
    'gemini-2.5-flash': { in_per_m: 0.3, out_per_m: 2.5 },
  });
  // 2000 * 0.30 + 1000 * 2.50 = 600 + 2500 = 3100 micros ($0.0031)
  const priced: Generate = async (_cfg, _sys, _in, opts) => {
    opts?.onUsage?.({ input_tokens: 2000, output_tokens: 1000 });
    return { ok: true };
  };
  await meteredGenerate(fx.db, priced, { op: 'video',
    feature: 'video_script',
    projectId,
    leadId,
    actor: 'Cost Manager',
  })(sampleConfig, 'sys', {}, { op: 'video' });

  await meteredGenerate(fx.db, priced, { op: 'video',
    feature: 'video_script',
    projectId,
    leadId,
    actor: 'Cost Manager',
  })({ ...sampleConfig, model: 'unpriced-model' }, 'sys', {}, { op: 'video' });

  const rowsAfter4 = fx.db
    .prepare('SELECT * FROM ai_usage_events WHERE project_id=? ORDER BY id')
    .all(projectId) as Array<Record<string, unknown>>;
  assert.equal(rowsAfter4.length, 5);
  assert.equal(rowsAfter4[3].cost_micros, 3100);
  assert.equal(rowsAfter4[3].cost_source, 'price_table');
  assert.equal(rowsAfter4[4].cost_micros, null);
  assert.equal(rowsAfter4[4].cost_source, 'none');

  // Direct local image render hook (4.1): provider '', model 'resvg', tokens NULL, cost_micros 0, cost_source 'none'
  recordAiUsage(fx.db, {
    feature: 'company_image',
    projectId,
    leadId,
    provider: '',
    model: 'resvg',
    inputTokens: null,
    outputTokens: null,
    units: 1,
    costMicros: 0,
    costSource: 'none',
    actor: 'Cost Manager',
  });
  const imgRow = fx.db
    .prepare("SELECT * FROM ai_usage_events WHERE feature='company_image'")
    .get() as Record<string, unknown>;
  assert.equal(imgRow.provider, '');
  assert.equal(imgRow.model, 'resvg');
  assert.equal(imgRow.input_tokens, null);
  assert.equal(imgRow.output_tokens, null);
  assert.equal(imgRow.units, 1);
  assert.equal(imgRow.cost_micros, 0);
  assert.equal(imgRow.cost_source, 'none');
});

test('5. PUT /api/settings/ai-cost/prices enforces adminOnly, validates limits, and audits without numbers', async (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const { adminReq, bdaReq, salesReq } = await setupUsers(fx.app);

  // Settings keeps editable entries separate from the standard rates.
  const initial = await adminReq('get', '/settings/ai-cost/prices').expect(200);
  const sol = { in_per_m: 2, out_per_m: 10 };
  const luna = { in_per_m: 0.1, out_per_m: 0.5 };
  const built_in = {
    'gpt-6-sol': sol,
    'openai/gpt-6-sol': sol,
    'gpt-6-luna': luna,
    'openai/gpt-6-luna': luna,
  };
  assert.deepEqual(initial.body, { prices: {}, built_in });
  assert.deepEqual(getAiPriceTable(fx.db), built_in);

  // 403 for researcher and sales on both GET and PUT
  await bdaReq('get', '/settings/ai-cost/prices').expect(403);
  await salesReq('get', '/settings/ai-cost/prices').expect(403);
  await bdaReq('put', '/settings/ai-cost/prices', {
    prices: { 'gemini-2.5-flash': { in_per_m: 0.3, out_per_m: 2.5 } },
  }).expect(403);
  await salesReq('put', '/settings/ai-cost/prices', {
    prices: { 'gemini-2.5-flash': { in_per_m: 0.3, out_per_m: 2.5 } },
  }).expect(403);

  // 400 for negative price
  await adminReq('put', '/settings/ai-cost/prices', {
    prices: { 'gemini-2.5-flash': { in_per_m: -1, out_per_m: 2.5 } },
  }).expect(400);

  // 400 for non-numeric price
  await adminReq('put', '/settings/ai-cost/prices', {
    prices: { 'gemini-2.5-flash': { in_per_m: 'free', out_per_m: 2.5 } },
  }).expect(400);

  // 400 for more than 50 models
  const tooMany: Record<string, { in_per_m: number; out_per_m: number }> = {};
  for (let i = 0; i < 51; i++) tooMany[`model-${i}`] = { in_per_m: 1, out_per_m: 2 };
  await adminReq('put', '/settings/ai-cost/prices', { prices: tooMany }).expect(400);

  // 400 for model name over 120 characters
  await adminReq('put', '/settings/ai-cost/prices', {
    prices: { ['m'.repeat(121)]: { in_per_m: 1, out_per_m: 2 } },
  }).expect(400);

  // 200 for a valid table
  const good = {
    'gpt-6-sol': { in_per_m: 0, out_per_m: 7 },
    'gemini-2.5-flash': { in_per_m: 0.3, out_per_m: 2.5 },
    'gpt-4.1-mini': { in_per_m: 0.4, out_per_m: 1.6 },
  };
  const saved = await adminReq('put', '/settings/ai-cost/prices', { prices: good }).expect(200);
  assert.deepEqual(saved.body, { prices: good });

  const reloaded = await adminReq('get', '/settings/ai-cost/prices').expect(200);
  assert.deepEqual(reloaded.body, { prices: good, built_in });
  assert.deepEqual(getAiPriceTable(fx.db), { ...built_in, ...good });

  // Audit row exists and its detail contains no number
  const auditRow = fx.db
    .prepare("SELECT actor, action, detail FROM audit_events WHERE action='settings.ai_prices_updated' ORDER BY id DESC LIMIT 1")
    .get() as { actor: string; action: string; detail: string } | undefined;
  assert.ok(auditRow, 'settings.ai_prices_updated audit row should exist');
  assert.equal(auditRow.actor, 'Cost Manager');
  assert.ok(!/\d/.test(auditRow.detail), `Audit detail must contain no number, got: ${auditRow.detail}`);
});

test('6. GET /api/settings/ai-cost enforces adminOnly, groups by_feature across projects, and rejects bad month', async (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const { adminReq, bdaReq, salesReq } = await setupUsers(fx.app);
  const p1 = await createTrainedProject(adminReq, fx.db, 'Project One');
  const p2 = await createTrainedProject(adminReq, fx.db, 'Project Two');
  const l1 = await createLead(adminReq, p1, 'One Corp');
  const l2 = await createLead(adminReq, p2, 'Two Corp');

  await bdaReq('get', '/settings/ai-cost').expect(403);
  await salesReq('get', '/settings/ai-cost').expect(403);
  await adminReq('get', '/settings/ai-cost?month=2026-13').expect(400);
  await adminReq('get', '/settings/ai-cost?month=2026-00').expect(400);
  await adminReq('get', '/settings/ai-cost?month=not-a-month').expect(400);

  saveAiPriceTable(fx.db, { 'gemini-2.5-flash': { in_per_m: 1.0, out_per_m: 2.0 } });

  recordAiUsage(fx.db, {
    feature: 'video_script',
    projectId: p1,
    leadId: l1,
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    inputTokens: 1000,
    outputTokens: 500,
    units: 1,
    actor: 'Cost Manager',
    createdAt: '2026-05-10T10:00:00.000Z',
  });
  recordAiUsage(fx.db, {
    feature: 'video_script',
    projectId: p2,
    leadId: l2,
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    inputTokens: 2000,
    outputTokens: 1000,
    units: 1,
    actor: 'Cost Manager',
    createdAt: '2026-05-11T10:00:00.000Z',
  });
  // Different month must not leak into 2026-05
  recordAiUsage(fx.db, {
    feature: 'video_script',
    projectId: p1,
    leadId: l1,
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    inputTokens: 9999,
    outputTokens: 9999,
    units: 1,
    actor: 'Cost Manager',
    createdAt: '2026-06-01T10:00:00.000Z',
  });

  const res = await adminReq('get', '/settings/ai-cost?month=2026-05').expect(200);
  assert.equal(res.body.month, '2026-05');
  const scriptRow = res.body.by_feature.find((r: { feature: string }) => r.feature === 'video_script');
  assert.ok(scriptRow);
  assert.equal(scriptRow.events, 2);
  assert.equal(scriptRow.units, 2);
  assert.equal(scriptRow.input_tokens, 3000);
  assert.equal(scriptRow.output_tokens, 1500);
  // (1000*1 + 500*2) + (2000*1 + 1000*2) = 2000 + 4000 = 6000 micros = 0.006 USD
  assert.equal(scriptRow.cost_usd, 0.006);
  assert.equal(res.body.by_project.length, 2);
});

test('7. GET .../leads/:leadId/ai-cost scopes by project membership for BDA and Sales', async (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const { adminReq, bdaReq, salesReq, bdaId, salesId } = await setupUsers(fx.app);
  const p1 = await createTrainedProject(adminReq, fx.db, 'Assigned Project');
  const p2 = await createTrainedProject(adminReq, fx.db, 'Other Project');
  const l1 = await createLead(adminReq, p1, 'Assigned Co');
  const l2 = await createLead(adminReq, p2, 'Other Co');

  recordAiUsage(fx.db, {
    feature: 'video_script',
    projectId: p1,
    leadId: l1,
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    inputTokens: 4210,
    outputTokens: 880,
    actor: 'Cost Manager',
  });

  // Unassigned researcher and sales both get 404
  await bdaReq('get', `/projects/${p1}/leads/${l1}/ai-cost`).expect(404);
  await salesReq('get', `/projects/${p1}/leads/${l1}/ai-cost`).expect(404);

  // Assign both to p1 only
  await adminReq('put', `/users/${bdaId}/projects`, { project_ids: [p1] }).expect(200);
  await adminReq('put', `/users/${salesId}/projects`, { project_ids: [p1] }).expect(200);

  // Lead of another project answers 404 even for admin and assigned member
  await adminReq('get', `/projects/${p1}/leads/${l2}/ai-cost`).expect(404);
  await bdaReq('get', `/projects/${p1}/leads/${l2}/ai-cost`).expect(404);
  await salesReq('get', `/projects/${p1}/leads/${l2}/ai-cost`).expect(404);
  // Unassigned project answers 404
  await bdaReq('get', `/projects/${p2}/leads/${l2}/ai-cost`).expect(404);
  await salesReq('get', `/projects/${p2}/leads/${l2}/ai-cost`).expect(404);

  // Assigned researcher and sales get 200
  const bdaRes = await bdaReq('get', `/projects/${p1}/leads/${l1}/ai-cost`).expect(200);
  assert.equal(bdaRes.body.events.length, 1);
  assert.equal(bdaRes.body.cost_usd, null);
  assert.equal(bdaRes.body.input_tokens, 4210);
  assert.equal(bdaRes.body.output_tokens, 880);

  const salesRes = await salesReq('get', `/projects/${p1}/leads/${l1}/ai-cost`).expect(200);
  assert.equal(salesRes.body.events.length, 1);
  assert.equal(salesRes.body.cost_usd, null);
});

test('8-9. /usage preserves existing fields with by_feature: [] and qualification runs are not double counted', async (t) => {
  const criterion = 'Manufactures pumps';
  const fx = makeFixture({
    generate: async (_config, _system, _input, options) => {
      options?.onUsage?.({ input_tokens: 1200, output_tokens: 300 });
      return {
        decision: 'QUALIFIED',
        score: 100,
        confidence: 90,
        summary: 'Manufactures pumps.',
        criteria: [
          {
            criterion,
            outcome: 'MATCH',
            evidence: 'We manufacture pumps.',
            source_ids: ['E2'],
          },
        ],
        exclusions: [],
        gaps: [],
        next_steps: [],
      };
    },
  });
  t.after(() => fx.cleanup());
  const { adminReq } = await setupUsers(fx.app);
  const projectId = await createTrainedProject(adminReq, fx.db, 'Qualify Only', criterion);
  const leadId = await createLead(adminReq, projectId, 'Pump Co');

  await adminReq('post', `/projects/${projectId}/leads/${leadId}/qualify`, {}).expect(200);

  // 8. /usage returns exact existing fields plus by_feature: []
  const usageRes = await adminReq('get', `/projects/${projectId}/usage?days=30`).expect(200);
  assert.deepEqual(usageRes.body, {
    days: 30,
    runs: 1,
    input_tokens: 1200,
    output_tokens: 300,
    by_feature: [],
  });

  // 9. Manager /settings/ai-cost has exactly one qualification count (not double counted)
  const month = new Date().toISOString().slice(0, 7);
  const costRes = await adminReq('get', `/settings/ai-cost?month=${month}`).expect(200);
  const qualRow = costRes.body.by_feature.find((r: { feature: string }) => r.feature === 'qualification');
  assert.ok(qualRow, 'qualification row should appear in Manager by_feature');
  assert.equal(qualRow.events, 1);
  assert.equal(qualRow.units, 1);
  assert.equal(qualRow.input_tokens, 1200);
  assert.equal(qualRow.output_tokens, 300);
  assert.equal(qualRow.cost_usd, null);

  // Also verify zero rows were duplicated into ai_usage_events for qualification
  const duplicated = fx.db
    .prepare("SELECT COUNT(*) AS n FROM ai_usage_events WHERE feature='qualification'")
    .get() as { n: number };
  assert.equal(duplicated.n, 0);
});

test('10. POST .../video/cost validates bounds, checks project/ownership/role, and appends rows', async (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const { adminReq, bdaReq, salesReq, bdaId, salesId } = await setupUsers(fx.app);
  const p1 = await createTrainedProject(adminReq, fx.db, 'Video P1');
  const p2 = await createTrainedProject(adminReq, fx.db, 'Video P2');
  const l1 = await createLead(adminReq, p1, 'Video Lead');
  const l2 = await createLead(adminReq, p2, 'Other Lead');

  await adminReq('put', `/users/${bdaId}/projects`, { project_ids: [p1] }).expect(200);
  await adminReq('put', `/users/${salesId}/projects`, { project_ids: [p1] }).expect(200);

  // Sales gets 403
  await salesReq('post', `/projects/${p1}/leads/${l1}/video/cost`, { cost_usd: 2.5 }).expect(403);

  // Researcher who does NOT own the lead gets 403
  await bdaReq('post', `/projects/${p1}/leads/${l1}/video/cost`, { cost_usd: 2.5 }).expect(403);

  // Lead of another project answers 404
  await adminReq('post', `/projects/${p1}/leads/${l2}/video/cost`, { cost_usd: 2.5 }).expect(404);

  // Validation: negative or over 10,000 answers 400
  await adminReq('post', `/projects/${p1}/leads/${l1}/video/cost`, { cost_usd: -1 }).expect(400);
  await adminReq('post', `/projects/${p1}/leads/${l1}/video/cost`, { cost_usd: 10001 }).expect(400);

  // Assign lead to BDA -> owner can post
  await adminReq('put', `/projects/${p1}/leads/${l1}/assignment`, { account_id: bdaId }).expect(200);
  await bdaReq('post', `/projects/${p1}/leads/${l1}/video/cost`, { cost_usd: 1.25 }).expect(200);

  // Second post (by Manager) adds a second row
  await adminReq('post', `/projects/${p1}/leads/${l1}/video/cost`, { cost_usd: 0.75 }).expect(200);

  const rows = fx.db
    .prepare("SELECT feature, cost_micros, cost_source, units FROM ai_usage_events WHERE project_id=? AND lead_id=? ORDER BY id")
    .all(p1, l1) as Array<Record<string, unknown>>;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].feature, 'video');
  assert.equal(rows[0].cost_micros, 1_250_000);
  assert.equal(rows[0].cost_source, 'manual');
  assert.equal(rows[1].feature, 'video');
  assert.equal(rows[1].cost_micros, 750_000);
  assert.equal(rows[1].cost_source, 'manual');

  const leadCost = await adminReq('get', `/projects/${p1}/leads/${l1}/ai-cost`).expect(200);
  assert.equal(leadCost.body.cost_usd, 2);
  assert.equal(leadCost.body.events.length, 2);
});

test('11. Existing AI features record usage events (training_analysis, research, drafts, reply_classification)', async (t) => {
  const fx = makeFixture({
    generate: async (_config, system, _input, options) => {
      options?.onUsage?.({ input_tokens: 500, output_tokens: 100 });
      if (system.includes('Analyze this project source library')) {
        return {
          summary: 'Target pump makers.',
          criteria: ['Manufactures pumps'],
          exclusions: [],
          questions: [],
          categories: [],
        };
      }
      if (system.includes('classify inbound')) {
        return {
          category: 'INTERESTED',
          summary: 'Lead asked for a call.',
          ooo_return_date: null,
        };
      }
      if (system.includes('draft') || system.includes('outreach') || system.includes('email')) {
        return {
          subject: 'Hello Pump Works',
          html: '<p>Hello team at Pump Works, we can help with ceramic bearings.</p>',
          notes: 'Concise opener.',
        };
      }
      if (system.includes('candidate official website domains')) return { domains: [] };
      return { fields: [], notes: [], contacts: [], facts: [], opportunities: [] };
    },
  });
  t.after(() => fx.cleanup());
  const { adminReq } = await setupUsers(fx.app);
  const projectId = await createTrainedProject(adminReq, fx.db, 'All Features');

  // Add a note source so training/analyze can run
  const beforeSource = await adminReq('get', `/projects/${projectId}`).expect(200);
  await adminReq('post', `/projects/${projectId}/sources`, {
    title: 'ICP Notes',
    content: 'We sell precision ceramic bearings to industrial pump manufacturers with engineering teams.',
    revision: beforeSource.body.project.revision,
  }).expect(201);
  const proj = await adminReq('get', `/projects/${projectId}`).expect(200);
  await adminReq('post', `/projects/${projectId}/training/analyze`, {
    revision: proj.body.project.revision,
  }).expect(200);

  // Create lead with blank industry so manual research runs
  const { body: createdLead } = await adminReq('post', `/projects/${projectId}/leads`, {
    name: 'Research Target GmbH',
    website: 'https://researchtarget.example.org',
    country: 'Germany',
  }).expect(201);
  const leadId = createdLead.id as number;
  await adminReq('post', `/projects/${projectId}/leads/${leadId}/research`, {}).expect(200);

  // Move lead to QUALIFIED stage so composer draft-ai is unlocked
  fx.db
    .prepare(
      `INSERT INTO lead_status_events
        (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
       VALUES (?,?,'NEW','QUALIFIED',NULL,'Cost Manager',?,'person','test')`,
    )
    .run(projectId, leadId, now());
  await adminReq('post', `/projects/${projectId}/leads/${leadId}/email/draft-ai`, {
    angle: 'intro',
  }).expect(200);

  // Seed an incoming reply and run AI classification (without touching mailbox.ts)
  const msgId = Number(
    fx.db
      .prepare(
        `INSERT INTO incoming_messages
          (account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
        VALUES ('acct','1',1,'<m1@example.org>','[]','buyer@researchtarget.example.org','Buyer','sales@us.example','Re: Hello','Interested, lets talk',?,?,?,?)`,
      )
      .run(now(), projectId, leadId, now()).lastInsertRowid,
  );
  await adminReq('post', `/projects/${projectId}/leads/${leadId}/incoming/${msgId}/analyze`, {}).expect(200);

  const features = (
    fx.db
      .prepare('SELECT DISTINCT feature FROM ai_usage_events WHERE project_id=? ORDER BY feature')
      .all(projectId) as Array<{ feature: string }>
  ).map((r) => r.feature);
  assert.ok(features.includes('training_analysis'), `Expected training_analysis in ${features}`);
  assert.ok(features.includes('research'), `Expected research in ${features}`);
  assert.ok(features.includes('drafts'), `Expected drafts in ${features}`);
  assert.ok(features.includes('reply_classification'), `Expected reply_classification in ${features}`);
});

test('built-in backfill prices only known usage and skips saved models, even on restart', async (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const { db } = fx;
  const { adminReq } = await setupUsers(fx.app);
  const project = await createTrainedProject(adminReq, db, 'Built-in rates', 'Pumps');
  const lead = await createLead(adminReq, project, 'Historical Pumps');
  saveAiPriceTable(db, { 'gpt-6-sol': { in_per_m: 3, out_per_m: 12 } });
  db.exec("DELETE FROM meta WHERE key='ai_builtin_prices_v1'");
  const run = db.prepare(`INSERT INTO qualification_runs
    (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,
     provider,model,created_at,created_by,input_tokens,output_tokens)
    VALUES (?,?,1,1,'{}','[]','openai_compatible',?,'2026-10-01','Manager',2000,500)`);
  for (const model of ['gpt-6-sol', 'openai/gpt-6-sol', 'gpt-6-luna', 'unknown']) {
    run.run(project, lead, model);
    recordAiUsage(db, { projectId: project, feature: 'drafts', model, inputTokens: 2000,
      outputTokens: 500, costMicros: null });
  }
  recordAiUsage(db, { projectId: project, feature: 'dna', model: 'openai/gpt-6-luna', inputTokens: 1 });
  recordAiUsage(db, { projectId: project, feature: 'video', model: 'gpt-6-luna',
    inputTokens: 1, outputTokens: 1, costMicros: 42 });
  installAiCostSchema(db);
  saveAiPriceTable(db, {});
  installAiCostSchema(db);
  assert.equal(qualificationSpendMicros(db, '2026-10'), 9000 + 450);
  assert.deepEqual(db.prepare('SELECT cost_micros,cost_source FROM ai_usage_events ORDER BY id').raw().all(), [
    [null, 'none'], [9000, 'price_table'], [450, 'price_table'], [null, 'none'],
    [null, 'none'], [42, 'manual'],
  ]);
});

test('ledger adopts historical charges once and a provider retry cannot reuse spent money', async (t) => {
  const fx = makeFixture();
  t.after(() => fx.cleanup());
  const { db } = fx;
  const { adminReq } = await setupUsers(fx.app);
  const projectId = await createTrainedProject(adminReq, db, 'Historical charges', 'Pumps');
  const leadId = await createLead(adminReq, projectId, 'Historical Pumps');
  const month = now().slice(0, 7);
  saveAiPriceTable(db, { [sampleConfig.model]: { in_per_m: 1, out_per_m: 2 } });
  // Simulate the database just before the ledger migration.
  db.exec("DELETE FROM meta WHERE key IN ('qualification_charges_v1','ai_builtin_prices_v1')");
  db.prepare(
    `INSERT INTO qualification_runs
    (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,
     provider,model,created_at,created_by,input_tokens,output_tokens)
    VALUES (?,?,1,1,'{}','[]','gemini',?,?,'Manager',2000,500)`,
  ).run(projectId, leadId, sampleConfig.model, now());
  db.prepare(
    `INSERT INTO qualification_runs
    (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,
     provider,model,created_at,created_by,input_tokens,output_tokens)
    VALUES (?,?,1,1,'{}','[]','openai_compatible','gpt-6-sol','2025-01-01','Manager',2000,500)`,
  ).run(projectId, leadId);
  db.prepare(
    `INSERT INTO ai_usage_events(month,feature,cost_micros,created_at)
    VALUES (?,'qualification',1000,?)`,
  ).run(month, now());
  installAiCostSchema(db);
  installAiCostSchema(db);
  assert.equal(qualificationSpendMicros(db, month), 4000);
  assert.equal(qualificationSpendMicros(db, '2025-01'), 9000);
  await adminReq('put', '/settings/qualification-limits', {
    bda_batch_size: 10,
    bda_hourly_cap: 10,
    monthly_limit_usd: 0.01,
  }).expect(200);
  const guarded = budgetedQualification(db, projectId, async (_config, _system, _input, opts) => {
    opts!.beforeRetry!();
    opts!.onUsage!({ input_tokens: 4000, output_tokens: 1000 });
    assert.equal(qualificationSpendMicros(db, month), 10000);
    opts!.beforeRetry!();
    assert.fail('A provider retry started after the last charge');
  });
  await assert.rejects(guarded(sampleConfig, 'test', {}, { op: 'qualification' }), /Monthly qualification limit/);
  assert.equal(db.prepare('SELECT COUNT(*) FROM qualification_reservations').pluck().get(), 0);
  assert.equal(qualificationSpendMicros(db, month), 10000);
});
