import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { chromeExtensionId } from '../shared/extension-capture';

const host = 'workspace.example.com';
const origin = 'https://' + host;
const cfg = { provider: 'google', client_id: 'demo-client', client_secret: 'fake-secret' };
const slack = { bot_token: 'fake-bot', signing_secret: 'fake-signing' };
const start = Date.parse('2026-12-14T05:00:00Z');
async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'imt-c5-'));
  let now = start;
  const requests: { url: string; method: string; body: string; headers: Record<string, string> }[] =
    [];
  const mock = { email: 'sales@example.com', revoked: false, fail: false };
  const options: Parameters<typeof createApp>[0] = {
    dataDir: dir,
    origin,
    runJobs: false,
    clock: () => now,
    integrationRequest: async (url, options) => {
      const method = options.method;
      requests.push({ url, method, body: options.body ?? '', headers: options.headers });
      assert.equal(options.followRedirects, false);
      const response = (data: object, status = 200) => ({
        status,
        text: JSON.stringify(data),
        url,
        contentType: 'application/json',
      });
      if (url.endsWith('/token')) {
        if (mock.revoked) return response({ error: 'invalid_grant' }, 400);
        return response({
          access_token: 'private-access',
          refresh_token: 'private-refresh',
          expires_in: 180,
        });
      }
      if (url.includes('/events'))
        return mock.fail ? response({}, 503) : response({ id: 'event-id', items: [] });
      if (url.endsWith('users.info'))
        return response({ ok: true, user: { id: 'U123', profile: { email: mock.email } } });
      if (url.endsWith('users.lookupByEmail')) return response({ ok: true, user: { id: 'U123' } });
      if (url.endsWith('conversations.open'))
        return response({ ok: true, channel: { id: 'D123' } });
      if (url.endsWith('chat.postMessage')) return response({ ok: true });
      throw Error('Unexpected request');
    },
  };
  const instance = createApp(options);
  const { app, db } = instance;
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const password = 'Disposable-fixture-pass-2026';
  async function session(username: string, setup = false) {
    const agent = request.agent(app);
    const login = await agent
      .post('/api/auth/' + (setup ? 'setup' : 'login'))
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .send({ username, password, ...(setup ? { name: 'Manager' } : {}) })
      .expect(setup ? 201 : 200);
    return (method: 'get' | 'put' | 'post' | 'delete', url: string, body?: object) => {
      const req = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', login.body.csrf_token);
      return body ? req.send(body) : req;
    };
  }
  const admin = await session('manager', true);
  const project = (await admin('post', '/projects', { name: 'West' }).expect(201)).body.id;
  const base = '/projects/' + project;
  async function user(role: string) {
    const id = (
      await admin('post', '/users', {
        name: role + ' Person',
        username: role,
        password,
        role,
      }).expect(201)
    ).body.id;
    await admin('put', '/users/' + id + '/projects', { project_ids: [project] }).expect(200);
    db.prepare('UPDATE accounts SET email=? WHERE id=?').run(role + '@example.com', id);
    return { id, req: await session(role) };
  }
  const sales = await user('sales'),
    bda = await user('researcher');
  const company = {
    name: 'Helios Robotics',
    website: 'https://www.helios.example.com/products',
    contact_email: 'hidden@example.com',
    contact_name: 'Private Contact',
    contact_phone: '+971509998877',
    notes: 'Private note',
  };
  const lead = (await admin('post', base + '/leads', company).expect(201)).body.id;
  const path = base + '/leads/' + lead;
  const stamp = new Date(now).toISOString();
  db.prepare(
    "UPDATE leads SET assigned_to=?,assigned_at=?,status='QUALIFIED',score=90 WHERE project_id=? AND id=?",
  ).run(bda.id, stamp, project, lead);
  db.prepare(
    "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','REPLIED',1,'Manager',?,'person','')",
  ).run(project, lead, stamp);
  await bda
    .req('post', path + '/handoff', {
      note: 'Private note',
      from_stage: 'REPLIED',
      from: null,
      to: sales.id,
    })
    .expect(201);
  async function book(minutes = 10) {
    return (
      await sales
        .req('post', path + '/sales/calls', {
          scheduled_at: new Date(now + minutes * 60000).toISOString(),
          channel: 'VIDEO',
        })
        .expect(201)
    ).body.open_call.id;
  }
  const archive = () =>
    db.prepare('UPDATE projects SET archived_at=? WHERE id=?').run(stamp, project);
  const cal = '/account/calendar';
  async function connect(provider = 'google') {
    const saved = await admin('put', '/settings/calendar', { ...cfg, provider }).expect(200);
    assert.doesNotMatch(saved.text, /fake-secret|demo-client/);
    const auth = await sales.req('post', cal + '/connect').expect(200);
    const params = new URL(auth.body.url).searchParams;
    assert.equal(params.get('code_challenge_method'), 'S256');
    const data = { state: params.get('state'), code: 'demo' };
    await admin('post', cal + '/callback', data).expect(400);
    await sales.req('post', cal + '/callback', data).expect(200);
    await sales.req('post', cal + '/callback', data).expect(400);
    const verifier = new URLSearchParams(requests[0].body).get('code_verifier')!;
    assert.equal(
      createHash('sha256').update(verifier).digest('base64url'),
      params.get('code_challenge'),
    );
    assert.doesNotMatch(
      JSON.stringify(db.prepare('SELECT * FROM calendar_connections').all()),
      /private-access|private-refresh/,
    );
  }
  return {
    ...instance,
    options,
    project,
    lead,
    admin,
    base,
    path,
    company,
    sales,
    bda,
    book,
    archive,
    connect,
    mock,
    requests,
    advance: (ms: number) => (now += ms),
  };
}

test('Calendar connects once per session with PKCE, refreshes, moves one ICS event and cancels it', async (t) => {
  const f = await fixture(t);
  await f.connect();
  const id = await f.book();
  assert.equal(f.requests.length, 1);
  const ics = await f.sales.req('get', f.base + '/sales/calls/' + id + '/invite.ics').expect(200);
  f.advance(181000);
  await f.integrations.calendar.tick();
  assert.match(f.requests[1].body, /grant_type=refresh_token/);
  const creation = f.requests.find((r) => r.url.endsWith('/events') && r.method === 'POST')!;
  assert.ok(ics.text.includes('UID:' + JSON.parse(creation.body).iCalUID + '\r\n'));
  assert.match(creation.body, /Helios Robotics/);
  assert.doesNotMatch(creation.body, /Private|hidden|97150/);
  const moved = await f.book(25);
  await f.integrations.calendar.tick();
  assert.equal(f.requests.at(-1)?.method, 'PATCH');
  assert.ok(f.requests.at(-1)?.url.endsWith('/events/event-id'));
  f.db
    .prepare("UPDATE sales_calls SET status='CANCELLED' WHERE project_id=? AND id=?")
    .run(f.project, moved);
  await f.integrations.calendar.tick();
  assert.equal(f.requests.at(-1)?.method, 'DELETE');
  await f.sales.req('delete', '/account/calendar').expect(200);
  assert.equal(f.db.prepare('SELECT * FROM calendar_connections').get(), undefined);
});

test('Microsoft uses the stable transaction ID, backs off and reports the failed call after a day', async (t) => {
  const f = await fixture(t);
  await f.connect('microsoft');
  const id = await f.book();
  f.mock.fail = true;
  await f.integrations.calendar.tick();
  assert.match(f.requests.at(-1)!.body, /transactionId.*sales-call-/);
  const count = f.requests.length;
  await f.integrations.calendar.tick();
  assert.equal(f.requests.length, count);
  f.advance(86400001);
  await f.integrations.calendar.tick();
  const result = await f.sales.req('get', '/account/calendar').expect(200);
  assert.equal(result.body.failures[0].call_id, id);
  assert.match(result.text, /Calendar not updated/);
  assert.match((await f.sales.req('get', '/notifications')).text, /Calendar not updated/);
});
test('A failed booking survives restart, and moving it during backoff coalesces to the latest slot', async (t) => {
  const f = await fixture(t);
  await f.connect('microsoft');
  await f.book(10);
  f.mock.fail = true;
  await f.integrations.calendar.tick();
  const first = JSON.parse(f.requests.at(-1)!.body);
  await f.book(40);
  f.mock.fail = false;
  const restarted = createApp(f.options);
  try {
    await restarted.integrations.calendar.tick();
    const next = JSON.parse(f.requests.at(-1)!.body);
    assert.equal(first.transactionId, next.transactionId);
    assert.notEqual(first.start.dateTime, next.start.dateTime);
    const before = f.requests.length;
    await f.integrations.calendar.tick();
    assert.equal(f.requests.length, before);
  } finally {
    restarted.db.close();
  }
});
test('Calendar blocks View as, handles revocation and skips archived work', async (t) => {
  const f = await fixture(t);
  await f.sales.req('put', '/settings/calendar', cfg).expect(403);
  await f.connect();
  await f.admin('post', '/admin/view-as', { account_id: f.sales.id }).expect(200);
  await f.admin('post', '/account/calendar/connect').expect(403);
  await f.admin('delete', '/account/calendar').expect(403);
  await f.book();
  f.advance(181000);
  f.mock.revoked = true;
  await f.integrations.calendar.tick();
  assert.equal((await f.sales.req('get', '/account/calendar')).body.connected, false);
  f.archive();
  f.advance(900000);
  const count = f.requests.length;
  await f.integrations.calendar.tick();
  assert.equal(f.requests.length, count);
});

test('Slack rejects stale or unsigned requests, resolves active users and respects role, project and archive', async (t) => {
  const f = await fixture(t);
  assert.deepEqual((await f.sales.req('get', '/account/slack')).body, { saved: false });
  await f.sales.req('put', '/settings/slack', slack).expect(403);
  const saved = await f.admin('put', '/settings/slack', slack).expect(200);
  assert.doesNotMatch(saved.text, /fake-/);
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM slack_config').all()), /fake-/);
  function command(offset = 0, key = slack.signing_secret) {
    const body = 'command=%2Fimt&user_id=U123&text=Helios+Robotics';
    const ts = String(start / 1000 + offset);
    const sig = createHmac('sha256', key)
      .update('v0:' + ts + ':' + body)
      .digest('hex');
    return request(f.app)
      .post('/slack/command')
      .set('Host', host)
      .type('form')
      .set('X-Slack-Request-Timestamp', ts)
      .set('X-Slack-Signature', 'v0=' + sig)
      .send(body);
  }
  await command(0, 'bad').expect(401);
  await command(-301).expect(401);
  assert.equal(f.requests.length, 0);
  f.mock.email = 'unknown@example.com';
  const empty = (await command().expect(200)).body;
  assert.equal(empty.response_type, 'ephemeral');
  assert.doesNotMatch(empty.text, /Helios|projects/);
  f.mock.email = 'sales@example.com';
  const result = (await command()).body;
  assert.match(result.text, /Schedule call/);
  assert.match(result.text, /sales Person/);
  assert.doesNotMatch(result.text, /hidden|Private|97150/);
  f.mock.email = 'researcher@example.com';
  assert.doesNotMatch((await command()).body.text, /Schedule call/);
  const other = (await f.admin('post', '/projects', { name: 'Second' })).body.id;
  await f.admin('post', '/projects/' + other + '/leads', f.company).expect(201);
  await f
    .admin('put', '/users/' + f.bda.id + '/projects', { project_ids: [f.project, other] })
    .expect(200);
  assert.deepEqual((await command()).body, empty);
  f.db.prepare('DELETE FROM project_members WHERE account_id=?').run(f.bda.id);
  assert.deepEqual((await command()).body, empty);
  f.mock.email = 'sales@example.com';
  f.archive();
  assert.deepEqual((await command()).body, empty);
});
test('Only new personal bell deliveries produce a single direct Slack message', async (t) => {
  const f = await fixture(t);
  await f.admin('put', '/settings/slack', slack).expect(200);
  await f.sales.req('put', '/account/slack', { enabled: true }).expect(200);
  await f.book();
  await Promise.all([f.integrations.slack.tick(), f.integrations.slack.tick()]);
  await f.reminders.tick();
  await f.integrations.slack.tick();
  const dms = f.requests.filter((r) => r.url.endsWith('chat.postMessage'));
  assert.equal(dms.length, 1);
  assert.match(dms[0].body, /D123/);
  assert.match(dms[0].body, /projects/);
  assert.doesNotMatch(dms[0].body, /Helios|hidden|Private|97150/);
});
test('Archived projects never deliver a pending event or Slack alert, even with valid connections', async (t) => {
  const f = await fixture(t);
  await f.connect();
  await f.admin('put', '/settings/slack', slack).expect(200);
  await f.sales.req('put', '/account/slack', { enabled: true }).expect(200);
  await f.book();
  f.archive();
  await f.integrations.calendar.tick();
  await f.integrations.slack.tick();
  assert.equal(f.requests.length, 1);
});
test('Extension pairs once, matches host boundaries, limits per token, hides other projects and honours revoke', async (t) => {
  const f = await fixture(t);
  const other = (await f.admin('post', '/projects', { name: 'Other' })).body.id;
  await f
    .admin('post', '/projects/' + other + '/leads', { ...f.company, name: 'Hidden company' })
    .expect(201);
  const setup = await f.sales.req('post', '/account/extension/status').expect(200);
  const ext = (path: string) =>
    request(f.app)
      .post('/extension/' + path)
      .set('Host', host)
      .set('Origin', 'chrome-extension://' + chromeExtensionId);
  const { token } = (await ext('pair').send(setup.body).expect(200)).body;
  await ext('pair').send(setup.body).expect(401);
  const lookup = (website = 'https://www.helios.example.com/test') =>
    ext('status')
      .set('Authorization', 'Bearer ' + token)
      .send({ website });
  for (const url of [
    'https://helios.example.com',
    'https://www.helios.example.com/test',
    'https://jobs.helios.example.com/a',
  ]) {
    const res = await lookup(url).expect(200);
    assert.equal(res.body.rows.length, 1);
    assert.match(res.text, /Helios Robotics/);
    assert.doesNotMatch(res.text, /Hidden company|Private|hidden@|97150/);
  }
  assert.deepEqual((await lookup('https://nothelios.example.com')).body.rows, []);
  for (let i = 4; i < 30; i++) await lookup().expect(200);
  await lookup().expect(429);
  f.advance(60001);
  await lookup().expect(200);
  await f.sales.req('delete', '/account/extension/status').expect(200);
  await lookup().expect(401);
  const again = await f.sales.req('post', '/account/extension/status').expect(200);
  await request(f.app)
    .post('/extension/pair')
    .set('Host', host)
    .set('Origin', 'https://foreign.example.com')
    .send(again.body)
    .expect(403);
  const paired = await ext('pair').send(again.body).expect(200);
  await f.sales.req('post', '/auth/logout').expect(200);
  await ext('status')
    .set('Authorization', 'Bearer ' + paired.body.token)
    .send({ website: f.company.website })
    .expect(401);
});
