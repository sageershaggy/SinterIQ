import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import type { AiConfig } from '../server/ai';
import { recordAiUsage, saveAiPriceTable } from '../server/ai-cost';
import { createApp } from '../server/app';
import { reserve, settle } from '../server/assistant/budget';
import { AiFailure, type Converse } from '../server/assistant/converse';
import { configKey, saveAssistantSettings } from '../server/assistant/settings';
import {
  currentAssistantTestVersion,
  FEEDBACK_REASONS,
  recordEvalRun,
  recordEvalRunToDir,
} from '../server/assistant-quality';
import { openDatabase, type DB } from '../server/database';
import { omittedTables } from '../server/export-projections';
import { assertExportCoverage, exportedTables } from '../server/workspace-export';

const baseNow = Date.parse('2026-12-18T12:00:00.000Z');
const aiConfig: AiConfig = {
  provider: 'openai_compatible',
  preset: 'openrouter',
  model: 'eval-model-a7',
  base_url: 'https://openrouter.ai/api/v1',
  api_key: 'a7-test-secret-key',
  source: 'database',
};

function isoOffsetDays(anchorMs: number, daysAgo: number): string {
  return new Date(anchorMs - daysAgo * 86_400_000).toISOString();
}

async function setupFixture(
  t: TestContext,
  options?: {
    clock?: () => number;
    converse?: Converse;
    enableChat?: boolean;
  },
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-a7-quality-'));
  let nowMs = baseNow;
  const clock = options?.clock ?? (() => nowMs);
  const oldChat = process.env.IMT_ASSISTANT_CHAT;
  const oldTested = process.env.IMT_ASSISTANT_TESTED;

  if (options?.enableChat) {
    process.env.IMT_ASSISTANT_CHAT = '1';
    process.env.IMT_ASSISTANT_TESTED = configKey(aiConfig);
  }

  const { app, db } = createApp({
    dataDir: dir,
    runJobs: false,
    assistantConfig: () => aiConfig,
    converse:
      options?.converse ??
      (async () => ({
        content: 'Default assistant reply.',
        tool_calls: [],
        usage: { input_tokens: 400, output_tokens: 100 },
      })),
    clock,
  });

  t.after(() => {
    if (oldChat === undefined) delete process.env.IMT_ASSISTANT_CHAT;
    else process.env.IMT_ASSISTANT_CHAT = oldChat;
    if (oldTested === undefined) delete process.env.IMT_ASSISTANT_TESTED;
    else process.env.IMT_ASSISTANT_TESTED = oldTested;
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function makeCaller() {
    const agent = request.agent(app);
    let csrf = '';
    const call = async (
      method: 'get' | 'post' | 'put' | 'patch' | 'delete',
      route: string,
      body?: object,
    ) => {
      const req = agent[method](route)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      const res = await (body === undefined ? req : req.send(body));
      if (res.body?.csrf_token) csrf = res.body.csrf_token;
      return res;
    };
    return { agent, call };
  }

  const manager = makeCaller();
  const setupRes = await manager.call('post', '/api/auth/setup', {
    name: 'A7 Manager',
    username: 'a7-manager',
    password: 'Disposable-a7-manager-2026!',
  });
  assert.equal(setupRes.status, 201, setupRes.text);
  const managerId = setupRes.body.user.id as number;

  if (options?.enableChat) {
    saveAssistantSettings(
      db,
      { enabled: true, monthly_tokens: 5_000_000, revision: 1 },
      'A7 Manager',
    );
  }

  const p1Res = await manager.call('post', '/api/projects', { name: 'Alpha Project' });
  assert.equal(p1Res.status, 201, p1Res.text);
  const p1 = p1Res.body.id as number;

  const p2Res = await manager.call('post', '/api/projects', { name: 'Beta Project' });
  assert.equal(p2Res.status, 201, p2Res.text);
  const p2 = p2Res.body.id as number;

  async function addMember(
    name: string,
    username: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[],
  ) {
    const password = `Disposable-${username}-2026!`;
    const created = await manager.call('post', '/api/users', { name, username, role, password });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (role !== 'admin' && projectIds.length) {
      const assigned = await manager.call('put', `/api/users/${id}/projects`, {
        project_ids: projectIds,
      });
      assert.equal(assigned.status, 200, assigned.text);
    }
    const caller = makeCaller();
    const login = await caller.call('post', '/api/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return { id, name, username, role, ...caller };
  }

  const bda = await addMember('A7 BDA', 'a7-bda', 'researcher', [p1]);
  const sales = await addMember('A7 Sales', 'a7-sales', 'sales', [p1]);

  db.exec('INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members');
  function seedTurn(params: {
    projectId: number;
    accountId: number;
    role: 'admin' | 'researcher' | 'sales';
    skill: string;
    at: string;
    title?: string;
    question?: string;
    answer?: string;
  }) {
    const threadId = randomUUID();
    db.prepare(
      `INSERT INTO assistant_threads(id,project_id,account_id,role,title,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?)`,
    ).run(
      threadId,
      params.projectId,
      params.accountId,
      params.role,
      (params.title ?? 'Thread title').slice(0, 60),
      params.at,
      params.at,
    );
    const insertMsg = db.prepare(
      `INSERT INTO assistant_messages
        (project_id,thread_id,author,content,skill,config_key,tools_json,links_json,created_at)
       VALUES(?,?,?,?,?,'cfg','[]','[]',?)`,
    );
    const questionId = Number(
      insertMsg.run(
        params.projectId,
        threadId,
        'person',
        params.question ?? 'User question text',
        params.skill,
        params.at,
      ).lastInsertRowid,
    );
    const answerId = Number(
      insertMsg.run(
        params.projectId,
        threadId,
        'assistant',
        params.answer ?? 'Assistant answer text',
        params.skill,
        params.at,
      ).lastInsertRowid,
    );
    return { threadId, questionId, answerId };
  }

  return {
    dir,
    app,
    db,
    p1,
    p2,
    managerId,
    manager,
    bda,
    sales,
    addMember,
    seedTurn,
    setNow(next: number) {
      nowMs = next;
    },
    getNow() {
      return nowMs;
    },
  };
}

test('schema installs cleanly, survives reopen, cascades with project deletion, and passes export coverage', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-a7-schema-'));
  let { db } = openDatabase(dir);
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assertExportCoverage(db);
  for (const name of ['assistant_feedback', 'assistant_eval_runs', 'assistant_turn_metrics']) {
    assert.ok(omittedTables[name], `Expected ${name} in omittedTables`);
    assert.equal(Object.hasOwn(exportedTables, name), false);
  }

  const at = '2026-12-18T10:00:00.000Z';
  db.prepare(
    `INSERT INTO accounts(id,username,name,password_hash,role,created_at)
     VALUES(1,'m','Manager','','admin',?)`,
  ).run(at);
  db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,?,?,?)').run(
    'Project One',
    at,
    at,
  );
  const threadId = randomUUID();
  db.prepare(
    `INSERT INTO assistant_threads(id,project_id,account_id,role,title,created_at,updated_at)
     VALUES(?,1,1,'admin','Hello',?,?)`,
  ).run(threadId, at, at);
  const msgId = Number(
    db
      .prepare(
        `INSERT INTO assistant_messages(project_id,thread_id,author,content,skill,config_key,created_at)
         VALUES(1,?,'assistant','Answer','start-my-day','k',?)`,
      )
      .run(threadId, at).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO assistant_feedback(project_id,message_id,account_id,skill,rating,reason,created_at,updated_at)
     VALUES(1,?,1,'start-my-day','up',NULL,?,?)`,
  ).run(msgId, at, at);
  db.prepare(
    `INSERT INTO assistant_turn_metrics(project_id,skill,duration_ms,ok,error_kind,trace_id,created_at)
     VALUES(1,'start-my-day',420,1,NULL,NULL,?)`,
  ).run(at);
  recordEvalRun(db, {
    testVersion: 5,
    passed: 40,
    total: 42,
    passThreshold: 38,
    ok: true,
    provider: 'openai_compatible',
    model: 'eval-model-a7',
    configKey: 'abc123',
    ranAt: at,
  });

  // Reopen twice (idempotent schema installation)
  db.close();
  db = openDatabase(dir).db;
  db.close();
  db = openDatabase(dir).db;

  assert.equal(db.prepare('SELECT COUNT(*) FROM assistant_feedback').pluck().get(), 1);
  assert.equal(db.prepare('SELECT COUNT(*) FROM assistant_turn_metrics').pluck().get(), 1);
  assert.equal(db.prepare('SELECT COUNT(*) FROM assistant_eval_runs').pluck().get(), 1);

  // Deleting project removes feedback & turn metrics, keeps workspace eval runs
  db.prepare('DELETE FROM projects WHERE id=1').run();
  assert.equal(db.prepare('SELECT COUNT(*) FROM assistant_feedback').pluck().get(), 0);
  assert.equal(db.prepare('SELECT COUNT(*) FROM assistant_turn_metrics').pluck().get(), 0);
  assert.equal(db.prepare('SELECT COUNT(*) FROM assistant_eval_runs').pluck().get(), 1);
});

test('feedback endpoint enforces author-only ownership, rating changes, validation, View as, archived project and privacy', async (t) => {
  const f = await setupFixture(t);
  const at = isoOffsetDays(baseNow, 1);

  const bdaTurn = f.seedTurn({
    projectId: f.p1,
    accountId: f.bda.id,
    role: 'researcher',
    skill: 'explain-company',
    at,
    title: 'SECRET_BDA_TITLE_101',
    question: 'SECRET_BDA_QUESTION_102',
    answer: 'SECRET_BDA_ANSWER_103',
  });
  const salesTurn = f.seedTurn({
    projectId: f.p1,
    accountId: f.sales.id,
    role: 'sales',
    skill: 'prepare-call',
    at,
    title: 'SECRET_SALES_TITLE_201',
    question: 'SECRET_SALES_QUESTION_202',
    answer: 'SECRET_SALES_ANSWER_203',
  });
  const mgrTurn = f.seedTurn({
    projectId: f.p1,
    accountId: f.managerId,
    role: 'admin',
    skill: 'start-my-day',
    at,
    title: 'SECRET_MGR_TITLE_301',
    question: 'SECRET_MGR_QUESTION_302',
    answer: 'SECRET_MGR_ANSWER_303',
  });

  // Unauthenticated -> 401
  await request(f.app)
    .post(`/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`)
    .set('X-Requested-With', 'Innovista')
    .send({ rating: 'up' })
    .expect(401);

  // BDA rates own assistant answer: up
  const r1 = await f.bda.call(
    'post',
    `/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`,
    { rating: 'up' },
  );
  assert.equal(r1.status, 200, r1.text);
  assert.equal(r1.body.message_id, bdaTurn.answerId);
  assert.equal(r1.body.skill, 'explain-company');
  assert.equal(r1.body.rating, 'up');
  assert.equal(r1.body.reason, null);
  assert.ok(!JSON.stringify(r1.body).includes('SECRET_BDA_'));

  // BDA changes rating to down with a valid reason -> same single row updated
  f.setNow(baseNow + 60_000);
  const r2 = await f.bda.call(
    'post',
    `/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`,
    { rating: 'down', reason: 'Wrong facts' },
  );
  assert.equal(r2.status, 200, r2.text);
  assert.equal(r2.body.rating, 'down');
  assert.equal(r2.body.reason, 'Wrong facts');
  assert.equal(r2.body.created_at, r1.body.created_at);
  assert.notEqual(r2.body.updated_at, r1.body.updated_at);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM assistant_feedback').pluck().get(), 1);

  // Every documented down reason is accepted
  for (const reason of FEEDBACK_REASONS) {
    const res = await f.bda.call(
      'post',
      `/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`,
      { rating: 'down', reason },
    );
    assert.equal(res.status, 200, `Reason ${reason} failed: ${res.text}`);
    assert.equal(res.body.reason, reason);
  }

  // BDA changes back to up -> reason cleared
  const r3 = await f.bda.call(
    'post',
    `/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`,
    { rating: 'up' },
  );
  assert.equal(r3.status, 200, r3.text);
  assert.equal(r3.body.rating, 'up');
  assert.equal(r3.body.reason, null);

  // Sales rates own assistant answer
  const s1 = await f.sales.call(
    'post',
    `/api/projects/${f.p1}/assistant/messages/${salesTurn.answerId}/feedback`,
    { rating: 'down', reason: 'Too long' },
  );
  assert.equal(s1.status, 200, s1.text);
  assert.equal(s1.body.skill, 'prepare-call');
  assert.equal(s1.body.reason, 'Too long');

  // Validation errors: down without reason, unknown reason, up with reason, extra text field, person message
  assert.equal(
    (
      await f.bda.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`,
        { rating: 'down' },
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await f.bda.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`,
        { rating: 'down', reason: 'Freeform private text' },
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await f.bda.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`,
        { rating: 'up', reason: 'Too long' },
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await f.bda.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`,
        { rating: 'up', note: 'Never store free text' },
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await f.bda.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${bdaTurn.questionId}/feedback`,
        { rating: 'up' },
      )
    ).status,
    400,
  );

  // Author-only: even a Manager cannot rate BDA's or Sales's message (404, no existence leak)
  assert.equal(
    (
      await f.manager.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`,
        { rating: 'down', reason: 'Other' },
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await f.bda.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${salesTurn.answerId}/feedback`,
        { rating: 'up' },
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await f.sales.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${mgrTurn.answerId}/feedback`,
        { rating: 'up' },
      )
    ).status,
    404,
  );

  // Cross-project scoping & unassigned project -> 404
  assert.equal(
    (
      await f.manager.call(
        'post',
        `/api/projects/${f.p2}/assistant/messages/${mgrTurn.answerId}/feedback`,
        { rating: 'up' },
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await f.sales.call(
        'post',
        `/api/projects/${f.p2}/assistant/messages/${salesTurn.answerId}/feedback`,
        { rating: 'up' },
      )
    ).status,
    404,
  );

  // View as blocks feedback POST with 403
  assert.equal(
    (await f.manager.call('post', '/api/admin/view-as', { account_id: f.bda.id })).status,
    200,
  );
  assert.equal(
    (
      await f.manager.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${mgrTurn.answerId}/feedback`,
        { rating: 'up' },
      )
    ).status,
    403,
  );
  assert.equal((await f.manager.call('delete', '/api/admin/view-as')).status, 200);

  // Archived project -> 409 for Manager, BDA, and Sales
  assert.equal((await f.manager.call('post', `/api/projects/${f.p1}/archive`, {})).status, 200);
  for (const actor of [
    { caller: f.manager, id: mgrTurn.answerId },
    { caller: f.bda, id: bdaTurn.answerId },
    { caller: f.sales, id: salesTurn.answerId },
  ]) {
    const res = await actor.caller.call(
      'post',
      `/api/projects/${f.p1}/assistant/messages/${actor.id}/feedback`,
      { rating: 'up' },
    );
    assert.equal(res.status, 409, res.text);
  }

  // No feedback rows leak message text, and no audit events reveal who rated what
  const feedbackDump = JSON.stringify(f.db.prepare('SELECT * FROM assistant_feedback').all());
  assert.ok(!/SECRET_/.test(feedbackDump));
  const auditFeedback = f.db
    .prepare("SELECT * FROM audit_events WHERE action LIKE '%feedback%' OR detail LIKE '%Wrong facts%'")
    .all();
  assert.equal(auditFeedback.length, 0);

  // Restore project and verify CSRF/Origin guards + role-change isolation
  assert.equal((await f.manager.call('post', `/api/projects/${f.p1}/restore`, {})).status, 200);
  await f.bda.agent
    .post(`/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`)
    .set('X-Requested-With', 'Innovista')
    .send({ rating: 'up' })
    .expect(403);
  await f.bda.agent
    .post(`/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`)
    .set('Origin', 'https://evil.example')
    .set('X-Requested-With', 'Innovista')
    .send({ rating: 'up' })
    .expect(403);
  // If the BDA's role changes to admin, their old researcher thread is isolated (404)
  f.db.prepare("UPDATE accounts SET role='admin' WHERE id=?").run(f.bda.id);
  assert.equal(
    (
      await f.bda.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${bdaTurn.answerId}/feedback`,
        { rating: 'up' },
      )
    ).status,
    404,
  );
});

test('quality screen enforces Manager-only role checks, View as read-only, period maths, and zero text leaks', async (t) => {
  const f = await setupFixture(t);

  // Role checks: unauthenticated 401, BDA 403, Sales 403, Manager 200
  await request(f.app).get('/api/settings/assistant/quality').expect(401);
  assert.equal((await f.bda.call('get', '/api/settings/assistant/quality')).status, 403);
  assert.equal((await f.sales.call('get', '/api/settings/assistant/quality')).status, 403);
  const emptyRes = await f.manager.call('get', '/api/settings/assistant/quality');
  assert.equal(emptyRes.status, 200, emptyRes.text);
  assert.equal(emptyRes.body.period_days, 30);
  assert.equal(emptyRes.body.summary.questions_asked, 0);
  assert.equal(emptyRes.body.summary.people_using, 0);
  assert.equal(emptyRes.body.summary.thumbs_up_rate, null);
  assert.deepEqual(emptyRes.body.by_skill, []);
  assert.deepEqual(emptyRes.body.by_person, []);
  assert.equal(emptyRes.body.latest_eval, null);

  // Invalid periods -> 400
  for (const bad of ['0', '14', '365', 'abc', '-7']) {
    assert.equal(
      (await f.manager.call('get', `/api/settings/assistant/quality?days=${bad}`)).status,
      400,
      `Expected 400 for days=${bad}`,
    );
  }

  // Seed turns across 2d, 15d, 60d, and 120d ago with sensitive canaries
  const t2dA = f.seedTurn({
    projectId: f.p1,
    accountId: f.bda.id,
    role: 'researcher',
    skill: 'start-my-day',
    at: isoOffsetDays(baseNow, 2),
    title: 'CANARY_TITLE_2D_A',
    question: 'CANARY_QUESTION_2D_A',
    answer: 'CANARY_ANSWER_2D_A',
  });
  const t2dB = f.seedTurn({
    projectId: f.p1,
    accountId: f.sales.id,
    role: 'sales',
    skill: 'explain-company',
    at: isoOffsetDays(baseNow, 2),
    title: 'CANARY_TITLE_2D_B',
    question: 'CANARY_QUESTION_2D_B',
    answer: 'CANARY_ANSWER_2D_B',
  });
  const t15d = f.seedTurn({
    projectId: f.p1,
    accountId: f.bda.id,
    role: 'researcher',
    skill: 'explain-company',
    at: isoOffsetDays(baseNow, 15),
    title: 'CANARY_TITLE_15D',
    question: 'CANARY_QUESTION_15D',
    answer: 'CANARY_ANSWER_15D',
  });
  const t60d = f.seedTurn({
    projectId: f.p2,
    accountId: f.managerId,
    role: 'admin',
    skill: 'find-companies',
    at: isoOffsetDays(baseNow, 60),
    title: 'CANARY_TITLE_60D',
    question: 'CANARY_QUESTION_60D',
    answer: 'CANARY_ANSWER_60D',
  });
  const t120d = f.seedTurn({
    projectId: f.p2,
    accountId: f.managerId,
    role: 'admin',
    skill: 'why-now',
    at: isoOffsetDays(baseNow, 120),
    title: 'CANARY_TITLE_120D',
    question: 'CANARY_QUESTION_120D',
    answer: 'CANARY_ANSWER_120D',
  });

  // Also seed an assistant_actions row with canary
  f.db
    .prepare(
      `INSERT INTO assistant_actions(id,project_id,thread_id,message_id,account_id,kind,plan_json,status,expires_at,created_at)
       VALUES(?,?,?,?,?,'bda','{"canary":"CANARY_ACTION_PLAN"}','waiting',?,?)`,
    )
    .run(randomUUID(), f.p2, t60d.threadId, t60d.answerId, f.managerId, baseNow + 60_000, isoOffsetDays(baseNow, 60));

  // Insert feedback at matching timestamps
  const insertFb = f.db.prepare(
    `INSERT INTO assistant_feedback(project_id,message_id,account_id,skill,rating,reason,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  );
  insertFb.run(f.p1, t2dA.answerId, f.bda.id, 'start-my-day', 'up', null, isoOffsetDays(baseNow, 2), isoOffsetDays(baseNow, 2));
  insertFb.run(f.p1, t2dB.answerId, f.sales.id, 'explain-company', 'down', 'Too long', isoOffsetDays(baseNow, 2), isoOffsetDays(baseNow, 2));
  insertFb.run(f.p1, t15d.answerId, f.bda.id, 'explain-company', 'down', 'Too long', isoOffsetDays(baseNow, 15), isoOffsetDays(baseNow, 15));
  insertFb.run(f.p2, t60d.answerId, f.managerId, 'find-companies', 'up', null, isoOffsetDays(baseNow, 60), isoOffsetDays(baseNow, 60));
  insertFb.run(f.p2, t120d.answerId, f.managerId, 'why-now', 'down', 'Wrong facts', isoOffsetDays(baseNow, 120), isoOffsetDays(baseNow, 120));

  // 7 days: 2 questions, 2 people (BDA + Sales), 1 up + 1 down => 50%
  const q7 = (await f.manager.call('get', '/api/settings/assistant/quality?days=7')).body;
  assert.equal(q7.period_days, 7);
  assert.equal(q7.summary.questions_asked, 2);
  assert.equal(q7.summary.people_using, 2);
  assert.equal(q7.summary.thumbs_up, 1);
  assert.equal(q7.summary.thumbs_down, 1);
  assert.equal(q7.summary.thumbs_up_rate, 50);

  // 30 days: 3 questions (2dA, 2dB, 15d), 2 people (BDA: 2, Sales: 1), 1 up + 2 down => 33.3%
  const q30 = (await f.manager.call('get', '/api/settings/assistant/quality?days=30')).body;
  assert.equal(q30.summary.questions_asked, 3);
  assert.equal(q30.summary.people_using, 2);
  assert.equal(q30.summary.thumbs_up, 1);
  assert.equal(q30.summary.thumbs_down, 2);
  assert.equal(q30.summary.thumbs_up_rate, 33.3);
  const explainRow = q30.by_skill.find((row: { skill: string }) => row.skill === 'explain-company');
  assert.ok(explainRow);
  assert.equal(explainRow.uses, 2);
  assert.equal(explainRow.up, 0);
  assert.equal(explainRow.down, 2);
  assert.equal(explainRow.top_down_reason, 'Too long');
  assert.equal(explainRow.top_down_reason_count, 2);

  // 90 days: 4 questions (includes 60d, excludes 120d), 3 people, 2 up + 2 down => 50%
  const q90 = (await f.manager.call('get', '/api/settings/assistant/quality?days=90')).body;
  assert.equal(q90.summary.questions_asked, 4);
  assert.equal(q90.summary.people_using, 3);
  assert.equal(q90.summary.thumbs_up, 2);
  assert.equal(q90.summary.thumbs_down, 2);
  assert.equal(q90.summary.thumbs_up_rate, 50);
  assert.equal(
    q90.by_skill.some((row: { skill: string }) => row.skill === 'why-now'),
    false,
    '120d old skill must be excluded from 90d window',
  );

  // Per-person usage has ONLY usage counts, never ratings or text
  assert.equal(q90.by_person.length, 3);
  for (const person of q90.by_person) {
    assert.deepEqual(
      Object.keys(person).sort(),
      ['account_id', 'last_used_at', 'name', 'questions', 'role'],
    );
  }
  const bdaUsage = q90.by_person.find((p: { account_id: number }) => p.account_id === f.bda.id);
  assert.equal(bdaUsage.questions, 2);

  // Zero text leaks in all responses
  for (const payload of [q7, q30, q90]) {
    const serialized = JSON.stringify(payload);
    assert.ok(!serialized.includes('CANARY_'), 'Found leaked canary text in quality response');
    assert.ok(!serialized.includes(aiConfig.api_key), 'Found leaked API key');
  }

  // View as read-only: Manager viewing as BDA still reads GET quality (200), cannot write feedback (403)
  assert.equal(
    (await f.manager.call('post', '/api/admin/view-as', { account_id: f.bda.id })).status,
    200,
  );
  const viewAsQuality = await f.manager.call('get', '/api/settings/assistant/quality?days=30');
  assert.equal(viewAsQuality.status, 200, viewAsQuality.text);
  assert.equal(viewAsQuality.body.summary.questions_asked, 3);
  assert.equal(
    (
      await f.manager.call(
        'post',
        `/api/projects/${f.p1}/assistant/messages/${t60d.answerId}/feedback`,
        { rating: 'up' },
      )
    ).status,
    403,
  );
});

test('tracks live turn latency, timeout/provider failures, monthly AI cost vs budget, and latest evaluation run', async (t) => {
  let stepNow = baseNow;
  let callIndex = 0;

  const converse: Converse = async () => {
    callIndex++;
    if (callIndex === 1) {
      stepNow += 1200;
      return {
        content: 'First live answer (CANARY_LIVE_ANSWER_1).',
        tool_calls: [],
        usage: { input_tokens: 1_000, output_tokens: 500 },
      };
    }
    if (callIndex === 2) {
      stepNow += 2400;
      return {
        content: 'Second live answer (CANARY_LIVE_ANSWER_2).',
        tool_calls: [],
        usage: { input_tokens: 2_000, output_tokens: 1_000 },
      };
    }
    if (callIndex === 3) {
      stepNow += 500;
      throw new AiFailure('timeout', true);
    }
    stepNow += 300;
    throw new AiFailure('network', false);
  };

  const f = await setupFixture(t, {
    clock: () => stepNow,
    converse,
    enableChat: true,
  });

  // Set model prices: $2/M input, $6/M output
  // Call 1: 1000*2 + 500*6 = 5000 micros ($0.005)
  // Call 2: 2000*2 + 1000*6 = 10000 micros ($0.010)
  // Total assistant cost this month = $0.015
  saveAiPriceTable(f.db, {
    [aiConfig.model]: { in_per_m: 2, out_per_m: 6 },
    'other-model': { in_per_m: 1, out_per_m: 1 },
  });

  // Add non-assistant AI usage in same month ($0.020) and prior-month usage ($5.00)
  recordAiUsage(f.db, {
    feature: 'research',
    projectId: f.p1,
    provider: 'openai_compatible',
    model: 'other-model',
    inputTokens: 10_000,
    outputTokens: 10_000, // 20,000 micros = $0.020
    createdAt: '2026-12-10T10:00:00.000Z',
  });
  recordAiUsage(f.db, {
    feature: 'other',
    projectId: f.p1,
    provider: 'openai_compatible',
    model: aiConfig.model,
    inputTokens: 5_000,
    outputTokens: 0, // Non-assistant 'other' event (no assistant trace) = $0.010
    createdAt: '2026-12-11T10:00:00.000Z',
  });
  recordAiUsage(f.db, {
    feature: 'other',
    projectId: f.p1,
    provider: 'openai_compatible',
    model: aiConfig.model,
    inputTokens: 1_000_000,
    outputTokens: 500_000, // Prior month: must be excluded
    createdAt: '2026-11-25T10:00:00.000Z',
  });
  // Prior-month assistant_budget row: must be excluded from this month's token usage
  const oldResId = reserve(f.db, 50_000, 5_000_000, Date.parse('2026-11-20T10:00:00.000Z'));
  settle(f.db, oldResId, 40_000);

  // Live call 1 (Manager, start-my-day, 1200ms)
  const turn1 = await f.manager.call('post', `/api/projects/${f.p1}/assistant/messages`, {
    thread_id: null,
    text: 'CANARY_LIVE_Q1 What should I do today?',
    context: { view: 'today', company_id: null },
    tz: 'UTC',
  });
  assert.equal(turn1.status, 200, turn1.text);

  // Live call 2 (BDA, start-my-day, 2400ms)
  const turn2 = await f.bda.call('post', `/api/projects/${f.p1}/assistant/messages`, {
    thread_id: null,
    text: 'CANARY_LIVE_Q2 How is my day?',
    context: { view: 'today', company_id: null },
    tz: 'UTC',
  });
  assert.equal(turn2.status, 200, turn2.text);

  // Live call 3 (BDA, timeout -> 502; even for non-Manager, timeout is recorded accurately)
  const turn3 = await f.bda.call('post', `/api/projects/${f.p1}/assistant/messages`, {
    thread_id: null,
    text: 'CANARY_LIVE_Q3 Timeout test',
    context: { view: 'today', company_id: null },
    tz: 'UTC',
  });
  assert.equal(turn3.status, 502, turn3.text);

  // Live call 4 (Sales, network/provider error -> 502)
  const turn4 = await f.sales.call('post', `/api/projects/${f.p1}/assistant/messages`, {
    thread_id: null,
    text: 'CANARY_LIVE_Q4 Network error test',
    context: { view: 'leads', company_id: null },
    tz: 'UTC',
  });
  assert.equal(turn4.status, 502, turn4.text);

  // Record two evaluation runs (older failed, newer passed) via recordEvalRunToDir
  recordEvalRunToDir(f.dir, {
    testVersion: 4,
    passed: 30,
    total: 42,
    passThreshold: 38,
    ok: false,
    provider: 'openai_compatible',
    model: 'old-model',
    configKey: null,
    ranAt: '2026-12-01T08:00:00.000Z',
  });
  recordEvalRunToDir(f.dir, {
    testVersion: currentAssistantTestVersion(aiConfig),
    passed: 41,
    total: 42,
    passThreshold: 38,
    ok: true,
    provider: 'openai_compatible',
    model: aiConfig.model,
    configKey: configKey(aiConfig),
    ranAt: '2026-12-17T18:30:00.000Z',
  });

  const res = await f.manager.call('get', '/api/settings/assistant/quality?days=30');
  assert.equal(res.status, 200, res.text);
  const body = res.body;

  // Latency & failures
  assert.equal(body.summary.questions_asked, 2);
  assert.equal(body.summary.avg_answer_ms, 1800); // (1200 + 2400) / 2
  assert.equal(body.summary.failures.total, 2);
  assert.equal(body.summary.failures.timeouts, 1);
  assert.equal(body.summary.failures.provider_errors, 1);

  const startSkill = body.by_skill.find((s: { skill: string }) => s.skill === 'start-my-day');
  assert.ok(startSkill);
  assert.equal(startSkill.uses, 2);
  assert.equal(startSkill.avg_answer_ms, 1800);
  assert.equal(startSkill.failures.total, 1);
  assert.equal(startSkill.failures.timeouts, 1);
  assert.equal(startSkill.failures.provider_errors, 0);

  const findSkill = body.by_skill.find((s: { skill: string }) => s.skill === 'find-companies');
  assert.ok(findSkill);
  assert.equal(findSkill.uses, 0);
  assert.equal(findSkill.failures.total, 1);
  assert.equal(findSkill.failures.timeouts, 0);
  assert.equal(findSkill.failures.provider_errors, 1);

  // Cost totals vs budget
  assert.equal(body.cost.month, '2026-12');
  assert.equal(body.cost.assistant_cost_usd, 0.015);
  assert.equal(body.cost.workspace_cost_usd, 0.045); // 0.015 assistant + 0.020 research + 0.010 non-assistant other
  assert.equal(body.cost.assistant_input_tokens, 3_000);
  assert.equal(body.cost.assistant_output_tokens, 1_500);
  assert.equal(body.cost.tokens_budget, 5_000_000);
  assert.ok(body.cost.tokens_used >= 4_500, 'Expected settled + timeout reserved tokens this month');
  assert.ok(body.cost.tokens_used < 40_000, 'Prior-month budget must not be included');

  // Latest eval run
  assert.equal(body.current_test_version, 12);
  assert.ok(body.latest_eval);
  assert.equal(body.latest_eval.test_version, currentAssistantTestVersion(aiConfig));
  assert.equal(body.latest_eval.ran_at, '2026-12-17T18:30:00.000Z');
  assert.equal(body.latest_eval.passed, 41);
  assert.equal(body.latest_eval.total, 42);
  assert.equal(body.latest_eval.pass_threshold, 38);
  assert.equal(body.latest_eval.ok, true);
  assert.equal(body.latest_eval.model, aiConfig.model);

  // Zero text leaks
  const dump = JSON.stringify(body);
  assert.ok(!dump.includes('CANARY_LIVE_'));
  assert.ok(!dump.includes(aiConfig.api_key));
});

test('missing model price leaves assistant_cost_usd null rather than zero', async (t) => {
  const f = await setupFixture(t, { enableChat: true });

  const turn = await f.manager.call('post', `/api/projects/${f.p1}/assistant/messages`, {
    thread_id: null,
    text: 'Check my day',
    context: { view: 'today', company_id: null },
    tz: 'UTC',
  });
  assert.equal(turn.status, 200, turn.text);

  const res = await f.manager.call('get', '/api/settings/assistant/quality?days=7');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.cost.assistant_cost_usd, null);
  assert.equal(res.body.cost.unpriced_calls, 1);
  assert.equal(res.body.cost.tokens_used, 500);
});
