import { confirmAddress, reviewedWorker, previewMessage } from './send-gate-fixture';
import { websiteKey } from '../server/database';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import nodemailer, { type Transport } from 'nodemailer';
import { simpleParser } from 'mailparser';
import { draftFor, mailOptions, type Send } from '../server/email';
import { applyMerge, mergeContext } from '../server/email-blocks';
import {
  countWords,
  findPlaceholders,
  firstEmailProblems,
  isFirstEmail,
} from '../server/first-email-guards';
import type { ReceivedMail } from '../server/imap';
import type { Enrollment, Funnel, FunnelStep } from '../shared/funnels';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;
const day = 86_400_000;
const pdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(120, 32)]);
const png = (width = 300, height = 200) => {
  const data = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data);
  data.write('IHDR', 12, 'latin1');
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
};
const words = (count: number) =>
  Array.from({ length: count }, (_, i) => 'word' + (i + 1)).join(' ');

async function fixture(options?: {
  capture?: Send;
  onGenerate?: (system: string, input: unknown) => unknown;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-first-guards-'));
  const messages: Parameters<Send>[1][] = [];
  const generateCalls: Array<{ system: string; input: unknown }> = [];
  const inbox = { uid_validity: '1', last_uid: 0, messages: [] as ReceivedMail[] };
  const instance = createApp({
    dataDir: dir,
    origin: 'https://research.example.com',
    readInbox: async () => inbox,
    sendMail: async (config, message) => {
      await options?.capture?.(config, message);
      message.beforeSend?.();
      messages.push(message);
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
        score: 95,
        confidence: 95,
        summary: 'Manufactures industrial pumps in Europe.',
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
      };
    },
    fetchWebsite: async (url) => ({
      url,
      content: 'Industrial pump manufacturer with engineering team in Europe.',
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
    name: 'Guard Admin',
    username: 'guard-admin',
    password: 'Disposable-guard-test-2026!',
  });
  assert.equal(setup.status, 201, setup.text);
  csrf = setup.body.csrf_token;
  const created = (
    await req('post', '/projects', { name: 'Guard QA', website: 'https://example.org' })
  ).body as Project;
  assert.equal(
    (
      await req('post', `/projects/${created.id}/sources`, {
        revision: created.revision,
        title: 'Brief',
        content: 'Find industrial pump manufacturers with engineering teams in Europe.',
      })
    ).status,
    201,
  );
  const afterNote = (await req('get', `/projects/${created.id}`)).body.project as Project;
  assert.equal(
    (
      await req('post', `/projects/${created.id}/sources/website`, {
        revision: afterNote.revision,
        url: 'https://example.org',
      })
    ).status,
    201,
  );
  const current = (await req('get', `/projects/${created.id}`)).body.project as Project;
  const rubric = await req('put', `/projects/${created.id}/training/rubric`, {
    revision: current.revision,
    rubric: {
      summary: 'Industrial pump manufacturers.',
      criteria: ['Manufactures industrial pumps'],
      exclusions: ['Bearing competitor'],
      questions: [],
    },
  });
  assert.equal(rubric.status, 200, rubric.text);
  const published = await req('post', `/projects/${created.id}/training/publish`, {
    revision: rubric.body.revision,
  });
  assert.equal(published.status, 200, published.text);
  const project = published.body as Project;
  const base = `/projects/${project.id}`;
  const mailSaved = await req('put', `${base}/mailbox/email`, {
    host: '8.8.8.8',
    port: 587,
    username: 'research@example.com',
    password: 'fake-mail-password',
    from_email: 'research@example.com',
    from_name: 'Research Team',
    copy_to: 'owner@example.com',
    signature: 'Research Team\nOffice 1, Dubai',
    booking_link: 'https://cal.com/innovista/intro',
  });
  assert.equal(mailSaved.status, 200, mailSaved.text);
  let seq = 0;
  return {
    req,
    db: instance.db,
    app: instance.app,
    worker: reviewedWorker(instance.db, req, instance.funnels),
    messages,
    generateCalls,
    inbox,
    base,
    project,
    host,
    upload(filename: string, data: Buffer, kind: 'attachment' | 'image' = 'attachment') {
      return agent
        .post('/api' + base + '/email/files')
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf)
        .field('kind', kind)
        .attach('file', data, filename);
    },
    async lead(email?: string, extra: Record<string, unknown> = {}) {
      seq++;
      const added = await req('post', `${base}/leads`, {
        name: 'Guard Pumps ' + seq,
        website: `https://guardpumps${seq}.example`,
        contact_email: email || `buyer${seq}@pumps.example`,
        contact_name: 'Dana Prakash',
        ...extra,
      });
      assert.equal(added.status, 201, added.text);
      const q = await req('post', `${base}/leads/${added.body.id}/qualify`, {});
      assert.equal(q.status, 200, q.text);
      confirmAddress(instance.db, project.id, added.body.id);
      const marked = await req('post', `${base}/leads/decision`, {
        ids: [added.body.id],
        decision: 'QUALIFIED',
      });
      assert.equal(marked.status, 200, marked.text);
      return (await req('get', `${base}/leads/${added.body.id}`)).body as Lead;
    },
    async funnel(steps: FunnelStep[], extra: Record<string, unknown> = {}) {
      const result = await req('post', `${base}/funnels`, {
        name: 'Guard Sequence',
        audience: 'Pump makers',
        skip_weekends: false,
        steps,
        ...extra,
      });
      return result;
    },
    async activate(funnel: Funnel) {
      const latest = ((await req('get', `${base}/funnels`)).body.funnels as Funnel[]).find(
        (f) => f.id === funnel.id,
      )!;
      const res = await req('patch', `${base}/funnels/${funnel.id}`, {
        status: 'ACTIVE',
        revision: latest.revision,
      });
      assert.equal(res.status, 200, res.text);
    },
    async queue(funnel: Funnel) {
      return (await req('get', `${base}/funnels/${funnel.id}/enrollments`)).body
        .enrollments as Enrollment[];
    },
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// 1. isFirstEmail
test('1. isFirstEmail checks SENT, SENDING and UNKNOWN per project and lead, ignoring FAILED and BLOCKED', async () => {
  const f = await fixture();
  try {
    const leadA = await f.lead('a@pumps.example');
    const leadB = await f.lead('b@pumps.example');

    assert.equal(isFirstEmail(f.db, f.project.id, leadA.id), true);

    const insert = f.db.prepare(
      `INSERT INTO email_deliveries (delivery_key,project_id,lead_id,recipient,status,started_at)
       VALUES (?,?,?,?,?,?)`,
    );
    insert.run('k-failed', f.project.id, leadA.id, 'a@pumps.example', 'FAILED', Date.now());
    insert.run('k-blocked', f.project.id, leadA.id, 'a@pumps.example', 'BLOCKED', Date.now());
    assert.equal(isFirstEmail(f.db, f.project.id, leadA.id), true);

    // Other project or other lead SENT must not affect leadA
    insert.run('k-other-lead', f.project.id, leadB.id, 'b@pumps.example', 'SENT', Date.now());
    insert.run('k-other-proj', f.project.id + 99, leadA.id, 'a@pumps.example', 'SENT', Date.now());
    assert.equal(isFirstEmail(f.db, f.project.id, leadA.id), true);
    assert.equal(isFirstEmail(f.db, f.project.id, leadB.id), false);

    // SENDING -> false
    insert.run('k-sending', f.project.id, leadA.id, 'a@pumps.example', 'SENDING', Date.now());
    assert.equal(isFirstEmail(f.db, f.project.id, leadA.id), false);

    // UNKNOWN -> false
    f.db.prepare("UPDATE email_deliveries SET status='UNKNOWN' WHERE delivery_key='k-sending'").run();
    assert.equal(isFirstEmail(f.db, f.project.id, leadA.id), false);

    // SENT -> false
    f.db.prepare("UPDATE email_deliveries SET status='SENT' WHERE delivery_key='k-sending'").run();
    assert.equal(isFirstEmail(f.db, f.project.id, leadA.id), false);
  } finally {
    f.dispose();
  }
});

// 2. firstEmailProblems: word count, links, plain text, block design, attachments/inline images
test('2. firstEmailProblems enforces 79 vs 80 words, links, plain text tags, block design and attachments', () => {
  const base = {
    subject: 'Quick note',
    text: words(79),
    html: '<p>' + words(79) + '</p>',
    attachments: 0,
    inline_images: 0,
    designed: false,
  };
  assert.equal(countWords(words(79)), 79);
  assert.deepEqual(firstEmailProblems(base), []);

  // 80 words fails TOO_LONG
  const over = firstEmailProblems({ ...base, text: words(80), html: '<p>' + words(80) + '</p>' });
  assert.equal(over.length, 1);
  assert.equal(over[0].code, 'TOO_LONG');
  assert.equal(over[0].severity, 'error');
  assert.equal(over[0].message, 'Under 80 words please. This one is 80.');

  // Punctuation-only tokens are not words
  assert.equal(countWords('Hello — world ... 2026'), 3);

  // Links: https://, www., <a href> all fail LINKS with error severity
  for (const [text, html] of [
    ['See https://x.co for details.', null],
    ['See www.x.co for details.', null],
    ['Click here for details.', '<p>Click <a href="https://x.co">here</a> for details.</p>'],
  ] as Array<[string, string | null]>) {
    const res = firstEmailProblems({ ...base, text, html });
    const linkErr = res.find((p) => p.code === 'LINKS' && p.severity === 'error');
    assert.ok(linkErr, `Expected LINKS error for: ${text} / ${html}`);
    assert.equal(linkErr.message, 'A first email has no links. Add the link in your second email.');
  }

  // Formatting tags <strong> and <ul> fail PLAIN_TEXT
  for (const html of ['<p>Hello <strong>world</strong></p>', '<ul><li>Point one</li></ul>']) {
    const res = firstEmailProblems({ ...base, text: 'Hello world', html });
    const ptErr = res.find((p) => p.code === 'PLAIN_TEXT' && p.severity === 'error');
    assert.ok(ptErr, `Expected PLAIN_TEXT error for: ${html}`);
    assert.equal(ptErr.message, 'A first email is plain text. Remove the formatting.');
  }

  // Plain <p> and <br> pass
  assert.deepEqual(
    firstEmailProblems({
      ...base,
      text: 'Hello\nworld',
      html: '<p>Hello<br>world</p>',
    }),
    [],
  );

  // Block design fails PLAIN_TEXT
  const blockRes = firstEmailProblems({ ...base, text: 'Short note', html: null, designed: true });
  assert.ok(blockRes.some((p) => p.code === 'PLAIN_TEXT' && p.severity === 'error'));

  // Inline image fails ATTACHMENT
  const inlineRes = firstEmailProblems({
    ...base,
    text: 'Short note',
    html: '<p>Short note</p>',
    inline_images: 1,
  });
  assert.ok(
    inlineRes.some(
      (p) =>
        p.code === 'ATTACHMENT' &&
        p.severity === 'error' &&
        p.message === 'A first email has no attachments or images.',
    ),
  );

  // Attachment fails ATTACHMENT
  const attachRes = firstEmailProblems({
    ...base,
    text: 'Short note',
    html: '<p>Short note</p>',
    attachments: 1,
  });
  assert.ok(attachRes.some((p) => p.code === 'ATTACHMENT' && p.severity === 'error'));
});

// 3. Placeholders
test('3. placeholders catch every blank shape, pass resolved fallback merges and ignore literal [1] footnotes', async () => {
  const badSamples = [
    '{First name}',
    '[Company]',
    '<<name>>',
    '%NAME%',
    '[[x]]',
    '{{unknown}}',
    'XXX',
    'Lorem ipsum',
  ];
  for (const sample of badSamples) {
    const found = findPlaceholders(`Hello ${sample}, quick question.`);
    assert.ok(found.length > 0, `Expected findPlaceholders to catch ${sample}`);
    const problems = firstEmailProblems({
      subject: 'Quick note',
      text: `Hello ${sample}, quick question.`,
      html: null,
      attachments: 0,
      inline_images: 0,
      designed: false,
    });
    const ph = problems.find((p) => p.code === 'PLACEHOLDER' && p.severity === 'error');
    assert.ok(ph, `Expected PLACEHOLDER error for ${sample}`);
    assert.match(ph.message, /^Fill in .+ before sending\.$/);
  }

  // Subject is checked for placeholders only (not word count or links)
  const subjOnly = firstEmailProblems({
    subject: 'Question for {First name}',
    text: 'Short plain body.',
    html: '<p>Short plain body.</p>',
    attachments: 0,
    inline_images: 0,
    designed: false,
  });
  assert.equal(subjOnly.length, 1);
  assert.equal(subjOnly[0].code, 'PLACEHOLDER');
  assert.equal(subjOnly[0].message, 'Fill in {First name} before sending.');

  // {{contact_first_name|there}} resolves and passes
  const f = await fixture();
  try {
    const lead = await f.lead('no-name@pumps.example', { contact_name: '' });
    const ctx = mergeContext(f.db, lead, 'Research Team');
    const merged = applyMerge('Hello {{contact_first_name|there}}, quick question.', ctx);
    assert.deepEqual(merged.missing, []);
    assert.equal(merged.merged, 'Hello there, quick question.');
    assert.deepEqual(
      firstEmailProblems({
        subject: 'Quick note',
        text: merged.merged,
        html: '<p>' + merged.merged + '</p>',
        attachments: 0,
        inline_images: 0,
        designed: false,
      }),
      [],
    );
  } finally {
    f.dispose();
  }

  // Literal "[1]" footnote and percentages are not flagged
  assert.deepEqual(findPlaceholders('Results improved by 40% and costs fell 20% [1].'), []);
  assert.deepEqual(
    firstEmailProblems({
      subject: 'Quick note [1]',
      text: 'Results improved by 40% and costs fell 20% [1].',
      html: '<p>Results improved by 40% and costs fell 20% [1].</p>',
      attachments: 0,
      inline_images: 0,
      designed: false,
    }),
    [],
  );
});

test('project rules apply to preview, the checklist and actual first delivery', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead();
    const { name, website, description, revision } = f.project;
    const settings = { name, website, description, revision };
    for (const limit of [19, 501, 23.5]) {
      await f.req('put', f.base, { ...settings, first_email_max_words: limit }).expect(400);
    }
    const rules = {
      first_email_max_words: 120,
      subject_max_length: 70,
      first_email_allow_links: true,
      first_email_plain_text: false,
    };
    const saved = await f.req('put', f.base, { ...settings, ...rules }).expect(200);
    assert.equal(saved.body.trained_revision, saved.body.revision);
    assert.deepEqual(firstEmailProblems({
      subject: 'Hi', text: 'Chart', html: '<p><img src="https://example.org/chart.png" alt="Chart"></p>',
      inline_images: 1, attachments: 0, designed: true,
    }, { rules: { ...rules, first_email_allow_links: false } }), []);
    const url = f.base + '/leads/' + lead.id + '/email';
    const message = { subject: 'Hello', html: '<p>' + words(127) + '</p>' };
    const preview = await f.req('post', url + '/preview', message).expect(200);
    assert.deepEqual(preview.body.first_email_rules, rules);
    const hooks = registerHooks({
      load(url, context, next) {
        if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
        return next(url, context);
      },
    });
    const { FirstEmailChecklist } = await import('../src/FirstEmailChecklist');
    hooks.deregister();
    const markup = renderToStaticMarkup(createElement(FirstEmailChecklist, {
      firstEmail: true, rules: preview.body.first_email_rules,
      wordCount: preview.body.word_count, problems: preview.body.guard_problems,
    }));
    assert.match(markup, /127 of 120 words/);
    assert.match(markup, /Nothing left to fill in/);
    const send = (html: string) => f.req('post', url, { to: lead.contact_email, subject: 'Hello', html });
    const blocked = await send('<p>' + words(120) + '</p>').expect(400);
    assert.equal(blocked.body.error, 'Under 120 words please. This one is 120.');
    await send('<p>[Your name]</p>').expect(400);
    await send('<p><strong>Hi</strong> <a href="https://example.org">here</a> ' + words(85) + '</p>').expect(201);
    assert.equal(f.messages[0].plainTextOnly, false);
  } finally {
    f.dispose();
  }
});

// 4. Composer: 100-word first email 400 with no DB rows; same text as second email sends
test('4. composer refuses a 100-word first email with no DB rows, and sends the same text as a second email', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead('long@pumps.example');
    const url = `${f.base}/leads/${lead.id}/email`;
    const hundredWords = words(100);

    const refused = await f.req('post', url, {
      to: lead.contact_email,
      subject: 'Quick note',
      html: '<p>' + hundredWords + '</p>',
    });
    assert.equal(refused.status, 400, refused.text);
    assert.equal(refused.body.error, 'Under 80 words please. This one is 100.');
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM email_messages').get() as { n: number }).n,
      0,
    );
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM email_deliveries').get() as { n: number }).n,
      0,
    );
    assert.equal(f.messages.length, 0);

    // Acceptance check: 112-word first email with a link and {First name} refused with 400
    const badCombo = await f.req('post', url, {
      to: lead.contact_email,
      subject: 'Quick note',
      html: `<p>Hi {First name}, see https://x.co ${words(108)}</p>`,
    });
    assert.equal(badCombo.status, 400, badCombo.text);
    assert.equal(f.messages.length, 0);

    // Send a valid plain-text first email
    const first = await f.req('post', url, {
      to: lead.contact_email,
      subject: 'Quick note',
      html: '<p>Hi Dana, quick note about your pump engineering team. Worth a brief chat?</p>',
    });
    assert.equal(first.status, 201, first.text);
    assert.equal(f.messages.length, 1);

    // A day later the same 100-word email sends as a second email
    f.db.prepare('UPDATE email_deliveries SET started_at=started_at-86400001').run();
    const second = await f.req('post', url, {
      to: lead.contact_email,
      subject: 'Follow-up note',
      html: '<p>' + hundredWords + '</p>',
    });
    assert.equal(second.status, 201, second.text);
    assert.equal(f.messages.length, 2);
  } finally {
    f.dispose();
  }
});

// The workspace footer is fixed text the writer cannot see or change in the composer, so it
// does not count toward the first email's word limit (a 147-word body once failed at send).
test('the workspace footer does not count toward the first-email word limit', async () => {
  const f = await fixture();
  try {
    f.db.prepare("UPDATE workspace_profile SET company_name='Innovista Digital Solutions' WHERE id=1").run();
    // A signature without a postal address is what makes the workspace footer appear.
    f.db.prepare("UPDATE mailboxes SET signature='Research Team'").run();
    const lead = await f.lead('footer-words@pumps.example');
    const url = `${f.base}/leads/${lead.id}/email`;
    const sent = await f.req('post', url, {
      to: lead.contact_email,
      subject: 'Quick note',
      html: '<p>' + words(79) + '</p>',
    });
    assert.equal(sent.status, 201, sent.text);
    assert.equal(f.messages.length, 1);
    assert.match(String(f.messages[0].text), /Innovista Digital Solutions/);
    assert.equal(
      f.db.prepare("SELECT COUNT(*) FROM email_messages WHERE status='FAILED'").pluck().get(),
      0,
    );
  } finally {
    f.dispose();
  }
});

test('linked replies obey first-email rules until the first outbound delivery', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead('replier@pumps.example');
    const incomingId = Number(
      f.db
        .prepare(
          `INSERT INTO incoming_messages
            (project_id,lead_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,attachment_count,notice,created_at)
           VALUES (?,?,'test-key','1',1,'<in-1@pumps.example>','[]',?,?,?,'Inquiry','Tell me more.',?,0,'',?)`,
        )
        .run(
          f.project.id,
          lead.id,
          lead.contact_email,
          'Dana Prakash',
          'research@example.com',
          new Date().toISOString(),
          new Date().toISOString(),
        ).lastInsertRowid,
    );
    const url = `${f.base}/leads/${lead.id}/email`;
    const linked = {
      reply_to_message_id: incomingId,
      to: lead.contact_email,
      subject: 'Re: Inquiry',
      body: 'Thanks for asking. See https://example.com/specs for details. ' + words(200),
    };
    assert.equal((await f.req('post', url, linked)).status, 400);
    assert.equal(f.messages.length, 0);
    const first = await f.req('post', url, { ...linked, body: 'Thanks for asking about this.' });
    assert.equal(first.status, 201, first.text);
    assert.equal(f.messages[0].plainTextOnly, true);
    assert.equal((await f.req('post', url, linked)).status, 409, 'An incoming message can only be answered once');
    linked.reply_to_message_id = Number(f.db.prepare(
      `INSERT INTO incoming_messages
        (project_id,lead_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,attachment_count,notice,created_at)
       SELECT project_id,lead_id,account_key,uid_validity,2,'<in-2@pumps.example>',references_json,from_email,from_name,to_email,subject,body,received_at,attachment_count,notice,created_at
       FROM incoming_messages WHERE project_id=? AND lead_id=? AND id=?`,
    ).run(f.project.id, lead.id, incomingId).lastInsertRowid);
    assert.equal((await f.req('post', url, linked)).status, 201);
    assert.equal(f.messages[1].plainTextOnly, false);

    // A reply with {Company} answers 400
    const replyBad = await f.req('post', url, {
      reply_to_message_id: incomingId,
      to: lead.contact_email,
      subject: 'Re: Inquiry',
      body: 'Happy to share details tailored for {Company} right away.',
    });
    assert.equal(replyBad.status, 400, replyBad.text);
    assert.match(replyBad.body.error, /\{Company\}/);
    assert.equal(f.messages.length, 2);
  } finally {
    f.dispose();
  }
});

// 6. Preview returns first_email, word_count, guard_problems; empty body has TOO_LONG false
test('6. preview returns first_email, word_count and guard_problems, and an empty message is not TOO_LONG', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead('preview@pumps.example');
    const brief = (await f.upload('brief.pdf', pdf())).body;
    const url = `${f.base}/leads/${lead.id}/email/preview`;

    const empty = await f.req('post', url, { subject: '', html: '' });
    assert.equal(empty.status, 200, empty.text);
    assert.equal(empty.body.first_email, true);
    assert.equal(empty.body.word_count, 0);
    assert.ok(
      !empty.body.guard_problems.some((p: { code: string }) => p.code === 'TOO_LONG'),
      JSON.stringify(empty.body.guard_problems),
    );

    // Long + link + formatting + attachment + placeholder
    const messy = await f.req('post', url, {
      subject: 'Hello {First name}',
      html: `<p><strong>Bold</strong> see <a href="https://x.co">link</a> ${words(85)}</p>`,
      attachment_ids: [brief.id],
    });
    assert.equal(messy.status, 200, messy.text);
    assert.equal(messy.body.first_email, true);
    assert.ok(messy.body.word_count >= 85);
    const codes = new Set(messy.body.guard_problems.map((p: { code: string }) => p.code));
    assert.ok(codes.has('PLACEHOLDER'));
    assert.ok(codes.has('PLAIN_TEXT'));
    assert.ok(codes.has('LINKS'));
    assert.ok(codes.has('TOO_LONG'));
    assert.ok(codes.has('ATTACHMENT'));

    // After a SENT delivery, preview reports first_email: false and only flags placeholders
    await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      to: lead.contact_email,
      subject: 'First note',
      html: '<p>Hi Dana, quick plain note to open the conversation.</p>',
    });
    const secondPreview = await f.req('post', url, {
      subject: 'Follow-up',
      html: `<p><strong>Bold</strong> see <a href="https://x.co">link</a> ${words(85)}</p>`,
      attachment_ids: [brief.id],
    });
    assert.equal(secondPreview.status, 200, secondPreview.text);
    assert.equal(secondPreview.body.first_email, false);
    assert.deepEqual(secondPreview.body.guard_problems, []);
  } finally {
    f.dispose();
  }
});

// 7. Funnel save: step 1 with a link 400 "Message 1 — ..."; step 2 with same link saves
test('7. funnel save refuses step 1 with link, formatting, 80+ words or attachment, while step 2 saves', async () => {
  const f = await fixture();
  try {
    const brief = (await f.upload('brief.pdf', pdf())).body;
    const img = (await f.upload('chart.png', png(), 'image')).body;
    const imgSrc = `/api/projects/${f.project.id}/email/files/${img.id}`;

    // Step 1 with link -> 400 Message 1 — ...
    const badLink = await f.funnel([
      {
        delay_days: 0,
        subject: 'Hello {{company}}',
        body: 'See https://x.co for our engineering brochure.',
      },
    ]);
    assert.equal(badLink.status, 400, badLink.text);
    assert.equal(
      badLink.body.error,
      'Message 1 — A first email has no links. Add the link in your second email.',
    );

    // Step 1 with <strong> -> 400
    const badFormat = await f.funnel([
      {
        delay_days: 0,
        subject: 'Hello {{company}}',
        html: '<p>Hello <strong>{{company}}</strong> team, quick question.</p>',
      },
    ]);
    assert.equal(badFormat.status, 400, badFormat.text);
    assert.equal(
      badFormat.body.error,
      'Message 1 — A first email is plain text. Remove the formatting.',
    );

    // Step 1 with attachment -> 400
    const badAttach = await f.funnel([
      {
        delay_days: 0,
        subject: 'Hello {{company}}',
        body: 'Hello {{company}}, quick question about your pump line.',
        attachment_ids: [brief.id],
      },
    ]);
    assert.equal(badAttach.status, 400, badAttach.text);
    assert.equal(
      badAttach.body.error,
      'Message 1 — A first email has no attachments or images.',
    );

    // Step 1 with inline image -> 400
    const badImg = await f.funnel([
      {
        delay_days: 0,
        subject: 'Hello {{company}}',
        html: `<p>Hello {{company}}</p><p><img src="${imgSrc}" alt="Chart"></p>`,
      },
    ]);
    assert.equal(badImg.status, 400, badImg.text);
    assert.match(badImg.body.error, /^Message 1 — /);

    // Step 1 with 80 words (merge tag counts as 1 word) -> 400
    const badLen = await f.funnel([
      {
        delay_days: 0,
        subject: 'Hello {{company}}',
        body: '{{contact_first_name|there}} ' + words(79),
      },
    ]);
    assert.equal(badLen.status, 400, badLen.text);
    assert.equal(badLen.body.error, 'Message 1 — Under 80 words please. This one is 80.');

    // Step 1 clean (79 words including merge tag) + Step 2 with link, formatting & attachment -> 201!
    const ok = await f.funnel([
      {
        delay_days: 0,
        subject: 'Hello {{company}}',
        html: '<p>{{contact_first_name|there}} ' + words(78) + '</p>',
      },
      {
        delay_days: 3,
        subject: 'Follow-up with details',
        html: `<p><strong>Details:</strong> see <a href="https://x.co">our guide</a>.</p><p><img src="${imgSrc}" alt="Chart"></p>`,
        attachment_ids: [brief.id],
      },
    ]);
    assert.equal(ok.status, 201, ok.text);

    // PUT editing step 1 to add a link -> 400
    const badPut = await f.req('put', `${f.base}/funnels/${ok.body.id}`, {
      revision: ok.body.revision,
      name: ok.body.name,
      audience: ok.body.audience,
      skip_weekends: false,
      steps: [
        {
          delay_days: 0,
          subject: 'Hello {{company}}',
          html: '<p>See www.x.co for details about our team.</p>',
        },
        ok.body.steps[1],
      ],
    });
    assert.equal(badPut.status, 400, badPut.text);
    assert.equal(
      badPut.body.error,
      'Message 1 — A first email has no links. Add the link in your second email.',
    );
  } finally {
    f.dispose();
  }
});

// 8. Worker: failing step 0 ends BLOCKED and sends nothing; passing step 0 has NO open pixel; step 2 keeps it
test('8. worker blocks failing step 0, sends passing step 0 without open pixel, and keeps open pixel on step 2', async () => {
  const f = await fixture();
  try {
    // Part A: merged step 0 expands {{booking_link}} to an https:// URL -> worker blocks enrollment!
    const leadBad = await f.lead('worker-bad@pumps.example');
    const badFunnelRes = await f.funnel([
      {
        delay_days: 0,
        subject: 'Hello {{company}}',
        body: 'Hi {{contact_first_name|there}}, pick a time at {{booking_link}}.',
      },
    ]);
    assert.equal(badFunnelRes.status, 201, badFunnelRes.text);
    const badFunnel = badFunnelRes.body as Funnel;
    assert.equal(
      (
        await f.req('post', `${f.base}/funnels/${badFunnel.id}/enrollments`, {
          lead_ids: [leadBad.id],
        })
      ).status,
      201,
    );
    await f.activate(badFunnel);
    const t0 = Date.now() + 100;
    await f.worker.tick(t0);
    assert.equal(f.messages.length, 0);
    const [blocked] = await f.queue(badFunnel);
    assert.equal(blocked.status, 'BLOCKED');
    assert.equal(
      blocked.reason,
      'A first email has no links. Add the link in your second email.',
    );

    // Part B: passing 2-step sequence with track_opens=true -> step 0 has NO /e/o/, step 2 HAS /e/o/
    const leadOk = await f.lead('worker-ok@pumps.example');
    const okFunnelRes = await f.funnel(
      [
        {
          delay_days: 0,
          subject: 'Hello {{company}}',
          body: 'Hi {{contact_first_name|there}}, quick question about {{company}}.',
        },
        {
          delay_days: 2,
          subject: 'Following up with {{company}}',
          html: '<p>Hi {{contact_first_name|there}}, sharing <a href="https://x.co">more info</a>.</p>',
        },
      ],
      { track_opens: true },
    );
    assert.equal(okFunnelRes.status, 201, okFunnelRes.text);
    const okFunnel = okFunnelRes.body as Funnel;
    assert.equal(
      (
        await f.req('post', `${f.base}/funnels/${okFunnel.id}/enrollments`, {
          lead_ids: [leadOk.id],
        })
      ).status,
      201,
    );
    await f.activate(okFunnel);

    await f.worker.tick(t0 + 60_000);
    assert.equal(f.messages.length, 1);
    assert.doesNotMatch(String(f.messages[0].html), /\/e\/o\//);
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM funnel_message_opens').get() as { n: number }).n,
      0,
    );

    const [afterStep0] = await f.queue(okFunnel);
    await f.worker.tick(afterStep0.next_send_at + 60_000);
    assert.equal(f.messages.length, 2);
    assert.match(String(f.messages[1].html), /\/e\/o\/[a-f0-9]{64}\.gif/);
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM funnel_message_opens').get() as { n: number }).n,
      1,
    );
  } finally {
    f.dispose();
  }
});

// 9. Bare domain in body: warning only, sends
test('9. bare domain in the body produces a LINKS warning only and still sends', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead('bare@pumps.example');
    const bodyText = 'Hi Dana, I was looking at example.com and had a quick question.';
    const problems = firstEmailProblems({
      subject: 'Quick note',
      text: bodyText,
      html: '<p>' + bodyText + '</p>',
      attachments: 0,
      inline_images: 0,
      designed: false,
    });
    assert.equal(problems.length, 1);
    assert.equal(problems[0].code, 'LINKS');
    assert.equal(problems[0].severity, 'warning');

    const preview = await f.req('post', `${f.base}/leads/${lead.id}/email/preview`, {
      subject: 'Quick note',
      html: '<p>' + bodyText + '</p>',
    });
    assert.equal(preview.status, 200, preview.text);
    assert.ok(
      preview.body.guard_problems.some(
        (p: { code: string; severity: string }) => p.code === 'LINKS' && p.severity === 'warning',
      ),
    );

    const sent = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      to: lead.contact_email,
      subject: 'Quick note',
      html: '<p>' + bodyText + '</p>',
    });
    assert.equal(sent.status, 201, sent.text);
    assert.equal(f.messages.length, 1);
  } finally {
    f.dispose();
  }
});

// 10. draftFor first:true vs first:false, and AI prompts for first emails
test('10. draftFor omits booking link when first:true, keeps it when first:false, and AI prompts follow first-email rules', async () => {
  const lead = {
    id: 1,
    project_id: 1,
    name: 'Acme Pumps',
    website: 'https://acme.example',
    country: 'UAE',
    city: 'Dubai',
    industry: 'Manufacturing',
    employee_count: '50',
    contact_name: 'Nadia Khan',
    contact_role: 'Operations',
    contact_email: 'nadia@acme.example',
    contact_phone: '',
    notes: '',
  } as Lead;

  const first = draftFor(lead, 'Strong manufacturing fit.', '', {
    bookingLink: 'https://cal.com/innovista/intro',
    first: true,
  });
  assert.doesNotMatch(first.body, /cal\.com/);

  const later = draftFor(lead, 'Strong manufacturing fit.', '', {
    bookingLink: 'https://cal.com/innovista/intro',
    first: false,
  });
  assert.match(later.body, /https:\/\/cal\.com\/innovista\/intro/);

  const f = await fixture({
    onGenerate: (_system, input) => {
      const payload = input as Record<string, unknown>;
      if ('angle' in payload) {
        return {
          subject: 'Your pumps',
          html: '<p>Hi {{contact_first_name|there}}, quick plain note.</p>',
          notes: 'Plain first email.',
        };
      }
      if ('request' in payload) {
        return {
          name: 'Plain Funnel',
          audience: 'Pump makers',
          notes: 'Short plain step 1.',
          steps: [
            {
              delay_days: 0,
              subject: 'Quick note for {{company}}',
              html: '<p>Hi {{contact_first_name|there}}, short question for {{company}}.</p>',
            },
          ],
        };
      }
      return undefined;
    },
  });
  try {
    const dbLead = await f.lead('draft@pumps.example');
    const firstDraft = await f.req('get', `${f.base}/leads/${dbLead.id}/email/draft`);
    assert.equal(firstDraft.status, 200, firstDraft.text);
    assert.doesNotMatch(firstDraft.body.body, /cal\.com/);

    f.generateCalls.length = 0;
    const aiDraft = await f.req('post', `${f.base}/leads/${dbLead.id}/email/draft-ai`, {
      angle: 'intro',
    });
    assert.equal(aiDraft.status, 200, aiDraft.text);
    assert.match(f.generateCalls[0].system, /40 to 70 words/);
    assert.match(f.generateCalls[0].system, /Use only these HTML tags: p, br\./);
    assert.match(f.generateCalls[0].system, /no booking link/i);

    f.generateCalls.length = 0;
    const genFunnel = await f.req('post', `${f.base}/funnels/generate`, {
      step_count: 1,
      include_ab_test: false,
    });
    assert.equal(genFunnel.status, 200, genFunnel.text);
    assert.match(f.generateCalls[0].system, /under 80 words, plain, no link/i);

    // After a first email is sent, GET /draft includes the booking link again
    const message = {
      to: dbLead.contact_email,
      subject: 'Quick note',
      html: '<p>Hi Dana, quick question about your pumps.</p>',
    };
    const url = `${f.base}/leads/${dbLead.id}/email`;
    const sent = await f.req('post', url, { ...message, reviewed: (await previewMessage(f.req, url, message))[0] });
    assert.equal(sent.status, 201, sent.text);
    const secondDraft = await f.req('get', `${f.base}/leads/${dbLead.id}/email/draft`);
    assert.equal(secondDraft.status, 200, secondDraft.text);
    assert.match(secondDraft.body.body, /https:\/\/cal\.com\/innovista\/intro/);
  } finally {
    f.dispose();
  }
});
test('Day 4 image is scoped, uses verified DNA, and reaches only the captured second message', async () => {
  // StreamTransport forces Bcc into the file. Capture the original MIME node as SMTP sees it.
  const sink: Transport<Buffer | undefined> = {
    name: 'local-capture',
    version: '1',
    send(mail, done) {
      assert.deepEqual(mail.message.getEnvelope().to.sort(), [
        'day4@pumps.example',
        'owner@example.com',
      ]);
      mail.message.build((error, raw) => done(error, raw));
    },
  };
  const transport = nodemailer.createTransport(sink);
  const wire: Buffer[] = [];
  const f = await fixture({
    capture: async (config, message) => {
      const raw = await transport.sendMail({
        ...mailOptions(config, message),
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      assert.ok(raw);
      wire.push(raw);
    },
  });
  try {
    const lead = await f.lead('day4@pumps.example');
    const path = f.base + '/leads/' + lead.id + '/image';
    const run = f.db
      .prepare('SELECT latest_run_id FROM leads WHERE project_id=? AND id=?')
      .pluck()
      .get(f.project.id, lead.id);
    const evidence = (lines: string[]) =>
      f.db
        .prepare(
          'UPDATE qualification_runs SET evidence_json=? WHERE project_id=? AND lead_id=? AND id=?',
        )
        .run(
          JSON.stringify(
            lines.map((content) => ({
              id: 'E1',
              kind: 'site_health',
              title: 'Site health',
              url: 'https://day4.example',
              content,
              captured_at: new Date().toISOString(),
            })),
          ),
          f.project.id,
          lead.id,
          run,
        );
    evidence([]);
    await f.req('post', path, {}).expect(409);
    evidence(['Page takes five seconds to open.']);
    const first = await f.req('post', path, {});
    assert.equal(first.status, 201, first.text);
    const second = await f.req('post', path, {}).expect(200);
    assert.equal(first.body.file_id, second.body.file_id);
    // Their logo is not part of the stored facts, so older images stay valid, but a new logo makes a new image.
    f.db
      .prepare(
        `INSERT INTO company_brands(project_id,lead_id,website_key,page_url,logo_png,logo_sha,logo_width,logo_height,checked_at)
         VALUES(?,?,?,'https://day4.example/',?,'logo-1',1120,630,?)`,
      )
      .run(
        f.project.id, lead.id,
        websiteKey(String(f.db.prepare('SELECT website FROM leads WHERE id=?').pluck().get(lead.id))),
        f.db.prepare('SELECT data FROM email_files WHERE id=?').pluck().get(first.body.file_id),
        new Date().toISOString(),
      );
    const branded = await f.req('post', path, {}).expect(201);
    assert.notEqual(branded.body.file_id, first.body.file_id);
    assert.deepEqual(branded.body.facts, first.body.facts);
    await f.req('delete', f.base + '/leads/' + lead.id + '/dna/logo?v=logo-1').expect(200);
    assert.equal(
      f.db.prepare('SELECT COUNT(*) FROM company_images WHERE lead_id=? AND superseded_at IS NULL').pluck().get(lead.id), 0,
      'an image with a removed logo can no longer be sent',
    );
    f.db.prepare("DELETE FROM ai_usage_events WHERE feature='company_image'").run();
    const again = await f.req('post', path, {}).expect(201);
    first.body.file_id = again.body.file_id;
    const cost = f.db
      .prepare(
        "SELECT units,cost_micros FROM ai_usage_events WHERE project_id=? AND lead_id=? AND feature='company_image'",
      )
      .all(f.project.id, lead.id);
    assert.deepEqual(cost, [{ units: 1, cost_micros: 0 }]);
    const file = f.db
      .prepare('SELECT width,height,generated FROM email_files WHERE project_id=? AND id=?')
      .get(f.project.id, first.body.file_id);
    assert.deepEqual(file, { width: 1120, height: 630, generated: 1 });
    const intro = {
      delay_days: 0,
      subject: 'Pump enquiries',
      body: 'Hello, could we ask about your quoting process?',
    };
    const follow = {
      delay_days: 2,
      subject: 'Checking in',
      html: '<p>Here is our observation for your site.</p><p>{{company_image}}</p>',
      attach_company_image: true,
    };
    assert.equal((await f.funnel([{ ...follow, delay_days: 0 }])).status, 400);
    const created = await f.funnel([intro, follow]);
    assert.equal(created.status, 201, created.text);
    const funnel = created.body as Funnel;
    const enrolled = await f.req('post', f.base + '/funnels/' + funnel.id + '/enrollments', {
      lead_ids: [lead.id],
    });
    assert.equal(enrolled.status, 201, enrolled.text);
    await f.activate(funnel);
    const [job] = await f.queue(funnel);
    await f.worker.tick(job.next_send_at + 60000);
    assert.equal(f.messages.length, 1);
    assert.doesNotMatch(String(f.messages[0].html), /cid:/);
    const [next] = await f.queue(funnel);
    await f.worker.tick(next.next_send_at + 60000);
    assert.equal(f.messages.length, 2, JSON.stringify(await f.queue(funnel)));
    assert.match(String(f.messages[1].html), /cid:/);
    assert.doesNotMatch(String(f.messages[1].html), /company_image|\/api\/projects/);
    assert.equal(wire.length, 2);
    const [initial, reminder] = await Promise.all(
      wire.map((raw) =>
        simpleParser(raw, { skipImageLinks: true, skipHtmlToText: true, skipTextToHtml: true }),
      ),
    );
    for (const [index, mail] of [initial, reminder].entries()) {
      assert.equal(mail.from?.value[0].name, 'Research Team');
      assert.equal(mail.bcc, undefined);
      assert.ok(!wire[index].includes('fake-mail-password'));
      assert.ok(!wire[index].includes('owner@example.com'));
      const headers = wire[index]
        .toString('ascii')
        .split(/\r?\n\r?\n/)[0]
        .replace(/\r?\n[ \t]+/g, ' ');
      assert.ok(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click\r?$/im.test(headers));
      assert.ok(
        headers
          .toLowerCase()
          .includes('list-unsubscribe: <' + f.messages[index].unsubscribeUrl + '>'),
      );
      assert.ok(mail.text?.includes('Unsubscribe: ' + f.messages[index].unsubscribeUrl));
    }
    assert.equal(initial.html, false);
    assert.ok(initial.text?.startsWith(intro.body));
    assert.equal(initial.attachments.length, 0);
    assert.ok(!initial.text?.includes('/e/o/'));
    assert.equal(reminder.attachments.length, 1);
    const image = reminder.attachments[0];
    assert.equal(image.contentType, 'image/png');
    assert.equal(image.contentDisposition, 'inline');
    const bytes = f.db
      .prepare('SELECT data FROM email_files WHERE project_id=? AND id=?')
      .pluck()
      .get(f.project.id, first.body.file_id) as Buffer;
    assert.ok(image.content.equals(bytes));
    assert.ok(image.cid && reminder.html && reminder.html.includes('cid:' + image.cid));
    assert.equal(reminder.html.match(/cid:/g)?.length, 1);
    assert.equal(reminder.html.match(/\/e\/o\//g)?.length, 1);
    assert.ok(!/company_image|\/api\/projects/.test(reminder.html));
  } finally {
    f.dispose();
  }
});
