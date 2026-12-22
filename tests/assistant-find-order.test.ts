import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createApp } from '../server/app';
import { pickSkill } from '../server/assistant/skills';
import { runTool, type ToolContext } from '../server/assistant/tools';
import { openDatabase } from '../server/database';
import { getProject } from '../server/lead-query';
import type { User } from '../shared/types';

void createApp; // Loads the server modules in their usual order.
const at = '2026-12-22T09:00:00.000Z';
const manager: User = { id: 1, username: 'manager', name: 'Manager', role: 'admin' };

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-find-order-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.prepare(
    "INSERT INTO accounts(id,username,name,password_hash,role,created_at) VALUES(1,'manager','Manager','','admin',?)",
  ).run(at);
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at,revision,trained_revision,active_version)
      VALUES(1,'First','${at}','${at}',1,1,1);
    INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by)
      VALUES(1,1,1,'{}','${at}','Manager');
  `);
  const insert = db.prepare(
    `INSERT INTO leads(id,project_id,name,name_key,status,score,latest_run_id,training_version,
       qualified_revision,revision,created_at,updated_at)
     VALUES(?,1,?,?,'QUALIFIED',?,?,?,1,1,?,?)`,
  );
  // Queue order (oldest first) differs from score order. Lead 6 has the highest score but its
  // check is out of date, so it must not lead a "top" list.
  const leads: [number, number | null, number | null][] = [
    [1, 55, 1],
    [2, 90, 1],
    [3, 70, 1],
    [4, null, null],
    [5, 82, 1],
    [6, 99, 0],
  ];
  for (const [id, score, version] of leads)
    insert.run(
      id,
      'Company ' + id,
      'c' + id,
      score,
      score === null ? null : id,
      version === 0 ? 7 : version,
      new Date(Date.parse(at) + id * 1000).toISOString(),
      at,
    );
  for (let id = 7; id <= 30; id++)
    insert.run(
      id,
      'Company ' + id,
      'c' + id,
      50,
      id,
      1,
      new Date(Date.parse(at) + id * 1000).toISOString(),
      at,
    );
  db.exec(`INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
    SELECT 1,id,'NEW','QUALIFIED','Manager','${at}' FROM leads`);
  const ctx = (text: string): ToolContext => ({
    db,
    user: manager,
    project: getProject(db, 1),
    companyId: null,
    text,
    tz: 'UTC',
    clock: () => Date.parse(at),
  });
  const find = (text: string, args: object) =>
    JSON.parse(
      runTool(ctx(text), pickSkill('leads', null, 'admin'), 'find_companies', JSON.stringify(args))
        .content,
    );
  return { db, find };
}

test('"top" qualified companies are ordered by the current check fit score, which is shown', (t) => {
  const { find } = fixture(t);
  const top = find('Show my top five qualified companies', { stage: 'QUALIFIED', limit: 5 });
  assert.deepEqual(
    top.companies.map((c: { id: number }) => c.id),
    [2, 5, 3, 1, 7],
  );
  assert.deepEqual(
    top.companies.map((c: { fit_score: number | null }) => c.fit_score),
    [90, 82, 70, 55, 50],
  );
  assert.equal(top.order, 'fit_score');
  // The out-of-date check shows no score and sorts with the unscored companies.
  const all = find('best companies', { limit: 20 });
  const stale = all.companies.find((c: { id: number }) => c.id === 6);
  assert.equal(stale, undefined, 'out-of-date score is not near the top');
  // An ordinary list keeps the queue order and still shows the score.
  const plain = find('Which companies are qualified?', { stage: 'QUALIFIED', limit: 3 });
  assert.deepEqual(
    plain.companies.map((c: { id: number }) => c.id),
    [1, 2, 3],
  );
  assert.equal(plain.companies[1].fit_score, 90);
  // The model can ask for score order explicitly too.
  const asked = find('Which companies are qualified?', {
    stage: 'QUALIFIED',
    order: 'fit_score',
    limit: 1,
  });
  assert.equal(asked.companies[0].id, 2);
});

test('"next 20" continues with a stable cursor and never repeats a company', (t) => {
  const { db, find } = fixture(t);
  const first = find('List qualified companies', { stage: 'QUALIFIED' });
  assert.equal(first.total, 30);
  assert.equal(first.companies.length, 20);
  assert.equal(typeof first.next_cursor, 'string');
  assert.equal(first.next_offset, 20);
  // A company added at the front of the queue meanwhile does not shift the next page.
  db.prepare(
    `INSERT INTO leads(id,project_id,name,name_key,status,created_at,updated_at,came_to_us_at)
     VALUES(40,1,'Inbound','inbound','QUALIFIED',?,?,?)`,
  ).run(at, at, at);
  db.prepare(
    `INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
     VALUES(1,40,'NEW','QUALIFIED','Manager',?)`,
  ).run(at);
  const second = find('next 20', { stage: 'QUALIFIED', cursor: first.next_cursor });
  const seen = new Set(first.companies.map((c: { id: number }) => c.id));
  assert.equal(second.companies.length, 10);
  for (const c of second.companies) assert.ok(!seen.has(c.id), 'repeated ' + c.id);
  assert.equal(second.next_cursor, undefined);
  // In a later message, without the cursor, the number already shown continues the list.
  const later = find('show more', { stage: 'QUALIFIED', offset: 20 });
  assert.equal(later.companies.length, 11);
  // A cursor only continues the search it came from.
  const other = find('next 20', { stage: 'NEW', cursor: first.next_cursor });
  assert.match(other.error, /search again/i);
  const forged = find('next 20', { stage: 'QUALIFIED', cursor: 'not-a-cursor' });
  assert.match(forged.error, /search again/i);
});
