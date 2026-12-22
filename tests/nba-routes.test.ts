import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import type { NbaReading } from '../shared/nba';
import { daysAgo, headers, nbaFixture, old } from './nba-fixture';

function routes(t: Parameters<typeof nbaFixture>[0]) {
  const f = nbaFixture(t);
  f.lead(5, 'ASSIGNED');
  f.checkRun(5, daysAgo(40));
  f.lead(6, 'REPLIED');
  f.handoff(6, 3);
  const get = (query: string, user = 1, project = 1) =>
    request(f.app).get(`/api/projects/${project}/nba?tz=UTC&${query}`).set(headers(user));
  const dismiss = (body: object, user = 1, project = 1) =>
    request(f.app).post(`/api/projects/${project}/nba/dismiss`).set(headers(user)).send(body);
  const ids = (r: NbaReading) => [r.next, ...r.also].filter(Boolean).map((i) => i!.id);
  return { ...f, get, dismiss, ids };
}

test('route returns 404 for a company the viewer cannot open', async (t) => {
  const { get, db, lead } = routes(t);
  // Another project's company through this project, and a project the BDA is not in.
  await get('type=company&id=99').expect(404);
  await get('type=company&id=99', 2, 2).expect(404);
  await get('type=company&id=12345').expect(404);
  lead(7, 'ASSIGNED');
  db.prepare('UPDATE leads SET archived_at=? WHERE id=7').run(old);
  await get('type=company&id=7').expect(404);
  // A company that was never handed off is not a Sales lead.
  await get('type=sales_lead&id=5', 3).expect(404);
  await get('type=company&id=bad').expect(400);
  await get('type=nope&id=5').expect(400);
  await get('type=page&view=calls').expect(400);
  db.prepare('UPDATE projects SET archived_at=? WHERE id=1').run(old);
  await get('type=company&id=5').expect(409);
});

test('the box reads rules for the viewer, Sales reaches its Sales lead, and Manager views are noted', async (t) => {
  const { get, ids, db } = routes(t);
  const { body } = await get('type=company&id=5', 2).expect(200);
  assert.equal(body.source, 'rules');
  assert.equal(body.next.id, 'check');
  assert.equal(body.next.why, 'The last check is 40 days old.');
  assert.ok(body.next.action.href.startsWith('#projects/1/leads/5/'));
  const sales = (await get('type=sales_lead&id=6', 3).expect(200)).body as NbaReading;
  assert.deepEqual(ids(sales), ['book']);
  const today = (await get('type=page&view=today', 2).expect(200)).body as NbaReading;
  assert.equal(today.source, 'rules');
  assert.equal(db.prepare('SELECT count(*) FROM nba_views').pluck().get(), 0);
  await get('type=company&id=5', 1).expect(200);
  assert.deepEqual(db.prepare('SELECT account_id,record_id FROM nba_views').all(), [
    { account_id: 1, record_id: 5 },
  ]);
});

test('View as is read-only', async (t) => {
  const { get, dismiss, db, ids } = routes(t);
  db.exec('UPDATE sessions SET view_as_account_id=2 WHERE account_id=1');
  const { body } = await get('type=company&id=5').expect(200);
  // The BDA's own candidates, without chat prompts (chat is off in View as).
  assert.ok(ids(body).includes('check'));
  assert.ok(!ids(body).includes('why'));
  await dismiss({ type: 'company', id: 5, candidate_id: 'check' }).expect(403);
  assert.equal(db.prepare('SELECT count(*) FROM nba_dismissed').pluck().get(), 0);
  // Viewing does not count as the Manager opening the company.
  assert.equal(db.prepare('SELECT count(*) FROM nba_views').pluck().get(), 0);
});

test('dismiss hides only for that viewer', async (t) => {
  const { get, dismiss, ids } = routes(t);
  assert.ok(ids((await get('type=company&id=5', 2)).body).includes('check'));
  await dismiss({ type: 'company', id: 5, candidate_id: 'check' }, 2).expect(200);
  assert.ok(!ids((await get('type=company&id=5', 2)).body).includes('check'));
  assert.ok(ids((await get('type=company&id=5', 1)).body).includes('check'));
  // Same record in its Sales lead view shares the Not now list.
  await dismiss({ type: 'sales_lead', id: 6, candidate_id: 'book' }, 3).expect(200);
  assert.deepEqual(ids((await get('type=sales_lead&id=6', 3)).body), []);
  // Not now on a company the viewer cannot open is refused the same way as a read.
  await dismiss({ type: 'company', id: 99, candidate_id: 'check' }, 1).expect(404);
  await dismiss({ type: 'company', id: 5, candidate_id: 'Bad Id!' }, 1).expect(400);
  await dismiss({ type: 'company', id: 5, candidate_id: 'check', extra: 1 }, 1).expect(400);
});
