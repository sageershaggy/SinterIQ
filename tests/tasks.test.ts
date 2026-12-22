import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import { listDueTasks } from '../server/tasks';
import type { TaskItem, TaskListResponse } from '../shared/tasks';
import type { TrainingSnapshot } from '../shared/types';

const adminPassword = 'Disposable-tasks-admin-2026';
const bdaPassword = 'Disposable-tasks-bda-2026';
const salesPassword = 'Disposable-tasks-sales-2026';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string, host: string): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

async function createFixture(initialIso = '2026-12-15T10:00:00.000Z', generate: Generate = noAi) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-tasks-'));
  const origin = 'https://tasks.example.com';
  const host = new URL(origin).host;
  let nowMs = Date.parse(initialIso);
  const clock = () => nowMs;
  const setClock = (iso: string) => {
    nowMs = Date.parse(iso);
  };
  const { app, db } = createApp({
    dataDir: dir,
    origin,
    generate,
    fetchWebsite: async (url) => ({
      url,
      content: 'TaskCo manufactures industrial valves in Munich.',
      truncated: false,
    }),
    clock,
  });

  const adminAgent = request.agent(app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager QA',
    username: 'manager-qa',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);

  async function createUser(name: string, username: string, password: string, role: 'researcher' | 'sales') {
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return { id: created.body.id as number, name, call: makeCaller(agent, login.body.csrf_token, host) };
  }

  const bda = await createUser('BDA One', 'bda-one', bdaPassword, 'researcher');
  const sales = await createUser('Sales One', 'sales-one', salesPassword, 'sales');
  const outsider = await createUser('Sales Out', 'sales-out', salesPassword, 'sales');

  const p1 = (
    await admin('post', '/projects', {
      name: 'Tasks Project 1',
      description: 'One',
      website: 'https://example.org',
    })
  ).body;
  const p2 = (await admin('post', '/projects', { name: 'Tasks Project 2', description: 'Two' })).body;

  for (const member of [bda, sales]) {
    assert.equal((await admin('put', `/users/${member.id}/projects`, { project_ids: [p1.id] })).status, 200);
  }

  let seq = 0;
  function seedLead(projectId: number, archivedAt: string | null = null, website = 'https://taskco.example.com') {
    seq++;
    const name = `TaskCo ${seq}`;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const stamp = new Date(clock()).toISOString();
    const id = Number(
      db
        .prepare(
          `INSERT INTO leads (project_id, name, name_key, website, website_key, country, industry, notes, archived_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'taskco.example.com', 'UAE', 'Tech', '', ?, ?, ?)`,
        )
        .run(projectId, name, key, website, archivedAt, stamp, stamp).lastInsertRowid,
    );
    return { id, name };
  }

  const dispose = () => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { app, db, admin, bda, sales, outsider, p1, p2, seedLead, setClock, dispose };
}

test('1. Tasks CRUD: UTC storage, workspace timezone display, undated as "No date", filters, complete/reopen/delete, and company list', async () => {
  // Now = 2026-12-15 10:00 UTC (14:00 Asia/Dubai)
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    const lead = f.seedLead(f.p1.id);

    // Passing +04:00 offset stores normalized UTC ISO and displays in workspace time zone (Asia/Dubai default).
    const tOverdue = (
      await f.sales.call('post', `/projects/${f.p1.id}/my-tasks`, {
        lead_id: lead.id,
        title: 'Send pricing deck',
        due_at: '2026-12-15T12:00:00+04:00', // 08:00:00Z
      }).expect(201)
    ).body as TaskItem;
    assert.equal(tOverdue.due_at, '2026-12-15T08:00:00.000Z');
    assert.equal(tOverdue.due_label, '15 Dec 12:00'); // Asia/Dubai (+04:00)
    assert.equal(tOverdue.lead_id, lead.id);
    assert.equal(tOverdue.lead_name, lead.name);
    assert.equal(tOverdue.owner_id, f.sales.id);
    assert.equal(tOverdue.owner_removed, false);
    assert.equal(tOverdue.owner_label, 'Sales One');
    assert.equal(tOverdue.done_at, null);

    // Undated task lists as "No date".
    const tNoDate = (
      await f.sales.call('post', `/projects/${f.p1.id}/my-tasks`, {
        lead_id: lead.id,
        title: 'Prepare case study',
      }).expect(201)
    ).body as TaskItem;
    assert.equal(tNoDate.due_at, null);
    assert.equal(tNoDate.due_label, 'No date');

    const tToday = (
      await f.sales.call('post', `/projects/${f.p1.id}/my-tasks`, {
        title: 'Prep call agenda',
        due_at: '2026-12-15T15:00:00.000Z',
      }).expect(201)
    ).body as TaskItem;
    assert.equal(tToday.lead_id, null);

    const tUpcoming = (
      await f.sales.call('post', `/projects/${f.p1.id}/my-tasks`, {
        lead_id: lead.id,
        title: 'Check procurement approval',
        due_at: '2026-12-18T09:00:00.000Z',
      }).expect(201)
    ).body as TaskItem;

    // Filter checks for Sales (in UTC, due_label renders in UTC).
    const overdueRes = (await f.sales.call('get', `/projects/${f.p1.id}/my-tasks?filter=overdue&tz=UTC`).expect(200)).body as TaskListResponse;
    assert.deepEqual(overdueRes.tasks.map((t) => t.id), [tOverdue.id]);
    assert.equal(overdueRes.tasks[0].due_label, '15 Dec 08:00');
    assert.equal(overdueRes.counts.overdue, 1);
    assert.equal(overdueRes.counts.today, 2);
    assert.equal(overdueRes.counts.upcoming, 1);
    assert.equal(overdueRes.counts.no_date, 1);
    assert.equal(overdueRes.counts.done, 0);

    // Open filter puts undated task after dated tasks with due_label "No date".
    const openRes = (await f.sales.call('get', `/projects/${f.p1.id}/my-tasks?filter=open&tz=UTC`).expect(200)).body as TaskListResponse;
    assert.equal(openRes.tasks[openRes.tasks.length - 1].id, tNoDate.id);
    assert.equal(openRes.tasks[openRes.tasks.length - 1].due_label, 'No date');

    const todayRes = (await f.sales.call('get', `/projects/${f.p1.id}/my-tasks?filter=today&tz=UTC`).expect(200)).body as TaskListResponse;
    assert.deepEqual(todayRes.tasks.map((t) => t.id), [tOverdue.id, tToday.id]);

    const upcomingRes = (await f.sales.call('get', `/projects/${f.p1.id}/my-tasks?filter=upcoming&tz=UTC`).expect(200)).body as TaskListResponse;
    assert.deepEqual(upcomingRes.tasks.map((t) => t.id), [tUpcoming.id]);

    // Everyone in the project can see company's tasks.
    for (const caller of [f.admin, f.bda.call, f.sales.call]) {
      const companyTasks = (await caller('get', `/projects/${f.p1.id}/leads/${lead.id}/tasks`).expect(200)).body as TaskItem[];
      assert.deepEqual(companyTasks.map((t) => t.id), [tOverdue.id, tUpcoming.id, tNoDate.id]);
      assert.equal(companyTasks[2].due_label, 'No date');
    }

    // Edit title and due_at.
    const edited = (
      await f.sales.call('patch', `/projects/${f.p1.id}/my-tasks/${tToday.id}`, {
        title: 'Prep Q1 call agenda',
        due_at: '2026-12-15T16:30:00.000Z',
      }).expect(200)
    ).body as TaskItem;
    assert.equal(edited.title, 'Prep Q1 call agenda');
    assert.equal(edited.due_at, '2026-12-15T16:30:00.000Z');

    // Complete -> appears in done, gone from overdue.
    const completed = (await f.sales.call('post', `/projects/${f.p1.id}/my-tasks/${tOverdue.id}/complete`, {}).expect(200)).body as TaskItem;
    assert.equal(completed.done_at, '2026-12-15T10:00:00.000Z');
    const doneRes = (await f.sales.call('get', `/projects/${f.p1.id}/my-tasks?filter=done&tz=UTC`).expect(200)).body as TaskListResponse;
    assert.deepEqual(doneRes.tasks.map((t) => t.id), [tOverdue.id]);

    // Reopen -> back to open/overdue.
    const reopened = (await f.sales.call('post', `/projects/${f.p1.id}/my-tasks/${tOverdue.id}/reopen`, {}).expect(200)).body as TaskItem;
    assert.equal(reopened.done_at, null);

    // Delete.
    await f.sales.call('delete', `/projects/${f.p1.id}/my-tasks/${tUpcoming.id}`).expect(200);
    const afterDelete = (await f.sales.call('get', `/projects/${f.p1.id}/leads/${lead.id}/tasks`).expect(200)).body as TaskItem[];
    assert.deepEqual(afterDelete.map((t) => t.id), [tOverdue.id, tNoDate.id]);
  } finally {
    f.dispose();
  }
});

test('2. listDueTasks(db, projectId, accountId, now) returns open overdue tasks for that person and excludes done, future, other projects, and archived leads', async () => {
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    const activeLead = f.seedLead(f.p1.id);
    const archivedLead = f.seedLead(f.p1.id, '2026-12-14T00:00:00.000Z');
    const otherProjLead = f.seedLead(f.p2.id);

    const t1 = (
      await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
        lead_id: activeLead.id,
        title: 'Follow up quote',
        due_at: '2026-12-14T09:00:00.000Z',
      }).expect(201)
    ).body as TaskItem;

    const t2 = (
      await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
        title: 'Clean pipeline notes',
        due_at: '2026-12-15T09:30:00.000Z',
      }).expect(201)
    ).body as TaskItem;

    // Future, completed, archived-lead, other-user, and other-project tasks all excluded.
    await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
      title: 'Next week review',
      due_at: '2026-12-20T09:00:00.000Z',
    }).expect(201);

    const tDone = (
      await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
        title: 'Already done',
        due_at: '2026-12-13T09:00:00.000Z',
      }).expect(201)
    ).body as TaskItem;
    await f.bda.call('post', `/projects/${f.p1.id}/my-tasks/${tDone.id}/complete`, {}).expect(200);

    await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
      lead_id: archivedLead.id,
      title: 'Archived company task',
      due_at: '2026-12-12T09:00:00.000Z',
    }).expect(201);

    await f.sales.call('post', `/projects/${f.p1.id}/my-tasks`, {
      title: 'Sales overdue task',
      due_at: '2026-12-12T09:00:00.000Z',
    }).expect(201);

    await f.admin('post', `/projects/${f.p2.id}/my-tasks`, {
      lead_id: otherProjLead.id,
      title: 'Other project task',
      due_at: '2026-12-12T09:00:00.000Z',
    }).expect(201);

    const due = listDueTasks(f.db, f.p1.id, f.bda.id, Date.parse('2026-12-15T10:00:00.000Z'));
    assert.deepEqual(
      due.map((d) => ({ id: d.id, lead_id: d.lead_id, title: d.title, overdue: d.overdue })),
      [
        { id: t1.id, lead_id: activeLead.id, title: 'Follow up quote', overdue: true },
        { id: t2.id, lead_id: null, title: 'Clean pipeline notes', overdue: true },
      ],
    );
  } finally {
    f.dispose();
  }
});

test('3. Removed member: open tasks stay and show to the Manager as "Owner removed"; Manager can reassign them', async () => {
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    const lead = f.seedLead(f.p1.id);

    // Manager creates an open task and a completed task for BDA.
    const openTask = (
      await f.admin('post', `/projects/${f.p1.id}/my-tasks`, {
        lead_id: lead.id,
        owner_id: f.bda.id,
        title: 'Call departing BDA account',
        due_at: '2026-12-16T09:00:00.000Z',
      }).expect(201)
    ).body as TaskItem;

    const doneTask = (
      await f.admin('post', `/projects/${f.p1.id}/my-tasks`, {
        owner_id: f.bda.id,
        title: 'Completed before leaving',
      }).expect(201)
    ).body as TaskItem;
    await f.admin('post', `/projects/${f.p1.id}/my-tasks/${doneTask.id}/complete`, {}).expect(200);

    // Remove the BDA account.
    await f.admin('delete', `/users/${f.bda.id}`).expect(200);

    // Open task stays and shows to the Manager in default GET /my-tasks as "Owner removed".
    const mgrList = (await f.admin('get', `/projects/${f.p1.id}/my-tasks`).expect(200)).body as TaskListResponse;
    const orphan = mgrList.tasks.find((t) => t.id === openTask.id);
    assert.ok(orphan, 'Open task of removed member must appear to Manager');
    assert.equal(orphan.owner_removed, true);
    assert.equal(orphan.owner_label, 'Owner removed');
    // Completed task of removed member does not clutter Manager's default list.
    assert.ok(!mgrList.tasks.some((t) => t.id === doneTask.id));

    // Manager can also query ?owner_id=removed explicitly; Sales gets 403.
    const removedOnly = (await f.admin('get', `/projects/${f.p1.id}/my-tasks?owner_id=removed`).expect(200)).body as TaskListResponse;
    assert.deepEqual(removedOnly.tasks.map((t) => t.id), [openTask.id]);
    assert.equal((await f.sales.call('get', `/projects/${f.p1.id}/my-tasks?owner_id=removed`)).status, 403);

    // Company task list also flags owner_removed / "Owner removed".
    const companyTasks = (await f.sales.call('get', `/projects/${f.p1.id}/leads/${lead.id}/tasks`).expect(200)).body as TaskItem[];
    assert.equal(companyTasks[0].owner_removed, true);
    assert.equal(companyTasks[0].owner_label, 'Owner removed');

    // Manager reassigns the orphaned task to Sales.
    const reassigned = (
      await f.admin('patch', `/projects/${f.p1.id}/my-tasks/${openTask.id}`, {
        owner_id: f.sales.id,
      }).expect(200)
    ).body as TaskItem;
    assert.equal(reassigned.owner_id, f.sales.id);
    assert.equal(reassigned.owner_removed, false);
    assert.equal(reassigned.owner_label, 'Sales One');
  } finally {
    f.dispose();
  }
});

test('4. Task titles never go to AI; access control, validation, View as (403) and archived project (409)', async () => {
  const aiPrompts: unknown[] = [];
  const captureAi: Generate = async (_config, system, input) => {
    aiPrompts.push({ system, input });
    if (system.includes('candidate official website domains')) return { domains: [] };
    if (system.includes('extract company facts')) return { fields: [], notes: [] };
    const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
    if (!snapshot) return {};
    return {
      decision: 'QUALIFIED',
      score: 100,
      confidence: 95,
      summary: 'Manufactures industrial valves.',
      criteria: snapshot.rubric.criteria.map((criterion) => ({
        criterion,
        outcome: 'MATCH',
        evidence: 'TaskCo manufactures industrial valves in Munich.',
        source_ids: ['E2'],
      })),
      exclusions: snapshot.rubric.exclusions.map((criterion) => ({
        criterion,
        outcome: 'NO_MATCH',
        evidence: 'TaskCo manufactures industrial valves in Munich.',
        source_ids: ['E2'],
      })),
      gaps: [],
      next_steps: ['Call them.'],
    };
  };

  const f = await createFixture('2026-12-15T10:00:00.000Z', captureAi);
  try {
    // Publish training on p1 and create a lead with a confidential task title.
    let proj = (await f.admin('get', `/projects/${f.p1.id}`).expect(200)).body.project;
    await f.admin('post', `/projects/${f.p1.id}/sources`, {
      revision: proj.revision,
      title: 'Training brief',
      content: 'Target industrial valve manufacturers with in-house engineering teams. Exclude software-only firms.',
    }).expect(201);
    proj = (await f.admin('get', `/projects/${f.p1.id}`).expect(200)).body.project;
    await f.admin('post', `/projects/${f.p1.id}/sources/website`, {
      revision: proj.revision,
      url: 'https://example.org',
    }).expect(201);
    proj = (await f.admin('get', `/projects/${f.p1.id}`).expect(200)).body.project;
    const rub = await f.admin('put', `/projects/${f.p1.id}/training/rubric`, {
      revision: proj.revision,
      rubric: {
        summary: 'Industrial valve manufacturers with engineering teams.',
        criteria: ['Manufactures industrial valves'],
        exclusions: ['Software only'],
        questions: [],
      },
    }).expect(200);
    await f.admin('post', `/projects/${f.p1.id}/training/publish`, { revision: rub.body.revision }).expect(200);

    const leadP1 = f.seedLead(f.p1.id);
    const leadP2 = f.seedLead(f.p2.id);

    const secretTaskTitle = 'CONFIDENTIAL_DISCOUNT_OFFER_42_PERCENT_DO_NOT_SHARE';
    const bdaTask = (
      await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
        lead_id: leadP1.id,
        title: secretTaskTitle,
      }).expect(201)
    ).body as TaskItem;

    // Qualify leadP1 and assert the task title NEVER appears in AI inputs.
    await f.bda.call('post', `/projects/${f.p1.id}/leads/${leadP1.id}/qualify`, {}).expect(200);
    assert.ok(aiPrompts.length > 0);
    assert.ok(!JSON.stringify(aiPrompts).includes(secretTaskTitle), 'Task title must never go to AI');

    // Cross-project lead_id -> 404.
    assert.equal(
      (await f.admin('post', `/projects/${f.p1.id}/my-tasks`, { lead_id: leadP2.id, title: 'Wrong project' })).status,
      404,
    );

    // Validation: empty title, > 160 chars, bad due_at -> 400.
    assert.equal((await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, { title: '   ' })).status, 400);
    assert.equal((await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, { title: 'a'.repeat(161) })).status, 400);
    assert.equal(
      (await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, { title: 'Bad date', due_at: 'tomorrow' })).status,
      400,
    );

    // Non-manager cannot assign task to someone else -> 403.
    assert.equal(
      (await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, { title: 'Delegate', owner_id: f.sales.id })).status,
      403,
    );

    // Sales cannot edit/complete/delete BDA's task -> 403; Manager can -> 200.
    assert.equal((await f.sales.call('patch', `/projects/${f.p1.id}/my-tasks/${bdaTask.id}`, { title: 'Nope' })).status, 403);
    assert.equal((await f.sales.call('post', `/projects/${f.p1.id}/my-tasks/${bdaTask.id}/complete`, {})).status, 403);
    assert.equal((await f.sales.call('delete', `/projects/${f.p1.id}/my-tasks/${bdaTask.id}`)).status, 403);
    assert.equal((await f.admin('patch', `/projects/${f.p1.id}/my-tasks/${bdaTask.id}`, { title: 'Manager updated' })).status, 200);

    // Outsider gets 404.
    assert.equal((await f.outsider.call('get', `/projects/${f.p1.id}/my-tasks`)).status, 404);
    assert.equal((await f.outsider.call('post', `/projects/${f.p1.id}/my-tasks`, { title: 'Outsider' })).status, 404);

    // View as blocks task writes with 403.
    await f.admin('post', '/admin/view-as', { account_id: f.bda.id }).expect(200);
    assert.equal((await f.admin('post', `/projects/${f.p1.id}/my-tasks`, { title: 'In view as' })).status, 403);
    assert.equal((await f.admin('post', `/projects/${f.p1.id}/my-tasks/${bdaTask.id}/complete`, {})).status, 403);
    await f.admin('delete', '/admin/view-as').expect(200);

    // Archived project blocks task writes with 409.
    await f.admin('post', `/projects/${f.p1.id}/archive`, {}).expect(200);
    assert.equal((await f.admin('post', `/projects/${f.p1.id}/my-tasks`, { title: 'In archived' })).status, 409);
    assert.equal((await f.admin('delete', `/projects/${f.p1.id}/my-tasks/${bdaTask.id}`)).status, 409);
  } finally {
    f.dispose();
  }
});

test('QA 10 - task dates validate the local calendar day before UTC conversion', async (t) => {
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  t.after(f.dispose);
  const create = (due_at: string) =>
    f.bda.call('post', '/projects/' + f.p1.id + '/my-tasks', {
      title: 'Send pricing',
      due_at,
    });
  await create('2027-02-30T10:00:00Z').expect(400);
  await create('2027-02-29T23:00:00-05:00').expect(400);
  await create('2028-02-29T23:00:00-05:00').expect(201);
});

test('the top bar count is overdue plus due today, without archived companies or other owners', async () => {
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    const path = `/projects/${f.p1.id}/my-tasks`;
    const active = f.seedLead(f.p1.id);
    const archived = f.seedLead(f.p1.id);
    const add = (body: object) => f.sales.call('post', path, body).expect(201);
    await add({ title: 'Overdue', lead_id: active.id, due_at: '2026-12-15T08:00:00.000Z' });
    await add({ title: 'Later today', due_at: '2026-12-15T15:00:00.000Z' });
    await add({ title: 'Tomorrow in Dubai', due_at: '2026-12-15T21:00:00.000Z' });
    await add({ title: 'No date' });
    await add({ title: 'Old', lead_id: archived.id, due_at: '2026-12-14T08:00:00.000Z' });
    f.db.prepare('UPDATE leads SET archived_at=? WHERE id=?').run('2026-12-15T09:00:00.000Z', archived.id);

    const due = async (call: typeof f.sales.call) => (await call('get', path + '?count=due').expect(200)).body;
    assert.deepEqual(await due(f.sales.call), { due: 2 });
    assert.deepEqual(await due(f.bda.call), { due: 0 });
    // Another time zone has another "today": the third task is still today in UTC.
    assert.deepEqual((await f.sales.call('get', path + '?count=due&tz=UTC').expect(200)).body, { due: 3 });
    f.setClock('2026-12-16T10:00:00.000Z');
    assert.deepEqual(await due(f.sales.call), { due: 3 });
    assert.equal((await f.outsider.call('get', path + '?count=due')).status, 404);
  } finally {
    f.dispose();
  }
});
