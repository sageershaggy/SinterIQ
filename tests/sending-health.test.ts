import { approvedDelivery, readyForMail } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { checkSendingDns, type ResolveTxt } from '../server/sending-dns';
import {
  applyIncomingBounce,
  detectBounce,
  evaluateMailboxHealth,
  mailboxBounceRate,
  recordBounce,
} from '../server/bounces';
import {
  BOUNCE_RECENT_META_KEY,
  backfillBounceMailboxes,
  startRecentBounceCount,
} from '../server/mailbox-schema';
import { pickMailbox } from '../server/mailbox-pick';
import { readSendingPolicy } from '../server/sending-policy';
import { RecipientRejected, type Send, type SmtpConfig } from '../server/email';
import type { Brand } from '../shared/brands';
import type { MailboxPublic } from '../shared/mailbox';
import type { Lead, Project } from '../shared/types';

function tempDir(prefix = 'innovista-sending-health-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function disposeDir(dir: string) {
  assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
  fs.rmSync(dir, { recursive: true, force: true });
}

function qualifyLeadDirect(
  db: ReturnType<typeof createApp>['db'],
  projectId: number,
  leadId: number,
) {
  db.prepare(
    `INSERT INTO lead_status_events
      (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
     VALUES (?,?,'NEW','QUALIFIED',1,'Manager QA',?,'person','')`,
  ).run(projectId, leadId, new Date().toISOString());
}

function makeFakeTxt(records: Record<string, string[] | null>): {
  resolveTxt: ResolveTxt;
  lookups: string[];
} {
  const lookups: string[] = [];
  const lower = new Map<string, string[] | null>(
    Object.entries(records).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const resolveTxt: ResolveTxt = async (name) => {
    const key = name.toLowerCase();
    lookups.push(key);
    if (lower.has(key)) return lower.get(key)!;
    return [];
  };
  return { resolveTxt, lookups };
}

const allPassRecords = (domain: string, selector = 'google'): Record<string, string[]> => ({
  [domain]: ['v=spf1 include:_spf.google.com ~all'],
  [`_dmarc.${domain}`]: ['v=DMARC1; p=reject; rua=mailto:dmarc@' + domain],
  [`${selector}._domainkey.${domain}`]: ['v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GN'],
});

async function createFixture(options?: {
  clock?: () => number;
  sendMail?: Send;
  resolveTxt?: ResolveTxt;
}) {
  const dir = tempDir();
  const sentMessages: Parameters<Send>[1][] = [];
  const sentConfigs: SmtpConfig[] = [];
  const instance = createApp({
    dataDir: dir,
    origin: 'https://mail.example.com',
    clock: options?.clock,
    resolveTxt: options?.resolveTxt ?? (async () => null),
    sendMail:
      options?.sendMail ||
      (async (config, message) => {
        message.beforeSend?.();
        sentConfigs.push(config);
        sentMessages.push(message);
      }),
  });

  async function loginAs(username: string, password: string) {
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', 'mail.example.com')
      .set('X-Requested-With', 'Innovista')
      .send({ username, password });
    assert.equal(login.status, 200, login.text);
    const csrf = login.body.csrf_token as string;
    const call = (
      method: 'get' | 'post' | 'put' | 'patch' | 'delete',
      url: string,
      body?: object,
    ) => {
      const r = agent[method]('/api' + url)
        .set('Host', 'mail.example.com')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };
    return { id: login.body.user.id as number, call };
  }

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', 'mail.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Manager QA',
      username: 'manager-qa',
      password: 'Disposable-manager-QA-2026',
    });
  assert.equal(setup.status, 201, setup.text);
  const adminCsrf = setup.body.csrf_token as string;
  const adminId = setup.body.user.id as number;
  const admin = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    url: string,
    body?: object,
  ) => {
    const r = adminAgent[method]('/api' + url)
      .set('Host', 'mail.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', adminCsrf);
    return body === undefined ? r : r.send(body);
  };

  async function createUser(
    name: string,
    username: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[] = [],
  ) {
    const password = 'Disposable-' + username + '-2026!';
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    if (projectIds.length) {
      const assign = await admin('put', `/users/${created.body.id}/projects`, {
        project_ids: projectIds,
      });
      assert.equal(assign.status, 200, assign.text);
    }
    return loginAs(username, password);
  }

  const projRes = await admin('post', '/projects', { name: 'Health Project' });
  assert.equal(projRes.status, 201, projRes.text);
  const project = projRes.body as Project;
  const brands = (await admin('get', '/brands')).body as Brand[];

  async function addLead(
    projectId: number,
    name: string,
    contactEmail: string,
    qualified = true,
  ) {
    const res = await admin('post', `/projects/${projectId}/leads`, {
      name,
      contact_email: contactEmail,
    });
    assert.equal(res.status, 201, res.text);
    const lead = res.body as Lead;
    if (qualified) qualifyLeadDirect(instance.db, projectId, lead.id);
    return lead;
  }

  async function addMailbox(projectId: number, overrides: Record<string, unknown> = {}) {
    const email = (overrides.from_email as string) || 'desk@healthy.example';
    return admin('post', `/projects/${projectId}/mailboxes`, {
      brand_id: brands[0].id,
      owner_id: null,
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: email,
      password: 'fixture-smtp-secret-value',
      from_name: 'Desk Team',
      from_email: email,
      copy_to: 'copy@healthy.example',
      signature: 'Desk Team\nOffice 12, Dubai Media City, Dubai',
      ...overrides,
    });
  }

  function insertDelivery(
    mailboxId: number,
    status: 'SENDING' | 'SENT' | 'FAILED' | 'UNKNOWN' | 'BLOCKED',
    startedAtMs: number,
    keySuffix: string,
    recipient?: string,
  ) {
    instance.db
      .prepare(
        `INSERT INTO email_deliveries
          (delivery_key,project_id,lead_id,recipient,status,started_at,mailbox_id)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(
        `seed:${mailboxId}:${keySuffix}`,
        project.id,
        1,
        recipient ?? `seed-${keySuffix}@customer.example`,
        status,
        startedAtMs,
        mailboxId,
      );
  }

  return {
    ...instance,
    dir,
    adminId,
    admin,
    createUser,
    project,
    brands,
    addLead,
    addMailbox,
    insertDelivery,
    sentMessages,
    sentConfigs,
    dispose() {
      instance.db.close();
      disposeDir(dir);
    },
  };
}

test('1. SPF: one v=spf1 record -> pass; none -> fail; two records -> fail; null -> unknown', async () => {
  const one = makeFakeTxt({ 'one.example': ['v=spf1 include:_spf.google.com ~all'] });
  const rOne = await checkSendingDns('one.example', '', one.resolveTxt);
  assert.equal(rOne.spf, 'pass');

  const none = makeFakeTxt({ 'none.example': ['google-site-verification=abc'] });
  const rNone = await checkSendingDns('none.example', '', none.resolveTxt);
  assert.equal(rNone.spf, 'fail');

  const two = makeFakeTxt({
    'two.example': ['v=spf1 include:a.example ~all', 'v=spf1 include:b.example -all'],
  });
  const rTwo = await checkSendingDns('two.example', '', two.resolveTxt);
  assert.equal(rTwo.spf, 'fail');

  const nul = makeFakeTxt({ 'nul.example': null });
  const rNul = await checkSendingDns('nul.example', '', nul.resolveTxt);
  assert.equal(rNul.spf, 'unknown');
});

test('2. DMARC: _dmarc.sub.example.com missing -> falls back to _dmarc.example.com; p=none stored; none anywhere -> fail', async () => {
  const sub = makeFakeTxt({
    'sub.example.com': ['v=spf1 -all'],
    '_dmarc.sub.example.com': [],
    '_dmarc.example.com': ['v=DMARC1; p=quarantine; rua=mailto:d@example.com'],
  });
  const rSub = await checkSendingDns('sub.example.com', '', sub.resolveTxt);
  assert.equal(rSub.dmarc, 'pass');
  assert.equal(rSub.dmarc_policy, 'quarantine');
  assert.ok(sub.lookups.includes('_dmarc.sub.example.com'));
  assert.ok(sub.lookups.includes('_dmarc.example.com'));

  const monitoring = makeFakeTxt({
    '_dmarc.mon.example': ['v=DMARC1; p=none;'],
  });
  const rMon = await checkSendingDns('mon.example', '', monitoring.resolveTxt);
  assert.equal(rMon.dmarc, 'pass');
  assert.equal(rMon.dmarc_policy, 'none');

  const missing = makeFakeTxt({});
  const rMiss = await checkSendingDns('missing.example', '', missing.resolveTxt);
  assert.equal(rMiss.dmarc, 'fail');
  assert.equal(rMiss.dmarc_policy, '');
});

test('3. DKIM: saved selector found -> pass; missing -> fail; no selector & google._domainkey found -> pass + selector stored; no selector & none found -> unknown (not fail)', async () => {
  const savedOk = makeFakeTxt({
    's1._domainkey.dk.example': ['v=DKIM1; k=rsa; p=MIGfMA0GCSq'],
  });
  const rOk = await checkSendingDns('dk.example', 's1', savedOk.resolveTxt);
  assert.equal(rOk.dkim, 'pass');
  assert.equal(rOk.dkim_selector, 's1');

  const savedMiss = makeFakeTxt({
    's1._domainkey.dk.example': [],
  });
  const rMiss = await checkSendingDns('dk.example', 's1', savedMiss.resolveTxt);
  assert.equal(rMiss.dkim, 'fail');
  assert.equal(rMiss.dkim_selector, 's1');

  const autoFound = makeFakeTxt({
    'google._domainkey.auto.example': ['k=rsa; p=MIGfMA0GCSq'],
  });
  const rAuto = await checkSendingDns('auto.example', '', autoFound.resolveTxt);
  assert.equal(rAuto.dkim, 'pass');
  assert.equal(rAuto.dkim_selector, 'google');

  const autoNone = makeFakeTxt({});
  const rNone = await checkSendingDns('none.example', '', autoNone.resolveTxt);
  assert.equal(rNone.dkim, 'unknown');
  assert.equal(rNone.dkim_selector, '');
});

test('4. Malformed sender domain (spaces, 300 chars) makes no lookups', async () => {
  const calls: string[] = [];
  const spy: ResolveTxt = async (name) => {
    calls.push(name);
    return [];
  };
  const rSpace = await checkSendingDns('a b.com', 'google', spy);
  assert.equal(rSpace.spf, 'unknown');
  assert.equal(rSpace.dkim, 'unknown');
  assert.equal(rSpace.dmarc, 'unknown');

  const longDomain = 'a'.repeat(296) + '.com';
  assert.equal(longDomain.length, 300);
  const rLong = await checkSendingDns(longDomain, 'google', spy);
  assert.equal(rLong.spf, 'unknown');
  assert.equal(rLong.dkim, 'unknown');
  assert.equal(rLong.dmarc, 'unknown');
  assert.equal(calls.length, 0);
});

test('5. Saving a mailbox stores DNS states; a lookup that throws still saves the mailbox', async () => {
  const okFake = makeFakeTxt(allPassRecords('verified.example', 'google'));
  const f1 = await createFixture({ resolveTxt: okFake.resolveTxt });
  try {
    const res = await f1.addMailbox(f1.project.id, { from_email: 'sales@verified.example' });
    assert.equal(res.status, 201, res.text);
    const mb = res.body as MailboxPublic;
    assert.equal(mb.dns.spf, 'pass');
    assert.equal(mb.dns.dkim, 'pass');
    assert.equal(mb.dns.dmarc, 'pass');
    assert.equal(mb.dns.dmarc_policy, 'reject');
    assert.equal(mb.dns.dkim_selector, 'google');
    assert.ok(mb.dns.checked_at.length > 0);
    assert.equal(mb.paused, null);
    assert.equal(mb.bounce.sent, 0);
    assert.equal(mb.bounce.bounced, 0);
    assert.equal(mb.bounce.enough_sample, false);
  } finally {
    f1.dispose();
  }

  const f2 = await createFixture({
    resolveTxt: async () => {
      throw new Error('ECONNREFUSED simulated DNS outage');
    },
  });
  try {
    const res = await f2.addMailbox(f2.project.id, { from_email: 'sales@flaky.example' });
    assert.equal(res.status, 201, res.text);
    const mb = res.body as MailboxPublic;
    assert.equal(mb.dns.spf, 'unknown');
    assert.equal(mb.dns.dkim, 'unknown');
    assert.equal(mb.dns.dmarc, 'unknown');
  } finally {
    f2.dispose();
  }
});

test('6. pickMailbox skips a mailbox whose DMARC is fail, but not one that is unknown', async () => {
  const nowMs = Date.parse('2026-12-13T10:00:00Z');
  const fake = makeFakeTxt({
    'bad.example': ['v=spf1 -all'],
    '_dmarc.bad.example': [], // DMARC fail
    'unk.example': null,
    '_dmarc.unk.example': null, // all unknown
  });
  const f = await createFixture({ clock: () => nowMs, resolveTxt: fake.resolveTxt });
  try {
    const badRes = await f.addMailbox(f.project.id, { from_email: 'a@bad.example' });
    assert.equal(badRes.status, 201, badRes.text);
    const badMb = badRes.body as MailboxPublic;
    assert.equal(badMb.dns.dmarc, 'fail');

    // Only the failing mailbox exists -> pickMailbox refuses with 409
    assert.throws(
      () =>
        pickMailbox(f.db, f.secrets, {
          projectId: f.project.id,
          brandId: f.brands[0].id,
          accountId: f.adminId,
          accountRole: 'admin',
          kind: 'outreach',
          nowMs,
        }),
      (err: { status?: number }) => err.status === 409,
    );

    // Add a mailbox with unknown DNS -> pickMailbox selects it (skips the fail one)
    const unkRes = await f.addMailbox(f.project.id, { from_email: 'b@unk.example' });
    assert.equal(unkRes.status, 201, unkRes.text);
    const unkMb = unkRes.body as MailboxPublic;
    assert.equal(unkMb.dns.spf, 'unknown');
    assert.equal(unkMb.dns.dmarc, 'unknown');

    const picked = pickMailbox(f.db, f.secrets, {
      projectId: f.project.id,
      brandId: f.brands[0].id,
      accountId: f.adminId,
      accountRole: 'admin',
      kind: 'outreach',
      nowMs,
    });
    assert.equal(picked.mailbox_id, unkMb.id);
  } finally {
    f.dispose();
  }
});

test('7. Bounce rate: 2 in 100 = 2.0% not paused; 3 in 100 = 3.0% paused with detail; 2 in 20 (below sample) does not pause', async () => {
  const nowMs = Date.parse('2026-12-13T10:00:00Z');
  const f = await createFixture({
    clock: () => nowMs,
    resolveTxt: makeFakeTxt(allPassRecords('healthy.example')).resolveTxt,
  });
  try {
    // Mailbox A: 100 sends, 2 bounces -> 2.0%, NOT paused; 3rd bounce -> 3.0%, PAUSED
    const mbA = (await f.addMailbox(f.project.id, { from_email: 'a@healthy.example' }))
      .body as MailboxPublic;
    for (let i = 0; i < 100; i++) f.insertDelivery(mbA.id, 'SENT', nowMs - i * 1000, `a-${i}`);

    recordBounce(
      f.db,
      { recipient: 'b1@cust.example', projectId: f.project.id, leadId: null, mailboxId: mbA.id, source: 'DSN', status: '5.1.1' },
      nowMs,
    );
    recordBounce(
      f.db,
      { recipient: 'b2@cust.example', projectId: f.project.id, leadId: null, mailboxId: mbA.id, source: 'DSN', status: '5.1.1' },
      nowMs,
    );

    const policy = readSendingPolicy(f.db);
    const rate2 = mailboxBounceRate(f.db, mbA.id, nowMs, policy);
    assert.equal(rate2.sent, 100);
    assert.equal(rate2.bounced, 2);
    assert.equal(rate2.rate_percent, 2.0);
    assert.equal(rate2.enough_sample, true);
    let rowA = f.db
      .prepare('SELECT paused_at, pause_reason, pause_detail FROM mailboxes WHERE id=?')
      .get(mbA.id) as { paused_at: string | null; pause_reason: string; pause_detail: string };
    assert.equal(rowA.paused_at, null);

    // 3rd bounce pushes to 3.0% (> 2%) -> auto-paused with detail and audit_events row
    recordBounce(
      f.db,
      { recipient: 'b3@cust.example', projectId: f.project.id, leadId: null, mailboxId: mbA.id, source: 'DSN', status: '5.1.1' },
      nowMs,
    );
    rowA = f.db
      .prepare('SELECT paused_at, pause_reason, pause_detail FROM mailboxes WHERE id=?')
      .get(mbA.id) as { paused_at: string | null; pause_reason: string; pause_detail: string };
    assert.ok(rowA.paused_at);
    assert.equal(rowA.pause_reason, 'BOUNCE_RATE');
    assert.equal(rowA.pause_detail, '3 bounces in 100 emails (3.0%) over the last 7 days');

    const auditRow = f.db
      .prepare("SELECT action, detail FROM audit_events WHERE action='mailbox.auto_paused' AND project_id=?")
      .get(f.project.id) as { action: string; detail: string } | undefined;
    assert.ok(auditRow);
    assert.match(auditRow.detail, /a@healthy\.example/);
    assert.match(auditRow.detail, /3 bounces in 100 emails \(3\.0%\)/);

    // Mailbox B: 20 sends, 2 bounces (10% > 2%, but below min_sample 50) -> NOT paused
    const mbB = (await f.addMailbox(f.project.id, { from_email: 'b@healthy.example' }))
      .body as MailboxPublic;
    for (let i = 0; i < 20; i++) f.insertDelivery(mbB.id, 'SENT', nowMs - i * 1000, `b-${i}`);
    for (let i = 0; i < 2; i++) {
      recordBounce(
        f.db,
        { recipient: `small-${i}@cust.example`, projectId: f.project.id, leadId: null, mailboxId: mbB.id, source: 'DSN', status: '5.1.1' },
        nowMs,
      );
    }
    const rateB = mailboxBounceRate(f.db, mbB.id, nowMs, policy);
    assert.equal(rateB.enough_sample, false);
    const rowB = f.db.prepare('SELECT paused_at FROM mailboxes WHERE id=?').get(mbB.id) as {
      paused_at: string | null;
    };
    assert.equal(rowB.paused_at, null);
  } finally {
    f.dispose();
  }
});

test('8. An SMTP-refused send counts in both the denominator and the numerator', async () => {
  const nowMs = Date.parse('2026-12-13T10:00:00Z');
  const f = await createFixture({
    clock: () => nowMs,
    resolveTxt: makeFakeTxt(allPassRecords('smtp.example')).resolveTxt,
    sendMail: async (_config, message) => {
      message.beforeSend?.();
      throw new RecipientRejected(message.to, 550);
    },
  });
  try {
    const mb = (await f.addMailbox(f.project.id, { from_email: 'out@smtp.example' }))
      .body as MailboxPublic;
    // 49 SENT deliveries across prior days inside the 7-day window + 1 SMTP-refused send = 50 denominator
    for (let i = 0; i < 49; i++)
      f.insertDelivery(mb.id, 'SENT', nowMs - (1 + (i % 5)) * 86_400_000 - i * 1000, `s-${i}`);

    const lead1 = await f.addLead(f.project.id, 'Bad Addr 1', 'bad1@target.example');
    readyForMail(f.db, f.project.id, lead1.id);
    const picked = pickMailbox(f.db, f.secrets, {
      projectId: f.project.id,
      brandId: f.brands[0].id,
      accountId: f.adminId,
      accountRole: 'admin',
      kind: 'outreach',
      nowMs,
    });
    await assert.rejects(
      () =>
        f.outreach.send(approvedDelivery(f.db, {
          projectId: f.project.id,
          leadId: lead1.id,
          actor: 'Manager QA',
          config: picked.config,
          to: 'bad1@target.example',
          subject: 'Hello',
          text: 'Hello Bad Addr 1',
          html: '<p>Hello Bad Addr 1</p>',
          nowMs,
        })),
      (err: unknown) => err instanceof RecipientRejected,
    );

    const policy = readSendingPolicy(f.db);
    const stats1 = mailboxBounceRate(f.db, mb.id, nowMs, policy);
    assert.equal(stats1.sent, 50); // 49 SENT + 1 SMTP refused
    assert.equal(stats1.bounced, 1);
    assert.equal(stats1.enough_sample, true);
    assert.equal(stats1.rate_percent, 2.0);

    // A second SMTP-refused send: 49 SENT + 2 SMTP refused = 51 denominator, 2/51 = 3.9% > 2% -> auto-paused!
    const lead2 = await f.addLead(f.project.id, 'Bad Addr 2', 'bad2@target.example');
    readyForMail(f.db, f.project.id, lead2.id);
    await assert.rejects(
      () =>
        f.outreach.send(approvedDelivery(f.db, {
          projectId: f.project.id,
          leadId: lead2.id,
          actor: 'Manager QA',
          config: picked.config,
          to: 'bad2@target.example',
          subject: 'Hello 2',
          text: 'Hello Bad Addr 2',
          html: '<p>Hello Bad Addr 2</p>',
          nowMs: nowMs + 1000,
        })),
      (err: unknown) => err instanceof RecipientRejected,
    );

    const stats2 = mailboxBounceRate(f.db, mb.id, nowMs + 1000, policy);
    assert.equal(stats2.sent, 51);
    assert.equal(stats2.bounced, 2);
    const row = f.db
      .prepare('SELECT paused_at, pause_reason FROM mailboxes WHERE id=?')
      .get(mb.id) as { paused_at: string | null; pause_reason: string };
    assert.ok(row.paused_at);
    assert.equal(row.pause_reason, 'BOUNCE_RATE');
  } finally {
    f.dispose();
  }
});

test('9. DSN for a message sent from mailbox B counts against B, never A; unmatched bounce counts for no mailbox', async () => {
  const nowMs = Date.parse('2026-12-13T10:00:00Z');
  const f = await createFixture({
    clock: () => nowMs,
    resolveTxt: makeFakeTxt(allPassRecords('pair.example')).resolveTxt,
  });
  try {
    const mbA = (await f.addMailbox(f.project.id, { from_email: 'a@pair.example' }))
      .body as MailboxPublic;
    const mbB = (await f.addMailbox(f.project.id, { from_email: 'b@pair.example' }))
      .body as MailboxPublic;

    const lead = await f.addLead(f.project.id, 'Target Co', 'buyer@target.example');
    const msgId = '<msg-from-b@pair.example>';
    f.db
      .prepare(
        `INSERT INTO email_messages
          (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,from_email,mailbox_id,internet_message_id)
         VALUES (?,?,?,?,?,'SENT','','Manager QA',?,?,?,?)`,
      )
      .run(
        f.project.id,
        lead.id,
        'buyer@target.example',
        'Hi',
        'Body',
        new Date(nowMs - 60_000).toISOString(),
        'b@pair.example',
        mbB.id,
        msgId,
      );

    const rawDsn = [
      'From: MAILER-DAEMON@mx.target.example',
      'Subject: Delivery Status Notification (Failure)',
      'Content-Type: multipart/report; report-type=delivery-status; boundary="b"',
      '',
      '--b',
      'Content-Type: message/delivery-status',
      '',
      'Final-Recipient: rfc822; buyer@target.example',
      'Action: failed',
      'Status: 5.1.1',
      '',
      '--b',
      'Content-Type: message/rfc822',
      '',
      `Message-ID: ${msgId}`,
      'To: buyer@target.example',
      '--b--',
    ].join('\r\n');
    const bounce = detectBounce(rawDsn, {
      from_email: 'mailer-daemon@mx.target.example',
      subject: 'Delivery Status Notification (Failure)',
    });
    assert.ok(bounce?.permanent);

    const applied = applyIncomingBounce(
      f.db,
      f.project.id,
      999,
      {
        received_at: new Date(nowMs).toISOString(),
        references: [],
        bounce,
      },
      nowMs,
    );
    assert.equal(applied, 1);

    // Also record an unmatched bounce (mailboxId = null)
    recordBounce(
      f.db,
      { recipient: 'ghost@nowhere.example', projectId: null, leadId: null, mailboxId: null, source: 'DSN', status: '5.1.1' },
      nowMs,
    );

    const policy = readSendingPolicy(f.db);
    assert.equal(mailboxBounceRate(f.db, mbA.id, nowMs, policy).bounced, 0);
    assert.equal(mailboxBounceRate(f.db, mbB.id, nowMs, policy).bounced, 1);
  } finally {
    f.dispose();
  }
});

test('10. Resume sets health_reset_at; old bounces do not re-pause, new bounces after reset can', async () => {
  let currentMs = Date.parse('2026-12-13T10:00:00Z');
  const f = await createFixture({
    clock: () => currentMs,
    resolveTxt: makeFakeTxt(allPassRecords('reset.example')).resolveTxt,
  });
  try {
    const mb = (await f.addMailbox(f.project.id, { from_email: 'a@reset.example' }))
      .body as MailboxPublic;
    for (let i = 0; i < 100; i++) f.insertDelivery(mb.id, 'SENT', currentMs - (i + 1) * 1000, `old-${i}`);
    for (let i = 0; i < 3; i++) {
      recordBounce(
        f.db,
        { recipient: `old-b-${i}@cust.example`, projectId: f.project.id, leadId: null, mailboxId: mb.id, source: 'DSN', status: '5.1.1' },
        currentMs,
      );
    }
    const beforeResume = f.db.prepare('SELECT paused_at FROM mailboxes WHERE id=?').get(mb.id) as {
      paused_at: string | null;
    };
    assert.ok(beforeResume.paused_at);

    // Advance time by 1 minute and Resume
    currentMs += 60_000;
    const resumed = await f.admin('post', `/projects/${f.project.id}/mailboxes/${mb.id}/resume`);
    assert.equal(resumed.status, 200, resumed.text);
    const resumedBody = resumed.body as MailboxPublic;
    assert.equal(resumedBody.paused, null);
    assert.equal(resumedBody.bounce.sent, 0);
    assert.equal(resumedBody.bounce.bounced, 0);

    const resetRow = f.db
      .prepare('SELECT paused_at, health_reset_at FROM mailboxes WHERE id=?')
      .get(mb.id) as { paused_at: string | null; health_reset_at: string };
    assert.equal(resetRow.paused_at, null);
    assert.equal(resetRow.health_reset_at, new Date(currentMs).toISOString());

    // Calling evaluateMailboxHealth again with only old bounces does NOT re-pause
    evaluateMailboxHealth(f.db, mb.id, currentMs + 1000);
    assert.equal(
      (f.db.prepare('SELECT paused_at FROM mailboxes WHERE id=?').get(mb.id) as { paused_at: string | null })
        .paused_at,
      null,
    );

    // New sends + new bounces AFTER reset CAN re-pause it
    currentMs += 10_000;
    for (let i = 0; i < 50; i++) f.insertDelivery(mb.id, 'SENT', currentMs + i, `new-${i}`);
    for (let i = 0; i < 2; i++) {
      recordBounce(
        f.db,
        { recipient: `new-b-${i}@cust.example`, projectId: f.project.id, leadId: null, mailboxId: mb.id, source: 'DSN', status: '5.1.1' },
        currentMs + 1000,
      );
    }
    const afterNew = f.db
      .prepare('SELECT paused_at, pause_reason FROM mailboxes WHERE id=?')
      .get(mb.id) as { paused_at: string | null; pause_reason: string };
    assert.ok(afterNew.paused_at);
    assert.equal(afterNew.pause_reason, 'BOUNCE_RATE');
  } finally {
    f.dispose();
  }
});

test('11. Resume with failing DNS answers 409; pause/resume as researcher 403, wrong project 404', async () => {
  const fake = makeFakeTxt({
    'faildns.example': [], // SPF fail
    '_dmarc.faildns.example': ['v=DMARC1; p=reject'],
    'google._domainkey.faildns.example': ['v=DKIM1; p=abc'],
    ...allPassRecords('gooddns.example'),
  });
  const f = await createFixture({ resolveTxt: fake.resolveTxt });
  try {
    const failMb = (await f.addMailbox(f.project.id, { from_email: 'x@faildns.example' }))
      .body as MailboxPublic;
    assert.equal(failMb.dns.spf, 'fail');

    // Pause it manually first
    const paused = await f.admin('post', `/projects/${f.project.id}/mailboxes/${failMb.id}/pause`);
    assert.equal(paused.status, 200, paused.text);
    assert.equal((paused.body as MailboxPublic).paused?.reason, 'MANUAL');

    // Resume fails with 409 because SPF is failing
    const resumeFail = await f.admin('post', `/projects/${f.project.id}/mailboxes/${failMb.id}/resume`);
    assert.equal(resumeFail.status, 409, resumeFail.text);
    assert.equal(resumeFail.body.error, 'Fix the DNS record first.');

    // Researcher assigned to project gets 403 on pause/resume/check-dns
    const bda = await f.createUser('BDA User', 'bda-health', 'researcher', [f.project.id]);
    assert.equal(
      (await bda.call('post', `/projects/${f.project.id}/mailboxes/${failMb.id}/pause`)).status,
      403,
    );
    assert.equal(
      (await bda.call('post', `/projects/${f.project.id}/mailboxes/${failMb.id}/resume`)).status,
      403,
    );
    assert.equal(
      (await bda.call('post', `/projects/${f.project.id}/mailboxes/${failMb.id}/check-dns`)).status,
      403,
    );

    // Another project cannot reach failMb -> 404
    const proj2Res = await f.admin('post', '/projects', { name: 'Other Project' });
    assert.equal(proj2Res.status, 201, proj2Res.text);
    const proj2 = proj2Res.body as Project;
    assert.equal(
      (await f.admin('post', `/projects/${proj2.id}/mailboxes/${failMb.id}/pause`)).status,
      404,
    );
    assert.equal(
      (await f.admin('post', `/projects/${proj2.id}/mailboxes/${failMb.id}/resume`)).status,
      404,
    );
    assert.equal(
      (await f.admin('post', `/projects/${proj2.id}/mailboxes/${failMb.id}/check-dns`)).status,
      404,
    );
    // Unassigned project for researcher answers 404 (not 403)
    assert.equal(
      (await bda.call('post', `/projects/${proj2.id}/mailboxes/${failMb.id}/pause`)).status,
      404,
    );
  } finally {
    f.dispose();
  }
});

test('12. evaluateMailboxHealth is idempotent: a second call does not rewrite paused_at', async () => {
  const t1 = Date.parse('2026-12-13T10:00:00Z');
  const t2 = Date.parse('2026-12-13T11:00:00Z');
  const f = await createFixture({
    clock: () => t1,
    resolveTxt: makeFakeTxt(allPassRecords('idem.example')).resolveTxt,
  });
  try {
    const mb = (await f.addMailbox(f.project.id, { from_email: 'a@idem.example' }))
      .body as MailboxPublic;
    for (let i = 0; i < 60; i++) f.insertDelivery(mb.id, 'SENT', t1 - i * 1000, `id-${i}`);
    for (let i = 0; i < 3; i++) {
      f.db
        .prepare(
          `INSERT INTO email_bounces (recipient,project_id,lead_id,mailbox_id,source,status_code,created_at)
           VALUES (?,?,NULL,?,'DSN','5.1.1',?)`,
        )
        .run(`id-b-${i}@cust.example`, f.project.id, mb.id, new Date(t1).toISOString());
    }

    evaluateMailboxHealth(f.db, mb.id, t1);
    const first = f.db.prepare('SELECT paused_at FROM mailboxes WHERE id=?').get(mb.id) as {
      paused_at: string | null;
    };
    assert.equal(first.paused_at, new Date(t1).toISOString());

    evaluateMailboxHealth(f.db, mb.id, t2);
    const second = f.db.prepare('SELECT paused_at FROM mailboxes WHERE id=?').get(mb.id) as {
      paused_at: string | null;
    };
    assert.equal(second.paused_at, first.paused_at);

    const auditCount = (
      f.db
        .prepare("SELECT COUNT(*) n FROM audit_events WHERE action='mailbox.auto_paused'")
        .get() as { n: number }
    ).n;
    assert.equal(auditCount, 1);
  } finally {
    f.dispose();
  }
});

test('13. Worker does not send from a paused mailbox and leaves its enrollment QUEUED', async () => {
  const nowMs = Date.parse('2026-12-13T10:00:00Z');
  const f = await createFixture({
    clock: () => nowMs,
    resolveTxt: makeFakeTxt(allPassRecords('worker.example')).resolveTxt,
  });
  try {
    const mb = (await f.addMailbox(f.project.id, { from_email: 'seq@worker.example' }))
      .body as MailboxPublic;
    const lead = await f.addLead(f.project.id, 'Worker Target', 'buyer@workertarget.example');

    const funnelRes = await f.admin('post', `/projects/${f.project.id}/funnels`, {
      name: 'Health Funnel',
      steps: [
        { delay_days: 0, subject: 'Step 1 for {{company}}', body: 'Hello {{company}}, quick note.' },
        { delay_days: 3, subject: 'Step 2 for {{company}}', body: 'Following up with {{company}}.' },
      ],
    });
    assert.equal(funnelRes.status, 201, funnelRes.text);
    const funnelId = funnelRes.body.id as number;

    const actRes = await f.admin('patch', `/projects/${f.project.id}/funnels/${funnelId}`, {
      revision: funnelRes.body.revision,
      status: 'ACTIVE',
    });
    assert.equal(actRes.status, 200, actRes.text);

    // Pause the mailbox before the worker ticks
    const pauseRes = await f.admin('post', `/projects/${f.project.id}/mailboxes/${mb.id}/pause`);
    assert.equal(pauseRes.status, 200, pauseRes.text);

    // Insert a QUEUED enrollment pinned to this paused mailbox (and due now)
    f.db
      .prepare(
        `INSERT INTO funnel_enrollments
          (project_id,funnel_id,lead_id,lead_revision,training_version,account_id,recipient,status,next_step,next_send_at,mailbox_id,created_by,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,'QUEUED',0,?,?, 'Manager QA', ?, ?)`,
      )
      .run(
        f.project.id,
        funnelId,
        lead.id,
        lead.revision,
        1,
        f.adminId,
        'buyer@workertarget.example',
        nowMs - 1000,
        mb.id,
        new Date(nowMs).toISOString(),
        new Date(nowMs).toISOString(),
      );

    await f.funnels.tick(nowMs);
    assert.equal(f.sentMessages.length, 0);

    const enr = f.db
      .prepare('SELECT status FROM funnel_enrollments WHERE funnel_id=? AND lead_id=?')
      .get(funnelId, lead.id) as { status: string };
    assert.equal(enr.status, 'QUEUED');

    // Even when a second healthy mailbox exists, an enrollment pinned to the paused mailbox stays QUEUED
    const mb2 = (await f.addMailbox(f.project.id, { from_email: 'other@worker.example' }))
      .body as MailboxPublic;
    assert.equal(mb2.paused, null);
    await f.funnels.tick(nowMs + 1000);
    assert.equal(f.sentMessages.length, 0);
    const enr2 = f.db
      .prepare('SELECT status FROM funnel_enrollments WHERE funnel_id=? AND lead_id=?')
      .get(funnelId, lead.id) as { status: string };
    assert.equal(enr2.status, 'QUEUED');
  } finally {
    f.dispose();
  }
});

test('14. Sending policy bounce keys validation, check-dns endpoint, and bounce_mailbox_v1 backfill', async () => {
  const fake = makeFakeTxt(allPassRecords('check.example', 'k1'));
  const f = await createFixture({ resolveTxt: fake.resolveTxt });
  try {
    // PUT /api/settings/sending validates bounce keys
    const policy = readSendingPolicy(f.db);
    assert.equal(policy.bounce_pause_percent, 2);
    assert.equal(policy.bounce_min_sample, 50);
    assert.equal(policy.bounce_window_days, 7);
    assert.equal(policy.bounce_recent_limit, 3);
    assert.equal(policy.bounce_recent_window, 20);

    assert.equal(
      (await f.admin('put', '/settings/sending', { revision: policy.revision, bounce_pause_percent: 0.4 })).status,
      400,
    );
    assert.equal(
      (await f.admin('put', '/settings/sending', { revision: policy.revision, bounce_pause_percent: 10.1 })).status,
      400,
    );
    assert.equal(
      (await f.admin('put', '/settings/sending', { revision: policy.revision, bounce_min_sample: 19 })).status,
      400,
    );
    assert.equal(
      (await f.admin('put', '/settings/sending', { revision: policy.revision, bounce_min_sample: 501 })).status,
      400,
    );
    assert.equal(
      (await f.admin('put', '/settings/sending', { revision: policy.revision, bounce_window_days: 0 })).status,
      400,
    );
    assert.equal(
      (await f.admin('put', '/settings/sending', { revision: policy.revision, bounce_window_days: 31 })).status,
      400,
    );

    const saved = await f.admin('put', '/settings/sending', {
      revision: policy.revision,
      bounce_pause_percent: 3.5,
      bounce_min_sample: 100,
      bounce_window_days: 14,
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.body.bounce_pause_percent, 3.5);
    assert.equal(saved.body.bounce_min_sample, 100);
    assert.equal(saved.body.bounce_window_days, 14);

    // POST .../check-dns returns DNS check result and updates mailbox; rate-limited to 10/15min
    const mb = (await f.addMailbox(f.project.id, { from_email: 'hi@check.example' }))
      .body as MailboxPublic;
    const chk = await f.admin('post', `/projects/${f.project.id}/mailboxes/${mb.id}/check-dns`, {});
    assert.equal(chk.status, 200, chk.text);
    assert.equal(chk.body.spf, 'pass');
    assert.equal(chk.body.dkim, 'pass');
    assert.equal(chk.body.dmarc, 'pass');
    assert.equal(chk.body.dmarc_policy, 'reject');
    assert.equal(chk.body.dkim_selector, 'k1');
    assert.ok(chk.body.checked_at);

    for (let i = 0; i < 9; i++) {
      const ok = await f.admin('post', `/projects/${f.project.id}/mailboxes/${mb.id}/check-dns`, {});
      assert.equal(ok.status, 200, ok.text);
    }
    const limited = await f.admin(
      'post',
      `/projects/${f.project.id}/mailboxes/${mb.id}/check-dns`,
      {},
    );
    assert.equal(limited.status, 429, limited.text);

    // GET /api/mailboxes includes dns, bounce and paused fields
    const listRes = await f.admin('get', '/mailboxes');
    assert.equal(listRes.status, 200, listRes.text);
    const listed = (listRes.body.items as MailboxPublic[]).find((item) => item.id === mb.id);
    assert.ok(listed);
    assert.equal(listed.dns.dkim_selector, 'k1');
    assert.equal(listed.bounce.window_days, 14);
    assert.equal(listed.bounce.min_sample, 100);
    assert.equal(listed.paused, null);

    // Backfill bounce_mailbox_v1 matches legacy email_bounces to email_messages.mailbox_id
    const lead = await f.addLead(f.project.id, 'Legacy Bounce Co', 'legacy@cust.example');
    f.db
      .prepare(
        `INSERT INTO email_messages
          (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,from_email,mailbox_id)
         VALUES (?,?,?,?,?,'SENT','','Manager QA',?,?,?)`,
      )
      .run(
        f.project.id,
        lead.id,
        'legacy@cust.example',
        'Old',
        'Old body',
        new Date().toISOString(),
        'hi@check.example',
        mb.id,
      );
    f.db
      .prepare(
        `INSERT INTO email_bounces (recipient,project_id,lead_id,mailbox_id,source,status_code,created_at)
         VALUES (?,?,?,NULL,'DSN','5.1.1',?)`,
      )
      .run('legacy@cust.example', f.project.id, lead.id, new Date().toISOString());
    f.db.prepare("DELETE FROM meta WHERE key='bounce_mailbox_v1'").run();
    backfillBounceMailboxes(f.db);
    const backfilled = f.db
      .prepare("SELECT mailbox_id FROM email_bounces WHERE recipient='legacy@cust.example'")
      .get() as { mailbox_id: number | null };
    assert.equal(backfilled.mailbox_id, mb.id);
  } finally {
    f.dispose();
  }
});

async function recentFixture() {
  const time = { ms: Date.parse('2026-12-13T10:00:00Z') };
  const f = await createFixture({
    clock: () => time.ms,
    resolveTxt: makeFakeTxt(allPassRecords('recent.example')).resolveTxt,
  });
  const mb = (await f.addMailbox(f.project.id, { from_email: 'a@recent.example' }))
    .body as MailboxPublic;
  const address = (n: number) => `person-${n}@customer.example`;
  return {
    f,
    mb,
    time,
    sent: (n: number, status: 'SENT' | 'BLOCKED' = 'SENT') => {
      time.ms += 1000;
      f.insertDelivery(mb.id, status, time.ms, `recent-${n}`, address(n));
    },
    bounce: (n: number, source: 'DSN' | 'SMTP' = 'DSN') => {
      time.ms += 1000;
      recordBounce(
        f.db,
        { recipient: address(n), projectId: f.project.id, leadId: null, mailboxId: mb.id, source, status: '5.1.1' },
        time.ms,
      );
    },
    row: () =>
      f.db
        .prepare('SELECT paused_at, pause_reason, pause_detail, health_reset_at FROM mailboxes WHERE id=?')
        .get(mb.id) as {
        paused_at: string | null;
        pause_reason: string;
        pause_detail: string;
        health_reset_at: string;
      },
  };
}

test('15. Three bounces pause a mailbox that sent fewer than 20 emails; two do not', async () => {
  const { f, sent, bounce, row } = await recentFixture();
  try {
    for (let i = 1; i <= 7; i++) sent(i);
    bounce(1);
    bounce(2);
    bounce(2); // a second report for the same person is still one bounced recipient
    assert.equal(row().paused_at, null);
    bounce(3);
    assert.ok(row().paused_at);
    assert.equal(row().pause_detail, '3 of the last 7 emails bounced');
    const audited = f.db
      .prepare("SELECT detail FROM audit_events WHERE action='mailbox.auto_paused'")
      .get() as { detail: string };
    assert.match(audited.detail, /a@recent\.example: 3 of the last 7 emails bounced/);
  } finally {
    f.dispose();
  }
});

test('16. A bounced email older than the last 20 does not count, even when its report is new', async () => {
  const { f, sent, bounce, row } = await recentFixture();
  try {
    for (let i = 1; i <= 21; i++) sent(i);
    bounce(1); // 21 emails ago
    bounce(20);
    bounce(21);
    assert.equal(row().paused_at, null);
    bounce(2); // the oldest of the last 20
    assert.equal(row().pause_detail, '3 of the last 20 emails bounced');
  } finally {
    f.dispose();
  }
});

test('17. Addresses refused at send time count in the last 20 as they do in the older rule', async () => {
  const { f, mb, time, sent, bounce, row } = await recentFixture();
  try {
    sent(1);
    sent(2);
    // Blocked for another reason: no mail left, so it is not one of the sent emails.
    f.insertDelivery(mb.id, 'BLOCKED', time.ms, 'other', 'unrelated@customer.example');
    for (const n of [3, 4]) {
      sent(n, 'BLOCKED');
      bounce(n, 'SMTP');
    }
    assert.equal(row().paused_at, null);
    bounce(1);
    assert.equal(row().pause_detail, '3 of the last 4 emails bounced');
  } finally {
    f.dispose();
  }
});

test('18. After Resume the last-20 count starts again', async () => {
  const { f, mb, time, sent, bounce, row } = await recentFixture();
  try {
    for (let i = 1; i <= 5; i++) sent(i);
    for (const n of [1, 2, 3]) bounce(n);
    assert.ok(row().paused_at);
    time.ms += 60_000;
    const resumed = await f.admin('post', `/projects/${f.project.id}/mailboxes/${mb.id}/resume`);
    assert.equal(resumed.status, 200, resumed.text);
    for (let i = 11; i <= 14; i++) sent(i);
    bounce(11);
    bounce(12);
    assert.equal(row().paused_at, null);
    bounce(13);
    assert.equal(row().pause_detail, '3 of the last 4 emails bounced');
  } finally {
    f.dispose();
  }
});

test('19. Bounces from before the feature went live do not count for it, and the older rule still sees them', async () => {
  const { f, mb, time, sent, bounce, row } = await recentFixture();
  try {
    // The database as it was before this feature: bounces on file and no go-live stamp.
    for (let i = 1; i <= 10; i++) sent(i);
    f.db.prepare("UPDATE mailboxes SET paused_at='hold' WHERE id=?").run(mb.id);
    for (const n of [1, 2, 3, 4]) bounce(n);
    f.db.prepare('UPDATE mailboxes SET paused_at=NULL WHERE id=?').run(mb.id);
    f.db.prepare('DELETE FROM meta WHERE key=?').run(BOUNCE_RECENT_META_KEY);
    time.ms += 1000;
    startRecentBounceCount(f.db, new Date(time.ms).toISOString());
    startRecentBounceCount(f.db, '2030-01-01T00:00:00.000Z'); // a restart keeps the first stamp

    evaluateMailboxHealth(f.db, mb.id, time.ms);
    assert.equal(row().paused_at, null);
    bounce(5);
    bounce(6);
    assert.equal(row().paused_at, null);
    assert.equal(row().health_reset_at, '');
    assert.equal(mailboxBounceRate(f.db, mb.id, time.ms, readSendingPolicy(f.db)).bounced, 6);
    bounce(7);
    assert.equal(row().pause_detail, '3 of the last 10 emails bounced');
  } finally {
    f.dispose();
  }
});

test('20. The Manager can change both numbers, and the count cannot exceed the emails checked', async () => {
  const { f, sent, bounce, row } = await recentFixture();
  try {
    const save = async (body: Record<string, number>) =>
      f.admin('put', '/settings/sending', { revision: readSendingPolicy(f.db).revision, ...body });
    assert.equal((await save({ bounce_recent_limit: 0 })).status, 400);
    assert.equal((await save({ bounce_recent_window: 4 })).status, 400);
    assert.equal((await save({ bounce_recent_window: 201 })).status, 400);
    assert.equal((await save({ bounce_recent_limit: 11, bounce_recent_window: 10 })).status, 400);
    const saved = await save({ bounce_recent_limit: 2, bounce_recent_window: 5 });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.body.bounce_recent_limit, 2);
    assert.equal(saved.body.bounce_recent_window, 5);
    for (let i = 1; i <= 6; i++) sent(i);
    bounce(1);
    bounce(5);
    assert.equal(row().paused_at, null);
    bounce(6);
    assert.equal(row().pause_detail, '2 of the last 5 emails bounced');
  } finally {
    f.dispose();
  }
});

test('21. Bounces of mail that was not outreach, such as system mail, do not pause a mailbox', async () => {
  const { f, sent, bounce, row } = await recentFixture();
  try {
    sent(1);
    sent(2);
    bounce(1);
    bounce(2);
    for (let i = 50; i < 55; i++) bounce(i); // no outreach delivery to these addresses
    assert.equal(row().paused_at, null);
  } finally {
    f.dispose();
  }
});
