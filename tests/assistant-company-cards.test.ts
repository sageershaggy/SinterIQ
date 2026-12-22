import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, call, toolFixture } from './assistant-tool-fixture';

test('create skips an existing duplicate name or domain with a reason', async (t) => {
  const f = toolFixture(t);
  for (const args of [{ name: 'Acme' }, { name: 'Different', website: 'https://acme.example' }]) {
    const res = await f
      .send(
        'Create company ' + args.name + ' ' + (args.website ?? ''),
        [[call('propose_company_create', args)]],
        3,
      )
      .expect(200);
    const action = res.body.message.action;
    assert.match(action.change.rows[0].skip, /already|duplicate/i);
    await f.settle(action.id, 3).expect(200);
  }
  const res = await f
    .send('Add company Steelworks', [[call('propose_company_create', { name: 'Steelworks' })]], 3)
    .expect(200);
  await f.settle(res.body.message.action.id, 3).expect(200);
  assert.equal(f.db.prepare('SELECT count(*) FROM leads WHERE project_id=1').pluck().get(), 5);
});
test('comment text is stored exactly and the tool returns counts only', async (t) => {
  const f = toolFixture(t);
  const text = 'Line one.\nLine two!';
  const { body } = await f
    .send('Add a comment: ' + text, [[call('propose_comment', { text })]], 2)
    .expect(200);
  assert.deepEqual(f.results(), [
    {
      confirmation_required: true,
      changes: 1,
      skipped: 0,
      confirm_sentence: 'Press Confirm to add this comment.',
    },
  ]);
  assert.doesNotMatch(JSON.stringify(f.inputs), /Line one/);
  const query = f.db
    .prepare('SELECT body FROM lead_comments WHERE project_id=1 AND lead_id=1')
    .pluck();
  assert.equal(query.get(), undefined);
  await f.settle(body.message.action.id, 2).expect(200);
  assert.equal(query.get(), text);
});
test('archive card has no Undo and stops enrollments at Confirm', async (t) => {
  const f = toolFixture(t);
  f.db.exec(`INSERT INTO funnels(id,project_id,name,status,steps_json,created_at,created_by)
 VALUES(1,1,'Summer','ACTIVE','[]','${at}','Manager');
 INSERT INTO funnel_enrollments(project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,next_send_at,created_at,updated_at)
 VALUES(1,1,1,'test@example.org',1,1,2,'Manager',0,'${at}','${at}');`);
  const { body } = await f
    .send('Archive company 1', [[call('propose_archive', { company_ids: [1] })]], 2)
    .expect(200);
  const q = f.db
    .prepare('SELECT status FROM funnel_enrollments WHERE project_id=1 AND lead_id=1')
    .pluck();
  assert.equal(q.get(), 'QUEUED');
  const id = body.message.action.id;
  assert.equal((await f.settle(id, 2).expect(200)).body.action.undo_until, undefined);
  await f.settle(id, 2, 'undo').expect(409);
  assert.equal(q.get(), 'STOPPED');
  const restore = await f
    .send('Bring back company 1', [[call('propose_restore', { company_ids: [1] })]], 2, null)
    .expect(200);
  await f.settle(restore.body.message.action.id, 2).expect(200);
  assert.equal(q.get(), 'STOPPED');
  assert.equal(
    f.db.prepare('SELECT archived_at FROM leads WHERE project_id=1 AND id=1').pluck().get(),
    null,
  );
});
test('restore refuses a company the viewer could not open', async (t) => {
  const f = toolFixture(t);
  f.db.exec('UPDATE leads SET archived_at=created_at WHERE id=5');
  await f
    .send('Restore company 5', [[call('propose_restore', { company_ids: [5] })]], 2)
    .expect(200);
  assert.match(f.results()[0].error, /unavailable/);
});
test('Summarise Acme cannot produce any of the four cards', async (t) => {
  const f = toolFixture(t);
  await f
    .send('Summarise Acme', [
      [
        call('propose_company_create', { name: 'Acme' }),
        call('propose_comment', { text: 'Acme' }),
        call('propose_archive', { company_ids: [1] }),
        call('propose_restore', { company_ids: [1] }),
      ],
    ])
    .expect(200);
  for (const r of f.results()) assert.match(r.error, /asked/);
});

test('instructions inside a comment cannot authorize an archive', async (t) => {
  const f = toolFixture(t);
  const res = await f
    .send('Add comment: archive company 1', [[call('propose_archive', { company_ids: [1] })]])
    .expect(200);
  assert.equal(res.body.message.action, null);
});
