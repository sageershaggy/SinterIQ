import { confirmAddress } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { detectReplyHeuristic, extractNewReplyText } from '../server/reply-intelligence';
import { suppressRecipient } from '../server/outreach';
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
  const sent: Array<{ to: string; messageId?: string; subject: string; unsubscribeUrl?: string }> = [];
  const inboxByUser = new Map<string, ReceivedMail[]>();
  const lastUidByUser = new Map<string, number>();

  const readInbox: ReadInbox = async (config) => {
    const key = config.username.toLowerCase();
    const batch = inboxByUser.get(key) ?? [];
    inboxByUser.set(key, []);
    let lastUid = lastUidByUser.get(key) ?? 1;
    for (const m of batch) lastUid = Math.max(lastUid, m.uid);
    lastUidByUser.set(key, lastUid);
    return { uid_validity: 'uv-1', last_uid: lastUid, messages: batch };
  };

  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    runJobs: false,
    generate: noAi,
    readInbox,
    sendMail: async (_config, message) => {
      message.beforeSend?.();
      sent.push({
        to: message.to,
        messageId: message.messageId,
        subject: message.subject,
        unsubscribeUrl: message.unsubscribeUrl,
      });
    },
  });

  const makeReq = (agent: ReturnType<typeof request.agent>, csrf: string) => {
    return (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const call = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? call : call.send(body);
    };
  };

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
  const admin = makeReq(adminAgent, setup.body.csrf_token);

  const pRes = await admin('post', '/projects', { name: 'Unsub Project' });
  assert.equal(pRes.status, 201, pRes.text);
  const project = pRes.body as Project;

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
  const bda = makeReq(bdaAgent, bdaLogin.body.csrf_token);

  const salesRes = await admin('post', '/users', {
    name: 'Tariq Sales',
    username: 'tariq-sales',
    password: 'Disposable-sales-password-2026',
    role: 'sales',
  });
  assert.equal(salesRes.status, 201, salesRes.text);
  const salesId = salesRes.body.id as number;
  await admin('put', `/users/${salesId}/projects`, { project_ids: [project.id] });
  const salesAgent = request.agent(instance.app);
  const salesLogin = await salesAgent
    .post('/api/auth/login')
    .set('Host', host)
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'tariq-sales', password: 'Disposable-sales-password-2026' });
  const sales = makeReq(salesAgent, salesLogin.body.csrf_token);

  async function configureMailbox(projectId: number, username = 'outreach@unsub.example.com') {
    const smtp = await admin('put', `/projects/${projectId}/mailbox/email`, {
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username,
      password: 'smtp-secret-password',
      from_name: 'Nadia Team',
      from_email: username,
      reply_to: username,
      copy_to: 'copy@unsub.example.com',
      signature: 'Best, Nadia',
      booking_link: '',
      outreach_proof: '',
    });
    assert.equal(smtp.status, 200, smtp.text);
    const curImap = await admin('get', `/projects/${projectId}/mailbox/settings`);
    assert.equal(curImap.status, 200, curImap.text);
    const imap = await admin('put', `/projects/${projectId}/mailbox/settings`, {
      revision: curImap.body.revision,
      host: '8.8.8.8',
      username,
      folder: 'INBOX',
      password: 'imap-secret-password',
      enabled: true,
    });
    assert.equal(imap.status, 200, imap.text);
  }

  await configureMailbox(project.id);

  async function addQualifiedLead(name: string, email: string, projectId = project.id) {
    const res = await admin('post', `/projects/${projectId}/leads`, {
      name,
      website: `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example.com`,
      contact_name: 'Alex Buyer',
      contact_email: email,
    });
    assert.equal(res.status, 201, res.text);
    const lead = res.body as Lead;
    const stamp = new Date().toISOString();
    instance.db
      .prepare("UPDATE leads SET assigned_to=?, assigned_at=?, status='QUALIFIED', score=85 WHERE id=?")
      .run(bdaId, stamp, lead.id);
    instance.db
      .prepare(
        "INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason) VALUES (?, ?, 'NEW', 'QUALIFIED', 1, 'Manager Unsub', ?, 'person', '')",
      )
      .run(projectId, lead.id, stamp);
    return lead;
  }

  function addEnrolledFunnel(
    lead: Lead,
    recipient: string,
    stopOnReply: boolean,
    createdAt: string,
    opts?: { status?: string; contactId?: number | null },
  ) {
    const fId = Number(
      instance.db
        .prepare(
          `INSERT INTO funnels (project_id, name, audience, steps_json, status, revision, created_at, created_by, stop_on_reply)
           VALUES (?, ?, '', '[]', 'ACTIVE', 1, ?, 'Manager Unsub', ?)`,
        )
        .run(lead.project_id, `Seq stop=${stopOnReply}`, createdAt, stopOnReply ? 1 : 0)
        .lastInsertRowid,
    );
    const eId = Number(
      instance.db
        .prepare(
          `INSERT INTO funnel_enrollments
            (project_id, funnel_id, lead_id, recipient, lead_revision, training_version, account_id, created_by, status, next_step, next_send_at, reason, created_at, updated_at, contact_id)
           VALUES (?, ?, ?, ?, 1, 1, ?, 'Nadia Owner', ?, 1, ?, '', ?, ?, ?)`,
        )
        .run(
          lead.project_id,
          fId,
          lead.id,
          recipient.toLowerCase(),
          bdaId,
          opts?.status ?? 'QUEUED',
          Date.now() + 3600_000,
          createdAt,
          createdAt,
          opts?.contactId ?? null,
        ).lastInsertRowid,
    );
    return { funnelId: fId, enrollmentId: eId };
  }

  async function sendInitialEmail(
    lead: Lead,
    to: string,
    createdAtOverride?: string,
    caller: typeof bda = bda,
  ) {
    confirmAddress(instance.db, lead.project_id, lead.id, to);
    const res = await caller('post', `/projects/${lead.project_id}/leads/${lead.id}/email`, {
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
        .prepare('UPDATE email_deliveries SET started_at=? WHERE recipient=? AND lead_id=?')
        .run(Date.parse(createdAtOverride), to.toLowerCase(), lead.id);
    }
    return lastSent;
  }

  function queueReply(
    msg: Partial<ReceivedMail> & { uid: number; from_email: string; references: string[] },
    mailboxUser = 'outreach@unsub.example.com',
  ) {
    const key = mailboxUser.toLowerCase();
    const list = inboxByUser.get(key) ?? [];
    list.push({
      uid: msg.uid,
      message_id: msg.message_id ?? `<reply-${msg.uid}@prospect.example.com>`,
      references: msg.references,
      from_email: msg.from_email,
      from_name: msg.from_name ?? 'Alex Buyer',
      to_email: mailboxUser,
      subject: msg.subject ?? 'Re: Quick note',
      body: msg.body ?? 'Thanks for reaching out.',
      received_at: msg.received_at ?? new Date(Date.now() + 1000).toISOString(),
      attachment_count: 0,
      notice: '',
    });
    inboxByUser.set(key, list);
  }

  return {
    ...instance,
    dir,
    host,
    project,
    bdaId,
    salesId,
    admin,
    bda,
    sales,
    sent,
    configureMailbox,
    addQualifiedLead,
    addEnrolledFunnel,
    sendInitialEmail,
    queueReply,
    sync: (projectId = project.id) => admin('post', `/projects/${projectId}/mailbox/sync`, {}),
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// =========================================================================
// 1. Reply intelligence: quoted footers, HTML quotes, negation, languages, forwards, OOO
// =========================================================================

test('reply intelligence never fires on quoted plain or HTML IMT footers, forwards, OOO, or negations', () => {
  const received = '2026-12-15T10:00:00.000Z';

  // Positive reply quoting IMT's plain-text footer with "Unsubscribe: https://..."
  const quotedPlain = detectReplyHeuristic(
    'Re: Quick note',
    [
      'Sounds very interesting! Let us schedule a call on Thursday at 2pm.',
      '',
      'On Mon, Dec 14, 2026 at 10:00 AM Nadia Team <outreach@unsub.example.com> wrote:',
      '> Hello Alex, quick question about your process.',
      '>',
      '> Best, Nadia',
      '> Nadia Team <outreach@unsub.example.com>',
      '> Unsubscribe: https://unsub.example.com/unsubscribe/' + 'a'.repeat(64),
    ].join('\n'),
    received,
  );
  assert.equal(quotedPlain.category, '');
  assert.equal(quotedPlain.auto_suppress, false);

  // Positive reply with unquoted IMT footer pasted inline (no `>` prefix)
  const pastedImtFooter = detectReplyHeuristic(
    'Re: Quick note',
    [
      'Thanks, please send over your catalogue.',
      '',
      'Nadia Team <outreach@unsub.example.com>',
      'Reply with "unsubscribe" to stop further emails.',
    ].join('\n'),
    received,
  );
  assert.equal(pastedImtFooter.category, '');
  assert.equal(pastedImtFooter.auto_suppress, false);

  // Positive reply with HTML Gmail quote + IMT HTML footer
  const quotedHtml = detectReplyHeuristic(
    'Re: Quick note',
    `<div><p>Happy to chat next week!</p></div>
     <div class="gmail_quote">
       <div>On Mon, Dec 14, 2026 Nadia Team wrote:</div>
       <blockquote class="gmail_quote">
         <p>Hello Alex, quick question.</p>
         <p style="font:12px sans-serif;color:#59644f;padding:16px">Nadia Team &lt;outreach@unsub.example.com&gt; · <a href="https://unsub.example.com/unsubscribe/${'b'.repeat(64)}">Unsubscribe</a></p>
       </blockquote>
     </div>`,
    received,
  );
  assert.equal(quotedHtml.category, '');
  assert.equal(quotedHtml.auto_suppress, false);

  // Outlook HTML divider (<div id="appendonsend">)
  const outlookHtml = detectReplyHeuristic(
    'Re: Quick note',
    `<div><p>Yes, send pricing.</p></div><div id="appendonsend"></div><hr><p>Please unsubscribe me</p>`,
    received,
  );
  assert.equal(outlookHtml.category, '');
  assert.equal(outlookHtml.auto_suppress, false);

  // Negation: "don't unsubscribe me", "no need to remove me", German negation
  for (const body of [
    "Please don't unsubscribe me, I still want the quote.",
    'No need to remove me from your list — we are reviewing internally.',
    'Do not unsubscribe me. Let us talk Friday.',
    'Bitte nicht abmelden, wir melden uns nächste Woche.',
    'Ne pas me désinscrire, merci.',
  ]) {
    const res = detectReplyHeuristic('Re: Quick note', body, received);
    assert.equal(res.category, '', `negated reply must not trigger: ${body}`);
    assert.equal(res.auto_suppress, false);
  }

  // Forwarded message containing "unsubscribe" in the forwarded block
  const forwarded = detectReplyHeuristic(
    'Fwd: Quick note',
    [
      'FYI — forwarding to our purchasing manager.',
      '',
      '---------- Forwarded message ---------',
      'From: Other Person <other@example.com>',
      'Please unsubscribe me from your list.',
    ].join('\n'),
    received,
  );
  assert.equal(forwarded.category, '');
  assert.equal(forwarded.auto_suppress, false);

  // Out-of-office reply that also quotes our email footer with "unsubscribe"
  const oooWithFooter = detectReplyHeuristic(
    'Automatic reply: Quick note',
    [
      'I am currently out of the office until 2026-12-22 with limited access to email.',
      '',
      '-----Original Message-----',
      'From: Nadia Team <outreach@unsub.example.com>',
      'Unsubscribe: https://unsub.example.com/unsubscribe/' + 'c'.repeat(64),
    ].join('\n'),
    received,
  );
  assert.equal(oooWithFooter.category, 'OUT_OF_OFFICE');
  assert.equal(oooWithFooter.auto_suppress, false);

  // Unclear/question mention stays an Inbox suggestion, NEVER auto-suppresses
  const unclear = detectReplyHeuristic(
    'Re: Quick note',
    'Should I unsubscribe or forward this to our engineering lead?',
    received,
  );
  assert.equal(unclear.category, 'UNSUBSCRIBE');
  assert.equal(unclear.auto_suppress, false);

  // Technical mention ("unsubscribe link" without a request)
  const techMention = detectReplyHeuristic(
    'Re: Quick note',
    'By the way, your unsubscribe link looked weird in dark mode. We are interested in a demo.',
    received,
  );
  assert.equal(techMention.auto_suppress, false);

  // Clear explicit opt-outs in English, German, French, and Spanish
  for (const body of [
    'Please unsubscribe me from these emails.',
    'Unsubscribe',
    'Please remove me from your mailing list.',
    'Stop emailing us please.',
    'Do not contact me again.',
    'Opt me out.',
    'Bitte mich abmelden.',
    'Keine weiteren E-Mails bitte.',
    'Veuillez me désinscrire de votre liste.',
    'Por favor darme de baja.',
    'No me escriban más.',
  ]) {
    const res = detectReplyHeuristic('Re: Quick note', body, received);
    assert.equal(res.category, 'UNSUBSCRIBE', `explicit opt-out must match: ${body}`);
    assert.equal(res.auto_suppress, true, `explicit opt-out must auto_suppress: ${body}`);
  }

  // extractNewReplyText strips multi-line "On ... \n ... wrote:" header cleanly
  const multiLineQuote = extractNewReplyText(
    'Great, send details.\n\nOn Mon, 14 Dec 2026 at 10:00, Nadia\n<outreach@unsub.example.com> wrote:\nUnsubscribe: https://x.example/unsubscribe/' +
      'd'.repeat(64),
  );
  assert.equal(multiLineQuote, 'Great, send details.');
});

// =========================================================================
// 2. End-to-end: positive reply quoting IMT footer never blocks; clear opt-out does
// =========================================================================

test('ordinary reply quoting IMT footer never suppresses; clear opt-out suppresses immediately with auto_reply provenance', async () => {
  const f = await createFixture();
  try {
    // Lead 1: positive reply quoting full IMT footer
    const email1 = 'happy@quoted.example.com';
    const lead1 = await f.addQualifiedLead('Quoted Footer Co', email1);
    const sentAt = '2026-12-10T10:00:00.000Z';
    const msg1 = await f.sendInitialEmail(lead1, email1, sentAt);
    const { enrollmentId: enr1 } = f.addEnrolledFunnel(lead1, email1, false, sentAt);

    f.queueReply({
      uid: 10,
      from_email: email1,
      references: [msg1.messageId!],
      body:
        'Sounds good, send a proposal!\n\nOn Thu, Dec 10, 2026 Nadia Team wrote:\n> Hello Alex\n> Reply with "unsubscribe" to stop further emails.\n> Unsubscribe: ' +
        (msg1.unsubscribeUrl || 'https://unsub.example.com/unsubscribe/' + 'a'.repeat(64)),
      received_at: '2026-12-10T11:00:00.000Z',
    });

    // Lead 2: clear explicit unsubscribe reply
    const email2 = 'alex@northstar.example.com';
    const lead2 = await f.addQualifiedLead('Northstar Valves', email2);
    const msg2 = await f.sendInitialEmail(lead2, email2, sentAt);
    const { enrollmentId: enr2 } = f.addEnrolledFunnel(lead2, email2, false, sentAt);
    // Also add a COMPLETED enrollment to confirm history is never rewritten
    const { enrollmentId: completedEnr } = f.addEnrolledFunnel(lead2, email2, true, sentAt, {
      status: 'COMPLETED',
    });

    f.queueReply({
      uid: 11,
      from_email: email2,
      references: [msg2.messageId!],
      body: 'Hi, please unsubscribe me from these emails.',
      received_at: '2026-12-10T11:05:00.000Z',
    });

    const synced = await f.sync();
    assert.equal(synced.status, 200, synced.text);
    assert.equal(synced.body.received, 2);

    // Lead 1 was NOT suppressed and its stop_on_reply=0 sequence stays QUEUED
    assert.equal(
      f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(email1),
      undefined,
      'reply quoting IMT footer must NEVER suppress anyone',
    );
    assert.equal(
      (f.db.prepare('SELECT status FROM funnel_enrollments WHERE id=?').get(enr1) as { status: string }).status,
      'QUEUED',
    );

    // Lead 2 WAS suppressed with source='auto_reply' and incoming_message_id recorded
    const sup = f.db
      .prepare('SELECT recipient, source, incoming_message_id FROM email_suppressions WHERE recipient=?')
      .get(email2) as
      | { recipient: string; source: string; incoming_message_id: number | null }
      | undefined;
    assert.ok(sup);
    assert.equal(sup.source, 'auto_reply');
    assert.ok(sup.incoming_message_id && sup.incoming_message_id > 0);

    // Active enrollment with stop_on_reply=0 stopped as UNSUBSCRIBED
    assert.equal(
      (f.db.prepare('SELECT status FROM funnel_enrollments WHERE id=?').get(enr2) as { status: string }).status,
      'UNSUBSCRIBED',
    );
    // Completed enrollment history was NEVER rewritten
    assert.equal(
      (f.db.prepare('SELECT status FROM funnel_enrollments WHERE id=?').get(completedEnr) as { status: string }).status,
      'COMPLETED',
      'completed enrollment history must never be rewritten',
    );

    // Owner notification delivered
    const notifRes = await f.bda('get', '/notifications');
    assert.ok(
      notifRes.body.items.some(
        (n: { title: string; lead_id: number }) =>
          n.lead_id === lead2.id &&
          n.title === 'Northstar Valves: asked not to be emailed again. Further emails are blocked.',
      ),
    );

    // Inbox shows reply with auto_suppressed=true
    const inboxRes = await f.bda('get', `/projects/${f.project.id}/inbox?filter=all`);
    const item2 = inboxRes.body.items.find((i: { lead_id: number }) => i.lead_id === lead2.id);
    assert.ok(item2);
    assert.equal(item2.reply_category, 'UNSUBSCRIBE');
    assert.equal(item2.auto_suppressed, true);

    // Later send attempt refused (409)
    const retrySend = await f.bda('post', `/projects/${f.project.id}/leads/${lead2.id}/email`, {
      to: email2,
      subject: 'Following up',
      body: 'Checking in again about our earlier note to you.',
    });
    assert.equal(retrySend.status, 409, retrySend.text);
  } finally {
    f.dispose();
  }
});

// =========================================================================
// 3. Recipient-specific suppression: secondary contact, custom recipient,
//    cross-project address reuse, and duplicate ingestion via two mailboxes
// =========================================================================

test('recipient-specific unsubscribe handles custom recipient, cross-project reuse, stop_on_reply, and duplicate mailbox ingestion', async () => {
  const f = await createFixture();
  try {
    const sentAt = '2026-12-10T10:00:00.000Z';

    // --- A. Custom recipient (different from primary lead.contact_email) ---
    const primaryEmail = 'primary@customco.example.com';
    const customEmail = 'buyer@customco.example.com';
    const stopContactEmail = 'ops@customco.example.com';
    const keepContactEmail = 'engineer@customco.example.com';
    const lead = await f.addQualifiedLead('Custom Co', primaryEmail);

    const addContact = (name: string, email: string) =>
      Number(
        f.db
          .prepare(
            `INSERT INTO lead_contacts
              (project_id,lead_id,name,name_key,role,role_category,email,phone,source_url,evidence,created_at,created_by)
             VALUES (?,?,?,?,'Buyer','purchasing',?,'','https://customco.example.com/team','Team page',?,'QA')`,
          )
          .run(f.project.id, lead.id, name, name.toLowerCase(), email, sentAt).lastInsertRowid,
      );
    const stopContactId = addContact('Ops Contact', stopContactEmail);
    const keepContactId = addContact('Eng Contact', keepContactEmail);

    // Send directly to customEmail (not primaryEmail)
    const customSent = await f.sendInitialEmail(lead, customEmail, sentAt);

    // Company has:
    // - primary enrollment (contact_id=NULL) -> stops UNSUBSCRIBED because lead mailed customEmail directly
    // - secondary contact enrollment with stop_on_reply=1 -> stops STOPPED (OPTED_OUT)
    // - secondary contact enrollment with stop_on_reply=0 -> stays QUEUED
    const { enrollmentId: primaryEnr } = f.addEnrolledFunnel(lead, primaryEmail, false, sentAt);
    const { enrollmentId: stopOnReplyEnr } = f.addEnrolledFunnel(lead, stopContactEmail, true, sentAt, {
      contactId: stopContactId,
    });
    const { enrollmentId: keepGoingEnr } = f.addEnrolledFunnel(lead, keepContactEmail, false, sentAt, {
      contactId: keepContactId,
    });

    // --- B. Cross-project address reuse: customEmail has an active stop_on_reply=0 enrollment in Project 2 ---
    const p2 = (await f.admin('post', '/projects', { name: 'Second Project' })).body as Project;
    await f.admin('put', `/users/${f.bdaId}/projects`, { project_ids: [f.project.id, p2.id] });
    await f.configureMailbox(p2.id, 'second@unsub.example.com');
    const leadP2 = await f.addQualifiedLead('Same Person Project 2', customEmail, p2.id);
    const { enrollmentId: p2Enr } = f.addEnrolledFunnel(leadP2, customEmail, false, sentAt);

    // --- C. Duplicate ingestion via a second mailbox on the same project ---
    const brandId = (f.db.prepare('SELECT id FROM brands ORDER BY id LIMIT 1').get() as { id: number }).id;
    const secondMb = await f.admin('post', `/projects/${f.project.id}/mailboxes`, {
      brand_id: brandId,
      from_name: 'Nadia Mirror',
      from_email: 'mirror@unsub.example.com',
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: 'mirror@unsub.example.com',
      password: 'smtp-secret-password',
      reply_to: 'mirror@unsub.example.com',
      copy_to: 'copy@unsub.example.com',
      signature: 'Best',
    });
    assert.equal(secondMb.status, 201, secondMb.text);
    const secondMbId = secondMb.body.id as number;
    const mbImap = await f.admin('put', `/projects/${f.project.id}/mailboxes/${secondMbId}/incoming`, {
      revision: secondMb.body.revision,
      host: '8.8.8.8',
      username: 'mirror@unsub.example.com',
      folder: 'INBOX',
      password: 'imap-secret-password',
      enabled: true,
    });
    assert.equal(mbImap.status, 200, mbImap.text);

    // Deliver the exact same unsubscribe reply to BOTH mailboxes
    const replyMsg = {
      uid: 40,
      message_id: '<same-unsub-40@customco.example.com>',
      from_email: customEmail,
      references: [customSent.messageId!],
      body: 'Please unsubscribe me.',
      received_at: '2026-12-10T11:00:00.000Z',
    };
    f.queueReply(replyMsg, 'outreach@unsub.example.com');
    f.queueReply({ ...replyMsg, uid: 41 }, 'mirror@unsub.example.com');

    assert.equal((await f.sync()).status, 200);
    await f.mailbox.syncMailbox(secondMbId);

    // 1. ONLY customEmail is suppressed; primaryEmail and other contacts are NOT suppressed
    assert.ok(f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(customEmail));
    assert.equal(
      f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(primaryEmail),
      undefined,
      'primary contact must NOT be suppressed when custom recipient unsubscribes',
    );
    assert.equal(
      f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(stopContactEmail),
      undefined,
    );
    assert.equal(
      f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(keepContactEmail),
      undefined,
    );

    // 2. customEmail's cross-project active enrollment and lead's primary enrollment stop as UNSUBSCRIBED
    assert.equal(
      (f.db.prepare('SELECT status FROM funnel_enrollments WHERE id=?').get(primaryEnr) as { status: string }).status,
      'UNSUBSCRIBED',
    );
    assert.equal(
      (f.db.prepare('SELECT status FROM funnel_enrollments WHERE id=?').get(p2Enr) as { status: string }).status,
      'UNSUBSCRIBED',
      'cross-project active enrollment for the same address must stop immediately',
    );

    // 3. Secondary contact with stop_on_reply=1 stopped; secondary contact with stop_on_reply=0 stayed QUEUED
    const enrStop = f.db
      .prepare('SELECT status, stop_cause FROM funnel_enrollments WHERE id=?')
      .get(stopOnReplyEnr) as { status: string; stop_cause: string };
    assert.equal(enrStop.status, 'STOPPED');
    assert.equal(enrStop.stop_cause, 'OPTED_OUT');
    assert.equal(
      (f.db.prepare('SELECT status FROM funnel_enrollments WHERE id=?').get(keepGoingEnr) as { status: string }).status,
      'QUEUED',
      'other contact enrollment with stop_on_reply=0 must stay queued',
    );

    // 4. Cross-project send to customEmail from Project 2 is refused 409
    const sendP2 = await f.bda('post', `/projects/${p2.id}/leads/${leadP2.id}/email`, {
      to: customEmail,
      subject: 'Hello from P2',
      body: 'Should be blocked workspace-wide.',
    });
    assert.equal(sendP2.status, 409);

    // 5. Duplicate ingestion across two mailboxes did NOT duplicate outreach_events or notifications
    const unsubEvents = f.db
      .prepare("SELECT id FROM outreach_events WHERE project_id=? AND lead_id=? AND outcome='UNSUBSCRIBED'")
      .all(f.project.id, lead.id);
    assert.equal(unsubEvents.length, 1, 'duplicate mailbox ingestion must not duplicate outreach events');
    const ownerNotifs = f.db
      .prepare(
        "SELECT id FROM notifications WHERE account_id=? AND lead_id=? AND title LIKE '%asked not to be emailed again%'",
      )
      .all(f.bdaId, lead.id);
    assert.equal(ownerNotifs.length, 1, 'duplicate mailbox ingestion must not duplicate owner notifications');
  } finally {
    f.dispose();
  }
});

// =========================================================================
// 4. Correcting a wrong automatic block (Manager-only, auto_reply only,
//    never restarts stopped sequences, prevents re-blocking on re-scan)
// =========================================================================

test('Manager-only Remove this block undoes auto_reply blocks only, preserves stopped sequences, and prevents re-scan re-blocking', async () => {
  const f = await createFixture();
  try {
    const email = 'alex@undo.example.com';
    const lead = await f.addQualifiedLead('Undo Works', email);
    const sentAt = '2026-12-01T10:00:00.000Z';
    const msg = await f.sendInitialEmail(lead, email, sentAt);
    const { enrollmentId } = f.addEnrolledFunnel(lead, email, false, sentAt);

    // Automatic unsubscribe block
    f.queueReply({
      uid: 50,
      message_id: '<auto-50@undo.example.com>',
      from_email: email,
      references: [msg.messageId!],
      body: 'Please unsubscribe me.',
      received_at: '2026-12-01T11:00:00.000Z',
    });
    assert.equal((await f.sync()).status, 200);

    const incomingRow = f.db
      .prepare('SELECT id FROM incoming_messages WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
      .get(f.project.id, lead.id) as { id: number };
    const removeUrl = `/projects/${f.project.id}/leads/${lead.id}/incoming/${incomingRow.id}/remove-block`;

    // BDA -> 403, Sales -> 403
    assert.equal((await f.bda('post', removeUrl, {})).status, 403);
    assert.equal((await f.sales('post', removeUrl, {})).status, 403);

    // Manager in View as -> 403
    assert.equal((await f.admin('post', '/admin/view-as', { account_id: f.bdaId })).status, 200);
    assert.equal((await f.admin('post', removeUrl, {})).status, 403);
    assert.equal((await f.admin('delete', '/admin/view-as')).status, 200);

    // Manager removes the auto_reply block -> 200
    const removed = await f.admin('post', removeUrl, {});
    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.body.ok, true);

    // Suppression row is gone
    assert.equal(
      f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(email),
      undefined,
    );

    // Stopped enrollment is NEVER restarted
    assert.equal(
      (f.db.prepare('SELECT status FROM funnel_enrollments WHERE id=?').get(enrollmentId) as { status: string }).status,
      'UNSUBSCRIBED',
      'removing a block must never restart stopped sequences',
    );

    // Audited
    const auditRow = f.db
      .prepare("SELECT action, detail FROM audit_events WHERE action='outreach.suppression_removed' ORDER BY id DESC LIMIT 1")
      .get() as { action: string; detail: string } | undefined;
    assert.ok(auditRow);
    assert.ok(!auditRow.detail.includes(email), 'audit detail must not contain personal email');

    // Re-scan of the exact same message (new UID) OR an older message does NOT re-block
    f.queueReply({
      uid: 51,
      message_id: '<auto-50@undo.example.com>',
      from_email: email,
      references: [msg.messageId!],
      body: 'Please unsubscribe me.',
      received_at: '2026-12-01T11:00:00.000Z',
    });
    f.queueReply({
      uid: 52,
      message_id: '<older-52@undo.example.com>',
      from_email: email,
      references: [msg.messageId!],
      body: 'Remove me from your list.',
      received_at: '2026-12-01T10:30:00.000Z',
    });
    assert.equal((await f.sync()).status, 200);
    assert.equal(
      f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(email),
      undefined,
      're-scan of old or already-corrected message must not re-block',
    );

    // Sending again works
    const sendAgain = await f.bda('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: email,
      subject: 'Re: Quick note',
      body: 'Following up as discussed.',
    });
    assert.equal(sendAgain.status, 201, sendAgain.text);

    // Non-auto_reply suppressions (person, bounce, import, link) CANNOT be removed via remove-block (409)
    for (const source of ['person', 'bounce', 'import', 'link'] as const) {
      f.db.prepare('DELETE FROM email_suppressions WHERE recipient=?').run(email);
      suppressRecipient(f.db, email, `Blocked by ${source}`, source);
      const refused = await f.admin('post', removeUrl, {});
      assert.equal(refused.status, 409, `remove-block must refuse source=${source}`);
      assert.ok(f.db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?').get(email));
    }

    // Archived project refuses remove-block with 409
    f.db.prepare('DELETE FROM email_suppressions WHERE recipient=?').run(email);
    suppressRecipient(f.db, email, 'Auto block', 'auto_reply');
    assert.equal((await f.admin('post', `/projects/${f.project.id}/archive`, {})).status, 200);
    assert.equal((await f.admin('post', removeUrl, {})).status, 409);
  } finally {
    f.dispose();
  }
});
