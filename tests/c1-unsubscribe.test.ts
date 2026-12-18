import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { unsuppressRecipient } from '../server/outreach';
import type { Generate } from '../server/ai';
import type { ReadInbox, ReceivedMail } from '../server/imap';
import type { Project, Lead } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

const noAi: Generate = async () => {
  throw new Error('This test must not call an AI provider.');
};

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c1-unsub-'));
  const host = 'unsub.example.com';
  const sent: Array<{ to: string; messageId?: string; subject: string }> = [];
  let inboxQueue: ReceivedMail[] = [];
  let uidValidity = 'uv-1';
  let lastUid = 1;

  const readInbox: ReadInbox = async () => {
    const batch = inboxQueue;
    inboxQueue = [];
    for (const m of batch) lastUid = Math.max(lastUid, m.uid);
    return { uid_validity: uidValidity, last_uid: lastUid, messages: batch };
  };

  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    runJobs: false,
    generate: noAi,
    readInbox,
    sendMail: async (_config, message) => {
      message.beforeSend?.();
      sent.push({ to: message.to, messageId: message.messageId, subject: message.subject });
    },
  });

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', host)
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Manager Unsub',
      username: 'manager-unsub',
      password: 'Disposable-unsub-password-2026',
    });
  assert.equal(setup.status, 201, setup.text);
  const adminCsrf = setup.body.csrf_token as string;

  const admin = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
    const call = adminAgent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', adminCsrf);
    return body === undefined ? call : call.send(body);
  };

  const pRes = await admin('post', '/projects', { name: 'Unsub Project' });
  assert.equal(pRes.status, 201, pRes.text);
  const project = pRes.body as Project;

  // Create a BDA owner on the project
  const bdaRes = await admin('post', '/users', {
    name: 'Nadia Owner',
    username: 'nadia-owner',
    password: 'Disposable-bda-password-2026',
    role: 'researcher',
  });
  assert.equal(bdaRes.status, 201, bdaRes.text);
  const bdaId = bdaRes.body.id as number;
  await admin('put', `/users/${bdaId}/projects`, { project_ids: [project.id] });

  const bdaAgent = request.agent(instance.app);
  const bdaLogin = await bdaAgent
    .post('/api/auth/login')
    .set('Host', host)
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'nadia-owner', password: 'Disposable-bda-password-2026' });
  assert.equal(bdaLogin.status, 200, bdaLogin.text);
  const bdaCsrf = bdaLogin.body.csrf_token as string;
  const bda = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
    const call = bdaAgent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', bdaCsrf);
    return body === undefined ? call : call.send(body);
  };

  // Configure outgoing SMTP and incoming IMAP on primary mailbox
  const smtp = await admin('put', `/projects/${project.id}/mailbox/email`, {
    host: '8.8.8.8',
    port: 587,
    secure: false,
    username: 'outreach@unsub.example.com',
    password: 'smtp-secret-password',
    from_name: 'Nadia Team',
    from_email: 'outreach@unsub.example.com',
    reply_to: 'outreach@unsub.example.com',
    copy_to: 'copy@unsub.example.com',
    signature: 'Best, Nadia',
    booking_link: '',
    outreach_proof: '',
  });
  assert.equal(smtp.status, 200, smtp.text);
  const curImap = await admin('get', `/projects/${project.id}/mailbox/settings`);
  assert.equal(curImap.status, 200, curImap.text);
  const imap = await admin('put', `/projects/${project.id}/mailbox/settings`, {
    revision: curImap.body.revision,
    host: '8.8.8.8',
    username: 'outreach@unsub.example.com',
    folder: 'INBOX',
    password: 'imap-secret-password',
    enabled: true,
  });
  assert.equal(imap.status, 200, imap.text);

  async function addQualifiedLead(name: string, email: string) {
    const res = await admin('post', `/projects/${project.id}/leads`, {
      name,
      website: `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example.com`,
      contact_name: 'Alex Buyer',
      contact_email: email,
    });
    assert.equal(res.status, 201, res.text);
    const lead = res.body as Lead;
    // Assign to BDA and move to QUALIFIED stage so email can be sent
    const stamp = new Date().toISOString();
    instance.db
      .prepare("UPDATE leads SET assigned_to=?, assigned_at=?, status='QUALIFIED', score=85 WHERE id=?")
      .run(bdaId, stamp, lead.id);
    instance.db
      .prepare(
        "INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason) VALUES (?, ?, 'NEW', 'QUALIFIED', 1, 'Manager Unsub', ?, 'person', '')",
      )
      .run(project.id, lead.id, stamp);
    return lead;
  }

  function addEnrolledFunnel(lead: Lead, recipient: string, stopOnReply: boolean, createdAt: string) {
    const fId = Number(
      instance.db
        .prepare(
          `INSERT INTO funnels (project_id, name, audience, steps_json, status, revision, created_at, created_by, stop_on_reply)
           VALUES (?, ?, '', '[]', 'ACTIVE', 1, ?, 'Manager Unsub', ?)`,
        )
        .run(project.id, `Seq stop=${stopOnReply}`, createdAt, stopOnReply ? 1 : 0).lastInsertRowid,
    );
    const eId = Number(
      instance.db
        .prepare(
          `INSERT INTO funnel_enrollments
            (project_id, funnel_id, lead_id, recipient, lead_revision, training_version, account_id, created_by, status, next_step, next_send_at, reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, 1, ?, 'Nadia Owner', 'QUEUED', 1, ?, '', ?, ?)`,
        )
        .run(project.id, fId, lead.id, recipient.toLowerCase(), bdaId, Date.now() + 3600_000, createdAt, createdAt)
        .lastInsertRowid,
    );
    return { funnelId: fId, enrollmentId: eId };
  }

  async function sendInitialEmail(lead: Lead, to: string, createdAtOverride?: string) {
    const res = await bda('post', `/projects/${project.id}/leads/${lead.id}/email`, {
      to,
      subject: 'Quick note',
      body: 'Hello Alex, quick question about your process.',
    });
    assert.equal(res.status, 201, res.text);
    const lastSent = sent[sent.length - 1];
    assert.ok(lastSent?.messageId, 'sent message must have a Message-ID');
    if (createdAtOverride) {
      instance.db
        .prepare('UPDATE email_messages SET created_at=? WHERE internet_message_id=?')
        .run(createdAtOverride, lastSent.messageId);
      instance.db
        .prepare('UPDATE email_deliveries SET started_at=? WHERE recipient=?')
        .run(Date.parse(createdAtOverride), to.toLowerCase());
    }
    return lastSent.messageId;
  }

  function queueReply(msg: Partial<ReceivedMail> & { uid: number; from_email: string; references: string[] }) {
    inboxQueue.push({
      uid: msg.uid,
      message_id: msg.message_id ?? `<reply-${msg.uid}@prospect.example.com>`,
      references: msg.references,
      from_email: msg.from_email,
      from_name: msg.from_name ?? 'Alex Buyer',
      to_email: 'outreach@unsub.example.com',
      subject: msg.subject ?? 'Re: Quick note',
      body: msg.body ?? 'Thanks for reaching out.',
      received_at: msg.received_at ?? new Date(Date.now() + 1000).toISOString(),
      attachment_count: 0,
      notice: '',
    });
  }

  return {
    ...instance,
    dir,
    host,
    project,
    bdaId,
    admin,
    bda,
    sent,
    addQualifiedLead,
    addEnrolledFunnel,
    sendInitialEmail,
    queueReply,
    sync: () => admin('post', `/projects/${project.id}/mailbox/sync`, {}),
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('unsubscribe reply blocks address immediately even when stop_on_reply is off, notifies owner, keeps reply in Inbox', async () => {
  const f = await createFixture();
  try {
    const email = 'alex@northstar.example.com';
    const lead = await f.addQualifiedLead('Northstar Valves', email);
    const sentAt = '2026-12-10T10:00:00.000Z';
    const messageId = await f.sendInitialEmail(lead, email, sentAt);
    const { enrollmentId } = f.addEnrolledFunnel(lead, email, false, sentAt);

    f.queueReply({
      uid: 10,
      from_email: email,
      references: [messageId],
      body: 'Hi, please unsubscribe me from these emails.',
      received_at: '2026-12-10T11:00:00.000Z',
    });

    const synced = await f.sync();
    assert.equal(synced.status, 200, synced.text);
    assert.equal(synced.body.received, 1);

    // 1. Enrollment with stop_on_reply=0 is stopped/UNSUBSCRIBED
    const enr = f.db
      .prepare('SELECT status FROM funnel_enrollments WHERE id=?')
      .get(enrollmentId) as { status: string };
    assert.equal(enr.status, 'UNSUBSCRIBED');

    // 2. Address is suppressed workspace-wide
    const sup = f.db
      .prepare('SELECT recipient, reason FROM email_suppressions WHERE recipient=?')
      .get(email) as { recipient: string; reason: string } | undefined;
    assert.ok(sup, 'recipient must be suppressed in email_suppressions');

    // 3. Lead outreach_status is UNSUBSCRIBED and outreach event written
    const leadRow = f.db
      .prepare('SELECT outreach_status FROM leads WHERE id=?')
      .get(lead.id) as { outreach_status: string };
    assert.equal(leadRow.outreach_status, 'UNSUBSCRIBED');

    const events = f.db
      .prepare("SELECT outcome FROM outreach_events WHERE project_id=? AND lead_id=? AND outcome='UNSUBSCRIBED'")
      .all(f.project.id, lead.id);
    assert.equal(events.length, 1);

    // 4. Owner receives exact bell notification
    const notifRes = await f.bda('get', '/notifications');
    assert.equal(notifRes.status, 200, notifRes.text);
    const matchNotif = notifRes.body.items.find(
      (n: { title: string; lead_id: number }) =>
        n.lead_id === lead.id &&
        n.title === 'Northstar Valves: asked not to be emailed again. Further emails are blocked.',
    );
    assert.ok(matchNotif, 'owner must receive the exact unsubscribe notification');

    // 5. Inbox still shows the reply
    const inboxRes = await f.bda('get', `/projects/${f.project.id}/inbox?filter=all`);
    assert.equal(inboxRes.status, 200, inboxRes.text);
    assert.ok(
      inboxRes.body.items.some(
        (item: { lead_id: number; reply_category: string }) =>
          item.lead_id === lead.id && item.reply_category === 'UNSUBSCRIBE',
      ),
      'Inbox must still show the unsubscribe reply',
    );

    // 6. Later send attempt is refused (409)
    const retrySend = await f.bda('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: email,
      subject: 'Following up',
      body: 'Checking in again about our earlier note to you.',
    });
    assert.equal(retrySend.status, 409, retrySend.text);
  } finally {
    f.dispose();
  }
});

test('normal reply is unchanged: does not suppress address and leaves stop_on_reply=0 enrollment queued', async () => {
  const f = await createFixture();
  try {
    const email = 'buyer@normalco.example.com';
    const lead = await f.addQualifiedLead('Normal Co', email);
    const sentAt = '2026-12-10T10:00:00.000Z';
    const messageId = await f.sendInitialEmail(lead, email, sentAt);
    const { enrollmentId } = f.addEnrolledFunnel(lead, email, false, sentAt);

    f.queueReply({
      uid: 20,
      from_email: email,
      references: [messageId],
      body: 'Interesting, could you send more details about pricing?',
      received_at: '2026-12-10T11:00:00.000Z',
    });

    const synced = await f.sync();
    assert.equal(synced.status, 200, synced.text);

    // Not suppressed
    const sup = f.db
      .prepare('SELECT 1 FROM email_suppressions WHERE recipient=?')
      .get(email);
    assert.equal(sup, undefined);

    // Enrollment with stop_on_reply=0 remains QUEUED
    const enr = f.db
      .prepare('SELECT status FROM funnel_enrollments WHERE id=?')
      .get(enrollmentId) as { status: string };
    assert.equal(enr.status, 'QUEUED');

    // Outreach status is REPLIED
    const leadRow = f.db
      .prepare('SELECT outreach_status FROM leads WHERE id=?')
      .get(lead.id) as { outreach_status: string };
    assert.equal(leadRow.outreach_status, 'REPLIED');
  } finally {
    f.dispose();
  }
});

test('historical (older) unsubscribe reply does not re-suppress after a person removed the block', async () => {
  const f = await createFixture();
  try {
    const email = 'alex@reopened.example.com';
    const lead = await f.addQualifiedLead('Reopened Works', email);
    const sentAt = '2026-12-01T10:00:00.000Z';
    const messageId = await f.sendInitialEmail(lead, email, sentAt);

    // First unsubscribe reply arrives and blocks the address
    f.queueReply({
      uid: 30,
      from_email: email,
      references: [messageId],
      body: 'Please unsubscribe me.',
      received_at: '2026-12-01T11:00:00.000Z',
    });
    assert.equal((await f.sync()).status, 200);
    assert.ok(f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(email));

    // A person undoes the wrong block via the suppression removal helper
    unsuppressRecipient(f.db, email, 'Manager Unsub');
    assert.equal(
      f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(email),
      undefined,
    );

    // An older (historical) unsubscribe reply arrives later in sync
    f.queueReply({
      uid: 31,
      from_email: email,
      references: [messageId],
      body: 'Please remove me from your list.',
      received_at: '2026-12-01T10:30:00.000Z',
    });
    assert.equal((await f.sync()).status, 200);

    // Must NOT re-suppress the address
    assert.equal(
      f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(email),
      undefined,
      'older reply must not re-suppress after block was removed',
    );

    // Sending again still succeeds
    const sendAgain = await f.bda('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: email,
      subject: 'Re: Quick note',
      body: 'Following up as discussed.',
    });
    assert.equal(sendAgain.status, 201, sendAgain.text);
  } finally {
    f.dispose();
  }
});
