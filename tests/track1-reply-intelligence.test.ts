import { confirmAddress, approveSteps } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { classifyReplyWithAi, detectReplyHeuristic, replyBodyForAi } from '../server/reply-intelligence';
import type { ReadInbox, ReceivedMail } from '../server/imap';
import type { Funnel, FunnelStep } from '../shared/funnels';
import type { IncomingMessage } from '../shared/mailbox';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

test('delta: keep requests after thanks but omit a trailing signature', () => {
  for (const text of [
    'Thanks, can you send pricing?',
    'Thank you! We need a quote.',
    'Thanks,\nPlease send pricing',
    'Thanks,\nCan we meet?',
    'Thanks,\nPricing details please',
  ]) {
    assert.equal(replyBodyForAi(text + '\nRegards,\nJane Smith\nCEO'), text);
  }
  assert.equal(replyBodyForAi('Send pricing\nThanks, Jane Smith\nDirector'), 'Send pricing');
});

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

  // Polite human replies starting with "Thank you for your email" must NOT false-positive
  const politePast = detectReplyHeuristic(
    'Re: Quick question',
    'Thank you for your email. I was out of office last week, happy to talk Thursday.',
    received,
  );
  assert.equal(politePast.category, '');
  assert.equal(politePast.ooo_return_date, null);

  const politeAway = detectReplyHeuristic(
    'Re: Quick question',
    "Thank you for your email. Let's get started right away!",
    received,
  );
  assert.equal(politeAway.category, '');
  assert.equal(politeAway.ooo_return_date, null);

  // Explicit future-tense OOO still detected
  const futureOoo = detectReplyHeuristic(
    'Re: Intro',
    "I'll be out of the office until 2026-12-18.",
    received,
  );
  assert.equal(futureOoo.category, 'OUT_OF_OFFICE');
  assert.equal(futureOoo.ooo_return_date, '2026-12-18');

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
    confirmAddress(f.instance.db,f.project.id,lead1Id);
    assert.equal(
      (
        await f.req('post', `/projects/${f.project.id}/leads/decision`, {
          ids: [lead1Id],
          decision: 'QUALIFIED',
        })
      ).status,
      200,
    );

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
    confirmAddress(f.instance.db,f.project.id,lead2Id);
    assert.equal(
      (
        await f.req('post', `/projects/${f.project.id}/leads/decision`, {
          ids: [lead2Id],
          decision: 'QUALIFIED',
        })
      ).status,
      200,
    );

    const enrolled = await f.req('post', `/projects/${f.project.id}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead1Id, lead2Id],
    });
    assert.equal(enrolled.status, 201, enrolled.text);

    await approveSteps(f.instance.db, f.req);
    // Deliver step 0 for both leads (use MAX(next_send_at) so test is weekend-safe)
    const maxNext = (
      f.instance.db
        .prepare('SELECT MAX(next_send_at) AS t FROM funnel_enrollments WHERE funnel_id=?')
        .get(funnel.id) as { t: number }
    ).t;
    const t0 = Math.max(Date.now() + 1000, maxNext);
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

    // OOO must NOT inflate funnel replied counts (only Lead 2's human reply counts)
    const funnelList = (await f.req('get', `/projects/${f.project.id}/funnels`)).body
      .funnels as Funnel[];
    const thisFunnel = funnelList.find((item) => item.id === funnel.id)!;
    assert.equal(thisFunnel.counts?.replied, 1);
  } finally {
    f.dispose();
  }
});

test('POST .../incoming/:messageId/analyze and /suggest-reply persist intent, ground draft in booking_link without PII, and return 404 across projects/leads', async () => {
  const f = await mailboxFixture({
    onGenerate: (system, input) => {
      if (/classify inbound B2B/i.test(system)) {
        return {
          category: 'INTERESTED',
          summary: 'Operations Director wants to review automation scope next week.',
          ooo_return_date: null,
        };
      }
      if (/draft concise, natural plain-text replies/i.test(system)) {
        const payload = input as { booking_link?: string };
        return {
          reply: `Thanks for getting back to us! Happy to walk through the scope — feel free to grab a slot here: ${payload.booking_link || ''}`,
          notes: 'Answered interest directly and offered the project booking link.',
        };
      }
      return undefined;
    },
  });
  try {
    // Create 2 leads in project 1
    const l1 = (
      await f.req('post', `/projects/${f.project.id}/leads`, {
        name: 'Gamma Robotics',
        website: 'https://gamma-robotics.example',
        country: 'Germany',
        city: 'Munich',
        industry: 'Robotics',
        contact_name: 'Lukas Weber',
        contact_role: 'Operations Director',
        contact_email: 'lukas-private@gamma-robotics.example',
        contact_phone: '+491701112233',
      })
    ).body as Lead;
    await f.req('post', `/projects/${f.project.id}/leads/${l1.id}/qualify`, {});
    confirmAddress(f.instance.db,f.project.id,l1.id);
    assert.equal(
      (
        await f.req('post', `/projects/${f.project.id}/leads/decision`, {
          ids: [l1.id],
          decision: 'QUALIFIED',
        })
      ).status,
      200,
    );

    const l2 = (
      await f.req('post', `/projects/${f.project.id}/leads`, {
        name: 'Delta Motors',
        website: 'https://delta-motors.example',
        contact_email: 'info@delta-motors.example',
      })
    ).body as Lead;

    // Create a second project
    const otherProject = await f.createTrainedProject('Other Project');
    const otherLead = (
      await f.req('post', `/projects/${otherProject.id}/leads`, {
        name: 'Other Co',
        website: 'https://other-co.example',
        contact_email: 'ceo@other-co.example',
      })
    ).body as Lead;

    // Send an email to l1 and receive a warm reply
    const sent = await f.req('post', `/projects/${f.project.id}/leads/${l1.id}/email`, {
      to: 'lukas-private@gamma-robotics.example',
      subject: 'Automation intro for Gamma Robotics',
      body: 'Hello Lukas, we would love to share how we help precision industrial manufacturers.',
    });
    assert.equal(sent.status, 201, sent.text);
    const outMsgId = f.sentMessages[0].messageId!;

    f.pushInbox({
      uid: 201,
      message_id: '<warm-reply@gamma-robotics.example>',
      references: [outMsgId],
      from_email: 'lukas-private@gamma-robotics.example',
      from_name: 'Alex Wagner',
      to_email: 'outreach@advisory.example.com',
      subject: 'Re: Automation intro for Gamma Robotics',
      body: 'Sounds relevant — could we review our assembly line scope after 2026-12-15? Ask Lukas Weber or Alex Wagner. Call 030/123 456. https://example.org/?to=hidden%40secret.org\n\nBest,\nSignatureMarker\nLukas Weber\nlukas.direct@gamma-robotics.example\n+49 170 555 8899',
      received_at: new Date(Date.now() + 5000).toISOString(),
      attachment_count: 0,
      notice: '',
    });
    const syncRes = await f.req('post', `/projects/${f.project.id}/mailbox/sync`, {});
    assert.equal(syncRes.status, 200, syncRes.text);

    const replies = (await f.req('get', `/projects/${f.project.id}/leads/${l1.id}/incoming`))
      .body as IncomingMessage[];
    assert.equal(replies.length, 1);
    const msgId = replies[0].id;

    // 1. Analyze reply
    f.generateCalls.length = 0;
    const analyzed = await f.req(
      'post',
      `/projects/${f.project.id}/leads/${l1.id}/incoming/${msgId}/analyze`,
      {},
    );
    assert.equal(analyzed.status, 200, analyzed.text);
    assert.equal(analyzed.body.reply_category, 'INTERESTED');
    assert.match(analyzed.body.reply_summary, /Operations Director/);
    assert.equal(analyzed.body.ooo_return_date, null);

    // Persisted on GET .../incoming
    const reloaded = (await f.req('get', `/projects/${f.project.id}/leads/${l1.id}/incoming`))
      .body as IncomingMessage[];
    assert.equal(reloaded[0].reply_category, 'INTERESTED');
    assert.match(reloaded[0].reply_summary || '', /Operations Director/);

    // Verify no contact_email, contact_phone, or inline signature PII sent to analyze AI (date kept)
    const analyzeJson = JSON.stringify(f.generateCalls[0].input);
    assert.match(analyzeJson, /2026-12-15/);
    assert.doesNotMatch(analyzeJson, /lukas-private@gamma-robotics\.example/);
    assert.doesNotMatch(analyzeJson, /lukas\.direct@gamma-robotics\.example/);
    assert.doesNotMatch(analyzeJson, /\+491701112233/);
    assert.doesNotMatch(analyzeJson, /170 555 8899/);

    // 2. Suggest reply
    f.generateCalls.length = 0;
    const sentBefore = f.sentMessages.length;
    const suggested = await f.req(
      'post',
      `/projects/${f.project.id}/leads/${l1.id}/incoming/${msgId}/suggest-reply`,
      {},
    );
    assert.equal(suggested.status, 200, suggested.text);
    assert.match(suggested.body.reply, /https:\/\/cal\.com\/advisory\/intro/);
    assert.ok(suggested.body.notes.length > 0);
    // Must NEVER auto-send
    assert.equal(f.sentMessages.length, sentBefore);

    // Verify no contact_email, contact_phone, or inline signature PII sent to suggest-reply AI
    const suggestJson = JSON.stringify(f.generateCalls[0].input);
    assert.match(suggestJson, /https:\/\/cal\.com\/advisory\/intro/);
    assert.match(suggestJson, /Gamma Robotics/);
    assert.match(suggestJson, /2026-12-15/);
    assert.doesNotMatch(suggestJson, /lukas-private@gamma-robotics\.example/);
    assert.doesNotMatch(suggestJson, /lukas\.direct@gamma-robotics\.example/);
    assert.doesNotMatch(suggestJson, /\+491701112233/);
    assert.doesNotMatch(suggestJson, /170 555 8899/);

    for (const wire of [suggestJson, analyzeJson])
      assert.doesNotMatch(wire, /Lukas|Weber|Alex|Wagner|030|123 456|hidden|secret.org|SignatureMarker/i);

    // 3. Cross-lead messageId returns 404
    const crossLeadAnalyze = await f.req(
      'post',
      `/projects/${f.project.id}/leads/${l2.id}/incoming/${msgId}/analyze`,
      {},
    );
    assert.equal(crossLeadAnalyze.status, 404, crossLeadAnalyze.text);
    const crossLeadSuggest = await f.req(
      'post',
      `/projects/${f.project.id}/leads/${l2.id}/incoming/${msgId}/suggest-reply`,
      {},
    );
    assert.equal(crossLeadSuggest.status, 404, crossLeadSuggest.text);

    // 4. Cross-project messageId returns 404
    const crossProjAnalyze = await f.req(
      'post',
      `/projects/${otherProject.id}/leads/${otherLead.id}/incoming/${msgId}/analyze`,
      {},
    );
    assert.equal(crossProjAnalyze.status, 404, crossProjAnalyze.text);
    const crossProjSuggest = await f.req(
      'post',
      `/projects/${otherProject.id}/leads/${otherLead.id}/incoming/${msgId}/suggest-reply`,
      {},
    );
    assert.equal(crossProjSuggest.status, 404, crossProjSuggest.text);

    // 5. Unassigned researcher returns 404
    const outsider = await f.req('post', '/users', {
      name: 'Unassigned User',
      username: 'outsider-reply',
      password: 'Outsider-reply-password-2026',
      role: 'researcher',
    });
    assert.equal(outsider.status, 201, outsider.text);
    const oAgent = request.agent(f.instance.app);
    const login = await oAgent
      .post('/api/auth/login')
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'outsider-reply', password: 'Outsider-reply-password-2026' });
    assert.equal(login.status, 200, login.text);
    const oAnalyze = await oAgent
      .post(`/api/projects/${f.project.id}/leads/${l1.id}/incoming/${msgId}/analyze`)
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', login.body.csrf_token)
      .send({});
    assert.equal(oAnalyze.status, 404, oAnalyze.text);
  } finally {
    f.dispose();
  }
});

test('classifyReplyWithAi rejects impossible calendar dates like 2026-02-31 to null', async () => {
  const result = await classifyReplyWithAi(
    {
      aiConfig: {
        provider: 'openai_compatible',
        preset: 'openai',
        base_url: '',
        api_key: '',
        model: 'mock',
        source: 'test',
      },
      generate: async () => ({
        category: 'OUT_OF_OFFICE',
        summary: 'Recipient is out of office.',
        ooo_return_date: '2026-02-31',
      }),
    },
    {
      subject: 'Out of office',
      body: 'Away until Feb 31',
      received_at: '2026-02-10T10:00:00.000Z',
      company: 'Acme',
      project_name: 'Test',
    },
  );
  assert.equal(result.category, 'OUT_OF_OFFICE');
  assert.equal(result.ooo_return_date, null);
});
