import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../server/app';
import { defaultSendLaterSlot } from '../shared/send-later';
import { approveSteps, createFixture } from './send-gate-fixture';

const day = 86_400_000;
type Fixture = Awaited<ReturnType<typeof createFixture>>;
async function company(fx: Fixture, name: string) {
  const { id, contact_email: to } = await fx.createQualifiedLead(name);
  const base = `/projects/${fx.proj.id}/leads/${id}`;
  const mail = base + '/email';
  const doc = {
    to,
    subject: 'About your pumps',
    html: '<p>Could we talk about the pump order?</p>',
  };
  const send = (patch = {}) => fx.bda('post', mail, { ...doc, ...patch });
  return { id, mail, doc, send, gate: base + '/send-gate' };
}

test('copy mailbox full after acceptance, new keys, and a genuine day-four follow-up', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { send, doc, mail } = await company(fx, 'Copy');
  fx.hooks.accepted = async () => ({ copyRefused: true });
  await send().expect(201);
  assert.ok(fx.sent[0].bcc);
  const second = await fx.admin('post', mail, { ...doc, to: doc.to.toUpperCase() }).expect(409);
  assert.match(second.body.error, /BDA Sender sent this message.*2026-12-16 08:00 UTC/);
  fx.setNow(fx.getNow() + day - 1);
  const follow = { subject: 'Following up' };
  assert.match((await send(follow).expect(409)).body.error, /24 hours/);
  assert.equal(fx.sent.length, 1);
  fx.setNow(fx.getNow() + 3 * day + 1);
  fx.db
    .prepare("UPDATE mailboxes SET signature='Another sign-off' WHERE project_id=?")
    .run(fx.proj.id);
  await send().expect(409);
  await send(follow).expect(201);
  await send(follow).expect(409);
  assert.deepEqual(
    fx.sent.map((m) => m.subject),
    [doc.subject, follow.subject],
  );
});

test('the same words count as the same message on every screen and in every layout', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { send, doc } = await company(fx, 'Layout');
  await send({ html: undefined, body: 'Could we talk about the pump order?' }).expect(201);
  fx.setNow(fx.getNow() + 3 * day);
  assert.match((await send().expect(409)).body.error, /cannot be sent twice/);
  await send({ html: '<p><b>Could we talk</b> about   the pump order?</p>' }).expect(409);
  await send({ html: '<h2>Could we talk about the pump order?</h2>' }).expect(409);
  // A send by the earlier version has no fingerprint.
  fx.db.prepare('UPDATE email_deliveries SET message_hash=NULL').run();
  await send({ html: '<h2>Could we talk about the pump order?</h2>' }).expect(409);
  assert.equal(fx.sent.filter((m) => m.to === doc.to).length, 1);
});

test('a scheduled email and a follow-up due within 24 hours wait and then go', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, admin, proj } = fx;
  db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(proj.id);
  for (const route of ['scheduled', 'sequence']) {
    const { id, send, doc, mail } = await company(fx, 'Wait ' + route);
    const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
    if (route === 'scheduled')
      await fx.bda('post', mail + '/schedule', { ...doc, scheduled_for: slot.iso }).expect(201);
    else {
      db.prepare(
        "UPDATE leads SET status='QUALIFIED',latest_run_id=1,training_version=1,qualified_revision=revision WHERE project_id=? AND id=?",
      ).run(proj.id, id);
      const steps = [{ delay_days: 0, subject: 'Sequence opener', body: 'May we discuss the pumps you use?' }];
      const f = db
        .prepare(
          "INSERT INTO funnels(project_id,name,steps_json,status,created_at,created_by) VALUES(?,'Waiting',?,'ACTIVE',?,'Manager')",
        )
        .run(proj.id, JSON.stringify(steps), slot.iso).lastInsertRowid;
      await admin('post', `/projects/${proj.id}/funnels/${f}/enrollments`, { lead_ids: [id] }).expect(201);
      await approveSteps(db, admin);
      db.prepare('UPDATE funnel_enrollments SET next_send_at=? WHERE project_id=? AND lead_id=?').run(
        slot.scheduled_for, proj.id, id,
      );
    }
    // Another message reaches the same person first.
    fx.setNow(slot.scheduled_for);
    db.prepare(
      "INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at) VALUES(?,?,0,?,'SENT',?)",
    ).run('earlier:' + route, proj.id, doc.to, fx.getNow() - 3_600_000);
    const tick = () => (route === 'scheduled' ? fx.sendLater.tick() : fx.funnels.tick());
    const mine = () => fx.sent.filter((m) => m.to === doc.to).length;
    const state = () =>
      db
        .prepare(
          route === 'scheduled'
            ? 'SELECT status,scheduled_for due FROM scheduled_emails WHERE lead_id=?'
            : 'SELECT status,next_send_at due FROM funnel_enrollments WHERE lead_id=?',
        )
        .get(id) as { status: string; due: number };
    await tick();
    assert.equal(mine(), 0, route);
    assert.equal(state().status, route === 'scheduled' ? 'SCHEDULED' : 'QUEUED');
    assert.equal(state().due, slot.scheduled_for - 3_600_000 + day);
    assert.equal(
      db.prepare("SELECT count(*) FROM email_messages WHERE lead_id=? AND status='FAILED'").pluck().get(id),
      0,
    );
    // The first working time after the wait.
    for (let hour = 0; hour < 120 && !mine(); hour++) {
      fx.setNow(fx.getNow() + 3_600_000);
      await tick();
    }
    assert.equal(mine(), 1, route + ' ' + JSON.stringify(state()));
    assert.ok(fx.getNow() >= slot.scheduled_for - 3_600_000 + day);
  }
});

test('an earlier email from another project blocks, without saying who sent it or when', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { send, doc } = await company(fx, 'Shared person');
  const other = fx.db
    .prepare("INSERT INTO projects(name,created_at,updated_at) VALUES('Other','today','today')")
    .run().lastInsertRowid;
  const lead = fx.db
    .prepare("INSERT INTO leads(project_id,name,name_key,created_at,updated_at) VALUES(?,'X','x','today','today')")
    .run(other).lastInsertRowid;
  const message = fx.db
    .prepare(
      "INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at) VALUES(?,?,?,'Hi','Hi','SENT','Hidden Sender',?)",
    )
    .run(other, lead, doc.to, new Date(fx.getNow() - 3_600_000).toISOString()).lastInsertRowid;
  const refused = async () => (await send().expect(409)).body.error as string;
  // First as older history without a delivery record, then with one.
  assert.equal(await refused(), 'This person was emailed recently. Wait 24 hours between outreach emails.');
  fx.db
    .prepare(
      "INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,message_id,started_at) VALUES('other',?,?,?,'SENT',?,?)",
    )
    .run(other, lead, doc.to, message, fx.getNow() - 3_600_000);
  assert.equal(await refused(), 'This person was emailed recently. Wait 24 hours between outreach emails.');
  // An unconfirmed address is refused by the gate and says nothing about earlier emails.
  fx.db.prepare('DELETE FROM address_confirmations').run();
  assert.doesNotMatch(await refused(), /emailed recently|Hidden Sender/);
  assert.equal(fx.sent.length, 0);
});

test('lost acceptance and Manager confirmation clear only the original, unchanged draft', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  fx.hooks.accepted = async () => {
    throw new Error('Confirmation lost');
  };
  for (const edit of [false, true]) {
    const { send, doc, mail, gate, id } = await company(fx, 'Confirmation ' + edit);
    const save = (revision: number, subject: string) =>
      fx.bda('put', mail + '/draft', { ...doc, preview_text: '', revision, subject }).expect(200);
    await save(0, doc.subject);
    await send({ clear_draft: true }).expect(502);
    assert.match((await send().expect(409)).body.error, /uncertain/);
    if (edit) await save(1, 'Later edit');
    const delivery = fx.db
      .prepare(
        "SELECT id FROM email_deliveries WHERE project_id=? AND lead_id=? AND status='UNKNOWN'",
      )
      .pluck()
      .get(fx.proj.id, id);
    await fx
      .admin('post', gate, { action: 'resolve', id: delivery, sent: true, note: 'Server receipt' })
      .expect(200);
    const saved = (await fx.bda('get', mail + '/draft').expect(200)).body.saved.document;
    assert.equal(saved?.subject, edit ? 'Later edit' : undefined);
    await send({ subject: 'New question' }).expect(409);
    fx.setNow(fx.getNow() + 4 * day);
    await send().expect(409);
    assert.equal(fx.sent.filter((m) => m.to === doc.to).length, 1);
  }
});

test('double click, scheduled and sequence reservations each beat a concurrent composer exactly once', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, admin, proj } = fx;
  db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(
    proj.id,
  );
  for (const route of ['composer', 'scheduled', 'sequence']) {
    const { id, send, doc, mail } = await company(fx, route);
    const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
    if (route === 'scheduled')
      await fx.bda('post', mail + '/schedule', { ...doc, scheduled_for: slot.iso }).expect(201);
    if (route === 'sequence') {
      db.prepare(
        "UPDATE leads SET status='QUALIFIED',latest_run_id=1,training_version=1,qualified_revision=revision WHERE project_id=? AND id=?",
      ).run(proj.id, id);
      const steps = [
        { delay_days: 0, subject: 'Sequence opener', body: 'May we discuss the pumps you use?' },
      ];
      const f = db
        .prepare(
          "INSERT INTO funnels(project_id,name,steps_json,status,created_at,created_by) VALUES(?,'Pump orders',?,'ACTIVE',?,'Manager')",
        )
        .run(proj.id, JSON.stringify(steps), slot.iso).lastInsertRowid;
      await admin('post', `/projects/${proj.id}/funnels/${f}/enrollments`, {
        lead_ids: [id],
      }).expect(201);
      await approveSteps(db, admin);
      db.prepare(
        'UPDATE funnel_enrollments SET next_send_at=? WHERE project_id=? AND lead_id=?',
      ).run(slot.scheduled_for, proj.id, id);
    }
    fx.setNow(slot.scheduled_for);
    let reason = '';
    fx.hooks.before = async () => {
      fx.hooks.before = undefined;
      const competing = await send().expect(409);
      reason = competing.body.error;
    };
    if (route === 'composer') await send().expect(201);
    if (route === 'scheduled') await fx.sendLater.tick();
    if (route === 'sequence') await fx.funnels.tick();
    assert.match(reason, /started sending.*UTC.*in progress/, route);
    assert.equal(fx.sent.filter((m) => m.to === doc.to).length, 1, route);
  }
});

test('restart at acceptance immediately marks the reserved delivery unknown and never retries', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { mail, doc } = await company(fx, 'Crash');
  const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
  await fx.bda('post', mail + '/schedule', { ...doc, scheduled_for: slot.iso }).expect(201);
  fx.setNow(slot.scheduled_for);
  const dataDir = path.join(fx.dir, 'interrupted');
  fs.mkdirSync(dataDir);
  const key = '.innovista-encryption-key';
  if (fs.existsSync(path.join(fx.dir, key)))
    fs.copyFileSync(path.join(fx.dir, key), path.join(dataDir, key));
  fx.hooks.accepted = async () => {
    await fx.db.backup(path.join(dataDir, 'innovista.db'));
  };
  await fx.sendLater.tick();
  const restarted = createApp({
    dataDir,
    runJobs: false,
    clock: fx.getNow,
    sendMail: async (_, msg) => {
      fx.sent.push(msg);
    },
  });
  try {
    assert.equal(
      restarted.db.prepare('SELECT status FROM email_deliveries').pluck().get(),
      'UNKNOWN',
    );
    assert.equal(
      restarted.db.prepare('SELECT status FROM scheduled_emails').pluck().get(),
      'BLOCKED',
    );
    fx.setNow(fx.getNow() + 4 * day);
    await restarted.sendLater.tick();
    await restarted.funnels.tick();
    assert.equal(fx.sent.length, 1);
  } finally {
    restarted.db.close();
  }
});
