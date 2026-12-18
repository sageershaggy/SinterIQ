import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { Role } from '../shared/roles';

const adminPassword = 'Disposable-c3-forms-admin-2026!';
const memberPassword = 'Disposable-c3-forms-member-2026!';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface Caller {
  id: number;
  call: (method: HttpMethod, url: string, body?: object) => request.Test;
}

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-website-forms-'));
  let fakeNow = Date.UTC(2026, 5, 15, 10, 0, 0);
  const clock = () => fakeNow;
  const advance = (ms: number) => {
    fakeNow += ms;
  };
  const origin = 'https://imt.example';
  const host = new URL(origin).host;
  const instance = createApp({ dataDir: dir, generate: noAi, origin, clock, runJobs: false });

  const makeCall =
    (agent: ReturnType<typeof request.agent>, csrf: string) =>
    (method: HttpMethod, url: string, body?: object) => {
      const r = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };

  const adminAgent = request.agent(instance.app);
  const setup = await makeCall(adminAgent, '')('post', '/auth/setup', {
    name: 'Manager Forms',
    username: 'c3-forms-admin',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin: Caller = {
    id: setup.body.user.id as number,
    call: makeCall(adminAgent, setup.body.csrf_token as string),
  };

  const projectId = (await admin.call('post', '/projects', { name: 'Inbound Project' })).body
    .id as number;

  const brandRes = await admin.call('post', '/brands', {
    name: 'Innovista Studio',
    services: ['Web Design'],
    colour: '#0f6e6a',
  });
  assert.equal(brandRes.status, 201, brandRes.text);
  const brandId = brandRes.body.id as number;

  const campRes = await admin.call('post', `/projects/${projectId}/campaigns`, {
    name: 'Google Ads Q3',
    channel: 'Google Search ad',
    brand_id: brandId,
    service: 'Web Design',
    lane: 'Partner Tech',
    headline: 'Request a quote',
    intro: 'Tell us about your project.',
    consent_text:
      'I agree that Innovista Studio may contact me about Web Design by email and phone.',
    daily_cap: 50,
  });
  assert.equal(campRes.status, 201, campRes.text);
  const campaignId = campRes.body.id as number;

  const liveRes = await admin.call('post', `/projects/${projectId}/campaigns/${campaignId}/status`, {
    status: 'LIVE',
  });
  assert.equal(liveRes.status, 200, liveRes.text);

  async function createUser(username: string, name: string, role: Role): Promise<Caller> {
    const res = await admin.call('post', '/users', {
      name,
      username,
      password: memberPassword,
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (role !== 'admin') {
      await admin.call('put', `/users/${id}/projects`, { project_ids: [projectId] });
    }
    const agent = request.agent(instance.app);
    const login = await makeCall(agent, '')('post', '/auth/login', {
      username,
      password: memberPassword,
    });
    assert.equal(login.status, 200, login.text);
    return { id, call: makeCall(agent, login.body.csrf_token as string) };
  }

  return {
    ...instance,
    dir,
    origin,
    host,
    admin,
    projectId,
    campaignId,
    advance,
    createUser,
    cleanup() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('website forms: Manager-only management, View as & archived project checks, signed URL and HTML snippet', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const bda = await fx.createUser('wf-bda', 'WF BDA', 'researcher');
  const sales = await fx.createUser('wf-sales', 'WF Sales', 'sales');

  // BDA & Sales refused 403.
  for (const caller of [bda, sales]) {
    assert.equal((await caller.call('get', `/projects/${fx.projectId}/website-forms`)).status, 403);
    assert.equal(
      (
        await caller.call('post', `/projects/${fx.projectId}/website-forms`, {
          campaign_id: fx.campaignId,
          name: 'Homepage form',
        })
      ).status,
      403,
    );
  }

  // Manager creates a website form endpoint.
  const created = await fx.admin.call('post', `/projects/${fx.projectId}/website-forms`, {
    campaign_id: fx.campaignId,
    name: 'Homepage Quote Form',
    daily_cap: 3,
    allowed_origins: ['https://customer.example'],
  });
  assert.equal(created.status, 201, created.text);
  const formId = created.body.id as number;
  assert.equal(created.body.token, undefined);
  assert.equal(created.body.token_enc, undefined);

  // List never exposes raw tokens.
  const list = await fx.admin.call('get', `/projects/${fx.projectId}/website-forms`);
  assert.equal(list.status, 200);
  assert.equal(list.body.forms.length, 1);
  assert.equal(list.body.forms[0].token, undefined);

  // Snippet returns signed token URL and copy-paste HTML snippet with all fields + UTMs + honeypot.
  const snip = await fx.admin.call(
    'get',
    `/projects/${fx.projectId}/website-forms/${formId}/snippet`,
  );
  assert.equal(snip.status, 200, snip.text);
  assert.match(snip.body.url, /^https:\/\/imt\.example\/f\/[a-f0-9]{64}\.[a-f0-9]{32}$/);
  const html = snip.body.html_snippet as string;
  for (const token of [
    snip.body.url,
    'name="company"',
    'name="website"',
    'name="name"',
    'name="email"',
    'name="phone"',
    'name="message"',
    'name="consent"',
    'name="consent_wording"',
    'name="homepage"',
    'name="utm_source"',
    'name="utm_medium"',
    'name="utm_campaign"',
    'name="utm_content"',
    'name="utm_term"',
  ]) {
    assert.ok(html.includes(token), `Snippet should include ${token}`);
  }

  // View as blocks writes (403).
  await fx.admin.call('post', '/admin/view-as', { account_id: bda.id });
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.projectId}/website-forms`, {
        campaign_id: fx.campaignId,
        name: 'Blocked in view as',
      })
    ).status,
    403,
  );
  await fx.admin.call('delete', '/admin/view-as');

  // Archived project blocks writes (409).
  await fx.admin.call('post', `/projects/${fx.projectId}/archive`, {});
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.projectId}/website-forms/${formId}/rotate`, {})
    ).status,
    409,
  );
});

test('website forms: POST /f/:signedToken captures lead + UTM into They came to us and enforces signature, origin, consent, honeypot, size, rate & daily limits', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const created = await fx.admin.call('post', `/projects/${fx.projectId}/website-forms`, {
    campaign_id: fx.campaignId,
    name: 'Site Quote Form',
    daily_cap: 2,
    allowed_origins: ['https://customer.example'],
  });
  assert.equal(created.status, 201, created.text);
  const formId = created.body.id as number;
  const snip = await fx.admin.call(
    'get',
    `/projects/${fx.projectId}/website-forms/${formId}/snippet`,
  );
  const signedPath = new URL(snip.body.url as string).pathname;

  const postPub = (url: string) => request(fx.app).post(url).set('Host', fx.host);
  const getPub = (url: string) => request(fx.app).get(url).set('Host', fx.host);

  // Tampered signature -> 404.
  const tamperedPath = signedPath.slice(0, -1) + (signedPath.endsWith('0') ? '1' : '0');
  const tamperedRes = await postPub(tamperedPath)
    .set('Origin', 'https://customer.example')
    .type('form')
    .send({
      company: 'Tamper Co',
      email: 'a@tamper.example',
      consent: 'yes',
    });
  assert.equal(tamperedRes.status, 404);

  // GET method refused 405.
  const getRes = await getPub(signedPath);
  assert.equal(getRes.status, 405);

  // Disallowed origin -> 403.
  const badOrigin = await postPub(signedPath)
    .set('Origin', 'https://evil.example')
    .type('form')
    .send({
      company: 'Evil Co',
      email: 'a@evil.example',
      consent: 'yes',
    });
  assert.equal(badOrigin.status, 403);

  // Missing consent -> 400.
  const noConsent = await postPub(signedPath)
    .set('Origin', 'https://customer.example')
    .type('form')
    .send({
      company: 'No Consent Co',
      email: 'a@noconsent.example',
    });
  assert.equal(noConsent.status, 400);

  // Oversized payload (> 8 KB) -> 413.
  const tooBig = await postPub(signedPath)
    .set('Origin', 'https://customer.example')
    .type('form')
    .send({
      company: 'Big Co',
      email: 'a@big.example',
      message: 'x'.repeat(9000),
      consent: 'yes',
    });
  assert.equal(tooBig.status, 413);

  // Honeypot filled -> silent 200, nothing saved.
  const hpRes = await postPub(signedPath)
    .set('Origin', 'https://customer.example')
    .type('form')
    .send({
      company: 'Spam Bot Co',
      email: 'bot@spam.example',
      homepage: 'https://spam.example',
      consent: 'yes',
    });
  assert.equal(hpRes.status, 200);
  assert.equal(
    (fx.db.prepare('SELECT COUNT(*) n FROM leads WHERE project_id=?').get(fx.projectId) as { n: number }).n,
    0,
  );

  // Advance window slightly to avoid hitting 10-min limit on earlier test calls.
  fx.advance(11 * 60_000);

  // Valid submission #1 with website, custom consent wording, and all 5 UTM params!
  const consentWording =
    'I consent to Innovista Studio contacting me about my website project by email or phone.';
  const ok1 = await postPub(signedPath)
    .set('Origin', 'https://customer.example')
    .type('form')
    .send({
      company: 'Solaris Robotics',
      website: 'https://solaris-robotics.example',
      name: 'Maya Lin',
      email: 'maya@solaris-robotics.example',
      phone: '+1 415 555 0192',
      message: 'Looking for a new B2B website in Q3.',
      consent: 'yes',
      consent_wording: consentWording,
      utm_source: 'google',
      utm_medium: 'cpc',
      utm_campaign: 'b2b-web-q3',
      utm_content: 'hero-cta',
      utm_term: 'b2b website agency',
    });
  assert.equal(ok1.status, 200, ok1.text);
  assert.ok(!ok1.text.includes('Solaris Robotics'), 'Thank-you page must never echo visitor data');

  const lead = fx.db
    .prepare('SELECT * FROM leads WHERE project_id=? AND name=?')
    .get(fx.projectId, 'Solaris Robotics') as Record<string, unknown>;
  assert.ok(lead);
  assert.ok(lead.came_to_us_at, 'Lead must land in They came to us');
  assert.equal(lead.website, 'https://solaris-robotics.example');
  assert.equal(lead.utm_source, 'google');
  assert.equal(lead.utm_medium, 'cpc');
  assert.equal(lead.utm_campaign, 'b2b-web-q3');
  assert.equal(lead.utm_content, 'hero-cta');
  assert.equal(lead.utm_term, 'b2b website agency');

  const sub = fx.db
    .prepare('SELECT * FROM campaign_submissions WHERE lead_id=?')
    .get(lead.id) as Record<string, unknown>;
  assert.equal(sub.consent_text, consentWording);
  assert.equal(sub.form_kind, 'WEBSITE');
  assert.equal(sub.website_form_id, formId);
  assert.equal(sub.utm_source, 'google');
  assert.equal(sub.utm_campaign, 'b2b-web-q3');

  const intakeRes = await fx.admin.call('get', `/projects/${fx.projectId}/leads/${lead.id}/intake`);
  assert.equal(intakeRes.status, 200);
  assert.equal(intakeRes.body.length, 1);
  assert.equal(intakeRes.body[0].utm_source, 'google');
  assert.equal(intakeRes.body[0].utm_term, 'b2b website agency');

  // Valid submission #2 hits daily cap of 2; #3 is refused 429 with Retry-After!
  const ok2 = await postPub(signedPath)
    .set('Origin', 'https://customer.example')
    .type('json')
    .set('Accept', 'application/json')
    .send({
      company: 'Lunar Logistics',
      email: 'ops@lunar-logistics.example',
      consent: 'yes',
      utm_source: 'linkedin',
    });
  assert.equal(ok2.status, 200, ok2.text);
  assert.equal(ok2.body.ok, true);

  const capped = await postPub(signedPath)
    .set('Origin', 'https://customer.example')
    .type('form')
    .send({
      company: 'Third Co',
      email: 'hi@third.example',
      consent: 'yes',
    });
  assert.equal(capped.status, 429);
  assert.ok(capped.headers['retry-after']);

  // Raise daily cap and verify per-IP+token rate limit (5 per 10 min -> 6th returns 429).
  await fx.admin.call('put', `/projects/${fx.projectId}/website-forms/${formId}`, {
    name: 'Site Quote Form',
    daily_cap: 50,
    allowed_origins: ['https://customer.example'],
    active: true,
  });
  fx.advance(11 * 60_000);
  for (let i = 0; i < 5; i++) {
    const r = await postPub(signedPath)
      .set('Origin', 'https://customer.example')
      .type('form')
      .send({
        company: `Rate Test Co ${i}`,
        email: `u${i}@ratetest.example`,
        consent: 'yes',
      });
    assert.equal(r.status, 200, r.text);
  }
  const rateLimited = await postPub(signedPath)
    .set('Origin', 'https://customer.example')
    .type('form')
    .send({
      company: 'Rate Test Co 6',
      email: 'u6@ratetest.example',
      consent: 'yes',
    });
  assert.equal(rateLimited.status, 429);
});

test('hosted /c/:token form captures UTM query params into hidden inputs and stores them on submission', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const linkRes = await fx.admin.call(
    'get',
    `/projects/${fx.projectId}/campaigns/${fx.campaignId}/link`,
  );
  assert.equal(linkRes.status, 200, linkRes.text);
  const hostedPath = new URL(linkRes.body.url as string).pathname;

  const getPage = await request(fx.app)
    .get(
      `${hostedPath}?utm_source=meta&utm_medium=paid_social&utm_campaign=summer_26&utm_content=video1&utm_term=web`,
    )
    .set('Host', fx.host);
  assert.equal(getPage.status, 200, getPage.text);
  assert.ok(getPage.text.includes('name="utm_source" value="meta"'));
  assert.ok(getPage.text.includes('name="utm_campaign" value="summer_26"'));

  const tokenMatch = /name="t" value="([^"]+)"/.exec(getPage.text);
  assert.ok(tokenMatch);
  const timeToken = tokenMatch[1];

  fx.advance(3_000);
  const submit = await request(fx.app)
    .post(hostedPath)
    .set('Host', fx.host)
    .set('Origin', fx.origin)
    .type('form')
    .send({
      company: 'Hosted UTM Corp',
      name: 'Dana',
      email: 'dana@hosted-utm.example',
      ask: 'Need help with website',
      consent: 'yes',
      homepage: '',
      t: timeToken,
      utm_source: 'meta',
      utm_medium: 'paid_social',
      utm_campaign: 'summer_26',
      utm_content: 'video1',
      utm_term: 'web',
    });
  assert.equal(submit.status, 200, submit.text);

  const lead = fx.db
    .prepare('SELECT * FROM leads WHERE project_id=? AND name=?')
    .get(fx.projectId, 'Hosted UTM Corp') as Record<string, unknown>;
  assert.ok(lead);
  assert.equal(lead.utm_source, 'meta');
  assert.equal(lead.utm_medium, 'paid_social');
  assert.equal(lead.utm_campaign, 'summer_26');
  assert.equal(lead.utm_content, 'video1');
  assert.equal(lead.utm_term, 'web');

  const sub = fx.db
    .prepare('SELECT * FROM campaign_submissions WHERE lead_id=?')
    .get(lead.id) as Record<string, unknown>;
  assert.equal(sub.utm_source, 'meta');
  assert.equal(sub.utm_term, 'web');
});
