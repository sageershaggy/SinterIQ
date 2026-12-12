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
    (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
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

interface Captured {
  to: string;
  subject: string;
  text: string;
  html: string;
}
const LINK = /#set-password=([A-Za-z0-9_-]+)/;
const NEW_PASSWORD = 'Disposable-new-password-2026';
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** An admin, a researcher with an email address, a configured system sender and a mail trap. */
async function linkFixture() {
  const mail: Captured[] = [];
  const f = await systemEmailFixture(async (_config, message) => {
    mail.push({ to: message.to, subject: message.subject, text: message.text, html: message.html });
  });
  const saved = await f.admin('put', '/settings/system-email', systemMail);
  assert.equal(saved.status, 200, saved.text);
  f.db.prepare("UPDATE accounts SET email='ali@zengineering.in' WHERE username='team-researcher'").run();
  const researcherId = (
    f.db.prepare("SELECT id FROM accounts WHERE username='team-researcher'").get() as { id: number }
  ).id;
  const guest = () => {
    const agent = request.agent(f.app);
    return (url: string, body: object) =>
      agent
        .post('/api' + url)
        .set('Host', 'team.example.com')
        .set('X-Requested-With', 'Innovista')
        .send(body);
  };
  const anon = guest();
  const tokenOf = (message: Captured) => {
    const found = LINK.exec(message.text);
    assert.ok(found, message.text);
    return found[1];
  };
  return { ...f, mail, anon, guest, tokenOf, researcherId };
}

test('signup on an allowed domain emails a working invite', async () => {
  const f = await linkFixture();
  const r = await f.anon('/auth/signup', { name: 'New Person', email: 'new@zengineering.in' });
  assert.equal(r.status, 202, r.text);
  assert.deepEqual(r.body, { ok: true });
  await settle();
  assert.equal(f.mail.length, 1);
  const [message] = f.mail;
  assert.equal(message.to, 'new@zengineering.in');
  assert.equal(message.subject, 'Set your Innovista password');
  assert.ok(message.text.startsWith('Hello New Person,\n\n'), message.text);
  assert.ok(message.text.includes('It works once and expires in 72 hours.'), message.text);
  assert.ok(message.text.includes('https://team.example.com/#set-password='), message.text);
  assert.ok(message.html.includes('<a href="https://team.example.com/#set-password='), message.html);
  const row = f.db
    .prepare("SELECT username,email,role,password_set FROM accounts WHERE email='new@zengineering.in'")
    .get() as { username: string; email: string; role: string; password_set: number };
  assert.deepEqual(row, {
    username: 'new@zengineering.in',
    email: 'new@zengineering.in',
    role: 'researcher',
    password_set: 0,
  });
  // No password has been chosen yet, so nothing can sign in to the account.
  const early = await f.anon('/auth/login', { username: 'new@zengineering.in', password: NEW_PASSWORD });
  assert.equal(early.status, 401);
  const agent = request.agent(f.app);
  const set = await agent
    .post('/api/auth/set-password')
    .set('Host', 'team.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({ token: f.tokenOf(message), password: NEW_PASSWORD });
  assert.equal(set.status, 200, set.text);
  assert.equal(set.body.user.role, 'researcher');
  assert.equal(set.body.user.name, 'New Person');
  const projects = await agent.get('/api/projects').set('Host', 'team.example.com');
  assert.equal(projects.status, 200, projects.text);
  assert.deepEqual(projects.body, []);
  const login = await f.anon('/auth/login', { username: 'new@zengineering.in', password: NEW_PASSWORD });
  assert.equal(login.status, 200, login.text);
  const events = f.db
    .prepare("SELECT detail FROM audit_events WHERE action='account.signed_up'")
    .all() as Array<{ detail: string }>;
  assert.equal(events.length, 1);
  assert.ok(events[0].detail.includes('new@zengineering.in'));
  assert.ok(!JSON.stringify(f.db.prepare('SELECT detail FROM audit_events').all()).includes(f.tokenOf(message)));
});

test('signup answers identically', async () => {
  const f = await linkFixture();
  assert.equal((await f.anon('/auth/signup', { name: 'New', email: 'new@zengineering.in' })).status, 202);
  f.db
    .prepare(
      "INSERT INTO accounts (username,name,password_hash,role,created_at,email,removed_at) VALUES ('gone@zengineering.in','Gone','x','researcher','2026-01-01','gone@zengineering.in','2026-02-01')",
    )
    .run();
  await settle();
  const before = f.mail.length;
  const accounts = () => (f.db.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n;
  const count = accounts();
  const bodies = [];
  for (const email of [
    'other@zengineering.in',
    'new@zengineering.in',
    'x@evil.com',
    'gone@zengineering.in',
    ' NEW@ZEngineering.IN ',
    'a@evil.com@zengineering.in',
  ]) {
    const r = await f.anon('/auth/signup', { name: 'Someone', email });
    assert.equal(r.status, 202, email + ' ' + r.text);
    bodies.push({ text: r.text, type: r.headers['content-type'] });
  }
  for (const body of bodies) assert.deepEqual(body, bodies[0]);
  await settle();
  const sentTo = f.mail.slice(before).map((m) => m.to);
  // A new invite for the new address, and invites again for the account that has not set one yet.
  assert.deepEqual(sentTo, ['other@zengineering.in', 'new@zengineering.in', 'new@zengineering.in']);
  assert.equal(accounts(), count + 1);
  assert.equal(
    (f.db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE email LIKE '%evil.com%' OR username LIKE '%evil.com%'").get() as { n: number }).n,
    0,
  );
});

test('email casing and whitespace match the existing account', async () => {
  const f = await linkFixture();
  const signup = await f.anon('/auth/signup', { name: 'Ali', email: ' Ali@ZEngineering.IN ' });
  assert.equal(signup.status, 202);
  const forgot = await f.anon('/auth/forgot', { email: ' Ali@ZEngineering.IN ' });
  assert.equal(forgot.status, 202);
  await settle();
  assert.deepEqual(
    f.mail.map((m) => [m.to, m.subject]),
    [
      ['ali@zengineering.in', 'Reset your Innovista password'],
      ['ali@zengineering.in', 'Reset your Innovista password'],
    ],
  );
  assert.ok(f.mail[0].text.startsWith('Hello Team Researcher,'), f.mail[0].text);
  assert.ok(f.mail[0].text.includes('expires in 60 minutes'), f.mail[0].text);
  const login = await f.anon('/auth/login', {
    username: ' Ali@ZEngineering.IN ',
    password: 'Disposable-researcher-2026',
  });
  assert.equal(login.status, 200, login.text);
});

test('an address already used as a username is not signed up again', async () => {
  const f = await linkFixture();
  f.db
    .prepare(
      "INSERT INTO accounts (username,name,password_hash,role,created_at) VALUES ('clash@zengineering.in','Clash','x','researcher','2026-01-01')",
    )
    .run();
  const count = (f.db.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n;
  const r = await f.anon('/auth/signup', { name: 'Clash', email: 'clash@zengineering.in' });
  assert.equal(r.status, 202);
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n, count);
});

test('links are single-use and replaced by newer ones', async () => {
  const f = await linkFixture();
  const expired = { error: 'This link has expired. Ask for a new one.' };
  const setPassword = (token: string) => f.anon('/auth/set-password', { token, password: NEW_PASSWORD });
  await f.anon('/auth/forgot', { email: 'ali@zengineering.in' });
  await settle();
  const once = f.tokenOf(f.mail[0]);
  assert.equal((await setPassword(once)).status, 200);
  const again = await setPassword(once);
  assert.equal(again.status, 400);
  assert.deepEqual(again.body, expired);
  await f.anon('/auth/forgot', { email: 'ali@zengineering.in' });
  await f.anon('/auth/forgot', { email: 'ali@zengineering.in' });
  await settle();
  const [a, b] = f.mail.slice(1).map(f.tokenOf);
  const stale = await setPassword(a);
  assert.equal(stale.status, 400);
  assert.deepEqual(stale.body, expired);
  assert.equal((await setPassword(b)).status, 200);
  await f.anon('/auth/forgot', { email: 'ali@zengineering.in' });
  await settle();
  const revokedToken = f.tokenOf(f.mail[3]);
  assert.equal((await f.admin('patch', '/users/' + f.researcherId, { active: false })).status, 200);
  const revoked = await setPassword(revokedToken);
  assert.equal(revoked.status, 400);
  assert.deepEqual(revoked.body, expired);
  const unknown = await setPassword('not-a-real-token');
  assert.equal(unknown.status, 400);
  assert.deepEqual(unknown.body, expired);
});

test('a removed account cannot use its link', async () => {
  const f = await linkFixture();
  await f.anon('/auth/forgot', { email: 'ali@zengineering.in' });
  await settle();
  f.db.prepare("UPDATE accounts SET removed_at='2026-12-12' WHERE id=?").run(f.researcherId);
  const r = await f.anon('/auth/set-password', { token: f.tokenOf(f.mail[0]), password: NEW_PASSWORD });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'This link has expired. Ask for a new one.');
});

test('links expire', async () => {
  const f = await linkFixture();
  await f.anon('/auth/forgot', { email: 'ali@zengineering.in' });
  await settle();
  f.db.prepare('UPDATE account_tokens SET expires_at=?').run(Date.now() - 1);
  const r = await f.anon('/auth/set-password', { token: f.tokenOf(f.mail[0]), password: NEW_PASSWORD });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'This link has expired. Ask for a new one.');
});

test('set-password ends other sessions', async () => {
  const f = await linkFixture();
  assert.equal((await f.researcher('get', '/projects')).status, 200);
  await f.anon('/auth/forgot', { email: 'ali@zengineering.in' });
  await settle();
  const r = await f.anon('/auth/set-password', {
    token: f.tokenOf(f.mail[0]),
    password: NEW_PASSWORD,
    remember: true,
  });
  assert.equal(r.status, 200, r.text);
  assert.ok(String(r.headers['set-cookie']).includes('innovista_session='));
  assert.equal((await f.researcher('get', '/projects')).status, 401);
  const old = await f.anon('/auth/login', { username: 'team-researcher', password: 'Disposable-researcher-2026' });
  assert.equal(old.status, 401);
  const fresh = await f.anon('/auth/login', { username: 'ali@zengineering.in', password: NEW_PASSWORD });
  assert.equal(fresh.status, 200);
});

test('forgot sends a reset only to active accounts', async () => {
  const f = await linkFixture();
  const bodies: string[] = [];
  const forgot = async (email: string) => {
    const r = await f.anon('/auth/forgot', { email });
    assert.equal(r.status, 202, email + ' ' + r.text);
    bodies.push(r.text);
    await settle();
  };
  await forgot('ali@zengineering.in');
  assert.equal(f.mail.length, 1);
  assert.equal(f.mail[0].subject, 'Reset your Innovista password');
  assert.ok(f.mail[0].text.includes('It works once and expires in 60 minutes.'));
  await forgot('nobody@zengineering.in');
  await forgot('a@evil.com@zengineering.in');
  assert.equal((await f.admin('patch', '/users/' + f.researcherId, { active: false })).status, 200);
  await forgot('ali@zengineering.in');
  f.db.prepare('UPDATE accounts SET active=1, removed_at=? WHERE id=?').run('2026-12-12', f.researcherId);
  await forgot('ali@zengineering.in');
  assert.equal(f.mail.length, 1);
  for (const body of bodies) assert.equal(body, bodies[0]);
  assert.equal(JSON.parse(bodies[0]).ok, true);
});

test('the token is never stored raw', async () => {
  const f = await linkFixture();
  await f.anon('/auth/forgot', { email: 'ali@zengineering.in' });
  await settle();
  const token = f.tokenOf(f.mail[0]);
  assert.equal(Buffer.from(token, 'base64url').length, 32);
  const rows = f.db.prepare('SELECT token_hash,purpose,expires_at FROM account_tokens').all() as Array<{
    token_hash: string;
    purpose: string;
    expires_at: number;
  }>;
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, token);
  assert.equal(rows[0].token_hash.length, 64);
  assert.equal(rows[0].purpose, 'reset');
  assert.ok(Math.abs(rows[0].expires_at - (Date.now() + 60 * 60_000)) < 60_000);
  assert.ok(!JSON.stringify(f.db.prepare('SELECT * FROM audit_events').all()).includes(token));
});

test('a password change voids open links', async () => {
  const f = await linkFixture();
  await f.anon('/auth/forgot', { email: 'ali@zengineering.in' });
  await settle();
  const changed = await f.researcher('post', '/auth/password', {
    current_password: 'Disposable-researcher-2026',
    password: 'Disposable-changed-password-2026',
  });
  assert.equal(changed.status, 200, changed.text);
  const r = await f.anon('/auth/set-password', { token: f.tokenOf(f.mail[0]), password: NEW_PASSWORD });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'This link has expired. Ask for a new one.');
});

test('a short password is refused and leaves the link usable', async () => {
  const f = await linkFixture();
  await f.anon('/auth/forgot', { email: 'ali@zengineering.in' });
  await settle();
  const token = f.tokenOf(f.mail[0]);
  const short = await f.anon('/auth/set-password', { token, password: 'too-short' });
  assert.equal(short.status, 400);
  assert.equal((await f.anon('/auth/set-password', { token, password: NEW_PASSWORD })).status, 200);
});

test('admins list is names only', async () => {
  const f = await systemEmailFixture();
  const unauth = await request(f.app).get('/api/account/admins').set('Host', 'team.example.com');
  assert.equal(unauth.status, 401);
  const second = await f.admin('post', '/users', {
    name: 'Second Admin',
    username: 'second-admin',
    password: 'Disposable-second-admin-2026',
    role: 'admin',
  });
  assert.equal(second.status, 201, second.text);
  const revoked = await f.admin('post', '/users', {
    name: 'Revoked Admin',
    username: 'revoked-admin',
    password: 'Disposable-revoked-admin-2026',
    role: 'admin',
  });
  assert.equal(revoked.status, 201, revoked.text);
  assert.equal((await f.admin('patch', '/users/' + revoked.body.id, { active: false })).status, 200);
  const removed = await f.admin('post', '/users', {
    name: 'Removed Admin',
    username: 'removed-admin',
    password: 'Disposable-removed-admin-2026',
    role: 'admin',
  });
  assert.equal(removed.status, 201, removed.text);
  assert.equal((await f.admin('delete', '/users/' + removed.body.id)).status, 200);
  const res = await f.researcher('get', '/account/admins');
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body, [{ name: 'Team QA' }, { name: 'Second Admin' }]);
  for (const row of res.body as Array<Record<string, unknown>>) {
    assert.deepEqual(Object.keys(row), ['name']);
  }
  const asAdmin = await f.admin('get', '/account/admins');
  assert.equal(asAdmin.status, 200, asAdmin.text);
  assert.deepEqual(asAdmin.body, [{ name: 'Team QA' }, { name: 'Second Admin' }]);
});

test('a researcher losing their last project gets 404 on its routes', async () => {
  const f = await systemEmailFixture();
  const researcherId = (
    f.db.prepare("SELECT id FROM accounts WHERE username='team-researcher'").get() as { id: number }
  ).id;
  const created = await f.admin('post', '/projects', { name: 'Scoped Project' });
  assert.equal(created.status, 201, created.text);
  const projectId = created.body.id as number;
  assert.equal(
    (await f.admin('put', `/users/${researcherId}/projects`, { project_ids: [projectId] })).status,
    200,
  );
  assert.equal((await f.researcher('get', `/projects/${projectId}`)).status, 200);
  assert.equal((await f.researcher('get', `/projects/${projectId}/leads`)).status, 200);
  assert.equal(
    (await f.admin('put', `/users/${researcherId}/projects`, { project_ids: [] })).status,
    200,
  );
  assert.equal((await f.researcher('get', `/projects/${projectId}`)).status, 404);
  assert.equal((await f.researcher('get', `/projects/${projectId}/leads`)).status, 404);
  const list = await f.researcher('get', '/projects');
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.body, []);
});
