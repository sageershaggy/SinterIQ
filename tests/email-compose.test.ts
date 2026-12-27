import { checkedCompany } from './company-check-fixture';
import { readyForMail, reviewedWorker, confirmAddress, previewMessage } from './send-gate-fixture';
import { AiUnavailable } from '../server/ai-dispatch';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import nodemailer from 'nodemailer';
import type { FetchMessageObject } from 'imapflow';
import { createApp } from '../server/app';
import { RecipientRejected, renderEmail, sendMail, type Send, type SmtpConfig } from '../server/email';
import { unfilledPlaceholders } from '../server/email-blocks';
import { parseReceived, type ReceivedMail } from '../server/imap';
import { detectBounce, recordBounce } from '../server/bounces';
import type { MailDomain } from '../server/mail-domain';
import { emailTemplates } from '../server/email-templates';
import { blocksToHtml, htmlToText, sanitizeEmailHtml } from '../shared/email-html';
import { suggestCampaign } from '../shared/funnels';
import { defaultRecipients, isDecisionMaker } from '../shared/contact-rank';
import { matchApolloForLead } from '../server/apollo-index';
import { sharedMailbox } from '../server/contact-owner';
import { videoReply } from '../server/video';
import { recordFieldChanges } from '../server/field-history';
import { defaultSendLaterSlot } from '../shared/send-later';
import type { LeadContact } from '../shared/research';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import type { Enrollment, Funnel, FunnelStep } from '../shared/funnels';

delete process.env.INNOVISTA_SETUP_TOKEN;
test('plain outreach footer names the sender, escapes the company and offers opt-out', () => {
  const html = renderEmail({
    fromName: 'Alex', fromEmail: 'alex@example.com', signature: '', body: 'Hello', leadName: 'A & B',
  });
  assert.match(html, /Alex &lt;alex@example.com&gt;/);
  assert.match(html, /I thought this might be useful to A &amp; B\./);
  assert.match(html, /Reply with “unsubscribe” and we will not contact you again/);
  assert.doesNotMatch(html, /technical requirement/);
});
const day = 86_400_000;
const criteria = [
  'Manufactures industrial pumps',
  'Has its own engineering team',
  'Buys third-party bearings',
  'Operates in Europe',
];
const steps: FunnelStep[] = [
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
  {
    delay_days: 7,
    subject: 'Final introduction',
    body: 'This is our final follow-up. Please reply if a conversation would be useful.',
  },
];
const png = (width = 1200, height = 600) => {
  const data = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data);
  data.write('IHDR', 12, 'latin1');
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
};
const pdf = (size = 200) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(size, 32)]);

async function fixture(
  deliver?: Send,
  mailDomain?: (domain: string) => Promise<MailDomain>,
  clock?: () => number,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-compose-'));
  const messages: Parameters<Send>[1][] = [];
  /** How many of the four rules a qualification matches: 4 → 100, 3 → 75, 1 → 25. */
  const state = {
    matches: criteria.length,
    suggestion: null as unknown,
    checked: null as unknown,
    checkInput: null as unknown,
    improveInput: null as unknown,
    whileDrafting: null as null | (() => Promise<unknown>),
    template: null as unknown,
    templateInput: null as unknown,
    batch: { uid_validity: '1', last_uid: 0, messages: [] as ReceivedMail[] },
  };
  let offset = 0;
  const instance = createApp({
    dataDir: dir,
    origin: 'https://research.example.com',
    mailDomain,
    clock: () => (clock ?? Date.now)() + offset,
    readInbox: async () => state.batch,
    sendMail:
      deliver ||
      (async (_config, message) => {
        message.beforeSend?.();
        messages.push(message);
      }),
    generate: async (_config, system, input) => {
      if (/edit short business outreach emails/.test(system)) {
        state.improveInput = input;
        return state.suggestion;
      }
      if (/write short, credible B2B cold outreach/.test(system)) {
        await state.whileDrafting?.();
        return state.suggestion;
      }
      if (/into a template that suits many companies/.test(system)) {
        state.templateInput = input;
        return state.template;
      }
      if (/You edit a business email before it is sent/.test(system)) {
        state.checkInput = input;
        if (state.checked instanceof Error) throw state.checked;
        return state.checked;
      }
      // Qualification researches a record with blank fields first; this model finds nothing.
      if (system.includes('candidate official website domains')) return { domains: [] };
      if (system.includes('extract company facts')) return { fields: [], notes: [] };
      const snapshot = (input as { approved_training: TrainingSnapshot }).approved_training;
      return {
        decision: 'QUALIFIED',
        score: 100,
        confidence: 95,
        summary: 'The company manufactures pumps and buys third-party bearings.',
        criteria: snapshot.rubric.criteria.map((criterion, index) => ({
          criterion,
          outcome: index < state.matches ? 'MATCH' : 'NO_MATCH',
          evidence: 'The official website describes this.',
          source_ids: ['E2'],
        })),
        exclusions: snapshot.rubric.exclusions.map((criterion) => ({
          criterion,
          outcome: 'NO_MATCH',
          evidence: 'The official website states it buys third-party bearings.',
          source_ids: ['E2'],
        })),
        gaps: [],
        next_steps: [],
      };
    },
    fetchWebsite: async (url) => ({
      url,
      content:
        'The company manufactures industrial pumps with its own engineers in Europe. It buys third-party bearings.',
      truncated: false,
    }),
  });
  const agent = request.agent(instance.app);
  let csrf = '';
  const host = 'research.example.com';
  const req = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
    const call = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? call : call.send(body);
  };
  const setup = await req('post', '/auth/setup', {
    name: 'Compose Administrator',
    username: 'compose-admin',
    password: 'Disposable-compose-test-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  csrf = setup.body.csrf_token;
  const created = (
    await req('post', '/projects', { name: 'Compose QA', website: 'https://example.org' })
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
      summary: 'Find industrial pump manufacturers with their own engineering teams.',
      criteria,
      exclusions: ['Manufactures bearings'],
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
  let counter = 0;
  return {
    nextDay() { offset += day; },
    req,
    state,
    messages,
    base,
    project,
    get db() {
      return instance.db;
    },
    worker: reviewedWorker(instance.db, req, instance.funnels),
    async mailbox() {
      const saved = await req('put', `${base}/mailbox/email`, {
        host: '8.8.8.8',
        port: 587,
        username: 'research@example.com',
        password: 'fake-mail-password',
        from_email: 'research@example.com',
        from_name: 'Research Team',
        copy_to: 'owner@example.com',
      });
      assert.equal(saved.status, 200, saved.text);
    },
    async incoming() {
      const saved = await req('put', `${base}/mailbox/settings`, {
        revision: 0,
        host: '8.8.8.8',
        username: 'inbox@example.com',
        folder: 'INBOX',
        password: 'fake-incoming-password',
        enabled: true,
      });
      assert.equal(saved.status, 200, saved.text);
    },
    /** A lead, qualified with the current number of matching rules unless told not to be. */
    async lead(email = 'contact@pumps.example', qualify = true, name?: string) {
      const added = await req('post', `${base}/leads`, {
        name: name || 'Pump Company ' + ++counter,
        website: `https://pumps${++counter}.example`,
        contact_email: email,
        contact_name: 'Dana Prakash',
      });
      assert.equal(added.status, 201, added.text);
      if (qualify)
        assert.equal((await req('post', `${base}/leads/${added.body.id}/qualify`, {})).status, 200);
      instance.db
        .prepare(
          "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','QUALIFIED',1,'QA Administrator',?,'person','')",
        )
        .run(project.id, added.body.id, new Date().toISOString());
      readyForMail(instance.db, project.id, added.body.id);
      return (await req('get', `${base}/leads/${added.body.id}`)).body as Lead;
    },
    async funnel(body: Partial<Funnel> & { steps?: FunnelStep[] } = {}) {
      const result = await req('post', `${base}/funnels`, {
        name: 'Engineering introduction',
        audience: 'Pump manufacturers',
        skip_weekends: false,
        steps,
        ...body,
      });
      assert.equal(result.status, 201, result.text);
      return result.body as Funnel;
    },
    async activate(funnel: Funnel) {
      const latest = ((await req('get', `${base}/funnels`)).body.funnels as Funnel[]).find(
        (f) => f.id === funnel.id,
      )!;
      const result = await req('patch', `${base}/funnels/${funnel.id}`, {
        status: 'ACTIVE',
        revision: latest.revision,
      });
      assert.equal(result.status, 200, result.text);
    },
    async queue(funnel: Funnel) {
      return (await req('get', `${base}/funnels/${funnel.id}/enrollments`)).body
        .enrollments as Enrollment[];
    },
    upload(
      filename: string,
      data: Buffer,
      kind: 'attachment' | 'image' = 'attachment',
      target = base,
    ) {
      return agent
        .post('/api' + target + '/email/files')
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf)
        .field('kind', kind)
        .attach('file', data, filename);
    },
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('the email dialect keeps only allowlisted tags, safe links and this project’s images', () => {
  const dirty =
    '<div onclick="steal()">Hello <b>there</b><script>alert(1)</script></div>' +
    '<h1 style="color:red;text-align:center">Big</h1>' +
    '<p><a href="javascript:alert(1)">bad</a> <a href="https://example.com/a?b=1&amp;c=2" target="_blank">good</a></p>' +
    '<img src="data:image/png;base64,AAAA"><img src="/api/projects/9/email/files/4" alt="elsewhere">' +
    '<img src="/api/projects/2/email/files/5" alt="ours" width="900" onerror="x()">' +
    '<style>p{color:red}</style><iframe src="https://evil.example"></iframe><table><tr><td>cell</td></tr></table>';
  const clean = sanitizeEmailHtml(dirty, { projectId: 2 });
  for (const banned of [
    '<script',
    'onclick',
    'onerror',
    'javascript:',
    'data:',
    '<style',
    'iframe',
    'target=',
    'color:red',
    'files/4',
  ])
    assert.ok(!clean.includes(banned), banned + ' survived: ' + clean);
  assert.ok(clean.includes('<p>Hello <b>there</b></p>'), clean);
  assert.ok(clean.includes('<h2 style="text-align:center">Big</h2>'), clean);
  assert.ok(clean.includes('<a href="https://example.com/a?b=1&amp;c=2">good</a>'), clean);
  assert.ok(
    clean.includes('<img src="/api/projects/2/email/files/5" alt="ours" width="560">'),
    clean,
  );
  assert.ok(clean.includes('cell'));
  // Nesting is repaired the way a browser would, and running it twice changes nothing.
  assert.equal(
    sanitizeEmailHtml('<p>one<p>two<ul><li>a<li>b</ul>'),
    '<p>one</p><p>two</p><ul><li>a</li><li>b</li></ul>',
  );
  assert.equal(sanitizeEmailHtml(clean, { projectId: 2 }), clean);
  assert.equal(
    htmlToText('<h2>Title</h2><ol><li>First</li><li>Second</li></ol>'),
    'TITLE\n\n1. First\n2. Second',
  );
  // Every block template still opens, as rich text.
  for (const template of emailTemplates) {
    const html = blocksToHtml(template.blocks);
    assert.ok(html.length > 20, template.id);
    assert.equal(sanitizeEmailHtml(html), html, template.id);
  }
});

test('attachments are allowlisted by type and size, kept per project and sent as real attachments', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('dana@pumps.example', false);
    const brief = await f.upload('brief.pdf', pdf());
    assert.equal(brief.status, 201, brief.text);
    assert.equal(brief.body.content_type, 'application/pdf');
    assert.equal(brief.body.data, undefined);
    assert.equal((await f.upload('tool.exe', Buffer.from('MZ....'))).status, 400);
    const renamed = await f.upload('invoice.pdf', Buffer.from('MZ not a pdf'));
    assert.equal(renamed.status, 400);
    assert.match(renamed.body.error, /does not match/);
    const huge = await f.upload('huge.pdf', pdf(10 * 1024 * 1024));
    assert.equal(huge.status, 413, huge.text);
    const image = await f.upload('diagram.png', png(1200, 600), 'image');
    assert.equal(image.status, 201, image.text);
    assert.equal(image.body.width, 1200);
    assert.equal((await f.upload('notes.txt', Buffer.from('plain words'), 'image')).status, 400);
    assert.equal((await f.upload('notes.txt', Buffer.from('plain words'))).status, 201);
    // Another project cannot read or send this project's file.
    const other = (await f.req('post', '/projects', { name: 'Other project' })).body as Project;
    assert.equal(
      (await f.req('get', `/projects/${other.id}/email/files/${brief.body.id}`)).status,
      404,
    );
    const download = await f.req('get', `${f.base}/email/files/${brief.body.id}`);
    assert.equal(download.status, 200);
    assert.match(
      String(download.headers['content-disposition']),
      /attachment; filename="brief.pdf"/,
    );

    // First email is plain text with no attachments; attachments are allowed from the second email on.
    const openerDoc = {
      to: lead.contact_email,
      subject: 'Quick note for {{company}}',
      html: '<p>Hi Dana, quick plain-text introduction before sending the brief.</p>',
    };
    const opener = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      ...openerDoc, reviewed: (await previewMessage(f.req, `${f.base}/leads/${lead.id}/email`, openerDoc))[0],
    });
    assert.equal(opener.status, 201, opener.text);
    f.nextDay();
    const sentDoc = {
      to: lead.contact_email,
      subject: 'The brief you asked for',
      html: '<p>Here is the brief for {{company}}.</p>',
      attachment_ids: [brief.body.id],
    };
    const sent = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      ...sentDoc, reviewed: (await previewMessage(f.req, `${f.base}/leads/${lead.id}/email`, sentDoc))[0],
    });
    assert.equal(sent.status, 201, sent.text);
    const message = f.messages[1];
    assert.equal(message.attachments?.length, 1);
    assert.equal(message.attachments![0].filename, 'brief.pdf');
    assert.equal(message.attachments![0].contentType, 'application/pdf');
    assert.ok(message.attachments![0].content.equals(pdf()));
    const history = (await f.req('get', `${f.base}/leads/${lead.id}/email/files`)).body;
    assert.equal(history[sent.body.id][0].filename, 'brief.pdf');

    // Twenty megabytes per message, however the files are split.
    const parts = [];
    for (let i = 0; i < 3; i++)
      parts.push((await f.upload(`part${i}.pdf`, pdf(7 * 1024 * 1024))).body.id);
    const tooBig = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      to: lead.contact_email,
      subject: 'Everything at once',
      html: '<p>All the files.</p>',
      attachment_ids: parts,
    });
    assert.equal(tooBig.status, 413, tooBig.text);
    // A file id from another project is refused as unavailable, never read across projects.
    const otherFile = await f.upload('other.pdf', pdf(), 'attachment', `/projects/${other.id}`);
    assert.equal(otherFile.status, 201, otherFile.text);
    const crossed = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      to: lead.contact_email,
      subject: 'Someone else’s file',
      html: '<p>Attached.</p>',
      attachment_ids: [otherFile.body.id],
    });
    assert.equal(crossed.status, 400);
    assert.equal(f.messages.length, 2);
  } finally {
    f.dispose();
  }
});

test('a rich-text email is sanitized, merged as text and rendered Outlook-safe, with inline images', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('dana@pumps.example', false, 'Pumps <b>&</b> Co');
    const image = (await f.upload('diagram.png', png(1200, 600), 'image')).body;
    const src = `/api/projects/${f.project.id}/email/files/${image.id}`;
    const html =
      '<h2>Hello {{contact_first_name}}</h2><p onclick="x()">A note for {{company}}.<script>alert(1)</script>' +
      ' <a href="javascript:alert(1)">bad link</a> <a href="https://example.com/book">Book a call</a></p>' +
      `<p><img src="${src}" alt="Pump diagram"></p><ul><li>Point one</li></ul>`;
    // First email is plain text; send a short opener so the second email exercises rich HTML + inline images.
    const openerDoc = {
      to: lead.contact_email,
      subject: 'Hello {{company}}',
      html: '<p>Hi {{contact_first_name}}, quick introduction before sending our diagram.</p>',
    };
    const opener = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      ...openerDoc, reviewed: (await previewMessage(f.req, `${f.base}/leads/${lead.id}/email`, openerDoc))[0],
    });
    assert.equal(opener.status, 201, opener.text);
    f.nextDay();
    const preview = await f.req('post', `${f.base}/leads/${lead.id}/email/preview`, {
      subject: 'For {{company}}',
      html,
    });
    assert.equal(preview.status, 200, preview.text);
    assert.match(preview.body.html, /data:image\/png;base64,/);
    assert.deepEqual(preview.body.missing_merge_fields, []);
    const sentDoc = {
      to: lead.contact_email,
      subject: 'For {{company}}',
      html,
    };
    const sent = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      ...sentDoc, reviewed: (await previewMessage(f.req, `${f.base}/leads/${lead.id}/email`, sentDoc))[0],
    });
    assert.equal(sent.status, 201, sent.text);
    const message = f.messages[1];
    assert.equal(message.subject, 'For Pumps <b>&</b> Co');
    assert.match(message.html, /<table role="presentation"/);
    for (const banned of ['<script', 'onclick', 'javascript:', '<style', 'class=', '{{'])
      assert.ok(!message.html.includes(banned), banned);
    // A lead field is text: its markup is escaped, never interpreted.
    assert.ok(message.html.includes('Pumps &lt;b&gt;&amp;&lt;/b&gt; Co'));
    assert.match(message.html, /<p style="[^"]*font-size:15px/);
    assert.match(message.html, new RegExp(`src="cid:file-${image.id}@innovista"`));
    assert.match(message.html, /width="560"/);
    const inline = message.attachments!.find((file) => file.cid);
    assert.equal(inline?.cid, `file-${image.id}@innovista`);
    assert.match(message.text, /HELLO DANA/);
    assert.match(message.text, /Book a call \(https:\/\/example.com\/book\)/);
    assert.match(message.text, /- Point one/);
    // A merge field that cannot be filled blocks the send.
    const missingDoc = {
      to: lead.contact_email,
      subject: 'Hello',
      html: '<p>Hello {{contact_role}}</p>',
    };
    const missing = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      ...missingDoc, reviewed: (await previewMessage(f.req, `${f.base}/leads/${lead.id}/email`, missingDoc))[0],
    });
    assert.equal(missing.status, 400);
    assert.match(missing.body.error, /contact_role/);
  } finally {
    f.dispose();
  }
});

test('a permanent SMTP rejection bounces the address, stops its sequence and suppresses it', async () => {
  let attempts = 0;
  const delivered: Parameters<Send>[1][] = [];
  const f = await fixture(async (_config, message) => {
    message.beforeSend?.();
    attempts++;
    if (message.to === 'gone@pumps.example') throw new RecipientRejected(message.to, 550);
    delivered.push(message);
  });
  try {
    await f.mailbox();
    const lead = await f.lead('gone@pumps.example');
    const funnel = await f.funnel();
    assert.equal(
      (await f.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, { lead_ids: [lead.id] }))
        .status,
      201,
    );
    await f.activate(funnel);
    await f.worker.tick(Date.now() + 100);
    const [enrollment] = await f.queue(funnel);
    assert.equal(enrollment.status, 'STOPPED');
    assert.equal(enrollment.stop_cause, 'BOUNCED');
    assert.match(enrollment.reason, /bounced/);
    const after = (await f.req('get', `${f.base}/leads/${lead.id}`)).body as Lead;
    assert.equal(after.outreach_status, 'BOUNCED');
    assert.match(after.emails![0].error, /rejected this address permanently/);
    assert.ok(after.outreach_events?.some((event) => event.outcome === 'BOUNCED'));
    assert.equal(after.status, lead.status);
    assert.ok(
      f.db.prepare("SELECT 1 FROM email_suppressions WHERE recipient='gone@pumps.example'").get(),
    );
    // Nothing more is attempted: not the follow-ups, not a hand-written email.
    await f.worker.tick(Date.now() + 30 * day);
    const direct = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      to: lead.contact_email,
      subject: 'Trying again',
      body: 'This must be refused because the address bounced.',
    });
    assert.equal(direct.status, 409);
    assert.match(direct.body.error, /bounced/);
    assert.equal(attempts, 1);
    const progress = ((await f.req('get', `${f.base}/funnels`)).body.funnels as Funnel[])[0]
      .progress!;
    assert.equal(progress.bounced, 1);
  } finally {
    f.dispose();
  }
});

test('a refused copy still counts as a sent email, and the team is told', async () => {
  const f = await fixture(async (_config, message) => {
    message.beforeSend?.();
    return { copyRefused: true };
  });
  try {
    await f.mailbox();
    const lead = await f.lead('buyer@pumps.example');
    const sent = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      to: lead.contact_email,
      subject: 'A question about pumps',
      body: 'Would a short call next week suit you?',
    });
    assert.ok(sent.status < 300, sent.text);
    const row = f.db
      .prepare('SELECT status,error FROM email_deliveries WHERE lead_id=?')
      .get(lead.id) as { status: string; error: string };
    assert.deepEqual({ ...row }, { status: 'SENT', error: '' });
    const { title } = f.db
      .prepare("SELECT title FROM notifications WHERE lead_id=? AND title LIKE 'Email sent%'")
      .get(lead.id) as { title: string };
    // First, so a long subject cannot cut it off.
    assert.match(title, /^Email sent, but the copy address refused its copy: A question/);
    assert.doesNotMatch(title, /owner@example\.com/);
  } finally {
    f.dispose();
  }
});

test('the transport reports a 5xx RCPT refusal as a rejected recipient, never with the server text', async (t) => {
  let result: unknown = {};
  let failure: unknown = null;
  t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async () => {
      if (failure) throw failure;
      return result;
    },
    close: () => {},
  }));
  const config: SmtpConfig = {
    project_id: 1,
    host: '8.8.8.8',
    port: 587,
    secure: false,
    username: 'research@example.com',
    password: 'test-only',
    from_email: 'research@example.com',
    from_name: 'QA Research',
    reply_to: '',
    copy_to: 'owner@example.com',
    signature: '',
    configured: true,
    has_password: true,
  };
  const message = {
    to: 'gone@pumps.example',
    bcc: 'owner@example.com',
    subject: 'QA',
    text: 'Test',
    html: '<p>Test</p>',
    replyTo: 'research@example.com',
  };
  const refusal = {
    code: 'EENVELOPE',
    command: 'RCPT TO',
    responseCode: 550,
    recipient: 'gone@pumps.example',
    response: '550 5.1.1 secret-detail no such user',
  };
  // The copy address took it, the recipient did not.
  result = {
    accepted: ['owner@example.com'],
    rejected: ['gone@pumps.example'],
    rejectedErrors: [refusal],
  };
  await assert.rejects(sendMail(config, message), (error: unknown) => {
    assert.ok(error instanceof RecipientRejected);
    assert.equal(error.responseCode, 550);
    assert.ok(!error.message.includes('secret-detail'));
    return true;
  });
  // The recipient took it, the copy address did not (a full mailbox): it was sent.
  result = {
    accepted: ['gone@pumps.example'],
    rejected: ['owner@example.com'],
    rejectedErrors: [{ ...refusal, recipient: 'owner@example.com' }],
  };
  assert.deepEqual(await sendMail(config, message), { copyRefused: true });
  result = { accepted: ['gone@pumps.example', 'owner@example.com'], rejected: [] };
  assert.equal(await sendMail(config, message), undefined);
  // Neither confirmed nor refused for good: not a confirmed send.
  result = { accepted: ['owner@example.com'], rejected: ['gone@pumps.example'] };
  await assert.rejects(sendMail(config, message));
  // Every recipient refused: nodemailer throws instead.
  failure = Object.assign(new Error("Can't send mail - all recipients were rejected"), {
    code: 'EENVELOPE',
    command: 'RCPT TO',
    responseCode: 550,
    rejectedErrors: [refusal],
  });
  await assert.rejects(sendMail(config, message), RecipientRejected);
  // A temporary refusal is not a bounce: it stays an unconfirmed delivery.
  failure = Object.assign(new Error('try later'), {
    code: 'EENVELOPE',
    command: 'RCPT TO',
    responseCode: 451,
    rejectedErrors: [{ ...refusal, responseCode: 451 }],
  });
  await assert.rejects(sendMail(config, message), (error: unknown) => {
    assert.ok(!(error instanceof RecipientRejected));
    assert.match(String((error as Error).message), /mail server rejected/);
    return true;
  });
});

/** A delivery-status notification as Gmail sends it, about one of our messages. */
function dsn(recipient: string, originalId: string, action = 'failed', status = '5.1.1') {
  return Buffer.from(
    [
      'From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
      'To: research@example.com',
      'Subject: Delivery Status Notification (Failure)',
      'Message-ID: <dsn-' + Math.random().toString(36).slice(2) + '@mx.example>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/report; report-type=delivery-status;',
      '\tboundary="b1"',
      '',
      '--b1',
      'Content-Type: text/plain; charset=UTF-8',
      '',
      "Your message wasn't delivered to " + recipient + ' because the address could not be found.',
      '',
      '--b1',
      'Content-Type: message/delivery-status',
      '',
      'Reporting-MTA: dns; googlemail.com',
      '',
      'Final-Recipient: rfc822; ' + recipient,
      'Action: ' + action,
      'Status: ' + status,
      'Diagnostic-Code: smtp; 550 5.1.1 The email account does not exist.',
      '',
      '--b1',
      'Content-Type: message/rfc822',
      '',
      'Message-ID: ' + originalId,
      'From: Research Team <research@example.com>',
      'To: missing@pumps.example',
      'Subject: Hello',
      '',
      'Hello.',
      '--b1--',
      '',
    ].join('\r\n'),
  );
}
async function received(source: Buffer, uid: number) {
  return parseReceived({
    seq: uid,
    uid,
    size: source.length,
    source,
    internalDate: new Date(),
    envelope: {
      from: [{ address: 'mailer-daemon@googlemail.com', name: 'Mail Delivery Subsystem' }],
      to: [{ address: 'research@example.com' }],
      subject: 'Delivery Status Notification (Failure)',
    },
  } as FetchMessageObject);
}

test('a bounce report arriving in the project inbox stops the sequence, suppresses and marks the lead', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    await f.incoming();
    const lead = await f.lead('missing@pumps.example');
    const funnel = await f.funnel();
    await f.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, { lead_ids: [lead.id] });
    await f.activate(funnel);
    await f.worker.tick(Date.now() + 100);
    assert.equal(f.messages.length, 1);
    const original = f.messages[0].messageId!;

    // A delay is not a bounce.
    const delayed = detectBounce(
      dsn('missing@pumps.example', original, 'delayed', '4.4.7').toString('latin1'),
      {
        from_email: 'mailer-daemon@googlemail.com',
        subject: 'Delivery delayed',
      },
    );
    assert.equal(delayed?.permanent, false);
    // A plain-text daemon report counts only when it says so and names the address.
    const plain = detectBounce(
      'Subject: failure notice\r\n\r\nSorry, we were unable to deliver your message to the following address.\r\n\r\n<missing@pumps.example>: 550 5.1.1 user unknown\r\n\r\n--- Below this line is a copy of the message.\r\n\r\nReceived: by mx\r\nMessage-ID: ' +
        original +
        '\r\nTo: missing@pumps.example\r\n',
      { from_email: 'MAILER-DAEMON@mx.example', subject: 'failure notice' },
    );
    assert.equal(plain?.permanent, true);
    assert.deepEqual(plain?.mentioned, ['missing@pumps.example']);
    assert.deepEqual(plain?.original_message_ids, [original]);
    // An ordinary message is not a report at all.
    assert.equal(
      detectBounce('Subject: Hi\r\n\r\nThanks!', {
        from_email: 'dana@pumps.example',
        subject: 'Hi',
      }),
      undefined,
    );
    // A report about the copy address quotes our message but must not touch the lead.
    const copy = await received(dsn('owner@example.com', original), 1);
    assert.equal(copy.bounce?.permanent, true);
    assert.deepEqual(copy.bounce?.recipients, ['owner@example.com']);
    f.state.batch = { uid_validity: '1', last_uid: 1, messages: [copy] };
    assert.equal((await f.req('post', `${f.base}/mailbox/sync`)).status, 200);
    assert.equal((await f.queue(funnel))[0].status, 'QUEUED');
    assert.ok(
      !f.db
        .prepare("SELECT 1 FROM email_suppressions WHERE recipient='missing@pumps.example'")
        .get(),
    );

    const report = await received(dsn('missing@pumps.example', original), 2);
    assert.equal(report.bounce?.permanent, true);
    assert.deepEqual(report.bounce?.original_message_ids, [original]);
    f.state.batch = { uid_validity: '1', last_uid: 2, messages: [report] };
    const sync = await f.req('post', `${f.base}/mailbox/sync`);
    assert.equal(sync.body.received, 1);
    const [enrollment] = await f.queue(funnel);
    assert.equal(enrollment.status, 'STOPPED');
    assert.equal(enrollment.stop_cause, 'BOUNCED');
    const after = (await f.req('get', `${f.base}/leads/${lead.id}`)).body as Lead;
    assert.equal(after.outreach_status, 'BOUNCED');
    assert.equal(after.status, lead.status);
    assert.ok(
      f.db
        .prepare("SELECT 1 FROM email_suppressions WHERE recipient='missing@pumps.example'")
        .get(),
    );
    // The report is filed with the lead it was about, not treated as a reply.
    const incoming = (await f.req('get', `${f.base}/leads/${lead.id}/incoming`)).body;
    assert.equal(incoming.length, 1);
    assert.match(incoming[0].notice, /Delivery failure report/);
    assert.ok(!after.outreach_events?.some((event) => event.outcome === 'REPLIED'));
    await f.worker.tick(Date.now() + 30 * day);
    assert.equal(f.messages.length, 1);
    const draft = (await f.req('get', `${f.base}/leads/${lead.id}/email/draft`)).body;
    assert.equal(draft.bounced.recipient, 'missing@pumps.example');
  } finally {
    f.dispose();
  }
});

test('stop-on-reply is a per-funnel option: on by default, and off keeps the sequence going', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    await f.incoming();
    const stops = await f.funnel({ name: 'Stops on reply' });
    const continues = await f.funnel({ name: 'Keeps going', stop_on_reply: false });
    assert.equal(stops.stop_on_reply, true);
    assert.equal(continues.stop_on_reply, false);
    const first = await f.lead('first@pumps.example');
    const second = await f.lead('second@pumps.example');
    await f.req('post', `${f.base}/funnels/${stops.id}/enrollments`, { lead_ids: [first.id] });
    await f.req('post', `${f.base}/funnels/${continues.id}/enrollments`, { lead_ids: [second.id] });
    await f.activate(stops);
    await f.activate(continues);
    const start = Date.now() + 100;
    await f.worker.tick(start);
    await f.worker.tick(start + 60_000);
    assert.equal(f.messages.length, 2);
    const reply = (to: string, uid: number): ReceivedMail => ({
      uid,
      message_id: `<reply-${uid}@pumps.example>`,
      references: [f.messages.find((m) => m.to === to)!.messageId!],
      from_email: to,
      from_name: 'Customer',
      to_email: 'research@example.com',
      subject: 'Re: Hello',
      body: 'Thanks, tell me more.',
      received_at: new Date(Date.now() + 1000).toISOString(),
      attachment_count: 0,
      notice: '',
    });
    f.state.batch = {
      uid_validity: '1',
      last_uid: 2,
      messages: [reply('first@pumps.example', 1), reply('second@pumps.example', 2)],
    };
    assert.equal((await f.req('post', `${f.base}/mailbox/sync`)).body.received, 2);
    assert.equal((await f.queue(stops))[0].status, 'REPLIED');
    const [going] = await f.queue(continues);
    assert.equal(going.status, 'QUEUED');
    assert.equal(
      ((await f.req('get', `${f.base}/leads/${second.id}`)).body as Lead).outreach_status,
      'REPLIED',
    );
    await f.worker.tick(going.next_send_at + 120_000);
    assert.equal(f.messages.length, 3);
    assert.equal(f.messages[2].to, 'second@pumps.example');
    assert.equal(f.messages[2].subject, 'Following up');
    // A response recorded by hand always stops it.
    await f.req('post', `${f.base}/leads/${second.id}/outreach-events`, {
      outcome: 'REPLIED',
      notes: 'They asked us to wait.',
    });
    assert.equal((await f.queue(continues))[0].status, 'REPLIED');
  } finally {
    f.dispose();
  }
});

test('the composer offers every campaign plus a one-off email and pre-selects by fit score', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const high = await f.funnel({ name: 'High-quality campaign', fit_band: 'HIGH' });
    const email = await f.funnel({ name: 'Email campaign', fit_band: 'EMAIL' });
    await f.funnel({ name: 'Any score' });
    const best = await f.lead('best@pumps.example');
    assert.equal(best.score, 100);
    const offer = (await f.req('get', `${f.base}/leads/${best.id}/email/draft`)).body;
    assert.equal(offer.campaigns.length, 3);
    assert.equal(offer.suggested.funnel_id, high.id);
    assert.match(offer.campaigns[0].steps[0].html, /<p>/);
    assert.equal(offer.mailbox.from_email, 'research@example.com');
    f.state.matches = 3;
    const good = await f.lead('good@pumps.example');
    assert.equal(good.score, 75);
    assert.equal(
      (await f.req('get', `${f.base}/leads/${good.id}/email/draft`)).body.suggested.funnel_id,
      email.id,
    );
    f.state.matches = 1;
    const weak = await f.lead('weak@pumps.example');
    const weakOffer = (await f.req('get', `${f.base}/leads/${weak.id}/email/draft`)).body;
    assert.equal(weakOffer.suggested.funnel_id, null);
    assert.match(weakOffer.suggested.reason, /below 50/);
    // Not qualified: every campaign says why it cannot start, so one-off is the only choice.
    assert.ok(weakOffer.campaigns.every((campaign: { blocked: string }) => campaign.blocked));
    // The rule itself.
    const campaigns = [
      { id: 1, fit_band: 'HIGH' as const, status: 'DRAFT' as const },
      { id: 2, fit_band: 'HIGH' as const, status: 'ACTIVE' as const },
      { id: 3, fit_band: 'EMAIL' as const, status: 'ACTIVE' as const, blocked: 'Not qualified.' },
    ];
    assert.equal(suggestCampaign({ score: 91 }, campaigns).funnel_id, 2);
    assert.equal(suggestCampaign({ score: 91, status: 'NEEDS_REVIEW' }, campaigns).funnel_id, null);
    assert.equal(suggestCampaign({ score: 91, outreach_hold: 'NEEDS_REVIEW' }, campaigns).funnel_id, null);
    assert.equal(suggestCampaign({ score: 64 }, campaigns).funnel_id, null);
    assert.match(suggestCampaign({ score: 64 }, campaigns).reason, /Not qualified/);
    assert.equal(suggestCampaign({ score: 91, stale: true }, campaigns).funnel_id, null);
    assert.equal(suggestCampaign({ score: null }, campaigns).funnel_id, null);
  } finally {
    f.dispose();
  }
});

test('sending the first email starts the chosen campaign with its follow-ups at the chosen times', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const funnel = await f.funnel({ name: 'High-quality campaign', fit_band: 'HIGH' });
    await f.activate(funnel);
    const lead = await f.lead('dana@pumps.example');
    const url = `${f.base}/leads/${lead.id}/email`;
    await f.req('put', url + '/draft', {
      revision: 0,
      to: lead.contact_email,
      subject: 'Hi',
      preview_text: '',
      html: '<p>Hi</p>',
    });
    const followups = [
      new Date(Date.now() + 2 * day).toISOString(),
      new Date(Date.now() + 5 * day).toISOString(),
    ];
    const opener = {
      to: lead.contact_email,
      subject: 'A question for {{company}}',
      html: '<p>Hello {{contact_first_name}}, a question about your pumps.</p>',
      funnel_id: funnel.id,
      followups,
      clear_draft: true,
    };
    const message = { ...opener, reviewed: (await previewMessage(f.req, url, opener))[0] };
    const hold = f.db.prepare('UPDATE leads SET outreach_hold=? WHERE project_id=? AND id=?');
    hold.run('NEEDS_REVIEW', f.project.id, lead.id);
    const held = await f.req('post', url, { ...message, funnel_id: null, followups: [] });
    assert.equal(held.status, 409, held.text);
    assert.match(held.body.error, /Review before more outreach/);
    assert.equal(f.messages.length, 0);
    hold.run(null, f.project.id, lead.id);
    // Checked before anything is sent: another address, or follow-ups too close together.
    const elsewhere = await f.req('post', url, { ...message, to: 'someone@else.example' });
    assert.equal(elsewhere.status, 400);
    const crowded = await f.req('post', url, {
      ...message,
      followups: [new Date(Date.now() + 3_600_000).toISOString(), followups[1]],
    });
    assert.equal(crowded.status, 400);
    assert.match(crowded.body.error, /12 hours/);
    assert.equal(f.messages.length, 0);

    const sent = await f.req('post', url, message);
    assert.equal(sent.status, 201, sent.text);
    assert.equal(sent.body.campaign.funnel_id, funnel.id);
    assert.equal(f.messages.length, 1);
    assert.match(f.messages[0].subject, /Pump Company/);
    const [enrollment] = await f.queue(funnel);
    assert.equal(enrollment.status, 'QUEUED');
    assert.equal(enrollment.next_step, 1);
    assert.equal(enrollment.next_send_at, Date.parse(followups[0]));
    assert.equal((await f.req('get', url + '/draft')).body.saved.document, null);
    // The follow-ups leave at the times chosen, not at the funnel's own delays.
    await f.worker.tick(Date.parse(followups[0]) - 1000);
    assert.equal(f.messages.length, 1);
    await f.worker.tick(Date.parse(followups[0]));
    assert.equal(f.messages.length, 2);
    assert.equal(f.messages[1].subject, 'Following up');
    assert.equal((await f.queue(funnel))[0].next_send_at, Date.parse(followups[1]));
    // The same campaign cannot be started twice, and nothing is sent when it is refused.
    const again = await f.req('post', url, { ...message, followups: undefined });
    assert.equal(again.status, 409);
    assert.equal(f.messages.length, 2);
    // A lead that cannot follow on is refused before its first message.
    const unqualified = await f.lead('new@pumps.example', false);
    const refused = await f.req('post', `${f.base}/leads/${unqualified.id}/email`, {
      ...message,
      to: unqualified.contact_email,
    });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /current, qualified result/);
    assert.equal(f.messages.length, 2);
  } finally {
    f.dispose();
  }
});

test('archiving hides a lead, stops its sequences and is reversible; archiving below 50 needs confirming', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('closed@pumps.example');
    const funnel = await f.funnel();
    await f.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, { lead_ids: [lead.id] });
    assert.equal(
      (await f.req('post', `${f.base}/leads/${lead.id}/archive`, { reason: 'OTHER', note: '' }))
        .status,
      400,
    );
    const archived = await f.req('post', `${f.base}/leads/${lead.id}/archive`, {
      reason: 'COMPANY_CLOSED',
    });
    assert.equal(archived.status, 200, archived.text);
    assert.equal(archived.body.archived_reason, 'Company closed');
    const list = (await f.req('get', `${f.base}/leads`)).body;
    assert.ok(!list.leads.some((row: Lead) => row.id === lead.id));
    const shelf = (await f.req('get', `${f.base}/leads?archived=only`)).body;
    assert.deepEqual(
      shelf.leads.map((row: Lead) => row.id),
      [lead.id],
    );
    assert.equal((await f.req('get', `${f.base}/archive`)).body.total, 1);
    const [enrollment] = await f.queue(funnel);
    assert.equal(enrollment.status, 'STOPPED');
    assert.equal(enrollment.stop_cause, 'ARCHIVED');
    // Nothing is deleted: the record is still there, and cannot be emailed while archived.
    const detail = (await f.req('get', `${f.base}/leads/${lead.id}`)).body as Lead;
    assert.equal(detail.archived_reason, 'Company closed');
    assert.equal(detail.status, lead.status);
    const blocked = await f.req('post', `${f.base}/leads/${lead.id}/email`, {
      to: lead.contact_email,
      subject: 'Hello there',
      body: 'This is long enough to be sent if the lead were not archived.',
    });
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error, /archived/);
    const other = (await f.req('post', '/projects', { name: 'Other project' })).body as Project;
    assert.equal(
      (await f.req('post', `/projects/${other.id}/leads/${lead.id}/restore`, {})).status,
      404,
    );
    assert.equal((await f.req('post', `${f.base}/leads/${lead.id}/restore`, {})).status, 200);
    assert.ok(
      (await f.req('get', `${f.base}/leads`)).body.leads.some((row: Lead) => row.id === lead.id),
    );

    f.state.matches = 1;
    await f.lead('low1@pumps.example');
    await f.lead('low2@pumps.example');
    const preview = (await f.req('get', `${f.base}/archive/below-50`)).body;
    assert.equal(preview.count, 2);
    assert.ok(preview.leads.every((row: { score: number }) => row.score < 50));
    assert.equal(
      (await f.req('post', `${f.base}/archive/below-50`, { confirm: true, expected: 1 })).status,
      409,
    );
    assert.equal((await f.req('post', `${f.base}/archive/below-50`, { expected: 2 })).status, 400);
    const bulk = await f.req('post', `${f.base}/archive/below-50`, { confirm: true, expected: 2 });
    assert.equal(bulk.body.archived, 2);
    assert.equal((await f.req('get', `${f.base}/leads`)).body.total, 1);
    const shelved = (await f.req('get', `${f.base}/archive`)).body.leads;
    assert.ok(
      shelved.every((row: { archived_reason: string }) => row.archived_reason === 'Score below 50'),
    );
  } finally {
    f.dispose();
  }
});

test('opening the email tab saves a draft at once: rich text, campaign and files, listed under My drafts', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('dana@pumps.example', false);
    const file = (await f.upload('brief.pdf', pdf())).body;
    const url = `${f.base}/leads/${lead.id}/email/draft`;
    const saved = await f.req('put', url, {
      revision: 0,
      to: lead.contact_email,
      subject: 'Draft subject',
      preview_text: '',
      html: '<p onclick="x()">Hi</p><script>alert(1)</script>',
      funnel_id: null,
      attachment_ids: [file.id],
      followups: [],
    });
    assert.equal(saved.status, 200, saved.text);
    const opened = (await f.req('get', url)).body;
    assert.equal(opened.saved.document.html, '<p>Hi</p>');
    assert.deepEqual(
      opened.files.map((meta: { id: number }) => meta.id),
      [file.id],
    );
    const drafts = (await f.req('get', `${f.base}/mailbox?folder=drafts`)).body;
    assert.equal(drafts.items[0].subject, 'Draft subject');
    // A draft from the block editor opens as rich text.
    await f.req('put', url, {
      revision: 1,
      to: lead.contact_email,
      subject: 'Old',
      preview_text: '',
      blocks: [{ type: 'text', text: 'Written with blocks.', align: 'left' }],
    });
    assert.equal((await f.req('get', url)).body.saved.document.html, '<p>Written with blocks.</p>');
    assert.equal((await f.req('delete', url)).body.document, null);
  } finally {
    f.dispose();
  }
});

test('Improve with AI returns a sanitized suggestion and never sends or saves anything', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('dana@pumps.example', false);
    const image = (await f.upload('diagram.png', png(), 'image')).body;
    const src = `/api/projects/${f.project.id}/email/files/${image.id}`;
    const url = `${f.base}/leads/${lead.id}/email/improve`;
    f.state.suggestion = {
      subject: 'A clearer\r\nsubject',
      html: '<p>Improved note for {{company}}.</p><script>alert(1)</script><img src="https://tracker.example/p.png" onerror="x()">',
      notes: 'Shorter and clearer.',
    };
    const improved = await f.req('post', url, {
      subject: 'Hello',
      html: `<p>hello this is my note for {{company}}</p><p><img src="${src}" alt="Diagram"></p>`,
    });
    assert.equal(improved.status, 200, improved.text);
    assert.equal(improved.body.subject, 'A clearer subject');
    assert.ok(!improved.body.html.includes('<script'));
    assert.ok(!improved.body.html.includes('onerror'));
    assert.ok(improved.body.html.includes('{{company}}'));
    // The author's image survives even though the suggestion dropped it.
    assert.ok(improved.body.html.includes(src));
    assert.equal(f.messages.length, 0);
    assert.equal(
      (await f.req('get', `${f.base}/leads/${lead.id}/email/draft`)).body.saved.document,
      null,
    );
    f.state.suggestion = { nonsense: true };
    assert.equal((await f.req('post', url, { html: '<p>Some text</p>' })).status, 502);
    assert.equal((await f.req('post', url, { html: '<p> </p>' })).status, 400);
  } finally {
    f.dispose();
  }
});

test('Check fields fills in real values, keeps people out of AI and still answers when AI is down', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('dana@pumps.example', false);
    const url = `${f.base}/leads/${lead.id}/email/check-fields`;
    const body = {
      subject: 'For {{company}}',
      preview_text: '',
      html: '<p>Hello {{contact_first_name|there}},</p><p>We help {{industry|local}} firms, {{contact_email}}.</p>',
    };
    const field = (await f.req('get', `${f.base}/leads/${lead.id}/email/draft`)).body;
    assert.equal(field.merge_values.contact_email, 'dana@pumps.example');
    f.state.checked = { lines: [{ id: 'L1', html: 'We help local companies too, {{contact_email}}.' }] };
    const checked = await f.req('post', url, body);
    assert.equal(checked.status, 200, checked.text);
    assert.ok(!JSON.stringify(f.state.checkInput).includes('dana@pumps.example'));
    assert.match(checked.body.html, /Hello \{\{contact_first_name\|there\}\},/);
    assert.ok(!checked.body.html.includes('{{industry'));
    assert.equal(checked.body.subject, 'For {{company}}');

    f.state.checked = new AiUnavailable('unreachable');
    const down = await f.req('post', url, body);
    assert.equal(down.status, 200, down.text);
    assert.match(down.body.warning, /AI could not check the email just now/);
    assert.ok(!down.body.html.includes('{{industry'));
    assert.equal((await f.req('post', url, { html: '<p>Hello {{company}}</p>' })).status, 400);
    assert.equal(f.messages.length, 0);
  } finally {
    f.dispose();
  }
});

test('a prompt rewrites with DNA answers, and the result can become a template with fields', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('dana@pumps.example', false);
    const { db } = f;
    const run = db
      .prepare(
        `INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at)
         VALUES(?,?,'[]','[]','x','x','Admin','2026-12-23T00:00:00.000Z')`,
      )
      .run(f.project.id, lead.id).lastInsertRowid;
    const page = db
      .prepare(
        `INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
         SELECT project_id,id,'website',website,'Booking. This page does not exist.','h',? FROM leads WHERE id=?`,
      )
      .run(new Date().toISOString(), lead.id).lastInsertRowid;
    db.prepare(
      `INSERT INTO dna_answers(run_id,question_id,question_key,answer,found,evidence_json)
       VALUES(?,1,'weak','The booking page is missing.',1,?)`,
    ).run(run, JSON.stringify([{ source_id: page, quote: 'This page does not exist.' }]));
    const email = `${f.base}/leads/${lead.id}/email`;
    const draft = (await f.req('get', email + '/draft')).body;
    assert.equal(draft.merge_values.dna_weak, 'The booking page is missing.');
    const library = (await f.req('get', `${f.base}/templates?composer=1`)).body;
    assert.ok(library.merge_fields.includes('dna_weak'));
    assert.equal(library.dna_questions.dna_weak, 'What is weak?');

    f.state.suggestion = { subject: 'Booking', html: '<p>Your booking page is missing.</p>', notes: '' };
    const improved = await f.req('post', email + '/improve', {
      subject: 'Hello',
      html: '<p>We noticed this. {{dna_weak}}</p>',
      instruction: 'Open with the gap.',
      service: 'Websites',
    });
    assert.equal(improved.status, 200, improved.text);
    const sent = JSON.stringify(f.state.improveInput);
    assert.match(sent, /Open with the gap/);
    assert.match(sent, /Websites/);
    // The rewrite works on the real words, not on the field.
    assert.ok(!sent.includes('{{dna_weak}}'));
    assert.ok(!sent.includes('dana@pumps.example'));

    const company = draft.merge_values.company;
    f.state.template = { lines: [{ id: 'L1', html: 'We noticed this at {{company}}. {{dna_weak}}' }] };
    const template = await f.req('post', email + '/as-template', {
      subject: 'For ' + company,
      html: `<p>We noticed this at ${company}. The booking page is missing.</p>`,
    });
    assert.equal(template.status, 200, template.text);
    assert.equal(template.body.subject, 'For {{company}}');
    assert.match(template.body.html, /at \{\{company\}\}\. \{\{dna_weak\}\}/);
    assert.ok(!JSON.stringify(f.state.templateInput).includes('dana@pumps.example'));

    // Formatting inside an address does not carry it past the screen, and the sender's name stays here.
    const hidden = await f.req('post', email + '/as-template', {
      subject: 'Hello',
      html: '<p>Write to <strong>dana</strong>@pumps.example today.</p><p>Or <a href="https://example.net/">dana</a>@pumps.example.</p><p>Compose a reply?</p><p>Compose</p><p>Regards, Compose Administrator</p>',
    });
    assert.equal(hidden.status, 200, hidden.text);
    const given = JSON.stringify(f.state.templateInput);
    assert.ok(!given.includes('pumps.example'), given);
    assert.ok(!given.includes('Compose Administrator'), given);
    assert.match(hidden.body.html, /<p>Compose a reply\?<\/p>\s*<p>\{\{sender_name\}\}<\/p>/);
    assert.match(hidden.body.html, /Regards, \{\{sender_name\}\}/);

    // A reworded question does not take over the old answer.
    db.prepare('UPDATE dna_runs SET questions_json=? WHERE id=?').run(
      JSON.stringify([{ id: 1, key: 'weak', question: 'What was weak last year?' }]),
      run,
    );
    assert.equal((await f.req('get', email + '/draft')).body.merge_values.dna_weak, undefined);

    const saved = await f.req('post', `${f.base}/templates`, {
      name: 'Gap first',
      purpose: 'first_email',
      subject: template.body.subject,
      html: template.body.html,
      service: 'Websites',
      ai_prompt: 'Open with the gap.',
    });
    assert.equal(saved.status, 201, saved.text);
    assert.equal(saved.body.ai_prompt, 'Open with the gap.');
    // A page opened before prompts existed does not send one, and must not wipe it.
    const { ai_prompt: _prompt, ...older } = saved.body;
    const edited = await f.req('put', `${f.base}/templates/${saved.body.id}`, {
      name: older.name,
      purpose: older.purpose,
      subject: 'A new subject',
      html: older.html,
      service: older.service,
    });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.body.ai_prompt, 'Open with the gap.');
    assert.equal(f.messages.length, 0);
  } finally {
    f.dispose();
  }
});

test('a saved template keeps its image, and a campaign built from it sends the image inline', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const image = (await f.upload('diagram.png', png(300, 200), 'image')).body;
    const brief = (await f.upload('brief.pdf', pdf())).body;
    const src = `/api/projects/${f.project.id}/email/files/${image.id}`;
    const template = await f.req('post', `${f.base}/email/templates`, {
      name: 'With diagram',
      category: 'outreach',
      subject: 'A diagram for {{company}}',
      html: `<p>Hello {{company}}</p><p><img src="${src}" alt="Diagram"></p><script>x</script>`,
    });
    assert.equal(template.status, 201, template.text);
    const library = (await f.req('get', `${f.base}/email/templates`)).body.templates;
    assert.equal(library[0].name, 'With diagram');
    assert.ok(library[0].html.includes(src));
    assert.ok(!library[0].html.includes('<script'));
    assert.ok(library.some((t: { name: string }) => t.name === 'Last email · final follow-up'));
    const missing = await f.req('post', `${f.base}/funnels`, {
      name: 'Broken',
      steps: [
        {
          delay_days: 0,
          subject: 'Hi',
          body: '',
          html: `<p>Hi</p><p><img src="${src}9" alt=""></p>`,
        },
      ],
    });
    assert.equal(missing.status, 400);
    const funnel = await f.funnel({
      name: 'Diagram campaign',
      steps: [
        {
          delay_days: 0,
          subject: 'Quick note for {{company}}',
          body: 'Hello {{company}}, quick plain-text introduction before sharing our diagram.',
        },
        {
          delay_days: 1,
          subject: library[0].subject,
          body: '',
          html: library[0].html,
          attachment_ids: [brief.id],
        },
      ],
    });
    const lead = await f.lead('dana@pumps.example');
    await f.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, { lead_ids: [lead.id] });
    await f.activate(funnel);
    const t0 = Date.now() + 100;
    await f.worker.tick(t0);
    const [afterFirst] = await f.queue(funnel);
    await f.worker.tick(afterFirst.next_send_at + 60_000);
    const sent = f.messages[1];
    assert.match(sent.html, new RegExp(`cid:file-${image.id}@innovista`));
    assert.deepEqual(
      sent.attachments!.map((file) => [file.filename, Boolean(file.cid)]),
      [
        ['diagram.png', true],
        ['brief.pdf', false],
      ],
    );
    assert.match(sent.text, /Hello Pump Company/);
  } finally {
    f.dispose();
  }
});

test('unfilledPlaceholders detects common placeholder shapes without flagging URLs, emails or Arabic text', () => {
  const cases: Array<[string, string[]]> = [
    ['Hi [Your name], quick question.', ['[Your name]']],
    ['Hello {company} team', ['{company}']],
    ['Hello {two words} and {step-1_a}', ['{two words}', '{step-1_a}']],
    ['Hello {{company}} and {{first_name|there}}', []],
    ['Quick question for <First name>', ['<First name>']],
    ['Meet <Your Company Name Here>', ['<Your Company Name Here>']],
    ['Name <a@b.com>', []],
    ['See https://example.com/[path] for details', []],
    ['Read [our guide](https://example.com/guide) now', []],
    ['See [https://example.com] and footnote [1]', []],
    ['Please check <tbd> and {xx} and <your name>', ['<tbd>', '{xx}', '<your name>']],
    [
      'Draft: [Lorem ipsum dolor sit amet consectetur adipiscing elit sed do]',
      ['[Lorem ipsum dolor sit amet consectetur adipiscing elit sed do]'],
    ],
    ['Hi [Insert name], again [Insert name] from {company}', ['[Insert name]', '{company}']],
    ['مرحبا بكم في دبي، يسعدنا التواصل معكم حول خدماتنا', []],
    ['We help <50 teams; 5 < 10 and 20 > 15', []],
  ];
  assert.equal(cases.length, 15);
  for (const [input, expected] of cases) {
    assert.deepEqual(unfilledPlaceholders(input), expected, input);
  }
});

test('composer refuses unfilled placeholders in plain text, HTML, blocks and subject without reserving delivery', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('dana@pumps.example');
    const url = `${f.base}/leads/${lead.id}/email`;

    // 1. Plain-text send with [Your name] -> 400, no SENT email_messages, no email_deliveries.
    const plain = await f.req('post', url, {
      to: lead.contact_email,
      subject: 'Hello from our team',
      body: 'Hi [Your name], I wanted to share a brief idea for your pump line.',
    });
    assert.equal(plain.status, 400, plain.text);
    assert.equal(plain.body.error, 'Replace the placeholder before sending: [Your name]');
    assert.equal(
      (
        f.db
          .prepare("SELECT COUNT(*) n FROM email_messages WHERE project_id=? AND status='SENT'")
          .get(f.project.id) as { n: number }
      ).n,
      0,
    );
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM email_deliveries').get() as { n: number }).n,
      0,
    );

    // 2. HTML send with {company} in a paragraph -> 400.
    const html = await f.req('post', url, {
      to: lead.contact_email,
      subject: 'Pump engineering idea',
      html: '<p>Hello team at {company}, we noticed your industrial pump line.</p>',
    });
    assert.equal(html.status, 400, html.text);
    assert.equal(html.body.error, 'Replace the placeholder before sending: {company}');

    // Blocks send with [Company] -> 400.
    const blocksSend = await f.req('post', url, {
      to: lead.contact_email,
      subject: 'Pump engineering idea',
      blocks: [
        {
          type: 'text',
          text: 'Hello team at [Company], we noticed your industrial pump line.',
          align: 'left',
        },
      ],
    });
    assert.equal(blocksSend.status, 400, blocksSend.text);
    assert.equal(blocksSend.body.error, 'Replace the placeholder before sending: [Company]');

    // 3. Subject with <First name> -> 400.
    const subject = await f.req('post', url, {
      to: lead.contact_email,
      subject: 'Quick question for <First name>',
      body: 'We reviewed your engineering site and had a short question for you.',
    });
    assert.equal(subject.status, 400, subject.text);
    assert.equal(subject.body.error, 'Replace the placeholder before sending: <First name>');
    assert.equal(f.messages.length, 0);

    // 4. {{company}} that resolves -> sent (201); unresolved -> existing 400 about missing fields.
    const resolvedDoc = {
      to: lead.contact_email,
      subject: 'Idea for {{company}}',
      body: 'Hello team at {{company}}, we noticed your pump manufacturing line.',
    };
    const resolved = await f.req('post', url, {
      ...resolvedDoc, reviewed: (await previewMessage(f.req, url, resolvedDoc))[0],
    });
    assert.equal(resolved.status, 201, resolved.text);
    assert.equal(f.messages.length, 1);

    const blankLead = await f.lead('empty@pumps.example');
    f.db.prepare("UPDATE leads SET name='' WHERE id=?").run(blankLead.id);
    const unresolvedDoc = {
      to: blankLead.contact_email,
      subject: 'Idea for your team',
      body: 'Hello team at {{company}}, we noticed your pump manufacturing line.',
    };
    const unresolved = await f.req('post', `${f.base}/leads/${blankLead.id}/email`, {
      ...unresolvedDoc, reviewed: (await previewMessage(f.req, `${f.base}/leads/${blankLead.id}/email`, unresolvedDoc))[0],
    });
    assert.equal(unresolved.status, 400, unresolved.text);
    assert.match(unresolved.body.error, /Fill missing message fields: company/);

    // 5. Real link https://example.com/[path] and email Name <a@b.com> are not flagged.
    f.nextDay();
    const safe = await f.req('post', url, {
      to: lead.contact_email,
      subject: 'Reference link from Name <a@b.com>',
      body: 'See https://example.com/[path] or contact Name <a@b.com> for the details.',
    });
    assert.equal(safe.status, 201, safe.text);
    assert.equal(f.messages.length, 2);

    // 6. Preview returns the placeholder warning and still renders (HTML and plain text).
    const htmlPreview = await f.req('post', `${url}/preview`, {
      subject: 'Hello {{company}}',
      html: '<p>Hi [Your name], would a quick call work?</p>',
    });
    assert.equal(htmlPreview.status, 200, htmlPreview.text);
    assert.ok(htmlPreview.body.html.includes('[Your name]'));
    assert.ok(
      htmlPreview.body.warnings.includes('Placeholder left in the message: [Your name]'),
      JSON.stringify(htmlPreview.body.warnings),
    );

    const plainPreview = await f.req('post', `${url}/preview`, {
      subject: 'Hello {{company}}',
      body: 'Hi [Your name], would a quick call work?',
    });
    assert.equal(plainPreview.status, 200, plainPreview.text);
    assert.ok(plainPreview.body.html.includes('[Your name]'));
    assert.ok(
      plainPreview.body.warnings.includes('Placeholder left in the message: [Your name]'),
      JSON.stringify(plainPreview.body.warnings),
    );
  } finally {
    f.dispose();
  }
});

test('first-email guards block links, formatting, attachments and 80+ words on campaign start and one-off sends', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const funnel = await f.funnel({ name: 'Plain start campaign', fit_band: 'HIGH' });
    await f.activate(funnel);
    const lead = await f.lead('guarded@pumps.example');
    const brief = (await f.upload('brief.pdf', pdf())).body;
    const url = `${f.base}/leads/${lead.id}/email`;

    const send = async (doc: object) => f.req('post', url, {
      ...doc, reviewed: (await previewMessage(f.req, url, doc))[0],
    });
    // Campaign start with a link on first email -> 400, no enrollment, no delivery
    const withLink = await send({
      to: lead.contact_email,
      subject: 'Question for {{company}}',
      html: '<p>See <a href="https://example.com">our site</a> for pump bearings.</p>',
      funnel_id: funnel.id,
      followups: [
        new Date(Date.now() + 2 * day).toISOString(),
        new Date(Date.now() + 5 * day).toISOString(),
      ],
    });
    assert.equal(withLink.status, 400, withLink.text);
    assert.equal(
      withLink.body.error,
      'A first email has no links. Add the link in your second email.',
    );
    assert.equal((await f.queue(funnel)).length, 0);
    assert.equal(f.messages.length, 0);

    // One-off first email with an attachment -> 400
    const withAttachment = await send({
      to: lead.contact_email,
      subject: 'Question for {{company}}',
      html: '<p>Short plain note about {{company}}.</p>',
      attachment_ids: [brief.id],
    });
    assert.equal(withAttachment.status, 400, withAttachment.text);
    assert.equal(withAttachment.body.error, 'A first email has no attachments or images.');

    // One-off first email with bold formatting -> 400
    const withFormatting = await send({
      to: lead.contact_email,
      subject: 'Question for {{company}}',
      html: '<p>Short <strong>bold</strong> note about {{company}}.</p>',
    });
    assert.equal(withFormatting.status, 400, withFormatting.text);
    assert.equal(withFormatting.body.error, 'A first email is plain text. Remove the formatting.');

    // Plain short first email starting the campaign -> 201
    const clean = await send({
      to: lead.contact_email,
      subject: 'Question for {{company}}',
      html: '<p>Hi {{contact_first_name|there}}, quick question about {{company}}.</p>',
      funnel_id: funnel.id,
      followups: [
        new Date(Date.now() + 2 * day).toISOString(),
        new Date(Date.now() + 5 * day).toISOString(),
      ],
    });
    assert.equal(clean.status, 201, clean.text);
    assert.equal(f.messages.length, 1);
    assert.equal((await f.queue(funnel)).length, 1);

    // Second email to the same lead may include formatting, links and attachments
    f.nextDay();
    const second = await send({
      to: lead.contact_email,
      subject: 'More details for {{company}}',
      html: '<p>Sharing <strong>our guide</strong>: <a href="https://example.com">specs</a>.</p>',
      attachment_ids: [brief.id],
    });
    assert.equal(second.status, 201, second.text);
    assert.equal(f.messages.length, 2);
  } finally {
    f.dispose();
  }
});

test('an email to a domain that accepts no mail is stopped before sending, by hand and in a sequence', async () => {
  const domains: Record<string, MailDomain> = {
    'closed.example': 'none',
    'slow.example': 'unknown',
    'pumps.example': 'mx',
  };
  let time = Date.now();
  const f = await fixture(undefined, async (domain) => domains[domain] ?? 'unknown', () => time);
  const count = (sql: string) => f.db.prepare(sql).pluck().get() as number;
  try {
    await f.mailbox();
    const lead = await f.lead('dana@closed.example');
    const url = `${f.base}/leads/${lead.id}/email`;
    const message = { to: lead.contact_email, subject: 'Hello', html: '<p>A short note.</p>' };

    // The problem shows beside the draft, before anyone presses send.
    const preview = await f.req('post', url + '/preview', message);
    assert.equal(preview.status, 200, preview.text);
    assert.equal(preview.body.guard_problems[0].code, 'MAIL_DOMAIN');
    assert.equal(preview.body.guard_problems[0].severity, 'error');
    assert.match(preview.body.guard_problems[0].message, /closed\.example does not accept email/);

    const refused = await f.req('post', url, message);
    assert.equal(refused.status, 409, refused.text);
    assert.match(refused.body.error, /closed\.example does not accept email/);
    assert.equal(f.messages.length, 0);
    // No bounce, no block, no used send and no fixed brand.
    assert.equal(count('SELECT COUNT(*) FROM email_bounces'), 0);
    assert.equal(count('SELECT COUNT(*) FROM email_suppressions'), 0);
    assert.equal(count('SELECT COUNT(*) FROM email_deliveries'), 0);
    assert.equal(count(`SELECT COUNT(*) FROM leads WHERE brand_fixed_at IS NOT NULL`), 0);
    const history = (await f.req('get', `${f.base}/leads/${lead.id}`)).body as Lead;
    assert.equal(history.emails![0].status, 'FAILED');
    assert.match(history.emails![0].error, /does not accept email/);
    assert.notEqual(history.outreach_status, 'BOUNCED');

    // A lookup that gave no answer never blocks.
    const slow = await f.lead('dana@slow.example');
    const allowed = await f.req('post', `${f.base}/leads/${slow.id}/email`, {
      ...message,
      to: slow.contact_email,
    });
    assert.equal(allowed.status, 201, allowed.text);
    assert.equal(f.messages.length, 1);

    // A sequence step stops with the same reason.
    const funnel = await f.funnel();
    const joined = await f.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead.id],
    });
    assert.equal(joined.status, 201, joined.text);
    await f.activate(funnel);
    await f.worker.tick(time + 100);
    const [enrollment] = await f.queue(funnel);
    assert.equal(enrollment.status, 'BLOCKED');
    assert.match(enrollment.reason, /closed\.example does not accept email/);
    assert.equal(f.messages.length, 1);

    // Once the domain is repaired the same address can be mailed again.
    domains['closed.example'] = 'mx';
    time += 6 * 60_000;
    const repaired = await f.req('post', url, message);
    assert.equal(repaired.status, 201, repaired.text);
    assert.equal(f.messages.at(-1)!.to, 'dana@closed.example');
  } finally {
    f.dispose();
  }
});

test('an address erased while its domain is checked is not written back to the history', async () => {
  let release: (status: MailDomain) => void = () => {};
  let asked: () => void = () => {};
  const waiting = new Promise<void>((resolve) => (asked = resolve));
  const f = await fixture(undefined, () => {
    asked();
    return new Promise<MailDomain>((resolve) => (release = resolve));
  });
  try {
    await f.mailbox();
    const lead = await f.lead('dana@pumps.example');
    const sending = f
      .req('post', `${f.base}/leads/${lead.id}/email`, {
        to: lead.contact_email,
        subject: 'Hello',
        html: '<p>A short note.</p>',
      })
      .then((response) => response);
    await waiting;
    assert.equal((await f.req('delete', `${f.base}/leads/${lead.id}/contact`)).status, 200);
    release('mx');
    const response = await sending;
    assert.equal(response.status, 409, response.text);
    assert.equal(f.messages.length, 0);
    assert.equal(
      f.db.prepare("SELECT COUNT(*) FROM email_messages WHERE to_email<>''").pluck().get(),
      0,
    );
  } finally {
    f.dispose();
  }
});

test('after a bounce the draft offers the other usable addresses, best source first, and only suggests', async () => {
  const f = await fixture(undefined, async (domain) =>
    domain === 'closed.example' ? 'none' : 'mx',
  );
  try {
    await f.mailbox();
    const lead = await f.lead('gone@pumps.example');
    const url = `${f.base}/leads/${lead.id}/email/draft`;
    const contacts = async () =>
      (await f.req('get', `${f.base}/leads/${lead.id}/contacts`)).body as LeadContact[];
    const add = (name: string, role: string, email: string, kind: string) =>
      Number(
        f.db
          .prepare(
            `INSERT INTO lead_contacts (project_id,lead_id,name,name_key,role,role_category,email,source_url,source_kind,evidence,created_at,created_by)
            VALUES (?,?,?,?,?,'other',?,'',?,'','2026-12-01','QA')`,
          )
          .run(f.project.id, lead.id, name, name.toLowerCase(), role, email, kind).lastInsertRowid,
      );
    const owner = add('Listed Owner', 'Owner', 'owner@pumps.example', 'import');
    const buyer = add('Web Buyer', 'Buyer', 'buyer@pumps.example', 'website');
    add('Typed Director', 'Director', 'director@pumps.example', 'manual');
    siteAddress(f, lead.id, 'buyer@pumps.example');
    confirmAddress(f.db, f.project.id, lead.id, 'director@pumps.example');
    add('Opted Out', 'Owner', 'out@pumps.example', 'website');
    add('Closed Domain', 'Owner', 'owner@closed.example', 'website');
    add('Same Mailbox', 'Buyer', 'GONE@pumps.example', 'website');
    // These two must be excluded by suppression and DNS even with current proof.
    siteAddress(f, lead.id, 'out@pumps.example');
    siteAddress(f, lead.id, 'owner@closed.example');
    f.db.prepare("UPDATE leads SET company_email='info@pumps.example' WHERE id=?").run(lead.id);
    confirmAddress(f.db, f.project.id, lead.id, 'info@pumps.example');
    const alternatives = [
      'director@pumps.example',
      'info@pumps.example',
      'buyer@pumps.example',
      'out@pumps.example',
      'owner@closed.example',
    ];
    checkedCompany(f.db, f.project.id, lead.id, ['gone@pumps.example', ...alternatives]);
    f.db
      .prepare(
        "INSERT INTO email_suppressions (recipient,reason,created_at,source) VALUES ('out@pumps.example','Asked to stop','2026-12-01','person')",
      )
      .run();

    // Nothing is offered while nothing has bounced.
    const before = (await f.req('get', url)).body;
    assert.deepEqual([before.bounced, before.bounces, before.next_addresses], [null, [], []]);

    const bounce = (recipient: string) =>
      recordBounce(f.db, {
        recipient,
        projectId: f.project.id,
        leadId: lead.id,
        source: 'SMTP',
        status: '550',
      });
    bounce('gone@pumps.example');
    const enrollments = f.db.prepare('SELECT COUNT(*) FROM funnel_enrollments').pluck();
    const offer = (await f.req('get', url)).body;
    assert.equal(offer.bounced.recipient, 'gone@pumps.example');
    assert.deepEqual(
      offer.next_addresses.map((item: { email: string }) => item.email),
      [
        'director@pumps.example',
        'info@pumps.example',
        'buyer@pumps.example',
      ],
    );
    assert.deepEqual(offer.next_addresses[2], {
      email: 'buyer@pumps.example',
      contact_id: buyer,
      name: 'Web Buyer',
      source_label: 'Found on the company’s website',
    });
    assert.deepEqual((await contacts()).find((person) => person.id === owner)?.outreach, {
      default: false,
      note: 'From an imported list, unconfirmed',
    });
    // It only suggests.
    assert.equal(f.messages.length, 0);
    assert.equal(enrollments.get(), 0);
    // The main contact bounced, so a new draft opens for the next best address and says so.
    assert.equal(offer.to, 'director@pumps.example');
    assert.match(offer.to_note, /gone@pumps\.example bounced/);

    // Once checked, the owner becomes the highest-ranked replacement.
    siteAddress(f, lead.id, 'owner@pumps.example');
    checkedCompany(f.db, f.project.id, lead.id, [...alternatives, 'owner@pumps.example']);
    const renewed = (await f.req('get', url)).body;
    assert.equal(renewed.to, 'owner@pumps.example');
    assert.deepEqual(renewed.next_addresses, [
      { ...offer.next_addresses[2], email: 'owner@pumps.example', contact_id: owner, name: 'Listed Owner' },
      ...offer.next_addresses,
    ]);
    for (const item of renewed.next_addresses) bounce(item.email);
    const none = (await f.req('get', url)).body;
    assert.equal(none.bounces.length, 5);
    assert.deepEqual(none.next_addresses, []);

    // A person can still pick an unchecked contact manually. IMT must leave To empty.
    const typed = add('New Buyer', 'Buyer', 'new@pumps.example', 'manual');
    const captured = add('New Owner', 'Owner', 'saved@pumps.example', 'extension');
    const unchecked = (await f.req('get', url)).body;
    assert.equal(unchecked.to, '');
    assert.deepEqual(unchecked.next_addresses, []);
    const people = await contacts();
    assert.deepEqual(people.find((person) => person.id === typed)?.outreach, {
      default: false,
      note: 'Typed by a person, unconfirmed',
    });
    assert.deepEqual(people.find((person) => person.id === captured)?.outreach, {
      default: false,
      note: 'Saved with the Chrome extension, unconfirmed',
    });
    const saved = await f.req('put', url, {
      revision: 0,
      to: 'new@pumps.example',
      contact_id: typed,
      subject: 'Pumps',
      preview_text: '',
      html: '<p>Hello</p>',
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal((await f.req('get', url)).body.saved.document.to, 'new@pumps.example');
  } finally {
    f.dispose();
  }
});

/** Saves a person on the company the way a list, the website check or a colleague does. */
const savePerson = (
  f: Awaited<ReturnType<typeof fixture>>,
  leadId: number,
  name: string,
  role: string,
  email: string,
  kind: 'import' | 'website' | 'manual',
) => {
  if (kind === 'website' && email) siteAddress(f, leadId, email);
  return Number(
    f.db
      .prepare(
        `INSERT INTO lead_contacts (project_id,lead_id,name,name_key,role,role_category,email,source_url,source_kind,evidence,created_at,created_by)
        VALUES (?,?,?,?,?,'other',?,'',?,'','2026-12-01','QA')`,
      )
      .run(f.project.id, leadId, name, name.toLowerCase(), role, email, kind).lastInsertRowid,
  );
};
function siteAddress(f: Awaited<ReturnType<typeof fixture>>, leadId: number, email: string) {
  const seen = new Date().toISOString();
  f.db.prepare(`INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at,last_seen_at)
    SELECT project_id,id,?,website,?,? FROM leads WHERE project_id=? AND id=?`)
    .run(email, seen, seen, f.project.id, leadId);
}
/** A company from a list, whose main contact is whoever the list named. */
const imported = (f: Awaited<ReturnType<typeof fixture>>, leadId: number, role = '') => {
  f.db
    .prepare("UPDATE leads SET created_via='import',contact_role=? WHERE id=?")
    .run(role, leadId);
  f.db.prepare('DELETE FROM address_confirmations WHERE project_id=? AND lead_id=?').run(f.project.id, leadId);
  f.db.prepare("UPDATE lead_field_history SET origin='import' WHERE lead_id=?").run(leadId);
};

test('a new draft goes to the best saved address and greets whoever owns it', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('staff@pumps.example', true, 'Harbour Pumps LLC');
    const url = `${f.base}/leads/${lead.id}`;
    const draft = async () => (await f.req('get', url + '/email/draft')).body;
    const contacts = async () => (await f.req('get', url + '/contacts')).body as LeadContact[];

    // 4. Other people from a list are never chosen. They stay selectable, with a note.
    imported(f, lead.id, 'Accountant');
    savePerson(f, lead.id, 'Listed Clerk', 'Clerk', 'clerk@pumps.example', 'import');
    let offer = await draft();
    assert.equal(offer.to, '');
    assert.match(offer.to_note, /No recipient was chosen.*unconfirmed/);
    assert.equal(offer.merge_values.greeting, 'Hello');
    assert.doesNotMatch(offer.body, /Dana/);
    let people = await contacts();
    assert.deepEqual(people[0].outreach, {
      default: false,
      note: 'From an imported list, unconfirmed',
    });
    assert.deepEqual(defaultRecipients(people), []);

    // 3. A decision-maker from a list.
    savePerson(f, lead.id, 'Listed Owner', 'Owner', 'owner@pumps.example', 'import');
    assert.equal((await draft()).to, '', 'An imported owner still needs confirmation');
    confirmAddress(f.db, f.project.id, lead.id, 'owner@pumps.example');
    offer = await draft();
    assert.deepEqual([offer.to, offer.to_note], ['owner@pumps.example', '']);
    assert.equal(offer.merge_values.contact_first_name, 'Listed');
    people = await contacts();
    assert.deepEqual(defaultRecipients(people).map((c) => c.email), ['owner@pumps.example']);

    f.db.prepare('DELETE FROM address_confirmations WHERE project_id=? AND lead_id=? AND email=?')
      .run(f.project.id, lead.id, 'owner@pumps.example');
    // 2. The company's own mailbox, greeted as the team.
    f.db.prepare("UPDATE leads SET company_email='info@pumps.example' WHERE id=?").run(lead.id);
    confirmAddress(f.db, f.project.id, lead.id, 'info@pumps.example');
    offer = await draft();
    assert.equal(offer.to, 'info@pumps.example');
    assert.equal(offer.merge_values.greeting, 'Hello Harbour Pumps team');
    assert.equal(offer.merge_values.contact_name, 'Harbour Pumps team');
    assert.equal(offer.merge_values.contact_first_name, 'Harbour Pumps team');
    assert.match(offer.body, /^Hello Harbour Pumps team,/);
    assert.deepEqual(defaultRecipients(await contacts()), []);

    // 1. A decision-maker the website names.
    savePerson(f, lead.id, 'Web Director', 'Managing Director', 'md@pumps.example', 'website');
    assert.equal((await draft()).to, 'info@pumps.example', 'The director is outside the current check');
    checkedCompany(f.db, f.project.id, lead.id, ['info@pumps.example', 'md@pumps.example']);
    offer = await draft();
    assert.equal(offer.to, 'md@pumps.example');
    assert.match(offer.body, /^Hello Web,/);
    assert.deepEqual(defaultRecipients(await contacts()).map((c) => c.email), ['md@pumps.example']);

    // Bounced and opted-out addresses are passed over.
    for (const recipient of ['md@pumps.example', 'info@pumps.example'])
      f.db
        .prepare(
          "INSERT INTO email_suppressions (recipient,reason,created_at,source) VALUES (?,'Stop','2026-12-01','person')",
        )
        .run(recipient);
    confirmAddress(f.db, f.project.id, lead.id, 'owner@pumps.example');
    assert.equal((await draft()).to, 'owner@pumps.example');
  } finally {
    f.dispose();
  }
});

test('an email address a person types on an imported company ranks as typed', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('staff@pumps.example');
    imported(f, lead.id);
    const url = `${f.base}/leads/${lead.id}`;
    assert.equal((await f.req('get', url + '/email/draft')).body.to, '');
    recordFieldChanges(f.db, {
      projectId: f.project.id,
      leadId: lead.id,
      before: { contact_email: 'staff@pumps.example' },
      after: { contact_email: 'typed@pumps.example' },
      origin: 'person',
      actor: 'QA',
    });
    f.db.prepare("UPDATE leads SET contact_email='typed@pumps.example' WHERE id=?").run(lead.id);
    assert.equal((await f.req('get', url + '/email/draft')).body.to, '');
    confirmAddress(f.db, f.project.id, lead.id, 'typed@pumps.example');
    assert.equal((await f.req('get', url + '/email/draft')).body.to, 'typed@pumps.example');
    // Who and when, never the address.
    assert.doesNotMatch(
      JSON.stringify(f.db.prepare('SELECT * FROM lead_field_history').all()),
      /pumps\.example/,
    );
  } finally {
    f.dispose();
  }
});

test('a saved draft keeps the address a person chose, whatever ranks above it', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('staff@pumps.example');
    imported(f, lead.id);
    const clerk = savePerson(f, lead.id, 'Listed Clerk', 'Clerk', 'clerk@pumps.example', 'import');
    const url = `${f.base}/leads/${lead.id}/email/draft`;
    const saved = await f.req('put', url, {
      revision: 0,
      to: 'clerk@pumps.example',
      contact_id: clerk,
      subject: 'Hello {{contact_first_name}}',
      preview_text: '',
      html: '<p>Hello {{contact_first_name}},</p>',
    });
    assert.equal(saved.status, 200, saved.text);
    f.db.prepare("UPDATE leads SET company_email='info@pumps.example' WHERE id=?").run(lead.id);
    confirmAddress(f.db, f.project.id, lead.id, 'info@pumps.example');
    savePerson(f, lead.id, 'Web Owner', 'Owner', 'owner@pumps.example', 'website');
    const offer = (await f.req('get', url)).body;
    assert.equal(offer.saved.document.to, 'clerk@pumps.example');
    assert.equal(offer.saved.document.contact_id, clerk);
  } finally {
    f.dispose();
  }
});

test('previews and sends greet the owner of the address, the team, or nobody', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    // The record names one person beside another person's address.
    const lead = await f.lead('aamir@pumps.example', true, 'Harbour Pumps LLC');
    savePerson(f, lead.id, 'Aamir Khan', 'Owner', 'aamir@pumps.example', 'import');
    f.db.prepare("UPDATE leads SET company_email='desk@pumps.example' WHERE id=?").run(lead.id);
    const url = `${f.base}/leads/${lead.id}/email`;
    const html = '<p>Hello {{contact_first_name}},</p><p>Could we talk about pumps?</p>';
    const greeted = async (to: string) => {
      const preview = await f.req('post', url + '/preview', { to, subject: 'Pumps', html });
      assert.equal(preview.status, 200, preview.text);
      assert.deepEqual(preview.body.missing_merge_fields, []);
      return preview.body.text.split('\n')[0];
    };
    assert.equal(await greeted('aamir@pumps.example'), 'Hello Aamir,');
    assert.equal(await greeted('desk@pumps.example'), 'Hello Harbour Pumps team,');
    assert.equal(await greeted('sales@pumps.example'), 'Hello Harbour Pumps team,');
    assert.equal(await greeted('someone@pumps.example'), 'Hello,');

    confirmAddress(f.db, f.project.id, lead.id, 'desk@pumps.example');
    const message = { to: 'desk@pumps.example', subject: 'Pumps', html };
    const sent = await f.req('post', url, { ...message, reviewed: (await previewMessage(f.req, url, message))[0] });
    assert.equal(sent.status, 201, sent.text);
    assert.match(f.messages[0].text, /^Hello Harbour Pumps team,/);
  } finally {
    f.dispose();
  }
});

test('Send later accepts the company’s own address, and erasing the contact cancels it', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('staff@pumps.example');
    f.db.prepare("UPDATE leads SET company_email='info@pumps.example' WHERE id=?").run(lead.id);
    confirmAddress(f.db, f.project.id, lead.id, 'info@pumps.example');
    const url = `${f.base}/leads/${lead.id}`;
    const doc = {
      to: 'info@pumps.example',
      subject: 'Pumps',
      body: 'Hello {{contact_first_name}}, could we talk about pumps?',
      scheduled_for: defaultSendLaterSlot(Date.now(), lead.country).scheduled_for,
    };
    const queued = await f.req('post', url + '/email/schedule', {
      ...doc, reviewed: await previewMessage(f.req, url + '/email', doc),
    });
    assert.equal(queued.status, 201, queued.text);
    const row = () =>
      f.db.prepare('SELECT status,to_email FROM scheduled_emails').get() as {
        status: string;
        to_email: string;
      };
    assert.deepEqual(row(), { status: 'SCHEDULED', to_email: 'info@pumps.example' });
    assert.equal((await f.req('delete', url + '/contact')).status, 200);
    assert.deepEqual(row(), { status: 'CANCELLED', to_email: '' });
  } finally {
    f.dispose();
  }
});

test('a sequence starts with the best saved address, and one already running keeps its own', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const greeting: FunnelStep[] = steps.map((step) => ({
      ...step,
      body: 'Hello {{contact_first_name}}, could we talk about pumps for {{company}}?',
    }));
    const funnel = await f.funnel({ steps: greeting });
    await f.activate(funnel);
    const enroll = (id: number, target = funnel) =>
      f.req('post', `${f.base}/funnels/${target.id}/enrollments`, { lead_ids: [id] });

    // Only an unconfirmed person: nobody is enrolled, and the answer says why.
    const listed = await f.lead('staff@one.example', true, 'One Pumps');
    imported(f, listed.id);
    const refused = await enroll(listed.id);
    assert.equal(refused.status, 409, refused.text);
    assert.match(refused.body.error, /One Pumps: No recipient was chosen/);

    // The company's own address, greeted as its team, although the main contact bounced.
    f.db
      .prepare("UPDATE leads SET company_email='info@one.example',outreach_status='BOUNCED' WHERE id=?")
      .run(listed.id);
    confirmAddress(f.db, f.project.id, listed.id, 'info@one.example');
    const joined = await enroll(listed.id);
    assert.equal(joined.status, 201, joined.text);

    // Running with its main contact before a better address is found.
    const running = await f.lead('dana@two.example', true, 'Two Pumps');
    assert.equal((await enroll(running.id)).status, 201);
    savePerson(f, running.id, 'Web Owner', 'Owner', 'owner@two.example', 'website');
    checkedCompany(f.db, f.project.id, running.id, ['dana@two.example', 'owner@two.example']);

    const recipients = f.db
      .prepare('SELECT recipient,contact_id FROM funnel_enrollments ORDER BY id')
      .all();
    assert.deepEqual(recipients, [
      { recipient: 'info@one.example', contact_id: null },
      { recipient: 'dana@two.example', contact_id: null },
    ]);
    const start = Date.now() + 100;
    for (let i = 0; i < 3; i++) await f.worker.tick(start + i * 90_000);
    const texts = Object.fromEntries(f.messages.map((m) => [m.to, m.text.split(',')[0]]));
    assert.deepEqual(texts, {
      'info@one.example': 'Hello One Pumps team',
      'dana@two.example': 'Hello Dana',
    });

    // Enroll on website proof alone. Keep the general address on file through partial erasure.
    const published = await f.lead('', true, 'Three Pumps');
    f.db.prepare("UPDATE leads SET website='https://three.example/',website_key='three.example',contact_email='',contact_name='' WHERE id=?").run(published.id);
    siteAddress(f, published.id, 'info@three.example');
    f.db.prepare('UPDATE leads SET qualified_revision=revision WHERE project_id=? AND id=?').run(f.project.id,published.id);
    checkedCompany(f.db, f.project.id, published.id, ['info@three.example']);
    const website = await enroll(published.id);
    assert.equal(website.status, 201, website.text);
    f.db.prepare("UPDATE leads SET company_email='info@three.example',contacts_erased_at='2099-01-01T00:00:00.000Z' WHERE id=?").run(published.id);
    // Erasure voids the old check even when the general mailbox survives.
    checkedCompany(f.db, f.project.id, published.id, ['info@three.example']);
    for (let i = 3; i < 6; i++) await f.worker.tick(start + i * 90_000);
    assert.equal(
      f.messages.find((m) => m.to === 'info@three.example')?.text.split(',')[0],
      'Hello Three Pumps team',
    );
    f.db.prepare('DELETE FROM funnel_enrollments WHERE lead_id=?').run(published.id);

    // A new sequence for the second company goes to the person its website names.
    const second = await f.funnel({ name: 'Second', steps: greeting });
    f.db.prepare("UPDATE funnel_enrollments SET status='COMPLETED'").run();
    const next = await enroll(running.id, second);
    assert.equal(next.status, 201, next.text);
    const latest = f.db
      .prepare('SELECT recipient,contact_id FROM funnel_enrollments ORDER BY id DESC LIMIT 1')
      .get() as { recipient: string; contact_id: number };
    assert.equal(latest.recipient, 'owner@two.example');
    assert.ok(latest.contact_id);

    // An even better address found later does not start the company again in the same sequence.
    f.db.prepare("UPDATE lead_contacts SET role='Clerk' WHERE id=?").run(latest.contact_id);
    savePerson(f, running.id, 'Web Founder', 'Founder', 'founder@two.example', 'website');
    checkedCompany(f.db, f.project.id, running.id, [
      'dana@two.example',
      'owner@two.example',
      'founder@two.example',
    ]);
    assert.notEqual((await enroll(running.id, second)).body.enrolled, 1);
    assert.equal(f.db.prepare('SELECT count(*) FROM funnel_enrollments').pluck().get(), 3);
  } finally {
    f.dispose();
  }
});

test('ranks and mailbox kinds', () => {
  for (const email of ['info@a.example', 'sales.uae@a.example', 'infouae@a.example', 'hr@a.example'])
    assert.ok(sharedMailbox(email), email);
  for (const email of ['hiba@a.example', 'hind@a.example', 'mailin@a.example', 'salesh@a.example'])
    assert.ok(!sharedMailbox(email), email);
  assert.ok(isDecisionMaker({ role: 'Clerk', buying_role: 'Decision maker' }));
  assert.ok(isDecisionMaker({ role: 'General Manager' }));
  assert.ok(!isDecisionMaker({ role: 'Director', buying_role: 'Gatekeeper' }));
  assert.ok(!isDecisionMaker({ role: 'Sales Executive' }));
});

const greetingSteps: FunnelStep[] = steps.map((step) => ({
  ...step,
  body: 'Hello {{contact_first_name}}, could we talk about pumps for {{company}}?',
}));
const stopMail = (f: Awaited<ReturnType<typeof fixture>>, recipient: string) =>
  f.db
    .prepare(
      "INSERT INTO email_suppressions (recipient,reason,created_at,source) VALUES (?,'Stop','2026-12-01','person')",
    )
    .run(recipient);

test('review: the company address chosen after a bounce can start a sequence', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const funnel = await f.funnel();
    await f.activate(funnel);
    const lead = await f.lead('gone@pumps.example');
    f.db
      .prepare("UPDATE leads SET company_email='info@pumps.example',outreach_status='BOUNCED' WHERE id=?")
      .run(lead.id);
    confirmAddress(f.db, f.project.id, lead.id, 'info@pumps.example');
    const url = `${f.base}/leads/${lead.id}/email`;
    const saved = await f.req('put', url + '/draft', {
      revision: 0,
      to: 'gone@pumps.example',
      subject: 'Pumps',
      preview_text: '',
      html: '<p>Hello</p>',
      funnel_id: funnel.id,
    });
    assert.equal(saved.status, 200, saved.text);
    recordBounce(f.db, {
      recipient: 'gone@pumps.example',
      projectId: f.project.id,
      leadId: lead.id,
      source: 'SMTP',
      status: '550',
    });
    const offer = (await f.req('get', url + '/draft')).body;
    assert.match(offer.campaigns[0].blocked, /bounced/i);
    const [company] = offer.next_addresses;
    assert.deepEqual([company.email, company.contact_id], ['info@pumps.example', null]);
    assert.equal(company.campaigns[0].blocked, '');
    const sent = await f.req('post', url, {
      to: company.email,
      subject: 'Pumps',
      html: '<p>Hello</p>',
      funnel_id: funnel.id,
    });
    assert.equal(sent.status, 201, sent.text);
    assert.ok(sent.body.campaign);
  } finally {
    f.dispose();
  }
});

test('review: a company never joins the same sequence twice, whoever is its best contact', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const funnel = await f.funnel({ steps: greetingSteps });
    const other = await f.funnel({ name: 'Other', steps: greetingSteps });
    await f.activate(funnel);
    await f.activate(other);
    const lead = await f.lead('staff@pumps.example');
    imported(f, lead.id, 'Clerk');
    savePerson(f, lead.id, 'Sara Owner', 'Owner', 'sara@pumps.example', 'website');
    checkedCompany(f.db, f.project.id, lead.id, ['sara@pumps.example']);
    const enroll = (target: Funnel) =>
      f.req('post', `${f.base}/funnels/${target.id}/enrollments`, { lead_ids: [lead.id] });
    assert.equal((await enroll(funnel)).body.enrolled, 1);

    // Someone then types a decision-maker on the company itself.
    f.db
      .prepare(
        "UPDATE leads SET created_via='manual',contact_name='Tom Founder',contact_role='Founder',contact_email='tom@pumps.example' WHERE id=?",
      )
      .run(lead.id);
    recordFieldChanges(f.db, {
      projectId: f.project.id,
      leadId: lead.id,
      before: { contact_email: 'staff@pumps.example' },
      after: { contact_email: 'tom@pumps.example' },
      origin: 'person',
      actor: 'QA',
    });
    confirmAddress(f.db, f.project.id, lead.id, 'tom@pumps.example');
    checkedCompany(f.db, f.project.id, lead.id, ['sara@pumps.example', 'tom@pumps.example']);
    assert.equal((await f.req('get', `${f.base}/leads/${lead.id}/email/draft`)).body.to, 'tom@pumps.example');
    assert.deepEqual((await enroll(funnel)).body, { enrolled: 0, skipped: 1 });
    assert.equal((await enroll(other)).status, 409);
    const offer = (await f.req('get', `${f.base}/leads/${lead.id}/email/draft`)).body;
    assert.ok(offer.campaigns.every((campaign: { blocked: string }) => campaign.blocked));
    assert.equal(f.db.prepare('SELECT count(*) FROM funnel_enrollments').pluck().get(), 1);
  } finally {
    f.dispose();
  }
});

test('review: the owner of the main address is greeted when the company names nobody', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('sara@pumps.example');
    f.db.prepare("UPDATE leads SET contact_name='',contact_role='' WHERE id=?").run(lead.id);
    savePerson(f, lead.id, 'Sara Khan', 'VP Sales', 'sara@pumps.example', 'website');
    const offer = (await f.req('get', `${f.base}/leads/${lead.id}/email/draft`)).body;
    assert.deepEqual([offer.to, offer.merge_values.greeting], ['sara@pumps.example', 'Hello Sara']);
    const funnel = await f.funnel({
      steps: greetingSteps.map((step) => ({ ...step, subject: 'For the {{contact_role}}' })),
    });
    await f.activate(funnel);
    const joined = await f.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead.id],
    });
    assert.equal(joined.status, 201, joined.text);
    await f.worker.tick(Date.now() + 100);
    assert.equal((await f.queue(funnel))[0].reason, '');
    assert.equal(f.messages[0].subject, 'For the VP Sales');
    assert.match(f.messages[0].text, /^Hello Sara,/);
  } finally {
    f.dispose();
  }
});

test('review: a video reply skips an introduced address that can no longer be mailed', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('alice@pumps.example');
    savePerson(f, lead.id, 'Bob Buyer', 'Buyer', 'bob@pumps.example', 'website');
    const sent = f.db.prepare(
      `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at)
      VALUES (?,?,?,'Hello','Hello','SENT','','QA','2026-12-01')`,
    );
    for (const to of ['alice@pumps.example', 'bob@pumps.example']) sent.run(f.project.id, lead.id, to);
    const { brand_id } = f.db.prepare('SELECT id brand_id FROM brands LIMIT 1').get() as { brand_id: number };
    const to = () =>
      videoReply(
        f.db,
        lead,
        { id: 1, username: 'qa', name: 'QA', role: 'admin' } as Parameters<typeof videoReply>[2],
        'https://video.example/1',
        brand_id,
      ).to;
    assert.equal(to(), 'alice@pumps.example');
    stopMail(f, 'alice@pumps.example');
    assert.equal(to(), 'bob@pumps.example');
  } finally {
    f.dispose();
  }
});

test('review: a mailbox that is not for sales is never offered after a bounce', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('gone@pumps.example');
    f.db.prepare("UPDATE leads SET company_email='hr@pumps.example' WHERE id=?").run(lead.id);
    savePerson(f, lead.id, 'No Reply', '', 'noreply@pumps.example', 'website');
    recordBounce(f.db, {
      recipient: 'gone@pumps.example',
      projectId: f.project.id,
      leadId: lead.id,
      source: 'SMTP',
      status: '550',
    });
    const offer = (await f.req('get', `${f.base}/leads/${lead.id}/email/draft`)).body;
    assert.deepEqual([offer.to, offer.next_addresses], ['', []]);
  } finally {
    f.dispose();
  }
});

/** One person in the workspace's own contact list, for the company with this website. */
const listed = (f: Awaited<ReturnType<typeof fixture>>, lead: Lead, name: string, email: string) =>
  f.db
    .prepare(
      `INSERT INTO workspace_apollo_contacts (company_name,name_key,website,website_key,contact_name,contact_key,role,email,created_at)
      SELECT name,name_key,website,website_key,?,?,'Coordinator',?,'2026-12-01' FROM leads WHERE id=?`,
    )
    .run(name, name.toLowerCase().replace(/ /g, ''), email, lead.id);

test('review: an address copied from a list does not count as typed by a person', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const first = async (lead: Lead) => (await f.req('get', `${f.base}/leads/${lead.id}/email/draft`)).body.to;
    // A typed company without a contact.
    const blank = await f.lead('');
    f.db.prepare("UPDATE leads SET contact_name='' WHERE id=?").run(blank.id);
    listed(f, blank, 'Cora Clerk', 'cora@one.example');
    assert.equal(matchApolloForLead(f.db, f.project.id, blank.id, 'QA'), 1);
    assert.equal(await first(blank), '');
    // Saved that way before IMT kept a record of it.
    f.db.prepare("DELETE FROM lead_field_history WHERE field='contact_email'").run();
    assert.equal(await first(blank), '');

    // A typed address that was cleared, then filled from the list.
    const typed = await f.lead('typed@two.example');
    recordFieldChanges(f.db, {
      projectId: f.project.id,
      leadId: typed.id,
      before: { contact_email: 'typed@two.example' },
      after: { contact_email: '' },
      origin: 'person',
      actor: 'QA',
    });
    f.db.prepare("UPDATE leads SET contact_name='',contact_email='' WHERE id=?").run(typed.id);
    listed(f, typed, 'Colin Clerk', 'colin@two.example');
    assert.equal(matchApolloForLead(f.db, f.project.id, typed.id, 'QA'), 1);
    assert.equal(await first(typed), '');
    // The list never brings an erased person back.
    assert.equal((await f.req('delete', `${f.base}/leads/${typed.id}/contacts`)).status, 200);
    f.db.prepare("UPDATE leads SET contact_name='',contact_email='' WHERE id=?").run(typed.id);
    const again = await f.req('post', `${f.base}/leads/match-apollo`, { lead_ids: [typed.id] });
    assert.deepEqual(again.body, { leads_checked: 1, leads_enriched: 0, contacts_added: 0, leads_erased: 1 });
    assert.equal(f.db.prepare('SELECT count(*) FROM lead_contacts WHERE lead_id=?').pluck().get(typed.id), 0);
    assert.equal(f.db.prepare('SELECT contact_email FROM leads WHERE id=?').pluck().get(typed.id), '');
  } finally {
    f.dispose();
  }
});

test('review: erasing a person also clears mail and sequences to the company address that was theirs', async () => {
  const f = await fixture();
  try {
    await f.mailbox();
    const lead = await f.lead('staff@pumps.example');
    f.db.prepare("UPDATE leads SET company_email='jane@pumps.example' WHERE id=?").run(lead.id);
    const jane = savePerson(f, lead.id, 'Jane Doe', '', '', 'website');
    const url = `${f.base}/leads/${lead.id}`;
    confirmAddress(f.db, f.project.id, lead.id, 'jane@pumps.example');
    const message = { to: 'jane@pumps.example', subject: 'Pumps' };
    const draft = await f.req('put', url + '/email/draft', {
      ...message,
      revision: 0,
      preview_text: '',
      html: '<p>Hello</p>',
    });
    assert.equal(draft.status, 200, draft.text);
    const queued = await f.req('post', url + '/email/schedule', {
      ...message,
      body: 'Could we talk about pumps?',
      scheduled_for: defaultSendLaterSlot(Date.now(), lead.country).scheduled_for,
    });
    assert.equal(queued.status, 201, queued.text);
    const funnel = await f.funnel();
    f.db
      .prepare(
        `INSERT INTO funnel_enrollments (project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,next_send_at,created_at,updated_at)
        VALUES (?,?,?,'jane@pumps.example',1,1,1,'QA',0,'2026-12-01','2026-12-01')`,
      )
      .run(f.project.id, funnel.id, lead.id);
    assert.equal((await f.req('delete', `${url}/contacts/${jane}`)).status, 200);
    const [enrollment] = await f.queue(funnel);
    assert.deepEqual([enrollment.status, enrollment.stop_cause], ['STOPPED', 'CONTACT_ERASED']);
    for (const table of ['leads', 'email_drafts', 'scheduled_emails', 'funnel_enrollments', 'assistant_actions'])
      assert.doesNotMatch(
        JSON.stringify(f.db.prepare(`SELECT * FROM ${table}`).all()),
        /jane@/,
        table,
      );
  } finally {
    f.dispose();
  }
});

test('review: a person erased while a sequence checks their domain leaves no address behind', async () => {
  let duringCheck: null | (() => Promise<unknown>) = null;
  const f = await fixture(undefined, async () => {
    await duringCheck?.();
    return 'mx';
  });
  try {
    await f.mailbox();
    const funnel = await f.funnel();
    await f.activate(funnel);
    const person = await f.lead('staff@one.example');
    confirmAddress(f.db,f.project.id,person.id,'alice@one.example');
    const alice = savePerson(f, person.id, 'Alice Buyer', 'Buyer', 'alice@one.example', 'website');
    const company = await f.lead('staff@two.example');
    f.db.prepare("UPDATE leads SET company_email='jane@two.example',outreach_status='BOUNCED' WHERE id=?").run(company.id);
    confirmAddress(f.db, f.project.id, company.id, 'jane@two.example');
    stopMail(f, 'staff@two.example');
    const jane = savePerson(f, company.id, 'Jane Doe', '', '', 'website');
    let time = Date.now() + 100;
    for (const [lead, contact, body] of [
      [person, alice, { lead_ids: [person.id], contact_id: alice }],
      [company, jane, { lead_ids: [company.id] }],
    ] as const) {
      const joined = await f.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, body);
      assert.equal(joined.status, 201, joined.text);
      let erased = 0;
      duringCheck = async () => {
        duringCheck = null;
        erased = (await f.req('delete', `${f.base}/leads/${lead.id}/contacts/${contact}`)).status;
      };
      await f.worker.tick((time += 90_000));
      assert.equal(erased, 200);
    }
    const rows = f.db.prepare('SELECT status,stop_cause,recipient FROM funnel_enrollments').all() as Array<
      Record<string, string>
    >;
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.deepEqual([row.status, row.stop_cause], ['STOPPED', 'CONTACT_ERASED']);
      assert.match(row.recipient, /^erased contact \d+$/);
    }
    assert.equal(f.messages.length, 0);
    assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM email_messages').all()), /alice@|jane@/);
  } finally {
    f.dispose();
  }
});

test('review: a contact erased while a draft is prepared is not written or shown again', async () => {
  let duringCheck: null | (() => Promise<unknown>) = null;
  const f = await fixture(undefined, async () => {
    await duringCheck?.();
    return 'mx';
  });
  const once = (action: () => Promise<unknown>) => async () => {
    duringCheck = null;
    f.state.whileDrafting = null;
    await action();
  };
  try {
    await f.mailbox();
    f.state.suggestion = { subject: 'Pumps', html: '<p>Could we talk about pumps?</p>', notes: '' };
    const batch = async (lead: Lead) => {
      const result = await f.req('post', `${f.base}/email/draft-ai/batch`, { lead_ids: [lead.id] });
      assert.equal(result.status, 200, result.text);
      return result.body.drafts[0];
    };
    const drafts = () => JSON.stringify(f.db.prepare('SELECT document_json FROM email_drafts').all());
    const erase = (lead: Lead) => once(() => f.req('delete', `${f.base}/leads/${lead.id}/contact`));

    // Opening the composer.
    const open = await f.lead('alice@one.example');
    duringCheck = erase(open);
    const offer = await f.req('get', `${f.base}/leads/${open.id}/email/draft`);
    assert.equal(offer.status, 200, offer.text);
    assert.equal(offer.body.to, '');
    assert.doesNotMatch(offer.text, /alice@|Dana/);

    // Locked during the same wait: nothing is shown.
    const locked = await f.lead('alice@two.example');
    duringCheck = once(async () =>
      f.db
        .prepare(
          "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'QUALIFIED','NEW',1,'QA',?,'person','')",
        )
        .run(f.project.id, locked.id, new Date().toISOString()),
    );
    const refused = await f.req('get', `${f.base}/leads/${locked.id}/email/draft`);
    assert.equal(refused.status, 409, refused.text);
    assert.doesNotMatch(refused.text, /alice@/);

    // A batch of AI drafts: during the domain check, and while the AI writes.
    const checking = await f.lead('alice@three.example');
    duringCheck = erase(checking);
    assert.equal((await batch(checking)).to, '');
    const writing = await f.lead('alice@four.example');
    f.state.whileDrafting = erase(writing);
    const written = await batch(writing);
    assert.deepEqual([written.status, written.to, written.contacts], ['generated', '', []]);
    assert.doesNotMatch(drafts(), /alice@/);
    const changed = await f.lead('alex@five.example');
    f.state.whileDrafting = once(async () =>
      f.db.prepare("UPDATE leads SET country='Italy' WHERE project_id=? AND id=?").run(f.project.id, changed.id),
    );
    assert.equal((await batch(changed)).status, 'failed');
    assert.equal(f.db.prepare('SELECT 1 FROM email_drafts WHERE project_id=? AND lead_id=?')
      .get(f.project.id, changed.id), undefined);
  } finally {
    f.dispose();
  }
});

test('review: the pause between a company’s contacts is looked up by company', async () => {
  const f = await fixture();
  try {
    const plan = f.db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT max(started_at) FROM email_deliveries WHERE project_id=1 AND lead_id=1 AND recipient<>?',
      )
      .all('a') as Array<{ detail: string }>;
    assert.match(plan[0].detail, /project_id=\? AND lead_id=\?/);
  } finally {
    f.dispose();
  }
});
