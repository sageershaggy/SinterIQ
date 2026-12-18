import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { readBrief } from '../server/assistant/brief';
import { pickSkill } from '../server/assistant/skills';
import { runTool } from '../server/assistant/tools';
import { openDatabase } from '../server/database';
import { getProject, leadQuerySchema } from '../server/lead-query';
import { companyListFilter } from '../server/assistant/plain-search';
import { parsePlainFilters } from '../shared/plain-filters';
import type { User } from '../shared/types';

const at = '2026-12-17T10:00:00.000Z';
const old = '2026-12-10T10:00:00.000Z';
const manager: User = { id: 1, username: 'm', name: 'Boss', role: 'admin' };
const bda: User = { id: 2, username: 'b', name: 'Ann', role: 'researcher' };
const sales: User = { id: 3, username: 's', name: 'Sales', role: 'sales' };

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-metrics-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const u of [manager, bda, sales])
    db.prepare(
      "INSERT INTO accounts(id,username,name,role,password_hash,created_at) VALUES(?,?,?,?,'',?)",
    ).run(u.id, u.username, u.name, u.role, at);
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at) VALUES
      (1,'Mine','${old}','${old}'),(2,'Foreign','${old}','${old}');
    INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at)
      VALUES(1,2,'Boss','${old}'),(1,3,'Boss','${old}');
    INSERT INTO leads(id,project_id,name,name_key,assigned_to,created_at,updated_at) VALUES
      (1,1,'Able Ltd','a',2,'${old}','${at}'),
      (2,1,'Beth Stone','b',1,'${old}','${old}'),
      (3,1,'C Ltd','c',2,'${old}','${old}'),
      (4,2,'Foreign','d',2,'${old}','${old}');
    UPDATE leads SET contact_name='Beth Stone' WHERE project_id=1 AND id=2;
    UPDATE leads SET industry='Ann private@example.com' WHERE project_id=1 AND id=1;
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES
      (1,1,'NEW','PROPOSAL','Boss','${old}'),(1,2,'NEW','CALL_BOOKED','Boss','${old}'),
      (1,3,'NEW','ASSIGNED','Boss','${old}'),(2,4,'NEW','PROPOSAL','Boss','${old}');
    INSERT INTO lead_comments(project_id,lead_id,author_id,author,body,created_at) VALUES
      (1,1,1,'Boss','Private','${at}');
  `);
  const project = getProject(db, 1);
  const clock = () => Date.parse(at);
  function run(name: string, args: object = {}, user = manager, text = '') {
    const result = runTool(
      { db, project, user, companyId: null, clock, text, tz: 'UTC' },
      pickSkill('pipeline', null, user.role),
      name,
      JSON.stringify(args),
    );
    assert.ok(result.content.length <= 12000);
    assert.doesNotMatch(result.content, /Foreign|Beth Stone|private|@|Boss/i);
    return { ...result, data: JSON.parse(result.content) };
  }
  function items(user = manager) {
    const { top, more } = readBrief(db, project, user, { tz: 'UTC' }, clock);
    return [...top, ...more];
  }
  return { db, run, items };
}

test('palette searches combine with stage filters, use the latest call and respect the Sales caller', (t) => {
  const { db } = fixture(t);
  db.exec(`
    UPDATE leads SET channel='LinkedIn ad' WHERE project_id=1 AND id=1;
    INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at,next_action_at)
    VALUES (1,1,'CALLBACK','','Ann','${old}','2026-12-14'),
           (1,3,'CALLBACK','','Ann','${old}','2026-12-14'),
           (1,3,'CALLBACK','','Ann','${at}','2026-12-18');
    INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,created_by_id,created_by,created_at)
      VALUES (1,2,'${old}','Phone',3,1,'Boss','${old}');
  `);
  const query = (text: string, user: User, display = user) => {
    const { query } = parsePlainFilters(text, Date.parse(at), 'UTC', display.role);
    const input = leadQuerySchema.parse(Object.fromEntries(new URLSearchParams(query)));
    const filter = companyListFilter(getProject(db, 1), input, user, Date.parse(at), display);
    return db
      .prepare('SELECT id FROM leads l WHERE ' + filter.where)
      .pluck()
      .all(...filter.params);
  };
  assert.deepEqual(query('new from linkedin', bda), []);
  assert.deepEqual(query('proposals from LinkedIn', bda), [1]);
  assert.deepEqual(query('my overdue calls', bda), [1]);
  assert.deepEqual(query('my overdue calls', sales), [2]);
  assert.deepEqual(query('my overdue calls', manager, sales), [2]);
});

test('pipeline counts all active companies, masks owners and links only inactive offers', (t) => {
  const { db, run } = fixture(t);
  const result = run('get_pipeline', { group_by: 'owner' }, manager, 'Annette');
  assert.equal(result.data.stages.PROPOSAL, 1);
  assert.equal(result.data.stages.NEW, 0);
  assert.match(result.content, /Person 1/);
  assert.match(result.content, /you/);
  assert.doesNotMatch(result.content, /Ann/);
  assert.match(
    run('get_pipeline', { group_by: 'owner' }, manager, 'How about Ann?').content,
    /Ann/,
  );
  assert.deepEqual(
    result.links.map((l) => l.company_id),
    [2],
  );
  assert.equal(result.data.stalled_count, 1);
  for (const group_by of ['lane', 'industry', 'brand', 'channel']) {
    const { data, content } = run('get_pipeline', { group_by });
    assert.doesNotMatch(content, /Ann/);
    assert.ok(data.groups.length);
  }
  db.exec("UPDATE leads SET archived_at='today' WHERE project_id=1 AND id=2");
  assert.equal(run('get_pipeline').data.stalled_count, 0);
  assert.ok(run('get_pipeline', { group_by: 'notes' }).data.error);
});

test('five scorecard weeks and separate monthly currencies, including for BDAs', (t) => {
  const { db, run } = fixture(t);
  db.exec(`INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
    VALUES(1,1,'PROPOSAL','WON','Boss','${at}'),(1,2,'CALL_BOOKED','LOST','Boss','${at}');
    INSERT INTO deals(project_id,lead_id,outcome,monthly_value,currency,created_by_id,created_by,created_at,updated_at)
    VALUES(1,1,'WON',875,'EUR',1,'Boss','${at}','${at}'),(1,2,'LOST',700,'USD',1,'Boss','${at}','${at}');`);
  for (const user of [manager, bda, sales]) {
    const score = run('get_scorecard', {}, user).data;
    assert.equal(score.weeks.length, 5);
    assert.equal(score.weeks[0].start, '2026-12-14');
    assert.equal(score.targets.contacts, 120);
    const month = run('get_revenue', { month: '2026-12' }, user).data.months[0];
    assert.deepEqual(month.won, [{ currency: 'EUR', amount: 875 }]);
    assert.deepEqual(month.lost, [{ currency: 'USD', amount: 700 }]);
  }
});

test('date ranges, sequence variants, reply attribution and campaign results', (t) => {
  const { db, run } = fixture(t);
  db.exec(`
    INSERT INTO campaigns(id,project_id,name,channel,brand_id,service,lane,consent_text,token_hash,token_enc,created_by_id,created_by,created_at,updated_at)
      VALUES(1,1,'Launch','Database',1,'service','lane','','hash','private',1,'Boss','${old}','${old}');
    UPDATE leads SET campaign_id=1 WHERE project_id=1 AND id IN (1,2);
    INSERT INTO funnels(id,project_id,name,steps_json,created_at,created_by) VALUES (1,1,'Wave','[]','${old}','Boss');
    INSERT INTO funnel_enrollments(id,project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,next_send_at,created_at,updated_at,variant,status)
      VALUES(1,1,1,1,'a@example.com',1,1,1,'Boss',0,'${old}','${at}','A','INTERESTED'),
            (2,1,1,2,'b@example.com',1,1,1,'Boss',0,'${old}','${at}','B','UNSUBSCRIBED');
    INSERT INTO email_messages(id,project_id,lead_id,to_email,subject,body,status,created_by,created_at)
      VALUES(1,1,1,'a@example.com','','','SENT','Boss','${old}');
    INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,message_id,started_at)
      VALUES('funnel:1:0',1,1,'a@example.com','SENT',1,${Date.parse(old)});
    INSERT INTO email_bounces(project_id,lead_id,recipient,source,created_at) VALUES (1,2,'b@example.com','SMTP','${at}');
    INSERT INTO outreach_events(project_id,lead_id,outcome,notes,created_by,created_at)
      VALUES(1,1,'INTERESTED','private','Boss','${at}'),(1,2,'UNSUBSCRIBED','','Boss','${at}');
    INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at) VALUES(1,1,'private','NOTE','Boss','${at}');
    INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at,reply_category)
      VALUES('x','1',1,'x','[]','b@example.com','','','','private','${at}',1,2,'${at}','OUT_OF_OFFICE');
    INSERT INTO outreach_events(project_id,lead_id,outcome,notes,created_by,created_at)
      VALUES(1,2,'REPLIED','private','Mailbox','${at}');
  `);
  const range = { from: '2026-12-10', to: '2026-12-17' };
  for (const tool of ['get_campaign_results', 'get_sequence_results']) {
    for (const from of ['2026-09-18', '2026-12-18', '2026-11-31'])
      assert.ok(run(tool, { ...range, from }).data.error);
    const row = run(tool, range).data.results[0];
    assert.equal(row.sent, 1);
    assert.equal(row.replies, 1);
    assert.equal(row.positive_replies, 1);
    assert.equal(row.calls_booked, 1);
    assert.equal(row.hand_offs, 1);
    assert.equal(row.bounces, 1);
    assert.equal(row.unsubscribes, 1);
    assert.equal(run(tool, { ...range, from: '2026-12-11' }).data.results[0].sent, 0);
  }
  const variants = run('get_sequence_results', range).data.results[0].variants;
  assert.equal(variants.A.sent, 1);
  assert.equal(variants.B.sent, 0);
  assert.equal(variants.B.bounces, 1);
  assert.ok(run('get_sequence_results', range, sales).data.error);
  db.exec(`INSERT INTO email_suppressions(recipient,reason,created_at) VALUES
    ('a@example.com','Recipient requested unsubscribe.','${at}')`);
  for (const tool of ['get_campaign_results', 'get_sequence_results'])
    assert.equal(run(tool, range).data.results[0].unsubscribes, 2);
});

test('only Managers get the linked warnings, with working hours and a minimum send sample', (t) => {
  const { db, items, run } = fixture(t);
  db.exec(`
    INSERT INTO mailboxes(project_id,brand_id,paused_at,created_at,created_by) VALUES(1,1,'${at}','${old}','Boss');
    UPDATE leads SET came_to_us_at='2026-12-17T05:00:00.000Z' WHERE project_id=1 AND id=3;
    INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at)
    VALUES(1,1,'','','','SENT','Boss','${old}');
    INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
      VALUES('x','1',1,'x','[]','a@example.com','','','','private','2026-12-11T10:00:00.000Z',1,1,'${at}');
  `);
  const send = db.prepare(
    "INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at) VALUES(1,1,'','','','SENT','Boss',?)",
  );
  for (let i = 0; i < 19; i++) send.run(at);
  assert.ok(!items().some((i) => i.id === 'reply_drop'));
  send.run(at);
  const warnings = ['stalled', 'inquiries', 'mailbox_paused', 'reply_drop', 'slowest_bda'];
  for (const id of warnings) {
    const item = items().find((i) => i.id === id);
    assert.ok(item?.reason && item.href.startsWith('#'), id);
  }
  assert.match(items().find((i) => i.id === 'slowest_bda')!.reason, /3 days/);
  for (const user of [sales, bda]) assert.ok(!items(user).some((i) => warnings.includes(i.id)));
  assert.doesNotMatch(run('get_my_day').content, /Ann/);
  db.exec("UPDATE leads SET came_to_us_at='2026-12-17T06:00:00.000Z' WHERE project_id=1 AND id=3");
  assert.ok(!items().some((i) => i.id === 'inquiries'));
});
