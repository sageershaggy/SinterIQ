import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, toolFixture } from './assistant-tool-fixture';

const text = 'Create a campaign named Spring for Partner Tech';
const draft = (brand_id?: number) =>
  call('propose_campaign_draft', { name: 'Spring', lane: 'Partner Tech', brand_id });
test('confirm creates a DRAFT campaign', async (t) => {
  const f = toolFixture(t);
  const { body } = await f.send(text, [[draft()]]).expect(200);
  assert.equal(f.db.prepare('select count(*) from campaigns').pluck().get(), 0);
  const result = await f.settle(body.message.action.id, 1).expect(200);
  assert.equal(result.body.action.change.href, '#projects/1/campaigns/1');
  assert.deepEqual(
    f.db.prepare('select name,lane,channel,status from campaigns where project_id=1').all(),
    [{ name: 'Spring', lane: 'Partner Tech', channel: 'Database', status: 'DRAFT' }],
  );
  assert.doesNotMatch(JSON.stringify(f.inputs), /token_enc|token_hash/);
});
test('unknown brand is refused', async (t) => {
  const f = toolFixture(t);
  const { body } = await f.send(text, [[draft(999)]]).expect(200);
  assert.equal(body.message.action, null);
  assert.match(f.results()[0].error, /brand/i);
});
test('name collision gets a clear error', async (t) => {
  const f = toolFixture(t);
  const a = await f.send(text, [[draft()]]);
  const b = await f.send(text, [[draft()]]);
  await f.settle(a.body.message.action.id, 1).expect(200);
  const result = await f.settle(b.body.message.action.id, 1).expect(409);
  assert.match(result.body.error, /name already exists/i);
  assert.equal((await f.send(text, [[draft()]])).body.message.action, null);
  assert.match(f.results()[0].error, /name already exists/i);
});

test('only a Manager can request a draft and the selected brand must remain active', async (t) => {
  const f = toolFixture(t);
  assert.equal((await f.send(text, [[draft()]], 2)).body.message.action, null);
  assert.equal((await f.send('What is a campaign draft?', [[draft()]])).body.message.action, null);
  const { body } = await f.send(text, [[draft(1)]]);
  f.db.exec("UPDATE brands SET archived_at='2026-12-21' WHERE id=1");
  await f.settle(body.message.action.id, 1).expect(400);
  assert.equal(f.db.prepare('SELECT count(*) FROM campaigns').pluck().get(), 0);
});
