import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp, getProject } from '../server/app';
import { hash } from '../server/database';
import {
  eligiblePeople,
  proposeAssign,
  saveAction,
  type AssignPlan,
} from '../server/assistant/actions';

const at = '2026-12-17T10:00:00.000Z';
const base = '/api/projects/1/assistant';
const single = { kind: 'bda' as const, company_ids: [1] };

function fixture(t: TestContext) {
  let now = Date.parse(at);
  const clock = () => now;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-actions-'));
  const { db, app } = createApp({ dataDir: dir, runJobs: false, clock });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const id of [1, 2]) {
    db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(
      id,
      'Project ' + id,
      at,
      at,
    );
  }
  const token = (id: number) => String(id).padStart(64, '0');
  for (const [i, [name, role]] of [
    ['Manager', 'admin'],
    ['Zee', 'researcher'],
    ['Amy', 'researcher'],
    ['Sam', 'sales'],
    ['Joy', 'sales'],
    ['Other', 'admin'],
    ['Outside', 'researcher'],
    ['Inactive', 'researcher'],
    ['Removed', 'researcher'],
  ].entries()) {
    const id = i + 1;
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at,active,removed_at)
      VALUES(?,?,?,?,'unused',1,?,?,?)`,
    ).run(id, name, name, role, at, id === 8 ? 0 : 1, id === 9 ? at : null);
    db.prepare(
      'INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,?,?)',
    ).run(hash(token(id)), id, 'csrf', Date.now() + 60000);
    db.prepare(
      "INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(?,?,'Manager',?)",
    ).run(id === 7 ? 2 : 1, id, at);
  }
  db.exec(
    'INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members WHERE account_id IN (2,4)',
  );
  const project = getProject(db, 1);
  function lead(id: number, stage = 'NEW', projectId = 1) {
    db.prepare(
      'INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at) VALUES(?,?,?,?,?,?)',
    ).run(id, projectId, 'Company ' + id, 'company' + id, at, at);
    if (stage !== 'NEW')
      db.prepare(
        `INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
      VALUES(?,?,'NEW',?,'Manager',?)`,
      ).run(projectId, id, stage, at);
  }
  function handoff(id: number, stage = 'REPLIED', given = at) {
    lead(id, stage);
    db.prepare(
      `INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at,updated_at)
      VALUES(1,?,'Note','NOTE','Manager',?,?)`,
    ).run(id, given, at);
  }
  const propose = (input: Parameters<typeof proposeAssign>[2]) =>
    proposeAssign(db, project, input, clock);
  function plan(input: Parameters<typeof proposeAssign>[2]): AssignPlan {
    const result = propose(input);
    assert.ok(!('error' in result), JSON.stringify(result));
    return result;
  }
  function save(assignment: AssignPlan, accountId = 1) {
    const threadId = randomUUID();
    db.prepare(
      `INSERT INTO assistant_threads(id,project_id,account_id,role,title,created_at,updated_at)
      VALUES(?,1,?,'admin','Question',?,?)`,
    ).run(threadId, accountId, at, at);
    const insert =
      db.prepare(`INSERT INTO assistant_messages(project_id,thread_id,author,content,skill,config_key,created_at)
      VALUES(1,?,?,'message','start-my-day','A',?)`);
    insert.run(threadId, 'person', at);
    const messageId = Number(insert.run(threadId, 'assistant', at).lastInsertRowid);
    const ids = { projectId: 1, threadId, messageId, accountId };
    db.transaction(() => saveAction(db, ids, assignment, clock))();
    const id = db
      .prepare(
        'SELECT id FROM assistant_actions WHERE project_id=1 AND account_id=? AND thread_id=? AND message_id=?',
      )
      .pluck()
      .get(accountId, threadId, messageId) as string;
    return { id, ids, thread: base + '/threads/' + threadId };
  }
  const headers = (id: number) => ({
    Cookie: 'innovista_session=' + token(id),
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': 'csrf',
  });
  const post = (id: string, verb = 'confirm', user = 1, pid = 1) =>
    request(app)
      .post('/api/projects/' + pid + '/assistant/actions/' + id + '/' + verb)
      .set(headers(user));
  const owners = () =>
    db.prepare('SELECT assigned_to FROM leads WHERE project_id=1 ORDER BY id').pluck().all();
  const salesOwners = () =>
    db
      .prepare('SELECT owner_id FROM sales_handoffs WHERE project_id=1 ORDER BY lead_id')
      .pluck()
      .all();
  return {
    db,
    app,
    lead,
    handoff,
    propose,
    plan,
    save,
    post,
    owners,
    salesOwners,
    headers,
    people: (kind: AssignPlan['kind']) => eligiblePeople(db, 1, kind),
    advance: (ms: number) => {
      now += ms;
    },
    saveAction: (ids: Parameters<typeof saveAction>[1], p: AssignPlan) =>
      saveAction(db, ids, p, clock),
  };
}

test('BDA proposals simulate open counts, break ties by name then id and use the inbound queue', (t) => {
  const f = fixture(t);
  f.lead(1, 'ASSIGNED');
  f.lead(2, 'ASSIGNED');
  for (let i = 3; i <= 55; i++) f.lead(i);
  f.db.exec(
    'UPDATE leads SET assigned_to=3 WHERE project_id=1 AND id=1; UPDATE leads SET came_to_us_at=created_at WHERE project_id=1 AND id=55',
  );
  assert.deepEqual(f.propose({ kind: 'bda', all_unassigned: true }), {
    error: 'This would change 53 companies; the limit is 50.',
  });
  f.db.exec('UPDATE leads SET archived_at=created_at WHERE project_id=1 AND id BETWEEN 50 AND 52');
  const batch = f.plan({ kind: 'bda', all_unassigned: true });
  assert.equal(batch.left_out, 0);
  assert.equal(batch.steps.length, 50);
  assert.deepEqual(
    batch.steps.slice(0, 4).map((s) => [s.lead_id, s.account_id]),
    [
      [55, 2],
      [3, 3],
      [4, 2],
      [5, 3],
    ],
  );
  const [{ expected, ...step }] = f.plan({ kind: 'bda', company_ids: [2], person: 'aMy' }).steps;
  assert.match(expected, /^[a-f0-9]{64}$/);
  assert.deepEqual(step, { lead_id: 2, lead_created_at: at, account_id: 3 });
  f.db.exec("UPDATE accounts SET name='Amy' WHERE id=2");
  assert.deepEqual(
    f.plan({ kind: 'bda', company_ids: [3, 4] }).steps.map((s) => s.account_id),
    [2, 2],
  );
  assert.deepEqual(f.owners().slice(0, 4), [3, null, null, null]);
});

test('Sales proposals follow waiting order, exclude closed and later, simulate loads and cap at 50', (t) => {
  const f = fixture(t);
  f.handoff(1, 'LOST');
  f.handoff(2, 'WON');
  for (let i = 3; i <= 55; i++) f.handoff(i);
  f.handoff(56, 'REPLIED', '2026-12-16T10:00:00.000Z');
  f.db.exec(
    "UPDATE sales_handoffs SET owner_id=5 WHERE project_id=1 AND lead_id=3; UPDATE sales_handoffs SET later_on='2026-12-18' WHERE project_id=1 AND lead_id=4",
  );
  assert.deepEqual(f.propose({ kind: 'sales', all_unassigned: true }), {
    error: 'This would change 52 companies; the limit is 50.',
  });
  f.db.exec('UPDATE leads SET archived_at=created_at WHERE project_id=1 AND id BETWEEN 50 AND 51');
  const batch = f.plan({ kind: 'sales', all_unassigned: true });
  assert.equal(batch.left_out, 0);
  assert.equal(batch.steps.length, 50);
  assert.equal(batch.steps[0].lead_id, 56);
  assert.deepEqual(
    batch.steps.slice(0, 4).map((s) => s.account_id),
    [4, 5, 4, 5],
  );
  for (const id of [1, 2, 3, 4])
    assert.ok('error' in f.propose({ kind: 'sales', company_ids: [id] }));
  assert.equal(f.salesOwners().filter(Boolean).length, 1);
});

test('invalid selections and absent or ambiguous people give nameless errors and no proposal', (t) => {
  const f = fixture(t);
  f.lead(1);
  f.lead(2, 'QUALIFIED');
  f.lead(3, 'NEW', 2);
  f.lead(4);
  f.db.exec(
    "UPDATE leads SET archived_at=created_at WHERE project_id=1 AND id=4; UPDATE accounts SET name='Amy' WHERE id=2",
  );
  for (const options of [
    {},
    { company_ids: [] },
    { company_ids: [1, 1] },
    { company_ids: [1], all_unassigned: true },
    { company_ids: [1, 2] },
    { company_ids: [3] },
    { company_ids: [4] },
    { company_ids: [1], person: 'Amy' },
    { company_ids: [1], person: 'Outside' },
    { company_ids: [1], person: 'Nobody' },
    { company_ids: [1], person: 'Sam' },
  ]) {
    const result = f.propose({ kind: 'bda', ...options });
    assert.ok('error' in result);
    assert.doesNotMatch(result.error, /Amy|Outside|Nobody|Sam|Company 1/);
  }
  assert.deepEqual(f.propose({ kind: 'sales', all_unassigned: true }), {
    error: 'No company is waiting to be assigned.',
  });
  f.db.exec('DELETE FROM project_members WHERE project_id=1');
  assert.ok('error' in f.propose(single));
});

test('saved proposals require 1 to 50 distinct companies and disappear with the project', (t) => {
  const f = fixture(t);
  f.lead(1);
  const plan = f.plan(single);
  const step = plan.steps[0];
  const oversized = Array.from({ length: 51 }, (_, i) => ({ ...step, lead_id: i + 1 }));
  for (const steps of [[], [step, step], oversized])
    assert.throws(() => f.save({ ...plan, steps }), /different companies/);
  f.save(plan);
  // Clear project records that the normal project deletion route removes first.
  f.db.prepare('DELETE FROM leads WHERE project_id=?').run(1);
  f.db.prepare('DELETE FROM project_members WHERE project_id=?').run(1);
  f.db.prepare('DELETE FROM projects WHERE id=?').run(1);
  assert.equal(
    f.db
      .prepare('SELECT COUNT(*) FROM assistant_actions WHERE project_id=1 AND account_id=1')
      .pluck()
      .get(),
    0,
  );
});

test('one waiting card per answer, private to its conversation and deleted with it', async (t) => {
  const f = fixture(t);
  f.lead(1);
  const plan = f.plan(single);
  const { id, ids, thread } = f.save(plan);
  assert.throws(() => f.saveAction(ids, plan));
  assert.throws(() => f.saveAction({ ...ids, accountId: 6, messageId: ids.messageId - 1 }, plan));
  const { body } = await request(f.app).get(thread).set(f.headers(1)).expect(200);
  assert.equal(body.messages[0].action, null);
  assert.deepEqual(body.messages[1].action, {
    id,
    expires_at: Date.parse(at) + 15 * 60_000,
    original: { thread: ids.threadId, before: ids.messageId },
    kind: 'bda',
    status: 'waiting',
    left_out: 0,
    groups: [
      { account_id: 3, name: 'Amy', open_count: 0, companies: [{ id: 1, name: 'Company 1' }] },
    ],
    choices: [
      { account_id: 3, name: 'Amy', open_count: 0 },
      { account_id: 2, name: 'Zee', open_count: 0 },
    ],
  });
  assert.deepEqual(f.owners(), [null]);
  await request(f.app).delete(thread).set(f.headers(1)).expect(200);
  assert.equal(
    f.db
      .prepare('SELECT COUNT(*) FROM assistant_actions WHERE project_id=1 AND account_id=1')
      .pluck()
      .get(),
    0,
  );
  await f.post(id).expect(404);
});

test('single override is durable, retries and Cancel return Done without more audit or notifications', async (t) => {
  const f = fixture(t);
  f.lead(1);
  const { id, thread } = f.save(f.plan(single));
  const { body } = await f.post(id).send({ account_id: 2 }).expect(200);
  assert.equal(body.action.status, 'done');
  assert.deepEqual(body.action.choices, []);
  assert.equal(body.action.groups[0].account_id, 2);
  assert.equal(body.action.undo_until, Date.parse(at) + 600000);
  f.advance(900000);
  delete body.action.undo_until;
  for (const retry of [
    f.post(id).send({ account_id: 3 }),
    f.post(id).send({ invalid: true }),
    f.post(id, 'cancel'),
  ]) {
    assert.deepEqual((await retry.expect(200)).body, body);
  }
  assert.deepEqual(
    (await request(f.app).get(thread).set(f.headers(1)).expect(200)).body.messages[1].action,
    body.action,
  );
  assert.deepEqual(f.owners(), [2]);
  assert.equal(
    f.db
      .prepare("SELECT COUNT(*) FROM audit_events WHERE project_id=1 AND action='leads.assigned'")
      .pluck()
      .get(),
    1,
  );
  assert.equal(
    f.db
      .prepare("SELECT COUNT(*) FROM notifications WHERE project_id=1 AND kind='assignment'")
      .pluck()
      .get(),
    1,
  );
});

test('two Managers proposing the same company cannot overwrite the first assignment', async (t) => {
  const f = fixture(t);
  f.lead(1);
  const first = f.save(f.plan(single));
  const second = f.save(f.plan({ ...single, person: 'Zee' }), 6);
  await f.post(first.id).expect(200);
  await f.post(second.id, 'confirm', 6).expect(409);
  assert.deepEqual(f.owners(), [3]);
});

test('Cancel blocks Confirm and expiry starts at exactly fifteen minutes', async (t) => {
  const f = fixture(t);
  f.lead(1);
  const cancelled = f.save(f.plan(single));
  const expiring = f.save(f.plan(single));
  assert.equal((await f.post(cancelled.id, 'cancel').expect(200)).body.action.status, 'cancelled');
  await f.post(cancelled.id).expect(409);
  const read = async () =>
    (await request(f.app).get(expiring.thread).set(f.headers(1)).expect(200)).body.messages[1]
      .action;
  f.advance(899999);
  const waiting = await read();
  assert.equal(waiting.status, 'waiting');
  assert.equal(typeof waiting.expires_at, 'number');
  assert.deepEqual(waiting.original, { thread: expiring.ids.threadId, before: expiring.ids.messageId });
  f.advance(1);
  assert.equal((await read()).status, 'expired');
  assert.deepEqual((await read()).choices, []);
  await f.post(expiring.id).send({ account_id: 1 }).expect(409);
  assert.deepEqual(f.owners(), [null]);
});

test('Confirm and Cancel enforce Manager, session, View as, project, thread owner and archive guards', async (t) => {
  const f = fixture(t);
  f.lead(1);
  const { id } = f.save(f.plan(single));
  for (const verb of ['confirm', 'cancel']) {
    for (const user of [2, 4]) await f.post(id, verb, user).expect(403);
    await f.post(id, verb, 6).expect(404);
    await f.post(id, verb, 1, 2).expect(404);
    await f.post(id, verb).set('X-CSRF-Token', 'wrong').expect(403);
    await f.post(id, verb).set('Origin', 'https://other.example').expect(403);
    f.db.exec('UPDATE sessions SET view_as_account_id=2 WHERE account_id=1');
    await f.post(id, verb).expect(403);
    f.db.exec(
      'UPDATE sessions SET view_as_account_id=NULL WHERE account_id=1; UPDATE projects SET archived_at=created_at WHERE id=1',
    );
    await f.post(id, verb).expect(409);
    f.db.exec('UPDATE projects SET archived_at=NULL WHERE id=1');
  }
  f.db.exec("UPDATE accounts SET role='researcher' WHERE id=1");
  await f.post(id).expect(403);
  f.db.exec(
    "UPDATE accounts SET role='admin' WHERE id=1; UPDATE sessions SET expires_at=0 WHERE account_id=1",
  );
  await f.post(id).expect(401);
  assert.deepEqual(f.owners(), [null]);
});

test('overrides reject Managers, Sales, outsiders, inactive and removed accounts and unrelated fields', async (t) => {
  const f = fixture(t);
  f.lead(1);
  const { id } = f.save(f.plan(single));
  assert.deepEqual(
    f.people('bda').map((p) => p.account_id),
    [3, 2],
  );
  assert.deepEqual(
    f.people('sales').map((p) => p.account_id),
    [5, 4],
  );
  for (const account_id of [1, 4, 7, 8, 9, null, '2'])
    await f.post(id).send({ account_id }).expect(400);
  await f.post(id).send({ lead_id: 2 }).expect(400);
  f.db.exec('DELETE FROM project_members WHERE project_id=1 AND account_id=3');
  await f.post(id).expect(409);
  assert.deepEqual(f.owners(), [null]);
});

test('BDA batch refuses overrides and returns 409 when every company is stale', async (t) => {
  const f = fixture(t);
  f.lead(1);
  f.lead(2);
  const { id, thread } = f.save(f.plan({ kind: 'bda', all_unassigned: true }));
  const { body } = await request(f.app).get(thread).set(f.headers(1)).expect(200);
  assert.deepEqual(body.messages[1].action.choices, []);
  await f.post(id).send({ account_id: 2 }).expect(400);
  f.db.exec('UPDATE leads SET revision=revision+1 WHERE project_id=1 AND id=1');
  f.db.exec("UPDATE leads SET created_at='other' WHERE project_id=1 AND id=2");
  await f.post(id).expect(409);
  f.db.exec(
    'UPDATE leads SET created_at=updated_at,archived_at=updated_at WHERE project_id=1 AND id=2',
  );
  await f.post(id).expect(409);
  f.db.exec(`UPDATE leads SET archived_at=NULL WHERE project_id=1 AND id=2;
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
    VALUES(1,2,'NEW','QUALIFIED','Manager',datetime('now'))`);
  await f.post(id).expect(409);
  assert.deepEqual(f.owners(), [null, null]);
});

test('BDA Confirm skips edits, assignment cycles and lost membership and saves only applied rows for Undo', async (t) => {
  const f = fixture(t);
  for (let id = 1; id <= 5; id++) f.lead(id);
  const { id, thread } = f.save(f.plan({ kind: 'bda', company_ids: [1, 2, 3, 4, 5] }));
  f.db.exec(`
    UPDATE leads SET revision=revision+1 WHERE project_id=1 AND id=1;
    DELETE FROM project_members WHERE project_id=1 AND account_id=2;
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
      VALUES(1,3,'NEW','ASSIGNED','Manager','${at}'),(1,3,'ASSIGNED','NEW','Manager','${at}');
  `);
  const { body } = await f.post(id).expect(200);
  assert.deepEqual(f.owners(), [null, null, null, null, 3]);
  const [amy, unavailable] = body.action.groups;
  assert.match(amy.companies[0].skip, /changed/);
  assert.match(amy.companies[1].skip, /changed/);
  assert.equal(amy.companies[2].skip, undefined);
  assert.match(unavailable.companies[0].skip, /person/);
  assert.match(unavailable.companies[1].skip, /person/);
  assert.deepEqual((await f.post(id).expect(200)).body, body);
  assert.deepEqual(
    (await request(f.app).get(thread).set(f.headers(1)).expect(200)).body.messages[1].action,
    body.action,
  );
  f.db.exec('UPDATE leads SET assigned_to=3 WHERE project_id=1 AND id=1');
  await f.post(id, 'undo').send({}).expect(200);
  assert.deepEqual(f.owners(), [3, null, null, null, null]);
});

test('Confirm applies the proposed BDA groups even when open counts change', async (t) => {
  const f = fixture(t);
  f.lead(1);
  f.lead(2);
  const { id } = f.save(f.plan({ kind: 'bda', all_unassigned: true }));
  f.lead(3, 'ASSIGNED');
  f.db.exec('UPDATE leads SET assigned_to=3 WHERE project_id=1 AND id=3');
  await f.post(id).expect(200);
  assert.deepEqual(f.owners(), [3, 2, 3]);
});

test('Sales Confirm and Undo leave changed hand-offs, lead revisions, owners and stages alone', async (t) => {
  const f = fixture(t);
  for (let id = 1; id <= 6; id++) f.handoff(id);
  const plan = f.plan({ kind: 'sales', company_ids: [1, 2, 3, 4, 5, 6] });
  assert.match(plan.steps[1].expected, /^[a-f0-9]{64}$/);
  const { id } = f.save(plan);
  f.db.exec(`
    UPDATE sales_handoffs SET updated_at='changed' WHERE project_id=1 AND lead_id=2;
    UPDATE sales_handoffs SET owner_id=4 WHERE project_id=1 AND lead_id=3;
    UPDATE leads SET revision=revision+1 WHERE project_id=1 AND id=4;
    UPDATE leads SET assigned_to=2 WHERE project_id=1 AND id=5;
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
      VALUES(1,6,'REPLIED','PROPOSAL','Manager','${at}');
  `);
  const { body } = await f.post(id).expect(200);
  assert.deepEqual((await f.post(id).expect(200)).body, body);
  assert.deepEqual(f.salesOwners(), [5, null, 4, null, null, null]);
  for (const group of body.action.groups)
    for (const company of group.companies) assert.equal(!!company.skip, company.id !== 1);
  assert.equal(
    f.db
      .prepare(
        "SELECT COUNT(*) FROM audit_events WHERE project_id=1 AND action='sales.owner_changed'",
      )
      .pluck()
      .get(),
    1,
  );
  await f.post(id, 'undo').send({}).expect(200);
  assert.deepEqual(f.salesOwners(), [null, null, 4, null, null, null]);
  assert.deepEqual(f.owners(), [null, null, null, null, 2, null]);
});

test('a first name finds one person, a full name wins and a shared first name is refused', (t) => {
  const f = fixture(t);
  f.lead(1);
  f.db.exec(
    "UPDATE accounts SET name='Bea Stone' WHERE id=2; UPDATE accounts SET name='Amy' WHERE id=3",
  );
  const chosen = (person: string) => {
    const result = f.propose({ kind: 'bda', company_ids: [1], all_unassigned: false, person });
    return 'error' in result ? null : result.steps[0].account_id;
  };
  assert.equal(chosen('bea'), 2);
  assert.equal(chosen('Be'), null);
  assert.equal(chosen('   '), null);
  f.db.exec("UPDATE accounts SET name='Amy Bea' WHERE id=3");
  assert.equal(chosen('Bea'), null);
  f.db.exec("UPDATE accounts SET name='Bea' WHERE id=3");
  assert.equal(chosen('Bea'), 3);
});

test('people with the same name carry their number on every card, open or done', async (t) => {
  const f = fixture(t);
  f.lead(1);
  f.lead(2);
  f.db.exec("UPDATE accounts SET name='Amy' WHERE id IN (2,3)");
  const saved = f.save(f.plan({ kind: 'bda', company_ids: [1], person: undefined }));
  const read = await request(f.app).get(saved.thread).set(f.headers(1)).expect(200);
  const { choices, groups } = read.body.messages[1].action;
  assert.deepEqual(
    choices.map((p: { name: string }) => p.name),
    ['Amy #2', 'Amy #3'],
  );
  assert.equal(groups[0].name, 'Amy #2');
  const done = await f.post(saved.id).expect(200);
  assert.equal(done.body.action.groups[0].name, 'Amy #2');
});

test('Undo releases BDA and Sales assignments and restores only newly advanced stages', async (t) => {
  const f = fixture(t);
  f.lead(1);
  f.lead(2, 'ASSIGNED');
  f.handoff(3);
  const a = f.save(f.plan({ kind: 'bda', company_ids: [1, 2] }));
  await f.post(a.id).send({}).expect(200);
  assert.ok(f.owners()[0]);
  await f.post(a.id, 'undo').send({}).expect(200);
  assert.deepEqual(f.owners(), [null, null, null]);
  assert.deepEqual(
    f.db
      .prepare(
        'SELECT lead_id,to_status FROM lead_status_events WHERE project_id=1 ORDER BY id DESC LIMIT 1',
      )
      .get(),
    { lead_id: 1, to_status: 'NEW' },
  );
  const b = f.save(f.plan({ kind: 'sales', company_ids: [3] }));
  await f.post(b.id).send({}).expect(200);
  assert.ok(f.salesOwners()[0]);
  await f.post(b.id, 'undo').send({}).expect(200);
  assert.deepEqual(f.salesOwners(), [null]);
  assert.equal(
    f.db
      .prepare('SELECT taken_at FROM sales_handoffs WHERE project_id=1 AND lead_id=3')
      .pluck()
      .get(),
    null,
  );
});
