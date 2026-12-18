import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { IntegrationRequest } from '../server/calendar-sync';
import { installCalendarSchema } from '../server/calendar-sync-schema';
import { installSlackSchema } from '../server/slack-schema';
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
  const mock: {
    email: string;
    revoked: boolean;
    fail: boolean;
    handler?: IntegrationRequest;
  } = { email: 'sales@example.com', revoked: false, fail: false };
  const options: Parameters<typeof createApp>[0] = {
    dataDir: dir,
    origin,
    runJobs: false,
    clock: () => now,
    integrationRequest: async (url, options) => {
      const method = options.method;
      requests.push({ url, method, body: options.body ?? '', headers: options.headers });
      assert.equal(options.followRedirects, false);
      if (mock.handler) return mock.handler(url, options);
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
  async function addLead(name: string, website: string) {
    const id = (
      await admin('post', base + '/leads', { ...company, name, website }).expect(201)
    ).body.id;
    const leadPath = base + '/leads/' + id;
    db.prepare(
      "UPDATE leads SET assigned_to=?,assigned_at=?,status='QUALIFIED',score=90 WHERE project_id=? AND id=?",
    ).run(bda.id, stamp, project, id);
    db.prepare(
      "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','REPLIED',1,'Manager',?,'person','')",
    ).run(project, id, stamp);
    await bda
      .req('post', leadPath + '/handoff', {
        note: 'Private note',
        from_stage: 'REPLIED',
        from: null,
        to: sales.id,
      })
      .expect(201);
    return { id, path: leadPath };
  }
  async function book(minutes = 10, leadPath = path) {
    const current = await sales.req('get', leadPath + '/sales').expect(200);
    return (
      await sales
        .req('post', leadPath + '/sales/calls', {
          replaces_call_id: current.body.open_call?.id,
          scheduled_at: new Date(now + minutes * 60000).toISOString(),
          channel: 'VIDEO',
        })
        .expect(201)
    ).body.open_call.id;
  }
  const archive = () =>
    db.prepare('UPDATE projects SET archived_at=? WHERE id=?').run(stamp, project);
  const cal = '/account/calendar';
  async function reconnect() {
    const auth = await sales.req('post', cal + '/connect').expect(200);
    const params = new URL(auth.body.url).searchParams;
    await sales
      .req('post', cal + '/callback', { state: params.get('state'), code: 'demo-reconnect' })
      .expect(200);
  }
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
    const verifier = new URLSearchParams(requests.at(-1)!.body).get('code_verifier')!;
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
    addLead,
    book,
    archive,
    connect,
    reconnect,
    mock,
    requests,
    advance: (ms: number) => (now += ms),
  };
}

test('Calendar connects once per session with PKCE, refreshes, moves one ICS event and cancels it', async (t) => {
  const f = await fixture(t);
  // A normal menu visit has no return parameters. A cancelled connection still needs a notice.
  await request(f.app)
    .get('/calendar/return?error=access_denied')
    .set('Host', host)
    .expect(302)
    .expect('Location', '/#settings?section=calendar&cancelled=1');
  await request(f.app)
    .get('/calendar/return?code=demo&state=test')
    .set('Host', host)
    .expect(302)
    .expect('Location', '/#settings?section=calendar&code=demo&state=test');
  await f.connect();
  const id = await f.book();
  assert.equal(f.requests.length, 1);
  const ics = await f.sales.req('get', f.base + '/sales/calls/' + id + '/invite.ics').expect(200);
  f.advance(181000);
  await f.integrations.calendar.tick();
  assert.match(f.requests[1].body, /grant_type=refresh_token/);
  const creation = f.requests.find((r) => r.url.endsWith('/events/import') && r.method === 'POST')!;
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

// --- Regression tests for W4-A2 review findings ---

test('Finding 1: calendar reconnect upserts connection without wiping outbox and resets due on pending rows', async (t) => {
  const f = await fixture(t);
  await f.connect('microsoft');
  const lead2 = await f.addLead('Boreal Systems', 'https://boreal.example.com');

  // Call 1 syncs normally and records event_id
  const call1 = await f.book(10);
  await f.integrations.calendar.tick();
  const syncedBefore = f.db
    .prepare('SELECT event_id, due FROM calendar_outbox WHERE project_id=? AND lead_id=?')
    .get(f.project, f.lead) as { event_id: string | null; due: number | null } | undefined;
  assert.equal(syncedBefore?.event_id, 'event-id');
  assert.equal(syncedBefore?.due, null);

  // Call 2 is queued, then token is revoked so tick sets tokens=NULL and backoff due > now
  const call2 = await f.book(20, lead2.path);
  f.advance(181000);
  f.mock.revoked = true;
  await f.integrations.calendar.tick();
  const pendingBefore = f.db
    .prepare('SELECT call_id, due FROM calendar_outbox WHERE project_id=? AND lead_id=?')
    .get(f.project, lead2.id) as { call_id: number; due: number | null } | undefined;
  assert.equal(pendingBefore?.call_id, call2);
  assert.ok(pendingBefore?.due && pendingBefore.due > start + 181000);

  // Reconnect without replacing workspace settings
  f.mock.revoked = false;
  await f.reconnect();

  // Both outbox rows must survive reconnect, and pending Call 2 must have due=0
  const syncedAfter = f.db
    .prepare('SELECT call_id, event_id, due FROM calendar_outbox WHERE project_id=? AND lead_id=?')
    .get(f.project, f.lead) as { call_id: number; event_id: string | null; due: number | null } | undefined;
  assert.equal(syncedAfter?.call_id, call1);
  assert.equal(syncedAfter?.event_id, 'event-id');

  const pendingAfter = f.db
    .prepare('SELECT call_id, due FROM calendar_outbox WHERE project_id=? AND lead_id=?')
    .get(f.project, lead2.id) as { call_id: number; due: number | null } | undefined;
  assert.equal(pendingAfter?.call_id, call2);
  assert.equal(pendingAfter?.due, 0);

  // Immediate tick (without advancing past backoff) syncs Call 2
  await f.integrations.calendar.tick();
  const syncedCall2 = f.db
    .prepare('SELECT event_id, due FROM calendar_outbox WHERE project_id=? AND lead_id=?')
    .get(f.project, lead2.id) as { event_id: string | null; due: number | null } | undefined;
  assert.equal(syncedCall2?.event_id, 'event-id');
  assert.equal(syncedCall2?.due, null);
});

test('Finding 2: Google creates with events.import and iCalUID, looks up with showDeleted=true, treats cancelled as deleted and restores with status confirmed', async (t) => {
  const f = await fixture(t);
  type GoogleEvent = { id: string; iCalUID: string; status: 'confirmed' | 'cancelled'; start?: unknown };
  const store = new Map<string, GoogleEvent>();
  const jsonRes = (url: string, data: object, status = 200) => ({
    status,
    text: JSON.stringify(data),
    url,
    contentType: 'application/json',
  });
  let seq = 0;
  f.mock.handler = async (url, options) => {
    if (url.endsWith('/token')) {
      return jsonRes(url, { access_token: 'tok', refresh_token: 'ref', expires_in: 3600 });
    }
    const parsed = new URL(url);
    if (options.method === 'GET' && parsed.pathname.endsWith('/events')) {
      const uid = parsed.searchParams.get('iCalUID');
      const showDeleted = parsed.searchParams.get('showDeleted') === 'true';
      const items = [...store.values()].filter(
        (ev) => ev.iCalUID === uid && (showDeleted || ev.status !== 'cancelled'),
      );
      return jsonRes(url, { items });
    }
    if (options.method === 'POST' && parsed.pathname.endsWith('/events')) {
      // Simulate real Google events.insert rejecting/ignoring custom iCalUID
      return jsonRes(url, { error: { code: 400, message: 'iCalUID is read-only on insert' } }, 400);
    }
    if (options.method === 'POST' && parsed.pathname.endsWith('/events/import')) {
      const body = JSON.parse(options.body ?? '{}');
      assert.ok(body.iCalUID, 'events.import must include iCalUID');
      const dup = [...store.values()].find((ev) => ev.iCalUID === body.iCalUID);
      if (dup) return jsonRes(url, { error: { code: 409, message: 'Duplicate iCalUID' } }, 409);
      const id = 'g-evt-' + ++seq;
      store.set(id, { id, iCalUID: body.iCalUID, status: body.status ?? 'confirmed', start: body.start });
      return jsonRes(url, { id });
    }
    if (options.method === 'PATCH' && parsed.pathname.includes('/events/')) {
      const id = decodeURIComponent(parsed.pathname.split('/events/')[1]);
      const existing = store.get(id);
      if (!existing) return jsonRes(url, {}, 404);
      const body = JSON.parse(options.body ?? '{}');
      existing.status = body.status ?? existing.status;
      existing.start = body.start ?? existing.start;
      return jsonRes(url, { id: existing.id, status: existing.status });
    }
    if (options.method === 'DELETE' && parsed.pathname.includes('/events/')) {
      const id = decodeURIComponent(parsed.pathname.split('/events/')[1]);
      const existing = store.get(id);
      if (!existing) return jsonRes(url, {}, 404);
      existing.status = 'cancelled';
      return jsonRes(url, {});
    }
    throw Error('Unexpected Google request: ' + options.method + ' ' + url);
  };

  await f.connect('google');
  const call1 = await f.book(10);
  await f.integrations.calendar.tick();

  // 1. Created via POST /events/import with matching iCalUID
  const importReq = f.requests.find((r) => r.method === 'POST' && r.url.endsWith('/events/import'));
  assert.ok(importReq, 'Google creation must call POST /events/import');
  const uid = JSON.parse(importReq.body).iCalUID as string;
  assert.equal(store.get('g-evt-1')?.iCalUID, uid);

  // 2. Cancelled tombstone on Google with NULL event_id + CANCELLED call -> lookup with showDeleted=true, no DELETE needed
  store.get('g-evt-1')!.status = 'cancelled';
  f.db
    .prepare('UPDATE calendar_outbox SET event_id=NULL, due=0 WHERE project_id=? AND lead_id=?')
    .run(f.project, f.lead);
  f.db
    .prepare("UPDATE sales_calls SET status='CANCELLED' WHERE project_id=? AND id=?")
    .run(f.project, call1);
  const beforeCancelReqs = f.requests.length;
  await f.integrations.calendar.tick();
  const cancelReqs = f.requests.slice(beforeCancelReqs);
  const lookupReq = cancelReqs.find((r) => r.method === 'GET' && r.url.includes('iCalUID='));
  assert.ok(lookupReq?.url.includes('showDeleted=true'), 'lookup must pass showDeleted=true');
  assert.equal(
    cancelReqs.filter((r) => r.method === 'DELETE').length,
    0,
    'already-cancelled Google event must be treated as deleted without sending DELETE',
  );

  // 3. Re-scheduling / restoring same UID while Google holds a cancelled tombstone -> PATCH with status: confirmed
  f.db
    .prepare("UPDATE sales_calls SET status='SCHEDULED' WHERE project_id=? AND id=?")
    .run(f.project, call1);
  f.db
    .prepare('UPDATE calendar_outbox SET event_id=NULL, due=0 WHERE project_id=? AND lead_id=?')
    .run(f.project, f.lead);
  const beforeRestoreReqs = f.requests.length;
  await f.integrations.calendar.tick();
  const restoreReqs = f.requests.slice(beforeRestoreReqs);
  const patchReq = restoreReqs.find((r) => r.method === 'PATCH' && r.url.endsWith('/events/g-evt-1'));
  assert.ok(patchReq, 'cancelled tombstone must be restored via PATCH instead of failing import with 409');
  assert.equal(JSON.parse(patchReq.body).status, 'confirmed');
  assert.equal(store.get('g-evt-1')?.status, 'confirmed');
});

test('Finding 4: moving a synced call while tokens are NULL keeps outbox on moved call and patches on reconnect', async (t) => {
  const f = await fixture(t);
  // Schema installer must remain safe to run twice
  installCalendarSchema(f.db);
  installCalendarSchema(f.db);

  await f.connect('google');
  const call1 = await f.book(10);
  await f.integrations.calendar.tick();

  // Simulate revoked tokens (tokens=NULL) while keeping calendar_connections row
  f.db.prepare('UPDATE calendar_connections SET tokens=NULL WHERE account_id=?').run(f.sales.id);

  // Move the call while revoked
  const call2 = await f.book(45);
  assert.notEqual(call2, call1);

  const outbox = f.db
    .prepare('SELECT call_id, event_id, due FROM calendar_outbox WHERE project_id=? AND lead_id=?')
    .get(f.project, f.lead) as { call_id: number; event_id: string | null; due: number | null };
  assert.equal(outbox.call_id, call2, 'outbox must advance to the moved SCHEDULED call even when tokens are NULL');
  assert.equal(outbox.event_id, 'event-id');

  // Reconnect and tick -> must PATCH existing event, NOT DELETE it
  await f.reconnect();
  const beforeTick = f.requests.length;
  await f.integrations.calendar.tick();
  const afterTick = f.requests.slice(beforeTick);
  assert.equal(afterTick.filter((r) => r.method === 'DELETE').length, 0);
  assert.equal(afterTick.filter((r) => r.method === 'PATCH').length, 1);
});

test('Finding 5: Microsoft stores UID in singleValueExtendedProperties and recovers ID after POST timeout before patch or delete', async (t) => {
  const f = await fixture(t);
  type MsEvent = {
    id: string;
    transactionId: string;
    start: unknown;
    singleValueExtendedProperties?: Array<{ id: string; value: string }>;
  };
  const store = new Map<string, MsEvent>();
  const jsonRes = (url: string, data: object, status = 200) => ({
    status,
    text: JSON.stringify(data),
    url,
    contentType: 'application/json',
  });
  let seq = 0;
  let timeoutNextPost = false;

  f.mock.handler = async (url, options) => {
    if (url.endsWith('/token')) {
      return jsonRes(url, { access_token: 'tok', refresh_token: 'ref', expires_in: 3600 });
    }
    const parsed = new URL(url);
    if (options.method === 'POST' && parsed.pathname.endsWith('/events')) {
      const body = JSON.parse(options.body ?? '{}');
      const existingByTx = [...store.values()].find((ev) => ev.transactionId === body.transactionId);
      if (existingByTx) {
        // Real MS Graph returns the previously created event unchanged (or duplicate error)
        return jsonRes(url, { id: existingByTx.id });
      }
      const id = 'ms-evt-' + ++seq;
      store.set(id, {
        id,
        transactionId: body.transactionId,
        start: body.start,
        singleValueExtendedProperties: body.singleValueExtendedProperties,
      });
      if (timeoutNextPost) {
        timeoutNextPost = false;
        throw new Error('ETIMEDOUT after Graph created event');
      }
      return jsonRes(url, { id });
    }
    if (options.method === 'GET' && parsed.pathname.endsWith('/events')) {
      const filter = parsed.searchParams.get('$filter') ?? '';
      const match = /ep\/id eq '([^']+)' and ep\/value eq '([^']+)'/.exec(filter);
      const value = match
        ? [...store.values()].filter((ev) =>
            ev.singleValueExtendedProperties?.some(
              (ep) => ep.id === match[1] && ep.value === match[2],
            ),
          )
        : [];
      return jsonRes(url, { value: value.map((ev) => ({ id: ev.id })) });
    }
    if (options.method === 'PATCH' && parsed.pathname.includes('/events/')) {
      const id = decodeURIComponent(parsed.pathname.split('/events/')[1]);
      const existing = store.get(id);
      if (!existing) return jsonRes(url, {}, 404);
      const body = JSON.parse(options.body ?? '{}');
      existing.start = body.start ?? existing.start;
      return jsonRes(url, { id });
    }
    if (options.method === 'DELETE' && parsed.pathname.includes('/events/')) {
      const id = decodeURIComponent(parsed.pathname.split('/events/')[1]);
      store.delete(id);
      return jsonRes(url, {});
    }
    throw Error('Unexpected MS request: ' + options.method + ' ' + url);
  };

  await f.connect('microsoft');

  // Case A: POST times out after creating ms-evt-1, user moves call -> must recover via extended property and PATCH
  await f.book(10);
  timeoutNextPost = true;
  await f.integrations.calendar.tick();
  assert.equal(store.size, 1);
  const created = store.get('ms-evt-1')!;
  assert.ok(
    created.singleValueExtendedProperties?.some((ep) => ep.value.startsWith('sales-call-')),
    'Microsoft create must persist stable UID in singleValueExtendedProperties',
  );
  const initialStart = JSON.stringify(created.start);

  await f.book(40);
  const beforeMoveTick = f.requests.length;
  await f.integrations.calendar.tick();
  const moveReqs = f.requests.slice(beforeMoveTick);
  assert.ok(
    moveReqs.some((r) => r.method === 'GET' && r.url.includes('singleValueExtendedProperties')),
    'retry after timeout must recover ID by singleValueExtendedProperties',
  );
  assert.ok(
    moveReqs.some((r) => r.method === 'PATCH' && r.url.endsWith('/events/ms-evt-1')),
    'move after timeout must PATCH the recovered event instead of resending POST',
  );
  assert.notEqual(JSON.stringify(store.get('ms-evt-1')!.start), initialStart);

  // Case B: POST times out after creating ms-evt-2, user cancels call -> must recover ID and DELETE
  const lead2 = await f.addLead('Orbit Dynamics', 'https://orbit.example.com');
  const call3 = await f.book(15, lead2.path);
  timeoutNextPost = true;
  await f.integrations.calendar.tick();
  assert.ok(store.has('ms-evt-2'));

  f.db
    .prepare("UPDATE sales_calls SET status='CANCELLED' WHERE project_id=? AND id=?")
    .run(f.project, call3);
  const beforeCancelTick = f.requests.length;
  await f.integrations.calendar.tick();
  const cancelReqs = f.requests.slice(beforeCancelTick);
  assert.ok(
    cancelReqs.some((r) => r.method === 'DELETE' && r.url.endsWith('/events/ms-evt-2')),
    'cancel after timeout must recover ID and DELETE the orphaned Outlook event',
  );
  assert.equal(store.has('ms-evt-2'), false);
});

test('Finding 6: Slack accepts Enterprise Grid W-prefixed user IDs in /imt command and DM alerts', async (t) => {
  const f = await fixture(t);
  const gridUserId = 'W012A3CDE';
  const jsonRes = (url: string, data: object, status = 200) => ({
    status,
    text: JSON.stringify(data),
    url,
    contentType: 'application/json',
  });
  f.mock.handler = async (url) => {
    if (url.endsWith('users.info'))
      return jsonRes(url, { ok: true, user: { id: gridUserId, profile: { email: 'sales@example.com' } } });
    if (url.endsWith('users.lookupByEmail'))
      return jsonRes(url, { ok: true, user: { id: gridUserId } });
    if (url.endsWith('conversations.open'))
      return jsonRes(url, { ok: true, channel: { id: 'D999GRID' } });
    if (url.endsWith('chat.postMessage')) return jsonRes(url, { ok: true });
    throw Error('Unexpected request: ' + url);
  };

  await f.admin('put', '/settings/slack', slack).expect(200);
  await f.sales.req('put', '/account/slack', { enabled: true }).expect(200);

  // 1. Slash command with W-prefixed user_id
  const body = `command=%2Fimt&user_id=${gridUserId}&text=Helios+Robotics`;
  const ts = String(start / 1000);
  const sig = createHmac('sha256', slack.signing_secret)
    .update('v0:' + ts + ':' + body)
    .digest('hex');
  const slashRes = await request(f.app)
    .post('/slack/command')
    .set('Host', host)
    .type('form')
    .set('X-Slack-Request-Timestamp', ts)
    .set('X-Slack-Signature', 'v0=' + sig)
    .send(body)
    .expect(200);
  assert.match(slashRes.body.text, /Helios Robotics/);
  assert.match(slashRes.body.text, /Open in IMT/);

  // 2. DM alert resolving to W-prefixed user_id
  await f.book(10);
  await f.integrations.slack.tick();
  const openReq = f.requests.find((r) => r.url.endsWith('conversations.open'));
  assert.ok(openReq?.body.includes('users=' + gridUserId));
  const dms = f.requests.filter((r) => r.url.endsWith('chat.postMessage'));
  assert.equal(dms.length, 1);
  const status = f.db
    .prepare("SELECT slack_status FROM alert_deliveries WHERE recipient_key=? AND event='call_starting'")
    .pluck()
    .get('account:' + f.sales.id);
  assert.equal(status, 'SENT');
});

test('Finding 7: filtered-out PENDING Slack alerts are marked SKIPPED and never fire if project, membership or role is restored', async (t) => {
  const f = await fixture(t);
  // Schema installer must remain safe to run twice
  installSlackSchema(f.db);
  installSlackSchema(f.db);

  await f.admin('put', '/settings/slack', slack).expect(200);
  f.db.prepare('UPDATE accounts SET email=? WHERE id=1').run('manager@example.com');
  await f.admin('put', '/account/slack', { enabled: true }).expect(200);
  await f.sales.req('put', '/account/slack', { enabled: true }).expect(200);

  // Case A: project archived while alert is PENDING, later restored -> must be SKIPPED and stay silent
  await f.book(10);
  f.archive();
  await f.integrations.slack.tick();
  assert.equal(
    f.db
      .prepare("SELECT slack_status FROM alert_deliveries WHERE event='call_starting' AND recipient_key=?")
      .pluck()
      .get('account:' + f.sales.id),
    'SKIPPED',
  );
  f.db.prepare('UPDATE projects SET archived_at=NULL WHERE id=?').run(f.project);
  await f.integrations.slack.tick();
  assert.equal(f.requests.filter((r) => r.url.endsWith('chat.postMessage')).length, 0);

  // Case B: project membership removed while alert is PENDING, later re-added -> must be SKIPPED
  const lead2 = await f.addLead('Member Drop Co', 'https://memberdrop.example.com');
  await f.book(10, lead2.path);
  f.db
    .prepare('DELETE FROM project_members WHERE project_id=? AND account_id=?')
    .run(f.project, f.sales.id);
  await f.integrations.slack.tick();
  const salesPendingAfterDrop = f.db
    .prepare("SELECT COUNT(*) FROM alert_deliveries WHERE recipient_key=? AND slack_status='PENDING'")
    .pluck()
    .get('account:' + f.sales.id);
  assert.equal(salesPendingAfterDrop, 0);
  await f
    .admin('put', '/users/' + f.sales.id + '/projects', { project_ids: [f.project] })
    .expect(200);
  await f.integrations.slack.tick();
  assert.equal(f.requests.filter((r) => r.url.endsWith('chat.postMessage')).length, 0);

  // Case C: Manager demoted while deal_won alert is PENDING, later re-promoted -> must be SKIPPED
  const stamp = new Date(start).toISOString();
  f.db
    .prepare(
      `INSERT INTO deals (project_id, lead_id, outcome, plan, monthly_value, currency, lost_reason, created_by_id, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, 'WON', 'Growth', 1000, 'USD', '', ?, 'sales Person', ?, 'sales Person', ?)`,
    )
    .run(f.project, f.lead, f.sales.id, stamp, stamp);
  await f.reminders.tick();
  f.db.prepare("UPDATE accounts SET role='researcher' WHERE id=1").run();
  await f.integrations.slack.tick();
  assert.equal(
    f.db
      .prepare("SELECT slack_status FROM alert_deliveries WHERE event='deal_won' AND recipient_key='account:1'")
      .pluck()
      .get(),
    'SKIPPED',
  );
  f.db.prepare("UPDATE accounts SET role='admin' WHERE id=1").run();
  await f.integrations.slack.tick();
  assert.equal(f.requests.filter((r) => r.url.endsWith('chat.postMessage')).length, 0);
});

test('Finding 8: Slack retries transient pre-send errors with bounded backoff, caches lookups per tick, and never retries after SENDING', async (t) => {
  const f = await fixture(t);
  const jsonRes = (url: string, data: object, status = 200) => ({
    status,
    text: JSON.stringify(data),
    url,
    contentType: 'application/json',
  });
  let mode: '429-lookup' | '503-open' | 'net-lookup' | 'ok' | '503-post' | 'not-found' = '429-lookup';

  f.mock.handler = async (url) => {
    if (url.endsWith('users.lookupByEmail')) {
      if (mode === '429-lookup') return jsonRes(url, { ok: false, error: 'ratelimited' }, 429);
      if (mode === 'net-lookup') throw new Error('ECONNRESET');
      if (mode === 'not-found') return jsonRes(url, { ok: false, error: 'users_not_found' }, 200);
      return jsonRes(url, { ok: true, user: { id: 'U123' } });
    }
    if (url.endsWith('conversations.open')) {
      if (mode === '503-open') return jsonRes(url, {}, 503);
      return jsonRes(url, { ok: true, channel: { id: 'D123' } });
    }
    if (url.endsWith('chat.postMessage')) {
      if (mode === '503-post') return jsonRes(url, {}, 503);
      return jsonRes(url, { ok: true });
    }
    throw Error('Unexpected Slack request: ' + url);
  };

  await f.admin('put', '/settings/slack', slack).expect(200);
  await f.sales.req('put', '/account/slack', { enabled: true }).expect(200);

  // 1. Transient 429 -> backoff -> 503 -> backoff -> network error -> backoff -> succeeds
  const call1 = await f.book(10);
  const rowStatus = (callId: number) =>
    f.db
      .prepare('SELECT slack_status FROM alert_deliveries WHERE object_key LIKE ? AND recipient_key=?')
      .pluck()
      .get('call:' + callId + ':%', 'account:' + f.sales.id);

  await f.integrations.slack.tick();
  assert.equal(rowStatus(call1), 'PENDING', '429 before SENDING must stay PENDING for retry');

  // Immediate tick during backoff makes no HTTP calls
  const countDuringBackoff = f.requests.length;
  await f.integrations.slack.tick();
  assert.equal(f.requests.length, countDuringBackoff, 'backoff must prevent immediate retry');

  // Advance past backoff, hit 503 on conversations.open -> stays PENDING
  f.advance(60_000);
  mode = '503-open';
  await f.integrations.slack.tick();
  assert.equal(rowStatus(call1), 'PENDING', '503 on conversations.open must stay PENDING');

  // Advance past backoff, hit network error on lookup -> stays PENDING
  f.advance(120_000);
  mode = 'net-lookup';
  await f.integrations.slack.tick();
  assert.equal(rowStatus(call1), 'PENDING', 'network error before SENDING must stay PENDING');

  // Advance past backoff, succeed
  f.advance(240_000);
  mode = 'ok';
  await f.integrations.slack.tick();
  assert.equal(rowStatus(call1), 'SENT');
  assert.equal(f.requests.filter((r) => r.url.endsWith('chat.postMessage')).length, 1);

  // 2. Lookup caching within one tick: two alerts for same recipient do only 1 lookup + 1 open
  const lead2 = await f.addLead('Cache Co A', 'https://cachea.example.com');
  const lead3 = await f.addLead('Cache Co B', 'https://cacheb.example.com');
  await f.book(10, lead2.path);
  await f.book(10, lead3.path);
  const beforeCacheTick = f.requests.length;
  await f.integrations.slack.tick();
  const cacheReqs = f.requests.slice(beforeCacheTick);
  assert.equal(cacheReqs.filter((r) => r.url.endsWith('users.lookupByEmail')).length, 1);
  assert.equal(cacheReqs.filter((r) => r.url.endsWith('conversations.open')).length, 1);
  assert.equal(cacheReqs.filter((r) => r.url.endsWith('chat.postMessage')).length, 2);

  // 3. Permanent error (users_not_found) fails immediately without retry
  const lead4 = await f.addLead('Perm Fail Co', 'https://permfail.example.com');
  const call4 = await f.book(10, lead4.path);
  mode = 'not-found';
  await f.integrations.slack.tick();
  assert.equal(rowStatus(call4), 'FAILED');

  // 4. Bounded retries exhaust to FAILED after repeated transient errors
  const lead5 = await f.addLead('Exhaust Co', 'https://exhaust.example.com');
  const call5 = await f.book(10, lead5.path);
  mode = '429-lookup';
  for (let i = 0; i < 6; i++) {
    await f.integrations.slack.tick();
    f.advance(600_000);
  }
  assert.equal(rowStatus(call5), 'FAILED', 'transient errors must stop after bounded retries');

  // 5. Transient error AFTER SENDING (chat.postMessage 503) marks FAILED immediately and NEVER resends
  const lead6 = await f.addLead('No Resend Co', 'https://noresend.example.com');
  const call6 = await f.book(10, lead6.path);
  mode = '503-post';
  const beforePostFail = f.requests.length;
  await f.integrations.slack.tick();
  assert.equal(rowStatus(call6), 'FAILED', 'error after SENDING must mark FAILED immediately');
  assert.equal(
    f.requests.slice(beforePostFail).filter((r) => r.url.endsWith('chat.postMessage')).length,
    1,
  );
  f.advance(600_000);
  mode = 'ok';
  await f.integrations.slack.tick();
  assert.equal(
    f.requests.slice(beforePostFail).filter((r) => r.url.endsWith('chat.postMessage')).length,
    1,
    'ambiguous chat.postMessage failure must never resend',
  );
});

test('Finding 9: calendar PATCH 404/410 recreates the deleted event instead of retrying for 24h', async (t) => {
  const f = await fixture(t);
  const jsonRes = (url: string, data: object, status = 200) => ({
    status,
    text: JSON.stringify(data),
    url,
    contentType: 'application/json',
  });

  // Part A: Google PATCH returns 410 -> recreates via POST /events/import
  let gNextId = 'g-1';
  let gPatchStatus = 200;
  f.mock.handler = async (url, options) => {
    if (url.endsWith('/token'))
      return jsonRes(url, { access_token: 'tok', refresh_token: 'ref', expires_in: 3600 });
    if (options.method === 'GET') return jsonRes(url, { items: [] });
    if (options.method === 'POST') return jsonRes(url, { id: gNextId });
    if (options.method === 'PATCH') return jsonRes(url, {}, gPatchStatus);
    throw Error('Unexpected Google request: ' + options.method + ' ' + url);
  };
  await f.connect('google');
  await f.book(10);
  await f.integrations.calendar.tick();
  gNextId = 'g-2';
  gPatchStatus = 410;
  await f.book(35);
  await f.integrations.calendar.tick();
  const gRow = f.db
    .prepare('SELECT event_id, due, failed FROM calendar_outbox WHERE project_id=? AND lead_id=?')
    .get(f.project, f.lead) as { event_id: string | null; due: number | null; failed: number };
  assert.equal(gRow.event_id, 'g-2');
  assert.equal(gRow.due, null);
  assert.equal(gRow.failed, 0);

  // Part B: Microsoft PATCH returns 404 -> recreates via POST /events with fresh transactionId
  let msNextId = 'ms-1';
  let msPatchStatus = 200;
  const msTxIds: string[] = [];
  f.mock.handler = async (url, options) => {
    if (url.endsWith('/token'))
      return jsonRes(url, { access_token: 'tok', refresh_token: 'ref', expires_in: 3600 });
    if (options.method === 'GET') return jsonRes(url, { value: [] });
    if (options.method === 'POST') {
      const body = JSON.parse(options.body ?? '{}');
      msTxIds.push(body.transactionId);
      return jsonRes(url, { id: msNextId });
    }
    if (options.method === 'PATCH') return jsonRes(url, {}, msPatchStatus);
    throw Error('Unexpected MS request: ' + options.method + ' ' + url);
  };
  await f.connect('microsoft');
  const lead2 = await f.addLead('Recreated Co', 'https://recreated.example.com');
  await f.book(10, lead2.path);
  await f.integrations.calendar.tick();
  msNextId = 'ms-2';
  msPatchStatus = 404;
  await f.book(45, lead2.path);
  await f.integrations.calendar.tick();
  const msRow = f.db
    .prepare('SELECT event_id, due, failed FROM calendar_outbox WHERE project_id=? AND lead_id=?')
    .get(f.project, lead2.id) as { event_id: string | null; due: number | null; failed: number };
  assert.equal(msRow.event_id, 'ms-2');
  assert.equal(msRow.due, null);
  assert.equal(msRow.failed, 0);
  assert.equal(msTxIds.length, 2);
  assert.notEqual(msTxIds[0], msTxIds[1], 'Microsoft recreate after PATCH 404 must use a fresh transactionId');
});

test('Slack distinguishes opportunity and legacy deal alerts with overlapping IDs', async (t) => {
  const f = await fixture(t);
  await f.admin('put', '/settings/slack', slack).expect(200);
  f.db.prepare("UPDATE accounts SET email='manager@example.com' WHERE id=1").run();
  await f.admin('put', '/account/slack', { enabled: true }).expect(200);
  const other = await f.addLead('Other Company', 'https://other.example.org');
  const stamp = new Date(start).toISOString();
  f.db
    .prepare(
      `INSERT INTO opportunities(id,project_id,lead_id,name,stage,created_at,updated_at,closed_at)
    VALUES (500,?,?,'Expansion','WON',?,?,?)`,
    )
    .run(f.project, other.id, stamp, stamp, stamp);
  f.db
    .prepare(
      `INSERT INTO deals(id,project_id,lead_id,outcome,plan,monthly_value,currency,lost_reason,created_by_id,created_by,created_at,updated_by,updated_at)
    VALUES (500,?,?,'WON','Growth',1000,'USD','',1,'Manager',?,'Manager',?)`,
    )
    .run(f.project, f.lead, stamp, stamp);
  await f.reminders.tick();
  await f.integrations.slack.tick();
  const messages = f.requests
    .filter((r) => r.url.endsWith('chat.postMessage'))
    .map((r) => new URLSearchParams(r.body).get('text')!);
  for (const id of [other.id, f.lead])
    assert.equal(
      messages.filter((text) => text.includes('/leads/' + id + '|')).length,
      1,
      JSON.stringify(messages),
    );
});
