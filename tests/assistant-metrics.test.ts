import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { readBrief } from '../server/assistant/brief';
import { pickSkill } from '../server/assistant/skills';
import { runTool } from '../server/assistant/tools';
import request from 'supertest';
import { hash } from '../server/database';
import { createApp } from '../server/app';
import { computeScorecard } from '../server/scorecard';
import { getProject } from '../server/lead-query';
import { facetParams, parseFacetParams } from '../shared/lead-filters';
import { parsePlainFilters } from '../shared/plain-filters';
import type { User } from '../shared/types';

const at = '2026-12-17T10:00:00.000Z';
const old = '2026-12-10T10:00:00.000Z';
const manager: User = { id: 1, username: 'm', name: 'Boss', role: 'admin' };
const bda: User = { id: 2, username: 'b', name: 'Ann', role: 'researcher' };
const sales: User = { id: 3, username: 's', name: 'Sales', role: 'sales' };

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-metrics-'));
  const { db, app } = createApp({ dataDir: dir, runJobs: false, clock: () => Date.parse(at) });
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
  return { db, run, items, app };
}

function session(db: ReturnType<typeof fixture>['db'], user: User) {
  const token = String(user.id).repeat(64);
  db.prepare(
    'INSERT OR IGNORE INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,?,?)',
  ).run(hash(token), user.id, 'csrf', Date.now() + 3600000);
  return 'innovista_session=' + token;
}

test('palette phrases round trip through the Companies list and CSV', async (t) => {
  const { db, app } = fixture(t);
  db.exec(`
    UPDATE leads SET channel='LinkedIn ad' WHERE project_id=1 AND id=1;
    INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at,next_action_at)
    VALUES (1,1,'CALLBACK','','Ann','${old}','2026-12-14'),
           (1,3,'CALLBACK','','Ann','${old}','2026-12-14'),
           (1,3,'CALLBACK','','Ann','${at}','2026-12-18');
    INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,created_by_id,created_by,created_at)
      VALUES (1,2,'${old}','Phone',3,1,'Boss','${old}');
  `);
  db.exec(`
    INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at,owner_id)
      VALUES(1,2,'note','NOTE','Boss','${old}',3);
    UPDATE leads SET country='United Arab Emirates',contact_email='a@example.com' WHERE project_id=1 AND id=1;
    UPDATE leads SET country='United Arab Emirates',outreach_status='CONTACTED' WHERE project_id=1 AND id=3;
    INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at,channel,country)
      VALUES (5,1,'Five Ltd','five','${old}','${at}','LinkedIn ad','Germany'),
      (6,1,'Six Ltd','six','${at}','${at}','Database','India'),
      (7,1,'Seven Ltd','seven','2025-01-01','${at}',NULL,'India'),
      (8,1,'Eight Ltd','eight','${at}','${at}',NULL,'India'),
      (9,1,'Nine Ltd','nine','${at}','${at}','Online search','India'),
      (10,1,'Ten Ltd','ten','${at}','${at}','Database','India');
    UPDATE leads SET created_via='discovery' WHERE project_id=1 AND id=9;
    INSERT INTO signals(project_id,source,url,title,captured_at,text,company_name,company_website,quote,status,lead_id,created_by)
      VALUES(1,'linkedin','https://example.com/1','','${old}','','','','','ACCEPTED',9,'Boss'),
            (1,'linkedin','https://example.com/2','','${old}','','','','','ACCEPTED',10,'Boss');
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES
      (1,1,'PROPOSAL','QUALIFIED','Boss','${old}'),(1,3,'ASSIGNED','QUALIFIED','Boss','${at}'),
      (1,2,'CALL_BOOKED','NOT_A_FIT','Boss','${at}'),(1,6,'NEW','NOT_A_FIT','Boss','${old}'),
      (1,7,'PROPOSAL','WON','Boss','${at}'),(1,8,'PROPOSAL','LOST','Boss','${old}');
  `);
  for (const [phrase, user, ids] of [
    ['qualified companies in UAE with no email', bda, [3]],
    ['qualified with email', bda, [1]],
    ['qualified today', bda, [3]],
    ['not a fit this week', manager, [2]],
    ['won this month', manager, [7]],
    ['lost last week', manager, [8]],
    ['lost this week', manager, []],
    ['new companies from LinkedIn', bda, [5, 9]],
    ['unassigned in Germany', bda, [5]],
    ['new from Database', manager, [10]],
    ['assigned to me', bda, [1, 3]],
    ['companies in the United Kingdom', manager, []],
    ['replied in USA', manager, []],
    ['my proposals', bda, []],
    ['companies added yesterday', manager, []],
    ['call booked', manager, []],
    ['call booked last week', manager, [2]],
    ['audit sent', manager, []],
    ['contacted companies in India', manager, []],
    ['new last 7 days', manager, [9, 10]],
    ['my leads last 30 days', bda, [1, 3]],
    ['companies without a website', manager, [1, 2, 3, 5, 6, 7, 8, 9, 10]],
    ['not researched', manager, [1, 2, 3, 5, 6, 7, 8, 9, 10]],
    ['missing details', manager, [1, 2, 3, 5, 6, 7, 8, 9, 10]],
    ['needs review', manager, []],
    ['no calls yet', manager, [5, 6, 7, 8, 9, 10]],
    ['unsubscribed', manager, []],
    ['interested in Canada', manager, []],
    ['added by me', manager, []],
    ['not contacted', manager, [1, 2, 5, 6, 7, 8, 9, 10]],
    ['my later companies', bda, []],
    ['new from Upwork', manager, []],
    ['mine', manager, [2]],
    ['mine', bda, [1, 3]],
    ['mine', sales, [2]],
    ['my overdue calls', bda, [1]],
    ['my overdue calls', sales, [2]],
  ] as const) {
    const parsed = parsePlainFilters(phrase, Date.parse(at), 'UTC', user.role);
    assert.ok(!new URLSearchParams(parsed.query).has('search'));
    const query = new URLSearchParams(facetParams(parseFacetParams(parsed.query)));
    const path = '/api/projects/1/leads';
    const cookie = session(db, user);
    const response = await request(app)
      .get(path + '?' + query)
      .set('Cookie', cookie)
      .expect(200);
    const actual: number[] = response.body.leads.map((r: { id: number }) => r.id);
    assert.deepEqual(
      actual.sort((a, b) => a - b),
      ids,
      phrase,
    );
    if (user.role === 'sales') continue;
    const csv = await request(app)
      .get(path + '/export?' + query)
      .set('Cookie', cookie)
      .expect(200);
    for (const row of db.prepare('SELECT id,name FROM leads WHERE project_id=1').all() as {
      id: number;
      name: string;
    }[])
      assert.equal(
        csv.text.includes(row.name),
        (ids as readonly number[]).includes(row.id),
        phrase + ' ' + row.name,
      );
  }
});

test('pipeline counts all active companies, masks owners and links only inactive offers', (t) => {
  const { db, run } = fixture(t);
  const result = run('get_pipeline', { group_by: 'owner' }, manager, 'Annette');
  assert.equal(result.data.stages.PROPOSAL, 1);
  assert.equal(result.data.stages.NEW, 0);
  assert.match(result.content, /Person 1/);
  assert.match(result.content, /you/);
  assert.doesNotMatch(result.content, /Ann/);
  assert.doesNotMatch(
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

test('date ranges, sequence variants, reply attribution and campaign results', async (t) => {
  const { db, run, app } = fixture(t);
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
  db.exec(`
    UPDATE leads SET archived_at='${at}' WHERE project_id=1 AND id=1;
    INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at)
      VALUES(1,1,'another@example.com','','','SENT','Boss','${old}');
    INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
      VALUES('x','1',2,'y','[]','a@example.com','','','','','${at}',1,1,'${at}'),
      ('x','1',3,'z','[]','another@example.com','','','','','${at}',1,1,'${at}');
  `);
  const screen = computeScorecard(db, 1, { weeks: '5' }, () => Date.parse(at), {
    includeRevenue: true,
  });
  const weeks = run('get_scorecard').data.weeks;
  assert.deepEqual(
    weeks.map((w: { total: unknown }) => w.total),
    screen.weeks.map((w) => w.total),
  );
  const scoreResponse = await request(app)
    .get('/api/projects/1/scorecard?weeks=5')
    .set('Cookie', session(db, manager))
    .expect(200);
  assert.deepEqual(weeks[0].total, scoreResponse.body.weeks[0].total);
  assert.equal(weeks[0].total.reply_rate, null);
  assert.equal(weeks[1].total.emailed, 1);
  assert.equal(weeks[0].total.replied, 1);
  for (const [table, tool] of [
    ['campaigns', 'get_campaign_results'],
    ['funnels', 'get_sequence_results'],
  ]) {
    db.prepare('UPDATE ' + table + ' SET name=? WHERE project_id=1').run(
      'Ann private@example.org https://example.org/ 555123456',
    );
    const output = run(tool, {}, bda);
    assert.doesNotMatch(output.content, /Ann|https|555/);
    assert.ok(output.data.results[0].name.length <= 120);
  }
  const range = { from: '2026-12-10', to: '2026-12-17' };
  for (const tool of ['get_campaign_results', 'get_sequence_results']) {
    for (const from of ['2026-09-18', '2026-12-18', '2026-11-31'])
      assert.ok(run(tool, { ...range, from }).data.error);
    const row = run(tool, range).data.results[0];
    assert.equal(row.sent, 1);
    assert.equal(row.replies, 1);
    assert.equal(row.positive_replies, scoreResponse.body.weeks[0].total.positive);
    assert.equal(row.calls_booked, 1);
    assert.equal(row.hand_offs, 1);
    assert.equal(row.bounces, 1);
    assert.equal(row.unsubscribes, 1);
    assert.equal(run(tool, { ...range, from: '2026-12-11' }).data.results[0].sent, 0);
  }
  const funnels = await request(app)
    .get('/api/projects/1/funnels')
    .set('Cookie', session(db, manager))
    .expect(200);
  const counts = funnels.body.funnels[0].counts;
  const seq = run('get_sequence_results', range).data.results[0];
  assert.deepEqual(
    [seq.sent, seq.replies, seq.bounces],
    [counts.sent, counts.replied, counts.bounced],
  );
  assert.equal(seq.variants.A.replies, counts.variants.A.replied);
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
  assert.ok(!items().some((i) => i.id === 'reply_drop'));
  for (let id = 10; id < 29; id++) {
    db.prepare(
      'INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at) VALUES(?,1,?,?,?,?)',
    ).run(id, 'Test ' + id, String(id), old, at);
    const mail = db.prepare(
      "INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at) VALUES(1,?,'','','','SENT','Boss',?)",
    );
    mail.run(id, at);
    if (id === 28) assert.ok(!items().some((i) => i.id === 'reply_drop'));
    mail.run(id, old);
  }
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

test('Sales sees only handed-off pipeline companies, including stalled links', (t) => {
  const { run, db } = fixture(t);
  for (const tool of ['get_campaign_results', 'get_sequence_results'])
    assert.ok(run(tool, {}, sales).data.error);
  assert.equal(run('get_pipeline', {}, sales).data.stalled_count, 0);
  db.exec(`INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at,owner_id)
 VALUES(1,1,'note','NOTE','Boss','${old}',3)`);
  const data = run('get_pipeline', { group_by: 'owner' }, sales).data;
  assert.equal(data.stages.PROPOSAL, 1);
  assert.equal(data.stages.CALL_BOOKED, 0);
  assert.deepEqual(data.groups, [{ label: 'you', stages: { PROPOSAL: 1 } }]);
  assert.equal(data.stalled_count, 0);
});

test('typed owner filters are checked before lookup, masked, and apply to stalled offers', (t) => {
  const { run, db } = fixture(t);
  const filter = { group_by: 'owner', person: 'Ann' };
  assert.equal(
    run('get_pipeline', filter, manager, 'Annette').content,
    run('get_pipeline', { ...filter, person: 'Unknown' }).content,
  );
  const match = run('get_pipeline', filter, manager, 'For Ann');
  assert.doesNotMatch(match.content, /Ann/);
  assert.deepEqual(match.data.groups, [
    { label: 'Person 1', stages: { ASSIGNED: 1, PROPOSAL: 1 } },
  ]);
  assert.equal(match.data.stalled_count, 0);
  assert.deepEqual(
    run('get_pipeline', { person: 'Ann' }, manager, 'For Ann').data.groups,
    match.data.groups,
  );
  assert.equal(match.data.stages.CALL_BOOKED, 0);
  const hostile = 'Ann private@example.com https://example.com/ +1 222 333 4444 ' + 'Z'.repeat(300);
  db.prepare('UPDATE leads SET lane=?,channel=?,industry=?,brand_id=1 WHERE project_id=1').run(
    hostile,
    hostile,
    hostile,
  );
  db.prepare('UPDATE brands SET name=? WHERE id=1').run(hostile.slice(0, 78));
  for (const group_by of ['brand', 'industry', 'channel', 'lane']) {
    const output = run('get_pipeline', { group_by });
    assert.doesNotMatch(output.content, /Ann|https|222/);
    assert.ok(output.data.groups[0].label.length <= 120);
  }
});

test('exactly a 30 percent drop is not more than 30 percent', (t) => {
  const { db, items } = fixture(t);
  const reply =
    db.prepare(`INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
    VALUES('x','1',?,?,'[]','a@example.com','','','','',?,1,?,?)`);
  for (let i = 0; i < 20; i++) {
    const id = 10 + i;
    db.prepare(
      'INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at) VALUES(?,1,?,?,?,?)',
    ).run(id, 'Test ' + id, String(id), old, at);
    for (const [when, n, offset] of [
      [old, 10, 0],
      [at, 7, 100],
    ] as const) {
      db.prepare(
        "INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at) VALUES(1,?,'','','','SENT','Boss',?)",
      ).run(id, when);
      if (i < n)
        reply.run(id + offset, String(id + offset), when.replace('10:00', '10:01'), id, when);
    }
  }
  assert.ok(!items().some((i) => i.id === 'reply_drop'));
  reply.run(30, '30', old.replace('10:00', '10:01'), 20, old);
  assert.ok(items().some((i) => i.id === 'reply_drop'));
});

test('the due task hook uses the displayed person and never shows private notes', (t) => {
  const { db } = fixture(t);
  const day = readBrief(
    db,
    getProject(db, 1),
    manager,
    { person: '2', tz: 'UTC' },
    () => Date.parse(at),
    (store, p, id, now) => {
      assert.equal(store, db);
      assert.deepEqual([p, id, now], [1, 2, Date.parse(at)]);
      return [{ note: 'private' }];
    },
  );
  assert.ok([...day.top, ...day.more].some((i) => i.id === 'due_tasks' && i.count === 1));
  assert.doesNotMatch(JSON.stringify(day), /private/);
});
