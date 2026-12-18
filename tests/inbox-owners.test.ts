import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { openDatabase } from '../server/database';
import { currentStage } from '../server/stages';
import { backfillIncomingHandled, INCOMING_HANDLED_META_KEY } from '../server/inbox-schema';
import { label as waitLabel, workingMinutesBetween } from '../server/working-time';
import { readSendingPolicy } from '../server/sending-policy';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';
import type { Brand } from '../shared/brands';
import type { FunnelStep } from '../shared/funnels';
import type { InboxItem, InboxResponse } from '../shared/inbox';
import type { MailboxPublic } from '../shared/mailbox';
import type { Stage } from '../shared/stages';
import type { Lead, Project } from '../shared/types';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

const sampleSteps: FunnelStep[] = [
  {
    delay_days: 0,
    subject: 'Hello {{company}}',
    body: 'Hello, could our services help {{company}}? Best regards, {{sender_name}}.',
  },
  {
    delay_days: 3,
    subject: 'Following up',
    body: 'Following up on our introduction. Would a conversation be useful?',
  },
];

function tempDir(prefix = 'innovista-inbox-owners-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function disposeDir(dir: string) {
  assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string, host: string): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

async function createFixture(options?: {
  nowMs?: number;
  generate?: Generate;
}) {
  const dir = tempDir();
  const origin = 'https://inbox.example.com';
  const host = new URL(origin).host;
  let currentNowMs = options?.nowMs ?? Date.parse('2026-12-14T08:00:00Z'); // Mon 12:00 Dubai
  const sentMessages: Parameters<Send>[1][] = [];
  let aiCalls = 0;

  const defaultGenerate: Generate = async (_config, system) => {
    aiCalls++;
    if (/classify inbound/i.test(system)) {
      return {
        category: 'QUESTION',
        summary: 'Asked for technical specifications.',
        ooo_return_date: null,
      };
    }
    return {};
  };

  const instance = createApp({
    dataDir: dir,
    origin,
    runJobs: false,
    clock: () => currentNowMs,
    generate: options?.generate ?? defaultGenerate,
    sendMail: async (_config, message) => {
      message.beforeSend?.();
      sentMessages.push(message);
    },
  });

  const adminAgent = request.agent(instance.app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager QA',
    username: 'manager-qa',
    password: 'Disposable-inbox-admin-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  const adminId = setup.body.user.id as number;
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);

  async function createUser(
    name: string,
    username: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[] = [],
  ) {
    const password = `Disposable-${username}-2026!`;
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (projectIds.length) {
      const assign = await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(assign.status, 200, assign.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id,
      name,
      username,
      role,
      call: makeCaller(agent, login.body.csrf_token, host),
    };
  }

  async function createProject(name: string) {
    const res = await admin('post', '/projects', { name });
    assert.equal(res.status, 201, res.text);
    return res.body as Project;
  }

  const projectA = await createProject('Project Alpha');
  const projectB = await createProject('Project Beta');
  const brands = (await admin('get', '/brands')).body as Brand[];

  async function addMailbox(projectId: number, overrides: Record<string, unknown> = {}) {
    const email = (overrides.from_email as string) || `desk-${projectId}@sender.example`;
    const res = await admin('post', `/projects/${projectId}/mailboxes`, {
      brand_id: brands[0].id,
      owner_id: null,
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: email,
      password: 'fixture-smtp-secret-value',
      from_name: 'Desk Team',
      from_email: email,
      copy_to: 'copy@sender.example',
      signature: 'Desk Team\nOffice 12, Dubai Media City, Dubai',
      ...overrides,
    });
    assert.equal(res.status, 201, res.text);
    return res.body as MailboxPublic;
  }

  let leadSeq = 0;
  async function addLead(
    projectId: number,
    name: string,
    opts: {
      assignedTo?: number | null;
      stage?: Stage;
      contactEmail?: string;
    } = {},
  ) {
    leadSeq++;
    const email = opts.contactEmail ?? `contact-${leadSeq}@company${leadSeq}.example`;
    const res = await admin('post', `/projects/${projectId}/leads`, {
      name,
      contact_name: `Contact ${leadSeq}`,
      contact_email: email,
      contact_phone: '+971 50 000 0000',
    });
    assert.equal(res.status, 201, res.text);
    const lead = res.body as Lead;
    if (opts.assignedTo !== undefined && opts.assignedTo !== null) {
      const assign = await admin('put', `/projects/${projectId}/leads/${lead.id}/assignment`, {
        account_id: opts.assignedTo,
      });
      assert.equal(assign.status, 200, assign.text);
    }
    if (opts.stage && opts.stage !== 'NEW') {
      const prev = currentStage(instance.db, projectId, lead.id);
      instance.db
        .prepare(
          `INSERT INTO lead_status_events
            (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
           VALUES (?,?,?,?,?,'Manager QA',?,'person','')`,
        )
        .run(projectId, lead.id, prev, opts.stage, adminId, new Date(currentNowMs).toISOString());
    }
    return { ...lead, contact_email: email };
  }

  let msgSeq = 0;
  function insertIncoming(params: {
    mailboxProjectId: number;
    projectId: number | null;
    leadId: number | null;
    mailboxId?: number | null;
    fromEmail?: string;
    fromName?: string;
    subject?: string;
    body?: string;
    receivedAt?: string;
    replyCategory?: string;
    replyCategoryBy?: number | null;
    handledAt?: string | null;
    notice?: string;
    internetMessageId?: string;
  }) {
    msgSeq++;
    const receivedAt = params.receivedAt ?? new Date(currentNowMs - 30 * 60_000).toISOString();
    const internetMessageId =
      params.internetMessageId ?? `<incoming-${msgSeq}@prospect.example>`;
    return Number(
      instance.db
        .prepare(
          `INSERT INTO incoming_messages
            (mailbox_project_id, mailbox_id, account_key, uid_validity, uid, internet_message_id,
             references_json, from_email, from_name, to_email, subject, body, received_at,
             project_id, lead_id, notice, reply_category, reply_category_by, handled_at, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          params.mailboxProjectId,
          params.mailboxId ?? null,
          `acct-${params.mailboxProjectId}`,
          '1',
          msgSeq,
          internetMessageId,
          '[]',
          params.fromEmail ?? `sender-${msgSeq}@prospect.example`,
          params.fromName ?? `Sender ${msgSeq}`,
          'desk@sender.example',
          params.subject ?? `Re: Hello ${msgSeq}`,
          params.body ?? `Thanks for reaching out, message ${msgSeq}.`,
          receivedAt,
          params.projectId,
          params.leadId,
          params.notice ?? '',
          params.replyCategory ?? '',
          params.replyCategoryBy ?? null,
          params.handledAt ?? null,
          receivedAt,
        ).lastInsertRowid,
    );
  }

  return {
    dir,
    host,
    db: instance.db,
    app: instance.app,
    adminId,
    admin,
    projectA,
    projectB,
    brands,
    sentMessages,
    getAiCalls: () => aiCalls,
    setNowMs: (ms: number) => {
      currentNowMs = ms;
    },
    getNowMs: () => currentNowMs,
    createUser,
    addMailbox,
    addLead,
    insertIncoming,
    dispose() {
      if (instance.db.open) instance.db.close();
      disposeDir(dir);
    },
  };
}

test('1. Scope: BDA sees only own leads, Manager sees all matched, unmatched absent, Sales 403, outside researcher 404', async () => {
  const f = await createFixture();
  try {
    const bdaA = await f.createUser('BDA Alice', 'bda-alice', 'researcher', [f.projectA.id]);
    const bdaB = await f.createUser('BDA Bob', 'bda-bob', 'researcher', [f.projectA.id]);
    const outsideBda = await f.createUser('BDA Outsider', 'bda-out', 'researcher', [
      f.projectB.id,
    ]);
    const sales = await f.createUser('Sales Sam', 'sales-sam', 'sales', [f.projectA.id]);

    const leadA = await f.addLead(f.projectA.id, 'Alpha Co', {
      assignedTo: bdaA.id,
      stage: 'REPLIED',
    });
    const leadB = await f.addLead(f.projectA.id, 'Beta Co', {
      assignedTo: bdaB.id,
      stage: 'REPLIED',
    });
    const leadUnowned = await f.addLead(f.projectA.id, 'Unowned Co', {
      assignedTo: null,
      stage: 'REPLIED',
    });

    const msgA = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: leadA.id,
      fromEmail: leadA.contact_email,
    });
    const msgB = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: leadB.id,
      fromEmail: leadB.contact_email,
    });
    const msgUnowned = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: leadUnowned.id,
      fromEmail: leadUnowned.contact_email,
    });
    // Unmatched message in same project mailbox
    const msgUnmatched = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: null,
      leadId: null,
      fromEmail: 'stranger@unknown.example',
    });

    // BDA A sees only msgA
    const resA = await bdaA.call('get', `/projects/${f.projectA.id}/inbox?filter=all`);
    assert.equal(resA.status, 200, resA.text);
    const bodyA = resA.body as InboxResponse;
    assert.deepEqual(
      bodyA.items.map((item) => item.id),
      [msgA],
    );
    assert.equal(bodyA.counts.all, 1);
    assert.equal(bodyA.counts.waiting, 1);

    // BDA B sees only msgB
    const resB = await bdaB.call('get', `/projects/${f.projectA.id}/inbox?filter=all`);
    assert.equal(resB.status, 200, resB.text);
    assert.deepEqual(
      (resB.body as InboxResponse).items.map((item) => item.id),
      [msgB],
    );

    // Manager sees msgA, msgB, msgUnowned, never msgUnmatched
    const resAdmin = await f.admin('get', `/projects/${f.projectA.id}/inbox?filter=all`);
    assert.equal(resAdmin.status, 200, resAdmin.text);
    const adminIds = (resAdmin.body as InboxResponse).items.map((item) => item.id);
    assert.ok(adminIds.includes(msgA));
    assert.ok(adminIds.includes(msgB));
    assert.ok(adminIds.includes(msgUnowned));
    assert.ok(!adminIds.includes(msgUnmatched));
    assert.equal((resAdmin.body as InboxResponse).counts.all, 3);

    // Sales gets 403 (both on assigned project and unassigned project)
    assert.equal((await sales.call('get', `/projects/${f.projectA.id}/inbox`)).status, 403);
    assert.equal((await sales.call('get', `/projects/${f.projectB.id}/inbox`)).status, 403);

    // Researcher outside the project gets 404
    assert.equal((await outsideBda.call('get', `/projects/${f.projectA.id}/inbox`)).status, 404);
  } finally {
    f.dispose();
  }
});

test('2. Filters and counts: waiting excludes OOO, handled and delivery reports; interested includes handled; counts match lists', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('BDA Filters', 'bda-filters', 'researcher', [f.projectA.id]);
    const lead = await f.addLead(f.projectA.id, 'Filter Co', {
      assignedTo: bda.id,
      stage: 'REPLIED',
    });

    const waitingPlain = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      subject: 'Waiting plain',
    });
    const waitingInterested = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      subject: 'Waiting interested',
      replyCategory: 'INTERESTED',
    });
    const handledInterested = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      subject: 'Handled interested',
      replyCategory: 'INTERESTED',
      handledAt: new Date(f.getNowMs() - 10 * 60_000).toISOString(),
    });
    const oooMsg = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      subject: 'Out of office',
      replyCategory: 'OUT_OF_OFFICE',
    });
    const deliveryReport = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      subject: 'Undeliverable',
      notice: 'Delivery failure report: the address bounced and will not be mailed again.',
    });
    const handledNotNow = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      subject: 'Not now',
      replyCategory: 'NOT_NOW',
      handledAt: new Date(f.getNowMs() - 5 * 60_000).toISOString(),
    });

    const wRes = await bda.call('get', `/projects/${f.projectA.id}/inbox?filter=waiting`);
    assert.equal(wRes.status, 200, wRes.text);
    const wBody = wRes.body as InboxResponse;
    assert.deepEqual(
      wBody.items.map((i) => i.id).sort((a, b) => a - b),
      [waitingPlain, waitingInterested].sort((a, b) => a - b),
    );
    assert.deepEqual(wBody.counts, { waiting: 2, interested: 2, all: 6 });

    const iRes = await bda.call('get', `/projects/${f.projectA.id}/inbox?filter=interested`);
    assert.equal(iRes.status, 200, iRes.text);
    const iBody = iRes.body as InboxResponse;
    assert.deepEqual(
      iBody.items.map((i) => i.id).sort((a, b) => a - b),
      [waitingInterested, handledInterested].sort((a, b) => a - b),
    );
    assert.equal(iBody.items.length, iBody.counts.interested);

    const aRes = await bda.call('get', `/projects/${f.projectA.id}/inbox?filter=all`);
    assert.equal(aRes.status, 200, aRes.text);
    const aBody = aRes.body as InboxResponse;
    assert.equal(aBody.items.length, 6);
    assert.equal(aBody.counts.all, 6);
    assert.ok(aBody.items.some((i) => i.id === oooMsg));
    assert.ok(aBody.items.some((i) => i.id === deliveryReport));
    const archivedItem = aBody.items.find((i) => i.id === handledNotNow);
    assert.equal(archivedItem?.wait_label, 'Archived');
    const repliedItem = aBody.items.find((i) => i.id === handledInterested);
    assert.equal(repliedItem?.wait_label, 'Replied');
  } finally {
    f.dispose();
  }
});

test('3. Order: waiting oldest first, handled after', async () => {
  const f = await createFixture({ nowMs: Date.parse('2026-12-14T10:00:00Z') }); // Mon 14:00 Dubai
  try {
    const bda = await f.createUser('BDA Order', 'bda-order', 'researcher', [f.projectA.id]);
    const lead = await f.addLead(f.projectA.id, 'Order Co', {
      assignedTo: bda.id,
      stage: 'REPLIED',
    });

    const handledOlder = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      receivedAt: '2026-12-14T06:00:00.000Z',
      handledAt: '2026-12-14T06:30:00.000Z',
    });
    const waitingNewer = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      receivedAt: '2026-12-14T09:00:00.000Z',
    });
    const waitingOldest = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      receivedAt: '2026-12-14T07:00:00.000Z',
    });
    const handledNewer = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      receivedAt: '2026-12-14T08:00:00.000Z',
      handledAt: '2026-12-14T08:15:00.000Z',
    });

    const res = await bda.call('get', `/projects/${f.projectA.id}/inbox?filter=all`);
    assert.equal(res.status, 200, res.text);
    const ids = (res.body as InboxResponse).items.map((i) => i.id);
    assert.deepEqual(ids, [waitingOldest, waitingNewer, handledNewer, handledOlder]);
  } finally {
    f.dispose();
  }
});

test('4. Working time: Friday 17:30 Dubai to Monday 09:30 is 60m; 18:30 to 18:31 is 0m; weekend never counts; independent of UTC process', () => {
  const hours = { start: '09:00', end: '18:00', days: [1, 2, 3, 4, 5] };
  const tz = 'Asia/Dubai';

  // Fri 2026-12-11 17:30 Asia/Dubai (+04:00) = 13:30Z
  // Mon 2026-12-14 09:30 Asia/Dubai (+04:00) = 05:30Z
  const fri1730 = Date.parse('2026-12-11T13:30:00Z');
  const mon0930 = Date.parse('2026-12-14T05:30:00Z');
  assert.equal(workingMinutesBetween(fri1730, mon0930, tz, hours), 60);

  // After hours: Fri 18:30 Dubai -> Fri 18:31 Dubai = 0m
  const fri1830 = Date.parse('2026-12-11T14:30:00Z');
  const fri1831 = Date.parse('2026-12-11T14:31:00Z');
  assert.equal(workingMinutesBetween(fri1830, fri1831, tz, hours), 0);

  // After hours Fri 18:30 Dubai -> Mon 09:30 Dubai = 30m
  assert.equal(workingMinutesBetween(fri1830, mon0930, tz, hours), 30);

  // Entire weekend (Sat 10:00 -> Sun 17:00 Dubai) = 0m
  const sat1000 = Date.parse('2026-12-12T06:00:00Z');
  const sun1700 = Date.parse('2026-12-13T13:00:00Z');
  assert.equal(workingMinutesBetween(sat1000, sun1700, tz, hours), 0);

  // Label formatting
  assert.equal(waitLabel(0), '0m');
  assert.equal(waitLabel(40), '40m');
  assert.equal(waitLabel(60), '1h');
  assert.equal(waitLabel(110), '1h 50m');
  assert.equal(waitLabel(130), '2h 10m');
});

test('5. late flips at 90 minutes (warn) and target value comes from sending policy', async () => {
  // Now: Monday 2026-12-14 11:00 Asia/Dubai = 07:00Z
  const nowMs = Date.parse('2026-12-14T07:00:00Z');
  const f = await createFixture({ nowMs });
  try {
    const bda = await f.createUser('BDA Late', 'bda-late', 'researcher', [f.projectA.id]);
    const lead = await f.addLead(f.projectA.id, 'Late Co', {
      assignedTo: bda.id,
      stage: 'REPLIED',
    });

    // 89 working minutes ago: 09:31 Dubai = 05:31Z
    const msg89 = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      receivedAt: '2026-12-14T05:31:00.000Z',
    });
    // 90 working minutes ago: 09:30 Dubai = 05:30Z
    const msg90 = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      receivedAt: '2026-12-14T05:30:00.000Z',
    });

    const res1 = await bda.call('get', `/projects/${f.projectA.id}/inbox?filter=waiting`);
    assert.equal(res1.status, 200, res1.text);
    const body1 = res1.body as InboxResponse;
    assert.deepEqual(body1.target, { minutes: 120, warn_minutes: 90 });

    const item89 = body1.items.find((i) => i.id === msg89)!;
    const item90 = body1.items.find((i) => i.id === msg90)!;
    assert.equal(item89.waiting_minutes, 89);
    assert.equal(item89.late, false);
    assert.equal(item89.wait_label, '1h 29m');
    assert.equal(item90.waiting_minutes, 90);
    assert.equal(item90.late, true);
    assert.equal(item90.wait_label, '1h 30m');

    // Update policy reply target/warn via PUT /api/settings/sending
    const policy = readSendingPolicy(f.db);
    const upd = await f.admin('put', '/settings/sending', {
      revision: policy.revision,
      reply_target_minutes: 180,
      reply_warn_minutes: 100,
    });
    assert.equal(upd.status, 200, upd.text);

    const res2 = await bda.call('get', `/projects/${f.projectA.id}/inbox?filter=waiting`);
    assert.equal(res2.status, 200, res2.text);
    const body2 = res2.body as InboxResponse;
    assert.deepEqual(body2.target, { minutes: 180, warn_minutes: 100 });
    assert.equal(body2.items.find((i) => i.id === msg90)!.late, false);

    // Updating Sales-leads working hours shifts calculation immediately (e.g., start 10:00 -> 60m wait)
    const wh = await f.admin('put', '/settings/working-hours', {
      time_zone: 'Asia/Dubai',
      days: [1, 2, 3, 4, 5],
      start: '10:00',
      end: '18:00',
      answer_within_minutes: 120,
    });
    assert.equal(wh.status, 200, wh.text);
    const res3 = await bda.call('get', `/projects/${f.projectA.id}/inbox?filter=waiting`);
    assert.equal(res3.status, 200, res3.text);
    assert.equal((res3.body as InboxResponse).items.find((i) => i.id === msg90)!.waiting_minutes, 60);
  } finally {
    f.dispose();
  }
});

test('6. Sending a reply through composer marks that message and earlier ones from same sender+lead handled, leaves Waiting, and ignores daily cap', async () => {
  const nowMs = Date.parse('2026-12-14T08:00:00Z');
  const f = await createFixture({ nowMs });
  try {
    const bda = await f.createUser('BDA Reply', 'bda-reply', 'researcher', [f.projectA.id]);
    const mb = await f.addMailbox(f.projectA.id, {
      from_email: 'reply-mb@sender.example',
      owner_id: bda.id,
      daily_cap: 10,
    });
    // Exhaust daily cap with 10 outreach deliveries to other addresses today
    for (let i = 0; i < 10; i++) {
      f.db
        .prepare(
          `INSERT INTO email_deliveries
            (delivery_key,project_id,lead_id,recipient,status,started_at,mailbox_id)
           VALUES (?,?,?,?,'SENT',?,?)`,
        )
        .run(`cap-fill-${i}`, f.projectA.id, 1, `other-${i}@customer.example`, nowMs - 1000, mb.id);
    }

    const lead = await f.addLead(f.projectA.id, 'Reply Co', {
      assignedTo: bda.id,
      stage: 'REPLIED',
      contactEmail: 'elena@replyco.example',
    });

    const msg1 = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      mailboxId: mb.id,
      fromEmail: 'elena@replyco.example',
      subject: 'First reply',
      internetMessageId: '<r1@replyco.example>',
      receivedAt: new Date(nowMs - 60 * 60_000).toISOString(),
    });
    const msg2 = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      mailboxId: mb.id,
      fromEmail: 'elena@replyco.example',
      subject: 'Second reply',
      internetMessageId: '<r2@replyco.example>',
      receivedAt: new Date(nowMs - 30 * 60_000).toISOString(),
    });
    const msg3LaterSameSender = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      mailboxId: mb.id,
      fromEmail: 'elena@replyco.example',
      subject: 'Later third reply',
      internetMessageId: '<r3-later@replyco.example>',
      receivedAt: new Date(nowMs - 10 * 60_000).toISOString(),
    });
    const msgOtherSender = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      mailboxId: mb.id,
      fromEmail: 'colleague@replyco.example',
      subject: 'From colleague',
      internetMessageId: '<r4@replyco.example>',
      receivedAt: new Date(nowMs - 20 * 60_000).toISOString(),
    });

    // Send reply to msg2 through composer — must NOT be blocked by daily cap
    const sendRes = await bda.call('post', `/projects/${f.projectA.id}/leads/${lead.id}/email`, {
      to: 'elena@replyco.example',
      subject: 'Re: Second reply',
      body: 'Thanks Elena, happy to send over the technical sheet today.',
      reply_to_message_id: msg2,
    });
    assert.equal(sendRes.status, 201, sendRes.text);

    // msg1 and msg2 are handled; msg3LaterSameSender (id > msg2) and msgOtherSender stay waiting
    const rows = f.db
      .prepare('SELECT id, handled_at FROM incoming_messages WHERE id IN (?,?,?,?) ORDER BY id')
      .all(msg1, msg2, msg3LaterSameSender, msgOtherSender) as Array<{
      id: number;
      handled_at: string | null;
    }>;
    assert.ok(rows[0].handled_at, 'Earlier message msg1 should be marked handled');
    assert.ok(rows[1].handled_at, 'Replied message msg2 should be marked handled');
    assert.equal(rows[2].handled_at, null, 'Later message with id > replied id stays waiting');
    assert.equal(rows[3].handled_at, null, 'Message from different sender stays waiting');

    const waiting = await bda.call('get', `/projects/${f.projectA.id}/inbox?filter=waiting`);
    assert.equal(waiting.status, 200, waiting.text);
    assert.deepEqual(
      (waiting.body as InboxResponse).items.map((i) => i.id),
      [msgOtherSender, msg3LaterSameSender],
    );
  } finally {
    f.dispose();
  }
});

test('7. PATCH category: owner 200, other BDA 403, Manager 200, wrong lead 404, delivery report 409, Not now handles, Unsubscribe suppresses, Interested leaves stage/outreach unchanged', async () => {
  const f = await createFixture();
  try {
    const bdaA = await f.createUser('BDA Cat A', 'bda-cat-a', 'researcher', [f.projectA.id]);
    const bdaB = await f.createUser('BDA Cat B', 'bda-cat-b', 'researcher', [f.projectA.id]);
    await f.addMailbox(f.projectA.id, { from_email: 'cat@sender.example' });

    const lead1 = await f.addLead(f.projectA.id, 'Cat Co 1', {
      assignedTo: bdaA.id,
      stage: 'QUALIFIED',
      contactEmail: 'unsub@catco1.example',
    });
    const lead2 = await f.addLead(f.projectA.id, 'Cat Co 2', {
      assignedTo: bdaA.id,
      stage: 'CONTACTED',
      contactEmail: 'int@catco2.example',
    });

    const msg1 = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead1.id,
      fromEmail: lead1.contact_email,
      body: 'Secret private reply body text that must never enter audit log.',
    });
    const msg2 = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead2.id,
      fromEmail: lead2.contact_email,
    });
    const msgBounce = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead2.id,
      notice: 'Delivery failure report: the address bounced and will not be mailed again.',
    });

    // Other BDA -> 403
    assert.equal(
      (
        await bdaB.call('patch', `/projects/${f.projectA.id}/leads/${lead1.id}/incoming/${msg1}`, {
          reply_category: 'QUESTION',
        })
      ).status,
      403,
    );

    // Sales -> 403
    const salesCat = await f.createUser('Sales Cat', 'sales-cat', 'sales', [f.projectA.id]);
    assert.equal(
      (
        await salesCat.call(
          'patch',
          `/projects/${f.projectA.id}/leads/${lead1.id}/incoming/${msg1}`,
          { reply_category: 'QUESTION' },
        )
      ).status,
      403,
    );

    // Message belonging to another lead -> 404
    assert.equal(
      (
        await bdaA.call('patch', `/projects/${f.projectA.id}/leads/${lead2.id}/incoming/${msg1}`, {
          reply_category: 'QUESTION',
        })
      ).status,
      404,
    );

    // Delivery report -> 409
    assert.equal(
      (
        await bdaA.call(
          'patch',
          `/projects/${f.projectA.id}/leads/${lead2.id}/incoming/${msgBounce}`,
          { reply_category: 'NOT_INTERESTED' },
        )
      ).status,
      409,
    );

    // Owner marks NOT_NOW -> 200 and sets handled_at
    const notNow = await bdaA.call(
      'patch',
      `/projects/${f.projectA.id}/leads/${lead1.id}/incoming/${msg1}`,
      { reply_category: 'NOT_NOW' },
    );
    assert.equal(notNow.status, 200, notNow.text);
    assert.equal(notNow.body.reply_category, 'NOT_NOW');
    const row1AfterNotNow = f.db
      .prepare('SELECT handled_at, reply_category_by FROM incoming_messages WHERE id=?')
      .get(msg1) as { handled_at: string | null; reply_category_by: number | null };
    assert.ok(row1AfterNotNow.handled_at);
    assert.equal(row1AfterNotNow.reply_category_by, bdaA.id);

    // Manager marks UNSUBSCRIBE -> 200, sets handled_at, suppresses address (later send -> 409)
    const unsub = await f.admin(
      'patch',
      `/projects/${f.projectA.id}/leads/${lead1.id}/incoming/${msg1}`,
      { reply_category: 'UNSUBSCRIBE' },
    );
    assert.equal(unsub.status, 200, unsub.text);
    const blockedSend = await bdaA.call(
      'post',
      `/projects/${f.projectA.id}/leads/${lead1.id}/email`,
      {
        to: lead1.contact_email,
        subject: 'Checking in',
        body: 'Attempting to send after recipient unsubscribed via reply.',
      },
    );
    assert.equal(blockedSend.status, 409, blockedSend.text);

    // Owner marks INTERESTED on lead2 -> sets category ONLY; stage, outreach_status, handled_at untouched
    const beforeLead2 = f.db
      .prepare('SELECT outreach_status FROM leads WHERE id=?')
      .get(lead2.id) as { outreach_status: string };
    const beforeStage2 = currentStage(f.db, f.projectA.id, lead2.id);
    const interested = await bdaA.call(
      'patch',
      `/projects/${f.projectA.id}/leads/${lead2.id}/incoming/${msg2}`,
      { reply_category: 'INTERESTED' },
    );
    assert.equal(interested.status, 200, interested.text);
    assert.equal(interested.body.reply_category, 'INTERESTED');

    const afterLead2 = f.db
      .prepare('SELECT outreach_status FROM leads WHERE id=?')
      .get(lead2.id) as { outreach_status: string };
    assert.equal(afterLead2.outreach_status, beforeLead2.outreach_status);
    assert.equal(currentStage(f.db, f.projectA.id, lead2.id), beforeStage2);
    const msg2Row = f.db
      .prepare('SELECT handled_at FROM incoming_messages WHERE id=?')
      .get(msg2) as { handled_at: string | null };
    assert.equal(msg2Row.handled_at, null);

    // Audit recorded category and never the message text
    const audits = f.db
      .prepare("SELECT detail FROM audit_events WHERE action='mailbox.reply_classified'")
      .all() as Array<{ detail: string }>;
    assert.ok(audits.length >= 3);
    assert.ok(audits.some((a) => a.detail.includes('INTERESTED')));
    assert.ok(audits.every((a) => !a.detail.includes('Secret private reply body')));
  } finally {
    f.dispose();
  }
});

test('8. After a person sets a category, AI classify route does not overwrite it; an empty one it still fills', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('BDA AI', 'bda-ai', 'researcher', [f.projectA.id]);
    const lead = await f.addLead(f.projectA.id, 'AI Guard Co', {
      assignedTo: bda.id,
      stage: 'REPLIED',
    });

    const msgHuman = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      body: 'Actually we are interested, please call us.',
    });
    const msgEmpty = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      body: 'What are your lead times?',
    });

    // Person sets INTERESTED on msgHuman
    const patched = await bda.call(
      'patch',
      `/projects/${f.projectA.id}/leads/${lead.id}/incoming/${msgHuman}`,
      { reply_category: 'INTERESTED' },
    );
    assert.equal(patched.status, 200, patched.text);

    // AI analyze on msgHuman must NOT overwrite INTERESTED (stub returns QUESTION)
    const aiHuman = await bda.call(
      'post',
      `/projects/${f.projectA.id}/leads/${lead.id}/incoming/${msgHuman}/analyze`,
      {},
    );
    assert.equal(aiHuman.status, 200, aiHuman.text);
    assert.equal(aiHuman.body.reply_category, 'INTERESTED');

    // AI analyze on msgEmpty still fills QUESTION
    const aiEmpty = await bda.call(
      'post',
      `/projects/${f.projectA.id}/leads/${lead.id}/incoming/${msgEmpty}/analyze`,
      {},
    );
    assert.equal(aiEmpty.status, 200, aiEmpty.text);
    assert.equal(aiEmpty.body.reply_category, 'QUESTION');
  } finally {
    f.dispose();
  }
});

test('9. Interested then Give to Sales through 1.8: 201, stage Replied, cited message handled_at set, sequences stopped, second try 409, before Qualified 409 gate text', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('BDA Handoff', 'bda-handoff', 'researcher', [f.projectA.id]);
    await f.addMailbox(f.projectA.id, { from_email: 'ho@sender.example' });

    const lead = await f.addLead(f.projectA.id, 'Handoff Co', {
      assignedTo: bda.id,
      stage: 'CONTACTED',
      contactEmail: 'buyer@handoffco.example',
    });

    // Create an active funnel and enroll the lead so we can prove handoff stops its sequence
    const funnelRes = await f.admin('post', `/projects/${f.projectA.id}/funnels`, {
      name: 'Seq 1',
      steps: sampleSteps,
    });
    assert.equal(funnelRes.status, 201, funnelRes.text);
    const funnelId = funnelRes.body.id as number;
    const nowIso = new Date(f.getNowMs()).toISOString();
    f.db
      .prepare(
        `INSERT INTO funnel_enrollments
          (project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,status,next_step,next_send_at,created_by,created_at,updated_at)
         VALUES (?,?,?,?,1,1,?,'QUEUED',1,?,'Manager QA',?,?)`,
      )
      .run(
        f.projectA.id,
        funnelId,
        lead.id,
        lead.contact_email,
        f.adminId,
        f.getNowMs() + 86_400_000,
        nowIso,
        nowIso,
      );

    const msgId = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      fromEmail: lead.contact_email,
      body: 'Please arrange a call with your sales engineer.',
    });

    // Step 1: mark Interested
    const patchRes = await bda.call(
      'patch',
      `/projects/${f.projectA.id}/leads/${lead.id}/incoming/${msgId}`,
      { reply_category: 'INTERESTED' },
    );
    assert.equal(patchRes.status, 200, patchRes.text);

    // Step 2: Give to Sales via 1.8 citing the reply
    const handoffRes = await bda.call('post', `/projects/${f.projectA.id}/leads/${lead.id}/handoff`, {
      note: 'Wants a call with sales engineer.',
      from_stage: 'CONTACTED',
      from: { reply: msgId },
      to: null,
    });
    assert.equal(handoffRes.status, 201, handoffRes.text);

    // Stage moved to REPLIED
    assert.equal(currentStage(f.db, f.projectA.id, lead.id), 'REPLIED');

    // Cited message handled_at is set and leaves Waiting
    const msgRow = f.db
      .prepare('SELECT handled_at FROM incoming_messages WHERE id=?')
      .get(msgId) as { handled_at: string | null };
    assert.ok(msgRow.handled_at, 'Handoff should mark cited reply handled');
    const waiting = await bda.call('get', `/projects/${f.projectA.id}/inbox?filter=waiting`);
    assert.equal((waiting.body as InboxResponse).items.length, 0);

    // Sequences of the company stopped
    const enroll = f.db
      .prepare('SELECT status FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
      .get(f.projectA.id, lead.id) as { status: string };
    assert.notEqual(enroll.status, 'QUEUED');

    // Second try -> 409
    const second = await bda.call('post', `/projects/${f.projectA.id}/leads/${lead.id}/handoff`, {
      note: 'Second try',
      from_stage: 'REPLIED',
      from: { reply: msgId },
      to: null,
    });
    assert.equal(second.status, 409, second.text);

    // Before Qualified -> 409 with gate text
    const unqualified = await f.addLead(f.projectA.id, 'Unqualified Co', {
      assignedTo: bda.id,
      stage: 'ASSIGNED',
    });
    const unqMsg = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: unqualified.id,
    });
    const gated = await bda.call(
      'post',
      `/projects/${f.projectA.id}/leads/${unqualified.id}/handoff`,
      {
        note: 'Trying before qualifying',
        from_stage: 'ASSIGNED',
        from: { reply: unqMsg },
        to: null,
      },
    );
    assert.equal(gated.status, 409, gated.text);
    assert.equal(gated.body.error, 'Check and qualify this company first.');
  } finally {
    f.dispose();
  }
});

test('10. POST .../handled: owner 200, Manager 200, non-owner 403, Sales 403, wrong project 404, unmatched 404', async () => {
  const f = await createFixture();
  try {
    const bdaA = await f.createUser('BDA Hand A', 'bda-hand-a', 'researcher', [f.projectA.id]);
    const bdaB = await f.createUser('BDA Hand B', 'bda-hand-b', 'researcher', [f.projectA.id]);
    const sales = await f.createUser('Sales Hand', 'sales-hand', 'sales', [f.projectA.id]);

    const leadA = await f.addLead(f.projectA.id, 'Hand Co A', {
      assignedTo: bdaA.id,
      stage: 'REPLIED',
    });
    const leadB = await f.addLead(f.projectA.id, 'Hand Co B', {
      assignedTo: bdaB.id,
      stage: 'REPLIED',
    });
    const msgA = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: leadA.id,
    });
    const msgB = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: leadB.id,
    });
    const unmatched = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: null,
      leadId: null,
    });

    // Non-owner -> 403
    assert.equal(
      (await bdaB.call('post', `/projects/${f.projectA.id}/inbox/${msgA}/handled`, {})).status,
      403,
    );
    // Sales -> 403
    assert.equal(
      (await sales.call('post', `/projects/${f.projectA.id}/inbox/${msgA}/handled`, {})).status,
      403,
    );
    // Wrong project -> 404
    assert.equal(
      (await f.admin('post', `/projects/${f.projectB.id}/inbox/${msgA}/handled`, {})).status,
      404,
    );
    // Unmatched message -> 404
    assert.equal(
      (await f.admin('post', `/projects/${f.projectA.id}/inbox/${unmatched}/handled`, {})).status,
      404,
    );
    // Owner -> 200
    const okOwner = await bdaA.call('post', `/projects/${f.projectA.id}/inbox/${msgA}/handled`, {});
    assert.equal(okOwner.status, 200, okOwner.text);
    const rowA = f.db
      .prepare('SELECT handled_at FROM incoming_messages WHERE id=?')
      .get(msgA) as { handled_at: string | null };
    assert.ok(rowA.handled_at);

    // Manager -> 200 on BDA B's lead
    const okAdmin = await f.admin('post', `/projects/${f.projectA.id}/inbox/${msgB}/handled`, {});
    assert.equal(okAdmin.status, 200, okAdmin.text);
  } finally {
    f.dispose();
  }
});

test('11. Backfill: old messages and messages with later sent email are handled; 1-day-old unanswered stays waiting; running twice changes nothing', () => {
  const dir = tempDir('innovista-inbox-backfill-');
  const nowMs = Date.parse('2026-12-14T08:00:00Z');
  try {
    const { db } = openDatabase(dir);
    // Simulate pre-upgrade state by removing the one-time meta key
    db.prepare('DELETE FROM meta WHERE key=?').run(INCOMING_HANDLED_META_KEY);

    const projectId = Number(
      db
        .prepare("INSERT INTO projects (name,created_at,updated_at) VALUES ('Backfill Proj',?,?)")
        .run('2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z').lastInsertRowid,
    );
    const leadId = Number(
      db
        .prepare(
          "INSERT INTO leads (project_id,name,name_key,created_at,updated_at) VALUES (?,'Backfill Co','backfillco',?,?)",
        )
        .run(projectId, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z').lastInsertRowid,
    );

    const insertMsg = (uid: number, fromEmail: string, receivedAt: string) =>
      Number(
        db
          .prepare(
            `INSERT INTO incoming_messages
              (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,
               from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
             VALUES (?,'k','1',?,?, '[]',?,'Sender','desk@x.example','Re: Hi','Body',?,?,?,?)`,
          )
          .run(projectId, uid, `<bf-${uid}@x.example>`, fromEmail, receivedAt, projectId, leadId, receivedAt)
          .lastInsertRowid,
      );

    // 10 days old (older than 7 days) -> handled
    const oldAt = new Date(nowMs - 10 * 86_400_000).toISOString();
    const oldId = insertMsg(1, 'old@co.example', oldAt);

    // 2 days old, with a later SENT email to the same sender -> handled
    const answeredAt = new Date(nowMs - 2 * 86_400_000).toISOString();
    const answeredId = insertMsg(2, 'Answered@Co.Example', answeredAt);
    db.prepare(
      `INSERT INTO email_messages
        (project_id,lead_id,to_email,subject,body,status,created_by,created_at)
       VALUES (?,?,'answered@co.example','Re: Hi','Sure!','SENT','BDA',?)`,
    ).run(projectId, leadId, new Date(nowMs - 1 * 86_400_000).toISOString());

    // 1 day old, unanswered (only an earlier SENT email before it) -> stays waiting
    const freshAt = new Date(nowMs - 1 * 86_400_000).toISOString();
    const freshId = insertMsg(3, 'fresh@co.example', freshAt);
    db.prepare(
      `INSERT INTO email_messages
        (project_id,lead_id,to_email,subject,body,status,created_by,created_at)
       VALUES (?,?,'fresh@co.example','Initial','Intro','SENT','BDA',?)`,
    ).run(projectId, leadId, new Date(nowMs - 3 * 86_400_000).toISOString());

    const first = backfillIncomingHandled(db, nowMs);
    assert.equal(first, 2);

    const getHandled = (id: number) =>
      (
        db.prepare('SELECT handled_at FROM incoming_messages WHERE id=?').get(id) as {
          handled_at: string | null;
        }
      ).handled_at;

    assert.equal(getHandled(oldId), oldAt);
    assert.equal(getHandled(answeredId), answeredAt);
    assert.equal(getHandled(freshId), null);

    // Insert another old message after backfill already ran -> second run must do nothing
    const laterOldId = insertMsg(4, 'later@co.example', oldAt);
    const second = backfillIncomingHandled(db, nowMs);
    assert.equal(second, 0);
    assert.equal(getHandled(laterOldId), null);

    db.close();
  } finally {
    disposeDir(dir);
  }
});

test('12. The inbox list never contains a body field, an <img>, or raw HTML', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('BDA Html', 'bda-html', 'researcher', [f.projectA.id]);
    const lead = await f.addLead(f.projectA.id, 'HTML Co', {
      assignedTo: bda.id,
      stage: 'REPLIED',
    });

    const htmlBody =
      '<div class="mail"><p>Hello there!</p><img src="https://evil.example/track.gif" onerror="alert(1)"><script>alert(2)</script>' +
      'A'.repeat(400) +
      '</div>';
    f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      body: htmlBody,
    });

    const res = await bda.call('get', `/projects/${f.projectA.id}/inbox?filter=all`);
    assert.equal(res.status, 200, res.text);
    const item = (res.body as InboxResponse).items[0] as InboxItem & { body?: unknown };
    assert.equal('body' in item, false, 'List item must not include a body field');
    assert.ok(item.snippet.length <= 200);
    const serialized = JSON.stringify(res.body);
    assert.ok(!/<img\b/i.test(serialized), 'Must not contain <img>');
    assert.ok(!/<script\b/i.test(serialized), 'Must not contain <script>');
    assert.ok(!/<div\b/i.test(serialized), 'Must not contain HTML tags');
    assert.ok(item.snippet.includes('Hello there!'));
  } finally {
    f.dispose();
  }
});

test('13. Project-scope probe: a message id from another project answers 404 on every new route', async () => {
  const f = await createFixture();
  try {
    const bdaA = await f.createUser('BDA Probe', 'bda-probe', 'researcher', [f.projectA.id]);
    const leadA = await f.addLead(f.projectA.id, 'Probe A', {
      assignedTo: bdaA.id,
      stage: 'REPLIED',
    });
    const leadB = await f.addLead(f.projectB.id, 'Probe B', {
      stage: 'REPLIED',
    });
    const msgB = f.insertIncoming({
      mailboxProjectId: f.projectB.id,
      projectId: f.projectB.id,
      leadId: leadB.id,
    });

    // Probing msgB through projectA routes -> 404 for both BDA and Manager
    assert.equal(
      (
        await bdaA.call('patch', `/projects/${f.projectA.id}/leads/${leadA.id}/incoming/${msgB}`, {
          reply_category: 'INTERESTED',
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await f.admin('patch', `/projects/${f.projectA.id}/leads/${leadA.id}/incoming/${msgB}`, {
          reply_category: 'INTERESTED',
        })
      ).status,
      404,
    );
    assert.equal(
      (await bdaA.call('post', `/projects/${f.projectA.id}/inbox/${msgB}/handled`, {})).status,
      404,
    );
    assert.equal(
      (await f.admin('post', `/projects/${f.projectA.id}/inbox/${msgB}/handled`, {})).status,
      404,
    );

    // Probing projectB directly as bdaA (non-member) -> 404 on all three new routes
    assert.equal((await bdaA.call('get', `/projects/${f.projectB.id}/inbox`)).status, 404);
    assert.equal(
      (
        await bdaA.call('patch', `/projects/${f.projectB.id}/leads/${leadB.id}/incoming/${msgB}`, {
          reply_category: 'INTERESTED',
        })
      ).status,
      404,
    );
    assert.equal(
      (await bdaA.call('post', `/projects/${f.projectB.id}/inbox/${msgB}/handled`, {})).status,
      404,
    );

    // Project A's inbox never lists msgB
    const listA = await f.admin('get', `/projects/${f.projectA.id}/inbox?filter=all`);
    assert.equal(listA.status, 200, listA.text);
    assert.ok(!(listA.body as InboxResponse).items.some((i) => i.id === msgB));
  } finally {
    f.dispose();
  }
});

test('14. Archived company: inbox classify (non-UNSUBSCRIBE), handled and remove-block refuse 409 while UNSUBSCRIBE is honoured', async () => {
  const f = await createFixture();
  try {
    const bdaA = await f.createUser('BDA ArchA', 'bda-arch-a', 'researcher', [f.projectA.id]);
    const bdaB = await f.createUser('BDA ArchB', 'bda-arch-b', 'researcher', [f.projectA.id]);
    const lead = await f.addLead(f.projectA.id, 'Archived Reply Co', {
      assignedTo: bdaA.id,
      stage: 'REPLIED',
      contactEmail: 'archived-buyer@example.com',
    });
    const msgId = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      fromEmail: 'archived-buyer@example.com',
      body: 'Thanks for sending the brochure.',
    });
    const autoBlockMsgId = f.insertIncoming({
      mailboxProjectId: f.projectA.id,
      projectId: f.projectA.id,
      leadId: lead.id,
      fromEmail: 'archived-buyer@example.com',
      body: 'Please unsubscribe me.',
      replyCategory: 'UNSUBSCRIBE',
    });
    f.db
      .prepare(
        `INSERT INTO email_suppressions (recipient, reason, created_at, source, incoming_message_id)
         VALUES (?, ?, ?, 'auto_reply', ?)`,
      )
      .run('archived-buyer@example.com', 'Auto-suppressed.', new Date(f.getNowMs()).toISOString(), autoBlockMsgId);
    f.db
      .prepare("UPDATE leads SET outreach_status='UNSUBSCRIBED', archived_at=? WHERE project_id=? AND id=?")
      .run(new Date(f.getNowMs()).toISOString(), f.projectA.id, lead.id);

    // Non-unsubscribe classifications refuse 409 for Manager and owning BDA; non-owner BDA still gets 403.
    for (const category of ['INTERESTED', 'QUESTION', 'REFERRAL', 'NOT_NOW', 'NOT_INTERESTED', 'OUT_OF_OFFICE']) {
      for (const caller of [f.admin, bdaA.call]) {
        const res = await caller(
          'patch',
          `/projects/${f.projectA.id}/leads/${lead.id}/incoming/${msgId}`,
          { reply_category: category },
        );
        assert.equal(res.status, 409, `${category}: ${res.text}`);
        assert.equal(res.body.error, 'This company is archived.');
      }
    }
    const otherClassify = await bdaB.call(
      'patch',
      `/projects/${f.projectA.id}/leads/${lead.id}/incoming/${msgId}`,
      { reply_category: 'INTERESTED' },
    );
    assert.equal(otherClassify.status, 403, otherClassify.text);

    // Handled refuses 409 for Manager and owning BDA; non-owner BDA still gets 403.
    for (const caller of [f.admin, bdaA.call]) {
      const res = await caller('post', `/projects/${f.projectA.id}/inbox/${msgId}/handled`, {});
      assert.equal(res.status, 409, res.text);
      assert.equal(res.body.error, 'This company is archived.');
    }
    const otherHandled = await bdaB.call('post', `/projects/${f.projectA.id}/inbox/${msgId}/handled`, {});
    assert.equal(otherHandled.status, 403, otherHandled.text);

    const msgState = f.db
      .prepare('SELECT reply_category, handled_at FROM incoming_messages WHERE id=?')
      .get(msgId) as { reply_category: string; handled_at: string | null };
    assert.equal(msgState.reply_category, '');
    assert.equal(msgState.handled_at, null);

    // Remove-block refuses 409 and keeps suppression + UNSUBSCRIBED outreach_status intact.
    const removeBlock = await f.admin(
      'post',
      `/projects/${f.projectA.id}/leads/${lead.id}/incoming/${autoBlockMsgId}/remove-block`,
      {},
    );
    assert.equal(removeBlock.status, 409, removeBlock.text);
    assert.equal(removeBlock.body.error, 'This company is archived.');
    assert.ok(
      f.db
        .prepare("SELECT 1 FROM email_suppressions WHERE recipient='archived-buyer@example.com'")
        .get(),
    );
    assert.equal(
      (
        f.db
          .prepare('SELECT outreach_status FROM leads WHERE project_id=? AND id=?')
          .get(f.projectA.id, lead.id) as { outreach_status: string }
      ).outreach_status,
      'UNSUBSCRIBED',
    );

    // Opt-out classification is still honoured on an archived company.
    const unsub = await bdaA.call(
      'patch',
      `/projects/${f.projectA.id}/leads/${lead.id}/incoming/${msgId}`,
      { reply_category: 'UNSUBSCRIBE' },
    );
    assert.equal(unsub.status, 200, unsub.text);
    assert.equal(unsub.body.reply_category, 'UNSUBSCRIBE');
    assert.ok(unsub.body.handled_at);
  } finally {
    f.dispose();
  }
});
