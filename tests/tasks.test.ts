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

async function createFixture(initialIso = '2026-12-15T10:00:00.000Z') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-tasks-'));
  const origin = 'https://tasks.example.com';
  const host = new URL(origin).host;
  let nowMs = Date.parse(initialIso);
  const clock = () => nowMs;
  const setClock = (iso: string) => {
    nowMs = Date.parse(iso);
  };
  const { app, db } = createApp({ dataDir: dir, origin, generate: noAi, clock });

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

  const p1 = (await admin('post', '/projects', { name: 'Tasks Project 1', description: 'One' })).body;
  const p2 = (await admin('post', '/projects', { name: 'Tasks Project 2', description: 'Two' })).body;

  for (const member of [bda, sales]) {
    assert.equal((await admin('put', `/users/${member.id}/projects`, { project_ids: [p1.id] })).status, 200);
  }

  let seq = 0;
  function seedLead(projectId: number, archivedAt: string | null = null) {
    seq++;
    const name = `TaskCo ${seq}`;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const stamp = new Date(clock()).toISOString();
    const id = Number(
      db
        .prepare(
          `INSERT INTO leads (project_id, name, name_key, website, website_key, country, industry, notes, archived_at, created_at, updated_at)
           VALUES (?, ?, ?, '', '', 'UAE', 'Tech', '', ?, ?, ?)`,
        )
        .run(projectId, name, key, archivedAt, stamp, stamp).lastInsertRowid,
    );
    return { id, name };
  }

  const dispose = () => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { app, db, admin, bda, sales, outsider, p1, p2, seedLead, setClock, dispose };
}

test('1. Tasks CRUD: create, edit, complete, reopen, delete, filters (overdue, today, upcoming, done), and company list', async () => {
  // Now = 2026-12-15 10:00 UTC
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    const lead = f.seedLead(f.p1.id);

    // Sales creates 3 tasks: overdue, due later today, upcoming.
    const tOverdue = (
      await f.sales.call('post', `/projects/${f.p1.id}/my-tasks`, {
        lead_id: lead.id,
        title: 'Send pricing deck',
        due_at: '2026-12-15T08:00:00.000Z',
      }).expect(201)
    ).body as TaskItem;
    assert.equal(tOverdue.lead_id, lead.id);
    assert.equal(tOverdue.lead_name, lead.name);
    assert.equal(tOverdue.owner_id, f.sales.id);
    assert.equal(tOverdue.done_at, null);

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

    // Filter checks for Sales.
    const overdueRes = (await f.sales.call('get', `/projects/${f.p1.id}/my-tasks?filter=overdue&tz=UTC`).expect(200)).body as TaskListResponse;
    assert.deepEqual(overdueRes.tasks.map((t) => t.id), [tOverdue.id]);
    assert.equal(overdueRes.counts.overdue, 1);
    assert.equal(overdueRes.counts.today, 2); // both 08:00 and 15:00 fall on 2026-12-15 UTC
    assert.equal(overdueRes.counts.upcoming, 1);
    assert.equal(overdueRes.counts.done, 0);

    const todayRes = (await f.sales.call('get', `/projects/${f.p1.id}/my-tasks?filter=today&tz=UTC`).expect(200)).body as TaskListResponse;
    assert.deepEqual(todayRes.tasks.map((t) => t.id), [tOverdue.id, tToday.id]);

    const upcomingRes = (await f.sales.call('get', `/projects/${f.p1.id}/my-tasks?filter=upcoming&tz=UTC`).expect(200)).body as TaskListResponse;
    assert.deepEqual(upcomingRes.tasks.map((t) => t.id), [tUpcoming.id]);

    // List for company returns the 2 company-linked tasks.
    const companyTasks = (await f.bda.call('get', `/projects/${f.p1.id}/leads/${lead.id}/tasks`).expect(200)).body as TaskItem[];
    assert.deepEqual(companyTasks.map((t) => t.id), [tOverdue.id, tUpcoming.id]);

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
    assert.deepEqual(afterDelete.map((t) => t.id), [tOverdue.id]);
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

    // 1. Overdue open task on active lead -> included.
    const t1 = (
      await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
        lead_id: activeLead.id,
        title: 'Follow up quote',
        due_at: '2026-12-14T09:00:00.000Z',
      }).expect(201)
    ).body as TaskItem;

    // 2. Overdue open standalone task (no lead) -> included.
    const t2 = (
      await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
        title: 'Clean pipeline notes',
        due_at: '2026-12-15T09:30:00.000Z',
      }).expect(201)
    ).body as TaskItem;

    // 3. Future task -> excluded.
    await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
      title: 'Next week review',
      due_at: '2026-12-20T09:00:00.000Z',
    }).expect(201);

    // 4. Completed overdue task -> excluded.
    const tDone = (
      await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
        title: 'Already done',
        due_at: '2026-12-13T09:00:00.000Z',
      }).expect(201)
    ).body as TaskItem;
    await f.bda.call('post', `/projects/${f.p1.id}/my-tasks/${tDone.id}/complete`, {}).expect(200);

    // 5. Overdue task on archived lead -> excluded.
    await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
      lead_id: archivedLead.id,
      title: 'Archived company task',
      due_at: '2026-12-12T09:00:00.000Z',
    }).expect(201);

    // 6. Overdue task for another user -> excluded.
    await f.sales.call('post', `/projects/${f.p1.id}/my-tasks`, {
      title: 'Sales overdue task',
      due_at: '2026-12-12T09:00:00.000Z',
    }).expect(201);

    // 7. Overdue task in another project -> excluded.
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

test('3. Tasks access control, validation, View as (403) and archived project (409)', async () => {
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    const leadP2 = f.seedLead(f.p2.id);

    // Cross-project lead_id -> 404.
    const crossLead = await f.admin('post', `/projects/${f.p1.id}/my-tasks`, {
      lead_id: leadP2.id,
      title: 'Wrong project lead',
    });
    assert.equal(crossLead.status, 404, crossLead.text);

    // Validation: empty title, > 160 chars, bad due_at -> 400.
    assert.equal((await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, { title: '   ' })).status, 400);
    assert.equal((await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, { title: 'a'.repeat(161) })).status, 400);
    assert.equal(
      (await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, { title: 'Bad date', due_at: 'tomorrow' })).status,
      400,
    );

    // Non-manager cannot assign task to someone else -> 403.
    const assignOther = await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, {
      title: 'Delegate',
      owner_id: f.sales.id,
    });
    assert.equal(assignOther.status, 403, assignOther.text);

    // Create task owned by BDA; Sales cannot edit/complete/delete it -> 403; Manager can -> 200.
    const bdaTask = (
      await f.bda.call('post', `/projects/${f.p1.id}/my-tasks`, { title: 'BDA own task' }).expect(201)
    ).body as TaskItem;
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
