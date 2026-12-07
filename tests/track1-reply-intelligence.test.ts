import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { detectReplyHeuristic } from '../server/reply-intelligence';
import type { ReadInbox, ReceivedMail } from '../server/imap';
import type { Funnel, FunnelStep } from '../shared/funnels';
import type { IncomingMessage } from '../shared/mailbox';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

test('detectReplyHeuristic detects OOO dates, clamps >30d, defaults +4 business days, and avoids human false positives', () => {
  const received = '2026-12-07T10:00:00.000Z'; // Monday

  // ISO return date
  const iso = detectReplyHeuristic(
    'Automatic reply: Hello Acme',
    'Thank you for your email. I am currently out of the office until 2026-12-16.',
    received,
  );
  assert.equal(iso.category, 'OUT_OF_OFFICE');
  assert.equal(iso.ooo_return_date, '2026-12-16');

  // Natural date ("back on Dec 15")
  const natural = detectReplyHeuristic(
    'Out of Office: Quick question',
    'I am away from the office and will be back on Dec 15 with limited access to email.',
    received,
  );
  assert.equal(natural.category, 'OUT_OF_OFFICE');
  assert.equal(natural.ooo_return_date, '2026-12-15');

  // Natural date with day first ("until 18 Dec 2026")
  const dayFirst = detectReplyHeuristic(
    'Auto-Reply: Intro',
    'I am on annual leave until 18 Dec 2026.',
    received,
  );
  assert.equal(dayFirst.category, 'OUT_OF_OFFICE');
  assert.equal(dayFirst.ooo_return_date, '2026-12-18');

  // Clamped > 30 days -> max +30 days (2027-01-06)
  const clamped = detectReplyHeuristic(
    'Out of Office',
    'I am on extended leave and will return on 2027-03-15.',
    received,
  );
  assert.equal(clamped.category, 'OUT_OF_OFFICE');
  assert.equal(clamped.ooo_return_date, '2027-01-06');

  // Missing date -> default +4 business days from Monday Dec 7 = Friday Dec 11
  const noDate = detectReplyHeuristic(
    'Automatic reply: Project inquiry',
    'I am currently out of office with limited access to email.',
    received,
  );
  assert.equal(noDate.category, 'OUT_OF_OFFICE');
  assert.equal(noDate.ooo_return_date, '2026-12-11');

  // Missing date starting Thursday Dec 10 -> +4 business days = Wednesday Dec 16 (skips Sat/Sun)
  const noDateThu = detectReplyHeuristic(
    'Abwesenheitsnotiz: Anfrage',
    'Ich bin derzeit nicht im Büro.',
    '2026-12-10T10:00:00.000Z',
  );
  assert.equal(noDateThu.category, 'OUT_OF_OFFICE');
  assert.equal(noDateThu.ooo_return_date, '2026-12-16');

  // Human reply mentioning past OOO must NOT false-positive
  const humanPast = detectReplyHeuristic(
    'Re: Quick question',
    'Hi, sorry for the delay — I was out of office last week, happy to meet Thursday at 2pm.',
    received,
  );
  assert.equal(humanPast.category, '');
  assert.equal(humanPast.ooo_return_date, null);

  const humanPast2 = detectReplyHeuristic(
    'Re: Following up',
    'I was out last week, let us talk tomorrow morning.',
    received,
  );
  assert.equal(humanPast2.category, '');
  assert.equal(humanPast2.ooo_return_date, null);

  // Explicit unsubscribe detection
  const unsub = detectReplyHeuristic(
    'Re: Quick question',
    'Please remove me from your list and stop emailing us.',
    received,
  );
  assert.equal(unsub.category, 'UNSUBSCRIBE');
  assert.equal(unsub.ooo_return_date, null);
});

async function mailboxFixture(options?: {
  inbox?: ReceivedMail[];
  onGenerate?: (system: string, input: unknown) => unknown;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track1-reply-'));
  const sentMessages: Array<{ to: string; messageId?: string; subject: string }> = [];
  const generateCalls: Array<{ system: string; input: unknown }> = [];
  let inboxQueue: ReceivedMail[] = options?.inbox ? [...options.inbox] : [];

  const readInbox: ReadInbox = async () => {
    const batch = inboxQueue;
    inboxQueue = [];
    const lastUid = batch.reduce((m, item) => Math.max(m, item.uid), 0);
    return { uid_validity: 'uv-1', last_uid: lastUid || 1, messages: batch };
  };

  const instance = createApp({
    dataDir: dir,
    origin: 'https://research.example.com',
    readInbox,
    sendMail: async (_config, message) => {
      message.beforeSend?.();
      sentMessages.push({
        to: message.to,
        messageId: message.messageId,
        subject: message.subject,
      });
    },
    generate: async (_config, system, input) => {
      generateCalls.push({ system, input });
      if (options?.onGenerate) {
        const custom = options.onGenerate(system, input);
        if (custom !== undefined) return custom;
      }
      const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
      if (!snapshot) return {};
      return {
        decision: 'QUALIFIED',
        score: 95,
        confidence: 92,
        summary: 'Verified industrial manufacturer.',
        opportunity: { summary: 'Strong fit for industrial automation.', source_ids: ['E2'] },
        criteria: snapshot.rubric.criteria.map((criterion) => ({
          criterion,
          outcome: 'MATCH',
          evidence: 'Website confirms industrial manufacturing.',
          source_ids: ['E2'],
        })),
        exclusions: [],
        outreach: {
          why_qualified: 'Manufactures precision industrial equipment.',
          call_script: 'Quick intro call.',
          contact_name: 'Tariq Ali',
          contact_role: 'Operations Director',
        },
        gaps: [],
        next_steps: ['Schedule discovery call.'],
      };
    },
    fetchWebsite: async (url) => ({
      url,
      content: 'Industrial precision equipment manufacturer.',
      truncated: false,
    }),
  });

  const agent = request.agent(instance.app);
  const host = 'research.example.com';
  let csrf = '';
  const req = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
    const call = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? call : call.send(body);
  };
  const setup = await req('post', '/auth/setup', {
    name: 'Admin User',
    username: 'admin-reply',
    password: 'Disposable-reply-password-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  csrf = setup.body.csrf_token;

  async function createTrainedProject(name: string) {
    const pRes = await req('post', '/projects', {
      name,
      description: 'Industrial automation advisory.',
      website: 'https://advisory.example.com',
    });
    assert.equal(pRes.status, 201, pRes.text);
    const p = pRes.body as Project;
    const note = await req('post', `/projects/${p.id}/sources`, {
      revision: p.revision,
      title: 'Brief',
      content: 'Target industrial precision equipment manufacturers with in-house engineering teams.',
    });
    assert.equal(note.status, 201, note.text);
    const p2 = (await req('get', `/projects/${p.id}`)).body.project as Project;
    const site = await req('post', `/projects/${p.id}/sources/website`, {
      revision: p2.revision,
      url: 'https://advisory.example.com',
    });
    assert.equal(site.status, 201, site.text);
    const p3 = (await req('get', `/projects/${p.id}`)).body.project as Project;
    const rub = await req('put', `/projects/${p.id}/training/rubric`, {
      revision: p3.revision,
      rubric: {
        summary: 'Find industrial manufacturers.',
        criteria: ['Manufactures industrial equipment'],
        exclusions: [],
        questions: [],
      },
    });
    assert.equal(rub.status, 200, rub.text);
    const pub = await req('post', `/projects/${p.id}/training/publish`, {
      revision: rub.body.revision,
    });
    assert.equal(pub.status, 200, pub.text);

    const smtp = await req('put', `/projects/${p.id}/mailbox/email`, {
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: 'outreach@advisory.example.com',
      password: 'fake-smtp-password',
      from_name: 'Advisory Team',
      from_email: 'outreach@advisory.example.com',
      copy_to: 'copy@advisory.example.com',
      signature: 'Advisory Team',
      booking_link: 'https://cal.com/advisory/intro',
    });
    assert.equal(smtp.status, 200, smtp.text);

    const imap = await req('put', `/projects/${p.id}/mailbox/settings`, {
      revision: 0,
      host: '8.8.8.8',
      username: 'outreach@advisory.example.com',
      folder: 'INBOX',
      password: 'fake-imap-password',
      enabled: true,
    });
    assert.equal(imap.status, 200, imap.text);
    return pub.body as Project;
  }

  const project = await createTrainedProject('Automation Outreach');

  return {
    instance,
    req,
    host,
    project,
    sentMessages,
    generateCalls,
    createTrainedProject,
    pushInbox(mail: ReceivedMail) {
      inboxQueue.push(mail);
    },
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('IMAP OOO reply snoozes QUEUED enrollment and keeps outreach_status CONTACTED, while human reply stops funnel', async () => {
  const f = await mailboxFixture();
  try {
    const steps: FunnelStep[] = [
      {
        delay_days: 0,
        subject: 'Intro {{company}}',
        body: 'Hello, we would like to introduce our industrial automation services to {{company}}.',
      },
      {
        delay_days: 2,
        subject: 'Follow-up {{company}}',
        body: 'Following up briefly on our earlier introduction regarding industrial automation.',
      },
    ];
    const funnelRes = await f.req('post', `/projects/${f.project.id}/funnels`, {
      name: 'Outreach sequence',
      audience: 'Qualified leads',
      stop_on_reply: true,
      skip_weekends: true,
      steps,
    });
    assert.equal(funnelRes.status, 201, funnelRes.text);
    const funnel = funnelRes.body as Funnel;
    const active = await f.req('patch', `/projects/${f.project.id}/funnels/${funnel.id}`, {
      status: 'ACTIVE',
      revision: funnel.revision,
    });
    assert.equal(active.status, 200, active.text);

    // Lead 1: will send OOO auto-reply
    const l1Res = await f.req('post', `/projects/${f.project.id}/leads`, {
      name: 'Alpha Valves',
      website: 'https://alpha-valves.example',
      country: 'UK',
      contact_name: 'Tariq Ali',
      contact_email: 'tariq@alpha-valves.example',
    });
    assert.equal(l1Res.status, 201, l1Res.text);
    const lead1Id = l1Res.body.id as number;
    await f.req('post', `/projects/${f.project.id}/leads/${lead1Id}/qualify`, {});

    // Lead 2: will send a real human reply mentioning "I was out last week"
    const l2Res = await f.req('post', `/projects/${f.project.id}/leads`, {
      name: 'Beta Pumps',
      website: 'https://beta-pumps.example',
      country: 'UK',
      contact_name: 'Sara Noor',
      contact_email: 'sara@beta-pumps.example',
    });
    assert.equal(l2Res.status, 201, l2Res.text);
    const lead2Id = l2Res.body.id as number;
    await f.req('post', `/projects/${f.project.id}/leads/${lead2Id}/qualify`, {});

    const enrolled = await f.req('post', `/projects/${f.project.id}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead1Id, lead2Id],
    });
    assert.equal(enrolled.status, 201, enrolled.text);

    // Deliver step 0 for both leads
    const t0 = Date.now() + 1000;
    await f.instance.funnels.tick(t0);
    await f.instance.funnels.tick(t0 + 61_000);
    assert.equal(f.sentMessages.length, 2);

    const msg1 = f.sentMessages.find((m) => m.to === 'tariq@alpha-valves.example')!;
    const msg2 = f.sentMessages.find((m) => m.to === 'sara@beta-pumps.example')!;
    assert.ok(msg1.messageId && msg2.messageId);

    // Capture Lead 1's queued next_send_at before OOO reply
    const beforeRow = f.instance.db
      .prepare('SELECT status,next_send_at,reason FROM funnel_enrollments WHERE lead_id=?')
      .get(lead1Id) as { status: string; next_send_at: number; reason: string };
    assert.equal(beforeRow.status, 'QUEUED');

    // Choose an OOO return date 10 days in the future (ensure weekday)
    const nowIso = new Date(Date.now() + 5000).toISOString();
    const targetReturn = new Date(Date.now() + 10 * 86_400_000);
    while (targetReturn.getUTCDay() === 0 || targetReturn.getUTCDay() === 6) {
      targetReturn.setUTCDate(targetReturn.getUTCDate() + 1);
    }
    const returnIsoDay = targetReturn.toISOString().slice(0, 10);

    f.pushInbox({
      uid: 101,
      message_id: '<ooo-1@alpha-valves.example>',
      references: [msg1.messageId],
      from_email: 'tariq@alpha-valves.example',
      from_name: 'Tariq Ali',
      to_email: 'outreach@advisory.example.com',
      subject: 'Automatic reply: Intro Alpha Valves',
      body: `Thank you for your email. I am currently out of the office until ${returnIsoDay}.`,
      received_at: nowIso,
      attachment_count: 0,
      notice: '',
    });
    f.pushInbox({
      uid: 102,
      message_id: '<human-2@beta-pumps.example>',
      references: [msg2.messageId],
      from_email: 'sara@beta-pumps.example',
      from_name: 'Sara Noor',
      to_email: 'outreach@advisory.example.com',
      subject: 'Re: Intro Beta Pumps',
      body: 'Hi, I was out last week — happy to talk about automation on Thursday.',
      received_at: nowIso,
      attachment_count: 0,
      notice: '',
    });

    const synced = await f.req('post', `/projects/${f.project.id}/mailbox/sync`, {});
    assert.equal(synced.status, 200, synced.text);
    assert.equal(synced.body.received, 2);

    // Lead 1: OOO snoozed! Still QUEUED, next_send_at moved forward, outreach_status still CONTACTED
    const afterOoo = f.instance.db
      .prepare('SELECT status,next_send_at,reason FROM funnel_enrollments WHERE lead_id=?')
      .get(lead1Id) as { status: string; next_send_at: number; reason: string };
    assert.equal(afterOoo.status, 'QUEUED');
    assert.ok(afterOoo.next_send_at > beforeRow.next_send_at, 'Expected next_send_at to be snoozed forward');
    assert.match(afterOoo.reason, new RegExp(returnIsoDay));

    const lead1After = (await f.req('get', `/projects/${f.project.id}/leads/${lead1Id}`)).body as Lead;
    assert.equal(lead1After.outreach_status, 'CONTACTED');

    const incoming1 = (await f.req('get', `/projects/${f.project.id}/leads/${lead1Id}/incoming`))
      .body as IncomingMessage[];
    assert.equal(incoming1.length, 1);
    assert.equal(incoming1[0].reply_category, 'OUT_OF_OFFICE');
    assert.equal(incoming1[0].ooo_return_date, returnIsoDay);

    // Lead 2: Human reply mentioning "I was out last week" MUST stop funnel and mark REPLIED
    const afterHuman = f.instance.db
      .prepare('SELECT status,stop_cause FROM funnel_enrollments WHERE lead_id=?')
      .get(lead2Id) as { status: string; stop_cause: string };
    assert.equal(afterHuman.status, 'REPLIED');
    assert.equal(afterHuman.stop_cause, 'REPLIED');

    const lead2After = (await f.req('get', `/projects/${f.project.id}/leads/${lead2Id}`)).body as Lead;
    assert.equal(lead2After.outreach_status, 'REPLIED');

    const incoming2 = (await f.req('get', `/projects/${f.project.id}/leads/${lead2Id}/incoming`))
      .body as IncomingMessage[];
    assert.equal(incoming2.length, 1);
    assert.equal(incoming2[0].reply_category, '');
  } finally {
    f.dispose();
  }
});
