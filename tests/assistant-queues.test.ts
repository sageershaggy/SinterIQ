import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp, getProject } from '../server/app';
import { passwordHash } from '../server/auth';
import { readDayQueues } from '../server/assistant/queues';
import { readToday } from '../server/today';
import type { Stage } from '../shared/stages';
import type { User } from '../shared/types';

const at = '2026-12-17T10:00:00.000Z';
const yesterday = '2026-12-16T10:00:00.000Z';
const window = {
  now: Date.parse(at),
  dayStart: '2026-12-17T00:00:00.000Z',
  dayEnd: '2026-12-18T00:00:00.000Z',
  today: '2026-12-17',
};
const manager: User = { id: 1, username: 'manager', name: 'Manager', role: 'admin' };
const bda: User = { id: 2, username: 'first', name: 'First', role: 'researcher' };
const other: User = { id: 3, username: 'second', name: 'Second', role: 'researcher' };
const sales: User = { id: 4, username: 'sales', name: 'Sales', role: 'sales' };
const colleague: User = { id: 5, username: 'colleague', name: 'Colleague', role: 'sales' };
const empty = { count: 0, first: null };

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-assistant-queues-'));
  const clock = () => window.now;
  const { db, app } = createApp({
    dataDir: dir,
    origin: 'https://queues.example.com',
    runJobs: false,
    clock,
    generate: async () => {
      throw new Error('Unexpected AI call');
    },
  });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const user of [manager, bda, other, sales, colleague]) {
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,created_at) VALUES(?,?,?,?,'',?)`,
    ).run(user.id, user.username, user.name, user.role, at);
  }
  for (const id of [1, 2]) {
    db.prepare(
      `INSERT INTO projects(id,name,trained_revision,active_version,created_at,updated_at)
       VALUES(?,?,1,1,?,?)`,
    ).run(id, 'Project ' + id, at, at);
    db.prepare(
      `INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at)
       SELECT ?,id,'Manager',? FROM accounts WHERE role <> 'admin'`,
    ).run(id, at);
  }
  function lead(
    name: string,
    stage: Stage,
    options: {
      project?: number;
      owner?: User;
      checked?: boolean;
      brand?: boolean;
      archived?: boolean;
      assigned?: string | null;
      created?: string;
      inbound?: string;
    } = {},
  ) {
    const project = options.project ?? 1;
    const owner = stage === 'NEW' ? null : (options.owner ?? bda).id;
    const id = Number(
      db
        .prepare(
          `INSERT INTO leads(project_id,name,name_key,created_at,updated_at,assigned_to,assigned_at,
         archived_at,came_to_us_at,brand_id)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          project,
          name,
          name,
          options.created ?? at,
          at,
          owner,
          options.assigned === undefined ? at : options.assigned,
          options.archived ? at : null,
          options.inbound ?? null,
          options.brand ? 1 : null,
        ).lastInsertRowid,
    );
    if (stage !== 'NEW') {
      db.prepare(
        `INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
         VALUES(?,?,'NEW',?,'Manager',?)`,
      ).run(project, id, stage, at);
    }
    if (options.checked) {
      db.prepare(
        `UPDATE leads SET latest_run_id=id,training_version=1,qualified_revision=revision,
          status='QUALIFIED' WHERE project_id=? AND id=?`,
      ).run(project, id);
    }
    return id;
  }
  function handoff(id: number, owner?: User) {
    db.prepare(
      `INSERT INTO sales_handoffs(project_id,lead_id,note,source,owner_id,given_by,given_at)
       VALUES(1,?,'Interested','NOTE',?,'First',?)`,
    ).run(id, owner?.id ?? null, at);
  }
  const queues = (user: User) => readDayQueues(db, getProject(db, 1), user, window);
  const today = (user: User) => readToday(db, getProject(db, 1), user, { tz: 'UTC' }, clock);
  return { db, app, lead, handoff, queues, today };
}

test('an empty project returns zeros and only the requested role', (t) => {
  const { queues, lead } = fixture(t);
  lead('Elsewhere', 'NEW', { project: 2 });
  lead('Archived', 'NEW', { archived: true });
  const base = { companies: 0, inbox_waiting: 0 };
  assert.deepEqual(queues(manager), {
    ...base,
    manager: { waiting_for_sales: empty, no_person: empty, slowest_bda: null },
  });
  assert.deepEqual(queues(bda), {
    ...base,
    bda: {
      to_hand_over: empty,
      calls_due: 0,
      review_check: empty,
      first_email: empty,
      choose_brand: empty,
      to_check: empty,
    },
  });
  const noCall = { ...empty, at: null };
  assert.deepEqual(queues(sales), {
    ...base,
    sales: { overdue: noCall, later_today: noCall, take: empty, book: empty, offer: empty },
  });
});

test('60 assigned companies split into 55 finished checks and 5 to check beyond Today’s limit', (t) => {
  const { lead, queues, today } = fixture(t);
  for (let i = 1; i <= 60; i++) lead('Company ' + i, 'ASSIGNED', { checked: i <= 55 });
  lead('Other project', 'ASSIGNED', { project: 2 });
  lead('Archived', 'ASSIGNED', { archived: true });
  lead('Someone else', 'ASSIGNED', { owner: other });
  const day = today(bda);
  assert.equal(day.kind, 'bda');
  assert.equal(day.tasks.check.rows.length, 50);
  const q = queues(bda).bda!;
  assert.deepEqual(q.review_check, { count: 55, first: { lead_id: 1, name: 'Company 1' } });
  assert.deepEqual(q.to_check, { count: 5, first: { lead_id: 56, name: 'Company 56' } });
  assert.equal(q.review_check.count + q.to_check.count, day.waiting_check);
});

test('Manager sees inbound first and the oldest unfinished check falls back to creation time', (t) => {
  const { lead, queues, today } = fixture(t);
  lead('Found', 'NEW');
  const inbound = lead('Inbound', 'NEW', { inbound: at });
  lead('Finished', 'ASSIGNED', { checked: true, assigned: '2026-12-01' });
  lead('Waiting', 'ASSIGNED', { assigned: at });
  lead('Older', 'ASSIGNED', { owner: other, assigned: null, created: yesterday });
  lead('Recent', 'ASSIGNED', { owner: other });
  lead('Archived', 'ASSIGNED', { archived: true, assigned: '2026-12-01' });
  lead('Elsewhere', 'ASSIGNED', { project: 2, assigned: '2026-12-01' });
  const day = today(manager);
  assert.equal(day.kind, 'manager');
  const q = queues(manager);
  assert.equal(q.companies, 6);
  assert.deepEqual(q.manager!.no_person, {
    count: day.no_person.total,
    first: { lead_id: inbound, name: 'Inbound' },
  });
  assert.deepEqual(q.manager!.slowest_bda, {
    account_id: other.id,
    name: other.name,
    count: 2,
    oldest: yesterday,
  });
});

test('only current Qualified decisions without an earlier delivery enter either email queue', (t) => {
  const { lead, db, queues } = fixture(t);
  for (const brand of [true, false]) {
    const stale = lead('Stale ' + brand, 'QUALIFIED', { checked: true, brand });
    db.prepare('UPDATE leads SET revision=2 WHERE project_id=1 AND id=?').run(stale);
    const rejected = lead('Rejected ' + brand, 'QUALIFIED', { checked: true, brand });
    db.prepare("UPDATE leads SET status='NOT_A_TARGET' WHERE project_id=1 AND id=?").run(rejected);
  }
  for (const status of ['SENT', 'UNKNOWN', 'SENDING', 'FAILED', 'BLOCKED']) {
    const id = lead(status, 'QUALIFIED', { checked: true, brand: status !== 'BLOCKED' });
    db.prepare(
      `INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at)
       VALUES(?,1,?,'to@example.com',?,?)`,
    ).run(status, id, status, window.now);
  }
  const q = queues(bda).bda!;
  assert.equal(q.first_email.count, 1);
  assert.equal(q.first_email.first?.name, 'FAILED');
  assert.equal(q.choose_brand.count, 1);
  assert.equal(q.choose_brand.first?.name, 'BLOCKED');
  db.prepare('UPDATE projects SET revision=2 WHERE id=1').run();
  const stale = queues(bda).bda!;
  assert.deepEqual(stale.first_email, empty);
  assert.deepEqual(stale.choose_brand, empty);
});

test('BDA hand-offs and latest calls due agree with Today', (t) => {
  const { lead, db, handoff, queues, today } = fixture(t);
  const id = lead('Reply', 'REPLIED');
  const audit = lead('Audit', 'AUDIT_SENT');
  handoff(lead('Given', 'REPLIED'));
  lead('Other', 'REPLIED', { owner: other });
  const log = db.prepare(
    `INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at,next_action_at)
     VALUES(1,?,'CALLBACK','','First',?,?)`,
  );
  log.run(id, at, window.today);
  log.run(audit, at, '2026-12-16');
  log.run(audit, at, '2026-12-18');
  const q = queues(bda).bda!;
  const day = today(bda);
  assert.equal(day.kind, 'bda');
  assert.equal(q.to_hand_over.count, 2);
  assert.equal(q.to_hand_over.count, day.tasks.give_to_sales.total);
  assert.equal(q.calls_due, 1);
  assert.equal(q.calls_due, day.calls_due);
});

test('waiting counts equal each Inbox list including archived replies, scoped by owner and project', async (t) => {
  const { app, db, lead, queues } = fixture(t);
  function reply(id: number, project = 1) {
    db.prepare(
      `INSERT INTO incoming_messages(mailbox_project_id,account_key,uid_validity,uid,internet_message_id,
        references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
       VALUES(?,'inbox','1',?,?,'[]','from@example.com','','to@example.com','Reply','',?,?,?,?)`,
    ).run(project, id, String(id), at, project, id, at);
  }
  reply(lead('Mine', 'REPLIED'));
  reply(lead('Archived', 'REPLIED', { archived: true }));
  reply(lead('Other', 'REPLIED', { owner: other }));
  reply(lead('Elsewhere', 'REPLIED', { project: 2 }), 2);
  const password = 'Disposable-queues-2026';
  db.prepare('UPDATE accounts SET password_hash=?, password_set=1').run(
    await passwordHash(password),
  );
  for (const [user, expected] of [
    [bda, 2],
    [other, 1],
    [manager, 3],
  ] as const) {
    const agent = request.agent(app);
    await agent
      .post('/api/auth/login')
      .set('Host', 'queues.example.com')
      .set('X-Requested-With', 'Innovista')
      .send({ username: user.username, password })
      .expect(200);
    const res = await agent
      .get('/api/projects/1/inbox?filter=waiting')
      .set('Host', 'queues.example.com')
      .set('X-Requested-With', 'Innovista')
      .expect(200);
    const q = queues(user);
    assert.equal(q.companies, 2);
    assert.equal(q.inbox_waiting, expected);
    assert.equal(q.inbox_waiting, res.body.items.length);
  }
  assert.equal(queues(bda).bda!.to_hand_over.count, 1);
  assert.equal(queues(sales).inbox_waiting, 0);
});

test('Sales splits overdue and later calls by caller, and tab totals agree with Today', (t) => {
  const { db, lead, handoff, queues, today } = fixture(t);
  function call(name: string, time: string, caller = sales) {
    const id = lead(name, 'CALL_BOOKED');
    handoff(id, colleague);
    db.prepare(
      `INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,created_by_id,created_by,created_at)
       VALUES(1,?,?,'PHONE',?,?,'Sales',?)`,
    ).run(id, time, caller.id, sales.id, at);
    return id;
  }
  call('Earlier today', window.dayStart);
  const late = call('Yesterday', yesterday);
  call('Later', '2026-12-17T14:00:00.000Z');
  const due = call('Now', at);
  call('Tomorrow', window.dayEnd);
  call('Someone else', yesterday, colleague);
  handoff(lead('Available', 'REPLIED'));
  handoff(lead('Book', 'REPLIED'), sales);
  handoff(lead('Offer', 'PROPOSAL'), sales);
  handoff(lead('Archived', 'REPLIED', { archived: true }));
  const q = queues(sales).sales!;
  assert.deepEqual(q.overdue, {
    count: 2,
    first: { lead_id: late, name: 'Yesterday' },
    at: yesterday,
  });
  assert.deepEqual(q.later_today, { count: 2, first: { lead_id: due, name: 'Now' }, at });
  const day = today(sales);
  assert.equal(day.kind, 'sales');
  assert.equal(q.take.count, day.new_leads_count);
  assert.equal(q.book.count, day.to_schedule_count);
  assert.equal(q.offer.count, day.offers_waiting_count);
  assert.deepEqual([q.take.count, q.book.count, q.offer.count], [1, 1, 1]);
  assert.deepEqual(queues(manager).manager!.waiting_for_sales, q.take);
});
