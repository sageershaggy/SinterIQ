import request from 'supertest';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, toolFixture } from './assistant-tool-fixture';

const starts_at = '2026-12-22T10:00:00.000Z';
const take = call('propose_sales_take');
const book = call('propose_sales_call', { starts_at });
const result = call('propose_sales_call_result', { call_id: 1, result: 'OFFER' });
test('a BDA cannot use any of the three', async (t) => {
  const f = toolFixture(t);
  await f.send('Take, book and record a sales call', [[take, book, result]], 2).expect(200);
  for (const r of f.results()) assert.equal(r.error, 'Tool not allowed.');
});
test('a call in the past is refused', async (t) => {
  const f = toolFixture(t);
  await f
    .send(
      'Book a sales call',
      [[call('propose_sales_call', { starts_at: '2026-12-18T10:00:00Z' })]],
      3,
    )
    .expect(200);
  assert.match(f.results()[0].error, /unavailable/);
});
test('reschedule keeps the call id in the booking chain and Undo restores the time', async (t) => {
  const f = toolFixture(t);
  const first = await f.send('Book a sales call', [[book]], 3).expect(200);
  await f.settle(first.body.message.action.id, 3).expect(200);
  const move = call('propose_sales_call', { starts_at: '2026-12-23T10:00:00Z', call_id: 1 });
  const res = await f.send('Reschedule call 1', [[move]], 3).expect(200);
  const a = res.body.message.action;
  assert.equal(a.change.request.call_id, 1);
  await f.settle(a.id, 3).expect(200);
  const q = f.db.prepare(
    "SELECT id,scheduled_at,replaces_call_id FROM sales_calls WHERE project_id=1 AND lead_id=1 AND status='SCHEDULED'",
  );
  assert.equal((q.get() as { replaces_call_id: number }).replaces_call_id, 1);
  await f.settle(a.id, 3, 'undo').expect(200);
  assert.equal((q.get() as { scheduled_at: string }).scheduled_at, starts_at);
  await f.settle(first.body.message.action.id, 3, 'undo').expect(409);
});
test('Undo of a take restores the previous owner', async (t) => {
  const f = toolFixture(t);
  f.db.exec('UPDATE sales_handoffs SET owner_id=NULL WHERE project_id=1 AND lead_id=1');
  const res = await f.send('Take this sales lead', [[take]], 3).expect(200);
  const id = res.body.message.action.id;
  const owner = f.db
    .prepare('SELECT owner_id FROM sales_handoffs WHERE project_id=1 AND lead_id=1')
    .pluck();
  assert.equal(owner.get(), null);
  await f.settle(id, 3).expect(200);
  assert.equal(owner.get(), 3);
  await f.settle(id, 3, 'undo').expect(200);
  assert.equal(owner.get(), null);
});
test('When is my call? produces no card', async (t) => {
  const f = toolFixture(t);
  await f.send('When is my call?', [[take, book, result]], 3).expect(200);
  for (const r of f.results()) assert.match(r.error, /asked/);
});
test('undo booking restores stage and a recorded result cannot be undone', async (t) => {
  const f = toolFixture(t);
  const res = await f.send('Book a sales call', [[book]], 1).expect(200);
  await f.settle(res.body.message.action.id, 1).expect(200);
  await f.settle(res.body.message.action.id, 1, 'undo').expect(200);
  assert.equal(
    f.db
      .prepare(
        'SELECT to_status FROM lead_status_events WHERE project_id=1 AND lead_id=1 ORDER BY id DESC LIMIT 1',
      )
      .pluck()
      .get(),
    'REPLIED',
  );
  const next = await f.send('Book a sales call', [[book]], 3).expect(200);
  await f.settle(next.body.message.action.id, 3).expect(200);
  const offer = await f
    .send(
      'Record call 2 result as offer',
      [[call('propose_sales_call_result', { call_id: 2, result: 'OFFER' })]],
      3,
    )
    .expect(200);
  const done = await f.settle(offer.body.message.action.id, 3).expect(200);
  assert.equal(done.body.action.undo_until, undefined);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) FROM sales_calls WHERE project_id=1 AND lead_id=1 AND result='OFFER'",
      )
      .pluck()
      .get(),
    1,
  );
});

test('a booked result takes private terms only at Confirm', async (t) => {
  const f = toolFixture(t);
  const res = await f.send('Book a sales call', [[book]], 3).expect(200);
  await f.settle(res.body.message.action.id, 3).expect(200);
  const offer = await f
    .send(
      'Record call 1 as won for USD 18343. Note: PrivateResult',
      [[call('propose_sales_call_result', { call_id: 1, result: 'WON', note: '[call note]' })]],
      3,
    )
    .expect(200);
  assert.doesNotMatch(JSON.stringify(f.inputs), /PrivateResult|18343/);
  const action = offer.body.message.action;
  assert.equal(action.change.request.note, 'PrivateResult');
  await f.settle(action.id, 3).expect(400);
  await request(f.app)
    .post('/api/projects/1/assistant/actions/' + action.id + '/confirm')
    .set(f.headers(3))
    .send({ monthly_value: '18343', currency: 'USD', plan: 'Gold' })
    .expect(200);
  assert.equal(
    f.db.prepare('SELECT monthly_value FROM deals WHERE project_id=1 AND lead_id=1').pluck().get(),
    18343,
  );
});

test('Sales can look up the booking number before a move without sending the caller or notes', async (t) => {
  const f = toolFixture(t);
  const res = await f.send('Book a sales call', [[book]], 3).expect(200);
  await f.settle(res.body.message.action.id, 3).expect(200);
  await f.send('Show calls', [[call('get_company', { company_id: 1 })]], 3).expect(200);
  const value = JSON.stringify(f.results());
  assert.match(value, /"call_id":1/);
  assert.doesNotMatch(value, /Private|caller_id|notes/);
});
