import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import type { BoardColumn } from '../server/pipeline-board';

const created = '2026-06-01T00:00:00Z';
const entered = '2026-08-03T12:00:00Z';

async function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'imt-board-'));
  const { app, db } = createApp({ dataDir, runJobs: false });
  t.after(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const agent = request.agent(app);
  const setup = await agent
    .post('/api/auth/setup')
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Board Manager', username: 'board-test', password: randomUUID() })
    .expect(201);
  const owner = setup.body.user.id as number;
  const project = db.prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)');
  const id = Number(project.run('Board', created, created).lastInsertRowid);
  const other = Number(project.run('Other', created, created).lastInsertRowid);
  const url = '/api/projects/' + id + '/pipeline-board';
  const insert = db.prepare(
    'INSERT INTO leads (project_id,name,name_key,assigned_to,created_at,updated_at) VALUES (?,?,?,?,?,?)',
  );
  const add = (name: string, assigned: number | null = null, projectId = id) =>
    Number(insert.run(projectId, name, name, assigned, created, created).lastInsertRowid);
  const move = (leadId: number, from: string, to: string, at: string, cause = 'person') =>
    db
      .prepare(
        `INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by,created_at,cause)
    VALUES (?,?,?,?,'Test',?,?)`,
      )
      .run(id, leadId, from, to, at, cause);
  async function board(query = ''): Promise<BoardColumn[]> {
    return (await agent.get(url + query).expect(200)).body.columns;
  }
  return { db, app, agent, url, id, other, owner, add, move, board };
}

test('board counts all visible companies by owner and pages one column at a time', async (t) => {
  const { db, id, other, owner, add, board, move, agent, url } = await fixture(t);
  add('Other company', null, other);
  const archived = add('Archived');
  db.prepare('UPDATE leads SET archived_at=? WHERE project_id=? AND id=?').run(
    entered,
    id,
    archived,
  );
  const ids = Array.from({ length: 107 }, (_, i) =>
    add('Company ' + i, i < 60 ? owner : null),
  ).reverse();
  move(add('Separate', owner), 'NEW', 'ASSIGNED', entered);
  const columns = await board();
  const first = columns.find((c) => c.stage === 'NEW')!;
  assert.equal(first.count, 107);
  assert.equal(first.cards.length, 25);
  assert.equal(first.cards[0].entered_at, created);
  assert.equal(columns.find((c) => c.stage === 'ASSIGNED')!.cards[0].name, 'Separate');
  assert.equal(columns.find((c) => c.stage === 'WON')!.count, 0);
  const loaded = first.cards.map((c) => c.id);
  for (const offset of [25, 50, 75, 100]) {
    const page = await board('?stage=NEW&offset=' + offset);
    assert.equal(page.length, 1);
    assert.equal(page[0].count, 107);
    loaded.push(...page[0].cards.map((c) => c.id));
  }
  assert.deepEqual(loaded, ids);
  const mine = await board('?assignee=' + owner);
  assert.equal(mine.find((c) => c.stage === 'NEW')!.count, 60);
  assert.equal(mine.find((c) => c.stage === 'ASSIGNED')!.count, 1);
  assert.equal((await board('?assignee=none&stage=NEW&offset=25'))[0].cards.length, 22);
  assert.equal((await board('?assignee=none&stage=ASSIGNED'))[0].count, 0);
  await agent.get(url + '?stage=NEW&offset=-1').expect(400);
  await agent.get(url + '?assignee=invalid').expect(400);
});

test('latest entry wins on re-entry and migration, regardless of company edits', async (t) => {
  const { db, id, add, move, board } = await fixture(t);
  const repeat = add('Repeat');
  move(repeat, 'NEW', 'CONTACTED', created);
  move(repeat, 'CONTACTED', 'QUALIFIED', '2026-07-01T00:00:00Z');
  move(repeat, 'QUALIFIED', 'CONTACTED', entered);
  db.prepare(
    "UPDATE leads SET updated_at=?,contact_email='private@example.org' WHERE id=? AND project_id=?",
  ).run('2026-12-01T00:00:00Z', repeat, id);
  const migrated = add('Migrated');
  move(migrated, 'NEW', 'INTERESTED', created);
  move(migrated, 'INTERESTED', 'REPLIED', entered, 'migration');
  move(add('Legacy'), 'NEW', 'PROPOSAL_SENT', created);
  const columns = await board();
  const cards = (stage: string) => columns.find((c) => c.stage === stage)!.cards;
  assert.deepEqual(cards('CONTACTED'), [
    { id: repeat, name: 'Repeat', score: null, assigned_to_name: null, entered_at: entered },
  ]);
  assert.equal(cards('REPLIED')[0].entered_at, entered);
  assert.equal(cards('PROPOSAL')[0].entered_at, created);
});

test('hidden stages stay hidden even for direct requests and project access is enforced', async (t) => {
  const { db, app, agent, id, url, owner, board, add, move } = await fixture(t);
  move(add('Audit'), 'REPLIED', 'AUDIT_SENT', entered);
  assert.equal((await board('?stage=AUDIT_SENT'))[0].count, 1);
  db.prepare(
    "INSERT OR REPLACE INTO settings(key,value) VALUES ('stage_audit_sent_enabled','0')",
  ).run();
  assert.ok(!(await board()).some((c) => c.stage === 'AUDIT_SENT'));
  assert.deepEqual(await board('?stage=AUDIT_SENT'), []);
  await request(app).get(url).expect(401);
  db.prepare("UPDATE accounts SET role='researcher' WHERE id=?").run(owner);
  await agent.get(url).expect(404);
  db.prepare(
    "INSERT INTO project_members (project_id,account_id,assigned_by,assigned_at) VALUES (?,?,'Test',?)",
  ).run(id, owner, entered);
  await agent.get(url).expect(200);
  db.prepare("UPDATE accounts SET role='sales' WHERE id=?").run(owner);
  await agent.get(url).expect(200);
  db.prepare('DELETE FROM project_members WHERE project_id=? AND account_id=?').run(id, owner);
  await agent.get(url).expect(404);
});
