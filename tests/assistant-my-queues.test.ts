import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickSkill } from '../server/assistant/skills';
import { runTool, type ToolContext } from '../server/assistant/tools';
import { getProject } from '../server/lead-query';
import type { User } from '../shared/types';
import { at, toolFixture } from './assistant-tool-fixture';

const users: Record<string, User> = {
  manager: { id: 1, username: 'user0', name: 'PrivateMate0', role: 'admin' },
  bda: { id: 2, username: 'user1', name: 'PrivateMate1', role: 'researcher' },
  sales: { id: 3, username: 'user2', name: 'PrivateMate2', role: 'sales' },
  bda2: { id: 4, username: 'user3', name: 'PrivateMate3', role: 'researcher' },
};

function tools(f: ReturnType<typeof toolFixture>) {
  const ctx = (user: User, text = ''): ToolContext => ({
    db: f.db,
    user,
    project: getProject(f.db, 1),
    companyId: null,
    text,
    tz: 'UTC',
    clock: () => Date.parse(at),
  });
  const run = (user: User, name: string, args: object, text = '') =>
    JSON.parse(
      runTool(ctx(user, text), pickSkill('today', null, user.role), name, JSON.stringify(args))
        .content,
    );
  return { run };
}

test('Sales "my calls" lists the Sales person’s own booked calls, not the BDA queue', (t) => {
  const f = toolFixture(t);
  const { run } = tools(f);
  f.db.exec(`
    INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,created_by_id,created_by,created_at)
      VALUES(1,1,'2026-12-21T14:00:00.000Z','phone',3,3,'Seller','${at}');
  `);
  const sales = run(users.sales, 'calls', { action: 'list_calls' });
  assert.equal(sales.total, 1, JSON.stringify(sales));
  assert.equal(sales.calls[0].company_id, 1);
  assert.equal(sales.calls[0].scheduled_at, '2026-12-21T14:00:00.000Z');
  assert.match(sales.queue, /booked Sales calls/i);
  // The BDA queue is unchanged: companies assigned to the BDA.
  const bda = run(users.bda, 'calls', { action: 'list_calls' });
  assert.ok(bda.total >= 1);
  assert.match(bda.queue, /your Calls queue/i);
});

test('BDA calls due default to the BDA’s own queue, and a wider search says so', (t) => {
  const f = toolFixture(t);
  const { run } = tools(f);
  f.db.exec(`
    UPDATE leads SET assigned_to=4 WHERE project_id=1 AND id=3;
    INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at,next_action_at) VALUES
      (1,2,'CALLBACK','','PrivateMate1','${at}','2026-12-20'),
      (1,3,'CALLBACK','','PrivateMate3','${at}','2026-12-20');
  `);
  const mine = run(users.bda, 'find_companies', { calls_due: true });
  assert.deepEqual(
    mine.companies.map((c: { id: number }) => c.id),
    [2],
  );
  assert.equal(mine.scope, 'your queue');
  const wide = run(users.bda, 'find_companies', { calls_due: true, mine: false });
  assert.deepEqual(wide.companies.map((c: { id: number }) => c.id).sort(), [2, 3]);
  assert.equal(wide.scope, 'everyone in the project');
  const manager = run(users.manager, 'find_companies', { calls_due: true });
  assert.equal(manager.total, 2);
  assert.equal(manager.scope, 'everyone in the project');
});

test('task totals are not capped at 500 and each task carries an opaque ref for follow-ups', async (t) => {
  const f = toolFixture(t);
  const { run } = tools(f);
  const insert = f.db.prepare(
    `INSERT INTO tasks(project_id,lead_id,owner_id,title,due_at,done_at,created_by_id,created_by,created_at,updated_at)
     VALUES(1,NULL,2,?,?,?,2,'PrivateMate1',?,?)`,
  );
  f.db.transaction(() => {
    for (let i = 0; i < 520; i++) insert.run('Done ' + i, null, at, at, at);
    insert.run('Call PrivateBuyer back', '2026-12-20T09:00:00.000Z', null, at, at);
    insert.run('Send samples', '2026-12-19T09:00:00.000Z', null, at, at);
  })();
  const done = run(users.bda, 'tasks', { action: 'my_tasks', args: { filter: 'done' } });
  assert.equal(done.counts.done, 520);
  assert.equal(done.total, 520);
  const overdue = run(users.bda, 'tasks', { action: 'my_tasks', args: { filter: 'overdue' } });
  assert.equal(overdue.counts.overdue, 2);
  const [first] = overdue.tasks;
  assert.match(first.ref, /^task-[A-Za-z0-9_-]+$/);
  // Titles stay private: the engine never receives them (AGENTS: task titles never go to AI).
  assert.doesNotMatch(JSON.stringify(overdue), /PrivateBuyer|samples/i);

  // "Complete the first task": the ref replaces a task number the person cannot see. (Bare
  // "the first one" also needs the thread-aware intent check in intent.ts, owned elsewhere.)
  const card = run(
    users.bda,
    'propose_task_done',
    { task_ref: first.ref },
    'Complete the first task',
  );
  assert.equal(card.error, undefined, JSON.stringify(card));
  // A ref is bound to its owner and project, and cannot be made up.
  const other = run(
    users.bda2,
    'propose_task_done',
    { task_ref: first.ref },
    'Complete the first task',
  );
  assert.match(other.error, /task/i);
  const forged = run(
    users.bda,
    'propose_task_done',
    { task_ref: 'task-abc' },
    'Complete the first task',
  );
  assert.match(forged.error, /task/i);
  // A typed task number still works as before.
  const id = f.db
    .prepare("SELECT id FROM tasks WHERE title='Send samples'")
    .pluck()
    .get() as number;
  const typed = run(users.bda, 'propose_task_done', { task_id: id }, `Complete task ${id}`);
  assert.equal(typed.error, undefined, JSON.stringify(typed));
});
