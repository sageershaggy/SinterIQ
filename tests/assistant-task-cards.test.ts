import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { at, call, toolFixture } from './assistant-tool-fixture';

const due_at = '2026-12-28T09:00:00.000Z';
const old = '2026-12-20T09:00:00.000Z';
function setup(t: TestContext) {
  const f = toolFixture(t);
  function add(id: number, user = 2) {
    f.db
      .prepare(
        "INSERT INTO tasks(id,project_id,owner_id,title,due_at,created_by_id,created_by,created_at,updated_at) VALUES(?,1,?,'PrivateTask',?,1,'Manager',?,?)",
      )
      .run(id, user, old, at, at);
  }
  add(1);
  add(2, 3);
  return { ...f, add };
}
test('only the owner can edit their task', async (t) => {
  const f = setup(t);
  const change = call('propose_task_update', { task_id: 1, due_at });
  for (const [text, user] of [
    ['Move task 1 to Monday', 3],
    ['Move task 2 to Monday', 2],
    ['Move task to Monday', 2],
  ] as const) {
    const res = await f.send(text, [[change]], user).expect(200);
    assert.equal(res.body.message.action, null);
  }
  const res = await f.send('Move task 1 to Monday', [[change]], 2).expect(200);
  const id = res.body.message.action.id;
  f.db.exec('UPDATE tasks SET owner_id=3 WHERE project_id=1 AND id=1');
  await f.settle(id, 2).expect(403);
});
test('move overdue tasks freezes the list', async (t) => {
  const f = setup(t);
  f.add(3);
  const res = await f
    .send('Move my overdue tasks to Monday', [[call('propose_task_update', { due_at })]], 2)
    .expect(200);
  assert.doesNotMatch(JSON.stringify(f.inputs), /PrivateTask/);
  const action = res.body.message.action;
  assert.deepEqual(
    action.change.rows.map((r: { id: number }) => r.id),
    [1, 3],
  );
  f.add(4);
  const query = f.db.prepare('SELECT due_at FROM tasks WHERE project_id=1 ORDER BY id').pluck();
  await f.settle(action.id, 2).expect(200);
  assert.deepEqual(query.all(), [due_at, old, due_at, old]);
  await f.settle(action.id, 2, 'undo').expect(200);
  assert.deepEqual(query.all(), [old, old, old, old]);
});
test('delete has no undo', async (t) => {
  const f = setup(t);
  const res = await f
    .send('Delete task 1', [[call('propose_task_delete', { task_id: 1 })]], 2)
    .expect(200);
  const action = res.body.message.action;
  const done = await f.settle(action.id, 2).expect(200);
  assert.equal(done.body.action.undo_until, undefined);
  await f.settle(action.id, 2, 'undo').expect(409);
  assert.equal(
    f.db.prepare('SELECT count(*) FROM tasks WHERE project_id=1 AND id=1').pluck().get(),
    0,
  );
});
test('reopen restores original completion on Undo', async (t) => {
  const f = setup(t);
  f.db.prepare('UPDATE tasks SET done_at=? WHERE project_id=1 AND id=1').run(old);
  const res = await f
    .send('Reopen task 1', [[call('propose_task_reopen', { task_id: 1 })]], 2)
    .expect(200);
  const id = res.body.message.action.id;
  const done = f.db.prepare('SELECT done_at FROM tasks WHERE project_id=1 AND id=1').pluck();
  await f.settle(id, 2).expect(200);
  assert.equal(done.get(), null);
  await f.settle(id, 2, 'undo').expect(200);
  assert.equal(done.get(), old);
});

test('title edits keep both titles private across model passes', async (t) => {
  const f = setup(t);
  const res = await f
    .send(
      'Rename task 1 to SecretTitle',
      [[call('propose_task_update', { task_id: 1, title: '[task title]' })]],
      2,
    )
    .expect(200);
  assert.doesNotMatch(JSON.stringify(f.inputs), /SecretTitle|PrivateTask/);
  const id = res.body.message.action.id;
  await f.settle(id, 2).expect(200);
  const title = f.db.prepare('SELECT title FROM tasks WHERE project_id=1 AND id=1').pluck();
  assert.equal(title.get(), 'SecretTitle');
  await f.settle(id, 2, 'undo').expect(200);
  assert.equal(title.get(), 'PrivateTask');
});
