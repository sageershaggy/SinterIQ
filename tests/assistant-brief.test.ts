import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp, getProject } from '../server/app';
import { rankDay, readBrief } from '../server/assistant/brief';
import { passwordHash } from '../server/auth';
import type { DayBrief, DayItem } from '../shared/assistant';
import { facetParams, parseFacetParams, parseTimeZone } from '../shared/lead-filters';
import { salesSteps, type SalesLeadRow } from '../shared/sales';
import type { User } from '../shared/types';
import { leadLink, readRoute } from '../src/navigation';

const today = '2026-12-17';
const tz = parseTimeZone('Asia/Dubai')!;
const manager: User = { id: 1, name: 'Manager', username: 'manager', role: 'admin' };
const bda: User = { id: 2, name: 'Sam', username: 'sam', role: 'researcher' };
const sales: User = { id: 3, name: 'Sales', username: 'sales', role: 'sales' };
const head = (lead_id: number, name: string, count = 1) => ({ first: { lead_id, name }, count });
const base = { companies: 12, inbox_waiting: 0 };

function checkOrder(brief: DayBrief, ids: string[]) {
  assert.equal(brief.empty, null);
  assert.deepEqual(
    brief.top.map((item) => item.id),
    ids.slice(0, 3),
  );
  assert.deepEqual(
    brief.more.map((item) => item.id),
    ids.slice(3),
  );
  return [...brief.top, ...brief.more];
}

test('BDA ranks all seven queues, preserves plain names and opens the first company', () => {
  const queues = {
    to_hand_over: head(1, 'A <"B">', 3),
    calls_due: 1,
    review_check: head(2, 'Two'),
    first_email: head(3, 'Three'),
    choose_brand: head(4, 'Four'),
    to_check: head(5, 'Five', 60),
  };
  const brief = rankDay({ ...base, inbox_waiting: 2, bda: queues }, bda, today, 7, tz);
  const items = checkOrder(brief, [
    'replies',
    'hand_over',
    'calls_due',
    'review_check',
    'first_email',
    'choose_brand',
    'to_check',
  ]);
  assert.deepEqual(
    items.map((item) => item.title),
    [
      'Answer 2 replies',
      `Review A <"B">'s reply`,
      'Make 1 call',
      'Decide on Two',
      'Send the first email to Three',
      'Choose a brand for Four',
      'Check Five',
    ],
  );
  assert.deepEqual(
    items.map((item) => item.reason),
    [
      'People are waiting for an answer.',
      'If they are interested, give them to Sales. 2 more like this.',
      'Due today or late.',
      'The check is finished and needs your decision.',
      'Qualified and ready to contact.',
      'It is needed before the first email.',
      'Next on your list. 59 more like this.',
    ],
  );
  assert.deepEqual(
    items.filter((item) => item.action === 'Open').map((item) => item.href),
    [1, 2, 3, 4, 5].map((id) => leadLink(7, id)),
  );
  assert.equal(items[6].count, 60);
  assert.equal(items[0].href, '#projects/7/inbox');
  assert.equal(items[2].href, '#projects/7/calls');
  const plural = rankDay({ ...base, bda: { ...queues, calls_due: 8 } }, bda, today, 7, tz);
  assert.equal(plural.top[1].title, 'Make 8 calls');
});

test('a call missed on an earlier day names that day', () => {
  const none = { count: 0, first: null };
  const queues = {
    overdue: { ...head(1, 'One'), at: '2026-12-15T11:30:00Z' },
    later_today: { ...none, at: null },
    take: none,
    book: none,
    offer: none,
  };
  const [item] = rankDay({ ...base, sales: queues }, sales, today, 7, tz).top;
  assert.match(item.reason, /^This was booked for .*15.*, 15:30\.$/);
});

test('Sales ranks calls in Dubai time before the three Sales lists', () => {
  const queues = {
    overdue: { ...head(1, 'One'), at: '2026-12-16T21:05:00Z' },
    later_today: { ...head(2, 'Two', 2), at: '2026-12-17T11:30:00Z' },
    take: head(3, 'Three', 4),
    book: head(4, 'Four'),
    offer: head(5, 'Five'),
  };
  const items = checkOrder(rankDay({ ...base, sales: queues }, sales, today, 7, tz), [
    'overdue_call',
    'call_today',
    'take',
    'book_call',
    'offer',
  ]);
  assert.deepEqual(
    items.map((item) => item.title),
    [
      'Call One',
      'Call Two at 15:30',
      'Take Three',
      'Book a call with Four',
      'Follow up the offer to Five',
    ],
  );
  assert.deepEqual(
    items.map((item) => item.reason),
    [
      'This was booked for 01:05.',
      'Booked for today. 1 more like this.',
      'No Sales person has them yet. 3 more like this.',
      'Given to you and not booked yet.',
      'Waiting for an answer.',
    ],
  );
  assert.deepEqual(
    items.map((item) => item.href),
    [
      leadLink(7, 1),
      leadLink(7, 2),
      '#projects/7/sales?tab=new&who=all',
      '#projects/7/sales?tab=schedule&who=mine',
      '#projects/7/sales?tab=offer&who=mine',
    ],
  );
  const offset = rankDay({ ...base, sales: queues }, sales, today, 7, parseTimeZone('-210')!);
  assert.equal(offset.top[1].title, 'Call Two at 08:00');
});

test('Manager ranks waiting companies, replies, assignments and the oldest check', () => {
  for (const count of [1, 3]) {
    const queues = {
      waiting_for_sales: head(1, 'One', count),
      no_person: head(2, 'Two', count),
      slowest_bda: { account_id: 2, name: 'Sam', count, oldest: '2026-12-15T22:30:00Z' },
    };
    const items = checkOrder(
      rankDay({ ...base, inbox_waiting: count, manager: queues }, manager, today, 7, tz),
      ['waiting_for_sales', 'replies', 'no_person', 'slowest_bda'],
    );
    assert.deepEqual(
      items.map((item) => item.title),
      count === 1
        ? [
            'One needs a Sales person',
            'Answer 1 reply',
            'Assign 1 company',
            'Sam has 1 company to check',
          ]
        : [
            '3 companies need a Sales person',
            'Answer 3 replies',
            'Assign 3 companies',
            'Sam has 3 companies to check',
          ],
    );
    assert.deepEqual(
      items.map((item) => item.reason),
      [
        'Nobody in Sales has taken them.',
        'People are waiting for an answer.',
        'Nobody is working on them.',
        'The oldest has waited since 16 Dec.',
      ],
    );
    assert.deepEqual(
      items.map((item) => item.href),
      [
        '#projects/7/sales?tab=new&who=all',
        '#projects/7/inbox',
        '#projects/7/leads?assignee=none&lead_status=NEW',
        '#projects/7/leads?assignee=2&lead_status=ASSIGNED',
      ],
    );
  }
});

test('empty days distinguish a Manager starting a project from being caught up', () => {
  for (const person of [manager, bda, sales]) {
    for (const companies of [0, 2]) {
      assert.deepEqual(rankDay({ ...base, companies }, person, today, 7, tz), {
        person,
        today,
        top: [],
        more: [],
        empty:
          person === manager && !companies
            ? 'Add your first companies to get started.'
            : 'You are all caught up.',
      });
    }
  }
});

test('list links include every counted company and a booked call follows its caller after reassignment', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-assistant-brief-'));
  const at = '2026-12-16T22:00:00Z';
  const clock = () => Date.parse(at);
  const { db, app } = createApp({ dataDir: dir, runJobs: false, clock });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const password = 'Disposable-brief-2026';
  const hash = await passwordHash(password);
  const colleague = { ...sales, id: 4, username: 'other' };
  for (const user of [manager, bda, sales, colleague]) {
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
      VALUES(?,?,?,?,?,1,?)`,
    ).run(user.id, user.username, user.name, user.role, hash, at);
  }
  db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(7,?,?,?)').run(
    'Project',
    at,
    at,
  );
  db.prepare(
    `INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at)
    SELECT 7,id,'Manager',? FROM accounts WHERE role <> 'admin'`,
  ).run(at);
  for (const [i, stage] of [
    'NEW',
    'ASSIGNED',
    'REPLIED',
    'REPLIED',
    'PROPOSAL',
    'CALL_BOOKED',
    'REPLIED',
  ].entries()) {
    const id = i + 1;
    const name = 'Company ' + id;
    db.prepare(
      `INSERT INTO leads(id,project_id,name,name_key,assigned_to,created_at,updated_at)
      VALUES(?,7,?,?,?,?,?)`,
    ).run(id, name, name, id === 1 ? null : bda.id, at, at);
    if (id > 1)
      db.prepare(
        `INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
      VALUES(7,?,'NEW',?,'Sam',?)`,
      ).run(id, stage, at);
    if (id >= 3)
      db.prepare(
        `INSERT INTO sales_handoffs(project_id,lead_id,note,source,owner_id,given_by,given_at)
      VALUES(7,?,'Interested','NOTE',?,'Sam',?)`,
      ).run(id, id === 3 ? null : id === 7 ? 4 : 3, at);
  }
  db.prepare(
    `INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,created_by_id,created_by,created_at)
    VALUES(7,6,'2026-12-17T10:30:00Z','PHONE',3,3,'Sales',?)`,
  ).run(at);
  db.exec('UPDATE sales_handoffs SET owner_id=4 WHERE project_id=7 AND lead_id=6');
  for (const id of [3, 4]) {
    db.prepare(
      `INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at,next_action_at)
      VALUES(7,?,'CALLBACK','','Sam',?,?)`,
    ).run(id, at, today);
    db.prepare(
      `INSERT INTO incoming_messages(mailbox_project_id,account_key,uid_validity,uid,internet_message_id,
      references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
      VALUES(7,'inbox','1',?,?,'[]','from@example.com','','to@example.com','Reply','',?,7,?,?)`,
    ).run(id, String(id), at, id, at);
  }
  const expected: Record<string, number[]> = {
    replies: [3, 4],
    calls_due: [3, 4],
    waiting_for_sales: [3],
    no_person: [1],
    slowest_bda: [2],
    take: [3],
    book_call: [4],
    offer: [5],
  };
  for (const user of [manager, bda, sales]) {
    const agent = request.agent(app);
    await agent
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send({ username: user.username, password })
      .expect(200);
    const brief = readBrief(db, getProject(db, 7), user, { tz: tz.raw }, clock);
    assert.equal(brief.today, today);
    const items = [...brief.top, ...brief.more];
    if (user === sales) {
      assert.equal(items[0].id, 'call_today');
      assert.equal(items[0].action, 'Open');
      assert.equal(readRoute(items[0].href).leadId, 6);
    }
    async function list(item: DayItem) {
      const { view, projectId, leadId, query } = readRoute(item.href);
      assert.equal(projectId, 7);
      assert.equal(leadId, null);
      const get = async (params: string) =>
        (
          await agent
            .get(`/api/projects/${projectId}/${view}?${params}`)
            .set('X-Requested-With', 'Innovista')
            .expect(200)
        ).body;
      if (view === 'leads') {
        const params = new URLSearchParams(facetParams(parseFacetParams(query)));
        return (await get(params.toString())).leads.map((row: { id: number }) => row.id);
      }
      if (view === 'sales') {
        const params = new URLSearchParams(query);
        const tab = params.get('tab');
        assert.ok(salesSteps.some((step) => step === tab));
        const { rows } = await get('who=' + params.get('who'));
        return rows
          .filter((row: SalesLeadRow) => row.step === tab)
          .map((row: SalesLeadRow) => row.lead_id);
      }
      assert.equal(query, '');
      assert.ok(view === 'inbox' || view === 'calls');
      const rows =
        view === 'inbox' ? (await get('filter=waiting')).items : (await get('assignee=me')).rows;
      return rows.map((row: { lead_id: number }) => row.lead_id);
    }
    const links = items.filter((item) => item.action === 'Show');
    assert.equal(links.length, user === manager ? 4 : user === sales ? 3 : 2);
    for (const item of links) {
      const ids = await list(item);
      assert.equal(item.count, expected[item.id].length);
      for (const id of expected[item.id]) assert.ok(ids.includes(id), item.href);
    }
  }
});
