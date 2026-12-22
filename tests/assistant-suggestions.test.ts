import { installInboxSchema } from '../server/inbox-schema';
import { nextWorkingSlots } from '../shared/sales';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash } from '../server/database';
import type { Suggestions } from '../shared/assistant';
import { roles } from '../shared/roles';
import { facetParams, parseFacetParams } from '../shared/lead-filters';
import { flowGuide, flowInputFromLead } from '../shared/flow';
import type { Project, User } from '../shared/types';
import { focusedList, leadsFilterLink, readRoute } from '../src/navigation';

const now = '2026-12-17T10:00:00.000Z';
const old = '2026-11-01T10:00:00.000Z';
const headers = (id: number) => ({
  Cookie: 'innovista_session=' + String(id).repeat(64),
  'X-Requested-With': 'Innovista',
  'X-CSRF-Token': 'csrf',
});

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-suggestions-'));
  let calls = 0;
  const fail = async () => {
    calls++;
    throw Error('AI called during a read');
  };
  const { db, app } = createApp({
    dataDir: dir,
    runJobs: false,
    clock: () => Date.parse(now),
    generate: fail,
    converse: fail,
  });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal(calls, 0);
  });
  for (const [i, role] of roles.entries()) {
    db.prepare(
      "INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at) VALUES(?,?,?,?,'unused',1,?)",
    ).run(i + 1, role, role, role, now);
    db.prepare(
      "INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,'csrf',?)",
    ).run(hash(String(i + 1).repeat(64)), i + 1, Date.now() + 120000);
  }
  db.exec(`
 INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'First','${old}','${old}'),(2,'Other','${old}','${old}');
 UPDATE projects SET active_version=2,trained_revision=revision WHERE id=1;
 INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(1,2,'Manager','${old}'),(1,3,'Manager','${old}');
 INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members;
 INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at) VALUES(99,2,'Foreign','foreign','${old}','${old}');
 `);
  function lead(id: number, stage: string, owner: number | null = 2) {
    db.prepare(
      'INSERT INTO leads(id,project_id,name,name_key,assigned_to,created_at,updated_at) VALUES(?,1,?,?,?,?,?)',
    ).run(id, 'Acme Ltd ' + id, 'acme ltd ' + id, owner, old, old);
    if (stage !== 'NEW')
      db.prepare(
        "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(1,?,'NEW',?,'Manager',?)",
      ).run(id, stage, old);
  }
  function reply(id: number, time = old) {
    db.prepare(
      `INSERT INTO incoming_messages(mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
   VALUES(1,'a','a',?,?,'[]','a@example.org','','b@example.org','hidden','private',?,1,?,?)`,
    ).run(id, String(id), time, id, time);
  }
  const get = (path: string, user = 1) =>
    request(app)
      .get('/api/projects/1/' + path)
      .set(headers(user));
  async function suggestions(view: string, user = 1, company?: number) {
    const { body } = await get(
      'assistant/suggestions?tz=UTC&view=' + view + (company ? '&company_id=' + company : ''),
      user,
    ).expect(200);
    assert.equal(body.scope, company ? 'record' : 'page');
    assert.ok(body.items.length <= 5);
    assert.doesNotMatch(JSON.stringify(body), /private|hidden|@|Foreign/);
    return body as Suggestions;
  }
  async function check(view: string, expected: Record<string, number>, user = 1) {
    const { items } = await suggestions(view, user);
    assert.deepEqual(Object.fromEntries(items.map((i) => [i.id, i.count])), expected, view);
    for (const item of items) {
      assert.equal(item.kind, 'link');
      assert.equal(item.uses_ai, false);
      const { view: target, query, projectId } = readRoute(item.href);
      assert.equal(projectId, 1);
      const filter = focusedList(target, query);
      const params =
        target === 'leads'
          ? new URLSearchParams(facetParams(parseFacetParams(query))).toString()
          : filter!.query;
      const endpoint =
        target === 'tasks' ? 'my-tasks' : target === 'pipeline' ? 'pipeline-board' : target;
      const { body } = await get(endpoint + '?' + params, user).expect(200);
      const rows =
        target === 'pipeline'
          ? body.columns.flatMap((c: { cards: unknown[] }) => c.cards)
          : target === 'sales'
            ? body.rows.filter(
                (r: { step: string }) => r.step === new URLSearchParams(query).get('tab'),
              )
            : (body[target] ?? body.items ?? body.rows);
      assert.equal(rows.length, item.count, item.href);
    }
  }
  return { lead, reply, db, app, get, suggestions, check };
}

test('Companies and Check rank five matching facet links and never call AI', async (t) => {
  const { lead, db, check, suggestions } = fixture(t);
  lead(1, 'NEW', null);
  lead(2, 'ASSIGNED');
  lead(3, 'ASSIGNED');
  lead(4, 'ASSIGNED');
  lead(5, 'QUALIFIED');
  lead(6, 'QUALIFIED');
  lead(7, 'ASSIGNED', 1);
  lead(8, 'QUALIFIED');
  db.exec(`UPDATE leads SET latest_run_id=id,training_version=2,qualified_revision=revision,status='NEEDS_REVIEW' WHERE project_id=1 AND id IN(3,4);
 UPDATE leads SET training_version=1 WHERE project_id=1 AND id=4;
 UPDATE leads SET contact_email='private@example.org' WHERE project_id=1 AND id=5;
 UPDATE leads SET contact_phone='+441234567890' WHERE project_id=1 AND id=8;`);
  await check('leads', { review: 1, unassigned: 1, unchecked: 3, stale: 1, first_contact: 2 });
  await check('review', { review: 1, unchecked: 1, stale: 1, first_contact: 2, contacts: 1 }, 2);
  assert.deepEqual((await suggestions('leads', 3)).items, []);
  assert.deepEqual((await suggestions('today')).items, []);
  assert.deepEqual((await suggestions('training')).items, []);
});

test('Pipeline filters individual deal cards, including two deals on one company', async (t) => {
  const { lead, db, check, reply } = fixture(t);
  lead(1, 'PROPOSAL');
  lead(2, 'PROPOSAL');
  reply(2, now);
  db.exec(`INSERT INTO opportunities(project_id,lead_id,name,stage,expected_close_date,sales_next_step,created_at,updated_at)
 VALUES(1,1,'First','OPEN','2026-12-16','','${old}','${old}'),(1,1,'Second','OPEN','2026-12-17','Review','${old}','${now}');`);
  await check('pipeline', { past_close: 1, idle: 1, proposals: 2, no_step: 1 }, 3);
});

test('Signal triage excludes duplicates from new companies and ignores dismissed signals', async (t) => {
  const { lead, db, check } = fixture(t);
  lead(1, 'ASSIGNED');
  db.exec(`UPDATE leads SET website_key='acme.org' WHERE project_id=1 AND id=1;
 INSERT INTO signals(project_id,source,url,title,captured_at,text,company_name,company_website,quote,status,created_by) VALUES
 (1,'linkedin','https://example.org/1','','${old}','','Other Ltd','','','NEW','Manager'),
 (1,'linkedin','https://example.org/2','','${old}','','Known','https://acme.org','','NEW','Manager'),
 (1,'linkedin','https://example.org/3','','${old}','','Ignored','','','DISMISSED','Manager');`);
  await check('signals', { new_signals: 2, new_companies: 1 }, 2);
  await check('signals', {}, 3);
});

test('Inbox, campaign and sequence links scope waiting replies and enrollment issues', async (t) => {
  const { db, lead, reply, check } = fixture(t);
  lead(1, 'REPLIED');
  lead(2, 'REPLIED', null);
  lead(3, 'REPLIED');
  lead(4, 'REPLIED');
  reply(1);
  reply(2, now);
  reply(3);
  reply(4);
  db.exec(`
 UPDATE incoming_messages SET handled_at='${now}' WHERE project_id=1 AND lead_id=3;
 UPDATE incoming_messages SET reply_category='OUT_OF_OFFICE' WHERE project_id=1 AND lead_id=4;
 INSERT INTO campaigns(id,project_id,name,channel,brand_id,service,lane,consent_text,token_hash,token_enc,created_by_id,created_by,created_at,updated_at)
 VALUES(1,1,'Launch','Database',1,'service','lane','','hash','private',1,'Manager','${old}','${old}');
 UPDATE leads SET campaign_id=1 WHERE project_id=1 AND id=1;
 INSERT INTO funnels(id,project_id,name,steps_json,created_at,created_by) VALUES(1,1,'Wave','[]','${old}','Manager');
 INSERT INTO funnel_enrollments(id,project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,next_send_at,created_at,updated_at,status,paused_at)
 VALUES(1,1,1,1,'a@example.org',1,1,1,'Manager',0,'${old}','${now}','QUEUED','${old}');
 INSERT INTO email_bounces(project_id,lead_id,recipient,source,created_at) VALUES (1,1,'a@example.org','SMTP','${now}');`);
  await check('inbox', { late: 1, unowned: 1 });
  await check('inbox', { late: 1 }, 2);
  await check('campaigns', { campaign_replies: 1, draft_campaigns: 1 });
  await check('funnels', { sequence_replies: 1, bounced: 1, paused: 1, draft_sequences: 1 });
  await check('funnels', { sequence_replies: 1, bounced: 1, paused: 1 }, 2);
  await check('inbox', {}, 3);
});

test('Calls and tasks split due work from overdue work by owner, including View as', async (t) => {
  const { db, lead, check, suggestions, app } = fixture(t);
  lead(1, 'CALL_BOOKED');
  lead(2, 'CALL_BOOKED');
  lead(3, 'QUALIFIED');
  db.exec(`INSERT INTO sales_handoffs(project_id,lead_id,note,source,owner_id,given_by,given_at) VALUES
 (1,1,'Discuss','NOTE',3,'Manager','${old}'),(1,2,'Discuss','NOTE',3,'Manager','${old}');
 INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,created_by_id,created_by,created_at) VALUES
 (1,1,'2026-12-17T09:00:00Z','PHONE',3,3,'Sales','${old}'),(1,2,'2026-12-17T11:00:00Z','PHONE',3,3,'Sales','${old}');
 INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at,next_action_at) VALUES
 (1,1,'CALLBACK','','Manager','${old}','2026-12-16'),(1,2,'CALLBACK','','Manager','${old}','2026-12-17');
 INSERT INTO tasks(project_id,lead_id,owner_id,title,due_at,created_by_id,created_by,created_at,updated_at) VALUES
 (1,1,2,'private','${old}',1,'Manager','${old}','${old}'),
 (1,2,2,'private','2026-12-17T23:59:00Z',1,'Manager','${old}','${old}'),
 (1,3,2,'private','${old}',1,'Manager','${old}','${old}');
 UPDATE leads SET archived_at='${now}' WHERE project_id=1 AND id=3;`);
  await check('tasks', { overdue: 1, due_today: 1 }, 2);
  await check('tasks', {});
  await check('calls', { callbacks_late: 1, callbacks_today: 1 }, 2);
  await check('calls', { outcomes: 1, booked_today: 1 }, 3);
  const record = await suggestions('leads', 3, 1);
  assert.deepEqual(
    record.items.map((i) => i.id),
    ['outcome', 'prepare'],
  );
  assert.equal(record.items[1].uses_ai, true);
  db.exec('UPDATE sales_handoffs SET owner_id=1 WHERE project_id=1 AND lead_id=1');
  await check('calls', { booked_today: 1 }, 3);
  assert.deepEqual(
    (await suggestions('leads', 3, 1)).items.map((i) => i.id),
    ['prepare'],
  );
  await request(app).post('/api/admin/view-as').set(headers(1)).send({ account_id: 2 }).expect(200);
  await check('tasks', { overdue: 1, due_today: 1 });
  const viewed = await suggestions('leads', 1, 1);
  assert.deepEqual(
    viewed.items.map((i) => i.id),
    ['overdue'],
  );
  const task = viewed.items[0];
  assert.equal(task.kind, 'link');
  assert.match(task.href, /lead_id=1/);
});

test('Record suggestions follow stages, contact rhythm, reply state and ownership', async (t) => {
  const { db, lead, reply, suggestions } = fixture(t);
  [
    'NEW',
    'QUALIFIED',
    'QUALIFIED',
    'CONTACTED',
    'REPLIED',
    'PROPOSAL',
    'WON',
    'LOST',
    'LATER',
  ].forEach((s, i) => lead(i + 1, s, i === 0 ? null : 2));
  db.exec(`UPDATE leads SET contact_email='private@example.org' WHERE project_id=1 AND id=3;
 INSERT INTO sales_handoffs(project_id,lead_id,note,source,owner_id,given_by,given_at,later_on) VALUES
 (1,5,'Discuss','NOTE',3,'Manager','${old}',NULL),(1,6,'Discuss','NOTE',3,'Manager','${old}',NULL),(1,9,'Discuss','NOTE',3,'Manager','${old}','2026-12-16');`);
  reply(5);
  const ids = async (id: number, user = 1) =>
    (await suggestions('leads', user, id)).items.map((i) => i.id);
  assert.deepEqual(await ids(1), ['assign', 'details', 'why']);
  assert.deepEqual(await ids(1, 3), []);
  lead(10, 'ASSIGNED', 1);
  assert.ok(!(await ids(10, 2)).includes('check'));
  const checkLink = (await suggestions('leads', 1, 10)).items.find((i) => i.id === 'check')!;
  assert.equal(checkLink.kind, 'link');
  assert.equal(readRoute(checkLink.href).section, 'check');
  assert.ok((await ids(2)).includes('contact'));
  assert.ok((await ids(3)).includes('draft'));
  assert.deepEqual(await ids(4), ['follow_up']);
  db.exec("UPDATE leads SET updated_at='" + now + "' WHERE project_id=1 AND id=4");
  assert.deepEqual(await ids(4), []);
  assert.deepEqual(await ids(5, 3), ['thread', 'book']);
  assert.deepEqual(await ids(5, 2), ['thread']);
  assert.deepEqual(await ids(6, 3), ['close_date', 'next_step']);
  assert.deepEqual(await ids(7), ['reason']);
  assert.deepEqual(await ids(8), ['reason']);
  assert.deepEqual(await ids(9, 3), ['revisit']);
});

test('No company or project access leaks, no chat in View as, archived reads return 409', async (t) => {
  const { app, get, db, lead, suggestions } = fixture(t);
  lead(1, 'ASSIGNED');
  await get('assistant/suggestions?company_id=99').expect(404);
  await get('assistant/suggestions?company_id=bad').expect(400);
  await request(app).get('/api/projects/2/assistant/suggestions').set(headers(2)).expect(404);
  await request(app).post('/api/admin/view-as').set(headers(1)).send({ account_id: 2 }).expect(200);
  const viewed = await suggestions('leads', 1, 1);
  assert.ok(viewed.items.length && viewed.items.every((i) => i.kind === 'link' && !i.uses_ai));
  await request(app).get('/api/projects/2/assistant/suggestions').set(headers(1)).expect(404);
  db.exec("UPDATE projects SET archived_at='" + now + "' WHERE id IN (1,2)");
  for (const page of ['suggestions', 'brief']) {
    await request(app)
      .get('/api/projects/2/assistant/' + page)
      .set(headers(1))
      .expect(404);
    await get('assistant/' + page).expect(409);
  }
  await get('assistant/suggestions?view=leads', 3).expect(409);
});

test('Suggestion rows render a count, a hash link, and a separate opt-in AI button with tips', async () => {
  const hooks = registerHooks({
    load(url, ctx, next) {
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      return next(url, ctx);
    },
  });
  const { SuggestionRows } = await import('../src/assistant/SuggestedHere');
  hooks.deregister();
  const data: Suggestions = {
    scope: 'record',
    title: 'For Acme',
    items: [
      {
        id: 'tasks',
        kind: 'link',
        title: 'Tasks',
        count: 500,
        truncated: true,
        reason: 'Overdue',
        href: '#projects/1/tasks',
        uses_ai: false,
      },
      {
        id: 'why',
        kind: 'ask',
        title: 'Why now?',
        prompt: 'Why now?',
        reason: 'Review',
        uses_ai: true,
      },
    ],
  };
  const html = renderToStaticMarkup(
    createElement(SuggestionRows, { data, company: 1, ask: () => assert.fail('sent on render') }),
  );
  for (const text of [
    'For Acme',
    'Tasks (500+)',
    'Overdue',
    'href="#projects/1/tasks"',
    'Uses AI',
    'assistant.ask_suggestion',
    'assistant.open_suggestion',
  ])
    assert.ok(html.includes(text), text);
  assert.match(
    renderToStaticMarkup(
      createElement(SuggestionRows, { data: { ...data, items: [] }, company: 1 }),
    ),
    /No suggestions/,
  );
});

test('upgrading the Inbox installs the covering sequence-reply index idempotently', (t) => {
  const { db } = fixture(t);
  db.exec('DROP INDEX enrollments_reply');
  installInboxSchema(db);
  installInboxSchema(db);
  const plan = db
    .prepare(
      `EXPLAIN QUERY PLAN SELECT 1 FROM incoming_messages i
    WHERE i.project_id=? AND EXISTS (SELECT 1 FROM funnel_enrollments e
    WHERE e.project_id=i.project_id AND e.lead_id=i.lead_id
    AND e.recipient=lower(trim(i.from_email)) AND i.received_at>=e.created_at)`,
    )
    .all(1);
  assert.match(
    JSON.stringify(plan),
    /COVERING INDEX enrollments_reply .*project_id=\? AND lead_id=\? AND recipient=\? AND created_at</,
  );
});

test('call counts read bookings without constructing unrelated Sales queues', async (t) => {
  const { db, suggestions, lead } = fixture(t);
  lead(1, 'REPLIED');
  db.exec(`INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at)
    VALUES(1,1,'Discuss','NOTE','Manager','${old}')`);
  const prepared = t.mock.method(db, 'prepare');
  assert.deepEqual((await suggestions('calls', 3)).items, []);
  const queries = prepared.mock.calls.map((c) => String(c.arguments[0])).join('\n');
  assert.match(queries, /FROM sales_calls c/);
  assert.doesNotMatch(queries, /FROM brands|FROM deals|FROM opportunities|h\.note/);
});

test('filtered Sales booking slots retain other calls, including after owner release', async (t) => {
  const { lead, db, get, check, app, suggestions } = fixture(t);
  lead(1, 'CALL_BOOKED');
  lead(2, 'CALL_BOOKED');
  db.exec(`INSERT INTO sales_handoffs(project_id,lead_id,note,source,owner_id,given_by,given_at)
    VALUES(1,1,'Discuss','NOTE',3,'Manager','${old}'),(1,2,'Discuss','NOTE',3,'Manager','${old}');
    INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,created_by_id,created_by,created_at)
    VALUES(1,1,'2026-12-17T09:00:00Z','PHONE',3,3,'Sales','${old}'),
    (1,2,'2026-12-17T10:30:00Z','PHONE',3,3,'Sales','${old}');`);
  for (const user of [1, 3]) {
    const { body } = await get('sales?focus=outcomes&tab=call', user).expect(200);
    assert.equal(body.rows.length, 1);
    assert.equal(
      nextWorkingSlots(Date.parse(now), body.working_hours, 1, body.busy_isos)[0].iso,
      '2026-12-17T11:00:00.000Z',
    );
  }
  await request(app)
    .put('/api/projects/1/leads/1/sales/owner')
    .set(headers(1))
    .send({ account_id: null, updated_at: null })
    .expect(200);
  for (const user of [1, 3]) {
    await check('calls', { outcomes: 1, booked_today: 1 }, user);
    assert.ok((await suggestions('leads', user, 1)).items.some((i) => i.id === 'outcome'));
    const { body } = await get('leads/1/sales', user).expect(200);
    assert.equal(body.step, 'call');
  }
});

test('company plan and suggestions follow scheduled steps, pauses, call tasks and stops', async (t) => {
  const { lead, db, suggestions, get } = fixture(t);
  lead(1, 'CONTACTED');
  async function companyAction() {
    const { body } = await get('leads/1', 2).expect(200);
    return flowGuide(flowInputFromLead(body, []), { role: 'researcher', id: 2 }).action?.label;
  }
  const due = async () =>
    (await suggestions('leads', 2, 1)).items.find((i) => i.id === 'follow_up')?.title;
  db.exec(`INSERT INTO funnels(id,project_id,name,status,steps_json,created_at,created_by)
    VALUES(1,1,'Wave','ACTIVE','[{"delay_days":0},{"delay_days":7,"channel":"email"},{"delay_days":2,"channel":"call"}]','${old}','Manager');
    INSERT INTO funnel_enrollments(id,project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,next_step,next_send_at,created_at,updated_at)
    VALUES(1,1,1,1,'a@example.org',1,2,1,'Manager',1,${Date.parse(now) + 1},'${old}','${now}')`);
  assert.equal(await due(), undefined);
  const update = (set: string) =>
    db.exec('UPDATE funnel_enrollments SET ' + set + ' WHERE project_id=1 AND id=1');
  update('next_send_at=' + Date.parse(now));
  assert.equal(await due(), 'Follow up by email');
  assert.equal(await companyAction(), 'Follow up by email');
  db.exec(
    "INSERT INTO email_suppressions(recipient,reason,created_at) VALUES('a@example.org','Opted out','now')",
  );
  assert.equal(await due(), undefined);
  db.exec("DELETE FROM email_suppressions WHERE recipient='a@example.org'");
  update("paused_at='" + old + "'");
  assert.equal(await due(), undefined);
  const paused = await get('leads/1/contact-plan', 2).expect(200);
  assert.equal(paused.body.steps[1].state, 'waiting');
  assert.equal(await companyAction(), undefined);
  update('paused_until=' + Date.parse(now));
  assert.equal(await due(), 'Follow up by email');
  db.exec("UPDATE funnels SET status='PAUSED' WHERE project_id=1 AND id=1");
  assert.equal(await due(), undefined);
  db.exec("UPDATE funnels SET status='ACTIVE' WHERE project_id=1 AND id=1");
  update('next_step=2,paused_at=NULL');
  assert.equal(await due(), 'Make and log a follow-up call');
  assert.equal(await companyAction(), 'Make a call');
  update("next_step=3,status='COMPLETED'");
  assert.equal(await due(), undefined);
  db.exec(`INSERT INTO sequence_tasks(project_id,lead_id,enrollment_id,funnel_id,step,kind,title,assignee_id,due_at,created_at)
    VALUES(1,1,1,1,2,'CALL','Call',2,0,'${old}')`);
  assert.equal(await due(), 'Make and log a follow-up call');
  update("status='STOPPED'");
  assert.equal(await due(), undefined);
});

test('decisive outcomes and wrong contacts suppress rhythm follow-ups', async (t) => {
  const { db, lead, suggestions } = fixture(t);
  let id = 0;
  for (const outcome of [
    'INTERESTED',
    'NOT_INTERESTED',
    'MEETING_BOOKED',
    'WRONG_CONTACT',
    'NO_ANSWER',
  ]) {
    lead(++id, 'CONTACTED');
    db.prepare(
      "INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at) VALUES(1,?,?,'','Manager',?)",
    ).run(id, outcome, old);
    assert.equal(
      (await suggestions('leads', 2, id)).items.some((i) => i.id === 'follow_up'),
      outcome === 'NO_ANSWER',
      outcome,
    );
  }
});

test('Pipeline table pages and Companies drill-down retain the deal filter, counting unique leads', async (t) => {
  const { db, lead, get } = fixture(t);
  for (let i = 1; i <= 4; i++) lead(i, 'PROPOSAL');
  db.exec(`INSERT INTO opportunities(project_id,lead_id,name,stage,expected_close_date,created_at,updated_at)
    VALUES(1,1,'A','OPEN','2026-12-12','${old}','${old}'),(1,1,'B','OPEN','2026-12-11','${old}','${old}'),
    (1,2,'C','OPEN','2026-12-16','${old}','${old}'),(1,3,'D','OPEN','2026-12-18','${old}','${old}')`);
  const facets = parseFacetParams('?focus=past_close&lead_status=PROPOSAL&sort=name_asc');
  const url = readRoute(leadsFilterLink(1, facets));
  assert.equal(new URLSearchParams(url.query).get('focus'), 'past_close');
  const params = new URLSearchParams(facetParams(parseFacetParams(url.query)));
  for (const page of [1, 2]) {
    const { body } = await get('leads?' + params + '&page_size=1&page=' + page, 3).expect(200);
    assert.equal(body.total, 2);
    assert.equal(body.leads[0].id, page);
  }
  const board = await get('pipeline-board?' + params + '&stage=PROPOSAL&offset=1', 3).expect(200);
  assert.equal(board.body.columns[0].count, 3);
  assert.equal(board.body.columns[0].cards.length, 2);
});

test('Pipeline and Sales views restore only filters valid for their own page', async (t) => {
  const { app, get } = fixture(t);
  for (const [page, focus, invalid] of [
    ['pipeline', 'proposals', 'outcomes'],
    ['sales', 'outcomes', 'idle'],
  ]) {
    const save = (value: string) =>
      request(app)
        .post('/api/projects/1/saved-views')
        .set(headers(1))
        .send({
          page,
          name: 'Follow up',
          filters: { focus: value, ...(page === 'sales' && { tab: 'call', who: 'all' }) },
        });
    await save(invalid).expect(400);
    await save(focus).expect(201);
    const { body } = await get('saved-views?page=' + page).expect(200);
    assert.equal(body[0].filters.focus, focus);
    assert.equal(
      focusedList(page as 'pipeline' | 'sales', new URLSearchParams(body[0].filters).toString())
        ?.query,
      'focus=' + focus,
    );
  }
});

test('new company signals match normalized names, sites and imported aliases in batches', async (t) => {
  const { db, lead, suggestions, get } = fixture(t);
  lead(1, 'ASSIGNED');
  db.exec(`UPDATE leads SET name_key='acme', website_key='known.org' WHERE project_id=1 AND id=1;
    INSERT INTO lead_field_history(project_id,lead_id,field,previous_value,new_value,origin,changed_at,changed_by)
    VALUES(1,1,'name','','Old Name','import','${old}','Manager');
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1002)
    INSERT INTO signals(project_id,source,url,title,captured_at,text,company_name,company_website,quote,status,created_by)
    SELECT 1,'linkedin','https://example.org/'||i,'','${old}','',
      CASE i WHEN 1 THEN 'Foreign' WHEN 1002 THEN 'New company' ELSE 'Acme GmbH' END,'','','NEW','Manager' FROM n;
    UPDATE signals SET company_name='OLD NAME' WHERE project_id=1 AND id=2;
    UPDATE signals SET company_name='Web', company_website='https://www.known.org/' WHERE project_id=1 AND id=3;`);
  const prepared = t.mock.method(db, 'prepare');
  const { items } = await suggestions('signals', 2);
  assert.equal(items.find((i) => i.id === 'new_companies')?.count, 2);
  const { body } = await get('signals?focus=new_companies', 2).expect(200);
  assert.deepEqual(
    body.signals.map((s: { company_name: string }) => s.company_name),
    ['New company', 'Foreign'],
  );
  const probes = prepared.mock.calls.filter((c) =>
    String(c.arguments[0]).includes('lead_field_history'),
  );
  assert.equal(probes.length, 2);
});

test('over 500 callbacks and tasks advertise only the accessible rows', async (t) => {
  const { lead, db, check, suggestions } = fixture(t);
  db.transaction(() => {
    for (let i = 100; i < 601; i++) lead(i, 'CONTACTED');
    db.exec(`INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at,next_action_at)
      SELECT 1,id,'CALLBACK','','Manager','${old}','2026-12-16' FROM leads WHERE project_id=1;
      INSERT INTO tasks(project_id,lead_id,owner_id,title,due_at,created_by_id,created_by,created_at,updated_at)
      SELECT 1,id,2,'Work','${old}',1,'Manager','${old}','${old}' FROM leads WHERE project_id=1;`);
  })();
  await check('calls', { callbacks_late: 500 }, 2);
  await check('tasks', { overdue: 500 }, 2);
  for (const view of ['calls', 'tasks'])
    assert.equal((await suggestions(view, 2)).items[0].truncated, true);
  db.exec("UPDATE leads SET archived_at='" + now + "' WHERE project_id=1 AND id=100");
  for (const view of ['calls', 'tasks'])
    assert.equal((await suggestions(view, 2)).items[0].truncated, undefined);
});

test('first contact excludes ambiguous or prior deliveries on both company surfaces', async (t) => {
  const { lead, db, check, suggestions } = fixture(t);
  let id = 0;
  for (const status of ['UNKNOWN', 'SENDING', 'SENT', 'BLOCKED', 'FAILED']) {
    lead(++id, 'QUALIFIED');
    const recipient = 'buyer' + id + '@example.org';
    db.prepare('UPDATE leads SET contact_email=? WHERE project_id=1 AND id=?').run(recipient, id);
    db.prepare(
      'INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at) VALUES(?,1,?,?,?,1)',
    ).run(status, id, recipient, status);
    assert.equal(
      (await suggestions('leads', 2, id)).items.some((i) => i.id === 'draft'),
      id > 3,
    );
  }
  await check('leads', { first_contact: 2 }, 2);
  // Three counted deliveries to the same address also block a different company's draft.
  db.exec("UPDATE email_deliveries SET recipient='buyer4@example.org' WHERE project_id=1");
  assert.ok(!(await suggestions('leads', 2, 4)).items.some((i) => i.id === 'draft'));
});

test('released Assigned companies must be taken or assigned before checking', async (t) => {
  const { lead, app, suggestions } = fixture(t);
  lead(1, 'ASSIGNED');
  const assign = (account_id: number | null) =>
    request(app)
      .put('/api/projects/1/leads/1/assignment')
      .set(headers(2))
      .send({ account_id })
      .expect(200);
  await assign(null);
  for (const user of [1, 2]) {
    const { items } = await suggestions('leads', user, 1);
    assert.equal(items[0].title, user === 1 ? 'Assign this company' : 'Take this company');
    assert.ok(!items.some((i) => i.id === 'check'));
  }
  await assign(2);
  assert.equal((await suggestions('leads', 2, 1)).items[0].id, 'check');
});

test('the rendered Pipeline link and saved facets carry focus, and Sales opens the Call tab', async () => {
  const hooks = registerHooks({
    load(url, ctx, next) {
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      return next(url, ctx);
    },
  });
  try {
    const { default: Pipeline } = await import('../src/Pipeline');
    const { default: SalesLeads } = await import('../src/SalesLeads');
    const { viewFacets, viewFilters } = await import('../src/SavedViews');
    const props = {
      project: { id: 1 } as Project,
      user: { id: 1, role: 'admin' } as User,
      refresh: 0,
    };
    const query = 'focus=past_close&lead_status=PROPOSAL';
    const pipeline = renderToStaticMarkup(createElement(Pipeline, { ...props, query }));
    assert.match(pipeline, /href="#projects\/1\/leads\?focus=past_close&amp;lead_status=PROPOSAL"/);
    const facets = parseFacetParams(query);
    assert.deepEqual(
      viewFacets({ filters: viewFilters(facets), columns: [], sort: facets.sort }),
      facets,
    );
    const sales = renderToStaticMarkup(
      createElement(SalesLeads, {
        ...props,
        query: 'focus=outcomes',
        onChange: () => {},
        notify: () => {},
      }),
    );
    assert.match(sales, /Calls awaiting an outcome/);
    assert.match(sales, /Review the handoff, then record the call result/);
  } finally {
    hooks.deregister();
  }
});
