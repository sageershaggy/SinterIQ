import { recordCompanyCheck } from '../server/record-company-check';
import { readyForMail } from './send-gate-fixture';
import { blankSignature } from '../shared/signature';
import { saveDesign } from '../server/signature';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { at, call, toolFixture } from './assistant-tool-fixture';

const subject = 'Seal kits';
const body = 'Would it help to discuss the new seal kits?';
const tool = 'propose_email_send';
async function setup(t: TestContext, enabled = true) {
  const f = toolFixture(t);
  const toggle = (on: boolean, user = 1) =>
    request(f.app)
      .put('/api/projects/1/assistant/tools')
      .set(f.headers(user))
      .send({ assistant_send_enabled: on });
  await request(f.app)
    .put('/api/projects/1/mailbox/email')
    .set(f.headers(1))
    .send({
      host: '8.8.8.8',
      port: 587,
      username: 'outreach@example.com',
      password: 'fake-password',
      from_email: 'outreach@example.com',
      from_name: 'Outreach Team',
      signature: 'Best',
      copy_to: 'copy@example.com',
    })
    .expect(200);
  f.db.exec("UPDATE leads SET brand_id=1,created_via='manual' WHERE project_id=1");
  if (enabled) await toggle(true).expect(200);
  readyForMail(f.db, 1, 1);
  readyForMail(f.db, 1, 2, 'two@example.org');
  const propose = async (user = 1, args = {}, text = 'Send an email to company 1') => {
    const res = await f.send(text, [[call(tool, { subject, body, ...args })]], user).expect(200);
    assert.doesNotMatch(
      JSON.stringify(f.inputs),
      /buyer@example|outreach@example|fake-password|PrivateBuyer/,
    );
    return res.body.message.action;
  };
  const status = () =>
    f.db.prepare('select status from scheduled_emails where project_id=1').pluck().all();
  return { ...f, toggle, propose, status };
}
test('a closed or erased recipient hides the email text on the card', async (t) => {
  const f = await setup(t);
  f.db.exec("UPDATE leads SET contact_email='two@example.org' WHERE project_id=1 AND id=2");
  const card = await f.propose(1, { company_ids: [1, 2] }, 'Send emails to companies 1 and 2');
  async function checkHidden() {
    const res = await request(f.app)
      .get('/api/projects/1/assistant/actions/' + card.id)
      .set(f.headers(1))
      .expect(200);
    const change = res.body.action.change;
    assert.equal(change.rows[0].mail.to, 'buyer@example.org');
    assert.equal(change.rows[1].mail.to, undefined);
    assert.equal(change.request.subject, '');
    assert.equal(change.request.body, '');
  }
  for (const email of ['replacement@example.org', '']) {
    f.db.prepare('UPDATE leads SET contact_email=? WHERE project_id=1 AND id=2').run(email);
    await checkHidden();
  }
  f.db.exec(`
    UPDATE leads SET contact_email='two@example.org' WHERE project_id=1 AND id=2;
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
    VALUES(1,2,'QUALIFIED','NOT_A_FIT','Manager','2026-12-21T10:01:00.000Z');
  `);
  await checkHidden();
});

test('erasing the contact scrubs a saved send card', async (t) => {
  const f = await setup(t);
  f.db.exec("UPDATE leads SET contact_email='two@example.org' WHERE project_id=1 AND id=2");
  const single = await f.propose(2);
  await f.settle(single.id, 2).expect(200);
  const bulk = await f.propose(1, { company_ids: [1, 2] }, 'Send emails to companies 1 and 2');
  const other = await f.propose(1, { company_ids: [2] }, 'Send an email to company 2');
  await request(f.app).delete('/api/projects/1/leads/1/contact').set(f.headers(1)).expect(200);
  const read = f.db.prepare(
    'SELECT status, plan_json FROM assistant_actions WHERE project_id=1 AND id=?',
  );
  for (const card of [single, bulk]) {
    const saved = read.get(card.id) as { status: string; plan_json: string };
    assert.equal(saved.status, 'cancelled');
    assert.ok(!saved.plan_json.includes(subject));
    assert.ok(!saved.plan_json.includes(body));
  }
  assert.deepEqual(f.status(), ['CANCELLED']);
  await f.settle(bulk.id, 1).expect(409);
  const untouched = read.get(other.id) as { status: string; plan_json: string };
  assert.equal(untouched.status, 'waiting');
  assert.equal(JSON.parse(untouched.plan_json).request.body, body);
});

test('switch off hides the tool and blocks confirm', async (t) => {
  const f = await setup(t, false);
  assert.equal(await f.propose(), null);
  assert.equal(
    f.inputs[0].tools.some((x) => x.name === tool),
    false,
  );
  await f.toggle(true, 2).expect(403);
  await f.toggle(true).expect(200);
  const card = await f.propose();
  assert.ok(f.inputs[0].tools.some((x) => x.name === tool));
  await f.toggle(false).expect(200);
  const result = await f.settle(card.id, 1).expect(403);
  assert.equal(result.body.error, 'Sending from Ask IMT is switched off for this project.');
  assert.deepEqual(f.status(), []);
});
test('opted-out recipient is refused at confirm', async (t) => {
  const f = await setup(t);
  const card = await f.propose();
  f.db
    .prepare(
      "INSERT INTO email_suppressions(recipient,reason,created_at,source) VALUES ('buyer@example.org','Opted out',?,'link')",
    )
    .run(at);
  await f.settle(card.id, 1).expect(409);
  assert.deepEqual(f.status(), []);
});
test('send time is at least ten minutes after confirm', async (t) => {
  const f = await setup(t);
  const card = await f.propose(2);
  for (const s of ['buyer@example.org', 'outreach@example.com', 'Innovista Digital', subject, body])
    assert.ok(JSON.stringify(card.change).includes(s), s);
  f.advance(120000);
  await f.settle(card.id, 2).expect(200);
  await f.settle(card.id, 2).expect(200);
  const due = Date.parse(at) + 720000;
  assert.deepEqual(
    f.db.prepare('select scheduled_for,ai_origin,ai_approved_by_id from scheduled_emails').all(),
    [{ scheduled_for: due, ai_origin: 1, ai_approved_by_id: 2 }],
  );
  await f.sendLater.tick(due - 1);
  assert.deepEqual(f.sent, []);
  await f.sendLater.tick(due);
  assert.deepEqual(f.sent, [subject]);
});
test('undo before sending cancels', async (t) => {
  const f = await setup(t);
  const card = await f.propose();
  await f.settle(card.id, 1).expect(200);
  await f.settle(card.id, 1, 'undo').expect(200);
  assert.deepEqual(f.status(), ['CANCELLED']);
});
test('undo after the email left is refused', async (t) => {
  const f = await setup(t);
  const card = await f.propose();
  await f.settle(card.id, 1).expect(200);
  await f.sendLater.tick(Date.parse(at) + 600000);
  assert.deepEqual(f.status(), ['SENT']);
  const result = await f.settle(card.id, 1, 'undo').expect(409);
  assert.equal(result.body.error, 'This email has already been sent.');
});
test('bulk over 50 is refused', async (t) => {
  const f = await setup(t);
  assert.equal(
    await f.propose(
      1,
      { company_ids: Array.from({ length: 51 }, (_, i) => i + 1) },
      'Send emails to all these companies',
    ),
    null,
  );
  assert.match(f.results()[0].error, /50/);
});
test('bulk shows every recipient and moves weekend sends to working hours', async (t) => {
  const f = await setup(t);
  f.db.exec(
    "UPDATE leads SET contact_email='two@example.org', country='Germany' WHERE project_id=1 AND id=2",
  );
  const card = await f.propose(
    1,
    { company_ids: [1, 2], send_at: '2026-12-26T00:30:00Z' },
    'Schedule emails to companies 1 and 2',
  );
  assert.match(JSON.stringify(card.change), /two@example.org/);
  await f.settle(card.id, 1).expect(200);
  assert.equal(
    f.db
      .prepare('select scheduled_for from scheduled_emails where project_id=1 and lead_id=2')
      .pluck()
      .get(),
    Date.parse('2026-12-28T07:00:00Z'),
  );
  await f.settle(card.id, 1, 'undo').expect(200);
  assert.deepEqual(f.status(), ['CANCELLED', 'CANCELLED']);
});

test('only explicit send intent, live assignment and a matching mailbox allow sending', async (t) => {
  const f = await setup(t);
  assert.equal(await f.propose(3), null);
  assert.equal(await f.propose(1, {}, 'Do not send an email to company 1'), null);
  assert.equal(await f.propose(1, {}, 'When did we send an email?'), null);
  const card = await f.propose(2, {}, 'Send an email to company 1 at buyer@example.org');
  const plan = f.db
    .prepare('SELECT plan_json FROM assistant_actions WHERE project_id=1 AND id=?')
    .pluck()
    .get(card.id);
  assert.doesNotMatch(String(plan), /buyer@example/);
  f.db.exec('UPDATE leads SET assigned_to=NULL WHERE project_id=1 AND id=1');
  await f.settle(card.id, 2).expect(403);
  const manager = await f.propose();
  f.db.exec("UPDATE mailboxes SET from_email='different@example.org' WHERE project_id=1");
  await f.settle(manager.id, 1).expect(409);
  assert.deepEqual(f.status(), []);
});
test('a changed sender or late bounce cannot deliver approved mail', async (t) => {
  const f = await setup(t);
  const first = await f.propose();
  await f.settle(first.id, 1).expect(200);
  f.db.exec("UPDATE mailboxes SET from_email='changed@example.org' WHERE project_id=1");
  await f.sendLater.tick(Date.parse(at) + 600000);
  assert.deepEqual(f.status(), ['BLOCKED']);
  const second = await f.propose();
  await f.settle(second.id, 1).expect(200);
  f.db
    .prepare(
      "INSERT INTO email_suppressions(recipient,reason,created_at,source) VALUES ('buyer@example.org','Email bounced',?,'link')",
    )
    .run(at);
  await f.sendLater.tick(Date.parse(at) + 600000);
  assert.deepEqual(f.status(), ['BLOCKED', 'BLOCKED']);
  assert.deepEqual(f.sent, []);
});

test('erasing a colleague leaves a send card for someone else alone', async (t) => {
  const f = await setup(t);
  const add = (name: string, email: string) =>
    Number(f.db.prepare("INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role_category,email,source_url,evidence,created_at,created_by) VALUES(1,1,?,lower(?),'other',?,'','',?,'Manager')").run(name, name, email, at).lastInsertRowid);
  const colleague = add('Nadia', 'nadia@example.org');
  const card = await f.propose(1);
  await f.settle(card.id, 1).expect(200);
  const status = () => f.db.prepare('SELECT status FROM assistant_actions WHERE id=?').pluck().get(card.id);
  const erase = (id: number) =>
    request(f.app).delete('/api/projects/1/leads/1/contacts/' + id).set(f.headers(1)).expect(200);
  await erase(colleague);
  assert.equal(status(), 'done');
  assert.deepEqual(f.status(), ['SCHEDULED']);
  await erase(add('Buyer', 'buyer@example.org'));
  assert.equal(status(), 'cancelled');
});

test('a new signature logo after confirm stops the email', async (t) => {
  const f = await setup(t);
  const card = await f.propose(1);
  await f.settle(card.id, 1).expect(200);
  const { id, signature } = f.db.prepare('SELECT id,signature FROM mailboxes WHERE project_id=1').get() as { id: number; signature: string };
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  saveDesign(f.db, 1, id, { ...blankSignature, name: 'Best', logo: png });
  f.db.prepare('UPDATE mailboxes SET signature=? WHERE id=?').run(signature, id);
  await f.sendLater.tick(Date.parse(at) + 720000);
  assert.deepEqual(f.sent, []);
});

test('a website-only address can be read and confirmed on the send card', async (t) => {
  const f = await setup(t);
  f.db.exec(`
    UPDATE leads SET contact_email='',website='https://kestrel-pumps.de',website_key='kestrel-pumps.de' WHERE project_id=1 AND id=1;
    INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at)
    VALUES(1,1,'sales@kestrel-pumps.de','https://kestrel-pumps.de/team','${at}');
  `);
  const url='https://kestrel-pumps.de/team';
  f.db.prepare('UPDATE lead_website_emails SET last_seen_at=? WHERE project_id=1 AND lead_id=1').run(new Date().toISOString());
  f.db.exec('UPDATE leads SET qualified_revision=revision WHERE project_id=1 AND id=1');
  recordCompanyCheck(f.db,{project_id:1,lead_id:1,result:'checked',method:'person',checked_by:1,
    recipients:['sales@kestrel-pumps.de'],evidence:[
      {field:'website',url,quote:'Welcome to Kestrel Pumps'},
      {field:'country',url,quote:'Our head office is in Germany.'}]});
  const card = await f.propose();
  assert.equal(card.change.rows[0].mail.to, 'sales@kestrel-pumps.de');
  assert.equal(card.change.request.subject, subject);
  await f.settle(card.id, 1).expect(200);
  assert.deepEqual(f.status(), ['SCHEDULED']);
});
