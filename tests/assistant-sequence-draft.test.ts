import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, call, toolFixture } from './assistant-tool-fixture';

const step = { channel: 'email', wait_days: 0, brief: 'Introduce pumps' };
const draft = (steps = [step], based_on_sequence_id?: number) =>
  call('propose_sequence_draft', { name: 'New pumps', steps, based_on_sequence_id });
const text = 'Create a new sequence for pumps';
test('confirm creates a DRAFT and never ACTIVE', async (t) => {
  let calls = 0;
  const f = toolFixture(t, async (_, __, input) => {
    calls++;
    assert.doesNotMatch(JSON.stringify(input), /Private|buyer@example|Review price/);
    return {
      name: 'Pumps',
      steps: [{ subject: 'Pumps', html: '<p>Could we discuss your requirements?</p>' }],
    };
  });
  const { body } = await f
    .send(text, [[draft([step, { channel: 'task', wait_days: 2, brief: 'Review price' }])]])
    .expect(200);
  const card = body.message.action;
  assert.match(card.change.title, /Uses AI/);
  assert.equal(calls, 0);
  assert.equal(f.db.prepare('select count(*) from funnels').pluck().get(), 0);
  const res = await f.settle(card.id, 1);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.action.change.href, '#projects/1/funnels/1');
  await f.settle(card.id, 1).expect(200);
  assert.equal(calls, 1);
  assert.deepEqual(
    f.db.prepare("select status,json_extract(steps_json,'$[1].title') title from funnels").all(),
    [{ status: 'DRAFT', title: 'Review price' }],
  );
});
test('live sequence edits become a new draft', async (t) => {
  const f = toolFixture(t);
  const steps = [0, 3].map((delay_days) => ({
    channel: 'email',
    send_time: '09:00',
    delay_days,
    subject: 'Original',
    body: 'Private existing email text stays here.',
  }));
  f.db
    .prepare(
      "INSERT INTO funnels(id,project_id,name,status,steps_json,created_at,created_by) VALUES(1,1,'Germany pumps','ACTIVE',?,?,'Manager')",
    )
    .run(JSON.stringify(steps), at);
  const { body } = await f
    .send('change step 2 of Germany pumps to 5 days', [[draft([{ ...step, wait_days: 5 }], 1)]])
    .expect(200);
  assert.doesNotMatch(JSON.stringify(f.inputs), /Private existing/);
  await f.settle(body.message.action.id, 1).expect(200);
  assert.deepEqual(
    f.db
      .prepare(
        "select status,json_extract(steps_json,'$[1].delay_days') delay,json_extract(steps_json,'$[1].subject') subject from funnels order by id",
      )
      .all(),
    [
      { status: 'ACTIVE', delay: 3, subject: 'Original' },
      { status: 'DRAFT', delay: 5, subject: 'Original' },
    ],
  );
});
test('BDA cannot draft sequences', async (t) => {
  const f = toolFixture(t);
  const { body } = await f.send(text, [[draft()]], 2).expect(200);
  assert.equal(body.message.action, null);
  assert.equal(f.results()[0].error, 'Tool not allowed.');
});
test('more than 8 steps is refused', async (t) => {
  const f = toolFixture(t, async () => ({
    name: 'Pumps',
    steps: [{ subject: 'Pumps', html: '<p>Could we discuss your requirements?</p>' }],
  }));
  const steps = [step, ...Array(8).fill({ channel: 'call', wait_days: 1, brief: 'Call them' })];
  const { body } = await f.send(text, [[draft(steps)]]).expect(200);
  assert.equal(body.message.action, null);
  assert.ok(f.results()[0].error);
  const card = (await f.send(text, [[draft(steps.slice(0, 8))]])).body.message.action;
  await f.settle(card.id, 1).expect(200);
  assert.equal(
    f.db.prepare("SELECT json_array_length(steps_json) FROM funnels WHERE project_id=1 AND status='DRAFT'").pluck().get(),
    8,
  );
});

test('cancelling during generation saves no sequence', async (t) => {
  let cancel: () => Promise<void>;
  const f = toolFixture(t, async () => {
    await cancel();
    return {
      name: 'Pumps',
      steps: [{ subject: 'Pumps', html: '<p>Could we discuss your requirements?</p>' }],
    };
  });
  const { body } = await f.send(text, [[draft()]]).expect(200);
  const id = body.message.action.id;
  cancel = async () => {
    await f.settle(id, 1, 'cancel').expect(200);
  };
  await f.settle(id, 1).expect(409);
  assert.equal(f.db.prepare('SELECT count(*) FROM funnels').pluck().get(), 0);
});
