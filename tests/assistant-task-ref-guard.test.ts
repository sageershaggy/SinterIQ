import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickSkill } from '../server/assistant/skills';
import { taskRef } from '../server/assistant/task-refs';
import { runTool, type ToolContext } from '../server/assistant/tools';
import { getProject } from '../server/lead-query';
import type { User } from '../shared/types';
import { at, toolFixture } from './assistant-tool-fixture';

const bda: User = { id: 2, username: 'user1', name: 'PrivateMate1', role: 'researcher' };

function setup(t: Parameters<typeof toolFixture>[0]) {
  const f = toolFixture(t);
  const insert = f.db.prepare(
    `INSERT INTO tasks(project_id,lead_id,owner_id,title,due_at,done_at,created_by_id,created_by,created_at,updated_at)
     VALUES(1,?,2,?,?,?,2,'PrivateMate1',?,?)`,
  );
  const personal = Number(
    insert.run(null, 'Personal', '2026-12-20T09:00:00.000Z', null, at, at).lastInsertRowid,
  );
  const other = Number(
    insert.run(null, 'Other', '2026-12-21T09:00:00.000Z', null, at, at).lastInsertRowid,
  );
  const onLead = Number(
    insert.run(2, 'On lead 2', '2026-12-21T09:00:00.000Z', at, at, at).lastInsertRowid,
  );
  const run = (name: string, args: object, text: string, companyId: number | null = null) => {
    const ctx: ToolContext = {
      db: f.db,
      user: bda,
      project: getProject(f.db, 1),
      companyId,
      text,
      tz: 'UTC',
      clock: () => Date.parse(at),
    };
    return JSON.parse(
      runTool(ctx, pickSkill('today', companyId, bda.role), name, JSON.stringify(args)).content,
    );
  };
  const ref = (id: number) => taskRef(1, 2, id);
  return { run, ref, personal, other, onLead };
}

test('a task ref cannot override a task number the person typed', (t) => {
  const { run, ref, personal, other } = setup(t);
  const wrong = run('propose_task_done', { task_ref: ref(other) }, `Complete task ${personal}`);
  assert.match(wrong.error, /task number/i);
  const right = run('propose_task_done', { task_ref: ref(personal) }, `Complete task ${personal}`);
  assert.equal(right.error, undefined, JSON.stringify(right));
});

test('without a typed number a ref needs list-selection wording', (t) => {
  const { run, ref, personal } = setup(t);
  for (const text of ['Clean up my tasks', 'Mark it all done please', 'Complete a task'])
    assert.ok(run('propose_task_done', { task_ref: ref(personal) }, text).error, text);
  for (const text of ['Complete the first task', 'Mark the second task done', 'Delete that task'])
    assert.equal(
      run(
        text.startsWith('Delete') ? 'propose_task_delete' : 'propose_task_done',
        { task_ref: ref(personal) },
        text,
      ).error,
      undefined,
      text,
    );
});

test('delete and reopen by ref are scoped to the task’s real company', (t) => {
  const { run, ref, onLead } = setup(t);
  // Company 2 is not open or shown here, so its task is out of scope.
  assert.match(
    run('propose_task_reopen', { task_ref: ref(onLead) }, 'Reopen the first task').error,
    /company|compan/i,
  );
  assert.match(
    run('propose_task_delete', { task_ref: ref(onLead) }, 'Delete the first task').error,
    /company|compan/i,
  );
  // With company 2 open, the same request is in scope.
  assert.equal(
    run('propose_task_reopen', { task_ref: ref(onLead) }, 'Reopen the first task', 2).error,
    undefined,
  );
});
