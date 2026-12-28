import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { DailyListData, DailyListStatus } from '../shared/daily-list';

const noAi: Generate = async () => {
  throw new Error('This suite must never call a provider.');
};

type Method = 'get' | 'post' | 'put';
type Caller = (method: Method, url: string, body?: object) => request.Test;
const host = 'daily-list.example.com';

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string): Caller {
  return (method, url, body) => {
    const r = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? r : r.send(body);
  };
}

const TODAY = '2030-01-10';
const YESTERDAY = '2030-01-09';
const OLDER = '2030-01-05';

/**
 * One project with a Manager, two BDAs, a Sales person and a BDA outside the project.
 * The clock is fixed far ahead of the real clock, so rows the API writes while creating the
 * fixture (with the real time) always fall before every hand-out day.
 */
async function fixture(t: TestContext) {
  const nowMs = Date.parse(TODAY + 'T10:00:00.000Z');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-daily-list-'));
  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    generate: noAi,
    sendMail: async () => undefined,
    runJobs: false,
    clock: () => nowMs,
  });
  t.after(() => {
    instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { db } = instance;

  const adminAgent = request.agent(instance.app);
  const setup = await makeCaller(adminAgent, '')('post', '/auth/setup', {
    name: 'Mira Manager',
    username: 'daily-manager',
    password: 'Disposable-daily-manager-2030',
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token);
  const created = await admin('post', '/projects', { name: 'Daily project' });
  assert.equal(created.status, 201, created.text);
  const projectId = created.body.id as number;

  const account = async (name: string, username: string, role: 'researcher' | 'sales', member = true) => {
    const password = `Disposable-${username}-2030`;
    const res = await admin('post', '/users', { name, username, password, role });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (member) {
      const assigned = await admin('put', `/users/${id}/projects`, { project_ids: [projectId] });
      assert.equal(assigned.status, 200, assigned.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCaller(agent, '')('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return { id, name, call: makeCaller(agent, login.body.csrf_token) };
  };
  const bda1 = await account('Bina BDA', 'daily-bda1', 'researcher');
  const bda2 = await account('Cyrus BDA', 'daily-bda2', 'researcher');
  const sales = await account('Sami Sales', 'daily-sales', 'sales');
  const outsider = await account('Omar Outside', 'daily-outsider', 'researcher', false);

  const leads: Record<string, number> = {};
  const company = async (key: string, score: number | null, country = 'Germany') => {
    const res = await admin('post', `/projects/${projectId}/leads`, {
      name: `Company ${key}`,
      country,
      website: `https://company-${key.toLowerCase()}.example`,
    });
    assert.equal(res.status, 201, res.text);
    leads[key] = res.body.id as number;
    db.prepare('UPDATE leads SET score=? WHERE project_id=? AND id=?').run(score, projectId, leads[key]);
    // Every handed-out company had a standing check, made well before any hand-out day.
    check(key, 'checked', '2029-12-01T09:00:00.000Z');
    return leads[key];
  };
  const check = (key: string, result: 'checked' | 'failed' | 'unclear', at: string, voided?: string) =>
    db
      .prepare(
        `INSERT INTO company_checks(project_id,lead_id,result,name,website_key,country,recipients_json,
          evidence_json,reason,method,checked_by,checked_at,voided_at,void_reason)
         SELECT project_id,id,?,name,website_key,country,'[]','[]',?,'person',1,?,?,?
         FROM leads WHERE project_id=? AND id=?`,
      )
      .run(result, result === 'checked' ? '' : 'Could not confirm.', at, voided ?? null,
        voided ? 'Company details changed.' : null, projectId, leads[key]);
  const handOut = (key: string, day: string, accountId: number) =>
    db
      .prepare('INSERT INTO daily_share_assignments(project_id,day,lead_id,account_id) VALUES (?,?,?,?)')
      .run(projectId, day, leads[key], accountId);
  const comment = (key: string, at: string) =>
    db
      .prepare(
        `INSERT INTO lead_comments(project_id,lead_id,author_id,author,body,created_at)
         VALUES (?,?,?,?,?,?)`,
      )
      .run(projectId, leads[key], bda1.id, bda1.name, 'Called reception.', at);
  const stage = (key: string, to: string, at: string, cause: 'system' | 'person') =>
    db
      .prepare(
        `INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(projectId, leads[key], to === 'ASSIGNED' ? 'NEW' : 'ASSIGNED', to,
        cause === 'system' ? null : bda1.id, cause === 'system' ? 'IMT' : bda1.name, at, cause);

  return {
    db, projectId, leads, admin, bda1, bda2, sales, outsider,
    company, check, handOut, comment, stage,
  };
}

const list = async (caller: Caller, projectId: number, query = '') => {
  const res = await caller('get', `/projects/${projectId}/daily-list${query}`);
  assert.equal(res.status, 200, res.text);
  return res.body as DailyListData;
};
const statusOf = (data: DailyListData) =>
  Object.fromEntries(data.rows.map((row) => [row.name.replace('Company ', ''), row.status]));

test('daily list: rows per role, default day and each status label', async (t) => {
  const f = await fixture(t);
  const { db, projectId, leads, bda1, bda2, sales } = f;

  // Today: BDA 1 gets C, D, E, F, G, K and the archived L, BDA 2 gets H, Sales gets S.
  for (const [key, score] of [['C', 90], ['D', 80], ['E', 70], ['F', 60], ['G', 50], ['K', 40], ['L', 30], ['H', 85], ['S', 75]] as const)
    await f.company(key, score);
  await f.company('A', null, 'France'); // yesterday, BDA 1
  await f.company('B', 65); // yesterday, BDA 2
  await f.company('I', 55); // older day, BDA 1
  await f.company('M', 45); // older day, BDA 1
  for (const key of ['C', 'D', 'E', 'F', 'G', 'K', 'L']) f.handOut(key, TODAY, bda1.id);
  f.handOut('H', TODAY, bda2.id);
  f.handOut('S', TODAY, sales.id);
  f.handOut('A', YESTERDAY, bda1.id);
  f.handOut('B', YESTERDAY, bda2.id);
  f.handOut('I', OLDER, bda1.id);
  f.handOut('M', OLDER, bda1.id);
  db.prepare('UPDATE leads SET archived_at=? WHERE id=?').run('2030-01-10T05:00:00.000Z', leads.L);

  // Today's day starts at 2030-01-09T20:00Z in the workspace zone (Asia/Dubai).
  // C: the hand-out's own move to Assigned and a comment made before the day are not work.
  f.stage('C', 'ASSIGNED', '2030-01-10T04:00:00.000Z', 'system');
  f.comment('C', '2030-01-09T10:00:00.000Z');
  // D: a comment. E: a call. F: a person's stage move.
  f.comment('D', '2030-01-10T06:00:00.000Z');
  db.prepare(
    `INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by_id,created_by,created_at)
     VALUES (?,?,'NO_ANSWER','',?,?,?)`,
  ).run(projectId, leads.E, bda1.id, bda1.name, '2030-01-10T07:00:00.000Z');
  f.stage('F', 'QUALIFIED', '2030-01-10T08:00:00.000Z', 'person');
  // G: the latest check is unclear. Needs repair wins over the comment.
  f.check('G', 'unclear', '2029-12-02T09:00:00.000Z');
  f.comment('G', '2030-01-10T06:30:00.000Z');
  // K: the latest check was cancelled afterwards.
  f.check('K', 'checked', '2029-12-03T09:00:00.000Z', '2029-12-04T09:00:00.000Z');
  // H: research found the website moved and nobody kept or accepted the move.
  db.prepare(
    `INSERT INTO website_moves(project_id,lead_id,previous,website,source_url,evidence,kept)
     SELECT project_id,id,website,'https://company-h-new.example','https://company-h.example/news','We moved.',0
     FROM leads WHERE id=?`,
  ).run(leads.H);
  // A website move someone already kept is not a repair (B, yesterday).
  db.prepare(
    `INSERT INTO website_moves(project_id,lead_id,previous,website,source_url,evidence,kept)
     SELECT project_id,id,website,'https://company-b-new.example','https://company-b.example/news','We moved.',1
     FROM leads WHERE id=?`,
  ).run(leads.B);
  // Older day starts at 2030-01-04T20:00Z. I: a comment before it. M: a contact added later on.
  f.comment('I', '2030-01-04T12:00:00.000Z');
  db.prepare(
    `INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role_category,source_url,evidence,created_at,created_by)
     VALUES (?,?,'Ada Buyer','ada buyer','purchasing','https://company-m.example/team','Ada Buyer, purchasing',?,?)`,
  ).run(projectId, leads.M, '2030-01-07T09:00:00.000Z', bda1.name);

  // Manager: every person's rows, default day is the latest day with hand-outs (today).
  const manager = await list(f.admin, projectId);
  assert.equal(manager.today, TODAY);
  assert.equal(manager.yesterday, YESTERDAY);
  assert.deepEqual(manager.days, [TODAY, YESTERDAY, OLDER]);
  assert.equal(manager.day, TODAY);
  assert.equal(manager.person, 'all');
  assert.deepEqual(manager.people.map((p) => p.name), ['Bina BDA', 'Cyrus BDA', 'Sami Sales']);
  assert.deepEqual(statusOf(manager), {
    C: 'not_started',
    D: 'in_progress',
    E: 'in_progress',
    F: 'in_progress',
    G: 'needs_repair',
    K: 'needs_repair',
    H: 'needs_repair',
    S: 'not_started',
  } satisfies Record<string, DailyListStatus>);
  // Highest score first; the archived company is left out.
  assert.deepEqual(manager.rows.map((r) => r.name), [
    'Company C', 'Company H', 'Company D', 'Company S', 'Company E', 'Company F', 'Company G', 'Company K',
  ]);
  assert.deepEqual(manager.counts, { not_started: 2, in_progress: 3, needs_repair: 3 });
  const h = manager.rows.find((r) => r.name === 'Company H')!;
  assert.deepEqual(h, {
    lead_id: leads.H, name: 'Company H', country: 'Germany', score: 85,
    handed_to: 'Cyrus BDA', status: 'needs_repair',
  });
  // No contact details of any kind.
  for (const row of manager.rows)
    assert.deepEqual(Object.keys(row).sort(), ['country', 'handed_to', 'lead_id', 'name', 'score', 'status']);

  // Manager filters one person, or another day.
  const onlyBda2 = await list(f.admin, projectId, `?person=${bda2.id}`);
  assert.equal(onlyBda2.person, bda2.id);
  assert.deepEqual(onlyBda2.rows.map((r) => r.name), ['Company H']);
  assert.deepEqual(onlyBda2.counts, { not_started: 0, in_progress: 0, needs_repair: 1 });
  assert.deepEqual(statusOf(await list(f.admin, projectId, `?day=${YESTERDAY}&person=all`)), {
    B: 'not_started',
    A: 'not_started',
  });
  assert.deepEqual(statusOf(await list(f.admin, projectId, `?day=${OLDER}`)), {
    I: 'not_started',
    M: 'in_progress',
  });
  const empty = await list(f.admin, projectId, '?day=2030-01-01');
  assert.equal(empty.day, '2030-01-01');
  assert.deepEqual(empty.rows, []);

  // BDA: only their own rows and days, whatever person says, and no person list.
  const own = await list(bda1.call, projectId, `?person=${bda2.id}`);
  assert.equal(own.person, bda1.id);
  assert.deepEqual(own.people, []);
  assert.deepEqual(own.days, [TODAY, YESTERDAY, OLDER]);
  assert.equal(own.day, TODAY);
  assert.deepEqual(own.rows.map((r) => r.name), [
    'Company C', 'Company D', 'Company E', 'Company F', 'Company G', 'Company K',
  ]);
  assert.ok(own.rows.every((r) => r.handed_to === 'Bina BDA'));
  const other = await list(bda2.call, projectId, '?person=all');
  assert.deepEqual(other.days, [TODAY, YESTERDAY]);
  assert.deepEqual(other.rows.map((r) => r.name), ['Company H']);
  assert.deepEqual(statusOf(await list(bda2.call, projectId, `?day=${YESTERDAY}`)), {
    B: 'not_started',
  });
  // A BDA asking for a day with nothing of theirs gets an empty list, not someone else's rows.
  assert.deepEqual((await list(bda1.call, projectId, `?day=${YESTERDAY}`)).rows.map((r) => r.name), [
    'Company A',
  ]);

  // Sales: only their own rows.
  const salesView = await list(sales.call, projectId, `?person=${bda1.id}`);
  assert.equal(salesView.person, sales.id);
  assert.deepEqual(salesView.days, [TODAY]);
  assert.deepEqual(salesView.rows.map((r) => r.name), ['Company S']);
  assert.deepEqual(salesView.people, []);
});

test('daily list: project access, empty projects and input checks', async (t) => {
  const f = await fixture(t);
  const { projectId, outsider, bda1 } = f;

  // The same membership answer as the company routes.
  const hidden = await outsider.call('get', `/projects/${projectId}/daily-list`);
  assert.equal(hidden.status, 404, hidden.text);
  assert.equal((await f.admin('get', '/projects/999999/daily-list')).status, 404);

  const none = await list(bda1.call, projectId);
  assert.deepEqual(none.days, []);
  assert.equal(none.day, null);
  assert.deepEqual(none.rows, []);
  assert.deepEqual(none.counts, { not_started: 0, in_progress: 0, needs_repair: 0 });

  for (const query of ['?day=2030-1-10', '?day=2030-02-30', '?day=today'])
    assert.equal((await f.admin('get', `/projects/${projectId}/daily-list${query}`)).status, 400, query);
  assert.equal((await f.admin('get', `/projects/${projectId}/daily-list?person=me`)).status, 400);
  // A BDA's person value is ignored rather than refused.
  assert.equal((await bda1.call('get', `/projects/${projectId}/daily-list?person=me`)).status, 200);
});
