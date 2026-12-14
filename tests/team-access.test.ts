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

process.env.INNOVISTA_SIGNUP_DOMAINS = 'innovista.com,zengineering.in';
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
  assert.ok(columns(db, 'account_tokens').includes('delivered'));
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

test('early signup preserves initial setup and can be retried once system email is ready', async () => {
  const sent: string[] = [];
  const { app, db } = createApp({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-team-')),
    generate: noAi,
    origin: 'https://team.example.com',
    sendMail: async (_config, message) => {
      sent.push(message.to);
    },
  });
  const person = { name: 'New Person', email: 'early@zengineering.in' };
  const signup = () =>
    request(app)
      .post('/api/auth/signup')
      .set('Host', 'team.example.com')
      .set('X-Requested-With', 'Innovista')
      .send(person)
      .expect(202, { ok: true });
  const assertSkipped = async () => {
    await signup();
    await settle();
    assert.equal(db.prepare('SELECT 1 FROM accounts WHERE email=?').get(person.email), undefined);
    assert.equal(db.prepare('SELECT 1 FROM account_tokens').get(), undefined);
    assert.equal(db.prepare("SELECT 1 FROM audit_events WHERE action='account.signed_up'").get(), undefined);
    assert.deepEqual(sent, []);
  };
  await assertSkipped();
  const admin = request.agent(app);
  const setup = await admin
    .post('/api/auth/setup')
    .set('Host', 'team.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Team QA', username: 'team-qa', password: 'Disposable-team-QA-2026' })
    .expect(201);
  await assertSkipped();
  await admin
    .put('/api/settings/system-email')
    .set('Host', 'team.example.com')
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', setup.body.csrf_token)
    .send(systemMail)
    .expect(200);
  await signup();
  await settle();
  assert.deepEqual(sent, [person.email]);
  assert.deepEqual(db.prepare('SELECT role, password_set FROM accounts WHERE email=?').get(person.email), {
    role: 'researcher',
    password_set: 0,
  });
});

test('new signup requires a Manager who can sign in and readable system email credentials', async () => {
  const f = await linkFixture();
  const person = { name: 'New Person', email: 'early@zengineering.in' };
  const assertSkipped = async () => {
    const response = await f.anon('/auth/signup', person);
    assert.equal(response.status, 202);
    assert.deepEqual(response.body, { ok: true });
    await settle();
    assert.equal(f.db.prepare('SELECT 1 FROM accounts WHERE email=?').get(person.email), undefined);
    assert.equal(f.db.prepare('SELECT 1 FROM account_tokens').get(), undefined);
    assert.deepEqual(f.mail, []);
  };
  const manager = f.db.prepare(
    "UPDATE accounts SET active=?, removed_at=?, password_set=? WHERE role='admin'",
  );
  manager.run(0, null, 1);
  await assertSkipped();
  manager.run(1, '2026-02-01', 1);
  await assertSkipped();
  manager.run(1, null, 0);
  await assertSkipped();
  manager.run(1, null, 1);
  f.db.prepare("UPDATE system_email SET smtp_password='enc:v1:corrupt' WHERE id=1").run();
  await assertSkipped();
});

test('signup on an allowed domain emails a working invite', async () => {
  const f = await linkFixture();
  const r = await f.anon('/auth/signup', { name: 'New Person', email: 'new@zengineering.in' });
  assert.equal(r.status, 202, r.text);
  assert.deepEqual(r.body, { ok: true });
  await settle();
  assert.equal(f.mail.length, 1);
  const [message] = f.mail;
  assert.equal(message.to, 'new@zengineering.in');
  assert.equal(message.subject, 'Set your IMT password');
  assert.ok(message.text.startsWith('Hello,\n\n'), message.text);
  assert.ok(!message.text.includes('New Person'), message.text);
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
    .prepare("SELECT actor, detail FROM audit_events WHERE action='account.signed_up'")
    .all() as Array<{ actor: string; detail: string }>;
  assert.equal(events.length, 1);
  assert.equal(events[0].actor, 'self sign-up');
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
      ['ali@zengineering.in', 'Reset your IMT password'],
      ['ali@zengineering.in', 'Reset your IMT password'],
    ],
  );
  assert.ok(f.mail[0].text.startsWith('Hello,\n\n'), f.mail[0].text);
  assert.ok(!f.mail[0].text.includes('Team Researcher'), f.mail[0].text);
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
  assert.equal(f.mail[0].subject, 'Reset your IMT password');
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

/** Admin + two researchers assigned to one project, for lead ownership and attribution tests. */
async function ownershipFixture() {
  const f = await systemEmailFixture();
  const created = await f.admin('post', '/projects', { name: 'Ownership Project' });
  assert.equal(created.status, 201, created.text);
  const projectId = created.body.id as number;
  const adminId = (
    f.db.prepare("SELECT id FROM accounts WHERE username='team-qa'").get() as { id: number }
  ).id;
  const member1Id = (
    f.db.prepare("SELECT id FROM accounts WHERE username='team-researcher'").get() as { id: number }
  ).id;
  assert.equal(
    (await f.admin('put', `/users/${member1Id}/projects`, { project_ids: [projectId] })).status,
    200,
  );
  const m2 = await f.admin('post', '/users', {
    name: 'Second Researcher',
    username: 'team-researcher-2',
    password: 'Disposable-researcher-2-2026',
    role: 'researcher',
  });
  assert.equal(m2.status, 201, m2.text);
  const member2Id = m2.body.id as number;
  assert.equal(
    (await f.admin('put', `/users/${member2Id}/projects`, { project_ids: [projectId] })).status,
    200,
  );
  const m2Agent = request.agent(f.app);
  const m2Login = await m2Agent
    .post('/api/auth/login')
    .set('Host', 'team.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'team-researcher-2', password: 'Disposable-researcher-2-2026' });
  assert.equal(m2Login.status, 200, m2Login.text);
  const member2 = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    url: string,
    body?: object,
  ) => {
    const r = m2Agent[method]('/api' + url)
      .set('Host', 'team.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', m2Login.body.csrf_token);
    return body === undefined ? r : r.send(body);
  };
  return {
    ...f,
    projectId,
    adminId,
    member1Id,
    member2Id,
    member1: f.researcher,
    member2,
  };
}

test('manual and imported leads record creator and source', async () => {
  const f = await ownershipFixture();
  const base = `/projects/${f.projectId}`;
  const rowOf = (id: number) =>
    f.db.prepare('SELECT created_by, created_via FROM leads WHERE id=?').get(id) as {
      created_by: number | null;
      created_via: string | null;
    };

  // Manual create via add-lead form.
  const manual = await f.member1('post', `${base}/leads`, { name: 'Manual Pumps GmbH' });
  assert.equal(manual.status, 201, manual.text);
  assert.deepEqual(rowOf(manual.body.id), { created_by: f.member1Id, created_via: 'manual' });

  // Chrome extension direct lead capture.
  const chromeLead = await f
    .member1('post', `${base}/leads`, { name: 'Extension Direct Co' })
    .set('X-Innovista-Capture', 'chrome');
  assert.equal(chromeLead.status, 201, chromeLead.text);
  assert.deepEqual(rowOf(chromeLead.body.id), {
    created_by: f.member1Id,
    created_via: 'extension',
  });

  // Rows import.
  const importedRows = await f.member1('post', `${base}/leads/import/rows`, {
    list_name: 'Rows Test',
    leads: [{ name: 'Imported Row Co', website: 'https://imported-row.example.com' }],
  });
  assert.equal(importedRows.status, 200, importedRows.text);
  assert.deepEqual(rowOf(importedRows.body.created_ids[0]), {
    created_by: f.member1Id,
    created_via: 'import',
  });

  // File import (CSV) as admin.
  const csv = Buffer.from('Company Name,Website\nCSV Import Co,https://csv-import.example.com\n');
  const importedFile = await f
    .admin('post', `${base}/leads/import`)
    .attach('file', csv, 'leads.csv');
  assert.equal(importedFile.status, 200, importedFile.text);
  assert.deepEqual(rowOf(importedFile.body.created_ids[0]), {
    created_by: f.adminId,
    created_via: 'import',
  });

  // Discovery import.
  const discovered = await f.member1('post', `${base}/leads/discover/import`, {
    leads: [{ name: 'Discovered Co', website: 'https://discovered.example.com' }],
  });
  assert.equal(discovered.status, 200, discovered.text);
  assert.deepEqual(rowOf(discovered.body.created_ids[0]), {
    created_by: f.member1Id,
    created_via: 'discovery',
  });

  // Signal accepted -> lead: extension when captured by extension, discovery otherwise.
  const insertSignal = f.db.prepare(
    `INSERT INTO signals
      (project_id, source, url, title, text, captured_at, company_name, company_website, quote, created_by, company_edited)
     VALUES (?, 'linkedin', ?, ?, ?, ?, ?, '', '', 'Team QA', 1)`,
  );
  const stamp = new Date().toISOString();
  const extSigId = Number(
    insertSignal.run(
      f.projectId,
      'https://linkedin.com/posts/ext-1',
      'Ext Signal',
      'Hiring at Ext Signal Corp',
      stamp,
      'Ext Signal Corp',
    ).lastInsertRowid,
  );
  f.db
    .prepare(
      `INSERT INTO extension_capture_events (account_id, project_id, signal_id, outcome, created_at)
       VALUES (?, ?, ?, 'saved', ?)`,
    )
    .run(f.member1Id, f.projectId, extSigId, stamp);
  const discSigId = Number(
    insertSignal.run(
      f.projectId,
      'https://linkedin.com/posts/disc-1',
      'Disc Signal',
      'Hiring at Disc Signal Corp',
      stamp,
      'Disc Signal Corp',
    ).lastInsertRowid,
  );
  const accExt = await f.member1('post', `${base}/signals/${extSigId}/accept`, {});
  assert.equal(accExt.status, 200, accExt.text);
  assert.deepEqual(rowOf(accExt.body.lead_id), {
    created_by: f.member1Id,
    created_via: 'extension',
  });
  const accDisc = await f.admin('post', `${base}/signals/${discSigId}/accept`, {});
  assert.equal(accDisc.status, 200, accDisc.text);
  assert.deepEqual(rowOf(accDisc.body.lead_id), {
    created_by: f.adminId,
    created_via: 'discovery',
  });
});

test('a member takes an unassigned lead but cannot take or reassign an owned one', async () => {
  const f = await ownershipFixture();
  const base = `/projects/${f.projectId}/leads`;
  const leadA = (await f.admin('post', base, { name: 'Alpha Owned' })).body.id as number;
  const leadB = (await f.admin('post', base, { name: 'Beta Pool' })).body.id as number;
  const ownerOf = (id: number) =>
    (f.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(id) as { assigned_to: number | null })
      .assigned_to;

  // Member 1 takes an unassigned lead.
  const takeA = await f.member1('put', `${base}/${leadA}/assignment`, { account_id: f.member1Id });
  assert.equal(takeA.status, 200, takeA.text);
  assert.equal(ownerOf(leadA), f.member1Id);

  // Member 2 cannot take a lead member 1 owns.
  const steal = await f.member2('put', `${base}/${leadA}/assignment`, { account_id: f.member2Id });
  assert.equal(steal.status, 403, steal.text);
  assert.equal(steal.body.error, 'Only an administrator can reassign a lead someone else owns.');
  assert.equal(ownerOf(leadA), f.member1Id);

  // Member 2 cannot bulk-take a selection that includes an owned lead (atomic).
  const bulkSteal = await f.member2('post', `${base}/assign`, {
    ids: [leadB, leadA],
    account_id: f.member2Id,
  });
  assert.equal(bulkSteal.status, 403, bulkSteal.text);
  assert.equal(bulkSteal.body.error, 'Only an administrator can reassign a lead someone else owns.');
  assert.equal(ownerOf(leadB), null);
  assert.equal(ownerOf(leadA), f.member1Id);

  // Member 1 cannot assign an unassigned lead or their own lead to someone else.
  const assignOtherUnassigned = await f.member1('put', `${base}/${leadB}/assignment`, {
    account_id: f.member2Id,
  });
  assert.equal(assignOtherUnassigned.status, 403, assignOtherUnassigned.text);
  assert.equal(
    assignOtherUnassigned.body.error,
    'Only an administrator can reassign a lead someone else owns.',
  );
  const reassignOwn = await f.member1('put', `${base}/${leadA}/assignment`, {
    account_id: f.member2Id,
  });
  assert.equal(reassignOwn.status, 403, reassignOwn.text);
  assert.equal(reassignOwn.body.error, 'Only an administrator can reassign a lead someone else owns.');
  assert.equal(ownerOf(leadA), f.member1Id);

  // Member 2 can bulk-take an unassigned lead.
  const bulkTakeB = await f.member2('post', `${base}/assign`, {
    ids: [leadB],
    account_id: f.member2Id,
  });
  assert.equal(bulkTakeB.status, 200, bulkTakeB.text);
  assert.equal(ownerOf(leadB), f.member2Id);

  // Admin can reassign an owned lead to anyone with project access.
  const adminReassign = await f.admin('put', `${base}/${leadA}/assignment`, {
    account_id: f.member2Id,
  });
  assert.equal(adminReassign.status, 200, adminReassign.text);
  assert.equal(ownerOf(leadA), f.member2Id);
});

test('a member releases only their own lead', async () => {
  const f = await ownershipFixture();
  const base = `/projects/${f.projectId}/leads`;
  const leadA = (await f.admin('post', base, { name: 'Alpha Release' })).body.id as number;
  const leadB = (await f.admin('post', base, { name: 'Beta Release' })).body.id as number;
  const ownerOf = (id: number) =>
    (f.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(id) as { assigned_to: number | null })
      .assigned_to;

  assert.equal(
    (await f.member1('put', `${base}/${leadA}/assignment`, { account_id: f.member1Id })).status,
    200,
  );
  assert.equal(
    (await f.member2('put', `${base}/${leadB}/assignment`, { account_id: f.member2Id })).status,
    200,
  );

  // Member 1 cannot release member 2's lead (single or bulk).
  const releaseOther = await f.member1('put', `${base}/${leadB}/assignment`, { account_id: null });
  assert.equal(releaseOther.status, 403, releaseOther.text);
  assert.equal(
    releaseOther.body.error,
    'Only an administrator can reassign a lead someone else owns.',
  );
  assert.equal(ownerOf(leadB), f.member2Id);

  const bulkReleaseOther = await f.member1('post', `${base}/assign`, {
    ids: [leadA, leadB],
    account_id: null,
  });
  assert.equal(bulkReleaseOther.status, 403, bulkReleaseOther.text);
  assert.equal(
    bulkReleaseOther.body.error,
    'Only an administrator can reassign a lead someone else owns.',
  );
  assert.equal(ownerOf(leadA), f.member1Id);
  assert.equal(ownerOf(leadB), f.member2Id);

  // Member 1 releases their own lead.
  const releaseOwn = await f.member1('put', `${base}/${leadA}/assignment`, { account_id: null });
  assert.equal(releaseOwn.status, 200, releaseOwn.text);
  assert.equal(ownerOf(leadA), null);

  // Member 1 cannot release an unassigned lead.
  const releaseUnassigned = await f.member1('put', `${base}/${leadA}/assignment`, {
    account_id: null,
  });
  assert.equal(releaseUnassigned.status, 403, releaseUnassigned.text);
  assert.equal(
    releaseUnassigned.body.error,
    'Only an administrator can reassign a lead someone else owns.',
  );

  // Member 2 bulk-releases their own lead.
  const bulkReleaseOwn = await f.member2('post', `${base}/assign`, {
    ids: [leadB],
    account_id: null,
  });
  assert.equal(bulkReleaseOwn.status, 200, bulkReleaseOwn.text);
  assert.equal(ownerOf(leadB), null);

  // Admin can release someone else's lead.
  assert.equal(
    (await f.member1('put', `${base}/${leadA}/assignment`, { account_id: f.member1Id })).status,
    200,
  );
  const adminRelease = await f.admin('put', `${base}/${leadA}/assignment`, { account_id: null });
  assert.equal(adminRelease.status, 200, adminRelease.text);
  assert.equal(ownerOf(leadA), null);
});

test('admin imports a CSV assigned to a member', async () => {
  const f = await ownershipFixture();
  const base = `/projects/${f.projectId}/leads/import`;
  const csv = Buffer.from(
    'Company Name,Website\nAlpha Import Co,https://alpha-import.example.com\nBeta Import Co,https://beta-import.example.com\n',
  );
  const res = await f
    .admin('post', base)
    .field('assign_to', String(f.member1Id))
    .attach('file', csv, 'leads.csv');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.created, 2);
  const createdIds = res.body.created_ids as number[];
  for (const id of createdIds) {
    const row = f.db
      .prepare('SELECT assigned_to, assigned_at FROM leads WHERE id=?')
      .get(id) as { assigned_to: number | null; assigned_at: string | null };
    assert.equal(row.assigned_to, f.member1Id);
    assert.ok(row.assigned_at);
  }
  const notes = f.db
    .prepare("SELECT lead_id, kind, title FROM notifications WHERE account_id=? AND kind='assignment'")
    .all(f.member1Id) as Array<{ lead_id: number; kind: string; title: string }>;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].lead_id, createdIds[0]);
  assert.equal(notes[0].title, 'Team QA assigned you 2 leads in Ownership Project.');

  // Chosen-rows import also assigns and sends one notification.
  const rowsRes = await f.admin('post', `${base}/rows`, {
    list_name: 'Assigned Rows Test',
    leads: [
      { name: 'Gamma Row Co', website: 'https://gamma-row.example.com' },
      { name: 'Delta Row Co', website: 'https://delta-row.example.com' },
    ],
    assign_to: f.member2Id,
  });
  assert.equal(rowsRes.status, 200, rowsRes.text);
  assert.equal(rowsRes.body.created, 2);
  const rowIds = rowsRes.body.created_ids as number[];
  for (const id of rowIds) {
    const row = f.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(id) as {
      assigned_to: number | null;
    };
    assert.equal(row.assigned_to, f.member2Id);
  }
  const m2Notes = f.db
    .prepare("SELECT lead_id, kind, title FROM notifications WHERE account_id=? AND kind='assignment'")
    .all(f.member2Id) as Array<{ lead_id: number; kind: string; title: string }>;
  assert.equal(m2Notes.length, 1);
  assert.equal(m2Notes[0].lead_id, rowIds[0]);
  assert.equal(m2Notes[0].title, 'Team QA assigned you 2 leads in Ownership Project.');
});

test('duplicates owned by others stay unless reassign_existing', async () => {
  const f = await ownershipFixture();
  const leadsBase = `/projects/${f.projectId}/leads`;
  const importBase = `${leadsBase}/import`;
  const ownerOf = (id: number) =>
    (f.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(id) as { assigned_to: number | null })
      .assigned_to;

  const ownedId = (await f.admin('post', leadsBase, { name: 'Owned Pumps GmbH' })).body.id as number;
  const freeId = (await f.admin('post', leadsBase, { name: 'Free Pumps GmbH' })).body.id as number;
  assert.equal(
    (await f.admin('put', `${leadsBase}/${ownedId}/assignment`, { account_id: f.member1Id })).status,
    200,
  );

  // Preview reports how many duplicates are owned by someone else.
  const previewCsv = Buffer.from(
    'Company Name,Country\nOwned Pumps GmbH,Germany\nFree Pumps GmbH,Germany\nFresh Pumps GmbH,Austria\n',
  );
  const preview = await f
    .admin('post', `${importBase}/preview`)
    .attach('file', previewCsv, 'dups.csv');
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.owned_by_others, 1);

  // Update import without reassign_existing: owned duplicate keeps member 1; free duplicate and new lead go to member 2.
  const first = await f.admin('post', `${importBase}/rows`, {
    list_name: 'Dup Update Test',
    leads: [
      { name: 'Owned Pumps GmbH', country: 'Germany' },
      { name: 'Free Pumps GmbH', country: 'Germany' },
      { name: 'Fresh Pumps GmbH', country: 'Austria' },
    ],
    on_duplicate: 'update',
    assign_to: f.member2Id,
  });
  assert.equal(first.status, 200, first.text);
  assert.equal(ownerOf(ownedId), f.member1Id);
  assert.equal(ownerOf(freeId), f.member2Id);
  assert.equal(ownerOf(first.body.created_ids[0]), f.member2Id);
  const notesBefore = f.db
    .prepare("SELECT title FROM notifications WHERE account_id=? AND kind='assignment'")
    .all(f.member2Id) as Array<{ title: string }>;
  assert.deepEqual(
    notesBefore.map((n) => n.title),
    ['Team QA assigned you 2 leads in Ownership Project.'],
  );

  // With reassign_existing: true, the duplicate owned by member 1 moves to member 2.
  const second = await f.admin('post', `${importBase}/rows`, {
    list_name: 'Dup Reassign Test',
    leads: [{ name: 'Owned Pumps GmbH', country: 'Germany' }],
    on_duplicate: 'update',
    assign_to: f.member2Id,
    reassign_existing: true,
  });
  assert.equal(second.status, 200, second.text);
  assert.equal(ownerOf(ownedId), f.member2Id);

  // File import with reassign_existing also reassigns an owned duplicate.
  const owned2Id = (await f.admin('post', leadsBase, { name: 'Second Owned GmbH' })).body.id as number;
  assert.equal(
    (await f.admin('put', `${leadsBase}/${owned2Id}/assignment`, { account_id: f.member1Id })).status,
    200,
  );
  const fileCsv = Buffer.from('Company Name,Country\nSecond Owned GmbH,Switzerland\n');
  const third = await f
    .admin('post', importBase)
    .field('on_duplicate', 'update')
    .field('assign_to', String(f.member2Id))
    .field('reassign_existing', 'true')
    .attach('file', fileCsv, 'reassign.csv');
  assert.equal(third.status, 200, third.text);
  assert.equal(ownerOf(owned2Id), f.member2Id);
});

test('assigning to a non-member is refused with 400 and imports nothing', async () => {
  const f = await ownershipFixture();
  const importBase = `/projects/${f.projectId}/leads/import`;
  const outsider = await f.admin('post', '/users', {
    name: 'Outside Researcher',
    username: 'outsider-researcher',
    password: 'Disposable-outsider-2026',
    role: 'researcher',
  });
  assert.equal(outsider.status, 201, outsider.text);
  const outsiderId = outsider.body.id as number;
  const countLeads = () =>
    (f.db.prepare('SELECT COUNT(*) AS n FROM leads WHERE project_id=?').get(f.projectId) as { n: number })
      .n;

  const csv = Buffer.from('Company Name\nBlocked NonMember Co\n');
  const fileRes = await f
    .admin('post', importBase)
    .field('assign_to', String(outsiderId))
    .attach('file', csv, 'leads.csv');
  assert.equal(fileRes.status, 400, fileRes.text);
  assert.equal(countLeads(), 0);

  const rowsRes = await f.admin('post', `${importBase}/rows`, {
    list_name: 'Outsider Test',
    leads: [{ name: 'Blocked NonMember Row Co' }],
    assign_to: outsiderId,
  });
  assert.equal(rowsRes.status, 400, rowsRes.text);
  assert.equal(countLeads(), 0);
});

test('failing mailer records link_delivered=false while keeping signup and forgot responses unchanged', async () => {
  const f = await systemEmailFixture(async () => {
    throw new Error('550 mailbox unavailable');
  });
  assert.equal((await f.admin('put', '/settings/system-email', systemMail)).status, 200);
  f.db.prepare("UPDATE accounts SET email='active@zengineering.in' WHERE username='team-researcher'").run();

  const invited = await f.admin('post', '/users/invite', {
    name: 'Undelivered Invitee',
    email: 'undelivered@zengineering.in',
    role: 'researcher',
    project_ids: [],
  });
  assert.equal(invited.status, 201, invited.text);
  assert.equal(invited.body.emailed, false);

  const usersAfterInvite = (await f.admin('get', '/users')).body as Array<{
    id: number;
    email: string | null;
    link_pending: boolean;
    link_delivered: boolean | null;
  }>;
  const inviteeRow = usersAfterInvite.find((u) => u.id === invited.body.id);
  assert.ok(inviteeRow);
  assert.equal(inviteeRow.link_pending, true);
  assert.equal(inviteeRow.link_delivered, false);

  // Copy link replaces the undelivered token with an unemailed one (link_delivered=null).
  const copied = await f.admin('post', `/users/${invited.body.id}/link`, { deliver: false });
  assert.equal(copied.status, 200, copied.text);
  const afterCopy = (
    (await f.admin('get', '/users')).body as Array<{
      id: number;
      link_pending: boolean;
      link_delivered: boolean | null;
    }>
  ).find((u) => u.id === invited.body.id);
  assert.equal(afterCopy?.link_pending, true);
  assert.equal(afterCopy?.link_delivered, null);

  // Public signup and forgot keep the exact same 202 body even when delivery fails.
  const guest = request.agent(f.app);
  const signup = await guest
    .post('/api/auth/signup')
    .set('Host', 'team.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Self Signup', email: 'self-fail@zengineering.in' });
  assert.equal(signup.status, 202, signup.text);
  assert.deepEqual(signup.body, { ok: true });

  const forgot = await guest
    .post('/api/auth/forgot')
    .set('Host', 'team.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({ email: 'active@zengineering.in' });
  assert.equal(forgot.status, 202, forgot.text);
  assert.deepEqual(forgot.body, { ok: true });

  await settle();

  const usersAfterPublic = (await f.admin('get', '/users')).body as Array<{
    email: string | null;
    link_pending: boolean;
    link_delivered: boolean | null;
  }>;
  const selfRow = usersAfterPublic.find((u) => u.email === 'self-fail@zengineering.in');
  assert.ok(selfRow);
  assert.equal(selfRow.link_pending, true);
  assert.equal(selfRow.link_delivered, false);

  const forgotRow = usersAfterPublic.find((u) => u.email === 'active@zengineering.in');
  assert.ok(forgotRow);
  assert.equal(forgotRow.link_pending, true);
  assert.equal(forgotRow.link_delivered, false);
});

test('bulk assign sends one summary notification per assignee and skips self-assignment', async () => {
  const f = await ownershipFixture();
  const base = `/projects/${f.projectId}/leads`;
  const id1 = (await f.admin('post', base, { name: 'Bulk One' })).body.id as number;
  const id2 = (await f.admin('post', base, { name: 'Bulk Two' })).body.id as number;
  const id3 = (await f.admin('post', base, { name: 'Bulk Three' })).body.id as number;

  const bulk = await f.admin('post', `${base}/assign`, {
    ids: [id1, id2, id3],
    account_id: f.member1Id,
  });
  assert.equal(bulk.status, 200, bulk.text);
  assert.equal(bulk.body.assigned, 3);

  const notes = f.db
    .prepare("SELECT lead_id, kind, title FROM notifications WHERE account_id=? AND kind='assignment'")
    .all(f.member1Id) as Array<{ lead_id: number; kind: string; title: string }>;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, 'Team QA assigned you 3 leads in Ownership Project.');

  // Assigning leads to oneself produces no notification.
  const adminId = (
    f.db.prepare("SELECT id FROM accounts WHERE username='team-qa'").get() as { id: number }
  ).id;
  const selfBulk = await f.admin('post', `${base}/assign`, {
    ids: [id1, id2],
    account_id: adminId,
  });
  assert.equal(selfBulk.status, 200, selfBulk.text);
  const selfNotes = f.db
    .prepare("SELECT id FROM notifications WHERE account_id=? AND kind='assignment'")
    .all(adminId);
  assert.equal(selfNotes.length, 0);
});

test('a researcher cannot use assign_to', async () => {
  const f = await ownershipFixture();
  const importBase = `/projects/${f.projectId}/leads/import`;
  const countLeads = () =>
    (f.db.prepare('SELECT COUNT(*) AS n FROM leads WHERE project_id=?').get(f.projectId) as { n: number })
      .n;

  const csv = Buffer.from('Company Name\nResearcher Assign Co\n');
  const r1 = await f
    .member1('post', importBase)
    .field('assign_to', String(f.member1Id))
    .attach('file', csv, 'leads.csv');
  assert.equal(r1.status, 403, r1.text);

  const r2 = await f
    .member1('post', importBase)
    .field('reassign_existing', 'true')
    .attach('file', csv, 'leads.csv');
  assert.equal(r2.status, 403, r2.text);

  const r3 = await f.member1('post', `${importBase}/rows`, {
    list_name: 'Researcher Test',
    leads: [{ name: 'Researcher Rows Co' }],
    assign_to: f.member1Id,
  });
  assert.equal(r3.status, 403, r3.text);

  const r4 = await f.member1('post', `${importBase}/rows`, {
    list_name: 'Researcher Test',
    leads: [{ name: 'Researcher Reassign Co' }],
    reassign_existing: true,
  });
  assert.equal(r4.status, 403, r4.text);

  assert.equal(countLeads(), 0);
});

test('failing mailer records link_delivered=false while keeping signup and forgot responses unchanged', async () => {
  const f = await systemEmailFixture(async () => {
    throw new Error('550 mailbox unavailable');
  });
  assert.equal((await f.admin('put', '/settings/system-email', systemMail)).status, 200);
  f.db.prepare("UPDATE accounts SET email='active@zengineering.in' WHERE username='team-researcher'").run();

  const invited = await f.admin('post', '/users/invite', {
    name: 'Undelivered Invitee',
    email: 'undelivered@zengineering.in',
    role: 'researcher',
    project_ids: [],
  });
  assert.equal(invited.status, 201, invited.text);
  assert.equal(invited.body.emailed, false);

  const usersAfterInvite = (await f.admin('get', '/users')).body as Array<{
    id: number;
    email: string | null;
    link_pending: boolean;
    link_delivered: boolean | null;
  }>;
  const inviteeRow = usersAfterInvite.find((u) => u.id === invited.body.id);
  assert.ok(inviteeRow);
  assert.equal(inviteeRow.link_pending, true);
  assert.equal(inviteeRow.link_delivered, false);

  // Copy link replaces the undelivered token with an unemailed one (link_delivered=null).
  const copied = await f.admin('post', `/users/${invited.body.id}/link`, { deliver: false });
  assert.equal(copied.status, 200, copied.text);
  const afterCopy = (
    (await f.admin('get', '/users')).body as Array<{
      id: number;
      link_pending: boolean;
      link_delivered: boolean | null;
    }>
  ).find((u) => u.id === invited.body.id);
  assert.equal(afterCopy?.link_pending, true);
  assert.equal(afterCopy?.link_delivered, null);

  // Public signup and forgot keep the exact same 202 body even when delivery fails.
  const guest = request.agent(f.app);
  const signup = await guest
    .post('/api/auth/signup')
    .set('Host', 'team.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Self Signup', email: 'self-fail@zengineering.in' });
  assert.equal(signup.status, 202, signup.text);
  assert.deepEqual(signup.body, { ok: true });

  const forgot = await guest
    .post('/api/auth/forgot')
    .set('Host', 'team.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({ email: 'active@zengineering.in' });
  assert.equal(forgot.status, 202, forgot.text);
  assert.deepEqual(forgot.body, { ok: true });

  await settle();

  const usersAfterPublic = (await f.admin('get', '/users')).body as Array<{
    email: string | null;
    link_pending: boolean;
    link_delivered: boolean | null;
  }>;
  const selfRow = usersAfterPublic.find((u) => u.email === 'self-fail@zengineering.in');
  assert.ok(selfRow);
  assert.equal(selfRow.link_pending, true);
  assert.equal(selfRow.link_delivered, false);

  const forgotRow = usersAfterPublic.find((u) => u.email === 'active@zengineering.in');
  assert.ok(forgotRow);
  assert.equal(forgotRow.link_pending, true);
  assert.equal(forgotRow.link_delivered, false);
});

test('bulk assign sends one summary notification per assignee and skips self-assignment', async () => {
  const f = await ownershipFixture();
  const base = `/projects/${f.projectId}/leads`;
  const id1 = (await f.admin('post', base, { name: 'Bulk One' })).body.id as number;
  const id2 = (await f.admin('post', base, { name: 'Bulk Two' })).body.id as number;
  const id3 = (await f.admin('post', base, { name: 'Bulk Three' })).body.id as number;

  const bulk = await f.admin('post', `${base}/assign`, {
    ids: [id1, id2, id3],
    account_id: f.member1Id,
  });
  assert.equal(bulk.status, 200, bulk.text);
  assert.equal(bulk.body.assigned, 3);

  const notes = f.db
    .prepare("SELECT lead_id, kind, title FROM notifications WHERE account_id=? AND kind='assignment'")
    .all(f.member1Id) as Array<{ lead_id: number; kind: string; title: string }>;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, 'Team QA assigned you 3 leads in Ownership Project.');

  // Assigning leads to oneself produces no notification.
  const adminId = (
    f.db.prepare("SELECT id FROM accounts WHERE username='team-qa'").get() as { id: number }
  ).id;
  const selfBulk = await f.admin('post', `${base}/assign`, {
    ids: [id1, id2],
    account_id: adminId,
  });
  assert.equal(selfBulk.status, 200, selfBulk.text);
  const selfNotes = f.db
    .prepare("SELECT id FROM notifications WHERE account_id=? AND kind='assignment'")
    .all(adminId);
  assert.equal(selfNotes.length, 0);
});

test('unreachable project answers 404 on every assignment and no-person-yet route', async () => {
  const f = await ownershipFixture();
  // Create a second project that member1 cannot reach, with a lead in it.
  const secretProject = await f.admin('post', '/projects', { name: 'Secret Project' });
  assert.equal(secretProject.status, 201, secretProject.text);
  const pid = secretProject.body.id as number;
  const leadRes = await f.admin('post', `/projects/${pid}/leads`, { name: 'Hidden Co' });
  assert.equal(leadRes.status, 201, leadRes.text);
  const leadId = leadRes.body.id as number;

  assert.equal((await f.member1('get', `/projects/${pid}/no-person-yet`)).status, 404);
  assert.equal((await f.member1('get', `/projects/${pid}/assignees`)).status, 404);
  assert.equal(
    (
      await f.member1('put', `/projects/${pid}/leads/${leadId}/assignment`, {
        account_id: f.member1Id,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await f.member1('post', `/projects/${pid}/leads/assign`, {
        ids: [leadId],
        account_id: f.member1Id,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await f.member1('post', `/projects/${pid}/leads/assign`, {
        ids: [leadId],
        mode: 'even',
      })
    ).status,
    404,
  );
});

test('project lead brand route answers 404 for a project the caller cannot reach', async () => {
  const f = await systemEmailFixture();
  const project = (await f.admin('post', '/projects', { name: 'Hidden Brand Project' })).body as {
    id: number;
  };
  const lead = (
    await f.admin('post', `/projects/${project.id}/leads`, { name: 'Hidden Co' })
  ).body as { id: number };
  const brands = (await f.admin('get', '/brands')).body as Array<{ id: number }>;
  assert.ok(brands.length >= 1);

  // Researcher is NOT a member of this project -> 404 (membership cannot be probed).
  const res = await f.researcher('put', `/projects/${project.id}/leads/${lead.id}/brand`, {
    brand_id: brands[0].id,
  });
  assert.equal(res.status, 404, res.text);
});

test('handoff access: GET handoff is 200 for Sales member, POST handoff & GET sales-people are 403 for Sales, all three are 404 outside the project', async () => {
  const f = await systemEmailFixture();
  const openProject = (await f.admin('post', '/projects', { name: 'Handoff Open Project' })).body as {
    id: number;
  };
  const hiddenProject = (await f.admin('post', '/projects', { name: 'Handoff Hidden Project' }))
    .body as { id: number };
  const openLead = (
    await f.admin('post', `/projects/${openProject.id}/leads`, { name: 'Open Co' })
  ).body as { id: number };
  const hiddenLead = (
    await f.admin('post', `/projects/${hiddenProject.id}/leads`, { name: 'Hidden Co' })
  ).body as { id: number };

  const salesCreated = await f.admin('post', '/users', {
    name: 'Team Sales',
    username: 'team-sales-handoff',
    password: 'Disposable-sales-handoff-2026',
    role: 'sales',
  });
  assert.equal(salesCreated.status, 201, salesCreated.text);
  assert.equal(
    (
      await f.admin('put', `/users/${salesCreated.body.id}/projects`, {
        project_ids: [openProject.id],
      })
    ).status,
    200,
  );

  const salesAgent = request.agent(f.app);
  const login = await salesAgent
    .post('/api/auth/login')
    .set('Host', 'team.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'team-sales-handoff', password: 'Disposable-sales-handoff-2026' });
  assert.equal(login.status, 200, login.text);
  const sales = (method: 'get' | 'post', url: string, body?: object) => {
    const r = salesAgent[method]('/api' + url)
      .set('Host', 'team.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', login.body.csrf_token);
    return body === undefined ? r : r.send(body);
  };

  // Sales member of openProject: GET handoff -> 200 (allowlisted), POST handoff & GET sales-people -> 403.
  const gotNull = await sales('get', `/projects/${openProject.id}/leads/${openLead.id}/handoff`);
  assert.equal(gotNull.status, 200, gotNull.text);
  assert.equal(gotNull.body, null);

  assert.equal(
    (
      await sales('post', `/projects/${openProject.id}/leads/${openLead.id}/handoff`, {
        note: 'Sales cannot give.',
        from_stage: 'NEW',
        from: null,
        to: null,
      })
    ).status,
    403,
  );
  assert.equal((await sales('get', `/projects/${openProject.id}/sales-people`)).status, 403);

  // Outside the project: Sales gets 404 on allowlisted GET handoff (and 403 on unlisted POST/sales-people);
  // an unassigned BDA gets 404 on all three so project membership cannot be probed.
  assert.equal(
    (await sales('get', `/projects/${hiddenProject.id}/leads/${hiddenLead.id}/handoff`)).status,
    404,
  );
  assert.equal(
    (
      await sales('post', `/projects/${hiddenProject.id}/leads/${hiddenLead.id}/handoff`, {
        note: 'Hidden.',
        from_stage: 'NEW',
        from: null,
        to: null,
      })
    ).status,
    403,
  );
  assert.equal((await sales('get', `/projects/${hiddenProject.id}/sales-people`)).status, 403);

  assert.equal(
    (await f.researcher('get', `/projects/${hiddenProject.id}/leads/${hiddenLead.id}/handoff`))
      .status,
    404,
  );
  assert.equal(
    (
      await f.researcher('post', `/projects/${hiddenProject.id}/leads/${hiddenLead.id}/handoff`, {
        note: 'Hidden.',
        from_stage: 'NEW',
        from: null,
        to: null,
      })
    ).status,
    404,
  );
  assert.equal((await f.researcher('get', `/projects/${hiddenProject.id}/sales-people`)).status, 404);
});

test('check-decision, qualify-many, not-a-fit and reopen answer 404 for a project the caller cannot reach', async () => {
  const f = await systemEmailFixture();
  const project = (await f.admin('post', '/projects', { name: 'Hidden Check Project' })).body as {
    id: number;
  };
  const lead = (
    await f.admin('post', `/projects/${project.id}/leads`, { name: 'Hidden Check Co' })
  ).body as { id: number };

  assert.equal(
    (
      await f.researcher('post', `/projects/${project.id}/leads/${lead.id}/check-decision`, {
        decision: 'NOT_A_FIT',
        from_stage: 'NEW',
        reason: 'Too small',
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await f.researcher('post', `/projects/${project.id}/leads/qualify-many`, {
        ids: [lead.id],
      })
    ).status,
    404,
  );
  assert.equal((await f.researcher('get', `/projects/${project.id}/not-a-fit?days=7`)).status, 404);
  assert.equal(
    (
      await f.researcher('post', `/projects/${project.id}/leads/${lead.id}/reopen`, {
        from_stage: 'NOT_A_FIT',
      })
    ).status,
    404,
  );
});
