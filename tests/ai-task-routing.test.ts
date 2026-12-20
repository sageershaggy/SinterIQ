import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { now } from '../server/database';
import { saveProjectAi } from '../server/project-ai';
import { qualificationUsage, saveAiPriceTable } from '../server/ai-cost';
import { aiConfigForTask } from '../server/ai-task-config';
import type { AiTaskId } from '../shared/ai-tasks';

const tasks = {
  screening: 'quick',
  qualification: 'judge',
  writing: 'writer',
  dna: 'reader',
  assistant: 'dialogue',
};
const criterion = 'Manufactures pumps';
const website = 'https://pumps.example.org';
const rubric = {
  summary: 'Find pump companies.',
  criteria: [criterion],
  exclusions: [],
  questions: [],
  categories: [{ name: 'CRM integration', description: 'Building CRM tools.' }],
};
async function fixture(t: TestContext) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-task-routing-'));
  const calls: string[] = [];
  const stages: string[] = [];
  let fail = false;
  const { app, db, secrets, qualificationJobs } = createApp({
    dataDir,
    runJobs: false,
    fetchText: async () => 'User-agent: *\nAllow: /',
    fetchWebsite: async (url) => ({
      url,
      content: 'Pump Works manufactures pumps. Registered office: Pune, India.',
      truncated: false,
      links: [],
    }),
    generate: async (config, system, input, opts) => {
      calls.push(config.model);
      opts?.onUsage?.({ input_tokens: 100, output_tokens: 10 });
      const payload = input as Record<string, unknown>;
      if (system.includes('candidate official website domains')) {
        stages.push('domains');
        return { domains: ['pumps.example.org'] };
      }
      if (system.includes('extract company facts')) {
        stages.push(payload.correction ? 'correction' : 'extraction');
        return {
          fields: [
            {
              field: 'country',
              value: 'India',
              evidence: payload.correction ? 'Registered office: Pune, India.' : 'No such text.',
            },
          ],
          notes: [],
        };
      }
      if (opts?.qualificationFormat) {
        stages.push('judgement');
        if (fail || !system.includes('Your previous answer')) return {};
        return {
          decision: 'QUALIFIED',
          score: 100,
          confidence: 90,
          summary: 'Makes pumps.',
          criteria: [
            {
              criterion,
              outcome: 'MATCH',
              evidence: 'Pump Works manufactures pumps.',
              source_ids: ['E2'],
            },
          ],
          exclusions: [],
          gaps: [],
          next_steps: [],
        };
      }
      if (system.includes('Analyze this project source library')) return rubric;
      if (system.includes('quick-screen')) return { verdicts: [] };
      if (system.includes('classify inbound'))
        return { category: 'INTERESTED', summary: 'Interested in a quote.', ooo_return_date: null };
      if (system.includes('plain-text replies'))
        return { reply: 'Thank you for asking about the pumps.' };
      if ('questions' in payload && 'sources' in payload) {
        stages.push('answers');
        return { answers: [] };
      }
      if ('title' in payload)
        return {
          company_name: 'Pump Works',
          matched_category: 'CRM integration',
          quote: 'We need help integrating our CRM.',
        };
      return {
        subject: 'Pump research',
        html: '<p>Would a short note help?</p>',
        notes: 'Edited.',
      };
    },
  });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const admin = request.agent(app);
  const { body } = await admin
    .post('/api/auth/setup')
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Task Manager',
      username: 'task-admin',
      password: 'Disposable-Task-2026',
    })
    .expect(201);
  const headers = { 'X-Requested-With': 'Innovista', 'X-CSRF-Token': body.csrf_token };
  await admin.put('/api/settings/ai-tasks').set(headers).send({ revision: 1, tasks }).expect(200);
  const post = (route: string, data: object = {}) =>
    admin
      .post('/api' + route)
      .set(headers)
      .send(data);
  const { body: project } = await post('/projects', {
    name: 'Pump research',
    description: 'Find pump makers',
    website,
  }).expect(201);
  const base = '/projects/' + project.id;
  db.prepare(
    'INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,?,?,?,?)',
  ).run(
    project.id,
    project.revision,
    JSON.stringify({ project, rubric, sources: [] }),
    now(),
    'fixture',
  );
  db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(
    project.id,
  );
  const lead = async (fields: object = {}) =>
    (await post(base + '/leads', { name: 'Pump Works', ...fields }).expect(201)).body.id as number;
  function expectModels(...ids: AiTaskId[]) {
    assert.deepEqual(
      calls.splice(0),
      ids.map((id) => tasks[id]),
    );
  }
  return {
    db,
    secrets,
    qualificationJobs,
    base,
    post,
    project,
    admin,
    lead,
    stages,
    expectModels,
    fail: () => {
      fail = true;
    },
  };
}

test('manual research, country correction, judgement and repair use one model. Paid failures count separately', async (t) => {
  const f = await fixture(t);
  const id = await f.lead({ website });
  const route = f.base + '/leads/' + id;
  saveAiPriceTable(f.db, { judge: { in_per_m: 1, out_per_m: 2 } });
  await f.post(route + '/research').expect(200);
  assert.deepEqual(f.stages.splice(0), ['extraction', 'correction']);
  f.expectModels('qualification', 'qualification');
  const qualified = await f.post(route + '/qualify');
  assert.equal(qualified.status, 200, qualified.text);
  assert.deepEqual(f.stages.slice(-2), ['judgement', 'judgement']);
  f.expectModels(...f.stages.map(() => 'qualification' as const));
  assert.equal(
    f.db
      .prepare("SELECT COUNT(*) FROM ai_usage_events WHERE feature='qualification'")
      .pluck()
      .get(),
    0,
  );
  assert.deepEqual(
    f.db
      .prepare('SELECT model,input_tokens FROM qualification_runs WHERE project_id=? AND lead_id=?')
      .get(f.project.id, id),
    { model: 'judge', input_tokens: 100 * f.stages.length },
  );
  const spend = async () =>
    (await f.admin.get('/api/settings/ai-tasks/estimates').expect(200)).body.estimates.find(
      (e: { task: string }) => e.task === 'qualification',
    ).month_micros;
  assert.equal(await spend(), 120 * (2 + f.stages.length));
  f.fail();
  const failed = await f.post(route + '/qualify');
  assert.ok(failed.status >= 400);
  assert.equal(await spend(), 120 * (2 + f.stages.length));
  assert.equal(
    f.db
      .prepare(
        "SELECT COUNT(*) FROM ai_usage_events WHERE feature='qualification' AND task='qualification'",
      )
      .pluck()
      .get(),
    1,
  );
});

test('combined DNA and qualification keep both task models', async (t) => {
  const f = await fixture(t);
  const id = await f.lead({ website, notes: 'Industrial pump manufacturer.' });
  await f.post(f.base + '/leads/' + id + '/qualify', { include_dna: true }).expect(200);
  assert.ok(f.stages.includes('answers') && f.stages.includes('judgement'));
  f.expectModels(...f.stages.map(stage => stage === 'answers' ? 'dna' : 'qualification'));
});

test('client qualification runs without a price at the exhausted workspace limit', async (t) => {
  const f = await fixture(t);
  const { db, secrets, project } = f;
  process.env.IMT_FUNDING_MODE = 'strict';
  t.after(() => { delete process.env.IMT_FUNDING_MODE; });
  saveProjectAi(db, secrets, project.id, {
    source: 'project_key', revision: 0, preset: 'openai', provider: 'openai_compatible',
    model: 'client-model', api_key: 'fake-project-token',
  }, { role: 'admin', id: 1, name: 'Task Manager' });
  db.prepare("INSERT INTO settings(key,value) VALUES('qualification_limits',?)").run(
    JSON.stringify({ bda_batch_size: 10, bda_hourly_cap: 30, monthly_limit_usd: 1 }),
  );
  db.prepare('INSERT INTO qualification_charges VALUES(?,1000000)').run(now().slice(0, 7));
  const id = await f.lead({ website, notes: 'Industrial pump manufacturer.' });
  const second = await f.lead({ name: 'Other Pumps', website: 'https://other.example.org' });
  const selection = { scope: 'ids', lead_ids: [id, second] };
  const quote = await f.post(f.base + '/qualification-jobs/estimate', { selection }).expect(200);
  assert.equal(quote.body.remaining_usd, null);
  assert.equal(quote.body.cost_usd, null);
  assert.equal(quote.body.code_required, true);
  await f.post(f.base + '/leads/' + id + '/qualify', { include_dna: true }).expect(200);
  const jobs = f.base + '/qualification-jobs';
  // Even a client-funded batch requires confirmation. Exercise the signed quote
  // with email verification disabled, without sending mail.
  db.prepare(`UPDATE settings SET value=json_set(value,'$.email_code_required',json('false'))
    WHERE key='qualification_limits'`).run();
  await f.post(jobs, selection).expect(409);
  const estimate = await f.post(jobs + '/estimate', { selection }).expect(200);
  await f.post(jobs, { ...selection, confirmation_token: estimate.body.confirmation_token }).expect(201);
  assert.equal(await f.qualificationJobs.drain(project.id), 'finished');
  assert.deepEqual(
    db.prepare('SELECT done,failed,skipped FROM qualification_jobs WHERE project_id=?').get(project.id),
    { done: 2, failed: 0, skipped: 0 },
  );
  for (const table of ['qualification_runs', 'ai_usage_events']) {
    const rows = db.prepare('SELECT funding,model FROM ' + table + ' WHERE project_id=?').all(project.id);
    assert.ok(rows.length);
    for (const row of rows) assert.deepEqual(row, { funding: 'project', model: 'client-model' });
  }
  assert.equal(db.prepare('SELECT COUNT(*) FROM qualification_charges').pluck().get(), 1);
});

test('DNA website lookup uses research, while company answers and training use DNA', async (t) => {
  const f = await fixture(t);
  const id = await f.lead({ notes: 'Industrial pump manufacturer.' });
  const dna = await f.post(f.base + '/leads/' + id + '/dna');
  assert.equal(dna.status, 200, dna.text);
  assert.ok(f.stages.includes('domains'));
  assert.equal(f.stages.at(-1), 'answers');
  f.expectModels(...f.stages.map((stage) => (stage === 'answers' ? 'dna' : 'qualification')));
  await f
    .post(f.base + '/sources', {
      revision: f.project.revision,
      title: 'Training',
      content: 'We sell precision bearings to manufacturers of industrial pumps.',
    })
    .expect(201);
  const current = await f.admin.get('/api' + f.base).expect(200);
  await f
    .post(f.base + '/training/analyze', { revision: current.body.project.revision })
    .expect(200);
  f.expectModels('dna');
});

test('import and repair, manual signal, classification, suggested reply, draft, improvement and batch', async (t) => {
  const f = await fixture(t);
  const row = {
    name: 'Intake',
    website: '',
    country: '',
    city: '',
    industry: '',
    employee_count: '',
    contact_name: '',
    contact_role: '',
    contact_email: '',
    contact_phone: '',
    notes: '',
  };
  await f.post(f.base + '/leads/import/screen', { rows: [row] }).expect(200);
  f.expectModels('screening', 'screening');
  const signal = await f.post(f.base + '/signals', {
    url: 'https://www.linkedin.com/jobs/view/1',
    title: 'CRM project',
    text: 'We need help integrating our CRM.',
  });
  assert.equal(signal.status, 201, signal.text);
  f.expectModels('screening');
  const id = await f.lead({ website, contact_email: 'buyer@pumps.example.org' });
  f.db
    .prepare(
      "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','QUALIFIED',NULL,'Manager',?,'person','test')",
    )
    .run(f.project.id, id, now());
  const msg = f.db
    .prepare(
      "INSERT INTO incoming_messages (account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at) VALUES ('acct','1',1,'<m1@example.org>','[]','buyer@pumps.example.org','Buyer','sales@us.example','Re: Hello','Interested, lets talk',?,?,?,?)",
    )
    .run(now(), f.project.id, id, now()).lastInsertRowid;
  const lead = f.base + '/leads/' + id;
  const incoming = lead + '/incoming/' + msg;
  await f.post(incoming + '/analyze').expect(200);
  await f.post(incoming + '/suggest-reply').expect(200);
  await f.post(lead + '/email/draft-ai').expect(200);
  await f.post(lead + '/email/improve', { html: '<p>Could we share an example?</p>' }).expect(200);
  await f
    .post(f.base + '/email/draft-ai/batch', { lead_ids: [id], overwrite_existing: true })
    .expect(200);
  f.expectModels('screening', 'writing', 'writing', 'writing', 'writing');
  assert.deepEqual(
    f.db.prepare('SELECT DISTINCT task,model FROM ai_usage_events ORDER BY task').all(),
    [
      { task: 'screening', model: tasks.screening },
      { task: 'writing', model: tasks.writing },
    ],
  );
});

test('late research records only the tokens reported after the qualification commit', async (t) => {
  const f = await fixture(t);
  const id = await f.lead({ website });
  const config = aiConfigForTask(f.db, f.secrets, 'qualification');
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const usage = qualificationUsage(
    f.db,
    async (_config, system, _input, options) => {
      if (system === 'research') await pending;
      options?.onUsage?.({ input_tokens: system === 'research' ? 500 : 200, output_tokens: 5 });
      return {};
    },
    config,
    f.project.id,
    id,
    'fixture',
  );
  const research = usage.generate(config, 'research', {}, { op: 'research' });
  await usage.generate(config, 'judgement', {}, { op: 'qualification' });
  usage.settle(true);
  release();
  await research;
  assert.deepEqual(usage.tokens, { input_tokens: 200, output_tokens: 5 });
  assert.deepEqual(
    f.db
      .prepare(
        'SELECT task,model,input_tokens FROM ai_usage_events WHERE project_id=? AND lead_id=?',
      )
      .all(f.project.id, id),
    [{ task: 'qualification', model: 'judge', input_tokens: 500 }],
  );
});
