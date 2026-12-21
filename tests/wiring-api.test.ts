import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp, getProject } from '../server/app';
import type { Generate } from '../server/ai';
import { companySources } from '../server/assistant/company-sources';
import { readBrief } from '../server/assistant/brief';
import { runTool } from '../server/assistant/tools';
import { pickSkill } from '../server/assistant/skills';
import { readRoute } from '../src/navigation';
import type { CallQueue } from '../shared/calls';
import type { Lead, Project, User } from '../shared/types';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

async function setupWorkspace(t: TestContext, nowIso = '2026-12-17T08:00:00.000Z') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-wiring-api-'));
  const host = 'wiring.example.com';
  const nowMs = Date.parse(nowIso);
  const clock = () => nowMs;
  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    generate: noAi,
    runJobs: false,
    clock,
  });
  t.after(() => {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const makeReq = (agent: ReturnType<typeof request.agent>, csrf: string) => {
    return (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const req = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? req : req.send(body);
    };
  };

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', host)
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Klara Manager',
      username: 'wiring-admin',
      password: 'Disposable-wiring-admin-2026',
    });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeReq(adminAgent, setup.body.csrf_token);
  const adminUser = setup.body.user as User;

  const project = (await admin('post', '/projects', { name: 'Wiring Project' }).expect(201))
    .body as Project;

  async function addMember(
    name: string,
    username: string,
    role: 'researcher' | 'sales',
    projectIds: number[],
  ) {
    const res = await admin('post', '/users', {
      name,
      username,
      password: 'Disposable-wiring-user-2026',
      role,
    }).expect(201);
    const id = res.body.id as number;
    if (projectIds.length) {
      await admin('put', `/users/${id}/projects`, { project_ids: projectIds }).expect(200);
    }
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .send({ username, password: 'Disposable-wiring-user-2026' })
      .expect(200);
    return {
      user: login.body.user as User,
      req: makeReq(agent, login.body.csrf_token),
    };
  }

  return { ...instance, nowMs, clock, project, admin, adminUser, addMember };
}

test('C & E: lead API returns scheduled_call across stages, Calls API returns open_call, and archived invite.ics answers 409', async (t) => {
  const f = await setupWorkspace(t, '2026-12-14T05:00:00.000Z');
  const bda = await f.addMember('Dana BDA', 'wiring-bda', 'researcher', [f.project.id]);
  const sales = await f.addMember('Omar Sales', 'wiring-sales', 'sales', [f.project.id]);
  const outsider = await f.addMember('Out Sales', 'wiring-out', 'sales', []);

  const lead = (
    await f.admin('post', `/projects/${f.project.id}/leads`, {
      name: 'Booked Valve Corp',
      website: 'https://bookedvalve.example',
    }).expect(201)
  ).body as Lead;
  const stamp = new Date(f.nowMs).toISOString();
  f.db
    .prepare("UPDATE leads SET assigned_to=?, assigned_at=?, status='QUALIFIED', score=85 WHERE id=?")
    .run(bda.user.id, stamp, lead.id);
  f.db
    .prepare(
      "INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason) VALUES (?, ?, 'NEW', 'REPLIED', ?, 'Klara Manager', ?, 'person', '')",
    )
    .run(f.project.id, lead.id, f.adminUser.id, stamp);

  await bda
    .req('post', `/projects/${f.project.id}/leads/${lead.id}/handoff`, {
      note: 'Wants a technical call.',
      from_stage: 'REPLIED',
      from: null,
      to: sales.user.id,
    })
    .expect(201);

  const booked = (
    await sales
      .req('post', `/projects/${f.project.id}/leads/${lead.id}/sales/calls`, {
        scheduled_at: '2026-12-15T10:00:00+04:00',
        channel: 'VIDEO',
      })
      .expect(201)
  ).body;
  const callId = booked.open_call.id as number;

  // Even when stage moves to PROPOSAL while the call is still scheduled, lead API returns scheduled_call.
  await sales
    .req('put', `/projects/${f.project.id}/leads/${lead.id}/pipeline-status`, {
      from: 'CALL_BOOKED',
      status: 'PROPOSAL',
    })
    .expect(200);
  const detail = (await sales.req('get', `/projects/${f.project.id}/leads/${lead.id}`).expect(200))
    .body as Lead;
  assert.equal(detail.stage, 'PROPOSAL');
  assert.equal(detail.scheduled_call?.scheduled_at, '2026-12-15T06:00:00.000Z');
  assert.equal(detail.scheduled_call?.caller_name, 'Omar Sales');

  // Calls queue exposes open_call and sales_owner_id so Calls.tsx can show Add to calendar.
  const queue = (await sales.req('get', `/projects/${f.project.id}/calls?assignee=all`).expect(200))
    .body as CallQueue;
  const row = queue.rows.find((r) => r.lead_id === lead.id);
  assert.ok(row);
  assert.deepEqual(row.open_call, {
    id: callId,
    scheduled_at: '2026-12-15T06:00:00.000Z',
    channel: 'VIDEO',
    caller_id: sales.user.id,
  });
  assert.equal(row.sales_owner_id, sales.user.id);

  // Active project: invite.ics answers 200.
  const inviteUrl = `/projects/${f.project.id}/sales/calls/${callId}/invite.ics`;
  await sales.req('get', inviteUrl).expect(200);

  // Archived project: invite.ics answers 409 for authorized members and 404 for outsiders.
  await f.admin('post', `/projects/${f.project.id}/archive`, {}).expect(200);
  await sales.req('get', inviteUrl).expect(409);
  await f.admin('get', inviteUrl).expect(409);
  await bda.req('get', inviteUrl).expect(409);
  await outsider.req('get', inviteUrl).expect(404);
});

test('D: prepare-call Deal section includes open opportunity forecast and closed reason/competitor with masking', async (t) => {
  const f = await setupWorkspace(t, '2026-12-17T08:00:00.000Z');
  const sales = await f.addMember('Omar Sales', 'deal-sales', 'sales', [f.project.id]);

  const lead = (
    await f.admin('post', `/projects/${f.project.id}/leads`, {
      name: 'Turbine Works',
      website: 'https://turbineworks.example',
      contact_name: 'Nora Sykes',
      contact_email: 'nora@turbineworks.example',
      contact_phone: '+971501234567',
    }).expect(201)
  ).body as Lead;
  const stamp = new Date(f.nowMs).toISOString();
  f.db
    .prepare(
      "INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason) VALUES (?, ?, 'NEW', 'REPLIED', ?, 'Klara Manager', ?, 'person', '')",
    )
    .run(f.project.id, lead.id, f.adminUser.id, stamp);
  f.db
    .prepare(
      "INSERT INTO sales_handoffs (project_id, lead_id, note, source, owner_id, given_by_id, given_by, given_at) VALUES (?, ?, 'Ready for discovery', 'NOTE', ?, ?, 'Klara Manager', ?)",
    )
    .run(f.project.id, lead.id, sales.user.id, f.adminUser.id, stamp);

  // Create an open opportunity with forecast fields + sensitive text to verify masking.
  await f.admin('patch', `/projects/${f.project.id}/leads/${lead.id}/deal-fields`, {
    action: 'create',
    name: 'Annual SEO for Nora Sykes',
    expected_value: 4500,
    expected_currency: 'EUR',
    expected_close_date: '2027-01-25',
    confidence: 'likely',
    sales_next_step: 'Send scope to nora@turbineworks.example before Friday',
    owner_id: sales.user.id,
  }).expect(200);

  // Create a second opportunity and close it as LOST with reason_code and competitor_name.
  const afterSecond = (
    await f.admin('patch', `/projects/${f.project.id}/leads/${lead.id}/deal-fields`, {
      action: 'create',
      name: 'PPC Pilot',
      expected_value: 2000,
      expected_currency: 'USD',
      owner_id: sales.user.id,
    }).expect(200)
  ).body;
  const secondDeal = afterSecond.opportunities.find((o: { name: string }) => o.name === 'PPC Pilot');
  assert.ok(secondDeal);

  await f.admin('patch', `/projects/${f.project.id}/leads/${lead.id}/deal-fields`, {
    action: 'close',
    deal_id: secondDeal.id,
    updated_at: secondDeal.updated_at,
    outcome: 'LOST',
    reason_code: 'Chose a competitor',
    competitor_name: 'Rival Agency https://rival.example',
  }).expect(200);

  // Add a third open opportunity with a private next step to verify private notes are dropped.
  await f.admin('patch', `/projects/${f.project.id}/leads/${lead.id}/deal-fields`, {
    action: 'create',
    name: 'Retainer Renewal',
    expected_value: 3000,
    expected_currency: 'USD',
    sales_next_step: 'Private: secret discount',
    owner_id: sales.user.id,
  }).expect(200);

  const proj = getProject(f.db, f.project.id, sales.user);
  const brief = companySources(f.db, proj, sales.user, lead.id, 'prepare-call', f.nowMs);
  const dealFacts = brief.sections.Deal;
  assert.ok(dealFacts && dealFacts.length === 3);

  // Unique source labels so renderBrief's Map never collides.
  assert.equal(new Set(dealFacts.map((d) => d.source)).size, dealFacts.length);
  assert.equal(dealFacts[0].source, 'Deal fields');

  const combined = dealFacts.map((d) => d.text).join('\n');
  // Open deal forecast fields
  assert.match(combined, /Open · Annual SEO/);
  assert.match(combined, /Expected 4500 EUR\/mo/);
  assert.match(combined, /Close 2027-01-25/);
  assert.match(combined, /Confidence Likely/);
  assert.match(combined, /Next step Send scope/);
  // Closed deal reason and competitor
  assert.match(combined, /Lost · Monthly 2000 USD/);
  assert.doesNotMatch(combined, /PPC Pilot/);
  assert.match(combined, /Monthly 2000 USD/);
  assert.match(combined, /Reason Chose a competitor/);
  assert.match(combined, /Competitor Rival Agency/);
  // Masking & private filtering
  assert.doesNotMatch(combined, /Nora|Sykes|nora@turbineworks|https:\/\/rival\.example|secret discount/i);
});

test('D: prepare-call drops private deal fields before masking and clipping', async (t) => {
  const f = await setupWorkspace(t);
  const lead = (
    await f.admin('post', `/projects/${f.project.id}/leads`, { name: 'Pump Works' }).expect(201)
  ).body as Lead;
  const stamp = new Date(f.nowMs).toISOString();
  const insert = f.db.prepare(`
    INSERT INTO opportunities (project_id, lead_id, created_at, updated_at, stage, name,
      sales_next_step, plan, reason_code, competitor_name, lost_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const ids = [f.project.id, lead.id, stamp, stamp];
  insert.run(
    ...ids,
    'OPEN',
    '[private] nickname',
    'Pri\u200bvate: discount ceiling',
    '',
    '',
    '',
    '',
  );
  insert.run(
    ...ids,
    'LOST',
    'Closed',
    '',
    'Ｐｒｉｖａｔｅ: plan',
    'Pri\u2066vate: reason',
    'Rival ' + 'x'.repeat(80) + ' [PRIVATE]',
    'Pr\u200divate: margin',
  );
  const brief = companySources(f.db, f.project, f.adminUser, lead.id, 'prepare-call', f.nowMs);
  assert.deepEqual(
    brief.sections.Deal.map((fact) => fact.text),
    ['Open', 'Lost'],
  );
});

test('D: prepare-call omits closed opportunity names with or without a plan', async (t) => {
  const f = await setupWorkspace(t);
  const lead = (
    await f.admin('post', `/projects/${f.project.id}/leads`, { name: 'Pump Works' }).expect(201)
  ).body as Lead;
  const stamp = new Date(f.nowMs).toISOString();
  const insert = f.db.prepare(`
    INSERT INTO opportunities (project_id, lead_id, created_at, updated_at, stage, name, plan)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  insert.run(f.project.id, lead.id, stamp, stamp, 'WON', 'Internal renewal', 'Annual service');
  insert.run(f.project.id, lead.id, stamp, stamp, 'LOST', 'Internal pilot', '');
  const brief = companySources(f.db, f.project, f.adminUser, lead.id, 'prepare-call', f.nowMs);
  assert.deepEqual(
    brief.sections.Deal.map((fact) => fact.text),
    ['Won · Annual service', 'Lost'],
  );
});

test('F: Start my day includes overdue + due later today tasks in order, links to My tasks, and keeps AI tool count-only', async (t) => {
  // Now = 2026-12-17 08:00 UTC (12:00 Asia/Dubai)
  const f = await setupWorkspace(t, '2026-12-17T08:00:00.000Z');
  const bda = await f.addMember('Sam BDA', 'tasks-bda', 'researcher', [f.project.id]);
  // Only people the Manager allows may use the Assistant (Start my day included).
  f.db.exec('INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members');

  // 1. Overdue task (yesterday)
  await bda
    .req('post', `/projects/${f.project.id}/my-tasks`, {
      title: 'Overdue follow-up call',
      due_at: '2026-12-16T09:00:00.000Z',
    })
    .expect(201);

  // 2. Due later today (2026-12-17 17:00 UTC = 21:00 Asia/Dubai, still today!)
  await bda
    .req('post', `/projects/${f.project.id}/my-tasks`, {
      title: 'Send evening recap',
      due_at: '2026-12-17T17:00:00.000Z',
    })
    .expect(201);

  // 3. Due tomorrow in Asia/Dubai (2026-12-17 20:30 UTC = 2026-12-18 00:30 Dubai -> excluded!)
  await bda
    .req('post', `/projects/${f.project.id}/my-tasks`, {
      title: 'Tomorrow morning review',
      due_at: '2026-12-17T20:30:00.000Z',
    })
    .expect(201);

  const brief = (
    await bda
      .req('get', `/projects/${f.project.id}/assistant/brief?tz=Asia/Dubai`)
      .expect(200)
  ).body;
  const dueItem = [...brief.top, ...brief.more].find((item: { id: string }) => item.id === 'due_tasks');
  assert.ok(dueItem, 'Start my day must include due_tasks');
  assert.equal(dueItem.count, 2);
  assert.equal(dueItem.title, '2 tasks are due');
  // Overdue first, then due later today; tomorrow excluded.
  assert.match(dueItem.reason, /Overdue follow-up call.*Send evening recap/);
  assert.doesNotMatch(dueItem.reason, /Tomorrow morning review/);
  // Direct link goes to the My tasks page.
  assert.equal(dueItem.href, `#projects/${f.project.id}/tasks`);
  assert.equal(dueItem.action, 'Show');
  assert.equal(readRoute(dueItem.href).view, 'tasks');

  // Verify readBrief directly too (in UTC where 20:30Z IS still today -> 3 tasks).
  const proj = getProject(f.db, f.project.id, bda.user);
  const utcBrief = readBrief(f.db, proj, bda.user, { tz: 'UTC' }, f.clock);
  const utcDue = [...utcBrief.top, ...utcBrief.more].find((i) => i.id === 'due_tasks');
  assert.equal(utcDue?.count, 3);

  // Model-facing get_my_day tool counts both overdue and due-later-today tasks, NEVER sends titles.
  const skill = pickSkill('today', null, bda.user.role);
  const toolRes = runTool(
    {
      db: f.db,
      project: proj,
      user: bda.user,
      companyId: null,
      text: 'Start my day',
      tz: 'Asia/Dubai',
      clock: f.clock,
    },
    skill,
    'get_my_day',
    '{}',
  );
  assert.match(toolRes.content, /2 tasks are due/);
  assert.doesNotMatch(
    toolRes.content,
    /Overdue follow-up call|Send evening recap|Tomorrow morning review/,
  );
});
