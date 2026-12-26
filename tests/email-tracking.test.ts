import { deliveryApproval } from '../server/send-gate';
import { readyForMail } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash } from '../server/database';
import { RecipientRejected, type Send } from '../server/email';
import { rewriteLinks } from '../server/email-tracking';
import { handoffNotes } from '../server/email-engagement';
import { installEmailTrackingSchema } from '../server/email-tracking-schema';
import { createOutreach } from '../server/outreach';
import { recordBounce } from '../server/bounces';
import { recordOutcome } from '../server/funnels';
import { redactText } from '../server/assistant/redact';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EmailOutcome, EmailStatusBadge } from '../src/EmailOutcome';
import type { EmailEngagement } from '../shared/email-engagement';
import type { EmailPerformanceReport } from '../shared/email-reports';
import type { Project } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;
type Message = Parameters<Send>[1];
const second = 1000;

const twoLinks =
  '<p>Hello, here is <a href="https://example.com/pricing?a=1&amp;b=2">our pricing</a> and ' +
  '<a href="https://example.org/cases">a case study</a>. ' +
  'Write to <a href="mailto:team@example.com">the team</a>.</p>';
const oneLink = '<p>Hello, here is <a href="https://example.com/pricing">our pricing</a>.</p>';
const clickLinks = (html: string) =>
  [...html.matchAll(/href="(https:\/\/imt\.example\.com\/e\/c\/[a-f0-9]{64})"/g)].map((m) => m[1]);
const pixel = (html: string) =>
  /https:\/\/imt\.example\.com\/e\/o\/[a-f0-9]{64}\.gif/.exec(html)?.[0];

async function fixture(origin = 'https://imt.example.com') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-tracking-'));
  const messages: Message[] = [];
  const time = { now: Date.now() };
  /** What the mail server does after IMT hands the message over. */
  const state: { transport?: Send } = {};
  const instance = createApp({
    dataDir: dir,
    origin,
    runJobs: false,
    clock: () => time.now,
    generate: async () => {
      throw new Error('No AI in this test');
    },
    sendMail: async (config, message) => {
      message.beforeSend?.();
      messages.push(message);
      await state.transport?.(config, message);
    },
  });
  const db = instance.db;
  const host = origin ? new URL(origin).host : '127.0.0.1';
  function caller(agent: ReturnType<typeof request.agent>, token: () => string) {
    return (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const call = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', token());
      return body === undefined ? call : call.send(body);
    };
  }
  let csrf = '';
  const req = caller(request.agent(instance.app), () => csrf);
  const setup = await req('post', '/auth/setup', {
    name: 'Tracking Manager',
    username: 'tracking-manager',
    password: 'Disposable-tracking-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  csrf = setup.body.csrf_token;
  const created = (await req('post', '/projects', { name: 'Pump outreach' })).body as Project;
  const base = '/projects/' + created.id;
  const mailbox = await req('put', base + '/mailbox/email', {
    host: '8.8.8.8',
    port: 587,
    username: 'team@example.com',
    password: 'fake-mail-password',
    from_email: 'team@example.com',
    from_name: 'Example Team',
    signature: 'Example Team',
    copy_to: 'copy@example.com',
  });
  assert.equal(mailbox.status, 200, mailbox.text);
  async function settings(values: object, as = req) {
    const { name, description, website, revision } = (await req('get', base)).body
      .project as Project;
    return as('put', base, { name, description, website, revision, ...values });
  }
  // A first email is plain text by default; this project allows formatted ones.
  const allowed = await settings({ first_email_plain_text: false, first_email_allow_links: true });
  assert.equal(allowed.status, 200, allowed.text);
  let leads = 0;
  return {
    db,
    app: instance.app,
    sendLater: instance.sendLater,
    req,
    base,
    host,
    origin,
    project: allowed.body as Project,
    messages,
    time,
    state,
    settings,
    async bda() {
      const user = await req('post', '/users', {
        name: 'Example BDA',
        username: 'example-bda',
        password: 'Disposable-tracking-2026',
        role: 'researcher',
      });
      assert.equal(user.status, 201, user.text);
      db.prepare(
        "INSERT INTO project_members (project_id,account_id,assigned_by,assigned_at) VALUES (?,?,'QA',?)",
      ).run(created.id, user.body.id, new Date().toISOString());
      const agent = request.agent(instance.app);
      const login = await caller(agent, () => '')('post', '/auth/login', {
        username: 'example-bda',
        password: 'Disposable-tracking-2026',
      });
      assert.equal(login.status, 200, login.text);
      return caller(agent, () => login.body.csrf_token);
    },
    async lead() {
      const email = `buyer${++leads}@pumps.example`;
      const lead = await req('post', base + '/leads', {
        name: ['Kestrel Pumps', 'Harbour Valves', 'Meadow Bearings', 'Summit Motors'][leads - 1],
        contact_email: email,
      });
      assert.equal(lead.status, 201, lead.text);
      db.prepare(
        "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','QUALIFIED',1,'QA',?,'person','')",
      ).run(created.id, lead.body.id, new Date(time.now).toISOString());
      readyForMail(db, created.id, lead.body.id);
      return { id: lead.body.id as number, email };
    },
    send(lead: { id: number; email: string }, html = twoLinks) {
      return req('post', `${base}/leads/${lead.id}/email`, {
        to: lead.email,
        subject: 'Pump bearings',
        html,
      });
    },
    async engagement(leadId: number) {
      const lead = await req('get', `${base}/leads/${leadId}`);
      assert.equal(lead.status, 200, lead.text);
      return (lead.body.emails as Array<{ engagement: EmailEngagement }>).map(
        (email) => email.engagement,
      );
    },
    async report() {
      const result = await req('get', base + '/reports/email-performance');
      assert.equal(result.status, 200, result.text);
      return result.body as EmailPerformanceReport;
    },
    visit(address: string, method: 'get' | 'head' = 'get') {
      return request(instance.app)
        [method](address.startsWith('http') ? address.slice(origin.length) : address)
        .set('Host', host);
    },
    count(table: string) {
      return db
        .prepare('SELECT COUNT(*) FROM ' + table)
        .pluck()
        .get() as number;
    },
    dispose() {
      if (db.open) db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('links are rewritten only where a click may be counted', () => {
  const seen: string[] = [];
  const out = rewriteLinks(
    '<p title="a > b"><a style="color:red" href="https://example.com/?a=1&amp;b=2">One</a>' +
      '<a href="mailto:a@example.com">Mail</a><a href="tel:+100000">Call</a>' +
      '<a href="javascript:alert(1)">No</a><a href="/relative">No</a><a name="x">No</a>' +
      '<a href="https://example.com/unsubscribe/abc">Preferences</a>' +
      '<a href="https://example.com/p">Unsubscribe</a>' +
      '<a data-href="https://example.com/data">No</a>' +
      '<A HREF="https://example.com/bye">Opt out</A>' +
      '<a href="https://example.com/caf&eacute;">Undecoded</a>' +
      '<img src="https://example.com/i.png"></p>',
    (url) => {
      seen.push(url);
      return 'https://imt.example.com/e/c/T';
    },
  );
  assert.deepEqual(seen, ['https://example.com/?a=1&b=2']);
  assert.match(out, /<a style="color:red" href="https:\/\/imt\.example\.com\/e\/c\/T">One<\/a>/);
  for (const kept of [
    'mailto:a@example.com',
    'tel:+100000',
    'https://example.com/unsubscribe/abc',
    '<a href="https://example.com/p">Unsubscribe</a>',
    'data-href="https://example.com/data"',
    '<A HREF="https://example.com/bye">',
    'href="https://example.com/caf&eacute;"',
    'src="https://example.com/i.png"',
  ])
    assert.ok(out.includes(kept), kept);
});

test('a one-off email counts opens and clicks, while IMT keeps showing the original links', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead();
    const sent = await f.send(lead);
    assert.equal(sent.status, 201, sent.text);
    const [message] = f.messages;
    const links = clickLinks(message.html);
    assert.equal(links.length, 2);
    assert.notEqual(links[0], links[1]);
    assert.ok(pixel(message.html));
    assert.doesNotMatch(message.html, /example\.com\/pricing/);
    assert.match(message.html, /href="mailto:team@example\.com"/);
    assert.match(message.html, /href="https:\/\/imt\.example\.com\/unsubscribe\/[a-f0-9]{64}"/);
    // The plain-text part and the saved message are untouched.
    assert.match(message.text, /https:\/\/example\.com\/pricing\?a=1&b=2/);
    assert.doesNotMatch(message.text, /\/e\/[co]\//);
    const saved = f.db.prepare('SELECT * FROM email_messages').all();
    assert.doesNotMatch(JSON.stringify(saved), /\/e\/[co]\//);
    // Only hashes are stored.
    const token = links[0].slice(-64);
    const stored = JSON.stringify(f.db.prepare('SELECT * FROM email_links').all());
    assert.ok(stored.includes(hash(token)) && !stored.includes(token));
    let [engagement] = await f.engagement(lead.id);
    assert.equal(engagement.status, 'SENT');
    assert.equal(engagement.opens_counted, true);
    assert.equal(engagement.clicks_counted, true);

    f.time.now += 60 * second;
    await f.visit(pixel(message.html)!).expect(200);
    f.time.now += 60 * second;
    await f.visit(pixel(message.html)!).expect(200);
    [engagement] = await f.engagement(lead.id);
    assert.equal(engagement.status, 'OPENED');
    assert.equal(engagement.open_count, 2);
    assert.ok(engagement.last_opened_at! > engagement.first_opened_at!);

    // The address is fixed at send time: nothing in the request can change it.
    const click = await f.visit(links[0] + '?url=https://evil.example/&u=x').expect(302);
    assert.equal(click.headers.location, 'https://example.com/pricing?a=1&b=2');
    assert.match(click.headers['cache-control'], /no-store/);
    assert.equal(click.headers['referrer-policy'], 'no-referrer');
    assert.equal(click.headers['set-cookie'], undefined);
    [engagement] = await f.engagement(lead.id);
    assert.equal(engagement.status, 'CLICKED');
    assert.equal(engagement.click_count, 1);
    assert.deepEqual(
      engagement.links.map(({ url, click_count }) => ({ url, click_count })),
      [{ url: 'https://example.com/pricing?a=1&b=2', click_count: 1 }],
    );
    // Nothing about the reader is kept, and nothing moved by itself.
    assert.deepEqual(
      f.db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all('email_link_clicks'),
      ['id', 'project_id', 'lead_id', 'message_id', 'link_id', 'clicked_ms', 'automatic'],
    );
    const after = (await f.req('get', `${f.base}/leads/${lead.id}`)).body;
    assert.equal(after.stage, 'CONTACTED');
    assert.equal(after.score, 85);
  } finally {
    f.dispose();
  }
});

test('unknown click addresses reveal nothing and a HEAD never counts', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead();
    await f.send(lead);
    const [link] = clickLinks(f.messages[0].html);
    const token = link.slice(-64);
    f.time.now += 60 * second;
    const head = await f.visit(link, 'head').expect(302);
    assert.equal(head.headers.location, 'https://example.com/pricing?a=1&b=2');
    const unknown = await f.visit('/e/c/' + 'a'.repeat(64));
    assert.equal(unknown.status, 404);
    assert.equal(unknown.headers.location, undefined);
    assert.match(unknown.headers['cache-control'], /no-store/);
    for (const wrong of ['/e/c/x', '/e/c/' + hash(token), '/e/c/' + token.toUpperCase()]) {
      const answer = await f.visit(wrong);
      assert.equal(answer.status, 404, wrong);
      assert.equal(answer.text, unknown.text, wrong);
    }
    assert.equal(f.count('email_link_clicks'), 0);
  } finally {
    f.dispose();
  }
});

test('scanner clicks are kept apart, but always reach the page', async () => {
  const f = await fixture();
  try {
    // Seconds after sending.
    const early = await f.lead();
    await f.send(early, oneLink);
    f.time.now += 3 * second;
    await f.visit(clickLinks(f.messages[0].html)[0]).expect(302);
    let [engagement] = await f.engagement(early.id);
    assert.equal(engagement.status, 'SENT');
    assert.equal(engagement.click_count, 0);
    assert.equal(engagement.automatic_clicks, 1);
    // A person later on the same link counts.
    f.time.now += 600 * second;
    await f.visit(clickLinks(f.messages[0].html)[0]).expect(302);
    [engagement] = await f.engagement(early.id);
    assert.equal(engagement.status, 'CLICKED');
    assert.equal(engagement.click_count, 1);

    // Several links in the same instant, long after sending: the first is taken back too.
    const swept = await f.lead();
    await f.send(swept);
    const links = clickLinks(f.messages[1].html);
    f.time.now += 3600 * second;
    await f.visit(links[0]).expect(302);
    f.time.now += 50;
    await f.visit(links[1]).expect(302);
    [engagement] = await f.engagement(swept.id);
    assert.equal(engagement.click_count, 0);
    assert.equal(engagement.automatic_clicks, 2);
    // A double click on one link is a person.
    f.time.now += 60 * second;
    await f.visit(links[0]).expect(302);
    f.time.now += 100;
    await f.visit(links[0]).expect(302);
    [engagement] = await f.engagement(swept.id);
    assert.equal(engagement.click_count, 2);

    const { overall } = await f.report();
    assert.equal(overall.sent, 2);
    assert.equal(overall.tracked_clicks, 2);
    assert.equal(overall.clicks, 2);
  } finally {
    f.dispose();
  }
});

test('a gateway that follows links before accepting the message is automatic', async () => {
  const f = await fixture();
  try {
    f.state.transport = async (_config, message) => {
      f.time.now += 25 * second;
      const answer = await f.visit(clickLinks(message.html)[0]);
      assert.equal(answer.status, 302);
      f.time.now += 25 * second;
    };
    const lead = await f.lead();
    const sent = await f.send(lead, oneLink);
    assert.equal(sent.status, 201, sent.text);
    f.time.now += 5 * second;
    await f.visit(clickLinks(f.messages[0].html)[0]).expect(302);
    const [engagement] = await f.engagement(lead.id);
    assert.equal(engagement.click_count, 0);
    assert.equal(engagement.automatic_clicks, 2);
  } finally {
    f.dispose();
  }
});

test('people reach the page when rate limited and when a click cannot be saved', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead();
    await f.send(lead, oneLink);
    const [link] = clickLinks(f.messages[0].html);
    f.time.now += 60 * second;
    for (let i = 0; i < 125; i++) {
      const answer = await f.visit(link);
      assert.equal(answer.status, 302);
      assert.equal(answer.headers.location, 'https://example.com/pricing');
    }
    assert.equal(f.count('email_link_clicks'), 120);
  } finally {
    f.dispose();
  }
  const g = await fixture();
  try {
    const lead = await g.lead();
    await g.send(lead, oneLink);
    g.db.exec('ALTER TABLE email_link_clicks RENAME TO unavailable_clicks');
    const answer = await g.visit(clickLinks(g.messages[0].html)[0]);
    assert.equal(answer.status, 302);
    assert.equal(answer.headers.location, 'https://example.com/pricing');
  } finally {
    g.dispose();
  }
});

test('Managers switch counting per project; without a public HTTPS address nothing is counted', async () => {
  const f = await fixture();
  try {
    assert.equal(f.project.track_email_opens, true);
    assert.equal(f.project.track_email_clicks, true);
    const bda = await f.bda();
    assert.equal((await f.settings({ track_email_clicks: false }, bda)).status, 403);
    const off = await f.settings({ track_email_clicks: false });
    assert.equal(off.status, 200, off.text);
    assert.equal(off.body.track_email_clicks, false);
    assert.equal(off.body.track_email_opens, true);
    const first = await f.lead();
    await f.send(first);
    assert.equal(clickLinks(f.messages[0].html).length, 0);
    assert.match(f.messages[0].html, /https:\/\/example\.com\/pricing/);
    assert.ok(pixel(f.messages[0].html));
    await f.settings({ track_email_clicks: true, track_email_opens: false });
    const next = await f.lead();
    await f.send(next);
    assert.equal(clickLinks(f.messages[1].html).length, 2);
    assert.equal(pixel(f.messages[1].html), undefined);
    const [engagement] = await f.engagement(next.id);
    assert.equal(engagement.opens_counted, false);
    assert.equal(engagement.clicks_counted, true);
  } finally {
    f.dispose();
  }
  for (const origin of ['', 'http://127.0.0.1:3000']) {
    const g = await fixture(origin);
    try {
      const lead = await g.lead();
      const sent = await g.send(lead);
      assert.equal(sent.status, 201, sent.text);
      assert.doesNotMatch(g.messages[0].html, /\/e\/[co]\//);
      assert.match(g.messages[0].html, /https:\/\/example\.com\/pricing/);
      assert.equal(g.count('email_links') + g.count('funnel_message_opens'), 0);
    } finally {
      g.dispose();
    }
  }
});

test('a plain-text first email is sent unchanged and is not in the rates', async () => {
  const f = await fixture();
  try {
    await f.settings({ first_email_plain_text: true, first_email_allow_links: false });
    const lead = await f.lead();
    const sent = await f.send(lead, '<p>Hello, a short question about pumps for you.</p>');
    assert.equal(sent.status, 201, sent.text);
    assert.equal(f.messages[0].plainTextOnly, true);
    assert.equal(f.count('email_links') + f.count('funnel_message_opens'), 0);
    const { overall } = await f.report();
    assert.equal(overall.sent, 1);
    assert.equal(overall.tracked_opens, 0);
    assert.equal(overall.open_rate, null);
    assert.equal(overall.click_rate, null);
  } finally {
    f.dispose();
  }
});

test('counting never changes a delivery, and a failed send is never counted as sent', async () => {
  const f = await fixture();
  try {
    // The mail server refuses the address: certainly not sent, so nothing is left to count.
    f.state.transport = async (_config, message) => {
      throw new RecipientRejected(message.to, 550);
    };
    const refused = await f.lead();
    assert.equal((await f.send(refused)).status, 422);
    assert.equal(f.count('email_links') + f.count('funnel_message_opens'), 0);
    // Acceptance unknown: the addresses keep working, but it is not a sent email.
    f.state.transport = async () => {
      throw new Error('connection lost');
    };
    const unsure = await f.lead();
    assert.equal((await f.send(unsure)).status, 502);
    f.time.now += 60 * second;
    await f.visit(clickLinks(f.messages[1].html)[0]).expect(302);
    const { overall } = await f.report();
    assert.equal(overall.sent, 0);
    assert.equal(overall.tracked_clicks, 0);
    assert.equal(overall.clicks, 0);
    // Counting is broken: the email still leaves once, with its own links.
    f.state.transport = undefined;
    f.db.exec('ALTER TABLE email_links RENAME TO unavailable_links');
    const lead = await f.lead();
    const sent = await f.send(lead);
    assert.equal(sent.status, 201, sent.text);
    assert.equal(f.messages.length, 3);
    assert.match(f.messages[2].html, /https:\/\/example\.com\/pricing/);
    assert.doesNotMatch(f.messages[2].html, /\/e\/[co]\//);
    assert.equal(
      f.db
        .prepare("SELECT COUNT(*) FROM email_deliveries WHERE lead_id=? AND status='SENT'")
        .pluck()
        .get(lead.id),
      1,
    );
  } finally {
    f.dispose();
  }
});

test('a second email to the same person keeps its own counts', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead();
    await f.send(lead, oneLink);
    f.time.now += 8 * 86_400 * second;
    // The session has expired on this clock, so the second message goes through the same sender.
    const id = f.db.prepare('SELECT id FROM mailboxes').pluck().get() as number;
    await sender(f, id).send(sequenceMail(f, id, lead, 1, false));
    f.time.now += 60 * second;
    await f.visit(clickLinks(f.messages[0].html)[0]).expect(302);
    const [newest, oldest] = await f.engagement(lead.id);
    assert.equal(newest.status, 'SENT');
    assert.equal(oldest.status, 'CLICKED');
  } finally {
    f.dispose();
  }
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
const sender = (f: Fixture, _mailbox: number) =>
  createOutreach(
    f.db,
    async (_config, message) => {
      message.beforeSend?.();
      f.messages.push(message);
    },
    f.origin,
    () => f.time.now,
  );
const sequenceMail = (
  f: Fixture,
  mailbox: number,
  to: { id: number; email: string },
  enrollmentId: number,
  enabled: boolean,
) => {
  const message = {
    projectId: f.project.id,
    leadId: to.id,
    actor: 'QA',
    config: {
      project_id: f.project.id,
      mailbox_id: mailbox,
      configured: true,
      from_email: 'team@example.com',
      from_name: 'Example Team',
      reply_to: '',
      copy_to: '',
      signature: '',
    } as unknown as Parameters<Send>[0],
    to: to.email,
    subject: 'Hello',
    text: 'Hello',
    html: '<html><body>' + oneLink + '</body></html>',
    deliveryKey: `funnel:${enrollmentId}:0`,
    sequenceOpens: { enabled, enrollmentId, step: 0 },
  };
  return { ...message, approval: deliveryApproval(f.db, message, message.config) };
};

test('one status per email: the best signal wins and lands on the email it answers', async () => {
  const f = await fixture();
  try {
    const status = async (id: number) => (await f.engagement(id))[0].status;
    const stamp = () => new Date(f.time.now).toISOString();
    const clicked = async () => {
      const lead = await f.lead();
      await f.send(lead, oneLink);
      f.time.now += 60 * second;
      await f.visit(clickLinks(f.messages.at(-1)!.html)[0]).expect(302);
      f.time.now += second;
      return lead;
    };
    const reply = (lead: { id: number; email: string }, category: string, uid: number) =>
      f.db
        .prepare(
          `INSERT INTO incoming_messages
            (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,
             from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,reply_category,created_at)
           VALUES (?,'k','1',?,?,'[]',?,'P','team@example.com','Re','Text',?,?,?,?,?)`,
        )
        .run(
          f.project.id,
          uid,
          `<r${uid}@pumps.example>`,
          lead.email,
          stamp(),
          f.project.id,
          lead.id,
          category,
          stamp(),
        );
    const a = await clicked();
    reply(a, 'OUT_OF_OFFICE', 1);
    assert.equal(await status(a.id), 'CLICKED');
    reply(a, 'INTERESTED', 2);
    assert.equal(await status(a.id), 'REPLIED');
    const b = await clicked();
    recordBounce(f.db, {
      recipient: b.email,
      projectId: f.project.id,
      leadId: b.id,
      source: 'DSN',
      status: '5.1.1',
    });
    // The bounce record uses the real clock; move it onto the clock of this test.
    f.db.prepare('UPDATE email_bounces SET created_at=?').run(stamp());
    assert.equal(await status(b.id), 'BOUNCED');
    const c = await clicked();
    reply(c, 'INTERESTED', 3);
    const address = /https:\/\/imt\.example\.com(\/unsubscribe\/[a-f0-9]{64})/.exec(
      f.messages.at(-1)!.html,
    )![1];
    await request(f.app).post(address).set('Host', f.host).expect(200);
    f.db
      .prepare('UPDATE email_suppressions SET created_at=? WHERE recipient=?')
      .run(stamp(), c.email);
    assert.equal(await status(c.id), 'UNSUBSCRIBED');
    const { overall } = await f.report();
    assert.deepEqual(
      [overall.sent, overall.clicks, overall.human_replies, overall.bounces, overall.unsubscribes],
      [3, 3, 2, 1, 1],
    );
    assert.equal(overall.click_rate, 1);
  } finally {
    f.dispose();
  }
});

test('sequences keep their own open choice and count clicks; untracked emails lower no rate', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead();
    const created = await f.req('post', f.base + '/funnels', {
      name: 'Quiet sequence',
      audience: 'Pump makers',
      track_opens: false,
      skip_weekends: false,
      steps: [{ delay_days: 0, subject: 'Hello', html: oneLink }],
    });
    assert.equal(created.status, 201, created.text);
    const funnel = created.body;
    const enrollment = Number(
      f.db
        .prepare(
          `INSERT INTO funnel_enrollments
            (project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,status,next_step,next_send_at,created_at,updated_at)
           VALUES (?,?,?,?,1,1,1,'QA','COMPLETED',1,0,?,?)`,
        )
        .run(
          f.project.id,
          funnel.id,
          lead.id,
          lead.email,
          new Date(f.time.now - 5000).toISOString(),
          new Date(f.time.now).toISOString(),
        ).lastInsertRowid,
    );
    const mailbox = f.db.prepare('SELECT id FROM mailboxes').pluck().get() as number;
    const outreach = sender(f, mailbox);
    await outreach.send(sequenceMail(f, mailbox, lead, enrollment, false));
    assert.equal(pixel(f.messages[0].html), undefined);
    assert.equal(clickLinks(f.messages[0].html).length, 1);
    f.time.now += 60 * second;
    await f.visit(clickLinks(f.messages[0].html)[0]).expect(302);
    // The project setting is off; the sequence still decides for itself.
    await f.settings({ track_email_opens: false });
    const other = await f.lead();
    await outreach.send(sequenceMail(f, mailbox, other, enrollment + 1000, true));
    assert.ok(pixel(f.messages[1].html));
    assert.deepEqual(f.db.prepare('SELECT enrollment_id,step FROM funnel_message_opens').all(), [
      { enrollment_id: enrollment + 1000, step: 0 },
    ]);
    const report = await f.report();
    const row = report.by_sequence_step.find((item) => item.funnel_id === funnel.id)!;
    assert.equal(row.sent, 1);
    assert.equal(row.tracked_opens, 0);
    assert.equal(row.open_rate, null);
    assert.equal(row.clicks, 1);
    assert.equal(row.click_rate, 1);
    // An email from before counting existed lowers neither rate.
    f.db
      .prepare(
        `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,kind)
         VALUES (?,?,?,'Old','Old','SENT','','QA','2026-01-05T09:00:00.000Z','outreach')`,
      )
      .run(f.project.id, other.id, other.email);
    const { overall, opens_note } = await f.report();
    assert.equal(overall.sent, 3);
    assert.equal(overall.tracked_clicks, 2);
    assert.equal(overall.click_rate, 0.5);
    assert.equal(overall.tracked_opens, 1);
    assert.match(opens_note, /sent with counting on/);
  } finally {
    f.dispose();
  }
});

test('older sequence opens are matched to their email when the database is upgraded', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead();
    f.db.exec(`DROP INDEX funnel_message_opens_message;
      ALTER TABLE funnel_message_opens DROP COLUMN message_id;
      ALTER TABLE funnel_message_opens DROP COLUMN last_opened_at`);
    const message = Number(
      f.db
        .prepare(
          `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,kind)
           VALUES (?,?,?,'Old','Old','SENT','','QA','2026-11-05T09:00:00.000Z','outreach')`,
        )
        .run(f.project.id, lead.id, lead.email).lastInsertRowid,
    );
    f.db
      .prepare(
        `INSERT INTO email_deliveries (delivery_key,project_id,lead_id,recipient,status,started_at,message_id)
         VALUES ('funnel:7:1',?,?,?,'SENT',1,?)`,
      )
      .run(f.project.id, lead.id, lead.email, message);
    f.db
      .prepare(
        `INSERT INTO funnel_message_opens VALUES (?,?,?,7,1,'2026-11-05T09:00:00.000Z','2026-11-05T10:00:00.000Z',1)`,
      )
      .run(hash('b'.repeat(64)), f.project.id, lead.id);
    installEmailTrackingSchema(f.db);
    installEmailTrackingSchema(f.db);
    assert.equal(
      f.db.prepare('SELECT message_id FROM funnel_message_opens').pluck().get(),
      message,
    );
    const [engagement] = await f.engagement(lead.id);
    assert.equal(engagement.status, 'OPENED');
    assert.equal(engagement.open_count, 1);
  } finally {
    f.dispose();
  }
});

test('a click shows as a warm lead to call, and its records follow the company', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead();
    await f.send(lead, oneLink);
    f.time.now += 60 * second;
    await f.visit(clickLinks(f.messages[0].html)[0]).expect(302);
    const warm = (await f.req('get', f.base + '/calls/warm-leads')).body.leads;
    assert.equal(warm.length, 1);
    assert.equal(warm[0].lead_id, lead.id);
    assert.equal(warm[0].reason, 'Clicked a link without replying');
    const survivor = await f.lead();
    const merged = await f.req('post', f.base + '/duplicates/merge', {
      keep_id: survivor.id,
      drop_id: lead.id,
      confirm: true,
    });
    assert.equal(merged.status, 200, merged.text);
    for (const table of ['email_links', 'email_link_clicks', 'funnel_message_opens'])
      assert.deepEqual(
        f.db
          .prepare('SELECT DISTINCT lead_id FROM ' + table)
          .pluck()
          .all(),
        [survivor.id],
        table,
      );
    const removed = await f.req('delete', `${f.base}/leads/${survivor.id}`);
    assert.equal(removed.status, 200, removed.text);
    assert.equal(
      f.count('email_links') + f.count('email_link_clicks') + f.count('funnel_message_opens'),
      0,
    );
    assert.deepEqual(f.db.pragma('foreign_key_check'), []);
  } finally {
    f.dispose();
  }
});

test('the email history says in plain words what happened', () => {
  const none: EmailEngagement = {
    status: 'SENT',
    opens_counted: false,
    open_count: 0,
    first_opened_at: null,
    last_opened_at: null,
    clicks_counted: false,
    click_count: 0,
    first_clicked_at: null,
    last_clicked_at: null,
    automatic_clicks: 0,
    links: [],
  };
  const show = (engagement: EmailEngagement) =>
    renderToStaticMarkup(createElement(EmailStatusBadge, { engagement })) +
    renderToStaticMarkup(createElement(EmailOutcome, { engagement }));
  assert.match(show(none), /Sent<.*Opens and clicks were not counted for this email/);
  const at = '2026-12-01T10:00:00.000Z';
  const clicked = show({
    ...none,
    status: 'CLICKED',
    opens_counted: true,
    clicks_counted: true,
    click_count: 2,
    first_clicked_at: at,
    last_clicked_at: '2026-12-02T10:00:00.000Z',
    automatic_clicks: 1,
    links: [
      {
        url: 'https://example.com/pricing',
        click_count: 2,
        first_clicked_at: at,
        last_clicked_at: at,
      },
    ],
  });
  assert.match(clicked, /Clicked<.*No open seen yet.*Clicked 2 times, first .*, last /);
  assert.match(clicked, /href="https:\/\/example\.com\/pricing"/);
  assert.match(clicked, /1 possibly automatic click, not counted/);
});

test('a tracked address quoted in a reply is hidden from the assistant', () => {
  const token = 'c'.repeat(64);
  assert.ok(!redactText('See https://imt.example.com/e/c/' + token).includes(token));
  assert.ok(!redactText('See https://imt.example.com/e/o/' + token + '.gif').includes(token));
});

/** Gives a company the current, qualified result that a sequence asks for. */
function qualify(f: Fixture, leadId: number) {
  const stamp = new Date(f.time.now).toISOString();
  f.db
    .prepare(
      "INSERT OR IGNORE INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,1,'{}',?,'QA')",
    )
    .run(f.project.id, stamp);
  f.db
    .prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?')
    .run(f.project.id);
  const run = f.db
    .prepare(
      `INSERT INTO qualification_runs (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by)
       VALUES (?,?,1,1,'{}','[]','qa','qa',?,'QA')`,
    )
    .run(f.project.id, leadId, stamp).lastInsertRowid;
  f.db
    .prepare(
      "UPDATE leads SET status='QUALIFIED',latest_run_id=?,training_version=1,qualified_revision=revision WHERE id=?",
    )
    .run(run, leadId);
}

for (const later of [false, true])
  test(`a sequence started from the composer keeps its own open choice and counts step one${later ? ' (Send later)' : ''}`, async () => {
    const f = await fixture();
    try {
      if (later) f.time.now = Date.parse('2027-01-13T09:00:00.000Z');
      for (const sequenceCounts of [false, true]) {
        // The project setting always says the opposite of the sequence.
        const setting = await f.settings({ track_email_opens: !sequenceCounts });
        assert.equal(setting.status, 200, setting.text);
        const lead = await f.lead();
        qualify(f, lead.id);
        const funnel = await f.req('post', f.base + '/funnels', {
          name: sequenceCounts ? 'Counted sequence' : 'Quiet sequence',
          audience: 'Pump makers',
          track_opens: sequenceCounts,
          skip_weekends: false,
          steps: [
            { delay_days: 0, subject: 'Hello', html: oneLink },
            { delay_days: 3, subject: 'Again', html: oneLink },
          ],
        });
        assert.equal(funnel.status, 201, funnel.text);
        const message = {
          to: lead.email,
          subject: 'Pump bearings',
          html: oneLink,
          funnel_id: funnel.body.id,
        };
        const url = `${f.base}/leads/${lead.id}/email`;
        const before = f.messages.length;
        if (later) {
          const due = f.time.now + 60 * 60 * second;
          const scheduled = await f.req('post', url + '/schedule', {
            ...message,
            scheduled_for: new Date(due).toISOString(),
          });
          assert.equal(scheduled.status, 201, scheduled.text);
          f.time.now = due;
          await f.sendLater.tick(due);
        } else {
          const sent = await f.req('post', url, message);
          assert.equal(sent.status, 201, sent.text);
          assert.equal(sent.body.campaign_error, '');
        }
        assert.equal(f.messages.length, before + 1);
        const { html } = f.messages.at(-1)!;
        assert.equal(Boolean(pixel(html)), sequenceCounts);
        f.time.now += 60 * second;
        await f.visit(clickLinks(html)[0]).expect(302);
        if (sequenceCounts) await f.visit(pixel(html)!).expect(200);
        const step = (await f.report()).by_sequence_step.find(
          (row) => row.funnel_id === funnel.body.id && row.step === 0,
        )!;
        assert.deepEqual(
          [step.sent, step.tracked_clicks, step.clicks, step.tracked_opens, step.opens],
          [1, 1, 1, sequenceCounts ? 1 : 0, sequenceCounts ? 1 : 0],
        );
        const listed = (await f.req('get', f.base + '/funnels')).body.funnels.find(
          (row: { id: number }) => row.id === funnel.body.id,
        );
        assert.equal(listed.counts.opened, sequenceCounts ? 1 : 0);
      }
    } finally {
      f.dispose();
    }
  });

test('a reply recorded by hand shows on the email it answers', async () => {
  const f = await fixture();
  try {
    const lead = await f.lead();
    const statuses = async () => (await f.engagement(lead.id)).map((email) => email.status);
    /** Records an outcome the way the page does, on the clock of this test. */
    const record = async (outcome: string) => {
      const saved = await f.req('post', `${f.base}/leads/${lead.id}/outreach-events`, {
        outcome,
        notes: 'They answered by phone.',
      });
      assert.equal(saved.status, 201, saved.text);
      f.db
        .prepare('UPDATE outreach_events SET created_at=? WHERE id=(SELECT MAX(id) FROM outreach_events)')
        .run(new Date(f.time.now).toISOString());
    };
    await f.send(lead, oneLink);
    f.time.now += 60 * second;
    // Handing a company to Sales records an interest, which is not an answer to an email.
    recordOutcome(f.db, f.project, lead.id, 'INTERESTED', handoffNotes, 'QA');
    f.db.prepare('UPDATE outreach_events SET created_at=?').run(new Date(f.time.now).toISOString());
    await record('STOPPED');
    assert.deepEqual(await statuses(), ['SENT']);
    await record('REPLIED');
    f.time.now += 25 * 3600 * second;
    const followUp = await f.send(lead, '<p>Following up.</p>' + oneLink);
    assert.equal(followUp.status, 201, followUp.text);
    // Newest first: the reply answers the first email only.
    assert.deepEqual(await statuses(), ['SENT', 'REPLIED']);
    assert.equal((await f.report()).overall.human_replies, 1);
    // A colleague mailed since does not take the main contact's answer.
    f.time.now += 60 * second;
    f.db
      .prepare(
        `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,kind)
         VALUES (?,?,'colleague@pumps.example','Hi','Hi','SENT','','QA',?,'outreach')`,
      )
      .run(f.project.id, lead.id, new Date(f.time.now).toISOString());
    f.time.now += 60 * second;
    await record('INTERESTED');
    assert.deepEqual(await statuses(), ['SENT', 'REPLIED', 'REPLIED']);
    // With no email to the current main contact, the latest one to the company is answered.
    f.db.prepare("UPDATE leads SET contact_email='new@pumps.example' WHERE id=?").run(lead.id);
    assert.deepEqual(await statuses(), ['REPLIED', 'SENT', 'REPLIED']);
  } finally {
    f.dispose();
  }
});

test('the Calls page and hand-recorded replies look up one company through an index', async () => {
  const f = await fixture();
  try {
    const prepare = f.db.prepare.bind(f.db);
    let sql = '';
    let replies = '';
    f.db.prepare = ((source: string) => {
      if (source.includes("o.created_by<>'Mailbox'")) replies = source;
      if (source.includes('funnel_message_opens') && source.includes('click_count')) sql = source;
      return prepare(source);
    }) as typeof f.db.prepare;
    assert.equal((await f.req('get', f.base + '/calls/warm-leads')).status, 200);
    const plan = (prepare('EXPLAIN QUERY PLAN ' + sql).all(f.project.id) as { detail: string }[])
      .map((row) => row.detail)
      .filter((detail) => /^SEARCH o /.test(detail));
    assert.equal(plan.length, 2);
    for (const detail of plan) assert.match(detail, /lead_id=\?/);
    await f.report();
    const answered = prepare('EXPLAIN QUERY PLAN ' + replies).all(f.project.id, '') as {
      detail: string;
    }[];
    assert.ok(answered.some(({ detail }) => /^SEARCH m .*lead_id=\?/.test(detail)));
  } finally {
    f.dispose();
  }
});
