import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Role } from '../shared/roles';
import { openDatabase } from '../server/database';
import { HttpError } from '../server/validation';
import { AccessChanged, liveAccess } from '../server/assistant/access';

function fixture(t: TestContext, role: Role = 'researcher') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-assistant-access-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.prepare(
    `INSERT INTO accounts(id,username,name,password_hash,role,created_at)
     VALUES (1,'member','Member','unused',?,datetime('now')),
            (2,'other','Other','unused','researcher',datetime('now'))`,
  ).run(role);
  db.prepare(
    'INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES (?,1,?,?)',
  ).run('session', 'unused', Date.now() + 60_000);
  db.exec(`INSERT INTO projects(id,name,created_at,updated_at)
           VALUES(3,'Project',datetime('now'),datetime('now'))`);
  if (role !== 'admin')
    db.exec(`INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at)
             VALUES(3,1,'Manager',datetime('now')), (3,2,'Manager',datetime('now'))`);
  db.exec('INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members');
  const check = liveAccess(db, { sessionHash: 'session', accountId: 1, role, projectId: 3 });
  assert.equal(check().user.role, role);
  return { db, check };
}

const changes: [string, string, Role?][] = [
  ['sign-out', 'DELETE FROM sessions'],
  ['session expiry', 'UPDATE sessions SET expires_at=0'],
  ['a different session owner', 'UPDATE sessions SET account_id=2'],
  ['account removal', "UPDATE accounts SET removed_at=datetime('now') WHERE id=1"],
  ['account deactivation', 'UPDATE accounts SET active=0 WHERE id=1'],
  ['role change', "UPDATE accounts SET role='admin' WHERE id=1"],
  ['lost BDA membership', 'DELETE FROM project_members'],
  ['lost Sales membership', 'DELETE FROM project_members', 'sales'],
  ['archiving', "UPDATE projects SET archived_at=datetime('now') WHERE id=3"],
  ['project deletion', 'DELETE FROM projects WHERE id=3', 'admin'],
  ['starting View as', 'UPDATE sessions SET view_as_account_id=2', 'admin'],
];

for (const [cause, sql, role] of changes) {
  test('live access stops after ' + cause, (t) => {
    const { db, check } = fixture(t, role);
    db.exec(sql);
    assert.throws(check, (error) => {
      assert.ok(error instanceof AccessChanged && error instanceof HttpError);
      assert.equal(error.status, 409);
      assert.equal(error.message, 'Your access changed. Reload the page.');
      return true;
    });
  });
}

test('unchanged access returns the current user and project on every check', (t) => {
  const { db, check } = fixture(t);
  db.exec("UPDATE accounts SET name='Renamed' WHERE id=1");
  db.exec("UPDATE projects SET name='Updated', revision=2 WHERE id=3");
  const { user, project } = check();
  assert.deepEqual(user, { id: 1, username: 'member', name: 'Renamed', role: 'researcher' });
  assert.equal(project.id, 3);
  assert.equal(project.name, 'Updated');
  assert.equal(project.revision, 2);
});
