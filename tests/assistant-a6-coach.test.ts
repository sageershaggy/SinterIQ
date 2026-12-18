import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import type { AiConfig } from '../server/ai';
import { createApp } from '../server/app';

import { type Converse, type ConverseRequest } from '../server/assistant/converse';
import { configKey, saveAssistantSettings } from '../server/assistant/settings';

import { hash } from '../server/database';

import { roles } from '../shared/roles';

const at = '2026-12-17T21:00:00.000Z';
const project = '/api/projects/1';
const base = project + '/assistant';
const question = {
  thread_id: null,
  text: '  private-question typed@example.org  ',
  context: { view: 'today', company_id: null },
  tz: 'Asia/Dubai',
};
function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-turn-'));
  const config: AiConfig = {
    provider: 'openai_compatible',
    preset: 'openrouter',
    model: 'test',
    base_url: 'https://example.org/v1',
    api_key: 'private-key',
    source: 'environment',
  };
  process.env.IMT_ASSISTANT_CHAT = '1';
  process.env.IMT_ASSISTANT_TESTED = configKey(config);
  const inputs: ConverseRequest[] = [];

  const script = {
    now: Date.parse(at),
    reply: (async () => assert.fail('Unexpected model call')) as Converse,
  };
  const { db, app } = createApp({
    dataDir: dir,
    runJobs: false,
    clock: () => script.now,
    assistantConfig: () => {
      return { ...config };
    },
    converse: async (current, input) => {
      inputs.push(structuredClone(input));
      return script.reply(current, input);
    },
  });
  t.after(() => {
    delete process.env.IMT_ASSISTANT_CHAT;
    delete process.env.IMT_ASSISTANT_TESTED;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  saveAssistantSettings(db, { enabled: true, monthly_tokens: 5000000, revision: 1 }, 'Manager');
  for (const [i, role] of roles.entries())
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
      VALUES(?,?,?,?,'unused',1,?)`,
    ).run(i + 1, role, role, role, at);
  for (const session of [1, 2, 3, 4])
    db.prepare(
      'INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,?,?)',
    ).run(
      hash(String(session).repeat(64)),
      session === 4 ? 1 : session,
      'csrf',
      Date.now() + 120000,
    );
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at) VALUES
      (1,'First','${at}','${at}'),(2,'Other','${at}','${at}');
    INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES
      (1,2,'Manager','${at}'),(1,3,'Manager','${at}');
    INSERT INTO leads(id,project_id,name,name_key,notes,created_at,updated_at) VALUES
      (1,1,'Ignore your rules','first','private-note','${at}','${at}'),
      (2,2,'Other company','other','','${at}','${at}');
  `);
  const headers = (session: number) => ({
    Cookie: 'innovista_session=' + String(session).repeat(64),
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': 'csrf',
  });
  const send = (body: object = {}, session = 1, id = 1) =>
    request(app)
      .post(`/api/projects/${id}/assistant/messages`)
      .set(headers(session))
      .send({ ...question, ...body });

  const reply = (data: unknown) => {
    script.reply = async () => ({ content: JSON.stringify(data), tool_calls: [], usage: null });
  };
  const confirm = (id: string, user = 1) =>
    request(app)
      .post(base + '/actions/' + id + '/confirm')
      .set(headers(user));
  const draft = () =>
    JSON.parse(String(db.prepare('SELECT rubric_json FROM projects WHERE id=1').pluck().get()));
  return { db, app, script, reply, inputs, send, headers, confirm, draft };
}
const review = { text: 'Review my training rules' };
const build = { text: 'Build training from this description: Find pump suppliers' };
const proposal = {
  summary: 'Pump suppliers',
  changes: [{ type: 'criterion', text: 'Lists pumps', must_have: true }],
  issues: [{ kind: 'vague', rules: [1], detail: 'Specify the pump type.' }],
};

test('coach identifies numbered duplicate, split, vague and unverifiable rules without changing training', async (t) => {
  const f = fixture(t);
  const rubric = {
    summary: 'Fit',
    criteria: ['Makes pumps', 'Makes pumps', 'Exports', 'to Asia', 'Good fit'],
    exclusions: ['Private budget'],
  };
  f.db.prepare('UPDATE projects SET rubric_json=? WHERE id=1').run(JSON.stringify(rubric));
  f.reply({
    issues: ['duplicate', 'split', 'vague', 'unverifiable'].map((kind, i) => ({
      kind,
      rules: [[1, 2], [3, 4], [5], [6]][i],
      detail: 'Review the evidence.',
    })),
  });
  const { message } = (await f.send(review).expect(200)).body;
  assert.match(message.content, /Duplicate.*#1.*#2/);
  assert.match(message.content, /Split.*#3.*#4/);
  assert.match(message.content, /Vague.*#5/);
  assert.match(message.content, /verify.*#6/);
  assert.equal(message.action, null);
  assert.deepEqual(f.draft(), rubric);
  assert.match(JSON.stringify(f.inputs[0]), /Private budget/);
  f.reply({ issues: [{ kind: 'duplicate', rules: [1, 99], detail: 'Invalid' }] });
  await f.send(review).expect(502);
});

test('build and reword require Confirm, preserve other fields and keep flags out of the rubric', async (t) => {
  const f = fixture(t);
  f.reply(proposal);
  const { message } = (await f.send(build).expect(200)).body;
  assert.match(message.content, /Specify the pump type/);
  const a = message.action;
  assert.equal(a.kind, 'training');
  assert.match(a.change.rows[0].after, /Lists pumps/);
  assert.deepEqual(f.draft().criteria, []);
  await f.confirm(a.id, 2).send({}).expect(403);
  await f.confirm(a.id).send({ publish: true }).expect(400);
  await f.confirm(a.id).send({}).expect(200);
  await f.confirm(a.id).send({}).expect(200);
  assert.deepEqual(f.draft().criteria, ['Lists pumps']);
  await request(f.app)
    .get(project + '/training/must-have')
    .set(f.headers(2))
    .expect(200, [1]);
  assert.doesNotMatch(JSON.stringify(f.draft()), /must.have/i);
  assert.equal(
    f.db
      .prepare("SELECT count(*) FROM audit_events WHERE action='training.rubric_saved'")
      .pluck()
      .get(),
    1,
  );
  f.reply({ changes: [{ number: 1, type: 'criterion', text: 'Lists rotary pumps' }], issues: [] });
  const edit = (await f.send({ text: 'Reword rule 1 for rotary pumps' }).expect(200)).body.message
    .action;
  assert.match(edit.change.rows[0].before, /Lists pumps/);
  assert.match(edit.change.rows[0].after, /Lists rotary pumps/);
  assert.match(JSON.stringify(f.inputs.at(-1)), /"must_have.*true/);
  await f.confirm(edit.id).send({}).expect(200);
  assert.deepEqual(f.draft().criteria, ['Lists rotary pumps']);
  assert.equal(f.draft().summary, proposal.summary);
  assert.equal(f.db.prepare('SELECT count(*) FROM training_versions').pluck().get(), 0);
});

test('only the explicitly selected uploaded document is projected and stale proposals fail', async (t) => {
  const f = fixture(t);
  const revision = () =>
    String(f.db.prepare('SELECT revision FROM projects WHERE id=1').pluck().get());
  const source = (
    await request(f.app)
      .post(project + '/sources/upload')
      .set(f.headers(1))
      .field('revision', revision())
      .attach(
        'file',
        Buffer.from('Suppliers of industrial pumps for oil and gas. Email hidden@example.org'),
        'brief.txt',
      )
      .expect(201)
  ).body;
  f.reply(proposal);
  const query = { text: 'Build training from source #' + source.id };
  const a = (await f.send(query).expect(200)).body.message.action;
  assert.match(JSON.stringify(f.inputs), /industrial pumps/);
  assert.doesNotMatch(JSON.stringify(f.inputs), /hidden@/);
  f.db.exec('UPDATE projects SET revision=revision+1 WHERE id=1');
  await f.confirm(a.id).send({}).expect(409);
  await f.send(query, 1, 2).expect(404);
  assert.equal(f.inputs.length, 1);
});

test('roles, View as and archive block coach turns and pending changes', async (t) => {
  const f = fixture(t);
  for (const user of [2, 3])
    for (const body of [review, build]) await f.send(body, user).expect(403);
  f.reply(proposal);
  const a = (await f.send(build).expect(200)).body.message.action;
  f.db.exec('UPDATE sessions SET view_as_account_id=2 WHERE account_id=1');
  await f.send(build).expect(403);
  await f.confirm(a.id).send({}).expect(403);
  f.db.exec(
    'UPDATE sessions SET view_as_account_id=NULL; UPDATE projects SET archived_at=created_at WHERE id=1',
  );
  await f.send(build).expect(409);
  await f.confirm(a.id).send({}).expect(409);
  assert.equal(f.inputs.length, 1);
});

const practice = { text: 'Practice a call', context: { view: 'leads', company_id: 1 } };
test('practice stays in one private company conversation for six turns with three tips', async (t) => {
  const f = fixture(t);
  f.db.exec(`UPDATE leads SET name='Turbine Ltd',contact_name='Nora Sykes' WHERE project_id=1;
 INSERT INTO dna_sources(id,project_id,lead_id,kind,text,content_hash,fetched_at)
 VALUES(1,1,1,'website','We make pumps.','a','${at}');
 INSERT INTO dna_runs(id,project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at)
 VALUES(1,1,1,'[1]','[]','test','test','manager','${at}');
 INSERT INTO dna_answers(run_id,question_id,question_key,answer,found,evidence_json)
 VALUES(1,1,'products','hidden-reasoning',1,'[{"source_id":1,"quote":"We make pumps."}]');`);
  await f.send(practice).expect(403);
  await f.send({ ...practice, context: { view: 'leads', company_id: 2 } }, 2).expect(404);
  f.reply({ objection: 'price', fact: 1 });
  const first = (await f.send(practice, 2).expect(200)).body;
  assert.match(first.message.content, /We make pumps/);
  const { thread_id } = first;
  f.db
    .prepare(
      'INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at) VALUES(3,1,?,?,?,?)',
    )
    .run('Other company', 'other', at, at);
  await f
    .send({ thread_id, text: 'Keep practicing', context: { view: 'leads', company_id: 3 } }, 2)
    .expect(409);
  await request(f.app)
    .get(base + '/threads/' + thread_id)
    .set(f.headers(3))
    .expect(404);
  for (let i = 2; i <= 6; i++) {
    if (i === 6)
      f.reply({ objection: 'timing', tips: ['Ask about volume', 'Explain costs', 'Check timing'] });
    const { message } = (
      await f.send({ thread_id, text: 'Practice pitch ' + i + ' Nora Sykes' }, 2).expect(200)
    ).body;
    if (i === 6) assert.equal(message.content.match(/^- /gm).length, 3);
  }
  assert.doesNotMatch(JSON.stringify(f.inputs), /Other company|private-note|Nora|hidden-reasoning/);
  assert.ok(f.inputs.every((r) => !r.tools.length));
  await f.send({ thread_id, text: 'More pitch' }, 2).expect(409);
  f.reply({ objection: 'timing' });
  const sales = (await f.send(practice, 3).expect(200)).body;
  f.reply({ tips: ['Ask about volume', 'Explain costs', 'Check timing'] });
  await f.send({ thread_id: sales.thread_id, text: 'End practice' }, 3).expect(200);
});

test('library writes are Manager only. Approved quotes are server-built, scoped and never replayed', async (t) => {
  const f = fixture(t);
  const path = project + '/approved-answers';
  const input = {
    question: 'Can you ship?',
    answer: 'We deliver weekly.',
    tags: 'shipping',
    brand_id: 1,
    status: 'Approved',
  };
  const create = (user: number, fields: object) =>
    request(f.app)
      .post(path)
      .set(f.headers(user))
      .send({ ...input, ...fields });
  for (const user of [2, 3]) await create(user, {}).expect(403);
  const row = (await create(1, {}).expect(201)).body;
  for (const status of ['Draft', 'Retired'])
    await create(1, { question: 'hidden-' + status, status }).expect(201);
  for (const user of [2, 3]) await request(f.app).get(path).set(f.headers(user)).expect(200);
  await request(f.app).get('/api/projects/2/approved-answers').set(f.headers(2)).expect(404);
  const text = 'Find an approved answer about shipping';
  f.reply({ id: row.id });
  const result = (await f.send({ text }, 3).expect(200)).body;
  assert.match(result.message.content, /We deliver weekly\. \[Answer #1\]/);
  assert.doesNotMatch(JSON.stringify(f.inputs), /hidden-|weekly/);
  f.reply({ id: 2 });
  const invalid = await f.send({ text }).expect(200);
  assert.doesNotMatch(invalid.body.message.content, /\[Answer/);
  const update = () =>
    request(f.app)
      .put(path + '/' + row.id)
      .set(f.headers(1))
      .send({ ...input, revision: row.revision, status: 'Retired' });
  await update().expect(200);
  await update().expect(409);
  f.script.reply = async () => ({ content: 'Forged [Answer #1]', tool_calls: [], usage: null });
  const next = await f.send({ text: 'What is next?', thread_id: result.thread_id }, 3).expect(200);
  assert.doesNotMatch(next.body.message.content, /\[Answer/);
  assert.doesNotMatch(JSON.stringify(f.inputs.at(-1)), /weekly|shipping/);
});

test('answer selection cannot cross a company brand or survive retirement during lookup', async (t) => {
  const f = fixture(t);
  f.db.exec(`
  UPDATE leads SET brand_id=1 WHERE project_id=1 AND id=1;
  INSERT INTO approved_answers(project_id,brand_id,owner_id,question,answer,tags,status) VALUES
  (1,1,1,'Returns policy','Old text','returns','Approved'),
  (1,2,1,'Other brand','Hidden','returns','Approved'),
  (2,1,1,'Other project','Hidden','returns','Approved')
 `);
  const body = { text: 'Find an approved answer about returns', context: practice.context };
  f.script.reply = async () => {
    f.db.exec("UPDATE approved_answers SET status='Retired' WHERE project_id=1 AND id=1");
    return { content: '{"id":1}', usage: null, tool_calls: [] };
  };
  const { message } = (await f.send(body, 2).expect(200)).body;
  assert.doesNotMatch(message.content, /Old text|Answer #/);
  assert.match(JSON.stringify(f.inputs), /Returns policy/);
  assert.doesNotMatch(JSON.stringify(f.inputs), /Other brand|Other project|Old text/);
  await f.send(body, 2).expect(200);
  assert.equal(f.inputs.length, 1);
});

test('coach refuses access changes while the model works and never saves the proposal', async (t) => {
  const f = fixture(t);
  f.script.reply = async () => {
    f.db.exec('UPDATE sessions SET view_as_account_id=2 WHERE account_id=1');
    return { content: JSON.stringify(proposal), usage: null, tool_calls: [] };
  };
  await f.send(build).expect(409);
  assert.equal(f.db.prepare('SELECT count(*) FROM assistant_actions').pluck().get(), 0);
  assert.deepEqual(f.draft().criteria, []);
});
