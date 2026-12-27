import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import { recordExtensionCapture } from '../server/extension-usage';
import { emptyFacets, facetParams, parseFacetParams } from '../shared/lead-filters';
import type { TeamActivityRow } from '../shared/team-activity';

const noAi: Generate = async () => {
  throw new Error('This suite must never call a provider.');
};

async function activityFixture() {
  const instance = createApp({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-activity-')),
    generate: noAi,
    origin: 'https://team.example.com',
    sendMail: async () => undefined,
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
    name: 'Admin Lead',
    username: 'activity-admin',
    password: 'Disposable-activity-admin-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = call(adminAgent, setup.body.csrf_token);
  const adminId = setup.body.user.id as number;

  const p1Res = await admin('post', '/projects', { name: 'Alpha Project' });
  assert.equal(p1Res.status, 201, p1Res.text);
  const project1Id = p1Res.body.id as number;

  const p2Res = await admin('post', '/projects', { name: 'Beta Project' });
  assert.equal(p2Res.status, 201, p2Res.text);
  const project2Id = p2Res.body.id as number;

  const makeMember = async (name: string, username: string, password: string) => {
    const created = await admin('post', '/users', {
      name,
      username,
      password,
      role: 'researcher',
    });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    const assigned = await admin('put', `/users/${id}/projects`, {
      project_ids: [project1Id, project2Id],
    });
    assert.equal(assigned.status, 200, assigned.text);
    const agent = request.agent(instance.app);
    const login = await call(agent, '')('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return { id, name, call: call(agent, login.body.csrf_token) };
  };

  const member1 = await makeMember(
    'Alice Researcher',
    'alice-researcher',
    'Disposable-alice-password-2026',
  );
  const member2 = await makeMember(
    'Bob Researcher',
    'bob-researcher',
    'Disposable-bob-password-2026',
  );

  const rowFor = (rows: TeamActivityRow[], accountId: number) => {
    const found = rows.find((r) => r.account_id === accountId);
    assert.ok(found, `Expected activity row for account ${accountId}`);
    return found;
  };

  return {
    ...instance,
    admin,
    adminId,
    adminName: 'Admin Lead',
    member1,
    member2,
    project1Id,
    project2Id,
    rowFor,
  };
}

/** Publish a training version so qualification state can be evaluated as current. */
function publishTraining(db: ReturnType<typeof createApp>['db'], projectId: number) {
  const stamp = new Date().toISOString();
  db.prepare(
    `INSERT INTO training_versions (project_id, version, revision, snapshot_json, created_at, created_by)
     VALUES (?, 1, 1, '{"rubric":{"summary":"","criteria":[],"exclusions":[],"questions":[]},"sources":[]}', ?, 'Admin Lead')`,
  ).run(projectId, stamp);
  db.prepare('UPDATE projects SET revision=1, trained_revision=1, active_version=1 WHERE id=?').run(
    projectId,
  );
}

/** Insert a current qualification run on a lead so it lands in the requested state. */
function qualifyLead(
  db: ReturnType<typeof createApp>['db'],
  projectId: number,
  leadId: number,
  status: 'QUALIFIED' | 'NEEDS_REVIEW' | 'NOT_A_TARGET' | 'DISQUALIFIED',
) {
  const stamp = new Date().toISOString();
  const runId = Number(
    db
      .prepare(
        `INSERT INTO qualification_runs
          (project_id, lead_id, training_version, lead_revision, result_json, evidence_json, provider, model, created_at, created_by)
         VALUES (?, ?, 1, 1, '{}', '[]', 'fake', 'fake', ?, 'Admin Lead')`,
      )
      .run(projectId, leadId, stamp).lastInsertRowid,
  );
  db.prepare(
    'UPDATE leads SET status=?, latest_run_id=?, training_version=1, qualified_revision=revision WHERE id=? AND project_id=?',
  ).run(status, runId, leadId, projectId);
}

test('counts leads by creator and source within range', async () => {
  const f = await activityFixture();
  const base = `/projects/${f.project1Id}`;

  // Four sources for Alice inside 2026-11-10..2026-11-20.
  const manual = await f.member1.call('post', `${base}/leads`, { name: 'Manual Co' });
  assert.equal(manual.status, 201, manual.text);
  const ext = await f.member1
    .call('post', `${base}/leads`, { name: 'Extension Co' })
    .set('X-Innovista-Capture', 'chrome');
  assert.equal(ext.status, 201, ext.text);
  const imp = await f.member1.call('post', `${base}/leads/import/rows`, {
    list_name: 'Team Activity Test',
    leads: [{ name: 'Import Co', website: 'https://import.example.com' }],
  });
  assert.equal(imp.status, 200, imp.text);
  const disc = await f.member1.call('post', `${base}/leads/discover/import`, {
    leads: [{ name: 'Discovery Co', website: 'https://discovery.example.com' }],
  });
  assert.equal(disc.status, 200, disc.text);

  // Pre-tracking lead (created_via NULL) must count as nothing in created buckets.
  const legacy = await f.member1.call('post', `${base}/leads`, { name: 'Legacy Co' });
  assert.equal(legacy.status, 201, legacy.text);
  f.db.prepare('UPDATE leads SET created_via=NULL WHERE id=?').run(legacy.body.id);

  // Out-of-range lead for Alice.
  const oldLead = await f.member1.call('post', `${base}/leads`, { name: 'Old Co' });
  assert.equal(oldLead.status, 201, oldLead.text);

  // Set explicit timestamps: inclusive boundary dates and one outside range.
  f.db.prepare('UPDATE leads SET created_at=? WHERE id=?').run('2026-11-10T00:00:00.000Z', manual.body.id);
  f.db.prepare('UPDATE leads SET created_at=? WHERE id=?').run('2026-11-15T12:00:00.000Z', ext.body.id);
  f.db.prepare('UPDATE leads SET created_at=? WHERE id=?').run('2026-11-18T08:00:00.000Z', imp.body.created_ids[0]);
  f.db.prepare('UPDATE leads SET created_at=? WHERE id=?').run('2026-11-20T23:59:59.000Z', disc.body.created_ids[0]);
  f.db.prepare('UPDATE leads SET created_at=? WHERE id=?').run('2026-11-12T10:00:00.000Z', legacy.body.id);
  f.db.prepare('UPDATE leads SET created_at=? WHERE id=?').run('2026-11-09T23:59:59.000Z', oldLead.body.id);

  // Calls, sent vs refused emails, and status changes within vs outside range.
  f.db
    .prepare(
      `INSERT INTO call_logs (project_id, lead_id, outcome, notes, created_by, created_at)
       VALUES (?, ?, 'CONNECTED', 'Spoke', ?, ?), (?, ?, 'NO_ANSWER', 'Old', ?, ?)`,
    )
    .run(
      f.project1Id,
      manual.body.id,
      f.member1.name,
      '2026-11-15T09:00:00.000Z',
      f.project1Id,
      manual.body.id,
      f.member1.name,
      '2026-11-01T09:00:00.000Z',
    );
  f.db
    .prepare(
      `INSERT INTO email_messages (project_id, lead_id, to_email, subject, body, status, error, created_by, created_at)
       VALUES (?, ?, 'a@example.com', 'Hi', 'Body', 'SENT', '', ?, ?),
              (?, ?, 'b@example.com', 'Refused', 'Body', 'FAILED', 'Suppressed', ?, ?),
              (?, ?, 'c@example.com', 'Old', 'Body', 'SENT', '', ?, ?)`,
    )
    .run(
      f.project1Id,
      manual.body.id,
      f.member1.name,
      '2026-11-16T09:00:00.000Z',
      f.project1Id,
      manual.body.id,
      f.member1.name,
      '2026-11-16T10:00:00.000Z',
      f.project1Id,
      manual.body.id,
      f.member1.name,
      '2026-10-01T09:00:00.000Z',
    );

  const res = await f.admin('get', '/admin/team-activity?from=2026-11-10&to=2026-11-20');
  assert.equal(res.status, 200, res.text);
  const alice = f.rowFor(res.body as TeamActivityRow[], f.member1.id);
  assert.deepEqual(alice.created, {
    manual: 1,
    import: 1,
    extension: 1,
    discovery: 1,
    inquiry: 0,
  });
  assert.equal(alice.calls, 1);
  assert.equal(alice.emails_sent, 1);
});

test('captures come from extension_capture_events', async () => {
  const f = await activityFixture();
  recordExtensionCapture(f.db, f.member1.id, f.project1Id, 'saved');
  recordExtensionCapture(f.db, f.member1.id, f.project1Id, 'saved');
  recordExtensionCapture(f.db, f.member1.id, f.project1Id, 'duplicate');
  recordExtensionCapture(f.db, f.member1.id, f.project1Id, 'refused');
  recordExtensionCapture(f.db, f.member2.id, f.project1Id, 'duplicate');

  // Insert one old capture outside range.
  f.db
    .prepare(
      `INSERT INTO extension_capture_events (account_id, project_id, outcome, created_at)
       VALUES (?, ?, 'saved', '2025-01-01T00:00:00.000Z')`,
    )
    .run(f.member1.id, f.project1Id);

  const res = await f.admin('get', '/admin/team-activity');
  assert.equal(res.status, 200, res.text);
  const rows = res.body as TeamActivityRow[];
  const alice = f.rowFor(rows, f.member1.id);
  const bob = f.rowFor(rows, f.member2.id);
  assert.deepEqual(alice.captures, { saved: 2, duplicate: 1, refused: 1 });
  assert.deepEqual(bob.captures, { saved: 0, duplicate: 1, refused: 0 });
});

test('owned and status breakdown reflect current owner', async () => {
  const f = await activityFixture();
  publishTraining(f.db, f.project1Id);
  const base = `/projects/${f.project1Id}`;

  const l1 = (await f.admin('post', `${base}/leads`, { name: 'Lead One' })).body.id as number;
  const l2 = (await f.admin('post', `${base}/leads`, { name: 'Lead Two' })).body.id as number;
  const l3 = (await f.admin('post', `${base}/leads`, { name: 'Lead Three' })).body.id as number;
  const l4 = (await f.admin('post', `${base}/leads`, { name: 'Lead Four' })).body.id as number;

  // Assign l1, l2, l3 to Alice; l4 to Bob; then move l3 from Alice to Bob.
  for (const id of [l1, l2, l3]) {
    const r = await f.admin('put', `${base}/leads/${id}/assignment`, { account_id: f.member1.id });
    assert.equal(r.status, 200, r.text);
  }
  assert.equal(
    (await f.admin('put', `${base}/leads/${l4}/assignment`, { account_id: f.member2.id })).status,
    200,
  );
  assert.equal(
    (await f.admin('put', `${base}/leads/${l3}/assignment`, { account_id: f.member2.id })).status,
    200,
  );

  // Qualify l1 as QUALIFIED, l2 stays UNREVIEWED (RAW), l3 as NEEDS_REVIEW, l4 as NOT_A_TARGET.
  qualifyLead(f.db, f.project1Id, l1, 'QUALIFIED');
  qualifyLead(f.db, f.project1Id, l3, 'NEEDS_REVIEW');
  qualifyLead(f.db, f.project1Id, l4, 'NOT_A_TARGET');

  checkedCompany(f.db,f.project1Id,l1);
  // Move l1 to QUALIFIED (by Alice) and l3 to NOT_A_FIT (by Bob); assignment already moved all 4 to ASSIGNED (system).
  assert.equal(
    (
      await f.member1.call('put', `${base}/leads/${l1}/pipeline-status`, {
        from: 'ASSIGNED',
        status: 'QUALIFIED',
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await f.member2.call('put', `${base}/leads/${l3}/pipeline-status`, {
        from: 'ASSIGNED',
        status: 'NOT_A_FIT',
      })
    ).status,
    200,
  );

  // Query an old date range: owned counts are current (NOT ranged), while status_changes are ranged.
  const oldRange = await f.admin('get', '/admin/team-activity?from=2025-01-01&to=2025-01-31');
  assert.equal(oldRange.status, 200, oldRange.text);
  const aliceOld = f.rowFor(oldRange.body as TeamActivityRow[], f.member1.id);
  const bobOld = f.rowFor(oldRange.body as TeamActivityRow[], f.member2.id);

  assert.equal(aliceOld.owned, 2);
  assert.equal(aliceOld.owned_by_status.QUALIFIED, 1);
  assert.equal(aliceOld.owned_by_status.ASSIGNED, 1);
  assert.equal(aliceOld.owned_by_status.WON, 0);
  assert.deepEqual(aliceOld.qualification, {
    QUALIFIED: 1,
    NEEDS_REVIEW: 0,
    NOT_TARGET: 0,
    UNREVIEWED: 1,
  });
  assert.equal(aliceOld.status_changes, 0);

  assert.equal(bobOld.owned, 2);
  assert.equal(bobOld.owned_by_status.NOT_A_FIT, 1);
  assert.equal(bobOld.owned_by_status.ASSIGNED, 1);
  assert.deepEqual(bobOld.qualification, {
    QUALIFIED: 0,
    NEEDS_REVIEW: 1,
    NOT_TARGET: 1,
    UNREVIEWED: 0,
  });

  // In default (current 30d) range, status_changes reflect who made the changes.
  const current = await f.admin('get', '/admin/team-activity');
  assert.equal(current.status, 200, current.text);
  assert.equal(f.rowFor(current.body as TeamActivityRow[], f.member1.id).status_changes, 1);
  assert.equal(f.rowFor(current.body as TeamActivityRow[], f.member2.id).status_changes, 1);
});

test('project filter narrows every number', async () => {
  const f = await activityFixture();
  publishTraining(f.db, f.project1Id);
  publishTraining(f.db, f.project2Id);
  const stamp = new Date().toISOString();

  // Project 1 activity for Alice.
  const p1Lead = (await f.member1.call('post', `/projects/${f.project1Id}/leads`, { name: 'P1 Co' }))
    .body.id as number;
  assert.equal(
    (
      await f.admin('put', `/projects/${f.project1Id}/leads/${p1Lead}/assignment`, {
        account_id: f.member1.id,
      })
    ).status,
    200,
  );
  checkedCompany(f.db,f.project1Id,p1Lead);
  qualifyLead(f.db, f.project1Id, p1Lead, 'QUALIFIED');
  assert.equal(
    (
      await f.member1.call('put', `/projects/${f.project1Id}/leads/${p1Lead}/pipeline-status`, {
        from: 'ASSIGNED',
        status: 'QUALIFIED',
      })
    ).status,
    200,
  );
  recordExtensionCapture(f.db, f.member1.id, f.project1Id, 'saved');
  f.db
    .prepare(
      `INSERT INTO call_logs (project_id, lead_id, outcome, notes, created_by, created_at)
       VALUES (?, ?, 'CONNECTED', 'P1 call', ?, ?)`,
    )
    .run(f.project1Id, p1Lead, f.member1.name, stamp);
  f.db
    .prepare(
      `INSERT INTO email_messages (project_id, lead_id, to_email, subject, body, status, error, created_by, created_at)
       VALUES (?, ?, 'p1@example.com', 'P1', 'Body', 'SENT', '', ?, ?)`,
    )
    .run(f.project1Id, p1Lead, f.member1.name, stamp);

  // Project 2 activity for Alice.
  const p2Lead = (await f.member1.call('post', `/projects/${f.project2Id}/leads`, { name: 'P2 Co' }))
    .body.id as number;
  assert.equal(
    (
      await f.admin('put', `/projects/${f.project2Id}/leads/${p2Lead}/assignment`, {
        account_id: f.member1.id,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await f.member1.call('put', `/projects/${f.project2Id}/leads/${p2Lead}/pipeline-status`, {
        from: 'ASSIGNED',
        status: 'NOT_A_FIT',
      })
    ).status,
    200,
  );
  qualifyLead(f.db, f.project2Id, p2Lead, 'NEEDS_REVIEW');
  recordExtensionCapture(f.db, f.member1.id, f.project2Id, 'duplicate');
  f.db
    .prepare(
      `INSERT INTO call_logs (project_id, lead_id, outcome, notes, created_by, created_at)
       VALUES (?, ?, 'CALLBACK', 'P2 call', ?, ?)`,
    )
    .run(f.project2Id, p2Lead, f.member1.name, stamp);
  f.db
    .prepare(
      `INSERT INTO email_messages (project_id, lead_id, to_email, subject, body, status, error, created_by, created_at)
       VALUES (?, ?, 'p2@example.com', 'P2', 'Body', 'SENT', '', ?, ?)`,
    )
    .run(f.project2Id, p2Lead, f.member1.name, stamp);

  const allRes = await f.admin('get', '/admin/team-activity');
  assert.equal(allRes.status, 200, allRes.text);
  const aliceAll = f.rowFor(allRes.body as TeamActivityRow[], f.member1.id);
  assert.equal(aliceAll.created.manual, 2);
  assert.deepEqual(aliceAll.captures, { saved: 1, duplicate: 1, refused: 0 });
  assert.equal(aliceAll.owned, 2);
  assert.equal(aliceAll.owned_by_status.QUALIFIED, 1);
  assert.equal(aliceAll.owned_by_status.NOT_A_FIT, 1);
  assert.equal(aliceAll.qualification.QUALIFIED, 1);
  assert.equal(aliceAll.qualification.NEEDS_REVIEW, 1);
  assert.equal(aliceAll.calls, 2);
  assert.equal(aliceAll.emails_sent, 2);
  assert.equal(aliceAll.status_changes, 2);

  const p1Res = await f.admin('get', `/admin/team-activity?project_id=${f.project1Id}`);
  assert.equal(p1Res.status, 200, p1Res.text);
  const aliceP1 = f.rowFor(p1Res.body as TeamActivityRow[], f.member1.id);
  assert.equal(aliceP1.created.manual, 1);
  assert.deepEqual(aliceP1.captures, { saved: 1, duplicate: 0, refused: 0 });
  assert.equal(aliceP1.owned, 1);
  assert.equal(aliceP1.owned_by_status.QUALIFIED, 1);
  assert.equal(aliceP1.owned_by_status.NOT_A_FIT, 0);
  assert.equal(aliceP1.qualification.QUALIFIED, 1);
  assert.equal(aliceP1.qualification.NEEDS_REVIEW, 0);
  assert.equal(aliceP1.calls, 1);
  assert.equal(aliceP1.emails_sent, 1);
  assert.equal(aliceP1.status_changes, 1);

  const p2Res = await f.admin('get', `/admin/team-activity?project_id=${f.project2Id}`);
  assert.equal(p2Res.status, 200, p2Res.text);
  const aliceP2 = f.rowFor(p2Res.body as TeamActivityRow[], f.member1.id);
  assert.equal(aliceP2.created.manual, 1);
  assert.deepEqual(aliceP2.captures, { saved: 0, duplicate: 1, refused: 0 });
  assert.equal(aliceP2.owned, 1);
  assert.equal(aliceP2.owned_by_status.QUALIFIED, 0);
  assert.equal(aliceP2.owned_by_status.NOT_A_FIT, 1);
  assert.equal(aliceP2.qualification.QUALIFIED, 0);
  assert.equal(aliceP2.qualification.NEEDS_REVIEW, 1);
  assert.equal(aliceP2.calls, 1);
  assert.equal(aliceP2.emails_sent, 1);
  assert.equal(aliceP2.status_changes, 1);
});

test('researcher gets 403', async () => {
  const f = await activityFixture();
  assert.equal((await f.member1.call('get', '/admin/team-activity')).status, 403);
  assert.equal((await f.member1.call('get', '/admin/team-activity.csv')).status, 403);
});

test('csv neutralises formulas', async () => {
  const f = await activityFixture();
  const formulaName = '=HYPERLINK("https://evil.example","click")';
  const created = await f.admin('post', '/users', {
    name: formulaName,
    username: 'formula-user',
    password: 'Disposable-formula-password-2026',
    role: 'researcher',
  });
  assert.equal(created.status, 201, created.text);

  const res = await f.admin('get', '/admin/team-activity.csv');
  assert.equal(res.status, 200, res.text);
  assert.match(res.headers['content-type'] || '', /text\/csv/i);
  assert.ok(
    res.text.includes('"\'=HYPERLINK(""https://evil.example"",""click"")"'),
    'Expected formula-prefixed cell in CSV:\n' + res.text,
  );
});

test('counts ranged days in the requested IANA timezone and aligns with lead-list drill-down', async () => {
  const f = await activityFixture();
  const base = `/projects/${f.project1Id}`;

  // 2026-12-01T20:00:00Z is 2026-12-02 01:30 in Asia/Kolkata (+05:30), still Dec 1 in UTC.
  const created = await f.member1.call('post', `${base}/leads`, { name: 'IST Boundary Co' });
  assert.equal(created.status, 201, created.text);
  f.db
    .prepare('UPDATE leads SET created_at=? WHERE id=?')
    .run('2026-12-01T20:00:00Z', created.body.id);

  const istRes = await f.admin(
    'get',
    '/admin/team-activity?from=2026-12-02&to=2026-12-02&tz=Asia/Kolkata',
  );
  assert.equal(istRes.status, 200, istRes.text);
  assert.equal(f.rowFor(istRes.body as TeamActivityRow[], f.member1.id).created.manual, 1);

  const utcRes = await f.admin('get', '/admin/team-activity?from=2026-12-02&to=2026-12-02');
  assert.equal(utcRes.status, 200, utcRes.text);
  assert.equal(f.rowFor(utcRes.body as TeamActivityRow[], f.member1.id).created.manual, 0);

  // CSV export honours the same tz query param.
  const csvIst = await f.admin(
    'get',
    '/admin/team-activity.csv?from=2026-12-02&to=2026-12-02&tz=Asia/Kolkata',
  );
  assert.equal(csvIst.status, 200, csvIst.text);
  const aliceLine = csvIst.text.split(/\r?\n/).find((line) => line.includes('Alice Researcher'));
  assert.ok(aliceLine, 'Expected Alice Researcher in CSV');
  assert.ok(aliceLine.startsWith('"Alice Researcher","1",'), aliceLine);

  // Drill-down link round-trips through facetParams -> parseFacetParams -> lead list API.
  const drillFacets = {
    ...emptyFacets,
    creator: [String(f.member1.id)],
    added: 'CUSTOM' as const,
    added_from: '2026-12-02',
    added_to: '2026-12-02',
    tz: 'Asia/Kolkata',
  };
  const parsed = parseFacetParams(new URLSearchParams(facetParams(drillFacets)).toString());
  assert.deepEqual(parsed, drillFacets);
  const listQuery = new URLSearchParams(facetParams(parsed)).toString();
  const listRes = await f.admin('get', `${base}/leads?${listQuery}`);
  assert.equal(listRes.status, 200, listRes.text);
  assert.deepEqual(
    (listRes.body.leads as Array<{ name: string }>).map((lead) => lead.name),
    ['IST Boundary Co'],
  );
});

test('invalid tz on team-activity falls back to UTC without error', async () => {
  const f = await activityFixture();
  const base = `/projects/${f.project1Id}`;

  const created = await f.member1.call('post', `${base}/leads`, { name: 'UTC Fallback Co' });
  assert.equal(created.status, 201, created.text);
  f.db
    .prepare('UPDATE leads SET created_at=? WHERE id=?')
    .run('2026-12-01T20:00:00Z', created.body.id);

  for (const badTz of ['Mars/Olympus', '900', 'not a zone']) {
    const res = await f.admin(
      'get',
      `/admin/team-activity?from=2026-12-02&to=2026-12-02&tz=${encodeURIComponent(badTz)}`,
    );
    assert.equal(res.status, 200, `${badTz}: ${res.text}`);
    assert.equal(f.rowFor(res.body as TeamActivityRow[], f.member1.id).created.manual, 0);

    const dec1Res = await f.admin(
      'get',
      `/admin/team-activity?from=2026-12-01&to=2026-12-01&tz=${encodeURIComponent(badTz)}`,
    );
    assert.equal(dec1Res.status, 200, `${badTz}: ${dec1Res.text}`);
    assert.equal(f.rowFor(dec1Res.body as TeamActivityRow[], f.member1.id).created.manual, 1);
  }
});

test('facetParams and parseFacetParams round-trip creator, assignee, status, added, from, to and tz', () => {
  const facets = {
    ...emptyFacets,
    creator: ['7'],
    assignee: ['12'],
    lead_status: ['CONTACTED' as const],
    added: 'CUSTOM' as const,
    added_from: '2026-12-01',
    added_to: '2026-12-02',
    tz: 'Asia/Kolkata',
  };
  const encoded = new URLSearchParams(facetParams(facets)).toString();
  assert.deepEqual(parseFacetParams(encoded), facets);

  // Invalid tz is dropped while valid facets are preserved.
  const withInvalidTz = parseFacetParams(
    'creator=7&assignee=12&lead_status=CONTACTED&added=CUSTOM&added_from=2026-12-01&added_to=2026-12-02&tz=Invalid/Zone',
  );
  assert.deepEqual(withInvalidTz, { ...facets, tz: '' });
});

test('includes checked and given_to_sales counts, CSV columns, and matches calls/emails by account id', async () => {
  const f = await activityFixture();
  publishTraining(f.db, f.project1Id);
  const base = `/projects/${f.project1Id}`;

  // Second account with Alice's exact display name to verify account-id attribution.
  const createdTwin = await f.admin('post', '/users', {
    name: f.member1.name,
    username: 'alice-twin',
    password: 'Disposable-alice-twin-2026',
    role: 'researcher',
  });
  assert.equal(createdTwin.status, 201, createdTwin.text);
  const twinId = createdTwin.body.id as number;
  assert.equal(
    (await f.admin('put', `/users/${twinId}/projects`, { project_ids: [f.project1Id] })).status,
    200,
  );

  const l1 = (await f.admin('post', `${base}/leads`, { name: 'Checked Qual Co' })).body.id as number;
  const l2 = (await f.admin('post', `${base}/leads`, { name: 'Checked NotFit Co' })).body
    .id as number;
  const l3 = (await f.admin('post', `${base}/leads`, { name: 'Twin Lead Co' })).body.id as number;

  // Alice checks l1 (QUALIFIED) and l2 (NOT_A_FIT), plus a CONTACTED move that must not count as checked.
  f.db
    .prepare(
      `INSERT INTO lead_status_events
        (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
       VALUES (?, ?, 'ASSIGNED', 'QUALIFIED', ?, ?, '2026-12-05T10:00:00.000Z', 'person', ''),
              (?, ?, 'ASSIGNED', 'NOT_A_FIT', ?, ?, '2026-12-05T10:05:00.000Z', 'person', 'Too small'),
              (?, ?, 'QUALIFIED', 'CONTACTED', ?, ?, '2026-12-05T10:10:00.000Z', 'person', ''),
              (?, ?, 'ASSIGNED', 'QUALIFIED', ?, ?, '2026-12-05T10:15:00.000Z', 'person', '')`,
    )
    .run(
      f.project1Id,
      l1,
      f.member1.id,
      f.member1.name,
      f.project1Id,
      l2,
      f.member1.id,
      f.member1.name,
      f.project1Id,
      l1,
      f.member1.id,
      f.member1.name,
      f.project1Id,
      l3,
      twinId,
      f.member1.name,
    );

  // Alice gives l1 to Sales in range; Bob gives l2 outside range.
  f.db
    .prepare(
      `INSERT INTO sales_handoffs (project_id, lead_id, note, source, given_by_id, given_by, given_at)
       VALUES (?, ?, 'Interested in demo', 'NOTE', ?, ?, '2026-12-05T11:00:00.000Z'),
              (?, ?, 'Old handoff', 'NOTE', ?, ?, '2026-11-01T11:00:00.000Z')`,
    )
    .run(f.project1Id, l1, f.member1.id, f.member1.name, f.project1Id, l2, f.member2.id, f.member2.name);

  // Calls and emails with created_by_id keep Alice and her same-named twin separate.
  f.db
    .prepare(
      `INSERT INTO call_logs (project_id, lead_id, outcome, notes, created_by_id, created_by, created_at)
       VALUES (?, ?, 'CONNECTED', 'Alice call', ?, ?, '2026-12-05T12:00:00.000Z'),
              (?, ?, 'CONNECTED', 'Twin call', ?, ?, '2026-12-05T12:05:00.000Z')`,
    )
    .run(f.project1Id, l1, f.member1.id, f.member1.name, f.project1Id, l3, twinId, f.member1.name);
  f.db
    .prepare(
      `INSERT INTO email_messages (project_id, lead_id, to_email, subject, body, status, error, created_by_id, created_by, created_at)
       VALUES (?, ?, 'one@ex.com', 'A', 'B', 'SENT', '', ?, ?, '2026-12-05T12:10:00.000Z'),
              (?, ?, 'two@ex.com', 'B', 'B', 'SENT', '', ?, ?, '2026-12-05T12:15:00.000Z'),
              (?, ?, 'three@ex.com', 'C', 'B', 'SENT', '', ?, ?, '2026-12-05T12:20:00.000Z')`,
    )
    .run(
      f.project1Id,
      l1,
      f.member1.id,
      f.member1.name,
      f.project1Id,
      l1,
      f.member1.id,
      f.member1.name,
      f.project1Id,
      l3,
      twinId,
      f.member1.name,
    );

  const res = await f.admin(
    'get',
    `/admin/team-activity?from=2026-12-05&to=2026-12-05&tz=UTC&project_id=${f.project1Id}`,
  );
  assert.equal(res.status, 200, res.text);
  const rows = res.body as TeamActivityRow[];
  const alice = f.rowFor(rows, f.member1.id);
  const twin = f.rowFor(rows, twinId);
  const bob = f.rowFor(rows, f.member2.id);

  assert.equal(alice.checked, 2);
  assert.equal(alice.given_to_sales, 1);
  assert.equal(alice.calls, 1);
  assert.equal(alice.emails_sent, 2);

  assert.equal(twin.checked, 1);
  assert.equal(twin.given_to_sales, 0);
  assert.equal(twin.calls, 1);
  assert.equal(twin.emails_sent, 1);

  assert.equal(bob.checked, 0);
  assert.equal(bob.given_to_sales, 0);

  const csvRes = await f.admin(
    'get',
    `/admin/team-activity.csv?from=2026-12-05&to=2026-12-05&tz=UTC&project_id=${f.project1Id}`,
  );
  assert.equal(csvRes.status, 200, csvRes.text);
  const [headerLine] = csvRes.text.replace(/^\uFEFF/, '').split(/\r?\n/);
  assert.ok(headerLine.includes('"Checked"'), `Expected Checked column in CSV header: ${headerLine}`);
  assert.ok(
    headerLine.includes('"Given to Sales"'),
    `Expected Given to Sales column in CSV header: ${headerLine}`,
  );
});
