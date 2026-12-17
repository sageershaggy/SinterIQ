import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { applyShares } from '../server/assign';
import { getProject } from '../server/lead-query';
import { openDatabase } from '../server/database';
import { currentStage } from '../server/stages';
import type { User } from '../shared/types';

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-assign-shared-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const manager: User = { id: 1, name: 'Manager', username: 'manager', role: 'admin' };
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'Project',datetime('now'),datetime('now'));
    INSERT INTO accounts(id,username,name,role,password_hash,created_at) VALUES
      (1,'manager','Manager','admin','',datetime('now')),
      (2,'amy','Amy','researcher','',datetime('now')),
      (3,'bea','Bea','researcher','',datetime('now'));
    INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at)
      SELECT 1,id,'Manager',datetime('now') FROM accounts WHERE role='researcher';
  `);
  const plan = [2, 3, 2].map((accountId, i) => {
    const leadId = i + 1;
    db.prepare(
      "INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at) VALUES(?,1,?,?,datetime('now'),datetime('now'))",
    ).run(leadId, 'Company ' + leadId, 'company' + leadId);
    return { leadId, accountId };
  });
  const project = getProject(db, 1, manager);
  const audit = db
    .prepare("SELECT detail FROM audit_events WHERE project_id=1 AND action='leads.assigned'")
    .pluck();
  const notices = db
    .prepare(
      "SELECT account_id FROM notifications WHERE project_id=1 AND kind='assignment' ORDER BY account_id",
    )
    .pluck();
  return { db, project, manager, plan, audit, notices };
}

test('applyShares advances stages, notifies once per person and audits the exact split once', (t) => {
  const { db, project, manager, plan, audit, notices } = fixture(t);
  assert.deepEqual(db.transaction(() => applyShares(db, project, plan, manager))(), {
    assigned: 3,
    by_person: [
      { account_id: 2, name: 'Amy', count: 2 },
      { account_id: 3, name: 'Bea', count: 1 },
    ],
  });
  for (const { leadId } of plan) assert.equal(currentStage(db, 1, leadId), 'ASSIGNED');
  assert.deepEqual(notices.all(), [2, 3]);
  assert.deepEqual(audit.all(), ['3 lead(s) shared evenly: Amy 2, Bea 1.']);
});

test('applyShares rolls back the first group when a later company is gone', (t) => {
  const { db, project, manager, plan, audit, notices } = fixture(t);
  db.prepare('DELETE FROM leads WHERE project_id=1 AND id=2').run();
  assert.throws(
    db.transaction(() => applyShares(db, project, plan, manager)),
    /company changed/,
  );
  assert.equal(currentStage(db, 1, 1), 'NEW');
  assert.deepEqual(db.prepare('SELECT assigned_to FROM leads WHERE project_id=1').pluck().all(), [
    null,
    null,
  ]);
  assert.deepEqual(notices.all(), []);
  assert.deepEqual(audit.all(), []);
});
