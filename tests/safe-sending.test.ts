import { confirmAddress, previewMessage } from './send-gate-fixture';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createApp } from '../server/app';
import { openDatabase } from '../server/database';
import type { Send } from '../server/email';
import { checkBlocks, renderBlocks } from '../server/email-blocks';
import { checkHtml, renderHtmlEmail } from '../server/email-html';
import { assertExportCoverage } from '../server/workspace-export';
import {
  findPlaceholders,
  firstEmailProblems,
  placeholderProblems,
  unfilledPlaceholders,
} from '../shared/first-email-guards';
import * as mergeFieldModule from '../shared/merge-fields';
import type { Enrollment, Funnel, FunnelStep } from '../shared/funnels';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

const ORIGIN = 'https://safe-sending.example.com';
const HOST = 'safe-sending.example.com';

async function createFixture(options?: {
  clock?: () => number;
  onGenerate?: (system: string, input: unknown) => unknown;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-safe-sending-'));
  const sent: Parameters<Send>[1][] = [];
  const generateCalls: Array<{ system: string; input: unknown }> = [];
  const instance = createApp({
    dataDir: dir,
    origin: ORIGIN,
    runJobs: false,
    clock: options?.clock,
    readInbox: async () => ({ uid_validity: '1', last_uid: 0, messages: [] }),
    sendMail: async (_config, message) => {
      message.beforeSend?.();
      sent.push(message);
    },
    generate: async (_config, system, input) => {
      generateCalls.push({ system, input });
      const custom = options?.onGenerate?.(system, input);
      if (custom !== undefined) return custom;
      if (system.includes('candidate official website domains')) return { domains: [] };
      if (system.includes('extract company facts')) return { fields: [], notes: [] };
      const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
      if (!snapshot) return {};
      return {
        decision: 'QUALIFIED',
        score: 92,
        confidence: 92,
        summary: 'Manufactures industrial valves in Europe.',
        criteria: snapshot.rubric.criteria.map((criterion) => ({
          criterion,
          outcome: 'MATCH',
          evidence: 'Confirmed on website.',
          source_ids: ['E2'],
        })),
        exclusions: snapshot.rubric.exclusions.map((criterion) => ({
          criterion,
          outcome: 'NO_MATCH',
          evidence: 'Not excluded.',
          source_ids: ['E2'],
        })),
        gaps: [],
        next_steps: [],
        outreach: {
          contact_name: '',
          contact_role: '',
          contact_source_ids: [],
          why_qualified: 'Manufactures industrial valves in Europe.',
          call_script: 'Ask about their industrial valve engineering team.',
        },
      };
    },
    fetchWebsite: async (url) => ({
      url,
      content: 'Industrial valve manufacturer with engineering team in Europe.',
      truncated: false,
    }),
  });

  const adminAgent = request.agent(instance.app);
  let adminCsrf = '';
  const makeCaller =
    (agent: ReturnType<typeof request.agent>, getCsrf: () => string) =>
    (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const call = agent[method]('/api' + url)
        .set('Host', HOST)
        .set('Origin', ORIGIN)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', getCsrf());
      return body === undefined ? call : call.send(body);
    };
  const admin = makeCaller(adminAgent, () => adminCsrf);

  const setup = await admin('post', '/auth/setup', {
    name: 'Safe Sending Admin',
    username: 'safe-admin',
    password: 'Disposable-safe-sending-2026!',
  });
  assert.equal(setup.status, 201, setup.text);
  adminCsrf = setup.body.csrf_token;

  const created = (
    await admin('post', '/projects', {
      name: 'Valve Outreach QA',
      website: 'https://example.org',
    })
  ).body as Project;

  assert.equal(
    (
      await admin('post', `/projects/${created.id}/sources`, {
        revision: created.revision,
        title: 'Brief',
        content: 'Find industrial valve manufacturers with engineering teams in Europe.',
      })
    ).status,
    201,
  );
  const afterNote = (await admin('get', `/projects/${created.id}`)).body.project as Project;
  assert.equal(
    (
      await admin('post', `/projects/${created.id}/sources/website`, {
        revision: afterNote.revision,
        url: 'https://example.org',
      })
    ).status,
    201,
  );
  const afterSource = (await admin('get', `/projects/${created.id}`)).body.project as Project;
  const rubricRes = await admin('put', `/projects/${created.id}/training/rubric`, {
    revision: afterSource.revision,
    rubric: {
      summary: 'Industrial valve manufacturers.',
      criteria: ['Manufactures industrial valves'],
      exclusions: ['Consumer retail only'],
      questions: [],
    },
  });
  assert.equal(rubricRes.status, 200, rubricRes.text);
  const published = await admin('post', `/projects/${created.id}/training/publish`, {
    revision: rubricRes.body.revision,
  });
  assert.equal(published.status, 200, published.text);
  const project = published.body as Project;
  const base = `/projects/${project.id}`;

  const mailSaved = await admin('put', `${base}/mailbox/email`, {
    host: '8.8.8.8',
    port: 587,
    username: 'outreach@valves-qa.example',
    password: 'fake-mail-password',
    from_email: 'outreach@valves-qa.example',
    from_name: 'Outreach Team',
    copy_to: 'copy@valves-qa.example',
    signature: 'Outreach Team',
    booking_link: 'https://cal.example/outreach/intro',
  });
  assert.equal(mailSaved.status, 200, mailSaved.text);

  let seq = 0;
  return {
    ...instance,
    dir,
    admin,
    makeCaller,
    sent,
    generateCalls,
    project,
    base,
    async addBda(username = 'bda-one') {
      const u = await admin('post', '/users', {
        name: 'BDA Member',
        username,
        password: 'Disposable-safe-sending-2026!',
        role: 'researcher',
      });
      assert.equal(u.status, 201, u.text);
      await admin('put', `/users/${u.body.id}/projects`, { project_ids: [project.id] }).expect(200);
      const agent = request.agent(instance.app);
      let csrf = '';
      const call = makeCaller(agent, () => csrf);
      const login = await call('post', '/auth/login', {
        username,
        password: 'Disposable-safe-sending-2026!',
      });
      assert.equal(login.status, 200, login.text);
      csrf = login.body.csrf_token;
      return { id: u.body.id as number, call };
    },
    async addQualifiedLead(extra: Record<string, unknown> = {}) {
      seq++;
      const added = await admin('post', `${base}/leads`, {
        name: `Kestrel Valve Works ${seq}`,
        website: `https://kestrelvalves${seq}.example`,
        country: 'Germany',
        city: 'Munich',
        industry: 'Industrial Valves',
        contact_name: 'Clara Becker',
        contact_role: 'Engineering Director',
        contact_email: `clara${seq}@kestrelvalves${seq}.example`,
        ...extra,
      });
      assert.equal(added.status, 201, added.text);
      confirmAddress(instance.db, project.id, added.body.id);
      const q = await admin('post', `${base}/leads/${added.body.id}/qualify`, {});
      assert.equal(q.status, 200, q.text);
      const dec = await admin('post', `${base}/leads/decision`, {
        ids: [added.body.id],
        decision: 'QUALIFIED',
      });
      assert.equal(dec.status, 200, dec.text);
      return (await admin('get', `${base}/leads/${added.body.id}`)).body as Lead;
    },
    dispose() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// --- Point 1: Unfilled text detection & every send path ---

test('Point 1a: unfilledPlaceholders catches long bracket choices up to 120 chars and stray/half-deleted merge braces while keeping legitimate syntax', () => {
  // Choices in brackets > 40 chars up to 120 chars, [industry], [specific observation, e.g., ...]
  assert.deepEqual(
    unfilledPlaceholders(
      'We help with [customer support / lead qualification / internal ops] for teams.',
    ),
    ['[customer support / lead qualification / internal ops]'],
  );
  assert.deepEqual(unfilledPlaceholders('Teams in [industry] use this.'), ['[industry]']);
  assert.deepEqual(
    unfilledPlaceholders(
      'I noticed [specific observation, e.g., your recent engineering expansion in Bavaria].',
    ),
    ['[specific observation, e.g., your recent engineering expansion in Bavaria]'],
  );
  const exactly120 = '[' + 'a'.repeat(58) + ' / ' + 'b'.repeat(59) + ']';
  assert.equal(exactly120.length - 2, 120);
  assert.deepEqual(unfilledPlaceholders(`Focus on ${exactly120} first.`), [exactly120]);

  // Left-over or half-deleted merge fields
  assert.ok(unfilledPlaceholders('Hi {Kestrel,').length > 0, 'Expected Hi {Kestrel, to be caught');
  assert.ok(
    unfilledPlaceholders('Hi {{contact_name}, quick note.').length > 0,
    'Expected Hi {{contact_name}, to be caught',
  );
  assert.ok(
    unfilledPlaceholders('Question for {{company}').length > 0,
    'Expected {{company} to be caught',
  );
  assert.ok(
    unfilledPlaceholders('Hello {contact_name}} team').length > 0,
    'Expected {contact_name}} to be caught',
  );
  assert.ok(
    unfilledPlaceholders('Hello {{contact_name, ').length > 0,
    'Expected {{contact_name to be caught',
  );

  // Legitimate text BEFORE merging (allowMergeTags: true default)
  assert.deepEqual(
    unfilledPlaceholders('Hello {{contact_first_name|there}} at {{company}}, see [1].'),
    [],
  );
  // After merging (allowMergeTags: false via findPlaceholders), {{company}} is caught
  assert.deepEqual(findPlaceholders('Hello {{company}}'), ['{{company}}']);

  // Legitimate links, markdown links, footnotes [1], image alt rule, and balanced technical braces {id}
  assert.deepEqual(
    unfilledPlaceholders(
      'Read [our architecture guide](https://valves.example/docs/[v2]) or https://valves.example/orders/{id} [1].',
    ),
    [],
  );
  assert.deepEqual(
    unfilledPlaceholders(
      'Your API endpoint /orders/{id} returns {id} and {"id": 42} or { id: 42 }.',
    ),
    [],
  );
  assert.deepEqual(
    placeholderProblems({
      subject: 'Update on endpoint {id}',
      text: '[Your logo] Short follow-up note.',
      html: '<p><img src="https://valves.example/logo.png" alt="Your logo"></p><p>Short follow-up note.</p>',
    }),
    [],
  );
  // Literal [Your logo] in text (not unwrapped img alt) IS still caught
  assert.equal(
    placeholderProblems({
      subject: 'Quick note',
      text: '[Your logo] Short note.',
      html: '<p>[Your logo] Short note.</p>',
    }).length,
    1,
  );
});

test('Point 1b: subject, preview text and body are checked AFTER merging on one-off, several contacts, send later (schedule + delivery) and sequences (both variants)', async () => {
  let nowMs = Date.parse('2026-12-28T09:00:00.000Z'); // Monday 10:00 CET in Germany
  const fx = await createFixture({ clock: () => nowMs });
  try {
    const lead = await fx.addQualifiedLead({ contact_role: '' });
    const emailUrl = `${fx.base}/leads/${lead.id}/email`;

    // 1. One-off: unfilled text in preview_text (including unresolved merge field or fallback with brackets)
    const badPreviewUnresolvedDoc = {
      to: lead.contact_email,
      subject: 'Short valve note',
      preview_text: 'For {{contact_role}} at {{company}}',
      html: '<p>Hi Clara, quick question about your industrial valve range.</p>',
    };
    const badPreviewUnresolved = await fx.admin('post', emailUrl, {
      ...badPreviewUnresolvedDoc, reviewed: ( await previewMessage(fx.admin, emailUrl, badPreviewUnresolvedDoc) )[0],
    });
    assert.equal(badPreviewUnresolved.status, 400, badPreviewUnresolved.text);

    const badPreviewMergedChoiceDoc = {
      to: lead.contact_email,
      subject: 'Short valve note',
      preview_text:
        'Helping with {{contact_role|[customer support / lead qualification / internal ops]}}',
      html: '<p>Hi Clara, quick question about your industrial valve range.</p>',
    };
    const badPreviewMergedChoice = await fx.admin('post', emailUrl, {
      ...badPreviewMergedChoiceDoc, reviewed: ( await previewMessage(fx.admin, emailUrl, badPreviewMergedChoiceDoc) )[0],
    });
    assert.equal(badPreviewMergedChoice.status, 400, badPreviewMergedChoice.text);

    // Half-deleted merge field in subject or body on one-off
    const badHalfBraceDoc = {
      to: lead.contact_email,
      subject: 'Hi {{contact_name}, quick note',
      html: '<p>Quick question about your industrial valve range.</p>',
    };
    const badHalfBrace = await fx.admin('post', emailUrl, {
      ...badHalfBraceDoc, reviewed: ( await previewMessage(fx.admin, emailUrl, badHalfBraceDoc) )[0],
    });
    assert.equal(badHalfBrace.status, 400, badHalfBrace.text);
    assert.equal(fx.sent.length, 0);

    // 2. Several contacts: recipient 1 has contact_role, recipient 2 has blank contact_role so fallback reveals [pick department / role] AFTER merging for recipient 2!
    const c1 = await fx.admin('post', `${fx.base}/leads/${lead.id}/contacts`, {
      name: 'Clara Becker',
      role: 'Engineering Director',
      email: 'clara@kestrelvalves1.example',
    });
    assert.equal(c1.status, 201, c1.text);
    const c2 = await fx.admin('post', `${fx.base}/leads/${lead.id}/contacts`, {
      name: 'Lukas Meyer',
      role: '',
      email: 'lukas@kestrelvalves1.example',
    });
    assert.equal(c2.status, 201, c2.text);

    confirmAddress(fx.db, fx.project.id, lead.id, 'clara@kestrelvalves1.example');
    confirmAddress(fx.db, fx.project.id, lead.id, 'lukas@kestrelvalves1.example');
    const multiBadForSecondDoc = {
      to: 'clara@kestrelvalves1.example',
      contacts: [
        { id: c1.body.contact.id, email: 'clara@kestrelvalves1.example' },
        { id: c2.body.contact.id, email: 'lukas@kestrelvalves1.example' },
      ],
      scheduled_for: 'next',
      subject: 'Short valve note',
      preview_text:
        'Note for {{contact_role|[customer support / lead qualification / internal ops]}}',
      html: '<p>Hello {{contact_first_name|there}}, quick question about {{company}}.</p>',
    };
    const multiBadForSecond = await fx.admin('post', `${emailUrl}/schedule`, {
      ...multiBadForSecondDoc, reviewed: await previewMessage(fx.admin, emailUrl, multiBadForSecondDoc),
    });
    assert.equal(multiBadForSecond.status, 400, multiBadForSecond.text);
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM scheduled_emails').get() as { n: number }).n,
      0,
    );

    // 3. Send later: refuses at schedule time, AND rechecks at delivery (tick)
    const schedTime = '2026-12-28T11:00:00.000Z';
    const schedBadBody = await fx.admin('post', `${emailUrl}/schedule`, {
      to: 'clara@kestrelvalves1.example',
      contact_id: c1.body.contact.id,
      scheduled_for: schedTime,
      subject: 'Short valve note',
      html: '<p>Hi {Kestrel, quick question about your valve line.</p>',
    });
    assert.equal(schedBadBody.status, 400, schedBadBody.text);

    const schedOkDoc = {
      to: 'clara@kestrelvalves1.example',
      contact_id: c1.body.contact.id,
      scheduled_for: schedTime,
      subject: 'Short valve note',
      preview_text: 'Quick summary',
      html: '<p>Hello {{contact_first_name|there}}, quick question about {{company}}.</p>',
    };
    const schedOk = await fx.admin('post', `${emailUrl}/schedule`, {
      ...schedOkDoc, reviewed: await previewMessage(fx.admin, emailUrl, schedOkDoc),
    });
    assert.equal(schedOk.status, 201, schedOk.text);

    // Corrupt stored scheduled row with half-deleted merge tag in preview_text to prove delivery-time check catches it
    fx.db
      .prepare('UPDATE scheduled_emails SET preview_text=? WHERE id=?')
      .run('Hi {{contact_name}, quick summary', schedOk.body.id);
    nowMs = Date.parse('2026-12-28T11:05:00.000Z');
    await fx.sendLater.tick(nowMs);
    assert.equal(fx.sent.length, 0);
    const blockedRow = fx.db
      .prepare('SELECT status, blocked_reason FROM scheduled_emails WHERE id=?')
      .get(schedOk.body.id) as { status: string; blocked_reason: string };
    assert.equal(blockedRow.status, 'BLOCKED');
    assert.match(blockedRow.blocked_reason, /contact_name/);

    // 4. Sequences: both Variant A and Variant B checked on save, enrollment (post-merge), and delivery
    const badVariantBFunnel = await fx.admin('post', `${fx.base}/funnels`, {
      name: 'Valve A/B Sequence',
      audience: 'Valve makers',
      skip_weekends: false,
      steps: [
        {
          delay_days: 0,
          subject: 'Hello {{company}}',
          html: '<p>Hello {{contact_first_name|there}}, quick question about {{company}}.</p>',
          subject_b: 'Question for {{company}',
          html_b: '<p>We help with [customer support / lead qualification / internal ops].</p>',
        } satisfies FunnelStep,
      ],
    });
    assert.equal(badVariantBFunnel.status, 400, badVariantBFunnel.text);

    // Sequence where Variant B fallback reveals unfilled choice AFTER merging for a lead without contact_role
    const sequence = (role: string) => ({
      name: 'Post-merge A/B Sequence',
      audience: 'Valve makers',
      skip_weekends: false,
      steps: [
        {
          delay_days: 0,
          subject: 'Hello {{company}}',
          html: '<p>Hello {{contact_first_name|there}}, quick question about {{company}}.</p>',
          subject_b: 'Hello {{company}}',
          html_b: `<p>Hello, do you oversee ${role}?</p>`,
        } satisfies FunnelStep,
      ],
    });
    const prompt = '{{contact_role|[customer support / lead qualification / internal ops]}}';
    const refusedSequence = await fx.admin('post', `${fx.base}/funnels`, sequence(prompt));
    assert.equal(refusedSequence.status, 400, refusedSequence.text);
    const postMergeAbFunnel = await fx.admin(
      'post',
      `${fx.base}/funnels`,
      sequence('{{contact_role|your team}}'),
    );
    assert.equal(postMergeAbFunnel.status, 201, postMergeAbFunnel.text);
    const funnel = postMergeAbFunnel.body as Funnel;
    await fx
      .admin('patch', `${fx.base}/funnels/${funnel.id}`, {
        status: 'ACTIVE',
        revision: funnel.revision,
      })
      .expect(200);

    // One saved before this rule existed is still checked for each person.
    fx.db
      .prepare('UPDATE funnels SET steps_json=? WHERE id=?')
      .run(JSON.stringify(sequence(prompt).steps), funnel.id);

    // Enrolling contact c2 (who has blank role -> Variant B merges to [customer support / ...]) is refused!
    const enrollBadB = await fx.admin('post', `${fx.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead.id],
      contact_id: c2.body.contact.id,
    });
    assert.equal(enrollBadB.status, 400, enrollBadB.text);
  } finally {
    fx.dispose();
  }
});

// --- Point 2: Templates with unfilled text ---

test('Point 2: template with unfilled text saves as draft, but approving or saving an already approved template is refused quoting the text', async () => {
  const fx = await createFixture();
  try {
    // Saving as a draft succeeds even with long choice brackets and half-deleted merge fields
    const draft = await fx.admin('post', `${fx.base}/templates`, {
      name: 'Draft With Unfilled Text',
      purpose: 'first_email',
      subject: 'Idea for {{company}}',
      preview_text: 'Quick note on [industry]',
      html: '<p>Hi {{contact_first_name|there}}, we help with [customer support / lead qualification / internal ops].</p>',
      availability: 'project',
    });
    assert.equal(draft.status, 201, draft.text);
    assert.equal(draft.body.status, 'DRAFT');
    const tplId = draft.body.id as number;

    // Editing while still DRAFT also succeeds
    const stillDraft = await fx.admin('put', `${fx.base}/templates/${tplId}`, {
      name: 'Draft With Unfilled Text',
      purpose: 'first_email',
      subject: 'Idea for {{company}}',
      preview_text: '',
      html: '<p>Hi {{contact_first_name|there}}, we help with [customer support / lead qualification / internal ops].</p>',
      availability: 'project',
    });
    assert.equal(stillDraft.status, 200, stillDraft.text);
    assert.equal(stillDraft.body.status, 'DRAFT');

    // Approving it is refused with 400 and quotes the unfilled text
    const refusedApprove = await fx.admin('post', `${fx.base}/templates/${tplId}/approve`);
    assert.equal(refusedApprove.status, 400, refusedApprove.text);
    assert.ok(
      refusedApprove.body.error.includes('[customer support / lead qualification / internal ops]'),
      `Expected refusal to quote unfilled text, got: ${refusedApprove.body.error}`,
    );

    // Fix the unfilled text in the draft, then approve succeeds
    await fx
      .admin('put', `${fx.base}/templates/${tplId}`, {
        name: 'Clean Opener',
        purpose: 'first_email',
        subject: 'Idea for {{company}}',
        preview_text: 'Short valve engineering note',
        html: '<p>Hi {{contact_first_name|there}}, quick question about {{company}} in {{city}}.</p>',
        availability: 'project',
      })
      .expect(200);
    const approved = await fx.admin('post', `${fx.base}/templates/${tplId}/approve`).expect(200);
    assert.equal(approved.body.status, 'APPROVED');
    assert.equal(approved.body.revision, 1);

    // Saving an already APPROVED template with unfilled text in subject, preview_text or body is refused quoting the text
    for (const [patch, expectedQuote] of [
      [{ subject: 'Hi {{contact_name}, idea' }, '{{contact_name}'],
      [{ preview_text: 'Tailored for [industry]' }, '[industry]'],
      [{ html: '<p>Hi {Kestrel, quick note.</p>' }, '{Kestrel'],
    ] as Array<[Record<string, string>, string]>) {
      const refusedSave = await fx.admin('put', `${fx.base}/templates/${tplId}`, {
        name: 'Clean Opener',
        purpose: 'first_email',
        subject: 'Idea for {{company}}',
        preview_text: 'Short valve engineering note',
        html: '<p>Hi {{contact_first_name|there}}, quick question about {{company}} in {{city}}.</p>',
        availability: 'project',
        ...patch,
      });
      assert.equal(refusedSave.status, 400, refusedSave.text);
      assert.ok(
        refusedSave.body.error.includes(expectedQuote),
        `Expected "${expectedQuote}" in "${refusedSave.body.error}"`,
      );
    }

    // Revision stays at 1 (no broken approved revision written)
    const current = await fx.admin('get', `${fx.base}/templates/${tplId}`).expect(200);
    assert.equal(current.body.revision, 1);
  } finally {
    fx.dispose();
  }
});

// --- Point 5: isWorded vs mustRewrite & Fill the fields without AI ---

test('Point 5: mustRewrite excludes city, country and industry while keeping isWorded intact for AI drafting and template extraction, and check-fields without_ai fills fields without calling AI', async () => {
  const { isWorded } = mergeFieldModule;
  const mustRewrite = (mergeFieldModule as Record<string, unknown>).mustRewrite as
    ((field: string) => boolean) | undefined;
  assert.equal(
    typeof mustRewrite,
    'function',
    'Expected mustRewrite export in shared/merge-fields.ts',
  );

  // isWorded stays true for city, country, industry AND team/AI note fields
  for (const f of [
    'city',
    'country',
    'industry',
    'why_qualified',
    'opportunity',
    'site_health_issue',
    'signal_title',
    'dna_stack',
  ]) {
    assert.equal(isWorded(f), true, `isWorded('${f}') must stay true`);
  }
  // mustRewrite is false for city, country, industry, and true for note/phrase fields + DNA fields
  for (const f of ['city', 'country', 'industry', 'company', 'contact_first_name']) {
    assert.equal(mustRewrite!(f), false, `mustRewrite('${f}') must be false`);
  }
  for (const f of [
    'why_qualified',
    'best_service',
    'service_reason',
    'opportunity',
    'site_health_issue',
    'signal_title',
    'signal_quote',
    'dna_stack',
  ]) {
    assert.equal(mustRewrite!(f), true, `mustRewrite('${f}') must be true`);
  }

  let aiWritingCalls = 0;
  const fx = await createFixture({
    onGenerate(system) {
      if (
        system.includes('write short, credible B2B cold outreach') ||
        system.includes('into a template that suits many companies') ||
        system.includes('You edit a business email before it is sent')
      ) {
        aiWritingCalls++;
        if (system.includes('into a template')) return { lines: [] };
        return {
          subject: 'Valve engineering note',
          html: '<p>Hi {{contact_first_name|there}}, quick question about {{company}}.</p>',
          notes: 'Used qualification summary.',
        };
      }
      return undefined;
    },
  });
  try {
    const lead = await fx.addQualifiedLead({
      city: 'Munich',
      country: 'Germany',
      industry: 'Industrial Valves',
    });
    const url = `${fx.base}/leads/${lead.id}/email`;

    // Verify draft-ai still excludes city/country/industry from merge_fields (because isWorded is unchanged)
    await fx.admin('post', `${url}/draft-ai`, { angle: 'intro' }).expect(200);
    const draftCall = fx.generateCalls.find((c) =>
      c.system.includes('write short, credible B2B cold outreach'),
    );
    assert.ok(draftCall);
    const offeredMergeFields = (draftCall.input as { merge_fields: string[] }).merge_fields;
    assert.ok(!offeredMergeFields.includes('city'));
    assert.ok(!offeredMergeFields.includes('country'));
    assert.ok(!offeredMergeFields.includes('industry'));

    // Verify as-template still includes city/country/industry in template extraction fields
    await fx
      .admin('post', `${url}/as-template`, {
        subject: 'Valves in Munich',
        preview_text: '',
        html: '<p>We work with Industrial Valves teams across Germany and Munich.</p>',
      })
      .expect(200);
    const tplCall = fx.generateCalls.find((c) =>
      c.system.includes('into a template that suits many companies'),
    );
    assert.ok(tplCall);
    const extractedFieldNames = (tplCall.input as { fields: Array<{ name: string }> }).fields.map(
      (f) => f.name,
    );
    assert.ok(extractedFieldNames.includes('city'));
    assert.ok(extractedFieldNames.includes('country'));
    assert.ok(extractedFieldNames.includes('industry'));

    // Now test "Fill the fields without AI" via POST .../email/check-fields with without_ai: true
    const beforeCalls = aiWritingCalls;
    const filled = await fx.admin('post', `${url}/check-fields`, {
      subject: 'Note on {{industry}}',
      preview_text: 'For {{city}}',
      html: '<p>Hello {{contact_first_name|there}}, {{why_qualified}}</p>',
      without_ai: true,
    });
    assert.equal(filled.status, 200, filled.text);
    assert.equal(aiWritingCalls, beforeCalls, 'without_ai must not invoke AI provider');
    assert.equal(filled.body.subject, 'Note on Industrial Valves');
    assert.equal(filled.body.preview_text, 'For Munich');
    assert.match(
      filled.body.html,
      /Hello \{\{contact_first_name\|there\}\}, Manufactures industrial valves/,
    );

    // Missing-field checks are kept when without_ai is true
    const missingDna = await fx.admin('post', `${url}/check-fields`, {
      subject: 'Note',
      preview_text: '',
      html: '<p>We checked {{dna_unanswered}}.</p>',
      without_ai: true,
    });
    assert.equal(missingDna.status, 400, missingDna.text);
    assert.match(missingDna.body.error, /\{\{dna_unanswered\}\}/);
    assert.equal(aiWritingCalls, beforeCalls);
  } finally {
    fx.dispose();
  }
});

// --- Point 6 & Point 4 (backend): Project subject_max_length setting, migration, post-merge count, AI prompt, never blocks ---

test('Point 6: subject_max_length migrates safely (default 70, 20..200), replaces fixed 70s after merging, tells AI drafting, and never blocks sending', async () => {
  // 1. Safe migration on an existing database created without subject_max_length
  const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-subj-mig-'));
  try {
    fs.writeFileSync(path.join(migDir, '.innovista-encryption-key'), 'a'.repeat(64));
    const rawDb = new Database(path.join(migDir, 'innovista.db'));
    rawDb.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta (key, value) VALUES ('imt_stages_v1', '2026-01-01T00:00:00.000Z');
      CREATE TABLE projects (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 1, trained_revision INTEGER, active_version INTEGER,
        rubric_json TEXT NOT NULL DEFAULT '{"summary":"","criteria":[],"exclusions":[],"questions":[]}',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        first_email_max_words INTEGER NOT NULL DEFAULT 80,
        first_email_allow_links INTEGER NOT NULL DEFAULT 0,
        first_email_plain_text INTEGER NOT NULL DEFAULT 1
      );
      INSERT INTO projects (name, created_at, updated_at) VALUES ('Legacy Project', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
    rawDb.close();

    const migrated = openDatabase(migDir);
    try {
      const row = migrated.db
        .prepare('SELECT subject_max_length FROM projects WHERE id=1')
        .get() as { subject_max_length: number };
      assert.equal(row.subject_max_length, 70);
      assertExportCoverage(migrated.db);
    } finally {
      migrated.db.close();
    }
  } finally {
    fs.rmSync(migDir, { recursive: true, force: true });
  }

  // 2. Project setting validation (20..200, Manager-only, preserves trained_revision), post-merge counting across all 3 renderers, AI prompt, and non-blocking send
  const fx = await createFixture({
    onGenerate(system) {
      if (
        system.includes('write short, credible B2B cold outreach') ||
        system.includes('edit short business outreach emails')
      ) {
        return {
          subject: 'Short valve note',
          html: '<p>Hi {{contact_first_name|there}}, quick question about {{company}}.</p>',
          notes: 'Drafted within subject limit.',
        };
      }
      return undefined;
    },
  });
  try {
    assert.equal((fx.project as Project & { subject_max_length: number }).subject_max_length, 70);
    const bda = await fx.addBda();
    const { name, website, description, revision } = fx.project;
    const baseBody = { name, website, description };

    // BDA gets 403
    await bda.call('put', fx.base, { ...baseBody, revision, subject_max_length: 45 }).expect(403);

    // Out-of-range values (<20, >200, float) rejected with 400
    for (const bad of [19, 201, 55.5]) {
      await fx
        .admin('put', fx.base, { ...baseBody, revision, subject_max_length: bad })
        .expect(400);
    }

    // Valid value 32 saves and keeps trained_revision === revision
    const updated = await fx
      .admin('put', fx.base, { ...baseBody, revision, subject_max_length: 32 })
      .expect(200);
    assert.equal(updated.body.subject_max_length, 32);
    assert.equal(updated.body.trained_revision, updated.body.revision);

    // Direct unit checks on checkHtml and checkBlocks with custom limit
    const htmlRendered = renderHtmlEmail('<p>Hello there</p>', {
      projectId: fx.project.id,
      context: {} as never,
      fromName: 'Team',
      fromEmail: 'team@valves-qa.example',
      signature: '',
      previewText: '',
      images: 'data',
      loadImages: () => new Map(),
    });
    const htmlWarn = checkHtml(htmlRendered, 'A'.repeat(35), 32);
    assert.ok(
      htmlWarn.some(
        (w) => w.includes('35') && w.includes('32') && w.includes('You can still send'),
      ),
      `Expected checkHtml warning with 35, 32 and "You can still send", got: ${JSON.stringify(htmlWarn)}`,
    );

    const blocksRendered = renderBlocks([{ type: 'text', text: 'Hello there', align: 'left' }], {
      context: {} as never,
      fromName: 'Team',
      fromEmail: 'team@valves-qa.example',
      signature: '',
      previewText: '',
    });
    const blockWarn = checkBlocks(
      [{ type: 'text', text: 'Hello there', align: 'left' }],
      blocksRendered,
      'B'.repeat(35),
      32,
    );
    assert.ok(
      blockWarn.some(
        (w) => w.includes('35') && w.includes('32') && w.includes('You can still send'),
      ),
      `Expected checkBlocks warning with 35, 32 and "You can still send", got: ${JSON.stringify(blockWarn)}`,
    );

    // Post-merge subject length check via /preview (raw subject is 27 chars, merged is > 32 chars!)
    const lead = await fx.addQualifiedLead({ name: 'Solstice Industrial Controls GmbH' });
    const emailUrl = `${fx.base}/leads/${lead.id}/email`;
    const rawSubject = 'Question for {{company}}'; // 24 chars before merge, 45 chars after merge!
    assert.ok(rawSubject.length < 32);

    for (const payload of [
      { subject: rawSubject, html: '<p>Hi Clara, quick question about your valve controls.</p>' },
      { subject: rawSubject, body: 'Hi Clara, quick question about your valve controls.' },
    ]) {
      const prev = await fx.admin('post', `${emailUrl}/preview`, payload).expect(200);
      assert.ok(
        prev.body.warnings.some(
          (w: string) => w.includes('32') && w.includes('You can still send'),
        ),
        `Expected post-merge subject warning with 32 and "You can still send", got: ${JSON.stringify(prev.body.warnings)}`,
      );
      assert.deepEqual(prev.body.guard_problems, []);
    }

    // Sending with that long subject is NEVER blocked!
    const sentResDoc = {
      to: lead.contact_email,
      subject: rawSubject,
      html: '<p>Hi Clara, quick question about your valve controls.</p>',
    };
    const sentRes = await fx.admin('post', emailUrl, {
      ...sentResDoc, reviewed: ( await previewMessage(fx.admin, emailUrl, sentResDoc) )[0],
    });
    assert.equal(sentRes.status, 201, sentRes.text);
    assert.equal(fx.sent.length, 1);

    // AI drafting (/draft-ai and /email/draft-ai/batch) is told the project's subject limit (32)
    fx.generateCalls.length = 0;
    await fx.admin('post', `${emailUrl}/draft-ai`, { angle: 'intro' }).expect(200);
    const singleDraftCall = fx.generateCalls.find((c) =>
      c.system.includes('write short, credible B2B cold outreach'),
    );
    assert.ok(singleDraftCall);
    assert.ok(
      singleDraftCall.system.includes('32') || JSON.stringify(singleDraftCall.input).includes('32'),
      `Expected AI drafting prompt/input to mention subject limit 32, got system: ${singleDraftCall.system}`,
    );

    const lead2 = await fx.addQualifiedLead({ name: 'Redwood Turbines Ltd' });
    fx.generateCalls.length = 0;
    await fx
      .admin('post', `${fx.base}/email/draft-ai/batch`, {
        lead_ids: [lead2.id],
        angle: 'intro',
        overwrite_existing: true,
      })
      .expect(200);
    const batchDraftCall = fx.generateCalls.find((c) =>
      c.system.includes('write short, credible B2B cold outreach'),
    );
    assert.ok(batchDraftCall);
    assert.ok(
      batchDraftCall.system.includes('32') || JSON.stringify(batchDraftCall.input).includes('32'),
      'Expected batch AI drafting prompt/input to mention subject limit 32',
    );
  } finally {
    fx.dispose();
  }
});

test('Unfilled text: stray pairs, prompts in braces, code and long emails', () => {
  const read = (text: string) => unfilledPlaceholders(text, { allowMergeTags: true });
  for (const text of [
    'Hi {Northwind,\nQuick note (2 min): we help pump teams.\nBest, sender_name}',
    'Hi {Northwind, best sender_name}',
    'Hi {contact_first_name|there}, hello',
    'We help with {customer support / lead qualification / internal ops}.',
    'We noticed {specific observation about your recent pump depot expansion}.',
    'Bonjour {Prénom}',
    'Hi ${first_name}',
    'Hi {{contact_first_name|[First Name]}}',
    '{{INSERT_OBSERVATION}}',
    '[specific observation, e.g., ' + 'visitors leave before they book '.repeat(4) + 'page]',
  ])
    assert.ok(read(text).length, 'should be caught: ' + text);
  for (const text of [
    '{"event":"pump.alert","payload":{"id":42}}',
    'query {\n pump {\n id\n }\n}',
    'if (a) { return b; }',
    'p { color: red; margin: 0 }',
    'We cut downtime [across your Berlin, Hamburg and Munich depots].',
    '[mailto:christopher.vandenberg@kestrel-logistics.example]',
    'GET /orders/{id} costs ${amount}',
  ])
    assert.deepEqual(read(text), [], 'should pass: ' + text);
  for (const part of ['Hello {{company}} team! ', 'https://kestrel.example/p/1 ', '{', '{Acme} ']) {
    const started = performance.now();
    read(part.repeat(200_000).slice(0, 200_000));
    assert.ok(performance.now() - started < 3000, 'too slow on ' + part);
  }
});
