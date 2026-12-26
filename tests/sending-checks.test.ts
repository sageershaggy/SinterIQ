import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkQueries,
  latestSendingCheck,
  runSendingCheck,
  startSendingChecks,
} from '../server/sending-checks';
import { setImmediate as drain } from 'node:timers/promises';
import { createFixture } from './send-gate-fixture';

const day = 86_400_000;
test('the check runs shortly after boot and once at 21:00 workspace time', async (t) => {
  const fx = await createFixture(Date.parse('2026-12-16T15:28:00Z'));
  t.after(fx.dispose);
  fx.db
    .prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('sending_policy',?)")
    .run(JSON.stringify({ timezone: 'Asia/Kolkata' }));
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  startSendingChecks(fx.db, fx.getNow);
  const count = () => fx.db.prepare('SELECT count(*) FROM sending_checks').pluck().get();
  assert.equal(count(), 0);
  t.mock.timers.tick(5000);
  await drain();
  assert.equal(count(), 1);
  for (const expected of [1, 2, 2]) {
    fx.setNow(fx.getNow() + 60_000);
    t.mock.timers.tick(60_000);
    await drain();
    assert.equal(count(), expected);
  }
});

test('daily counts are read only, alert Managers once for new faults and keep 30 results', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, proj, admin, bda } = fx;
  const time = fx.getNow(),
    iso = new Date(time).toISOString();
  const { id, contact_email: to } = await fx.createQualifiedLead('Below');
  db.prepare('UPDATE leads SET score=69 WHERE project_id=? AND id=?').run(proj.id, id);
  const notices = () =>
    db
      .prepare("SELECT count(*) FROM project_notifications WHERE kind='sending_check'")
      .pluck()
      .get();
  await runSendingCheck(db, time);
  assert.equal(latestSendingCheck(db)?.below_score, 1);
  assert.equal(notices(), 0);
  const message =
    db.prepare(`INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at)
 VALUES(?,?,?,'Hello',?,'SENT','Sender',?)`);
  message.run(proj.id, id, to, 'Dear [Name]', iso);
  message.run(proj.id, id, 'old@example.org', '[Name]', new Date(time - day).toISOString());
  const fault =
    db.prepare(`INSERT INTO email_deliveries(project_id,lead_id,recipient,delivery_key,status,started_at)
 VALUES(?,?,?,hex(randomblob(12)),?,?)`);
  fault.run(proj.id, id, to, 'UNKNOWN', time - 2 * day);
  fault.run(proj.id, id, to, 'UNKNOWN', time);
  fault.run(proj.id, id, to, 'FAILED', time);
  fault.run(proj.id, id, to, 'BLOCKED', time);
  db.prepare(
    'UPDATE address_confirmations SET confirmed_at=? WHERE project_id=? AND lead_id=?',
  ).run(new Date(time + 1).toISOString(), proj.id, id);
  await runSendingCheck(db, time);
  const result = {
    checked_at: time,
    placeholders: 1,
    failed: 1,
    uncertain: 1,
    open: 2,
    unconfirmed: 1,
    below_score: 1,
    threshold: 70,
  };
  assert.deepEqual(latestSendingCheck(db), result);
  assert.deepEqual((await admin('get', '/mailboxes').expect(200)).body.check, result);
  await bda('get', '/mailboxes').expect(403);
  const visible = async (caller: typeof admin) =>
    (await caller('get', '/notifications')).body.items.some(
      (n: { kind: string }) => n.kind === 'sending_check',
    );
  assert.ok(await visible(admin));
  assert.ok(!(await visible(bda)));
  fault.run(proj.id, id, to, 'FAILED', time + 1);
  await runSendingCheck(db, time + 1);
  assert.equal(notices(), 1);
  await runSendingCheck(db, time + day + 2);
  assert.equal(notices(), 1);
  assert.equal(latestSendingCheck(db)?.open, 2);
  fault.run(proj.id, id, to, 'FAILED', time + day + 3);
  for (let i = 3; i <= 35; i++) await runSendingCheck(db, time + day + i);
  assert.equal(notices(), 2);
  assert.equal(db.prepare('SELECT count(*) FROM sending_checks').pluck().get(), 30);
  assert.equal(
    db.prepare("SELECT count(*) FROM email_deliveries WHERE status='UNKNOWN'").pluck().get(),
    2,
  );
});

test('sending check query plans at 110,000 companies', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, proj } = fx;
  const time = fx.getNow(),
    end = new Date(time).toISOString(),
    start = new Date(time - day).toISOString();
  db.transaction(() => {
    db.prepare(
      `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<110000)
 INSERT INTO leads(project_id,name,name_key,created_at,updated_at,score)
 SELECT ?,'Company '||i,'company'||i,?,?,65 FROM n`,
    ).run(proj.id, start, start);
    db.prepare(
      `INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
 SELECT project_id,id,'NEW','QUALIFIED','Test',CASE WHEN id<=1000 THEN ? ELSE ? END FROM leads WHERE project_id=?`,
    ).run(end, start, proj.id);
    db.prepare(
      `INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at)
 SELECT project_id,id,'a@example.org','Note','Test','SENT','Test',CASE WHEN id<=25 THEN ? ELSE ? END FROM leads WHERE project_id=?`,
    ).run(end, start, proj.id);
    db.prepare(
      `INSERT INTO email_deliveries(project_id,lead_id,recipient,delivery_key,status,started_at,message_id,address_confirmed)
 SELECT project_id,lead_id,to_email,'test:'||id,'SENT',?,id,1 FROM email_messages WHERE project_id=?`,
    ).run(time, proj.id);
  })();
  const params = {
    sent: [start, end, start, 0],
    recent: [time - day, time],
    open: [],
    qualified: [start, end, 70],
  };
  for (const key of Object.keys(checkQueries) as (keyof typeof checkQueries)[]) {
    const sql = checkQueries[key],
      args = params[key];
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args) as { detail: string }[];
    const before = performance.now();
    db.prepare(sql).all(...args);
    const ms = performance.now() - before;
    const detail = plan.map((p) => p.detail).join(' | ');
    console.log('PLAN', key, ms.toFixed(2) + 'ms', detail);
    assert.match(detail, /INDEX/);
    assert.ok(ms < 100, key + ' took ' + ms + ' ms');
  }
  await runSendingCheck(db, time);
  assert.equal(latestSendingCheck(db)?.below_score, 1000);
});
