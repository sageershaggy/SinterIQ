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
import { focusedList, readRoute } from '../src/navigation';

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
  assert.deepEqual(await ids(1), ['assign', 'check', 'details', 'why']);
  assert.deepEqual(await ids(1, 3), []);
  lead(10, 'ASSIGNED', 1);
  assert.ok(!(await ids(10, 2)).includes('check'));
  const checkLink = (await suggestions('leads', 1, 1)).items.find((i) => i.id === 'check')!;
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
  db.exec("UPDATE projects SET archived_at='" + now + "' WHERE id=1");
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
        count: 2,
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
    'Tasks (2)',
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
