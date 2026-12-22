import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../server/database';
import { nbaFixture, old } from './nba-fixture';

async function queue() {
  return await import('../server/nba/queue');
}
const rows = (f: ReturnType<typeof nbaFixture>) =>
  f.db
    .prepare('SELECT project_id,record_type,record_id FROM nba_queue ORDER BY project_id,record_id')
    .all();

test('a stage change queues the company once', async (t) => {
  const f = nbaFixture(t);
  f.lead(5, 'ASSIGNED');
  f.db.exec('DELETE FROM nba_queue');
  f.db
    .prepare(
      "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(1,5,'ASSIGNED','QUALIFIED','Manager',?)",
    )
    .run(old);
  f.db.prepare('UPDATE leads SET revision=revision+1 WHERE id=5').run();
  assert.deepEqual(rows(f), [{ project_id: 1, record_type: 'company', record_id: 5 }]);
  // Each change still advances the record's version so a late ranking is discarded.
  const version = f.db
    .prepare(
      "SELECT version FROM nba_versions WHERE project_id=1 AND record_type='company' AND record_id=5",
    )
    .pluck()
    .get() as number;
  assert.ok(version >= 3, String(version));
});

test('related records queue their company; archived projects and unlinked rows do not', async (t) => {
  const f = nbaFixture(t);
  f.lead(5, 'ASSIGNED');
  f.lead(6, 'ASSIGNED');
  f.lead(7, 'ASSIGNED');
  f.lead(8, 'ASSIGNED');
  f.db.exec('DELETE FROM nba_queue');
  f.task(5, 2, old);
  f.task(null, 2, old);
  f.db
    .prepare(
      "INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at) VALUES(1,6,'NO_ANSWER','private','Manager',?)",
    )
    .run(old);
  f.handoff(7);
  f.reply(8);
  assert.deepEqual(
    rows(f).map((r) => (r as { record_id: number }).record_id),
    [5, 6, 7, 8],
  );
  f.db.exec('DELETE FROM nba_queue');
  f.db.prepare('UPDATE projects SET archived_at=? WHERE id=1').run(old);
  f.db.prepare('UPDATE leads SET assigned_to=1 WHERE id=5').run();
  assert.deepEqual(rows(f), []);
});

test('round robin takes from every project', async (t) => {
  const { nextBatch } = await queue();
  const f = nbaFixture(t);
  f.db.exec(
    `INSERT INTO projects(id,name,created_at,updated_at) VALUES(3,'Third','${old}','${old}')`,
  );
  f.db.exec('DELETE FROM nba_queue');
  const insert = f.db.prepare(
    "INSERT INTO nba_queue(project_id,record_type,record_id,queued_at) VALUES(?,'company',?,?)",
  );
  for (const project of [1, 2, 3])
    for (let i = 1; i <= 10; i++)
      insert.run(
        project,
        project * 100 + i,
        new Date(Date.parse(old) + (project * 10 + i) * 1000).toISOString(),
      );
  const batch = nextBatch(f.db, 6);
  assert.equal(batch.length, 6);
  for (const project of [1, 2, 3])
    assert.deepEqual(
      batch.filter((b) => b.project_id === project).map((b) => b.record_id),
      [project * 100 + 1, project * 100 + 2],
    );
  // Taken rows leave the queue.
  assert.equal(f.db.prepare('SELECT count(*) FROM nba_queue').pluck().get(), 24);
  // Rows of an archived or deleted project are dropped, never handed out.
  f.db.prepare('UPDATE projects SET archived_at=? WHERE id=2').run(old);
  assert.ok(nextBatch(f.db, 30).every((b) => b.project_id !== 2));
  assert.equal(f.db.prepare('SELECT count(*) FROM nba_queue').pluck().get(), 0);
});

test('reserve stops at the daily limit', async (t) => {
  const { reserveRanking } = await queue();
  const f = nbaFixture(t);
  assert.equal(reserveRanking(f.db, 1, '2026-12-17', 2), true);
  assert.equal(reserveRanking(f.db, 1, '2026-12-17', 2), true);
  assert.equal(reserveRanking(f.db, 1, '2026-12-17', 2), false);
  assert.equal(reserveRanking(f.db, 2, '2026-12-17', 2), true, 'budgets are per project');
  assert.equal(reserveRanking(f.db, 1, '2026-12-18', 2), true, 'and per day');
});

test('limit 0 means rules only', async (t) => {
  const { reserveRanking, readDailyLimit, saveDailyLimit } = await queue();
  const f = nbaFixture(t);
  assert.equal(readDailyLimit(f.db, 1), 200);
  saveDailyLimit(f.db, 1, 0);
  assert.equal(readDailyLimit(f.db, 1), 0);
  assert.equal(reserveRanking(f.db, 1, '2026-12-17', readDailyLimit(f.db, 1)), false);
  assert.throws(() => saveDailyLimit(f.db, 1, 5001));
  assert.throws(() => saveDailyLimit(f.db, 1, -1));
  saveDailyLimit(f.db, 1, 5000);
  assert.equal(readDailyLimit(f.db, 1), 5000);
});

test('the schema installs idempotently on a populated database', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-nba-schema-'));
  let { db } = openDatabase(dir);
  db.exec(`INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'P','${old}','${old}');
    INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at) VALUES(1,1,'A','a','${old}','${old}');`);
  db.exec("INSERT INTO nba_usage(project_id,day,used) VALUES(1,'2026-12-17',3)");
  db.close();
  db = openDatabase(dir).db;
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(db.prepare('SELECT used FROM nba_usage').pluck().get(), 3);
  db.prepare('UPDATE leads SET assigned_to=NULL, revision=revision+1 WHERE id=1').run();
  assert.equal(db.prepare('SELECT count(*) FROM nba_queue').pluck().get(), 1);
});
