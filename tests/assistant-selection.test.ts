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
test('filtered assignment accepts the named recipient before the group or before please', async (t) => {
  const f = toolFixture(t);
  seed(f);
  for (const text of [
    'Give Priya all unassigned Germany companies',
    'Assign the unassigned companies in Germany to Priya please',
  ]) {
    const { body } = await f
      .send(text, [[call('propose_assignment', { ...args, filter })]])
      .expect(200);
    const { groups } = body.message.action;
    assert.deepEqual(
      groups.map((g: { account_id: number }) => g.account_id),
      [2],
    );
    assert.deepEqual(
      groups[0].companies.map((c: { id: number }) => c.id),
      [3],
    );
  }
});

test('assignment refuses invented, dropped or misread constraints and recipients', async (t) => {
  const f = toolFixture(t);
  seed(f);
  for (const [text, options] of [
    ['Give all unassigned companies to Priya', { ...args, filter }],
    [ask, { ...args, filter: { assigned: 'none' } }],
    ['Give Priya all unassigned Germany Food companies', { ...args, filter }],
    ['Give Priya all unassigned Germany companies', { ...args, filter, person: 'Germany' }],
    ['Give Priya all unassigned Germany companies', { ...args, filter, person: undefined }],
    ['Give all unassigned companies to Priya', { ...args, filter: { country: 'Priya' } }],
    [
      'Assign the unassigned companies in the queue to Priya',
      { ...args, filter: { assigned: 'none' } },
    ],
  ] as const) {
    const { body } = await f.send(text, [[call('propose_assignment', options)]]).expect(200);
    assert.match(f.results()[0].error, /filter/i);
    assert.ok(!body.message.action);
  }
});

test('filtered Later consumes only the date proposed for the group', async (t) => {
  const f = toolFixture(t);
  for (const [date, expected] of [
    ['1 March', '2027-03-01'],
    ['March 1st', '2027-03-01'],
    ['next Monday', '2026-12-28'],
    ['2027-03-01', '2027-03-01'],
  ]) {
    const text = 'Move all Replied companies to Later until ' + date;
    for (const later_on of [expected, '2027-01-04', undefined]) {
      const { body } = await f
        .send(
          text,
          [
            [
              call('propose_later', {
                filter: { stage: 'REPLIED' },
                later_on,
              }),
            ],
          ],
          3,
        )
        .expect(200);
      if (later_on === expected) {
        const change = body.message.action.change;
        assert.equal(change.request.later_on, expected);
        assert.deepEqual(
          change.rows.map((r: { id: number }) => r.id),
          [1],
        );
      } else {
        assert.match(f.results()[0].error, /filter/i);
        assert.ok(!body.message.action);
      }
    }
  }
});

test('a date cannot become a filter or be discarded on a stage move', async (t) => {
  const f = toolFixture(t);
  f.db.exec("UPDATE leads SET industry='March 1st' WHERE project_id=1 AND id=1");
  const filter = { stage: 'REPLIED', industry: 'March 1st' };
  await f
    .send('Move all Replied companies to Later until March 1st', [
      [call('propose_later', { filter, later_on: '2027-03-02' })],
    ])
    .expect(200);
  assert.match(f.results()[0].error, /filter/i);
  await f
    .send('Move all Replied companies to Proposal until 2027-03-01', [
      [call('propose_stage', { filter: { stage: 'REPLIED' }, to: 'PROPOSAL' })],
    ])
    .expect(200);
  assert.match(f.results()[0].error, /filter/i);
});

test('a plural stage request needs the stage, industry and exact score threshold', async (t) => {
  const f = toolFixture(t);
  f.db.exec("UPDATE leads SET industry='Food', score=39 WHERE project_id=1 AND id=2");
  const text = 'Mark qualified companies in Food with a score below 40 as Not a fit';
  const full = { stage: 'QUALIFIED', industry: 'Food', score_below: 40 };
  for (const filter of [
    undefined,
    { ...full, industry: undefined },
    { ...full, score_below: 41 },
    full,
  ]) {
    const { body } = await f
      .send(text, [[call('propose_stage', { to: 'NOT_A_FIT', filter })]])
      .expect(200);
    if (filter === full) {
      const change = body.message.action.change;
      assert.equal(change.request.to, 'NOT_A_FIT');
      assert.deepEqual(
        change.rows.map((r: { id: number }) => r.id),
        [2],
      );
    } else {
      assert.match(f.results()[0].error, /filter/i);
      assert.ok(!body.message.action);
    }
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
