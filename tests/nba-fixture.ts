import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { createApp } from '../server/app';
import { hash } from '../server/database';
import { getProject } from '../server/lead-query';
import { roles } from '../shared/roles';

export const now = '2026-12-17T10:00:00.000Z';
export const old = '2026-11-01T10:00:00.000Z';
export const day = 86400000;
export const daysAgo = (n: number) => new Date(Date.parse(now) - n * day).toISOString();
export const headers = (id: number) => ({
  Cookie: 'innovista_session=' + String(id).repeat(64),
  'X-Requested-With': 'Innovista',
  'X-CSRF-Token': 'csrf',
});

/** Accounts 1 Manager, 2 BDA, 3 Sales; project 1 with all three, project 2 without members. */
export function nbaFixture(t: TestContext, extra: Partial<Parameters<typeof createApp>[0]> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-nba-'));
  const fail = async () => {
    throw Error('AI called');
  };
  const created = createApp({
    dataDir: dir,
    runJobs: false,
    clock: () => Date.parse(now),
    generate: fail,
    converse: fail,
    ...extra,
  });
  const { db } = created;
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const [i, role] of roles.entries()) {
    db.prepare(
      "INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at) VALUES(?,?,?,?,'unused',1,?)",
    ).run(i + 1, role, role, role, now);
    db.prepare(
      "INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,'csrf',?)",
    ).run(hash(String(i + 1).repeat(64)), i + 1, Date.now() + 600000);
  }
  db.exec(`
 INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'First','${old}','${old}'),(2,'Other','${old}','${old}');
 UPDATE projects SET active_version=2,trained_revision=revision WHERE id=1;
 INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(1,2,'Manager','${old}'),(1,3,'Manager','${old}');
 INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at) VALUES(99,2,'Foreign','foreign','${old}','${old}');
 `);
  function lead(id: number, stage: string, owner: number | null = 2, at = old, project = 1) {
    db.prepare(
      'INSERT INTO leads(id,project_id,name,name_key,assigned_to,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
    ).run(id, project, 'Acme Ltd ' + id, 'acme ltd ' + id, owner, at, at);
    if (stage !== 'NEW')
      db.prepare(
        "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(?,?,'NEW',?,'Manager',?)",
      ).run(project, id, stage, at);
  }
  function reply(id: number, time = old) {
    db.prepare(
      `INSERT INTO incoming_messages(mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
   VALUES(1,'a','a',?,?,'[]','a@example.org','','b@example.org','hidden','private',?,1,?,?)`,
    ).run(id, String(id), time, id, time);
  }
  function handoff(id: number, owner: number | null = 3, later: string | null = null) {
    db.prepare(
      "INSERT INTO sales_handoffs(project_id,lead_id,note,source,owner_id,given_by,given_at,later_on) VALUES(1,?,'Discuss','NOTE',?,'Manager',?,?)",
    ).run(id, owner, old, later);
  }
  function call(id: number, at: string, caller = 3) {
    db.prepare(
      "INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,status,created_by_id,created_by,created_at) VALUES(1,?,?,'phone',?,'SCHEDULED',1,'Manager',?)",
    ).run(id, at, caller, old);
  }
  function task(lead: number | null, owner: number, due: string, title = 'Secret task title') {
    db.prepare(
      'INSERT INTO tasks(project_id,lead_id,owner_id,title,due_at,created_by_id,created_by,created_at,updated_at) VALUES(1,?,?,?,?,1,?,?,?)',
    ).run(lead, owner, title, due, 'Manager', old, old);
  }
  function checkRun(id: number, at: string) {
    db.prepare(
      "INSERT OR IGNORE INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES(1,2,1,'{}',?,'Manager')",
    ).run(old);
    const run = db
      .prepare(
        "INSERT INTO qualification_runs(project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by) VALUES(1,?,2,1,'{}','[]','test','test',?,'Manager')",
      )
      .run(id, at).lastInsertRowid;
    db.prepare(
      'UPDATE leads SET latest_run_id=?,training_version=2,qualified_revision=revision WHERE id=?',
    ).run(run, id);
  }
  const project = (id = 1) => getProject(db, id);
  const viewer = (id: number) => ({ id, role: roles[id - 1] });
  return { ...created, dir, lead, reply, handoff, call, task, checkRun, project, viewer };
}
