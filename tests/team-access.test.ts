import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app';
import { installAccountSchema } from '../server/account-schema';
import type { Generate } from '../server/ai';
import request from 'supertest';
import type { Send, SmtpConfig } from '../server/email';
import { emailDomainAllowed } from '../server/account-links';
import { sendSystemEmail } from '../server/system-email';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
const noAi: Generate = async () => {
  throw new Error('This suite must never call a provider.');
};
const makeApp = () =>
  createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-team-')), generate: noAi });
const columns = (db: ReturnType<typeof makeApp>['db'], table: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map(
    (c) => c.name,
  );

test('account schema installs once and seeds domains once', () => {
  const { db } = makeApp();
  for (const c of ['email', 'removed_at', 'last_seen_at', 'password_set'])
    assert.ok(columns(db, 'accounts').includes(c), c);
  for (const c of ['created_by', 'created_via']) assert.ok(columns(db, 'leads').includes(c), c);
  const domains = () =>
    (db.prepare('SELECT domain FROM signup_domains ORDER BY domain').all() as Array<{ domain: string }>).map(
      (r) => r.domain,
    );
  assert.deepEqual(domains(), ['innovista.com', 'zengineering.in']);
  db.prepare("DELETE FROM signup_domains WHERE domain='innovista.com'").run();
  installAccountSchema(db);
  assert.deepEqual(domains(), ['zengineering.in']);
  for (const t of ['account_tokens', 'system_email'])
    assert.ok(columns(db, t).length > 0, t);
});

/** An admin and a researcher on one app whose sender is a recording fake. */
async function systemEmailFixture(deliver?: Send) {
  const sent: SmtpConfig[] = [];
  const instance = createApp({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-team-')),
    generate: noAi,
    origin: 'https://team.example.com',
    sendMail:
      deliver ||
      (async (config) => {
        sent.push(config);
      }),
  });
  const call = (agent: ReturnType<typeof request.agent>, csrf: string) =>
    (method: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) => {
      const r = agent[method]('/api' + url)
        .set('Host', 'team.example.com')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };
  const adminAgent = request.agent(instance.app);
  const setup = await call(adminAgent, '')('post', '/auth/setup', {
    name: 'Team QA',
    username: 'team-qa',
    password: 'Disposable-team-QA-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = call(adminAgent, setup.body.csrf_token);
  const created = await admin('post', '/users', {
    name: 'Team Researcher',
    username: 'team-researcher',
    password: 'Disposable-researcher-2026',
    role: 'researcher',
  });
  assert.equal(created.status, 201, created.text);
  const researcherAgent = request.agent(instance.app);
  const login = await call(researcherAgent, '')('post', '/auth/login', {
    username: 'team-researcher',
    password: 'Disposable-researcher-2026',
  });
  assert.equal(login.status, 200, login.text);
  return { ...instance, sent, admin, researcher: call(researcherAgent, login.body.csrf_token) };
}
const systemMail = {
  host: '8.8.8.8',
  port: 465,
  username: 'admin@zengineering.in',
  password: 'Disposable-smtp-2026',
  from_email: 'admin@zengineering.in',
  from_name: 'Innovista Research',
};

test('system email is admin-only', async () => {
  const f = await systemEmailFixture();
  assert.equal((await f.researcher('get', '/settings/system-email')).status, 403);
  assert.equal((await f.researcher('put', '/settings/system-email', systemMail)).status, 403);
  assert.equal(
    (await f.researcher('post', '/settings/system-email/test', { to: 'a@zengineering.in' })).status,
    403,
  );
});

test('saving keeps the password secret', async () => {
  const f = await systemEmailFixture();
  const saved = await f.admin('put', '/settings/system-email', systemMail);
  assert.equal(saved.status, 200, saved.text);
  const got = await f.admin('get', '/settings/system-email');
  assert.equal(got.status, 200);
  assert.ok(!('password' in got.body));
  assert.equal(got.body.password_set, true);
  assert.equal(got.body.configured, true);
  assert.equal(got.body.secure, true);
  assert.ok(!JSON.stringify(got.body).includes('Disposable-smtp-2026'));
  const row = f.db.prepare('SELECT smtp_password FROM system_email WHERE id=1').get() as {
    smtp_password: string;
  };
  assert.ok(row.smtp_password.startsWith('enc:v1:'));
  assert.ok(!row.smtp_password.includes('Disposable-smtp-2026'));
});

test('empty password keeps the saved one', async () => {
  const f = await systemEmailFixture();
  await f.admin('put', '/settings/system-email', systemMail);
  const again = await f.admin('put', '/settings/system-email', {
    ...systemMail,
    password: '',
    from_name: 'Innovista\r\nBcc: x@evil.test',
  });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.body.password_set, true);
  assert.ok(!/[\r\n]/.test(again.body.from_name));
  const sent = await f.admin('post', '/settings/system-email/test', { to: 'qa@zengineering.in' });
  assert.equal(sent.status, 200, sent.text);
  assert.equal(f.sent[0].password, 'Disposable-smtp-2026');
});

test('test send uses the system sender and hides transport errors', async () => {
  const seen: SmtpConfig[] = [];
  const f = await systemEmailFixture(async (config) => {
    seen.push(config);
    throw new Error('535 auth failed at 10.0.0.1');
  });
  await f.admin('put', '/settings/system-email', systemMail);
  const sent = await f.admin('post', '/settings/system-email/test', { to: 'qa@zengineering.in' });
  assert.equal(sent.status, 502, sent.text);
  assert.ok(!sent.text.includes('10.0.0.1'));
  assert.equal(seen[0].from_email, 'admin@zengineering.in');
  const got = await f.admin('get', '/settings/system-email');
  assert.ok(got.body.last_error.length > 0);
  assert.ok(!got.body.last_error.includes('10.0.0.1'));
});

test('a private SMTP host is refused', async () => {
  const f = await systemEmailFixture();
  for (const host of ['127.0.0.1', '10.0.0.5', 'localhost']) {
    const r = await f.admin('put', '/settings/system-email', { ...systemMail, host });
    assert.equal(r.status, 400, host + ' ' + r.text);
  }
  assert.equal(
    (await f.admin('put', '/settings/system-email', { ...systemMail, port: 25 })).status,
    400,
  );
  assert.equal((await f.admin('get', '/settings/system-email')).body.configured, false);
});

test('admin manages sign-up domains', async () => {
  const f = await systemEmailFixture();
  const added = await f.admin('post', '/settings/signup-domains', { domain: ' Example.COM ' });
  assert.equal(added.status, 201, added.text);
  assert.equal(added.body.domain, 'example.com');
  assert.equal((await f.admin('post', '/settings/signup-domains', { domain: 'example.com' })).status, 409);
  assert.equal((await f.admin('post', '/settings/signup-domains', { domain: 'not a domain' })).status, 400);
  const renamed = await f.admin('put', '/settings/signup-domains/example.com', { domain: 'example.org' });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.body.domain, 'example.org');
  assert.equal((await f.admin('put', '/settings/signup-domains/example.com', { domain: 'x.org' })).status, 404);
  assert.equal(
    (await f.admin('put', '/settings/signup-domains/example.org', { domain: 'zengineering.in' })).status,
    409,
  );
  const list = await f.admin('get', '/settings/signup-domains');
  assert.deepEqual(
    list.body.map((r: { domain: string }) => r.domain),
    ['example.org', 'innovista.com', 'zengineering.in'],
  );
  assert.equal((await f.admin('delete', '/settings/signup-domains/example.org')).status, 200);
  assert.equal((await f.admin('delete', '/settings/signup-domains/example.org')).status, 404);
  const events = (
    f.db.prepare("SELECT action FROM audit_events WHERE action LIKE 'signup_domain.%' ORDER BY id").all() as Array<{
      action: string;
    }>
  ).map((r) => r.action);
  assert.deepEqual(events, ['signup_domain.added', 'signup_domain.changed', 'signup_domain.removed']);
  assert.equal((await f.researcher('get', '/settings/signup-domains')).status, 403);
  assert.equal((await f.researcher('post', '/settings/signup-domains', { domain: 'a.com' })).status, 403);
  assert.equal((await f.researcher('put', '/settings/signup-domains/innovista.com', { domain: 'a.com' })).status, 403);
  assert.equal((await f.researcher('delete', '/settings/signup-domains/innovista.com')).status, 403);
});

test('domain matching is exact', () => {
  const { db } = makeApp();
  assert.equal(emailDomainAllowed(db, 'a@zengineering.in'), true);
  assert.equal(emailDomainAllowed(db, ' A@ZEngineering.IN '), true);
  for (const bad of [
    'a@evil-zengineering.in',
    'a@zengineering.in.evil.com',
    'a@sub.zengineering.in',
    'zengineering.in',
    'a@zengineering.in@evil.com',
  ])
    assert.equal(emailDomainAllowed(db, bad), false, bad);
});

test('sendSystemEmail resolves false when the saved password cannot be decrypted', async () => {
  const f = await systemEmailFixture();
  await f.admin('put', '/settings/system-email', systemMail);
  f.db.prepare("UPDATE system_email SET smtp_password='enc:v1:AAAA' WHERE id=1").run();
  let called = false;
  const ok = await sendSystemEmail(
    f.db,
    f.secrets,
    async () => {
      called = true;
    },
    'qa@zengineering.in',
    'Subject',
    'Body',
    '<p>Body</p>',
  );
  assert.equal(ok, false);
  assert.equal(called, false);
  const got = await f.admin('get', '/settings/system-email');
  assert.ok(got.body.last_error.length > 0);
});

test('changing the host or account needs a new password, and a first save needs one', async () => {
  const f = await systemEmailFixture();
  const first = await f.admin('put', '/settings/system-email', { ...systemMail, password: '' });
  assert.equal(first.status, 400, first.text);
  assert.equal((await f.admin('put', '/settings/system-email', systemMail)).status, 200);
  const host = await f.admin('put', '/settings/system-email', {
    ...systemMail,
    host: '9.9.9.9',
    password: '',
  });
  assert.equal(host.status, 400, host.text);
  const user = await f.admin('put', '/settings/system-email', {
    ...systemMail,
    username: 'other@zengineering.in',
    password: '',
  });
  assert.equal(user.status, 400, user.text);
  const got = await f.admin('get', '/settings/system-email');
  assert.equal(got.body.host, '8.8.8.8');
  assert.equal(got.body.username, 'admin@zengineering.in');
});
