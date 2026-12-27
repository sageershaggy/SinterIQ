import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { suppressRecipient } from '../server/outreach';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-cform-admin-2026';
const bdaPassword = 'Disposable-cform-bda-2026';
const salesPassword = 'Disposable-cform-sales-2026';

const ORIGIN = 'https://forms.example.com';
const HOST = new URL(ORIGIN).host;

const noAi: Generate = async () => {
  throw new Error('This suite must never call a provider.');
};

const validConsent =
  'I agree that Innovista Digital may contact me about AI Lead Desk by email and phone, using the details I have given here. I can ask to stop at any time.';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string, host = HOST): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

function encodeForm(entries: Array<[string, string]>): string {
  return entries.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
}

function extractTimeToken(html: string): string {
  const m = html.match(/<input[^>]+name="t"[^>]+value="([^"]+)"/i) ||
    html.match(/<input[^>]+value="([^"]+)"[^>]+name="t"/i);
  assert.ok(m, 'Expected hidden input name="t" in form HTML');
  return m[1]
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function assertNoCorsHeaders(headers: Record<string, unknown>) {
  for (const key of Object.keys(headers)) {
    assert.ok(
      !key.toLowerCase().startsWith('access-control-'),
      `Unexpected CORS header ${key}: ${String(headers[key])}`,
    );
  }
}

async function createFixture(opts?: {
  trustProxy?: boolean;
  startTimeMs?: number;
  generate?: Generate;
  sendMail?: Send;
  withTeam?: boolean;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-cform-'));
  const prevTrustProxy = process.env.INNOVISTA_TRUST_PROXY;
  if (opts?.trustProxy) process.env.INNOVISTA_TRUST_PROXY = '1';
  else delete process.env.INNOVISTA_TRUST_PROXY;

  let currentMs = opts?.startTimeMs ?? Date.UTC(2026, 5, 15, 10, 0, 0);
  const clock = () => currentMs;

  const sentMessages: Parameters<Send>[1][] = [];
  const sendMail: Send =
    opts?.sendMail ??
    (async (_cfg, msg) => {
      msg.beforeSend?.();
      sentMessages.push(msg);
    });

  const instance = createApp({
    dataDir: dir,
    origin: ORIGIN,
    generate: opts?.generate ?? noAi,
    sendMail,
    clock,
    runJobs: false,
  });

  if (prevTrustProxy === undefined) delete process.env.INNOVISTA_TRUST_PROXY;
  else process.env.INNOVISTA_TRUST_PROXY = prevTrustProxy;

  const { app, db, secrets } = instance;

  const adminAgent = request.agent(app);
  const setup = await makeCaller(adminAgent, '')('post', '/auth/setup', {
    name: 'Manager Forms',
    username: 'manager-forms',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const adminId = setup.body.user.id as number;
  const adminCsrf = setup.body.csrf_token as string;
  const admin = makeCaller(adminAgent, adminCsrf);

  async function createUser(
    name: string,
    username: string,
    password: string,
    role: 'researcher' | 'sales',
  ) {
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(app);
    const login = await makeCaller(agent, '')('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id: created.body.id as number,
      name,
      agent,
      call: makeCaller(agent, login.body.csrf_token),
    };
  }

  const p1 = await admin('post', '/projects', {
    name: 'Forms Project Alpha',
    description: 'Alpha',
  });
  assert.equal(p1.status, 201, p1.text);
  const projectId = p1.body.id as number;

  const p2 = await admin('post', '/projects', {
    name: 'Forms Project Beta',
    description: 'Beta',
  });
  assert.equal(p2.status, 201, p2.text);
  const otherProjectId = p2.body.id as number;

  const emptyUser = {
    id: 0,
    name: '',
    agent: adminAgent,
    call: admin,
  };
  let bda = emptyUser;
  let outsiderBda = emptyUser;
  let sales = emptyUser;
  if (opts?.withTeam) {
    bda = await createUser('BDA Forms', 'bda-forms', bdaPassword, 'researcher');
    outsiderBda = await createUser('Outsider BDA', 'outsider-bda', bdaPassword, 'researcher');
    sales = await createUser('Sales Forms', 'sales-forms', salesPassword, 'sales');
    assert.equal(
      (await admin('put', `/users/${bda.id}/projects`, { project_ids: [projectId] })).status,
      200,
    );
    assert.equal(
      (await admin('put', `/users/${sales.id}/projects`, { project_ids: [projectId] })).status,
      200,
    );
  }

  const brandsRes = await admin('get', '/brands');
  assert.equal(brandsRes.status, 200, brandsRes.text);
  const brand = brandsRes.body[0] as { id: number; name: string; services: string[] };

  async function createCampaign(
    targetProjectId: number,
    overrides: Record<string, unknown> = {},
    startLive = true,
  ) {
    const created = await admin('post', `/projects/${targetProjectId}/campaigns`, {
      name: 'UAE LinkedIn Ad',
      channel: 'LinkedIn ad',
      brand_id: brand.id,
      service: brand.services[0],
      lane: 'UAE SMEs',
      headline: 'Request an AI audit',
      intro: 'Tell us what you are looking for.',
      consent_text: validConsent,
      privacy_url: 'https://innovista.example/privacy',
      assign_to: null,
      daily_cap: 200,
      ...overrides,
    });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (startLive) {
      const live = await admin('post', `/projects/${targetProjectId}/campaigns/${id}/status`, {
        status: 'LIVE',
      });
      assert.equal(live.status, 200, live.text);
    }
    const linkRes = await admin('get', `/projects/${targetProjectId}/campaigns/${id}/link`);
    assert.equal(linkRes.status, 200, linkRes.text);
    const url = linkRes.body.url as string;
    const token = url.split('/c/')[1];
    assert.match(token, /^[a-f0-9]{64}$/);
    return { id, token, url, campaign: created.body };
  }

  const campaign = await createCampaign(projectId);

  function mintT(campaignId: number, ageMs = 5000): string {
    return secrets.encrypt(JSON.stringify({ c: campaignId, i: currentMs - ageMs }));
  }

  async function form(token: string, ip?: string) {
    let req = request(app).get(`/c/${token}`).set('Host', HOST);
    if (ip) req = req.set('X-Forwarded-For', ip);
    const res = await req;
    const t = res.status === 200 ? extractTimeToken(res.text) : '';
    return { res, t };
  }

  async function postForm(
    token: string,
    fields: Record<string, string | undefined>,
    options?: {
      campaignId?: number;
      ageMs?: number;
      ip?: string;
      origin?: string | null;
      host?: string;
      extraEntries?: Array<[string, string]>;
      omitT?: boolean;
      overrideT?: string;
    },
  ) {
    const cid = options?.campaignId ?? campaign.id;
    const merged: Record<string, string | undefined> = {
      company: 'Kestrel Robotics LLC',
      name: 'Nadia Haddad',
      email: 'nadia@kestrel-robotics.example',
      phone: '+971 50 123 4567',
      ask: 'Looking for an AI audit for our sales desk.',
      consent: 'yes',
      homepage: '',
      ...fields,
    };
    const entries: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(merged)) {
      if (v !== undefined) entries.push([k, v]);
    }
    if (!options?.omitT) {
      entries.push(['t', options?.overrideT ?? mintT(cid, options?.ageMs ?? 5000)]);
    }
    if (options?.extraEntries) {
      entries.push(...options.extraEntries);
    }
    let req = request(app)
      .post(`/c/${token}`)
      .set('Host', options?.host ?? HOST)
      .set('Content-Type', 'application/x-www-form-urlencoded');
    if (options?.ip) req = req.set('X-Forwarded-For', options.ip);
    if (options?.origin !== undefined && options.origin !== null) {
      req = req.set('Origin', options.origin);
    }
    return req.send(encodeForm(entries));
  }

  return {
    app,
    db,
    secrets,
    dir,
    adminId,
    adminAgent,
    adminCsrf,
    admin,
    bda,
    outsiderBda,
    sales,
    projectId,
    otherProjectId,
    brand,
    campaign,
    sentMessages,
    createCampaign,
    form,
    postForm,
    mintT,
    getNow: () => currentMs,
    setNow: (ms: number) => {
      currentMs = ms;
    },
    advanceMs: (delta: number) => {
      currentMs += delta;
    },
    dispose() {
      if (db.open) db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// --- Page and headers ---

test('1. GET live: 200 HTML with brand, headline, five fields, consent, honeypot, t and strict security headers', async () => {
  const fx = await createFixture();
  try {
    const { res, t } = await fx.form(fx.campaign.token);
    assert.equal(res.status, 200, res.text);
    assert.match(res.headers['content-type'] || '', /text\/html/i);
    assert.ok(res.text.includes(fx.brand.name), 'brand name missing');
    assert.ok(res.text.includes('Request an AI audit'), 'headline missing');
    assert.ok(res.text.includes('Tell us what you are looking for.'), 'intro missing');
    assert.ok(res.text.includes('name="company"'), 'company field missing');
    assert.ok(res.text.includes('name="name"'), 'name field missing');
    assert.ok(res.text.includes('name="email"'), 'email field missing');
    assert.ok(res.text.includes('name="phone"'), 'phone field missing');
    assert.ok(res.text.includes('name="ask"'), 'ask field missing');
    assert.ok(res.text.includes('name="consent"'), 'consent checkbox missing');
    assert.ok(res.text.includes(validConsent), 'exact consent text missing');
    assert.ok(res.text.includes('Privacy notice'), 'privacy link missing');
    assert.ok(res.text.includes('rel="noreferrer noopener"'), 'privacy rel missing');
    assert.ok(res.text.includes('name="homepage"'), 'honeypot missing');
    assert.ok(res.text.includes('Leave this empty'), 'honeypot label missing');
    assert.ok(t.startsWith('enc:v1:'), 'time token must start with enc:v1:');
    assert.ok(!/<script\b/i.test(res.text), 'page must contain no script');

    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
    assert.equal(res.headers['referrer-policy'], 'same-origin');
    assert.equal(String(res.headers['x-frame-options']).toUpperCase(), 'DENY');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');

    const csp = String(res.headers['content-security-policy'] || '');
    assert.ok(csp.includes("default-src 'none'"), `missing default-src none: ${csp}`);
    assert.ok(csp.includes("form-action 'self'"), `missing form-action self: ${csp}`);
    assert.ok(csp.includes("frame-ancestors 'none'"), `missing frame-ancestors none: ${csp}`);
    assert.ok(csp.includes("base-uri 'none'"), `missing base-uri none: ${csp}`);
    assert.ok(!csp.includes('script-src'), `CSP must not include script-src: ${csp}`);
    assertNoCorsHeaders(res.headers);
  } finally {
    fx.dispose();
  }
});

test('2. The page escapes campaign headline HTML so XSS payload renders as text', async () => {
  const fx = await createFixture();
  try {
    const xss = '<img src=x onerror=alert(1)>';
    const camp = await fx.createCampaign(fx.projectId, {
      name: 'XSS Escaping Test',
      headline: xss,
    });
    const { res } = await fx.form(camp.token);
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes(xss), 'raw HTML payload must not appear');
    assert.ok(
      res.text.includes('&lt;img src=x onerror=alert(1)&gt;'),
      'escaped text must appear',
    );
  } finally {
    fx.dispose();
  }
});

test('3. Bad token (short, uppercase, 65 chars, slash), unknown 64-hex, DRAFT, PAUSED all 404 byte-identical', async () => {
  const fx = await createFixture();
  try {
    const draft = await fx.createCampaign(
      fx.projectId,
      { name: 'Draft Campaign' },
      false,
    );
    const paused = await fx.createCampaign(fx.projectId, { name: 'Paused Campaign' }, true);
    assert.equal(
      (
        await fx.admin('post', `/projects/${fx.projectId}/campaigns/${paused.id}/status`, {
          status: 'PAUSED',
        })
      ).status,
      200,
    );

    const unknownToken = crypto.randomBytes(32).toString('hex');
    const paths = [
      '/c/short',
      '/c/' + fx.campaign.token.toUpperCase(),
      '/c/' + fx.campaign.token + 'a',
      '/c/' + fx.campaign.token.slice(0, 20) + '/' + fx.campaign.token.slice(20),
      '/c/' + unknownToken,
      '/c/' + draft.token,
      '/c/' + paused.token,
    ];

    const bodies: string[] = [];
    for (const p of paths) {
      const res = await request(fx.app).get(p).set('Host', HOST);
      assert.equal(res.status, 404, `${p} expected 404 got ${res.status}`);
      assert.ok(res.text.includes('This form is not available.'));
      assertNoCorsHeaders(res.headers);
      bodies.push(res.text);
    }
    for (let i = 1; i < bodies.length; i++) {
      assert.equal(bodies[i], bodies[0], `404 body mismatch for ${paths[i]}`);
    }
  } finally {
    fx.dispose();
  }
});

test('4. HEAD and GET write nothing (row counts unchanged)', async () => {
  const fx = await createFixture();
  try {
    const counts = () => ({
      leads: (fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n,
      subs: (fx.db.prepare('SELECT COUNT(*) n FROM campaign_submissions').get() as { n: number }).n,
      stats: (fx.db.prepare('SELECT COUNT(*) n FROM campaign_form_stats').get() as { n: number }).n,
      audits: (fx.db.prepare('SELECT COUNT(*) n FROM audit_events').get() as { n: number }).n,
      notifs: (fx.db.prepare('SELECT COUNT(*) n FROM notifications').get() as { n: number }).n,
      projNotifs: (
        fx.db.prepare('SELECT COUNT(*) n FROM project_notifications').get() as { n: number }
      ).n,
    });
    const before = counts();

    const getRes = await request(fx.app).get(`/c/${fx.campaign.token}`).set('Host', HOST);
    assert.equal(getRes.status, 200);
    const headRes = await request(fx.app).head(`/c/${fx.campaign.token}`).set('Host', HOST);
    assert.equal(headRes.status, 200);
    assert.equal(headRes.text || '', '');

    assert.deepEqual(counts(), before);
  } finally {
    fx.dispose();
  }
});

test('5. OPTIONS, PUT, PATCH, DELETE answer 405 with Allow header and no CORS headers', async () => {
  const fx = await createFixture();
  try {
    for (const method of ['options', 'put', 'patch', 'delete'] as const) {
      const res = await request(fx.app)[method](`/c/${fx.campaign.token}`)
        .set('Host', HOST)
        .set('Origin', 'https://evil.example');
      assert.equal(res.status, 405, `${method.toUpperCase()} expected 405 got ${res.status}`);
      assert.ok(String(res.headers['allow'] || '').includes('GET'));
      assert.ok(String(res.headers['allow'] || '').includes('HEAD'));
      assert.ok(String(res.headers['allow'] || '').includes('POST'));
      assertNoCorsHeaders(res.headers);
    }
  } finally {
    fx.dispose();
  }
});

// --- Success, duplicates and no echo ---

test('6. Valid POST creates lead, submission, field history, sanitized audit and notification', async () => {
  const fx = await createFixture();
  try {
    const res = await fx.postForm(fx.campaign.token, {});
    assert.equal(res.status, 200, res.text);
    assert.ok(res.text.includes('Thank you. We have your details and will be in touch.'));

    const leads = fx.db
      .prepare('SELECT * FROM leads WHERE project_id=?')
      .all(fx.projectId) as Array<Record<string, unknown>>;
    assert.equal(leads.length, 1);
    const lead = leads[0];
    assert.equal(lead.name, 'Kestrel Robotics LLC');
    assert.equal(lead.created_via, 'campaign');
    assert.equal(lead.created_by, null);
    assert.equal(lead.intake_channel, 'campaign');
    assert.equal(lead.lane, 'UAE SMEs');
    assert.equal(lead.channel, 'LinkedIn ad');
    assert.equal(lead.brand_id, fx.brand.id);
    assert.equal(lead.brand_fixed_at, null);
    assert.equal(lead.campaign_id, fx.campaign.id);
    assert.equal(lead.assigned_to, null);
    assert.equal(lead.contact_name, 'Nadia Haddad');
    assert.equal(lead.contact_email, 'nadia@kestrel-robotics.example');
    assert.equal(lead.contact_phone, '+971 50 123 4567');
    assert.equal(lead.notes, '');

    const stageEvents = fx.db
      .prepare('SELECT * FROM lead_status_events WHERE project_id=? AND lead_id=?')
      .all(fx.projectId, lead.id);
    assert.equal(stageEvents.length, 0, 'Unassigned lead starts at stage New with no events');

    const subs = fx.db
      .prepare('SELECT * FROM campaign_submissions WHERE project_id=? AND campaign_id=?')
      .all(fx.projectId, fx.campaign.id) as Array<Record<string, unknown>>;
    assert.equal(subs.length, 1);
    assert.equal(subs[0].lead_id, lead.id);
    assert.equal(subs[0].outcome, 'CREATED');
    assert.equal(subs[0].campaign_revision, 1);
    assert.equal(subs[0].consent_text, validConsent);
    assert.equal(subs[0].consent_at, subs[0].created_at);
    assert.equal(subs[0].ask, 'Looking for an AI audit for our sales desk.');
    assert.equal(subs[0].erased_at, null);

    const history = fx.db
      .prepare('SELECT * FROM lead_field_history WHERE project_id=? AND lead_id=?')
      .all(fx.projectId, lead.id) as Array<Record<string, unknown>>;
    // That a person gave the email is kept, so it ranks as confirmed. The address itself is not.
    assert.equal(history.length, 2);
    assert.ok(history.every((row) => row.origin === 'person'));
    const email = history.find((row) => row.field === 'contact_email')!;
    assert.deepEqual([email.previous_value, email.new_value], ['', '']);

    const audits = fx.db
      .prepare("SELECT * FROM audit_events WHERE project_id=? AND action='campaign.submission'")
      .all(fx.projectId) as Array<{ actor: string; detail: string }>;
    assert.equal(audits.length, 1);
    assert.equal(audits[0].actor, 'Campaign form');
    assert.ok(!audits[0].detail.includes('Kestrel'));
    assert.ok(!audits[0].detail.includes('Nadia'));
    assert.ok(!audits[0].detail.includes('nadia@'));
    assert.ok(!audits[0].detail.includes('4567'));

    const notifs = fx.db
      .prepare("SELECT * FROM notifications WHERE project_id=? AND kind='campaign'")
      .all(fx.projectId) as Array<{ account_id: number; title: string }>;
    assert.equal(notifs.length, 1);
    assert.equal(notifs[0].account_id, fx.adminId);
    assert.equal(notifs[0].title, 'New companies came in from UAE LinkedIn Ad.');
    assert.ok(!notifs[0].title.includes('Kestrel'));
  } finally {
    fx.dispose();
  }
});

test('7. Campaign edit updates revision and consent text for new submissions while preserving old submissions', async () => {
  const fx = await createFixture();
  try {
    const first = await fx.postForm(fx.campaign.token, {
      company: 'First Revision Co',
      email: 'first@rev.example',
    });
    assert.equal(first.status, 200);

    const updatedConsent =
      'I consent that Innovista Digital may reach out by email or phone about AI Lead Desk. Opt out anytime.';
    const edited = await fx.admin(
      'put',
      `/projects/${fx.projectId}/campaigns/${fx.campaign.id}`,
      {
        name: 'UAE LinkedIn Ad',
        channel: 'LinkedIn ad',
        brand_id: fx.brand.id,
        service: fx.brand.services[0],
        lane: 'UAE SMEs',
        headline: 'Request an AI audit',
        intro: 'Updated intro.',
        consent_text: updatedConsent,
        privacy_url: 'https://innovista.example/privacy',
        assign_to: null,
        daily_cap: 200,
      },
    );
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.body.revision, 2);

    const second = await fx.postForm(fx.campaign.token, {
      company: 'Second Revision Co',
      email: 'second@rev.example',
    });
    assert.equal(second.status, 200);

    const subs = fx.db
      .prepare('SELECT company, campaign_revision, consent_text FROM campaign_submissions ORDER BY id')
      .all() as Array<{ company: string; campaign_revision: number; consent_text: string }>;
    assert.equal(subs.length, 2);
    assert.equal(subs[0].campaign_revision, 1);
    assert.equal(subs[0].consent_text, validConsent);
    assert.equal(subs[1].campaign_revision, 2);
    assert.equal(subs[1].consent_text, updatedConsent);
  } finally {
    fx.dispose();
  }
});

test('8. With assign_to set the company is Assigned to that person; without it, it has no owner', async () => {
  const fx = await createFixture({ withTeam: true });
  try {
    const unassignedRes = await fx.postForm(fx.campaign.token, {
      company: 'Unassigned Co',
      email: 'u@unassigned.example',
    });
    assert.equal(unassignedRes.status, 200);
    const uLead = fx.db
      .prepare('SELECT id, assigned_to FROM leads WHERE name=?')
      .get('Unassigned Co') as { id: number; assigned_to: number | null };
    assert.equal(uLead.assigned_to, null);

    const assignedCamp = await fx.createCampaign(fx.projectId, {
      name: 'Assigned Campaign',
      assign_to: fx.bda.id,
    });
    const assignedRes = await fx.postForm(
      assignedCamp.token,
      { company: 'Assigned Co', email: 'a@assigned.example' },
      { campaignId: assignedCamp.id },
    );
    assert.equal(assignedRes.status, 200);
    const aLead = fx.db
      .prepare('SELECT id, assigned_to FROM leads WHERE name=?')
      .get('Assigned Co') as { id: number; assigned_to: number | null };
    assert.equal(aLead.assigned_to, fx.bda.id);

    const stageRow = fx.db
      .prepare(
        'SELECT to_status, cause, created_by FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
      )
      .get(fx.projectId, aLead.id) as { to_status: string; cause: string; created_by: string };
    assert.equal(stageRow.to_status, 'ASSIGNED');
    assert.equal(stageRow.cause, 'system');

    const notif = fx.db
      .prepare("SELECT account_id FROM notifications WHERE project_id=? AND lead_id=? AND kind='campaign'")
      .get(fx.projectId, aLead.id) as { account_id: number };
    assert.equal(notif.account_id, fx.bda.id);
  } finally {
    fx.dispose();
  }
});

test('9. No echo: none of submitted company, name, email, phone or ask appear in any outcome response', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const secretsToHide = {
      company: 'UniqueEchoCorp-991',
      name: 'UniqueEchoPerson-992',
      email: 'echo993@unique-echo.example',
      phone: '+971559949940',
      ask: 'UniqueEchoAskPhrase-995',
    };
    const assertNoEcho = (label: string, body: string) => {
      for (const [k, v] of Object.entries(secretsToHide)) {
        assert.ok(!body.includes(v), `${label} echoed ${k} (${v})`);
      }
    };

    // Created
    const rCreated = await fx.postForm(fx.campaign.token, secretsToHide, { ip: '203.0.113.11' });
    assert.equal(rCreated.status, 200);
    assertNoEcho('created', rCreated.text);

    // Duplicate
    const rDup = await fx.postForm(fx.campaign.token, secretsToHide, { ip: '203.0.113.12' });
    assert.equal(rDup.status, 200);
    assertNoEcho('duplicate', rDup.text);

    // Invalid (missing consent)
    const rInv = await fx.postForm(
      fx.campaign.token,
      { ...secretsToHide, consent: 'no' },
      { ip: '203.0.113.13' },
    );
    assert.equal(rInv.status, 400);
    assertNoEcho('invalid', rInv.text);

    // Spam (honeypot)
    const rSpam = await fx.postForm(
      fx.campaign.token,
      { ...secretsToHide, homepage: 'https://spam.example' },
      { ip: '203.0.113.14' },
    );
    assert.equal(rSpam.status, 200);
    assertNoEcho('spam', rSpam.text);

    // Refused (wrong Origin)
    const rRefused = await fx.postForm(fx.campaign.token, secretsToHide, {
      ip: '203.0.113.15',
      origin: 'https://evil.example',
    });
    assert.equal(rRefused.status, 403);
    assertNoEcho('refused', rRefused.text);

    // Capped
    const capCamp = await fx.createCampaign(fx.projectId, {
      name: 'Cap Echo Test',
      daily_cap: 1,
    });
    assert.equal(
      (
        await fx.postForm(capCamp.token, secretsToHide, {
          campaignId: capCamp.id,
          ip: '203.0.113.16',
        })
      ).status,
      200,
    );
    const rCapped = await fx.postForm(capCamp.token, secretsToHide, {
      campaignId: capCamp.id,
      ip: '203.0.113.17',
    });
    assert.equal(rCapped.status, 429);
    assertNoEcho('capped', rCapped.text);
  } finally {
    fx.dispose();
  }
});

test('10. Thank-you response is byte-identical for new, duplicate, honeypot, too-fast, link-stuffed and suppressed email', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    suppressRecipient(fx.db, 'suppressed@blocked.example', 'Opted out');

    const rNew = await fx.postForm(
      fx.campaign.token,
      { company: 'Identical One', email: 'one@identical.example' },
      { ip: '203.0.113.21' },
    );
    const rDup = await fx.postForm(
      fx.campaign.token,
      { company: 'Identical One', email: 'one@identical.example' },
      { ip: '203.0.113.22' },
    );
    const rHp = await fx.postForm(
      fx.campaign.token,
      { company: 'Identical HP', email: 'hp@identical.example', homepage: 'bot' },
      { ip: '203.0.113.23' },
    );
    const rFast = await fx.postForm(
      fx.campaign.token,
      { company: 'Identical Fast', email: 'fast@identical.example' },
      { ip: '203.0.113.24', ageMs: 500 },
    );
    const rLinks = await fx.postForm(
      fx.campaign.token,
      {
        company: 'Identical Links',
        email: 'links@identical.example',
        ask: 'See https://a.example https://b.example https://c.example',
      },
      { ip: '203.0.113.25' },
    );
    const rSup = await fx.postForm(
      fx.campaign.token,
      { company: 'Identical Suppressed', email: 'suppressed@blocked.example' },
      { ip: '203.0.113.26' },
    );

    for (const [label, r] of [
      ['new', rNew],
      ['dup', rDup],
      ['honeypot', rHp],
      ['fast', rFast],
      ['links', rLinks],
      ['suppressed', rSup],
    ] as const) {
      assert.equal(r.status, 200, `${label} expected 200`);
      assert.equal(r.text, rNew.text, `${label} body differed from new`);
    }
  } finally {
    fx.dispose();
  }
});

test('11. Duplicate by name (Acme Ltd, ACME, acme, ltd.) creates no second lead and leaves existing lead untouched', async () => {
  const fx = await createFixture({ trustProxy: true, withTeam: true });
  try {
    const created = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Acme Ltd',
      website: 'https://acme.example',
      country: 'UAE',
      contact_name: 'Original Owner',
      contact_email: 'owner@acme.example',
      notes: 'Important original note',
      assign_to: fx.bda.id,
    });
    assert.equal(created.status, 201, created.text);
    const leadId = created.body.id as number;

    const snapshot = () => {
      const { came_to_us_at: _mark, ...lead } = fx.db
        .prepare('SELECT * FROM leads WHERE id=?')
        .get(leadId) as Record<string, unknown>;
      return {
        lead,
        runs: fx.db.prepare('SELECT * FROM qualification_runs WHERE lead_id=?').all(leadId),
        events: fx.db.prepare('SELECT * FROM lead_status_events WHERE lead_id=?').all(leadId),
      };
    };
    const before = snapshot();

    for (const [idx, variant] of ['Acme Ltd', 'ACME', 'acme, ltd.'].entries()) {
      const res = await fx.postForm(
        fx.campaign.token,
        { company: variant, email: `other${idx}@different.example`, ask: `Variant ${idx}` },
        { ip: `203.0.113.${30 + idx}` },
      );
      assert.equal(res.status, 200);
    }

    const totalLeads = (
      fx.db.prepare('SELECT COUNT(*) n FROM leads WHERE project_id=?').get(fx.projectId) as {
        n: number;
      }
    ).n;
    assert.equal(totalLeads, 1);
    assert.deepEqual(snapshot(), before);

    const subs = fx.db
      .prepare('SELECT lead_id, outcome FROM campaign_submissions WHERE campaign_id=? ORDER BY id')
      .all(fx.campaign.id) as Array<{ lead_id: number; outcome: string }>;
    assert.equal(subs.length, 3);
    assert.ok(subs.every((s) => s.lead_id === leadId && s.outcome === 'DUPLICATE'));
  } finally {
    fx.dispose();
  }
});

test('12. Duplicate by contact email under a different company name leaves existing lead untouched', async () => {
  const fx = await createFixture();
  try {
    const created = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Original Company Name',
      contact_email: 'buyer@shared-domain.example',
    });
    assert.equal(created.status, 201);
    const leadId = created.body.id as number;
    const { came_to_us_at: _beforeMark, ...before } = fx.db
      .prepare('SELECT * FROM leads WHERE id=?')
      .get(leadId) as Record<string, unknown>;

    const res = await fx.postForm(fx.campaign.token, {
      company: 'Totally Different Subsidiary',
      email: 'BUYER@shared-domain.example',
    });
    assert.equal(res.status, 200);

    assert.equal(
      (
        fx.db.prepare('SELECT COUNT(*) n FROM leads WHERE project_id=?').get(fx.projectId) as {
          n: number;
        }
      ).n,
      1,
    );
    const { came_to_us_at: afterMark, ...after } = fx.db
      .prepare('SELECT * FROM leads WHERE id=?')
      .get(leadId) as Record<string, unknown>;
    assert.deepEqual(after, before);
    assert.ok(afterMark, 'duplicate on New company without a mark sets came_to_us_at');
    const sub = fx.db
      .prepare('SELECT lead_id, outcome FROM campaign_submissions WHERE campaign_id=?')
      .get(fx.campaign.id) as { lead_id: number; outcome: string };
    assert.deepEqual(sub, { lead_id: leadId, outcome: 'DUPLICATE' });
  } finally {
    fx.dispose();
  }
});

test('13. Same company name in another project creates a new lead there (matching is per project)', async () => {
  const fx = await createFixture();
  try {
    const betaCamp = await fx.createCampaign(fx.otherProjectId, {
      name: 'Beta Campaign',
    });
    const r1 = await fx.postForm(fx.campaign.token, {
      company: 'Cross Project Co',
      email: 'info@cross-project.example',
    });
    const r2 = await fx.postForm(
      betaCamp.token,
      { company: 'Cross Project Co', email: 'info@cross-project.example' },
      { campaignId: betaCamp.id },
    );
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);

    const alphaCount = (
      fx.db.prepare('SELECT COUNT(*) n FROM leads WHERE project_id=?').get(fx.projectId) as {
        n: number;
      }
    ).n;
    const betaCount = (
      fx.db.prepare('SELECT COUNT(*) n FROM leads WHERE project_id=?').get(fx.otherProjectId) as {
        n: number;
      }
    ).n;
    assert.equal(alphaCount, 1);
    assert.equal(betaCount, 1);
  } finally {
    fx.dispose();
  }
});

test('14. Archived duplicate stays archived and records DUPLICATE submission', async () => {
  const fx = await createFixture();
  try {
    const created = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Archived Corp',
      contact_email: 'old@archived.example',
    });
    assert.equal(created.status, 201);
    const leadId = created.body.id as number;
    const archived = await fx.admin(
      'post',
      `/projects/${fx.projectId}/leads/${leadId}/archive`,
      { reason: 'COMPANY_CLOSED' },
    );
    assert.equal(archived.status, 200, archived.text);

    const before = fx.db.prepare('SELECT * FROM leads WHERE id=?').get(leadId) as {
      archived_at: string | null;
    };
    assert.ok(before.archived_at);

    const res = await fx.postForm(fx.campaign.token, {
      company: 'Archived Corp',
      email: 'new@archived.example',
    });
    assert.equal(res.status, 200);

    const after = fx.db.prepare('SELECT * FROM leads WHERE id=?').get(leadId);
    assert.deepEqual(after, before);
    const sub = fx.db
      .prepare('SELECT lead_id, outcome FROM campaign_submissions WHERE campaign_id=?')
      .get(fx.campaign.id) as { lead_id: number; outcome: string };
    assert.deepEqual(sub, { lead_id: leadId, outcome: 'DUPLICATE' });
  } finally {
    fx.dispose();
  }
});

test('15. Suppressed email creates company, leaves email_suppressions unchanged, and send is still refused 409', async () => {
  const fx = await createFixture();
  try {
    const email = 'do-not-mail@suppressed.example';
    suppressRecipient(fx.db, email, 'Recipient opted out');
    const beforeSup = fx.db
      .prepare('SELECT * FROM email_suppressions WHERE recipient=?')
      .get(email);

    const res = await fx.postForm(fx.campaign.token, {
      company: 'Suppressed Co',
      email,
    });
    assert.equal(res.status, 200);

    const lead = fx.db
      .prepare('SELECT id, contact_email FROM leads WHERE project_id=? AND name=?')
      .get(fx.projectId, 'Suppressed Co') as { id: number; contact_email: string };
    assert.equal(lead.contact_email, email);
    assert.deepEqual(
      fx.db.prepare('SELECT * FROM email_suppressions WHERE recipient=?').get(email),
      beforeSup,
    );

    // Configure mailbox and move lead to QUALIFIED so suppression guard (not gate) is exercised.
    const mb = await fx.admin('post', `/projects/${fx.projectId}/mailboxes`, {
      brand_id: fx.brand.id,
      host: '8.8.8.8',
      port: 587,
      username: 'sender@forms.example',
      password: 'fake-smtp-password',
      from_email: 'sender@forms.example',
      from_name: 'Forms Sender',
    });
    assert.equal(mb.status, 201, mb.text);
    fx.db
      .prepare(
        `INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'NEW','QUALIFIED',?,?,'2026-06-15T10:00:00.000Z','person','')`,
      )
      .run(fx.projectId, lead.id, fx.adminId, 'Manager Forms');

    const sendRes = await fx.admin('post', `/projects/${fx.projectId}/leads/${lead.id}/email`, {
      to: email,
      subject: 'Hello Suppressed Co',
      body: 'Checking whether suppression still blocks.',
    });
    assert.equal(sendRes.status, 409, sendRes.text);
    assert.equal(fx.sentMessages.length, 0);
  } finally {
    fx.dispose();
  }
});

test('16. Ten parallel identical POSTs create exactly one company and nine DUPLICATE submissions', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        fx.postForm(
          fx.campaign.token,
          { company: 'Parallel Dynamics', email: 'team@parallel-dynamics.example' },
          { ip: `203.0.113.${50 + i}` },
        ),
      ),
    );
    for (const r of responses) assert.equal(r.status, 200, r.text);

    const leadCount = (
      fx.db.prepare('SELECT COUNT(*) n FROM leads WHERE project_id=?').get(fx.projectId) as {
        n: number;
      }
    ).n;
    assert.equal(leadCount, 1);

    const outcomes = fx.db
      .prepare('SELECT outcome, COUNT(*) n FROM campaign_submissions WHERE campaign_id=? GROUP BY outcome')
      .all(fx.campaign.id) as Array<{ outcome: string; n: number }>;
    const byOutcome = Object.fromEntries(outcomes.map((o) => [o.outcome, o.n]));
    assert.equal(byOutcome.CREATED, 1);
    assert.equal(byOutcome.DUPLICATE, 9);
  } finally {
    fx.dispose();
  }
});

// --- Consent and validation ---

test('17. Missing consent, consent=no, consent= and repeated consent all 400 with no rows', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const cases = [
      fx.postForm(fx.campaign.token, { consent: undefined }, { ip: '203.0.113.61' }),
      fx.postForm(fx.campaign.token, { consent: 'no' }, { ip: '203.0.113.62' }),
      fx.postForm(fx.campaign.token, { consent: '' }, { ip: '203.0.113.63' }),
      fx.postForm(
        fx.campaign.token,
        { consent: 'yes' },
        { ip: '203.0.113.64', extraEntries: [['consent', 'yes']] },
      ),
    ];
    for (const res of await Promise.all(cases)) {
      assert.equal(res.status, 400, res.text);
    }
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n,
      0,
    );
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM campaign_submissions').get() as { n: number }).n,
      0,
    );
  } finally {
    fx.dispose();
  }
});

test('18. Validation rejects bad fields, lengths, control chars, U+202E, unknown and repeated fields with 400 and invalid counter up', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const cases: Array<{
      label: string;
      fields: Record<string, string | undefined>;
      extra?: Array<[string, string]>;
    }> = [
      { label: 'missing company', fields: { company: '' } },
      { label: 'no email and no phone', fields: { email: '', phone: '' } },
      { label: 'invalid email', fields: { email: 'not-an-email' } },
      { label: 'invalid phone', fields: { email: '', phone: 'abc' } },
      { label: 'company 201 chars', fields: { company: 'A'.repeat(201) } },
      { label: 'ask 1001 chars', fields: { ask: 'x'.repeat(1001) } },
      { label: 'control char in company', fields: { company: 'Acme\x07Corp' } },
      { label: 'control char in ask', fields: { ask: 'Hello\x00world' } },
      { label: 'U+202E bidi override', fields: { name: 'Alice\u202eBob' } },
      { label: 'unknown field', fields: {}, extra: [['surprise', '1']] },
      { label: 'repeated field', fields: {}, extra: [['company', 'Second Co']] },
    ];

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const res = await fx.postForm(fx.campaign.token, c.fields, {
        ip: `203.0.113.${70 + i}`,
        extraEntries: c.extra,
      });
      assert.equal(res.status, 400, `${c.label} expected 400 got ${res.status}`);
      assert.ok(
        res.text.includes('Some details are missing or not valid.'),
        `${c.label} missing invalid message`,
      );
    }

    assert.equal((fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n, 0);
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM campaign_submissions').get() as { n: number }).n,
      0,
    );
    const stat = fx.db
      .prepare('SELECT invalid FROM campaign_form_stats WHERE campaign_id=?')
      .get(fx.campaign.id) as { invalid: number };
    assert.equal(stat.invalid, cases.length);
  } finally {
    fx.dispose();
  }
});

test('19. Body over 8 KB returns 413 HTML; JSON, multipart, and missing Content-Type return 415; none create rows', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const big = await request(fx.app)
      .post(`/c/${fx.campaign.token}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', '203.0.113.91')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('company=Big&email=a@b.example&consent=yes&ask=' + 'x'.repeat(9000));
    assert.equal(big.status, 413, big.text);
    assert.match(big.headers['content-type'] || '', /text\/html/i);

    const jsonRes = await request(fx.app)
      .post(`/c/${fx.campaign.token}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', '203.0.113.92')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ company: 'Json Co', email: 'a@b.example', consent: 'yes' }));
    assert.equal(jsonRes.status, 415, jsonRes.text);

    const multiRes = await request(fx.app)
      .post(`/c/${fx.campaign.token}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', '203.0.113.93')
      .field('company', 'Multi Co')
      .field('email', 'a@b.example')
      .field('consent', 'yes');
    assert.equal(multiRes.status, 415, multiRes.text);

    const noCt = await request(fx.app)
      .post(`/c/${fx.campaign.token}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', '203.0.113.94')
      .send(Buffer.from('company=NoCt'));
    assert.equal(noCt.status, 415, noCt.text);

    assert.equal((fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n, 0);
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM campaign_submissions').get() as { n: number }).n,
      0,
    );
  } finally {
    fx.dispose();
  }
});

test('20. SQLi and spreadsheet formula strings are stored literally, CSV neutralizes formula, notifications/audit exclude them', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const sqli = "'); DROP TABLE leads;--";
    const formulaAsk = '=HYPERLINK("http://x")';
    const formulaName = '=SUM(1+1)';

    const r1 = await fx.postForm(
      fx.campaign.token,
      { company: sqli, name: formulaName, email: 'sqli@test.example', ask: formulaAsk },
      { ip: '203.0.113.101' },
    );
    assert.equal(r1.status, 200);

    const r2 = await fx.postForm(
      fx.campaign.token,
      { company: '=1+1', name: 'Safe Name', email: 'formula@test.example', ask: formulaAsk },
      { ip: '203.0.113.102' },
    );
    assert.equal(r2.status, 200);

    const lead1 = fx.db
      .prepare('SELECT name, contact_name FROM leads WHERE contact_email=?')
      .get('sqli@test.example') as { name: string; contact_name: string };
    assert.equal(lead1.name, sqli);
    assert.equal(lead1.contact_name, formulaName);

    const sub1 = fx.db
      .prepare('SELECT ask FROM campaign_submissions WHERE contact_email=?')
      .get('sqli@test.example') as { ask: string };
    assert.equal(sub1.ask, formulaAsk);

    const csvRes = await fx.admin('get', `/projects/${fx.projectId}/leads/export`);
    assert.equal(csvRes.status, 200, csvRes.text);
    assert.ok(csvRes.text.includes('"\'=1+1"'), `CSV must neutralize =1+1: ${csvRes.text}`);

    const audits = fx.db
      .prepare("SELECT detail FROM audit_events WHERE project_id=? AND action='campaign.submission'")
      .all(fx.projectId) as Array<{ detail: string }>;
    for (const a of audits) {
      assert.ok(!a.detail.includes('DROP TABLE'));
      assert.ok(!a.detail.includes('HYPERLINK'));
      assert.ok(!a.detail.includes('=1+1'));
    }

    const notifs = fx.db
      .prepare("SELECT title FROM notifications WHERE project_id=? AND kind='campaign'")
      .all(fx.projectId) as Array<{ title: string }>;
    for (const n of notifs) {
      assert.ok(!n.title.includes('DROP TABLE'));
      assert.ok(!n.title.includes('HYPERLINK'));
      assert.ok(!n.title.includes('=1+1'));
    }
  } finally {
    fx.dispose();
  }
});

// --- Origin, host, methods ---

test('21. Origin evil 403, Origin null 403, matching Origin 200, absent Origin 200, wrong Host 403', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const evil = await fx.postForm(
      fx.campaign.token,
      { company: 'Evil Origin Co', email: 'e@evil.example' },
      { ip: '203.0.113.111', origin: 'https://evil.example' },
    );
    assert.equal(evil.status, 403, evil.text);

    const nullOrigin = await fx.postForm(
      fx.campaign.token,
      { company: 'Null Origin Co', email: 'n@null.example' },
      { ip: '203.0.113.112', origin: 'null' },
    );
    assert.equal(nullOrigin.status, 403, nullOrigin.text);

    const badHost = await fx.postForm(
      fx.campaign.token,
      { company: 'Bad Host Co', email: 'h@host.example' },
      { ip: '203.0.113.113', host: 'evil.example' },
    );
    assert.equal(badHost.status, 403, badHost.text);

    assert.equal((fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n, 0);

    const okOrigin = await fx.postForm(
      fx.campaign.token,
      { company: 'Good Origin Co', email: 'g@good.example' },
      { ip: '203.0.113.114', origin: ORIGIN },
    );
    assert.equal(okOrigin.status, 200, okOrigin.text);

    const noOrigin = await fx.postForm(
      fx.campaign.token,
      { company: 'No Origin Co', email: 'no@origin.example' },
      { ip: '203.0.113.115' },
    );
    assert.equal(noOrigin.status, 200, noOrigin.text);
  } finally {
    fx.dispose();
  }
});

test('22. API-style headers are not required and X-Requested-With is ignored', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const plain = await request(fx.app)
      .post(`/c/${fx.campaign.token}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', '203.0.113.121')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(
        encodeForm([
          ['company', 'Plain Browser Co'],
          ['email', 'plain@browser.example'],
          ['consent', 'yes'],
          ['homepage', ''],
          ['t', fx.mintT(fx.campaign.id)],
        ]),
      );
    assert.equal(plain.status, 200, plain.text);

    const withHeader = await request(fx.app)
      .post(`/c/${fx.campaign.token}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', '203.0.113.122')
      .set('X-Requested-With', 'SomethingElse')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(
        encodeForm([
          ['company', 'Random Header Co'],
          ['email', 'rand@header.example'],
          ['consent', 'yes'],
          ['homepage', ''],
          ['t', fx.mintT(fx.campaign.id)],
        ]),
      );
    assert.equal(withHeader.status, 200, withHeader.text);
  } finally {
    fx.dispose();
  }
});

// --- Abuse controls ---

test('23. Honeypot filled returns 200 thank-you, writes no lead/submission, increments spam', async () => {
  const fx = await createFixture();
  try {
    const res = await fx.postForm(fx.campaign.token, {
      homepage: 'https://bot-site.example',
    });
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('Thank you. We have your details and will be in touch.'));
    assert.equal((fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n, 0);
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM campaign_submissions').get() as { n: number }).n,
      0,
    );
    const stat = fx.db
      .prepare('SELECT spam FROM campaign_form_stats WHERE campaign_id=?')
      .get(fx.campaign.id) as { spam: number };
    assert.equal(stat.spam, 1);
  } finally {
    fx.dispose();
  }
});

test('24. Missing t, plain JSON without enc:v1:, tampered ciphertext, other campaign t, and expired (>2h) t all 400 with no rows', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const otherCamp = await fx.createCampaign(fx.projectId, { name: 'Other Camp For T' });
    const validT = fx.mintT(fx.campaign.id);
    const tampered = validT.slice(0, -4) + (validT.endsWith('AAAA') ? 'BBBB' : 'AAAA');

    const cases = [
      { label: 'missing t', opts: { omitT: true, ip: '203.0.113.131' } },
      {
        label: 'plain JSON without enc:v1:',
        opts: {
          overrideT: JSON.stringify({ c: fx.campaign.id, i: fx.getNow() - 5000 }),
          ip: '203.0.113.132',
        },
      },
      { label: 'tampered ciphertext', opts: { overrideT: tampered, ip: '203.0.113.133' } },
      {
        label: 'other campaign t',
        opts: { overrideT: fx.mintT(otherCamp.id), ip: '203.0.113.134' },
      },
      {
        label: 'expired >2h',
        opts: { ageMs: 2 * 60 * 60 * 1000 + 1000, ip: '203.0.113.135' },
      },
    ];

    for (const c of cases) {
      const res = await fx.postForm(fx.campaign.token, {}, c.opts);
      assert.equal(res.status, 400, `${c.label} expected 400 got ${res.status}`);
      assert.ok(
        res.text.includes('This page is out of date. Please reload it and try again.'),
        `${c.label} missing out-of-date wording`,
      );
    }
    assert.equal((fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n, 0);
    const stat = fx.db
      .prepare('SELECT invalid FROM campaign_form_stats WHERE campaign_id=?')
      .get(fx.campaign.id) as { invalid: number };
    assert.equal(stat.invalid, cases.length);
  } finally {
    fx.dispose();
  }
});

test('25. Time token issued under 2 seconds ago is silently dropped with spam +1 and no row', async () => {
  const fx = await createFixture();
  try {
    const res = await fx.postForm(fx.campaign.token, {}, { ageMs: 1500 });
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('Thank you. We have your details and will be in touch.'));
    assert.equal((fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n, 0);
    const stat = fx.db
      .prepare('SELECT spam FROM campaign_form_stats WHERE campaign_id=?')
      .get(fx.campaign.id) as { spam: number };
    assert.equal(stat.spam, 1);
  } finally {
    fx.dispose();
  }
});

test('26. Three URLs in ask and http://x in company are silently dropped with spam +1', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const r1 = await fx.postForm(
      fx.campaign.token,
      {
        company: 'Link Spam Co',
        ask: 'Visit https://one.example, http://two.example and www.three.example now!',
      },
      { ip: '203.0.113.141' },
    );
    assert.equal(r1.status, 200);

    const r2 = await fx.postForm(
      fx.campaign.token,
      { company: 'http://x', ask: 'Normal request' },
      { ip: '203.0.113.142' },
    );
    assert.equal(r2.status, 200);

    assert.equal((fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n, 0);
    const stat = fx.db
      .prepare('SELECT spam FROM campaign_form_stats WHERE campaign_id=?')
      .get(fx.campaign.id) as { spam: number };
    assert.equal(stat.spam, 2);
  } finally {
    fx.dispose();
  }
});

test('27. Rate limits: 5 POST/10m per IP+campaign, distinct IP passes, 61 GET/min 429, 21 POST/hr across two campaigns 429', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    // 5 POSTs pass from 203.0.113.1, 6th is 429 with Retry-After
    for (let i = 0; i < 5; i++) {
      const r = await fx.postForm(
        fx.campaign.token,
        { company: `Rate Co ${i}`, email: `r${i}@rate.example` },
        { ip: '203.0.113.1' },
      );
      assert.equal(r.status, 200, `POST ${i + 1} expected 200 got ${r.status}`);
    }
    const sixth = await fx.postForm(
      fx.campaign.token,
      { company: 'Rate Co 6', email: 'r6@rate.example' },
      { ip: '203.0.113.1' },
    );
    assert.equal(sixth.status, 429, sixth.text);
    assert.ok(Number(sixth.headers['retry-after']) > 0, 'Retry-After header required');

    // Distinct IP still passes
    const otherIp = await fx.postForm(
      fx.campaign.token,
      { company: 'Other IP Co', email: 'other@rate.example' },
      { ip: '203.0.113.2' },
    );
    assert.equal(otherIp.status, 200, otherIp.text);

    // 61 GETs in a minute from one IP -> 60 pass, 61st is 429
    for (let i = 0; i < 60; i++) {
      const g = await request(fx.app)
        .get(`/c/${fx.campaign.token}`)
        .set('Host', HOST)
        .set('X-Forwarded-For', '203.0.113.3');
      assert.equal(g.status, 200, `GET ${i + 1} expected 200 got ${g.status}`);
    }
    const get61 = await request(fx.app)
      .get(`/c/${fx.campaign.token}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', '203.0.113.3');
    assert.equal(get61.status, 429, get61.text);
    assert.ok(Number(get61.headers['retry-after']) > 0);

    // 21 POSTs in an hour across two campaigns from one IP (203.0.113.4)
    const camp2 = await fx.createCampaign(fx.projectId, { name: 'Rate Limit Second Campaign' });
    const hourlyIp = '203.0.113.4';
    // Wave 1 (t=0): 5 to camp1 + 5 to camp2 = 10
    for (let i = 0; i < 5; i++) {
      assert.equal(
        (
          await fx.postForm(
            fx.campaign.token,
            { company: `Hourly A1 ${i}`, email: `ha1${i}@rate.example` },
            { ip: hourlyIp },
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await fx.postForm(
            camp2.token,
            { company: `Hourly B1 ${i}`, email: `hb1${i}@rate.example` },
            { campaignId: camp2.id, ip: hourlyIp },
          )
        ).status,
        200,
      );
    }
    // Advance 11 minutes: 10-minute per-campaign window resets, 1-hour window still active
    fx.advanceMs(11 * 60 * 1000);
    // Wave 2 (t=+11m): 5 to camp1 + 5 to camp2 = 20 total
    for (let i = 0; i < 5; i++) {
      assert.equal(
        (
          await fx.postForm(
            fx.campaign.token,
            { company: `Hourly A2 ${i}`, email: `ha2${i}@rate.example` },
            { ip: hourlyIp },
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await fx.postForm(
            camp2.token,
            { company: `Hourly B2 ${i}`, email: `hb2${i}@rate.example` },
            { campaignId: camp2.id, ip: hourlyIp },
          )
        ).status,
        200,
      );
    }
    // Advance 11 minutes (t=+22m): still within 1-hour window -> 21st POST is 429
    fx.advanceMs(11 * 60 * 1000);
    const post21 = await fx.postForm(
      fx.campaign.token,
      { company: 'Hourly 21', email: 'h21@rate.example' },
      { ip: hourlyIp },
    );
    assert.equal(post21.status, 429, post21.text);
    assert.ok(Number(post21.headers['retry-after']) > 0);
  } finally {
    fx.dispose();
  }
});

test('28. Daily cap=3 accepts three from different IPs, 4th returns 429 closed for today, one Manager notification, resets next UTC day', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const capCamp = await fx.createCampaign(fx.projectId, {
      name: 'Capped Campaign',
      daily_cap: 3,
    });
    for (let i = 0; i < 3; i++) {
      const r = await fx.postForm(
        capCamp.token,
        { company: `Cap Co ${i}`, email: `cap${i}@cap.example` },
        { campaignId: capCamp.id, ip: `203.0.113.${150 + i}` },
      );
      assert.equal(r.status, 200, r.text);
    }

    const r4 = await fx.postForm(
      capCamp.token,
      { company: 'Cap Co 4', email: 'cap4@cap.example' },
      { campaignId: capCamp.id, ip: '203.0.113.153' },
    );
    assert.equal(r4.status, 429, r4.text);
    assert.ok(r4.text.includes('This form is closed for today.'));

    // Second cap hit same day should not create a second Manager notification
    const r5 = await fx.postForm(
      capCamp.token,
      { company: 'Cap Co 5', email: 'cap5@cap.example' },
      { campaignId: capCamp.id, ip: '203.0.113.154' },
    );
    assert.equal(r5.status, 429);

    const capNotifs = fx.db
      .prepare('SELECT account_id, title FROM project_notifications WHERE project_id=? AND title LIKE ?')
      .all(fx.projectId, '%Capped Campaign%daily limit%') as Array<{
      account_id: number;
      title: string;
    }>;
    assert.equal(capNotifs.length, 1);
    assert.equal(capNotifs[0].account_id, fx.adminId);
    assert.equal(capNotifs[0].title, 'Capped Campaign reached its daily limit.');

    // Move clock to next UTC day -> accepts again
    fx.advanceMs(24 * 60 * 60 * 1000);
    const nextDay = await fx.postForm(
      capCamp.token,
      { company: 'Next Day Co', email: 'nextday@cap.example' },
      { campaignId: capCamp.id, ip: '203.0.113.155' },
    );
    assert.equal(nextDay.status, 200, nextDay.text);
  } finally {
    fx.dispose();
  }
});

test('29. Pause between GET and POST returns 404 and writes nothing; resume and it works', async () => {
  const fx = await createFixture();
  try {
    const { res: getRes, t } = await fx.form(fx.campaign.token);
    assert.equal(getRes.status, 200);
    fx.advanceMs(5000);

    assert.equal(
      (
        await fx.admin('post', `/projects/${fx.projectId}/campaigns/${fx.campaign.id}/status`, {
          status: 'PAUSED',
        })
      ).status,
      200,
    );

    const pausedPost = await fx.postForm(
      fx.campaign.token,
      { company: 'Paused Post Co', email: 'paused@co.example' },
      { overrideT: t },
    );
    assert.equal(pausedPost.status, 404, pausedPost.text);
    assert.equal((fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n, 0);

    assert.equal(
      (
        await fx.admin('post', `/projects/${fx.projectId}/campaigns/${fx.campaign.id}/status`, {
          status: 'LIVE',
        })
      ).status,
      200,
    );

    const resumedPost = await fx.postForm(
      fx.campaign.token,
      { company: 'Resumed Post Co', email: 'resumed@co.example' },
      { overrideT: t },
    );
    assert.equal(resumedPost.status, 200, resumedPost.text);
    assert.equal((fx.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n, 1);
  } finally {
    fx.dispose();
  }
});

test('30. Rotate link kills old token, new token works, old t remains valid for same campaign only', async () => {
  const fx = await createFixture();
  try {
    const oldToken = fx.campaign.token;
    const { t: oldT } = await fx.form(oldToken);
    fx.advanceMs(5000);

    const rotated = await fx.admin(
      'post',
      `/projects/${fx.projectId}/campaigns/${fx.campaign.id}/rotate-link`,
    );
    assert.equal(rotated.status, 200, rotated.text);
    const newToken = (rotated.body.url as string).split('/c/')[1];
    assert.notEqual(newToken, oldToken);

    const oldGet = await request(fx.app).get(`/c/${oldToken}`).set('Host', HOST);
    assert.equal(oldGet.status, 404);
    const oldPost = await fx.postForm(
      oldToken,
      { company: 'Old Token Co', email: 'old@token.example' },
      { overrideT: oldT },
    );
    assert.equal(oldPost.status, 404);

    // Old t minted for the same campaign works on the new token
    const newPostWithOldT = await fx.postForm(
      newToken,
      { company: 'New Token Co', email: 'new@token.example' },
      { overrideT: oldT },
    );
    assert.equal(newPostWithOldT.status, 200, newPostWithOldT.text);

    // Another campaign's t fails on the new token
    const otherCamp = await fx.createCampaign(fx.projectId, { name: 'Other Camp 30' });
    const wrongT = await fx.postForm(
      newToken,
      { company: 'Wrong T Co', email: 'wrong@token.example' },
      { overrideT: fx.mintT(otherCamp.id) },
    );
    assert.equal(wrongT.status, 400);
  } finally {
    fx.dispose();
  }
});

// --- Isolation and lifecycle ---

test('31. No session is needed or read; request with admin cookie behaves identically and leaks no csrf_token or account field', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    const anonGet = await request(fx.app)
      .get(`/c/${fx.campaign.token}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', '203.0.113.161');
    const authedGet = await fx.adminAgent
      .get(`/c/${fx.campaign.token}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', '203.0.113.162');

    assert.equal(anonGet.status, 200);
    assert.equal(authedGet.status, 200);
    for (const body of [anonGet.text, authedGet.text]) {
      assert.ok(!body.includes(fx.adminCsrf));
      assert.ok(!body.includes('csrf_token'));
      assert.ok(!body.includes('Manager Forms'));
      assert.ok(!body.includes('manager-forms'));
    }

    const t = extractTimeToken(authedGet.text);
    fx.advanceMs(5000);
    const authedPost = await fx.adminAgent
      .post(`/c/${fx.campaign.token}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', '203.0.113.162')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(
        encodeForm([
          ['company', 'Authed Cookie Co'],
          ['email', 'cookie@co.example'],
          ['consent', 'yes'],
          ['homepage', ''],
          ['t', t],
        ]),
      );
    assert.equal(authedPost.status, 200);
    assert.ok(!authedPost.text.includes(fx.adminCsrf));
    assert.ok(!authedPost.text.includes('Manager Forms'));

    // Lead created_by is still NULL (session was not read)
    const lead = fx.db
      .prepare('SELECT created_by FROM leads WHERE name=?')
      .get('Authed Cookie Co') as { created_by: number | null };
    assert.equal(lead.created_by, null);
  } finally {
    fx.dispose();
  }
});

test('32. form-stats access (200 member, 404 non-member/foreign id) and personal-data erase (403 researcher/sales, 200 Manager)', async () => {
  const fx = await createFixture({ withTeam: true });
  try {
    const postRes = await fx.postForm(fx.campaign.token, {
      company: 'Erase Test Co',
      name: 'Person To Erase',
      email: 'erase@person.example',
      phone: '+971 50 987 6543',
      ask: 'Sensitive visitor message',
    });
    assert.equal(postRes.status, 200);

    const sub = fx.db
      .prepare('SELECT id FROM campaign_submissions WHERE campaign_id=?')
      .get(fx.campaign.id) as { id: number };

    const foreignCamp = await fx.createCampaign(fx.otherProjectId, { name: 'Foreign Stats Camp' });

    // form-stats: 200 for admin, researcher member, sales member
    const adminStats = await fx.admin(
      'get',
      `/projects/${fx.projectId}/campaigns/${fx.campaign.id}/form-stats`,
    );
    assert.equal(adminStats.status, 200, adminStats.text);
    assert.equal(adminStats.body.totals.created, 1);

    const bdaStats = await fx.bda.call(
      'get',
      `/projects/${fx.projectId}/campaigns/${fx.campaign.id}/form-stats`,
    );
    assert.equal(bdaStats.status, 200, bdaStats.text);

    const salesStats = await fx.sales.call(
      'get',
      `/projects/${fx.projectId}/campaigns/${fx.campaign.id}/form-stats`,
    );
    assert.equal(salesStats.status, 200, salesStats.text);

    // 404 for non-member and foreign campaign id
    assert.equal(
      (
        await fx.outsiderBda.call(
          'get',
          `/projects/${fx.projectId}/campaigns/${fx.campaign.id}/form-stats`,
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await fx.admin(
          'get',
          `/projects/${fx.projectId}/campaigns/${foreignCamp.id}/form-stats`,
        )
      ).status,
      404,
    );

    // personal-data erase: 403 for researcher and sales
    assert.equal(
      (
        await fx.bda.call(
          'delete',
          `/projects/${fx.projectId}/campaigns/${fx.campaign.id}/submissions/${sub.id}/personal-data`,
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await fx.sales.call(
          'delete',
          `/projects/${fx.projectId}/campaigns/${fx.campaign.id}/submissions/${sub.id}/personal-data`,
        )
      ).status,
      403,
    );

    // 404 for foreign campaign id
    assert.equal(
      (
        await fx.admin(
          'delete',
          `/projects/${fx.projectId}/campaigns/${foreignCamp.id}/submissions/${sub.id}/personal-data`,
        )
      ).status,
      404,
    );

    // 200 for Manager
    const erased = await fx.admin(
      'delete',
      `/projects/${fx.projectId}/campaigns/${fx.campaign.id}/submissions/${sub.id}/personal-data`,
    );
    assert.equal(erased.status, 200, erased.text);

    const after = fx.db
      .prepare(
        'SELECT contact_name, contact_email, contact_phone, ask, consent_text, consent_at, erased_at FROM campaign_submissions WHERE id=?',
      )
      .get(sub.id) as Record<string, unknown>;
    assert.equal(after.contact_name, '');
    assert.equal(after.contact_email, '');
    assert.equal(after.contact_phone, '');
    assert.equal(after.ask, '');
    assert.equal(after.consent_text, validConsent);
    assert.ok(after.consent_at);
    assert.ok(after.erased_at);
  } finally {
    fx.dispose();
  }
});

test('33. DELETE lead contact blanks submissions personal fields; deleting lead removes submissions; deleting project cleans both tables with no FK failures', async () => {
  const fx = await createFixture({ trustProxy: true });
  try {
    assert.equal(
      (
        await fx.postForm(
          fx.campaign.token,
          {
            company: 'Lifecycle Co 1',
            name: 'Jane Doe',
            email: 'jane@lifecycle.example',
            phone: '+971 50 111 2222',
            ask: 'Need help',
          },
          { ip: '203.0.113.171' },
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await fx.postForm(
          fx.campaign.token,
          {
            company: 'Lifecycle Co 2',
            name: 'John Roe',
            email: 'john@lifecycle2.example',
            ask: 'Second inquiry',
          },
          { ip: '203.0.113.172' },
        )
      ).status,
      200,
    );

    const lead1 = fx.db
      .prepare('SELECT id FROM leads WHERE name=?')
      .get('Lifecycle Co 1') as { id: number };

    // Erase contact on lead1 -> blanks submission personal fields and sets erased_at
    const eraseRes = await fx.admin(
      'delete',
      `/projects/${fx.projectId}/leads/${lead1.id}/contact`,
    );
    assert.equal(eraseRes.status, 200, eraseRes.text);
    const sub1 = fx.db
      .prepare(
        'SELECT contact_name, contact_email, contact_phone, ask, erased_at, consent_text FROM campaign_submissions WHERE lead_id=?',
      )
      .get(lead1.id) as Record<string, unknown>;
    assert.equal(sub1.contact_name, '');
    assert.equal(sub1.contact_email, '');
    assert.equal(sub1.contact_phone, '');
    assert.equal(sub1.ask, '');
    assert.ok(sub1.erased_at);
    assert.equal(sub1.consent_text, validConsent);

    // Delete lead1 -> cascades its submissions
    const delLead = await fx.admin('delete', `/projects/${fx.projectId}/leads/${lead1.id}`);
    assert.equal(delLead.status, 200, delLead.text);
    assert.equal(
      (
        fx.db
          .prepare('SELECT COUNT(*) n FROM campaign_submissions WHERE lead_id=?')
          .get(lead1.id) as { n: number }
      ).n,
      0,
    );

    // Delete project -> removes remaining campaign_submissions and campaign_form_stats cleanly
    const delProj = await fx.admin('delete', `/projects/${fx.projectId}`, {
      confirm_name: 'Forms Project Alpha',
    });
    assert.equal(delProj.status, 200, delProj.text);
    assert.equal(
      (
        fx.db
          .prepare('SELECT COUNT(*) n FROM campaign_submissions WHERE project_id=?')
          .get(fx.projectId) as { n: number }
      ).n,
      0,
    );
    assert.equal(
      (
        fx.db
          .prepare('SELECT COUNT(*) n FROM campaign_form_stats WHERE project_id=?')
          .get(fx.projectId) as { n: number }
      ).n,
      0,
    );
    assert.deepEqual(fx.db.pragma('foreign_key_check'), []);
  } finally {
    fx.dispose();
  }
});

test('34. Creator facet puts campaign lead under "Campaign form", not "Before tracking"', async () => {
  const fx = await createFixture();
  try {
    // Insert a legacy lead with created_by IS NULL and created_via IS NULL
    fx.db
      .prepare(
        'INSERT INTO leads (project_id,name,name_key,created_at,updated_at) VALUES (?,?,?,?,?)',
      )
      .run(fx.projectId, 'Legacy Lead', 'legacylead', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    // Submit a campaign lead
    assert.equal(
      (
        await fx.postForm(fx.campaign.token, {
          company: 'Campaign Facet Co',
          email: 'facet@campaign.example',
        })
      ).status,
      200,
    );

    const facetsRes = await fx.admin('get', `/projects/${fx.projectId}/lead-facets`);
    assert.equal(facetsRes.status, 200, facetsRes.text);
    const creatorOptions = facetsRes.body.creator as Array<{
      value: string;
      label: string;
      count: number;
    }>;

    const beforeTracking = creatorOptions.find((o) => o.label === 'Before tracking');
    const campaignForm = creatorOptions.find((o) => o.label === 'Campaign form');
    assert.ok(beforeTracking, 'Before tracking facet missing');
    assert.equal(beforeTracking.count, 1);
    assert.ok(campaignForm, 'Campaign form facet missing');
    assert.equal(campaignForm.count, 1);

    // Filter by creator=campaign -> only Campaign Facet Co
    const onlyCampaign = await fx.admin(
      'get',
      `/projects/${fx.projectId}/leads?creator=${campaignForm.value}`,
    );
    assert.equal(onlyCampaign.status, 200, onlyCampaign.text);
    assert.deepEqual(
      onlyCampaign.body.leads.map((l: { name: string }) => l.name),
      ['Campaign Facet Co'],
    );

    // Filter by creator=none -> only Legacy Lead
    const onlyLegacy = await fx.admin('get', `/projects/${fx.projectId}/leads?creator=none`);
    assert.equal(onlyLegacy.status, 200, onlyLegacy.text);
    assert.deepEqual(
      onlyLegacy.body.leads.map((l: { name: string }) => l.name),
      ['Legacy Lead'],
    );
  } finally {
    fx.dispose();
  }
});

test('campaign lists show submitted and saved contact details according to the effective viewer', async () => {
  const fx = await createFixture({ withTeam: true });
  try {
    const email = 'submitted@gated.example';
    const phone = '+971 50 555 0100';
    const link = 'https://firm.example/?phone=212+-+555+-+0149';
    assert.equal((await fx.postForm(fx.campaign.token, {
      company: 'Gated Campaign Co', name: 'Secret Contact', email, phone, ask: 'Details ' + link,
    })).status, 200);
    const base = '/projects/' + fx.projectId + '/campaigns/' + fx.campaign.id;
    fx.db.prepare('UPDATE leads SET contact_email=? WHERE project_id=? AND contact_email=?')
      .run('saved@gated.example', fx.projectId, email);
    const check = async (caller: typeof fx.admin, sees: boolean, manager: boolean) => {
      const leads = await caller('get', base + '/leads');
      assert.equal(leads.status, 200, leads.text);
      const lead = leads.body.leads[0];
      assert.equal(lead.stage, 'NEW');
      assert.equal(lead.contact_email, sees ? 'saved@gated.example' : '');
      assert.equal(lead.contact_phone, sees ? phone : '');
      const recent = await caller('get', '/projects/' + fx.projectId + '/campaigns');
      assert.equal(recent.status, 200, recent.text);
      assert.equal(recent.body.recent_leads[0].ask.includes(link), sees);
      assert.equal(recent.body.recent_leads[0].contact_email, lead.contact_email);
      assert.equal(recent.body.recent_leads[0].contact_phone, lead.contact_phone);
      assert.equal(leads.text.includes(link), sees);
      const subs = await caller('get', base + '/submissions');
      assert.equal(subs.status, manager ? 200 : 403);
      if (manager) {
        assert.equal(subs.text.includes(link), sees);
        assert.equal(subs.body.submissions[0].contact_email, sees ? email : '');
        assert.equal(subs.body.submissions[0].contact_phone, sees ? phone : '');
      }
    };
    await check(fx.admin, true, true);
    await check(fx.bda.call, true, false);
    await check(fx.sales.call, false, false);
    for (const user of [fx.bda, fx.sales]) {
      assert.equal((await fx.admin('post', '/admin/view-as', { account_id: user.id })).status, 200);
      await check(fx.admin, user === fx.bda, true);
    }
  } finally {
    fx.dispose();
  }
});

test('35. Gate cross-check: on a New campaign lead a BDA sees the contacts, Sales do not, and both get 409 "Check and qualify this company first."', async () => {
  const fx = await createFixture({ withTeam: true });
  try {
    assert.equal(
      (
        await fx.postForm(fx.campaign.token, {
          company: 'Gated Campaign Co',
          name: 'Secret Contact',
          email: 'secret@gated.example',
          phone: '+971 50 555 0100',
        })
      ).status,
      200,
    );
    const lead = fx.db
      .prepare('SELECT id FROM leads WHERE project_id=? AND name=?')
      .get(fx.projectId, 'Gated Campaign Co') as { id: number };

    for (const [caller, sees] of [[fx.bda.call, true], [fx.sales.call, false]] as const) {
      const detail = await caller('get', `/projects/${fx.projectId}/leads/${lead.id}`);
      assert.equal(detail.status, 200, detail.text);
      assert.equal(detail.body.contact_locked, !sees);
      assert.equal(detail.body.contact_email, sees ? 'secret@gated.example' : '');
      assert.equal(detail.body.contact_phone, sees ? '+971 50 555 0100' : '');
      assert.equal(detail.body.has_contact_email, true);
      assert.equal(detail.body.has_contact_phone, true);

      // Trying to log a call -> 409 Check and qualify this company first.
      const callRes = await caller('post', `/projects/${fx.projectId}/leads/${lead.id}/calls`, {
        outcome: 'CONNECTED',
        notes: 'Tried calling before qualification.',
      });
      assert.equal(callRes.status, 409, callRes.text);
      assert.equal(callRes.body.error, 'Check and qualify this company first.');
    }

    // BDA trying to open composer / send email -> 409 Check and qualify this company first.
    const draftRes = await fx.bda.call(
      'put',
      `/projects/${fx.projectId}/leads/${lead.id}/email/draft`,
      { revision: 0, to: 'secret@gated.example', subject: 'Hi', preview_text: '', html: '<p>Hi</p>' },
    );
    assert.equal(draftRes.status, 409, draftRes.text);
    assert.equal(draftRes.body.error, 'Check and qualify this company first.');

    const sendRes = await fx.bda.call(
      'post',
      `/projects/${fx.projectId}/leads/${lead.id}/email`,
      { to: 'secret@gated.example', subject: 'Hello gated', body: 'Trying to email early.' },
    );
    assert.equal(sendRes.status, 409, sendRes.text);
    assert.equal(sendRes.body.error, 'Check and qualify this company first.');
  } finally {
    fx.dispose();
  }
});
