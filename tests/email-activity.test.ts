import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import request from 'supertest';
import { hash } from '../server/database';
import { trackMessage } from '../server/email-tracking';
import { fixture } from './unavailable-fixture';

const day = 86_400_000;
const hour = 3_600_000;
const start = Date.parse('2026-12-28T21:00:00Z');
const report = '/api/projects/1/reports/email-activity';
const cookie = (id: number) => 'innovista_session=' + String(id).repeat(64);

async function setup(t: TestContext) {
  const time = { now: start };
  const { app, db, lead, post } = fixture(t, { clock: () => time.now });
  db.exec("INSERT OR REPLACE INTO settings(key,value) VALUES('workspace_time_zone','Asia/Dubai')");
  for (const id of [2, 3, 4]) {
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
      VALUES(?,?,?,?,'unused',1,?)`,
    ).run(
      id,
      'staff' + id,
      'Staff ' + id,
      id === 3 ? 'sales' : 'researcher',
      new Date().toISOString(),
    );
    db.prepare(
      "INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,'csrf',?)",
    ).run(hash(String(id).repeat(64)), id, Date.now() + hour);
    if (id !== 4)
      db.prepare(
        "INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(1,?,'QA',?)",
      ).run(id, new Date().toISOString());
  }
  const company = await lead({ name: 'Pump Works', contact_email: 'new@example.org' });
  db.prepare('UPDATE leads SET assigned_to=2 WHERE project_id=1 AND id=?').run(company);
  function message(leadId = company, projectId = 1) {
    const messageId = Number(
      db
        .prepare(
          `INSERT INTO email_messages
      (project_id,lead_id,to_email,subject,body,status,created_by,created_at)
      VALUES(?,?,'buyer@example.org','Parts','Body','SENT','Tester',?)`,
        )
        .run(projectId, leadId, new Date(start - 40 * day).toISOString()).lastInsertRowid,
    );
    const tracked = trackMessage(db, {
      projectId,
      leadId,
      messageId,
      publicOrigin: 'https://imt.example.org',
      nowMs: start - 40 * day,
      html: '<a href="https://example.org/a">A</a><a href="https://example.org/b">B</a>',
    });
    const [first, second] = tracked.html.match(/\/e\/c\/[a-f0-9]+/g)!;
    const pixel = tracked.html.match(/\/e\/o\/[a-f0-9]+\.gif/)![0];
    return {
      messageId,
      click: (other = false) =>
        request(app)
          .get(other ? second : first)
          .expect(302)
          .expect('Location', other ? 'https://example.org/b' : 'https://example.org/a'),
      open: () => request(app).get(pixel).expect(200).expect('Content-Type', 'image/gif'),
    };
  }
  const tasks = () =>
    db.prepare('SELECT * FROM tasks WHERE project_id=1 AND done_at IS NULL').all() as Array<{
      id: number;
      lead_id: number;
      owner_id: number;
      title: string;
      due_at: string;
      updated_at: string;
    }>;
  const alerts = () =>
    db
      .prepare("SELECT account_id FROM notifications WHERE project_id=1 AND kind='email'")
      .pluck()
      .all();
  const history = (id: number) =>
    db.prepare('SELECT owner_id,done_at FROM tasks WHERE project_id=1 AND id=?').get(id) as
      | { owner_id: number; done_at: string | null }
      | undefined;
  async function openReminder() {
    const mail = message();
    await mail.open();
    time.now += hour;
    await mail.open();
    await wait(15);
    const [task] = tasks();
    assert.equal(task.title, 'Opened your email twice: follow up');
    return { mail, task };
  }
  const get = (query = '', id = 1) =>
    request(app)
      .get(report + query)
      .set('Cookie', cookie(id));
  return { app, db, time, company, message, tasks, alerts, history, openReminder, get, lead, post };
}

test('activity is project scoped, paged, filtered by matching event and excludes scanner clicks', async (t) => {
  const f = await setup(t);
  await request(f.app).get(report).expect(401);
  await f.get('', 3).expect(403);
  await f.get('', 4).expect(404);
  await f.get('?days=14').expect(400);
  await f.get('?page=0').expect(400);
  await f.get('?activity=automatic').expect(400);
  const older = f.message();
  const recent = f.message();
  const scanner = f.message();
  f.time.now -= 10 * day;
  await older.open();
  await recent.click();
  f.time.now = start;
  await recent.open();
  await scanner.click();
  await scanner.click(true);
  await f.message(await f.lead({ name: 'Other Works' }, 2), 2).open();
  const result = await f.get('', 2).expect(200).expect('Cache-Control', 'no-store');
  assert.deepEqual(result.body.rows, [
    {
      message_id: recent.messageId,
      lead_id: f.company,
      company: 'Pump Works',
      owner: 'Staff 2',
      to_email: 'buyer@example.org',
      subject: 'Parts',
      clicks: 1,
      opens: 1,
      last_activity_ms: start,
    },
  ]);
  assert.deepEqual((await f.get('?activity=clicked&days=7')).body.rows, []);
  const clicked = (await f.get('?activity=clicked&days=30').expect(200)).body.rows;
  assert.equal(clicked.length, 1);
  assert.equal(clicked[0].last_activity_ms, start - 10 * day);
  const opened = (await f.get('?activity=opened&days=30').expect(200)).body.rows;
  assert.deepEqual(
    opened.map((r: { message_id: number }) => r.message_id),
    [recent.messageId, older.messageId],
  );
  for (let i = 0; i < 25; i++) await f.message().open();
  const page = (await f.get().expect(200)).body;
  assert.equal(page.rows.length, 25);
  assert.equal(page.has_more, true);
  assert.deepEqual((await f.get('?page=2').expect(200)).body, result.body);
});

test('View as checks the displayed role and live membership before returning recipients', async (t) => {
  const f = await setup(t);
  await f.message().open();
  const view = f.db.prepare('UPDATE sessions SET view_as_account_id=? WHERE account_id=1');
  view.run(3);
  await f.get().expect(403);
  view.run(4);
  await f.get().expect(404);
  view.run(2);
  assert.equal((await f.get().expect(200)).body.rows.length, 1);
  f.db.exec('DELETE FROM project_members WHERE project_id=1 AND account_id=2');
  await f.get().expect(404);
});

test('a click updates one company task, notifies once and blocks an open task', async (t) => {
  const f = await setup(t);
  const a = f.message(),
    b = f.message();
  await a.click();
  f.time.now += 5000;
  await b.click();
  await wait(2100);
  assert.equal(f.tasks().length, 1);
  const [task] = f.tasks();
  assert.equal(task.lead_id, f.company);
  assert.equal(task.owner_id, 2);
  assert.equal(task.title, 'Clicked your email: call today');
  assert.equal(task.updated_at, new Date(f.time.now).toISOString());
  assert.equal(task.due_at, '2026-12-29T19:59:59.000Z');
  assert.deepEqual(f.alerts(), [2]);
  await a.open();
  f.time.now += hour;
  await a.open();
  await wait(15);
  assert.deepEqual(f.tasks(), [task]);
  await f.post('my-tasks/' + task.id + '/complete').expect(200);
  await a.click();
  await wait(2100);
  assert.equal(f.tasks().length, 1);
  assert.notEqual(f.tasks()[0].id, task.id);
  assert.deepEqual(f.alerts(), [2, 2]);
  await f.post('my-tasks/' + task.id + '/reopen').expect(409);
});

test('a repeat click updates the deadline and preserves a Manager’s reassignment and edits', async (t) => {
  const f = await setup(t);
  const mail = f.message();
  await mail.click();
  await wait(2100);
  const [task] = f.tasks();
  await request(f.app)
    .patch('/api/projects/1/my-tasks/' + task.id)
    .set({ Cookie: cookie(1), 'X-Requested-With': 'Innovista', 'X-CSRF-Token': 'csrf' })
    .send({ owner_id: 3, title: 'Call after lunch' })
    .expect(200);
  f.time.now += day;
  await mail.click();
  await wait(2100);
  assert.equal(f.tasks().length, 1);
  const [updated] = f.tasks();
  assert.equal(updated.id, task.id);
  assert.equal(updated.owner_id, 3);
  assert.equal(updated.title, 'Call after lunch');
  assert.equal(updated.due_at, '2026-12-30T19:59:59.000Z');
  assert.deepEqual(f.alerts(), [2]);
});

for (const [reason, change] of [
  ['inactive', 'UPDATE accounts SET active=0 WHERE id=2'],
  ['removed', "UPDATE accounts SET removed_at='2026-12-28T23:00:00Z' WHERE id=2"],
  ['off the project', 'DELETE FROM project_members WHERE project_id=1 AND account_id=2'],
]) {
  test(`an open reminder with an assignee who is ${reason} is closed and replaced`, async (t) => {
    const f = await setup(t);
    const { mail, task } = await f.openReminder();
    f.db.exec(change);
    f.db.prepare('UPDATE leads SET assigned_to=1 WHERE project_id=1 AND id=?').run(f.company);
    f.time.now += day;
    await mail.open();
    await wait(15);
    assert.deepEqual(f.history(task.id), { owner_id: 2, done_at: new Date(f.time.now).toISOString() });
    assert.equal(f.tasks().length, 1);
    const [replacement] = f.tasks();
    assert.notEqual(replacement.id, task.id);
    assert.equal(replacement.owner_id, 1);
    assert.equal(replacement.due_at, '2026-12-31T19:59:59.000Z');
    assert.deepEqual(f.alerts(), [2, 1]);
  });
}

test('an inaccessible click task cannot block a repeat open from alerting Managers', async (t) => {
  const f = await setup(t);
  const mail = f.message();
  await mail.click();
  await wait(2100);
  const [task] = f.tasks();
  f.db.exec('DELETE FROM project_members WHERE project_id=1 AND account_id=2');
  await mail.open();
  f.time.now += hour;
  await mail.open();
  await mail.open();
  await wait(15);
  assert.deepEqual(f.tasks(), []);
  assert.deepEqual(f.history(task.id), { owner_id: 2, done_at: new Date(f.time.now).toISOString() });
  assert.deepEqual(f.alerts(), [2, 1]);
});

test('after release, repeat opens alert Managers and preserve the existing reminder', async (t) => {
  const f = await setup(t);
  const { mail, task } = await f.openReminder();
  f.db.prepare('UPDATE leads SET assigned_to=NULL WHERE project_id=1 AND id=?').run(f.company);
  f.time.now += day;
  await mail.open();
  await mail.open();
  await wait(15);
  assert.deepEqual(f.tasks(), [task]);
  assert.deepEqual(f.alerts(), [2, 1]);
});

test('after release, a repeat click alerts Managers and updates the original assignee’s deadline', async (t) => {
  const f = await setup(t);
  const mail = f.message();
  await mail.click();
  await wait(2100);
  const [task] = f.tasks();
  f.db.prepare('UPDATE leads SET assigned_to=NULL WHERE project_id=1 AND id=?').run(f.company);
  f.time.now += day;
  await mail.click();
  await wait(2100);
  assert.deepEqual(f.tasks(), [
    { ...task, due_at: '2026-12-30T19:59:59.000Z', updated_at: new Date(f.time.now).toISOString() },
  ]);
  assert.deepEqual(f.alerts(), [2, 1]);
});

test('a click replaces the company’s open reminder and leaves manual tasks alone', async (t) => {
  const f = await setup(t);
  const { task } = await f.openReminder();
  const manual = await f.post('my-tasks', { lead_id: f.company, title: task.title }).expect(201);
  f.time.now += hour;
  await f.message().click();
  await wait(2100);
  assert.deepEqual(f.history(task.id), { owner_id: 2, done_at: new Date(f.time.now).toISOString() });
  const tasks = f.tasks();
  assert.equal(tasks.length, 2);
  assert.ok(tasks.some((row) => row.id === manual.body.id));
  assert.ok(tasks.some((row) => row.title === 'Clicked your email: call today'));
  assert.deepEqual(f.alerts(), [2, 2]);
  await f.post('my-tasks/' + task.id + '/reopen').expect(409);
});

test('merging companies keeps the click task and closes the other open reminder', async (t) => {
  const f = await setup(t);
  const { task } = await f.openReminder();
  const other = await f.lead({ name: 'Other Works' });
  f.db.prepare('UPDATE leads SET assigned_to=2 WHERE project_id=1 AND id=?').run(other);
  await f.message(other).click();
  await wait(2100);
  assert.equal(f.tasks().length, 2);
  await f.post('duplicates/merge', {
    keep_id: f.company, drop_id: other, confirm: true, field_choices: {},
  }).expect(200);
  assert.equal(f.tasks().length, 1);
  const [remaining] = f.tasks();
  assert.equal(remaining.lead_id, f.company);
  assert.equal(remaining.title, 'Clicked your email: call today');
  assert.notEqual(remaining.id, task.id);
});

test('a merge keeps an accessible open reminder ahead of an inaccessible click task', async (t) => {
  const f = await setup(t);
  const { task } = await f.openReminder();
  const other = await f.lead({ name: 'Other Works' });
  f.db.prepare('UPDATE leads SET assigned_to=1 WHERE project_id=1 AND id=?').run(other);
  await f.message(other).click();
  await wait(2100);
  const click = f.tasks().find((row) => row.lead_id === other);
  assert.ok(click);
  await request(f.app)
    .patch('/api/projects/1/my-tasks/' + click.id)
    .set({ Cookie: cookie(1), 'X-Requested-With': 'Innovista', 'X-CSRF-Token': 'csrf' })
    .send({ owner_id: 3 })
    .expect(200);
  f.db.exec('DELETE FROM project_members WHERE project_id=1 AND account_id=3');
  await f
    .post('duplicates/merge', {
      keep_id: other,
      drop_id: f.company,
      confirm: true,
      field_choices: {},
    })
    .expect(200);
  assert.deepEqual(f.tasks(), [{ ...task, lead_id: other }]);
  assert.equal(f.history(click.id)?.owner_id, 3);
  assert.ok(f.history(click.id)?.done_at);
});

test('a click awaiting scanner detection follows a merge to the surviving company', async (t) => {
  const f = await setup(t);
  const other = await f.lead({ name: 'Other Works' });
  await f.message(other).click();
  await f
    .post('duplicates/merge', {
      keep_id: f.company,
      drop_id: other,
      confirm: true,
      field_choices: {},
    })
    .expect(200);
  await wait(2100);
  assert.equal(f.tasks().length, 1);
  const [task] = f.tasks();
  assert.equal(task.lead_id, f.company);
  assert.equal(task.owner_id, 2);
  assert.equal(task.title, 'Clicked your email: call today');
  assert.deepEqual(f.alerts(), [2]);
});

test('a sweep never creates a click task, even for its initially human-looking first link', async (t) => {
  const f = await setup(t);
  const a = f.message();
  await a.click();
  f.time.now += 1000;
  await a.click(true);
  await wait(2100);
  assert.deepEqual(f.tasks(), []);
  assert.deepEqual(f.alerts(), []);
});

test('repeat open needs one hour from the first open of that email and is deduplicated', async (t) => {
  const f = await setup(t);
  const a = f.message(),
    b = f.message();
  await a.open();
  f.time.now += hour - 1;
  await a.open();
  f.time.now++;
  await b.open();
  await wait(15);
  assert.deepEqual(f.tasks(), []);
  await a.open();
  await wait(15);
  assert.equal(f.tasks().length, 1);
  const [task] = f.tasks();
  assert.equal(task.title, 'Opened your email twice: follow up');
  assert.equal(task.due_at, '2026-12-30T19:59:59.000Z');
  await request(f.app)
    .patch('/api/projects/1/my-tasks/' + task.id)
    .set({ Cookie: cookie(2), 'X-Requested-With': 'Innovista', 'X-CSRF-Token': 'csrf' })
    .send({ title: 'Check in after lunch' })
    .expect(200);
  f.time.now += day;
  await b.open();
  await wait(15);
  assert.equal(f.tasks().length, 1);
  assert.equal(f.tasks()[0].id, task.id);
  assert.equal(f.tasks()[0].title, 'Check in after lunch');
  assert.equal(f.tasks()[0].due_at, task.due_at);
  assert.deepEqual(f.alerts(), [2]);
});

test('replies, opt-outs, bounces and suppressed recipients stop follow-up', async (t) => {
  const f = await setup(t);
  const ids = [
    f.company,
    await f.lead({ name: 'Valve Works' }),
    await f.lead({ name: 'Motor Works' }),
  ];
  const messages = ids.map((id) => f.message(id));
  for (const [i, status] of ['REPLIED', 'UNSUBSCRIBED', 'BOUNCED'].entries()) {
    f.db
      .prepare('UPDATE leads SET outreach_status=?,assigned_to=2 WHERE project_id=1 AND id=?')
      .run(status, ids[i]);
    await messages[i].open();
    await messages[i].click();
  }
  f.time.now += hour;
  for (const message of messages) await message.open();
  await wait(2100);
  assert.deepEqual(f.tasks(), []);
  assert.deepEqual(f.alerts(), []);
  f.db
    .prepare("UPDATE leads SET outreach_status='CONTACTED' WHERE project_id=1 AND id=?")
    .run(f.company);
  f.db
    .prepare(
      "INSERT INTO email_suppressions(recipient,reason,created_at) VALUES('buyer@example.org','Stop',?)",
    )
    .run(new Date().toISOString());
  await messages[0].open();
  await wait(15);
  assert.deepEqual(f.tasks(), []);
  assert.deepEqual(f.alerts(), []);
});

test('without an eligible owner only Managers receive an internal alert', async (t) => {
  const f = await setup(t);
  f.db.prepare('UPDATE leads SET assigned_to=NULL WHERE project_id=1 AND id=?').run(f.company);
  const a = f.message();
  await a.click();
  await a.click();
  await wait(2100);
  assert.deepEqual(f.tasks(), []);
  assert.deepEqual(f.alerts(), [1]);
});

test('failed task writes leave the GIF, redirect and counts intact and log no database detail', async (t) => {
  const f = await setup(t);
  const a = f.message();
  const logs: string[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => logs.push(args.join(' ')));
  f.db.exec(`CREATE TRIGGER fail_activity BEFORE INSERT ON tasks
    BEGIN SELECT RAISE(ABORT,'private failure detail'); END`);
  await a.open();
  f.time.now += hour;
  await a.open();
  await a.click();
  await wait(2100);
  assert.deepEqual(f.tasks(), []);
  assert.deepEqual(f.alerts(), []);
  assert.equal(logs.filter((line) => line.includes('follow-up')).length, 2);
  assert.doesNotMatch(logs.join(' '), /private failure detail|@/);
  const [row] = (await f.get().expect(200)).body.rows;
  assert.equal(row.opens, 2);
  assert.equal(row.clicks, 1);
});
