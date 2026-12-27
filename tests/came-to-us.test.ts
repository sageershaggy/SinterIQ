import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { openDatabase } from '../server/database';
import { createApp } from '../server/app';
import {
  CAME_TO_US_META_KEY,
  applyCameToUsBackfill,
  installIntakeSchema,
  planCameToUsBackfill,
} from '../server/intake-schema';
import { currentStage } from '../server/stages';
import type { Generate } from '../server/ai';
import type { Role } from '../shared/roles';
import type { Stage } from '../shared/stages';
import type { Lead } from '../shared/types';
import { CameToUsChip, CameToUsRowMeta } from '../src/ui';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-came-admin-2026';
const memberPassword = 'Disposable-came-member-2026';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface Caller {
  id: number;
  call: (method: HttpMethod, url: string, body?: object) => request.Test;
}

async function createFixture(options?: { startMs?: number }) {
  let clockMs = options?.startMs ?? Date.parse('2026-06-15T09:00:00.000Z');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-came-to-us-'));
  const instance = createApp({
    dataDir: dir,
    generate: noAi,
    clock: () => clockMs,
  });

  const makeCall =
    (agent: ReturnType<typeof request.agent>, csrf: string) =>
    (method: HttpMethod, url: string, body?: object) => {
      const r = agent[method]('/api' + url)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };

  const adminAgent = request.agent(instance.app);
  const setup = await makeCall(adminAgent, '')('post', '/auth/setup', {
    name: 'Manager Lead',
    username: 'came-admin',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCall(adminAgent, setup.body.csrf_token);
  const adminId = setup.body.user.id as number;

  const projectRes = await admin('post', '/projects', { name: 'Intake Queue Project' });
  assert.equal(projectRes.status, 201, projectRes.text);
  const projectId = projectRes.body.id as number;

  const otherProjectRes = await admin('post', '/projects', { name: 'Other Intake Project' });
  assert.equal(otherProjectRes.status, 201, otherProjectRes.text);
  const otherProjectId = otherProjectRes.body.id as number;

  const brandsRes = await admin('get', '/brands');
  assert.equal(brandsRes.status, 200, brandsRes.text);
  const brandId = (brandsRes.body as Array<{ id: number }>)[0].id;

  async function createUser(
    username: string,
    name: string,
    role: Role,
    projectIds: number[] = [projectId],
  ): Promise<Caller> {
    const res = await admin('post', '/users', {
      name,
      username,
      password: memberPassword,
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (projectIds.length > 0 && role !== 'admin') {
      const grant = await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(grant.status, 200, grant.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCall(agent, '')('post', '/auth/login', {
      username,
      password: memberPassword,
    });
    assert.equal(login.status, 200, login.text);
    return { id, call: makeCall(agent, login.body.csrf_token) };
  }

  async function createLiveCampaign(name = 'Summer Inbound', pid = projectId) {
    const created = await admin('post', `/projects/${pid}/campaigns`, {
      name,
      channel: 'LinkedIn ad',
      brand_id: brandId,
      service: 'AI Lead Desk',
      lane: 'UAE SMEs',
      headline: 'Tell us what you need',
      intro: 'We reply within one business day.',
      consent_text: 'You agree we may contact you about this inquiry.',
      privacy_url: 'https://example.com/privacy',
      daily_cap: 100,
    });
    assert.equal(created.status, 201, created.text);
    const live = await admin('post', `/projects/${pid}/campaigns/${created.body.id}/status`, {
      status: 'LIVE',
    });
    assert.equal(live.status, 200, live.text);
    const linkRes = await admin('get', `/projects/${pid}/campaigns/${created.body.id}/link`);
    assert.equal(linkRes.status, 200, linkRes.text);
    const token = String(linkRes.body.url).split('/c/').pop()!;
    return { id: created.body.id as number, name, token };
  }

  async function submitPublicForm(
    token: string,
    fields: { company: string; name?: string; email?: string; phone?: string; ask?: string },
  ) {
    const getRes = await request(instance.app).get('/c/' + token);
    assert.equal(getRes.status, 200, getRes.text);
    const match = /name="t"\s+value="([^"]+)"/.exec(getRes.text);
    assert.ok(match, 'form page must include signed time token');
    clockMs += 3_000;
    const body = new URLSearchParams({
      company: fields.company,
      name: fields.name ?? 'Jane Buyer',
      email: fields.email ?? '',
      phone: fields.phone ?? '',
      ask: fields.ask ?? '',
      consent: 'yes',
      homepage: '',
      t: match[1],
    }).toString();
    const postRes = await request(instance.app)
      .post('/c/' + token)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(body);
    assert.equal(postRes.status, 200, postRes.text);
    return postRes;
  }

  function setStageDirect(leadId: number, to: Stage, pid = projectId) {
    const cur = currentStage(instance.db, pid, leadId);
    instance.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,?,?,NULL,'IMT',datetime('now'),'system','')`,
      )
      .run(pid, leadId, cur, to);
  }

  function advanceClock(ms: number) {
    clockMs += ms;
  }

  function setClock(iso: string) {
    clockMs = Date.parse(iso);
  }

  function dispose() {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return {
    ...instance,
    dir,
    admin,
    adminId,
    projectId,
    otherProjectId,
    brandId,
    createUser,
    createLiveCampaign,
    submitPublicForm,
    setStageDirect,
    advanceClock,
    setClock,
    dispose,
  };
}

test('1. Schema twice is a no-op; backfill dry run writes nothing; applied backfill backfills submissions once and second run is a no-op', async () => {
  const fx = await createFixture();
  try {
    assert.ok(fx.db.prepare('SELECT 1 FROM meta WHERE key=?').get(CAME_TO_US_META_KEY));
    // Calling installIntakeSchema twice is an idempotent no-op.
    installIntakeSchema(fx.db);
    installIntakeSchema(fx.db);

    const camp = await fx.createLiveCampaign('Backfill Campaign');
    const leadARes = await fx.admin('post', `/projects/${fx.projectId}/leads`, { name: 'Alpha Co' });
    const leadBRes = await fx.admin('post', `/projects/${fx.projectId}/leads`, { name: 'Beta Co' });
    const leadCRes = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Found Only Co',
    });
    const leadA = leadARes.body.id as number;
    const leadB = leadBRes.body.id as number;
    const leadC = leadCRes.body.id as number;

    // Insert past campaign_submissions directly (simulating pre-3.3 data before lead_intake existed).
    const insertSub = fx.db.prepare(
      `INSERT INTO campaign_submissions (
        project_id, campaign_id, campaign_revision, lead_id, outcome,
        company, contact_name, contact_email, contact_phone, ask,
        consent_text, consent_at, erased_at, created_at
      ) VALUES (?, ?, 1, ?, ?, ?, 'Pat', 'pat@example.com', '', ?, 'Consent', ?, NULL, ?)`,
    );
    const tEarly = '2026-06-01T08:00:00.000Z';
    const tLate = '2026-06-02T12:30:00.000Z';
    const tBeta = '2026-06-01T15:00:00.000Z';
    insertSub.run(fx.projectId, camp.id, leadA, 'CREATED', 'Alpha Co', 'First ask', tEarly, tEarly);
    insertSub.run(fx.projectId, camp.id, leadA, 'DUPLICATE', 'Alpha Co', 'Second ask', tLate, tLate);
    insertSub.run(fx.projectId, camp.id, leadB, 'CREATED', 'Beta Co', 'Beta ask', tBeta, tBeta);

    // Clear meta key if present so we can test the one-time backfill cleanly.
    fx.db.prepare('DELETE FROM meta WHERE key=?').run(CAME_TO_US_META_KEY);

    fx.setStageDirect(leadB, 'CONTACTED');
    fx.db.prepare('UPDATE leads SET archived_at=? WHERE project_id=? AND id=?').run(tLate, fx.projectId, leadA);
    assert.equal(planCameToUsBackfill(fx.db).leads_to_mark, 0);
    fx.setStageDirect(leadB, 'QUALIFIED');
    fx.db.prepare('UPDATE leads SET archived_at=NULL WHERE project_id=? AND id=?').run(fx.projectId, leadA);
    const plan = planCameToUsBackfill(fx.db);
    assert.equal(plan.submissions, 3);
    assert.equal(plan.leads_to_mark, 2);

    const dryLogs: string[] = [];
    const dryRes = applyCameToUsBackfill(fx.db, {
      dryRun: true,
      log: (line) => dryLogs.push(line),
    });
    assert.equal(dryRes.applied, false);
    assert.equal(dryRes.dry_run, true);
    assert.equal(dryRes.submissions, 3);
    assert.equal(dryRes.leads_to_mark, 2);
    assert.ok(dryLogs.length > 0);

    // Dry run wrote nothing.
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM lead_intake').get() as { n: number }).n,
      0,
    );
    assert.equal(
      (fx.db.prepare('SELECT came_to_us_at FROM leads WHERE id=?').get(leadA) as { came_to_us_at: string | null })
        .came_to_us_at,
      null,
    );
    assert.equal(
      fx.db.prepare('SELECT 1 FROM meta WHERE key=?').get(CAME_TO_US_META_KEY),
      undefined,
    );

    // Applied backfill gives each past submission one intake row and sets earliest came_to_us_at.
    const applyLogs: string[] = [];
    const applied = applyCameToUsBackfill(fx.db, { log: (line) => applyLogs.push(line) });
    assert.equal(applied.applied, true);
    assert.equal(applied.dry_run, false);
    assert.equal(applied.submissions, 3);
    assert.equal(applied.leads_to_mark, 2);
    assert.ok(applyLogs.length > 0);
    assert.ok(fx.db.prepare('SELECT 1 FROM meta WHERE key=?').get(CAME_TO_US_META_KEY));

    const intakeRows = fx.db
      .prepare('SELECT lead_id, how, campaign_id, submission_id, detail, created_by_id, created_at FROM lead_intake ORDER BY id')
      .all() as Array<{
      lead_id: number;
      how: string;
      campaign_id: number | null;
      submission_id: number | null;
      detail: string;
      created_by_id: number | null;
      created_at: string;
    }>;
    assert.equal(intakeRows.length, 3);
    assert.ok(intakeRows.every((r) => r.how === 'CAMPAIGN_FORM'));
    assert.ok(intakeRows.every((r) => r.campaign_id === camp.id && r.submission_id !== null));
    assert.ok(intakeRows.every((r) => r.created_by_id === null));
    assert.deepEqual(
      intakeRows.map((r) => [r.lead_id, r.detail, r.created_at]),
      [
        [leadA, 'First ask', tEarly],
        [leadA, 'Second ask', tLate],
        [leadB, 'Beta ask', tBeta],
      ],
    );

    const readMark = (id: number) =>
      (fx.db.prepare('SELECT came_to_us_at FROM leads WHERE id=?').get(id) as {
        came_to_us_at: string | null;
      }).came_to_us_at;
    assert.equal(readMark(leadA), tEarly, 'must pick earliest submission timestamp');
    assert.equal(readMark(leadB), tBeta);
    assert.equal(readMark(leadC), null, 'untouched lead remains NULL');

    // Second run changes nothing even if another raw submission exists.
    insertSub.run(
      fx.projectId,
      camp.id,
      leadC,
      'CREATED',
      'Found Only Co',
      'After backfill',
      '2026-06-05T00:00:00.000Z',
      '2026-06-05T00:00:00.000Z',
    );
    const second = applyCameToUsBackfill(fx.db, { log: () => {} });
    assert.equal(second.applied, false);
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM lead_intake').get() as { n: number }).n,
      3,
    );
    assert.equal(readMark(leadC), null);
  } finally {
    fx.dispose();
  }
});

test('2. queue order puts inquiries oldest-first ahead of found companies oldest-first, paginates without repeats or skips, and ties end on id', async () => {
  const fx = await createFixture();
  try {
    const create = async (name: string) => {
      const r = await fx.admin('post', `/projects/${fx.projectId}/leads`, { name });
      assert.equal(r.status, 201, r.text);
      return r.body.id as number;
    };
    const foundNewer = await create('Found Newer');
    const foundOlder = await create('Found Older');
    const inqLater = await create('Inquiry Later');
    const inqEarlier = await create('Inquiry Earlier');

    const upd = fx.db.prepare('UPDATE leads SET came_to_us_at=?, created_at=? WHERE id=?');
    upd.run(null, '2026-06-10T10:00:00.000Z', foundOlder);
    upd.run(null, '2026-06-11T10:00:00.000Z', foundNewer);
    upd.run('2026-06-12T08:00:00.000Z', '2026-06-12T08:00:00.000Z', inqEarlier);
    upd.run('2026-06-12T11:00:00.000Z', '2026-06-12T11:00:00.000Z', inqLater);

    const full = await fx.admin(
      'get',
      `/projects/${fx.projectId}/leads?lead_status=NEW&sort=queue&page_size=10`,
    );
    assert.equal(full.status, 200, full.text);
    const expected = [inqEarlier, inqLater, foundOlder, foundNewer];
    assert.deepEqual(
      (full.body.leads as Lead[]).map((l) => l.id),
      expected,
    );

    // Pages of size 2 never repeat or skip a row.
    const p1 = await fx.admin(
      'get',
      `/projects/${fx.projectId}/leads?lead_status=NEW&sort=queue&page_size=2&page=1`,
    );
    const p2 = await fx.admin(
      'get',
      `/projects/${fx.projectId}/leads?lead_status=NEW&sort=queue&page_size=2&page=2`,
    );
    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    const combined = [
      ...(p1.body.leads as Lead[]).map((l) => l.id),
      ...(p2.body.leads as Lead[]).map((l) => l.id),
    ];
    assert.deepEqual(combined, expected);

    // Ties on identical timestamps end on id ASC.
    const tieA = await create('Tie A');
    const tieB = await create('Tie B');
    assert.ok(tieA < tieB);
    const sameTs = '2026-06-09T09:00:00.000Z';
    upd.run(sameTs, sameTs, tieB);
    upd.run(sameTs, sameTs, tieA);
    const tied = await fx.admin(
      'get',
      `/projects/${fx.projectId}/leads?lead_status=NEW&sort=queue&page_size=10`,
    );
    assert.equal(tied.status, 200);
    assert.deepEqual(
      (tied.body.leads as Lead[]).slice(0, 2).map((l) => l.id),
      [tieA, tieB],
    );
  } finally {
    fx.dispose();
  }
});

test('3. queue sort is accepted by list and export, unknown sort is 400, default sort of other lists is unchanged', async () => {
  const fx = await createFixture();
  try {
    const a = (await fx.admin('post', `/projects/${fx.projectId}/leads`, { name: 'Older Updated' }))
      .body.id as number;
    const b = (await fx.admin('post', `/projects/${fx.projectId}/leads`, { name: 'Newer Updated' }))
      .body.id as number;
    fx.db
      .prepare('UPDATE leads SET came_to_us_at=?, updated_at=?, created_at=? WHERE id=?')
      .run('2026-06-01T08:00:00.000Z', '2026-06-01T08:00:00.000Z', '2026-06-01T08:00:00.000Z', a);
    fx.db
      .prepare('UPDATE leads SET came_to_us_at=NULL, updated_at=?, created_at=? WHERE id=?')
      .run('2026-06-15T12:00:00.000Z', '2026-06-15T12:00:00.000Z', b);

    // Default sort is still `updated` (newest updated_at first, NOT queue).
    const def = await fx.admin('get', `/projects/${fx.projectId}/leads`);
    assert.equal(def.status, 200, def.text);
    assert.deepEqual(
      (def.body.leads as Lead[]).map((l) => l.id),
      [b, a],
    );

    // sort=queue puts inquiry first.
    const queued = await fx.admin('get', `/projects/${fx.projectId}/leads?sort=queue`);
    assert.equal(queued.status, 200, queued.text);
    assert.deepEqual(
      (queued.body.leads as Lead[]).map((l) => l.id),
      [a, b],
    );

    // Export accepts sort=queue too.
    const exp = await fx.admin('get', `/projects/${fx.projectId}/leads/export?sort=queue`);
    assert.equal(exp.status, 200, exp.text);

    // Unknown sort still answers 400.
    const bad = await fx.admin('get', `/projects/${fx.projectId}/leads?sort=bogus_order`);
    assert.equal(bad.status, 400, bad.text);
  } finally {
    fx.dispose();
  }
});

test('4. Form submission sets mark and CAMPAIGN_FORM intake; duplicate on New sets mark; duplicate on Contacted adds intake only; first mark time never moves', async () => {
  const fx = await createFixture({ startMs: Date.parse('2026-06-15T10:00:00.000Z') });
  try {
    const camp = await fx.createLiveCampaign('Inbound Form');

    // New form submission creates company, sets came_to_us_at and CAMPAIGN_FORM intake row.
    await fx.submitPublicForm(camp.token, {
      company: 'Fresh Form Co',
      email: 'lead@freshform.example',
      ask: 'Need ceramic bearings for vacuum pumps.',
    });
    const freshLead = fx.db
      .prepare('SELECT id, came_to_us_at FROM leads WHERE project_id=? AND name=?')
      .get(fx.projectId, 'Fresh Form Co') as { id: number; came_to_us_at: string | null };
    assert.ok(freshLead.came_to_us_at, 'new form company must get came_to_us_at');
    const firstMark = freshLead.came_to_us_at;

    const freshIntakes = fx.db
      .prepare('SELECT how, campaign_id, submission_id, detail, created_by_id FROM lead_intake WHERE lead_id=?')
      .all(freshLead.id) as Array<{
      how: string;
      campaign_id: number | null;
      submission_id: number | null;
      detail: string;
      created_by_id: number | null;
    }>;
    assert.equal(freshIntakes.length, 1);
    assert.equal(freshIntakes[0].how, 'CAMPAIGN_FORM');
    assert.equal(freshIntakes[0].campaign_id, camp.id);
    assert.ok(freshIntakes[0].submission_id !== null);
    assert.equal(freshIntakes[0].detail, 'Need ceramic bearings for vacuum pumps.');
    assert.equal(freshIntakes[0].created_by_id, null);

    // Later duplicate submission on the same company adds a second intake row, never moves came_to_us_at.
    fx.advanceClock(3_600_000);
    await fx.submitPublicForm(camp.token, {
      company: 'Fresh Form Co',
      email: 'second@freshform.example',
      ask: 'Following up with specs.',
    });
    const afterSecond = fx.db
      .prepare('SELECT came_to_us_at FROM leads WHERE id=?')
      .get(freshLead.id) as { came_to_us_at: string | null };
    assert.equal(afterSecond.came_to_us_at, firstMark, 'first mark time must never move');
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM lead_intake WHERE lead_id=?').get(freshLead.id) as { n: number }).n,
      2,
    );

    // Duplicate form submission for an existing New company with NO mark sets it.
    const existingNew = (
      await fx.admin('post', `/projects/${fx.projectId}/leads`, {
        name: 'Database Found Co',
        contact_email: 'info@dbfound.example',
      })
    ).body.id as number;
    assert.equal(
      (fx.db.prepare('SELECT came_to_us_at FROM leads WHERE id=?').get(existingNew) as { came_to_us_at: string | null })
        .came_to_us_at,
      null,
    );
    await fx.submitPublicForm(camp.token, {
      company: 'Database Found Co',
      email: 'info@dbfound.example',
      ask: 'Please send pricing.',
    });
    const afterDupNew = fx.db
      .prepare('SELECT came_to_us_at FROM leads WHERE id=?')
      .get(existingNew) as { came_to_us_at: string | null };
    assert.ok(afterDupNew.came_to_us_at, 'duplicate on New company without mark must set it');
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM lead_intake WHERE lead_id=?').get(existingNew) as { n: number }).n,
      1,
    );

    // Duplicate form submission for a Contacted company adds an intake row and leaves mark NULL.
    const contacted = (
      await fx.admin('post', `/projects/${fx.projectId}/leads`, {
        name: 'Already Contacted Co',
        contact_email: 'buyer@contacted.example',
      })
    ).body.id as number;
    fx.setStageDirect(contacted, 'CONTACTED');
    await fx.submitPublicForm(camp.token, {
      company: 'Already Contacted Co',
      email: 'buyer@contacted.example',
      ask: 'Saw your ad too.',
    });
    const afterDupContacted = fx.db
      .prepare('SELECT came_to_us_at FROM leads WHERE id=?')
      .get(contacted) as { came_to_us_at: string | null };
    assert.equal(afterDupContacted.came_to_us_at, null, 'Contacted company must not be marked');
    const contactedIntakes = fx.db
      .prepare('SELECT how, detail FROM lead_intake WHERE lead_id=?')
      .all(contacted) as Array<{ how: string; detail: string }>;
    assert.equal(contactedIntakes.length, 1);
    assert.equal(contactedIntakes[0].how, 'CAMPAIGN_FORM');
    assert.equal(contactedIntakes[0].detail, 'Saw your ad too.');
    fx.db.close();
    const restarted = openDatabase(fx.dir).db;
    try {
      assert.equal(restarted.prepare('SELECT came_to_us_at FROM leads WHERE project_id=? AND id=?')
        .pluck().get(fx.projectId, contacted), null);
    } finally {
      restarted.close();
    }
  } finally {
    fx.dispose();
  }
});

test('5. 1.4 phone, email and typed-in inquiries each set came_to_us_at and lead_intake with right how and created_by_id', async () => {
  const fx = await createFixture();
  try {
    const bda = await fx.createUser('intake-bda', 'Nadia BDA', 'researcher');
    const cases: Array<{
      way: 'phone' | 'email' | 'hand';
      expectedHow: 'PHONE' | 'EMAIL' | 'TYPED';
      name: string;
      ask: string;
    }> = [
      { way: 'phone', expectedHow: 'PHONE', name: 'Phone Inquiry Co', ask: 'Called about bearings.' },
      { way: 'email', expectedHow: 'EMAIL', name: 'Email Inquiry Co', ask: 'Emailed our sales box.' },
      { way: 'hand', expectedHow: 'TYPED', name: 'Typed Inquiry Co', ask: 'Met at Hannover Messe.' },
    ];

    for (const item of cases) {
      const res = await bda.call('post', `/projects/${fx.projectId}/leads`, {
        name: item.name,
        contact_phone: '+49 89 555 0100',
        intake: { channel: 'inquiry', way: item.way, ask: item.ask },
      });
      assert.equal(res.status, 201, res.text);
      assert.ok(res.body.came_to_us_at, `${item.way} inquiry must set came_to_us_at`);

      const rows = fx.db
        .prepare('SELECT how, detail, created_by_id FROM lead_intake WHERE project_id=? AND lead_id=?')
        .all(fx.projectId, res.body.id) as Array<{
        how: string;
        detail: string;
        created_by_id: number | null;
      }>;
      assert.equal(rows.length, 1);
      assert.equal(rows[0].how, item.expectedHow);
      assert.equal(rows[0].detail, item.ask);
      assert.equal(rows[0].created_by_id, bda.id);
    }
  } finally {
    fx.dispose();
  }
});

test('6. PUT .../came-to-us enforces access, 409 on Contacted, writes audit, and leaves revision and qualification unchanged', async () => {
  const fx = await createFixture();
  try {
    const ownerBda = await fx.createUser('owner-bda', 'Owner BDA', 'researcher', [fx.projectId]);
    const otherBda = await fx.createUser('other-bda', 'Other BDA', 'researcher', [fx.projectId]);
    const outsider = await fx.createUser('outsider-bda', 'Outsider', 'researcher', [
      fx.otherProjectId,
    ]);
    const sales = await fx.createUser('sales-user', 'Omar Sales', 'sales', [fx.projectId]);

    const leadRes = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Toggle Target Co',
      assign_to: ownerBda.id,
    });
    assert.equal(leadRes.status, 201, leadRes.text);
    const leadId = leadRes.body.id as number;

    // Seed a score/status/revision to confirm PUT never touches them.
    fx.db
      .prepare("UPDATE leads SET status='QUALIFIED', score=82, revision=3 WHERE id=?")
      .run(leadId);

    // Non-member -> 404.
    assert.equal(
      (
        await outsider.call('put', `/projects/${fx.projectId}/leads/${leadId}/came-to-us`, {
          came_to_us: true,
        })
      ).status,
      404,
    );

    // Sales -> 403.
    assert.equal(
      (
        await sales.call('put', `/projects/${fx.projectId}/leads/${leadId}/came-to-us`, {
          came_to_us: true,
        })
      ).status,
      403,
    );

    // Another BDA -> 403.
    assert.equal(
      (
        await otherBda.call('put', `/projects/${fx.projectId}/leads/${leadId}/came-to-us`, {
          came_to_us: true,
        })
      ).status,
      403,
    );

    // Invalid body -> 400.
    assert.equal(
      (
        await fx.admin('put', `/projects/${fx.projectId}/leads/${leadId}/came-to-us`, {
          came_to_us: 'yes',
        })
      ).status,
      400,
    );

    // Owning BDA -> 200 (marks true).
    const bdaMark = await ownerBda.call(
      'put',
      `/projects/${fx.projectId}/leads/${leadId}/came-to-us`,
      { came_to_us: true },
    );
    assert.equal(bdaMark.status, 200, bdaMark.text);
    assert.ok(bdaMark.body.came_to_us_at);
    assert.equal(bdaMark.body.revision, 3);
    assert.equal(bdaMark.body.status, 'QUALIFIED');
    assert.equal(bdaMark.body.score, 82);

    // Manager -> 200 (clears to false).
    const mgrClear = await fx.admin(
      'put',
      `/projects/${fx.projectId}/leads/${leadId}/came-to-us`,
      { came_to_us: false },
    );
    assert.equal(mgrClear.status, 200, mgrClear.text);
    assert.equal(mgrClear.body.came_to_us_at, null);
    assert.equal(mgrClear.body.revision, 3);
    assert.equal(mgrClear.body.status, 'QUALIFIED');
    assert.equal(mgrClear.body.score, 82);

    // Audit lines written with action lead.came_to_us_changed.
    const audits = fx.db
      .prepare("SELECT actor, detail FROM audit_events WHERE project_id=? AND action='lead.came_to_us_changed' ORDER BY id")
      .all(fx.projectId) as Array<{ actor: string; detail: string }>;
    assert.equal(audits.length, 2);
    assert.equal(audits[0].actor, 'Owner BDA');
    assert.equal(audits[1].actor, 'Manager Lead');

    // Contacted company -> 409.
    fx.setStageDirect(leadId, 'CONTACTED');
    const onContacted = await fx.admin(
      'put',
      `/projects/${fx.projectId}/leads/${leadId}/came-to-us`,
      { came_to_us: true },
    );
    assert.equal(onContacted.status, 409, onContacted.text);
  } finally {
    fx.dispose();
  }
});

test('7. GET .../intake allows members (incl. Sales), 404 for non-member or wrong project, and erases details on DELETE .../contact', async () => {
  const fx = await createFixture();
  try {
    const bda = await fx.createUser('read-bda', 'Read BDA', 'researcher', [fx.projectId]);
    const sales = await fx.createUser('read-sales', 'Read Sales', 'sales', [fx.projectId]);
    const outsider = await fx.createUser('read-outsider', 'Outsider', 'researcher', [
      fx.otherProjectId,
    ]);
    const camp = await fx.createLiveCampaign('Detail Erasure Campaign');

    await fx.submitPublicForm(camp.token, {
      company: 'Erase Me Co',
      email: 'personal@eraseme.example',
      ask: 'My direct mobile is +971 50 123 4567.',
    });
    const leadId = (
      fx.db
        .prepare('SELECT id FROM leads WHERE project_id=? AND name=?')
        .get(fx.projectId, 'Erase Me Co') as { id: number }
    ).id;

    // Members (Manager, BDA, Sales) get 200 newest-first.
    for (const caller of [fx.admin, bda.call, sales.call]) {
      const res = await caller('get', `/projects/${fx.projectId}/leads/${leadId}/intake`);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.body.length, 1);
      assert.equal(res.body[0].how, 'CAMPAIGN_FORM');
      assert.equal(res.body[0].campaign_name, 'Detail Erasure Campaign');
      // Sales sees contact details once the company is qualified.
      assert.equal(res.body[0].detail, caller === sales.call
        ? 'My direct mobile is [redacted].' : 'My direct mobile is +971 50 123 4567.');
    }

    // Non-member -> 404.
    assert.equal(
      (await outsider.call('get', `/projects/${fx.projectId}/leads/${leadId}/intake`)).status,
      404,
    );

    // Another project's lead -> 404.
    assert.equal(
      (await fx.admin('get', `/projects/${fx.otherProjectId}/leads/${leadId}/intake`)).status,
      404,
    );

    // Erase contact -> intake details come back empty.
    const erased = await fx.admin('delete', `/projects/${fx.projectId}/leads/${leadId}/contact`);
    assert.equal(erased.status, 200, erased.text);

    const afterErase = await bda.call('get', `/projects/${fx.projectId}/leads/${leadId}/intake`);
    assert.equal(afterErase.status, 200, afterErase.text);
    assert.equal(afterErase.body.length, 1);
    assert.equal(afterErase.body[0].detail, '');
  } finally {
    fx.dispose();
  }
});

test('8. Manager No person yet and BDA Check these companies return inquiries first, and BDA sees only their own companies', async () => {
  const fx = await createFixture();
  try {
    const bdaA = await fx.createUser('bda-a', 'Asma', 'researcher', [fx.projectId]);
    const bdaB = await fx.createUser('bda-b', 'Shahmin', 'researcher', [fx.projectId]);

    // Unowned (No person yet): 1 found earlier, 1 inquiry later -> inquiry must come first.
    const unownedFound = (
      await fx.admin('post', `/projects/${fx.projectId}/leads`, { name: 'Unowned Found' })
    ).body.id as number;
    fx.db
      .prepare('UPDATE leads SET created_at=? WHERE id=?')
      .run('2026-06-01T08:00:00.000Z', unownedFound);

    const unownedInq = (
      await fx.admin('post', `/projects/${fx.projectId}/leads`, {
        name: 'Unowned Inquiry',
        contact_phone: '+971 4 555 0111',
        intake: { channel: 'inquiry', way: 'phone', ask: 'Please call back.' },
      })
    ).body.id as number;

    const noPerson = await fx.admin('get', `/projects/${fx.projectId}/no-person-yet`);
    assert.equal(noPerson.status, 200, noPerson.text);
    assert.deepEqual(
      (noPerson.body.leads as Lead[]).map((l) => l.id),
      [unownedInq, unownedFound],
    );

    // BDA A's Check these companies: 1 found assigned to A, 1 inquiry assigned to A, 1 inquiry assigned to B.
    const aFound = (
      await fx.admin('post', `/projects/${fx.projectId}/leads`, {
        name: 'A Found',
        assign_to: bdaA.id,
      })
    ).body.id as number;
    fx.db
      .prepare('UPDATE leads SET created_at=? WHERE id=?')
      .run('2026-06-01T08:00:00.000Z', aFound);

    const aInq = (
      await fx.admin('post', `/projects/${fx.projectId}/leads`, {
        name: 'A Inquiry',
        contact_email: 'a@example.com',
        intake: { channel: 'inquiry', way: 'email', ask: 'Quote needed' },
        assign_to: bdaA.id,
      })
    ).body.id as number;

    const bInq = (
      await fx.admin('post', `/projects/${fx.projectId}/leads`, {
        name: 'B Inquiry',
        contact_email: 'b@example.com',
        intake: { channel: 'inquiry', way: 'email', ask: 'Other BDA quote' },
        assign_to: bdaB.id,
      })
    ).body.id as number;

    const bdaACheck = await bdaA.call(
      'get',
      `/projects/${fx.projectId}/leads?lead_status=ASSIGNED&assignee=me&sort=queue`,
    );
    assert.equal(bdaACheck.status, 200, bdaACheck.text);
    const aIds = (bdaACheck.body.leads as Lead[]).map((l) => l.id);
    assert.deepEqual(aIds, [aInq, aFound]);
    assert.ok(!aIds.includes(bInq), 'BDA must see only their own companies');
  } finally {
    fx.dispose();
  }
});

test('9. came_to_us count equals the number of marked rows in the view', async () => {
  const fx = await createFixture();
  try {
    const bda = await fx.createUser('count-bda', 'Count BDA', 'researcher', [fx.projectId]);

    // 2 unowned inquiries + 1 unowned found = total 3, came_to_us 2
    await fx.admin('post', `/projects/${fx.projectId}/leads`, { name: 'Plain Unowned' });
    await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Inq Unowned 1',
      contact_phone: '+971 4 555 0101',
      intake: { channel: 'inquiry', way: 'phone', ask: 'Call 1' },
    });
    await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Inq Unowned 2',
      contact_email: 'inq2@example.com',
      intake: { channel: 'inquiry', way: 'email', ask: 'Mail 2' },
    });

    // 1 assigned inquiry + 2 assigned found = total 3, came_to_us 1
    await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Assigned Found 1',
      assign_to: bda.id,
    });
    await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Assigned Found 2',
      assign_to: bda.id,
    });
    await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Assigned Inq 1',
      contact_phone: '+971 4 555 0102',
      intake: { channel: 'inquiry', way: 'hand', ask: 'Met at booth' },
      assign_to: bda.id,
    });

    const noPerson = await fx.admin('get', `/projects/${fx.projectId}/no-person-yet`);
    assert.equal(noPerson.status, 200);
    assert.equal(noPerson.body.total, 3);
    assert.equal(noPerson.body.came_to_us, 2);

    const listNew = await fx.admin(
      'get',
      `/projects/${fx.projectId}/leads?lead_status=NEW&sort=queue`,
    );
    assert.equal(listNew.status, 200);
    assert.equal(listNew.body.total, 3);
    assert.equal(listNew.body.came_to_us, 2);

    const bdaCheck = await bda.call(
      'get',
      `/projects/${fx.projectId}/leads?lead_status=ASSIGNED&assignee=me&sort=queue`,
    );
    assert.equal(bdaCheck.status, 200);
    assert.equal(bdaCheck.body.total, 3);
    assert.equal(bdaCheck.body.came_to_us, 1);
  } finally {
    fx.dispose();
  }
});

test('10. Deleting a lead deletes its intake rows; deleting the project leaves no orphan', async () => {
  const fx = await createFixture();
  try {
    const camp = await fx.createLiveCampaign('Delete Cleanup Campaign');
    await fx.submitPublicForm(camp.token, {
      company: 'Delete Lead Co',
      email: 'del@lead.example',
      ask: 'Lead to delete',
    });
    await fx.submitPublicForm(camp.token, {
      company: 'Delete Project Co',
      email: 'del@project.example',
      ask: 'Project to delete',
    });

    const leadOne = (
      fx.db
        .prepare('SELECT id FROM leads WHERE project_id=? AND name=?')
        .get(fx.projectId, 'Delete Lead Co') as { id: number }
    ).id;
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM lead_intake WHERE lead_id=?').get(leadOne) as { n: number }).n,
      1,
    );

    // Delete single lead -> cascades lead_intake rows.
    const delLead = await fx.admin('delete', `/projects/${fx.projectId}/leads/${leadOne}`);
    assert.equal(delLead.status, 200, delLead.text);
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM lead_intake WHERE lead_id=?').get(leadOne) as { n: number }).n,
      0,
    );
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM lead_intake WHERE project_id=?').get(fx.projectId) as { n: number }).n,
      1,
    );

    // Delete whole project -> removes remaining intake rows cleanly with no orphans.
    const delProject = await fx.admin('delete', `/projects/${fx.projectId}`, {
      confirm_name: 'Intake Queue Project',
    });
    assert.equal(delProject.status, 200, delProject.text);
    assert.equal(
      (fx.db.prepare('SELECT COUNT(*) n FROM lead_intake WHERE project_id=?').get(fx.projectId) as { n: number }).n,
      0,
    );
    assert.deepEqual(fx.db.pragma('foreign_key_check'), []);
  } finally {
    fx.dispose();
  }
});

test('11. UI render: chip present while New or Assigned, absent when Contacted; Waiting and time use viewer time zone', () => {
  const baseLead = {
    id: 1,
    project_id: 1,
    name: 'Warm Inquiry Co',
    stage: 'NEW' as Stage,
    came_to_us_at: '2026-06-15T06:05:00.000Z', // 10:05 Asia/Dubai (UTC+4), 02:05 America/New_York (UTC-4)
    latest_intake: {
      how: 'CAMPAIGN_FORM' as const,
      detail: 'A'.repeat(140),
      campaign_name: 'Summer',
      created_at: '2026-06-15T06:05:00.000Z',
    },
  };

  // Present on NEW.
  const htmlNew = renderToStaticMarkup(React.createElement(CameToUsChip, { lead: baseLead }));
  assert.match(htmlNew, /They came to us/);

  // Present on ASSIGNED.
  const htmlAssigned = renderToStaticMarkup(
    React.createElement(CameToUsChip, { lead: { ...baseLead, stage: 'ASSIGNED' } }),
  );
  assert.match(htmlAssigned, /They came to us/);

  // Absent on CONTACTED (and later).
  const htmlContacted = renderToStaticMarkup(
    React.createElement(CameToUsChip, { lead: { ...baseLead, stage: 'CONTACTED' } }),
  );
  assert.equal(htmlContacted, '');

  // Row meta at 11:05Z (5 hours after 06:05Z):
  // - In Asia/Dubai (UTC+4): 10:05 to 15:05 = 5 working hours (>= 4h -> overdue warning style!)
  // - In America/New_York (UTC-4): 02:05 to 07:05 = 0 working hours (< 4h -> not overdue!)
  const nowMs = Date.parse('2026-06-15T11:05:00.000Z');
  const dubaiHtml = renderToStaticMarkup(
    React.createElement(CameToUsRowMeta, {
      lead: baseLead,
      nowMs,
      timeZone: 'Asia/Dubai',
    }),
  );
  const nyHtml = renderToStaticMarkup(
    React.createElement(CameToUsRowMeta, {
      lead: baseLead,
      nowMs,
      timeZone: 'America/New_York',
    }),
  );

  assert.match(dubaiHtml, /They came to us/);
  assert.match(dubaiHtml, /Campaign form · 10:05/);
  assert.match(dubaiHtml, /Waiting 5 h/);
  assert.match(dubaiHtml, /is-overdue/);
  // Excerpt shortened to 120 chars (119 'A' + ellipsis).
  assert.ok(dubaiHtml.includes('A'.repeat(119) + '…'));
  assert.ok(!dubaiHtml.includes('A'.repeat(120)));

  assert.match(nyHtml, /Campaign form · 02:05/);
  assert.match(nyHtml, /Waiting 5 h/);
  assert.doesNotMatch(nyHtml, /is-overdue/);

  // Absent on CONTACTED in CameToUsRowMeta too (no chip anywhere once Contacted).
  const contactedMeta = renderToStaticMarkup(
    React.createElement(CameToUsRowMeta, {
      lead: { ...baseLead, stage: 'CONTACTED' },
      nowMs,
      timeZone: 'Asia/Dubai',
    }),
  );
  assert.doesNotMatch(contactedMeta, /They came to us/);
});
