import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, call, toolFixture } from './assistant-tool-fixture';

const ask = 'Give all unassigned Germany companies to Priya';
const args = { to: 'bda', person: 'Priya', all_unassigned: true };
const filter = { assigned: 'none', country: 'Germany' };
function seed(f: ReturnType<typeof toolFixture>) {
  f.db.exec(
    "UPDATE accounts SET name='Priya' WHERE id=2; UPDATE leads SET country='Germany' WHERE id=3; UPDATE leads SET assigned_to=NULL WHERE id=2",
  );
}

test('filter words the person typed must all be applied', async (t) => {
  const f = toolFixture(t);
  seed(f);
  for (const missing of [undefined, { assigned: 'none' }, { ...filter, country: 'France' }]) {
    await f.send(ask, [[call('propose_assignment', { ...args, filter: missing })]]).expect(200);
    assert.match(f.results()[0].error, /filter/i);
  }
});
test('selection is frozen at plan time', async (t) => {
  const f = toolFixture(t);
  seed(f);
  f.db.exec(
    "UPDATE leads SET country='Germany' WHERE project_id=1 AND id=2; INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(1,3,'NEW','REPLIED','Manager','2026-12-21')",
  );
  const { body } = await f
    .send('Move all Germany companies to Proposal', [
      [call('propose_stage', { to: 'PROPOSAL', filter: { country: 'Germany' } })],
    ])
    .expect(200);
  const action = body.message.action;
  assert.deepEqual(
    action.change.rows.map((r: { id: number }) => r.id),
    [2, 3],
  );
  f.db.exec(
    "UPDATE leads SET revision=revision+1 WHERE id=3; UPDATE leads SET country='Germany' WHERE id=1",
  );
  const done = await f.settle(action.id, 1).expect(200);
  assert.ok(done.body.action.change.rows[1].skip);
  assert.deepEqual(
    f.db.prepare("SELECT lead_id FROM lead_status_events WHERE to_status='PROPOSAL'").pluck().all(),
    [2],
  );
});
test('more than 50 reports the total and truncates', async (t) => {
  const f = toolFixture(t);
  seed(f);
  for (let i = 6; i <= 56; i++)
    f.db
      .prepare(
        "INSERT INTO leads(id,project_id,name,name_key,country,created_at,updated_at) VALUES(?,1,?,?,'Germany',?,?)",
      )
      .run(i, 'Firm ' + i, 'firm' + i, at, at);
  const { body } = await f
    .send(ask, [[call('propose_assignment', { ...args, filter })]])
    .expect(200);
  assert.equal(body.message.action.left_out, 2);
  assert.equal(body.message.action.groups[0].companies.length, 50);
  assert.match(body.message.action.selection, /Germany.*52/);
});
test('whole-queue intent honours filters', async (t) => {
  const f = toolFixture(t);
  seed(f);
  const { body } = await f
    .send(ask, [[call('propose_assignment', { ...args, filter })]])
    .expect(200);
  await f.settle(body.message.action.id, 1).expect(200);
  assert.deepEqual(
    f.db.prepare('SELECT assigned_to FROM leads WHERE id IN (2,3) ORDER BY id').pluck().all(),
    [null, 2],
  );
});

test('filtered Later freezes eligible hand-offs and skips other companies', async (t) => {
  const f = toolFixture(t);
  f.db.exec("UPDATE leads SET country='Germany' WHERE project_id=1 AND id IN (1,2)");
  const res = await f
    .send(
      'Move all Germany companies to Later',
      [[call('propose_later', { filter: { country: 'Germany' }, later_on: '2026-12-29' })]],
      3,
    )
    .expect(200);
  const action = res.body.message.action;
  assert.equal(action.change.rows.length, 2);
  assert.ok(action.change.rows[1].skip);
  await f.settle(action.id, 3).expect(200);
  assert.equal(
    f.db
      .prepare('SELECT later_on FROM sales_handoffs WHERE project_id=1 AND lead_id=1')
      .pluck()
      .get(),
    '2026-12-29',
  );
});
test('dropping the entire filter cannot fall back to the open company', async (t) => {
  const f = toolFixture(t);
  await f
    .send('Move all Germany companies to Proposal', [[call('propose_stage', { to: 'PROPOSAL' })]])
    .expect(200);
  assert.match(f.results()[0].error, /filter/);
});
