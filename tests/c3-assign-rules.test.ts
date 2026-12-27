import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { runDailyShares } from '../server/daily-share';
import { splitDay } from '../server/daily-share-split';
import { evenPercents, rescalePercents } from '../shared/assign-rules';
import { openDatabase } from '../server/database';
import { currentStage } from '../server/stages';
import type { Generate } from '../server/ai';
import type { Role } from '../shared/roles';

const adminPassword = 'Disposable-c3-rules-admin-2026!';
const memberPassword = 'Disposable-c3-rules-member-2026!';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface Caller {
  id: number;
  agent: ReturnType<typeof request.agent>;
  csrf: string;
  call: (method: HttpMethod, url: string, body?: object) => request.Test;
}

async function createFixture(clock?: () => number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-assign-rules-'));
  const instance = createApp({ dataDir: dir, generate: noAi, runJobs: false, clock });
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
    username: 'c3-rules-admin',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin: Caller = {
    id: setup.body.user.id as number,
    agent: adminAgent,
    csrf: setup.body.csrf_token as string,
    call: makeCall(adminAgent, setup.body.csrf_token as string),
  };

  const projRes = await admin.call('post', '/projects', { name: 'Rules Project' });
  assert.equal(projRes.status, 201, projRes.text);
  const projectId = projRes.body.id as number;

  const otherProjRes = await admin.call('post', '/projects', { name: 'Other Project' });
  assert.equal(otherProjRes.status, 201, otherProjRes.text);
  const otherProjectId = otherProjRes.body.id as number;

  async function createUser(
    username: string,
    name: string,
    role: Role,
    projectIds: number[] = [projectId],
  ): Promise<Caller> {
    const res = await admin.call('post', '/users', {
      name,
      username,
      password: memberPassword,
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (projectIds.length > 0 && role !== 'admin') {
      const grant = await admin.call('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(grant.status, 200, grant.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCall(agent, '')('post', '/auth/login', {
      username,
      password: memberPassword,
    });
    assert.equal(login.status, 200, login.text);
    return {
      id,
      agent,
      csrf: login.body.csrf_token as string,
      call: makeCall(agent, login.body.csrf_token as string),
    };
  }

  return {
    ...instance,
    dir,
    admin,
    projectId,
    otherProjectId,
    createUser,
    cleanup() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('assignment rules: access control by role, View as read-only, and archived project', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const bda = await fx.createUser('bda1', 'Asma BDA', 'researcher', [fx.projectId]);
  const sales = await fx.createUser('sales1', 'Sam Sales', 'sales', [fx.projectId]);

  // BDA and Sales are refused 403 on all assignment rules routes.
  for (const caller of [bda, sales]) {
    assert.equal((await caller.call('get', `/projects/${fx.projectId}/assignment-rules`)).status, 403);
    assert.equal(
      (
        await caller.call('post', `/projects/${fx.projectId}/assignment-rules`, {
          name: 'Rule 1',
          conditions: { country: 'Germany' },
          target_type: 'person',
          target_account_id: bda.id,
        })
      ).status,
      403,
    );
    assert.equal(
      (await caller.call('get', `/projects/${fx.projectId}/assignment-rules/preview`)).status,
      403,
    );
    assert.equal(
      (
        await caller.call('post', `/projects/${fx.projectId}/assignment-rules/apply`, {
          confirm: true,
        })
      ).status,
      403,
    );
  }

  // Manager can create and list rules.
  const created = await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules`, {
    name: 'Germany to Asma',
    conditions: { country: 'Germany' },
    target_type: 'person',
    target_account_id: bda.id,
  });
  assert.equal(created.status, 201, created.text);
  const ruleId = created.body.id as number;

  // Unknown project answers 404.
  assert.equal((await fx.admin.call('get', '/projects/999999/assignment-rules')).status, 404);

  // View as is read-only: GET works, writes answer 403.
  const startViewAs = await fx.admin.call('post', '/admin/view-as', { account_id: bda.id });
  assert.equal(startViewAs.status, 200, startViewAs.text);
  assert.equal((await fx.admin.call('get', `/projects/${fx.projectId}/assignment-rules`)).status, 200);
  assert.equal(
    (await fx.admin.call('get', `/projects/${fx.projectId}/assignment-rules/preview`)).status,
    200,
  );
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules`, {
        name: 'Blocked in view-as',
        conditions: { country: 'France' },
        target_type: 'leave_unassigned',
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fx.admin.call('put', `/projects/${fx.projectId}/assignment-rules/${ruleId}`, {
        name: 'Blocked edit',
        enabled: false,
        conditions: { country: 'Germany' },
        target_type: 'person',
        target_account_id: bda.id,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules/apply`, {
        confirm: true,
      })
    ).status,
    403,
  );
  await fx.admin.call('delete', '/admin/view-as');

  // Archived project is read-only: GET 200, writes 409.
  const arch = await fx.admin.call('post', `/projects/${fx.projectId}/archive`, {});
  assert.equal(arch.status, 200, arch.text);
  assert.equal((await fx.admin.call('get', `/projects/${fx.projectId}/assignment-rules`)).status, 200);
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules`, {
        name: 'Blocked when archived',
        conditions: { country: 'France' },
        target_type: 'leave_unassigned',
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules/apply`, {
        confirm: true,
      })
    ).status,
    409,
  );
});

test('assignment rules: ordered matching, all conditions, leave_unassigned, fewest_open, and fall-through when person loses access', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const asma = await fx.createUser('asma', 'Asma', 'researcher', [fx.projectId]);
  const shahmin = await fx.createUser('shahmin', 'Shahmin', 'researcher', [fx.projectId]);
  const zara = await fx.createUser('zara', 'Zara', 'researcher', [fx.projectId]);

  // Create a brand for brand condition testing.
  const brandRes = await fx.admin.call('post', '/brands', {
    name: 'Brand Alpha',
    services: ['SEO', 'Web'],
    colour: '#0f6e6a',
  });
  assert.equal(brandRes.status, 201, brandRes.text);
  const brandId = brandRes.body.id as number;

  // Create rules:
  // 1. Inbound (came_to_us) -> Asma
  const r1 = await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules`, {
    name: 'Inbound to Asma',
    conditions: { came_to_us: true },
    target_type: 'person',
    target_account_id: asma.id,
  });
  assert.equal(r1.status, 201, r1.text);

  // 2. Germany + Manufacturing -> leave unassigned (stops fall-through)
  const r2 = await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules`, {
    name: 'German Mfg Hold',
    conditions: { country: 'Germany', industry: 'Manufacturing' },
    target_type: 'leave_unassigned',
  });
  assert.equal(r2.status, 201, r2.text);

  // 3. Germany -> Zara (will lose project access later and fall through)
  const r3 = await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules`, {
    name: 'Germany to Zara',
    conditions: { country: 'Germany' },
    target_type: 'person',
    target_account_id: zara.id,
  });
  assert.equal(r3.status, 201, r3.text);

  // 4. Catch-all Germany -> fewest open among Asma and Shahmin
  const r4 = await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules`, {
    name: 'Germany pool',
    conditions: { country: 'Germany' },
    target_type: 'fewest_open',
    target_account_ids: [asma.id, shahmin.id],
  });
  assert.equal(r4.status, 201, r4.text);

  // 5. Brand Alpha -> Shahmin
  const r5 = await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules`, {
    name: 'Brand Alpha to Shahmin',
    conditions: { brand_id: brandId },
    target_type: 'person',
    target_account_id: shahmin.id,
  });
  assert.equal(r5.status, 201, r5.text);

  // Manual creation: inbound inquiry -> matches Rule 1 -> Asma, stage ASSIGNED, audited & notified.
  const lead1 = await fx.admin.call('post', `/projects/${fx.projectId}/leads`, {
    name: 'Inbound Corp',
    country: 'Germany',
    industry: 'Manufacturing',
    contact_email: 'hello@inbound-corp.example',
    intake: { channel: 'inquiry', way: 'email', ask: 'Need a quote' },
  });
  assert.equal(lead1.status, 201, lead1.text);
  assert.equal(lead1.body.assigned_to, asma.id);
  assert.equal(currentStage(fx.db, fx.projectId, lead1.body.id), 'ASSIGNED');
  const notifCount = (
    fx.db
      .prepare("SELECT COUNT(*) n FROM notifications WHERE account_id=? AND lead_id=? AND kind='assignment'")
      .get(asma.id, lead1.body.id) as { n: number }
  ).n;
  assert.equal(notifCount, 1);

  // Manual creation: Germany + Manufacturing (not inbound) -> matches Rule 2 (leave_unassigned) -> stays unassigned!
  const lead2 = await fx.admin.call('post', `/projects/${fx.projectId}/leads`, {
    name: 'German Factory GmbH',
    country: 'Germany',
    industry: 'Precision Manufacturing',
  });
  assert.equal(lead2.status, 201, lead2.text);
  assert.equal(lead2.body.assigned_to, null);
  assert.equal(currentStage(fx.db, fx.projectId, lead2.body.id), 'NEW');

  // Remove Zara from the project -> Rule 3 falls through to Rule 4 (fewest_open among Asma [1] and Shahmin [0]) -> Shahmin!
  await fx.admin.call('put', `/users/${zara.id}/projects`, { project_ids: [fx.otherProjectId] });
  const lead3 = await fx.admin.call('post', `/projects/${fx.projectId}/leads`, {
    name: 'Berlin Software AG',
    country: 'Germany',
    industry: 'Software',
  });
  assert.equal(lead3.status, 201, lead3.text);
  assert.equal(lead3.body.assigned_to, shahmin.id);
  assert.equal(currentStage(fx.db, fx.projectId, lead3.body.id), 'ASSIGNED');

  // Test-with-a-company endpoint is read-only and reports skipped rules.
  const testRes = await fx.admin.call(
    'get',
    `/projects/${fx.projectId}/assignment-rules/test?lead_id=${lead3.body.id}`,
  );
  assert.equal(testRes.status, 200, testRes.text);
  assert.equal(testRes.body.matched, true);
  assert.equal(testRes.body.rule_id, r4.body.id);
  assert.equal(testRes.body.skipped_rules.length, 1);
  assert.equal(testRes.body.skipped_rules[0].rule_id, r3.body.id);

  // Reorder rules and verify new order persists.
  const reorder = await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules/reorder`, {
    rule_ids: [r5.body.id, r1.body.id, r2.body.id, r3.body.id, r4.body.id],
  });
  assert.equal(reorder.status, 200, reorder.text);
  assert.equal(reorder.body.rules[0].id, r5.body.id);

  // Import runs assignment rules automatically when no explicit assign_to/assign_mode was chosen.
  const csv = 'Company Name,Country,Industry\nMunich Tech GmbH,Germany,Software\n';
  const imported = await fx.admin.agent
    .post(`/api/projects/${fx.projectId}/leads/import`)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', fx.admin.csrf)
    .attach('file', Buffer.from(csv), 'leads.csv');
  assert.equal(imported.status, 200, imported.text);
  const importedId = imported.body.created_ids[0] as number;
  const importedLead = fx.db
    .prepare('SELECT assigned_to FROM leads WHERE id=?')
    .get(importedId) as { assigned_to: number | null };
  // Asma and Shahmin both had 1 open company; tie-break by name puts Asma first.
  assert.equal(importedLead.assigned_to, asma.id);
  assert.equal(currentStage(fx.db, fx.projectId, importedId), 'ASSIGNED');
});

test('assignment rules: preview and confirm-before-change for unassigned companies', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const asma = await fx.createUser('asma2', 'Asma', 'researcher', [fx.projectId]);
  const shahmin = await fx.createUser('shahmin2', 'Shahmin', 'researcher', [fx.projectId]);

  // Add unassigned companies BEFORE creating rules.
  const l1 = (
    await fx.admin.call('post', `/projects/${fx.projectId}/leads`, {
      name: 'Alpha DE',
      country: 'Germany',
    })
  ).body.id as number;
  const l2 = (
    await fx.admin.call('post', `/projects/${fx.projectId}/leads`, {
      name: 'Beta DE',
      country: 'Germany',
    })
  ).body.id as number;
  const l3 = (
    await fx.admin.call('post', `/projects/${fx.projectId}/leads`, {
      name: 'Gamma FR',
      country: 'France',
    })
  ).body.id as number;

  // Create rule: Germany -> fewest_open among Asma & Shahmin.
  await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules`, {
    name: 'Germany split',
    conditions: { country: 'Germany' },
    target_type: 'fewest_open',
    target_account_ids: [asma.id, shahmin.id],
  });

  // Preview writes NOTHING.
  const preview = await fx.admin.call('get', `/projects/${fx.projectId}/assignment-rules/preview`);
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.total_unassigned, 3);
  assert.equal(preview.body.to_assign_count, 2);
  assert.equal(preview.body.no_match_count, 1);
  assert.ok(preview.body.fingerprint);

  // Verify DB unchanged after preview.
  for (const id of [l1, l2, l3]) {
    const row = fx.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(id) as {
      assigned_to: number | null;
    };
    assert.equal(row.assigned_to, null);
  }

  // Apply without confirm: true is refused (400).
  const noConfirm = await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules/apply`, {
    confirm: false,
    fingerprint: preview.body.fingerprint,
  });
  assert.equal(noConfirm.status, 400);

  // Apply with stale fingerprint is refused (409).
  const stale = await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules/apply`, {
    confirm: true,
    fingerprint: 'stale-fingerprint',
  });
  assert.equal(stale.status, 409);

  // Confirm with valid fingerprint applies both assignments evenly (Asma 1, Shahmin 1) and leaves France unassigned.
  const applied = await fx.admin.call('post', `/projects/${fx.projectId}/assignment-rules/apply`, {
    confirm: true,
    fingerprint: preview.body.fingerprint,
  });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.body.assigned, 2);

  const row1 = fx.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(l1) as { assigned_to: number | null };
  const row2 = fx.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(l2) as { assigned_to: number | null };
  const row3 = fx.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(l3) as { assigned_to: number | null };
  assert.equal(row1.assigned_to, asma.id);
  assert.equal(row2.assigned_to, shahmin.id);
  assert.equal(row3.assigned_to, null);
  assert.equal(currentStage(fx.db, fx.projectId, l1), 'ASSIGNED');
  assert.equal(currentStage(fx.db, fx.projectId, l2), 'ASSIGNED');
  assert.equal(currentStage(fx.db, fx.projectId, l3), 'NEW');

  // Confirm went through applyAssignment: notifications, audit_events and lead_status_events written.
  const assignNotifs = fx.db
    .prepare(
      "SELECT account_id FROM notifications WHERE project_id=? AND kind='assignment' ORDER BY account_id",
    )
    .all(fx.projectId) as Array<{ account_id: number }>;
  assert.deepEqual(
    assignNotifs.map((n) => n.account_id),
    [asma.id, shahmin.id].sort((a, b) => a - b),
  );
  const assignAudit = fx.db
    .prepare("SELECT detail FROM audit_events WHERE project_id=? AND action='leads.assigned' ORDER BY id DESC LIMIT 1")
    .get(fx.projectId) as { detail: string } | undefined;
  assert.ok(assignAudit?.detail.includes('assigned by rules'));
});

test('assignment rules: run on every creation path (manual, extension, import, discovery, hosted form, website form)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-rules-paths-'));
  let clockMs = Date.parse('2026-06-15T10:00:00.000Z');
  const origin = 'https://rules-paths.example.com';
  const host = 'rules-paths.example.com';
  const instance = createApp({
    dataDir: dir,
    origin,
    generate: noAi,
    runJobs: false,
    clock: () => clockMs,
  });
  t.after(() => {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const makeCall =
    (agent: ReturnType<typeof request.agent>, csrf: string) =>
    (method: HttpMethod, url: string, body?: object) => {
      const r = agent[method]('/api' + url)
        .set('Host', host)
        .set('Origin', origin)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };

  const adminAgent = request.agent(instance.app);
  const setup = await makeCall(adminAgent, '')('post', '/auth/setup', {
    name: 'Manager Paths',
    username: 'mgr_paths',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const csrf = setup.body.csrf_token as string;
  const admin = makeCall(adminAgent, csrf);

  const proj = await admin('post', '/projects', { name: 'All Paths Project' });
  const projectId = proj.body.id as number;

  const mkBda = async (username: string, name: string) => {
    const u = await admin('post', '/users', { name, username, password: memberPassword, role: 'researcher' });
    assert.equal(u.status, 201);
    await admin('put', `/users/${u.body.id}/projects`, { project_ids: [projectId] });
    return u.body.id as number;
  };

  const bdaDe = await mkBda('bda_de', 'German BDA');
  const bdaInbound = await mkBda('bda_in', 'Inbound BDA');
  const bdaFallback = await mkBda('bda_fb', 'Fallback BDA');

  // Rules:
  // 1. came_to_us=true -> bdaInbound
  // 2. country=Germany -> bdaDe
  // 3. catch-all (empty conditions) -> bdaFallback
  await admin('post', `/projects/${projectId}/assignment-rules`, {
    name: 'Inbound first',
    conditions: { came_to_us: true },
    target_type: 'person',
    target_account_id: bdaInbound,
  });
  await admin('post', `/projects/${projectId}/assignment-rules`, {
    name: 'Germany',
    conditions: { country: 'Germany' },
    target_type: 'person',
    target_account_id: bdaDe,
  });
  await admin('post', `/projects/${projectId}/assignment-rules`, {
    name: 'Default fallback',
    conditions: {},
    target_type: 'person',
    target_account_id: bdaFallback,
  });

  // 1. Manual creation
  const manualRes = await admin('post', `/projects/${projectId}/leads`, {
    name: 'Manual DE GmbH',
    country: 'Germany',
  });
  assert.equal(manualRes.status, 201, manualRes.text);
  assert.equal(manualRes.body.assigned_to, bdaDe);
  assert.equal(currentStage(instance.db, projectId, manualRes.body.id), 'ASSIGNED');

  // 2. Chrome extension creation
  const extRes = await adminAgent
    .post(`/api/projects/${projectId}/leads`)
    .set('Host', host)
    .set('Origin', origin)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', csrf)
    .set('X-Innovista-Capture', 'chrome')
    .send({ name: 'Extension DE GmbH', country: 'Germany' });
  assert.equal(extRes.status, 201, extRes.text);
  assert.equal(extRes.body.assigned_to, bdaDe);
  assert.equal(extRes.body.created_via, 'extension');
  assert.equal(currentStage(instance.db, projectId, extRes.body.id), 'ASSIGNED');

  // 3. CSV import creation
  const csvBody = 'Company,Country,Website\nImported DE GmbH,Germany,https://imported-de.example\nImported UK Ltd,UK,https://imported-uk.example\n';
  const impRes = await adminAgent
    .post(`/api/projects/${projectId}/leads/import`)
    .set('Host', host)
    .set('Origin', origin)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', csrf)
    .attach('file', Buffer.from(csvBody, 'utf8'), 'leads.csv');
  assert.equal(impRes.status, 200, impRes.text);
  const impDe = instance.db
    .prepare('SELECT id, assigned_to FROM leads WHERE project_id=? AND name=?')
    .get(projectId, 'Imported DE GmbH') as { id: number; assigned_to: number | null };
  const impUk = instance.db
    .prepare('SELECT id, assigned_to FROM leads WHERE project_id=? AND name=?')
    .get(projectId, 'Imported UK Ltd') as { id: number; assigned_to: number | null };
  assert.equal(impDe.assigned_to, bdaDe);
  assert.equal(impUk.assigned_to, bdaFallback);

  // 4. Discovery import creation
  const discRes = await admin('post', `/projects/${projectId}/leads/discover/import`, {
    leads: [
      {
        place_id: 'place-de-1',
        name: 'Discovery DE GmbH',
        country: 'Germany',
        city: 'Munich',
        industry: 'Engineering',
        website: 'https://discovery-de.example',
      },
    ],
    qualify: false,
  });
  assert.equal(discRes.status, 200, discRes.text);
  const discLead = instance.db
    .prepare('SELECT id, assigned_to, created_via FROM leads WHERE project_id=? AND name=?')
    .get(projectId, 'Discovery DE GmbH') as { id: number; assigned_to: number | null; created_via: string };
  assert.equal(discLead.assigned_to, bdaDe);
  assert.equal(discLead.created_via, 'discovery');
  assert.equal(currentStage(instance.db, projectId, discLead.id), 'ASSIGNED');

  // 5a & 5b. Hosted campaign form (/c/:token) and Website form (/f/:signedToken)
  const brand = await admin('post', '/brands', {
    name: 'Paths Brand',
    services: ['AI'],
    colour: '#2f6f4e',
  });
  const camp = await admin('post', `/projects/${projectId}/campaigns`, {
    name: 'Paths Campaign',
    channel: 'LinkedIn ad',
    brand_id: brand.body.id,
    service: 'AI',
    lane: 'UAE SMEs',
    headline: 'Contact us',
    intro: 'Tell us more.',
    consent_text: 'I agree that Paths Brand may contact me about this inquiry. Opt out anytime.',
    privacy_url: 'https://paths.example/privacy',
    assign_to: null,
    daily_cap: 100,
  });
  const liveRes = await admin('post', `/projects/${projectId}/campaigns/${camp.body.id}/status`, {
    status: 'LIVE',
  });
  assert.equal(liveRes.status, 200, liveRes.text);
  const link = await admin('get', `/projects/${projectId}/campaigns/${camp.body.id}/link`);
  assert.equal(link.status, 200, link.text);
  const campToken = String(link.body.url).split('/c/')[1];

  const getForm = await request(instance.app).get(`/c/${campToken}`).set('Host', host);
  const tMatch = /name="t" value="([^"]+)"/.exec(getForm.text);
  assert.ok(tMatch);
  clockMs += 3_000;
  const hostedRes = await request(instance.app)
    .post(`/c/${campToken}`)
    .set('Host', host)
    .set('Origin', origin)
    .set('Content-Type', 'application/x-www-form-urlencoded')
    .send(
      new URLSearchParams({
        company: 'Hosted Form Inbound Co',
        email: 'hi@hosted-form.example',
        consent: 'yes',
        homepage: '',
        t: tMatch[1],
      }).toString(),
    );
  assert.equal(hostedRes.status, 200, hostedRes.text);
  const hostedLead = instance.db
    .prepare('SELECT id, assigned_to FROM leads WHERE project_id=? AND name=?')
    .get(projectId, 'Hosted Form Inbound Co') as { id: number; assigned_to: number | null };
  assert.equal(hostedLead.assigned_to, bdaInbound);
  assert.equal(currentStage(instance.db, projectId, hostedLead.id), 'ASSIGNED');

  const wf = await admin('post', `/projects/${projectId}/website-forms`, {
    campaign_id: camp.body.id,
    name: 'Paths Web Form',
  });
  const snip = await admin('get', `/projects/${projectId}/website-forms/${wf.body.id}/snippet`);
  const signedToken = String(snip.body.url).split('/f/')[1];

  const wfRes = await request(instance.app)
    .post(`/f/${signedToken}`)
    .set('Host', host)
    .set('Origin', 'https://client-site.example')
    .set('Accept', 'application/json')
    .set('Content-Type', 'application/json')
    .send({
      company: 'Website Form Inbound Co',
      email: 'hi@website-form.example',
      consent: 'yes',
      homepage: '',
    });
  assert.equal(wfRes.status, 200, wfRes.text);
  const wfLead = instance.db
    .prepare('SELECT id, assigned_to FROM leads WHERE project_id=? AND name=?')
    .get(projectId, 'Website Form Inbound Co') as { id: number; assigned_to: number | null };
  assert.equal(wfLead.assigned_to, bdaInbound);
  assert.equal(currentStage(instance.db, projectId, wfLead.id), 'ASSIGNED');

  // Verify inactive person falls through to the next matching rule on live creation too.
  instance.db.prepare('UPDATE accounts SET active=0 WHERE id=?').run(bdaDe);
  const fallthroughRes = await admin('post', `/projects/${projectId}/leads`, {
    name: 'Fallthrough DE GmbH',
    country: 'Germany',
  });
  assert.equal(fallthroughRes.status, 201, fallthroughRes.text);
  assert.equal(fallthroughRes.body.assigned_to, bdaFallback);
});

async function dailyFixture(t: import('node:test').TestContext) {
  let ms = Date.parse('2026-12-22T02:29:00Z'); // 07:59 in Kolkata
  const clock = () => ms;
  const fx = await createFixture(clock);
  t.after(() => fx.cleanup());
  const { db, projectId: id, admin } = fx;
  const a = await fx.createUser('ada', 'Ada', 'researcher');
  const b = await fx.createUser('bea', 'Bea', 'researcher');
  const url = `/projects/${id}/assignment-rules/daily-share`;
  const settings = { enabled: true, daily_limit: 100, account_ids: [a.id, b.id], country: '' };
  db.prepare("INSERT OR REPLACE INTO settings VALUES ('workspace_time_zone','Asia/Kolkata')").run();
  db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id IN (?,?)')
    .run(id, fx.otherProjectId);
  const insert = db.prepare(`INSERT INTO leads
    (project_id,name,name_key,website,website_key,country,status,score,latest_run_id,training_version,qualified_revision,created_at,updated_at)
    VALUES (?,'Co','co','https://workshop.example','workshop.example','Germany',?,?,1,1,1,'2026-12-22','2026-12-22')`);
  const add = (score = 90, status = 'QUALIFIED', project = id) => {
    const lead = Number(insert.run(project, status, score).lastInsertRowid);
    checkedCompany(db, project, lead);
    return lead;
  };
  const ledger = () => db.prepare(
    'SELECT lead_id,account_id FROM daily_share_assignments WHERE project_id=? ORDER BY lead_id',
  ).all(id) as Array<{ lead_id: number; account_id: number }>;
  async function save(limit: number, country = '') {
    const r = await admin.call('put', url, { ...settings, daily_limit: limit, country });
    assert.equal(r.status, 200, r.text);
    return r.body;
  }
  function tick(minutes = 0) {
    ms += minutes * 60_000;
    runDailyShares(db, clock);
  }
  return { ...fx, a, b, id, url, settings, add, ledger, save, tick, clock };
}

test('daily share is off by default, Manager only, validated, confirmed and read-only in View as or archive', async t => {
  const { admin, createUser, a, url, settings, otherProjectId, id, add, save, tick, ledger } =
    await dailyFixture(t);
  const sales = await createUser('salesdaily', 'Sam', 'sales');
  const outsider = await createUser('outsider', 'Outsider', 'researcher', [otherProjectId]);
  const initial = await admin.call('get', url);
  assert.equal(initial.body.settings.enabled, false);
  assert.equal(initial.body.time_zone, 'Asia/Kolkata');
  for (const user of [a, sales]) {
    assert.equal((await user.call('get', url)).status, 403);
    assert.equal((await user.call('put', url, settings)).status, 403);
    assert.equal((await user.call('post', url + '/run', { confirm: true, up_to: 1000 })).status, 403);
  }
  for (const account_ids of [[], [admin.id], [sales.id], [outsider.id]]) {
    assert.equal((await admin.call('put', url, { ...settings, account_ids })).status, 400);
  }
  for (const daily_limit of [0, 1.5, 1001]) {
    assert.equal((await admin.call('put', url, { ...settings, daily_limit })).status, 400);
  }
  add();
  tick(1);
  assert.equal(ledger().length, 0);
  await save(1000);
  assert.equal((await admin.call('post', url + '/run', {})).status, 400);
  assert.equal((await admin.call('post', '/admin/view-as', { account_id: a.id })).status, 200);
  assert.equal((await admin.call('put', url, settings)).status, 403);
  assert.equal((await admin.call('post', url + '/run', { confirm: true, up_to: 1000 })).status, 403);
  await admin.call('delete', '/admin/view-as');
  assert.equal((await admin.call('post', `/projects/${id}/archive`, {})).status, 200);
  assert.equal((await admin.call('put', url, settings)).status, 409);
  assert.equal((await admin.call('post', url + '/run', { confirm: true, up_to: 1000 })).status, 409);
  tick();
  assert.equal(ledger().length, 0);
});

test('daily share uses current Companies verdict, score and id order, New or released Assigned stage, country and project', async t => {
  const { add, db, id, admin, url, otherProjectId, save, ledger } = await dailyFixture(t);
  const low = add(68); // older Qualified now counts as Needs review
  const review = add(99, 'NEEDS_REVIEW');
  const q1 = add(75);
  const q2 = add(75);
  const best = add(88);
  const human = add(45);
  db.prepare('UPDATE leads SET reviewed=1 WHERE id=? AND project_id=?').run(human, id);
  add(49);
  add(100, 'NOT_A_TARGET');
  add(100, 'DISQUALIFIED');
  add(100, 'UNREVIEWED');
  add(100, 'QUALIFIED', otherProjectId);
  for (const change of [
    'revision=2', 'training_version=2', 'latest_run_id=NULL', "archived_at='2026-12-22'",
    "outreach_hold='NEEDS_REVIEW'", "country='France'", `assigned_to=${admin.id}`,
  ]) {
    db.prepare(`UPDATE leads SET ${change} WHERE project_id=? AND id=?`).run(id, add(100));
  }
  db.prepare(`INSERT INTO lead_status_events
    (project_id,lead_id,from_status,to_status,created_by,created_at)
    VALUES (?,?,'NEW','QUALIFIED','IMT','2026-12-22'),(?,?,'NEW','ASSIGNED','IMT','2026-12-22')`)
    .run(id, add(100), id, best);
  db.prepare('UPDATE projects SET revision=revision+1 WHERE id=?').run(id);
  assert.deepEqual((await save(1, 'germany')).ready, { qualified: 0, review: 0 });
  db.prepare('UPDATE projects SET trained_revision=revision WHERE id=?').run(id);
  const order = [best, q1, q2, human, review, low];
  for (const [i, lead] of order.entries()) {
    const data = await save(i + 1, ' germany ');
    if (!i) assert.deepEqual(data.ready, { qualified: 4, review: 2 });
    const r = await admin.call('post', url + '/run', { confirm: true, up_to: 1000 });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.assigned, 1);
    assert.equal(currentStage(db, id, lead), 'ASSIGNED');
    assert.equal(ledger().length, i + 1);
  }
  assert.deepEqual((await save(100, 'Germany')).ready, { qualified: 0, review: 0 });
});

test('daily share leaves a company alone while one person checks it', async t => {
  const { db, id, add, save, ledger, clock } = await dailyFixture(t);
  const lead = add();
  await save(5);
  const later = () => clock() + 60 * 60_000;
  runDailyShares(db, later, () => [lead]);
  assert.deepEqual(ledger(), []);
  runDailyShares(db, later);
  assert.equal(ledger()[0].lead_id, lead);
  assert.equal(db.prepare('SELECT COUNT(*) FROM daily_share_assignments WHERE project_id=?').pluck().get(id), 1);
});

test('daily share leaves companies being checked alone and keeps to the confirmed number', async t => {
  const { db, id, url, admin, add, save, ledger } = await dailyFixture(t);
  const waiting = add(95);
  const free = add(80);
  const job = Number(db.prepare(`INSERT INTO qualification_jobs
    (project_id,status,scope,training_version,training_revision,total,created_by_id,created_by,created_at,updated_at)
    VALUES (?,'RUNNING','ids',1,1,1,?,'Manager','2026-12-22','2026-12-22')`).run(id, admin.id).lastInsertRowid);
  db.prepare("INSERT INTO qualification_job_items(job_id,project_id,lead_id,status) VALUES (?,?,?,'PENDING')")
    .run(job, id, waiting);
  await save(10);
  assert.equal((await admin.call('post', url + '/run', { confirm: true, up_to: 9 })).status, 409);
  assert.deepEqual(ledger(), []);
  assert.equal((await admin.call('post', url + '/run', { confirm: true, up_to: 10 })).body.assigned, 1);
  assert.deepEqual(ledger().map(r => r.lead_id), [free]);
  db.prepare("UPDATE qualification_job_items SET status='DONE' WHERE job_id=?").run(job);
  assert.equal((await admin.call('post', url + '/run', { confirm: true, up_to: 9 })).body.assigned, 1);
});

test('daily share balances odd top-ups, survives a restart, repeated ticks and settings edits', async t => {
  const { a, b, db, dir, id, url, admin, add, save, tick, ledger, clock } = await dailyFixture(t);
  const open = add();
  db.prepare('UPDATE leads SET assigned_to=? WHERE project_id=? AND id=?').run(a.id, id, open);
  db.prepare(`INSERT INTO lead_status_events
    (project_id,lead_id,from_status,to_status,created_by,created_at)
    VALUES (?,?,'NEW','ASSIGNED','IMT','2026-12-22')`).run(id, open);
  const first = add();
  assert.equal((await save(5)).next, 'today');
  tick();
  assert.deepEqual(ledger(), []);
  tick(1);
  assert.deepEqual(ledger(), [{ lead_id: first, account_id: b.id }]);
  assert.equal((await admin.call('get', url)).body.next, 'top_up');
  // Returning a company to New must neither release its slot nor put it back in the share.
  db.prepare('UPDATE leads SET assigned_to=NULL WHERE project_id=? AND id=?').run(id, first);
  db.prepare(`INSERT INTO lead_status_events
    (project_id,lead_id,from_status,to_status,created_by,created_at)
    VALUES (?,?,'ASSIGNED','NEW','Manager','2026-12-22')`).run(id, first);
  tick();
  assert.equal(currentStage(db, id, first), 'NEW');
  add();
  add();
  tick(15);
  assert.deepEqual(ledger().map(r => r.account_id), [b.id, a.id, b.id]);
  for (let i = 0; i < 9; i++) add();
  const run = await admin.call('post', url + '/run', { confirm: true, up_to: 1000 });
  assert.equal(run.body.assigned, 2);
  assert.equal(run.body.next, 'tomorrow');
  assert.deepEqual(run.body.today.map((p: { count: number }) => p.count), [2, 3]);
  tick();
  tick();
  await save(2);
  tick();
  assert.equal(ledger().length, 5);
  await save(5);
  db.close();
  const reopened = openDatabase(dir).db;
  try {
    runDailyShares(reopened, clock);
    const count = () => reopened.prepare('SELECT COUNT(*) FROM daily_share_assignments WHERE project_id=?')
      .pluck().get(id);
    assert.equal(count(), 5);
    runDailyShares(reopened, () => clock() + 3 * 86_400_000);
    assert.equal(count(), 10); // no catch-up for missed days
  } finally {
    reopened.close();
  }
});

test('daily share skips departed BDAs and warns Managers once across days without anyone eligible', async t => {
  const { a, b, admin, id, db, save, tick, ledger, add } = await dailyFixture(t);
  await save(2);
  db.prepare('DELETE FROM project_members WHERE project_id=? AND account_id=?').run(id, a.id);
  add();
  add();
  add();
  tick(1);
  assert.deepEqual(ledger().map(r => r.account_id), [b.id, b.id]);
  db.prepare('UPDATE accounts SET active=0 WHERE id=?').run(b.id);
  tick(1440);
  tick(1440);
  assert.equal(ledger().length, 2);
  assert.deepEqual(db.prepare(`SELECT account_id FROM project_notifications
    WHERE project_id=? AND kind='daily_share_empty'`).pluck().all(id), [admin.id]);
});

test('daily share rolls back failed batches and shares 100 of 10,000 with one summary per BDA', async t => {
  const { db, id, add, save, tick, ledger, a, b } = await dailyFixture(t);
  db.transaction(() => {
    for (let i = 0; i < 10_000; i++) add();
  })();
  assert.equal((await save(100)).ready.qualified, 10_000);
  db.exec(`CREATE TEMP TRIGGER fail_second BEFORE INSERT ON daily_share_assignments
    WHEN NEW.account_id=${b.id} BEGIN SELECT RAISE(ABORT,'test rollback'); END`);
  assert.throws(() => tick(1), /test rollback/);
  db.exec('DROP TRIGGER fail_second');
  assert.equal(ledger().length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) FROM leads WHERE project_id=? AND assigned_to IS NOT NULL')
    .pluck().get(id), 0);
  const start = performance.now();
  tick();
  const elapsed = performance.now() - start;
  t.diagnostic(`100 of 10,000 assigned in ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 3000);
  assert.equal(ledger().length, 100);
  assert.deepEqual(db.prepare(`SELECT account_id,title FROM notifications
    WHERE project_id=? AND kind='assignment' ORDER BY account_id`).all(id),
    [a.id, b.id].map(account_id => ({ account_id, title: '50 companies were assigned to you.' })));
  assert.equal(db.prepare(`SELECT COUNT(*) FROM lead_status_events
    WHERE project_id=? AND to_status='ASSIGNED' AND cause='system'`).pluck().get(id), 100);
  assert.deepEqual(db.prepare(`SELECT action FROM audit_events WHERE project_id=?
    AND action IN ('daily_share.saved','leads.assigned') ORDER BY id`).pluck().all(id),
    ['daily_share.saved', 'leads.assigned']);
});

const filterOf = (...conditions: object[]) => ({
  match: 'any',
  groups: [{ match: 'all', conditions }],
});

test('assignment rules: the AND/OR filter decides matching, preview, test, apply and the fingerprint', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const { admin, db, projectId: id } = fx;
  const base = `/projects/${id}/assignment-rules`;
  const gulf = await fx.createUser('gulf', 'Gulf Person', 'researcher');
  const estate = await fx.createUser('estate', 'Estate Person', 'researcher');
  const rule = (name: string, filter: unknown, person: number, extra = {}) =>
    admin.call('post', base, {
      name, conditions: { ...extra, filter }, target_type: 'person', target_account_id: person,
    });
  const make = async (name: string, country: string, industry: string) => {
    const r = await admin.call('post', `/projects/${id}/leads`, { name, country, industry });
    assert.equal(r.status, 201, r.text);
    return r.body as { id: number; assigned_to: number | null };
  };
  const old = await make('Old Emirates Co', 'UAE', 'Retail');
  const scored = await make('Scored Co', 'India', 'Retail');
  const plain = await make('Plain Co', 'France', 'Retail');

  const either = {
    match: 'any',
    groups: [
      { match: 'all', conditions: [
        { field: 'country', op: 'is', values: ['United Arab Emirates', 'India'] },
        { field: 'fit_score', op: 'at_least', value: 60 },
      ] },
      { match: 'all', conditions: [{ field: 'industry', op: 'is', values: ['Real estate'] }] },
    ],
  };
  const made = await rule('Gulf or estate', either, gulf.id);
  assert.equal(made.status, 201, made.text);
  assert.deepEqual(made.body.conditions, { filter: either });
  // On arrival there is no score, so only the industry group can match.
  assert.equal((await make('Villas Co', 'France', 'Real estate')).assigned_to, gulf.id);
  assert.equal((await make('Unscored Co', 'UAE', 'Retail')).assigned_to, null);

  const preview = async () => (await admin.call('get', base + '/preview')).body;
  assert.equal((await preview()).to_assign_count, 0);
  db.prepare(`UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?`).run(id);
  db.prepare(`UPDATE leads SET score=70,status='QUALIFIED',latest_run_id=1,training_version=1,
    qualified_revision=(SELECT revision FROM projects WHERE id=leads.project_id) WHERE id IN (?,?,?)`)
    .run(old.id, scored.id, plain.id);
  const found = await preview();
  assert.deepEqual(
    found.matches.map((m: { lead_id: number }) => m.lead_id).sort((a: number, b: number) => a - b),
    [old.id, scored.id],
  );
  const tested = await admin.call('get', `${base}/test?lead_id=${plain.id}`);
  assert.equal(tested.body.matched, false);
  assert.match(JSON.stringify(tested.body), /does not match this rule’s filter/);
  assert.equal((await admin.call('get', `${base}/test?lead_id=${old.id}`)).body.rule_name, 'Gulf or estate');

  // A changed filter makes the preview out of date, even when the same companies match.
  const wider = structuredClone(either);
  (wider.groups[0].conditions[1] as { value: number }).value = 50;
  const saved = await admin.call('put', `${base}/${made.body.id}`, {
    name: 'Gulf or estate', enabled: true, conditions: { filter: wider },
    target_type: 'person', target_account_id: gulf.id,
  });
  assert.equal(saved.status, 200, saved.text);
  const stale = await admin.call('post', base + '/apply', { confirm: true, fingerprint: found.fingerprint });
  assert.equal(stale.status, 409);
  // A page from before filters sends none, and must not lift the restriction.
  const older = await admin.call('put', `${base}/${made.body.id}`, {
    name: 'Renamed', enabled: true, conditions: {}, target_type: 'person', target_account_id: gulf.id,
  });
  assert.equal(older.status, 409, older.text);
  assert.match(older.text, /Refresh the page/);
  assert.equal((await admin.call('put', `${base}/${made.body.id}`, {
    name: 'Renamed', enabled: true, target_type: 'person', target_account_id: gulf.id,
  })).status, 409);
  // The plain conditions still apply on top of the filter.
  const narrow = await rule('Narrow', filterOf({ field: 'country', op: 'is_not', values: ['Spain'] }), estate.id, { country: 'France' });
  assert.equal(narrow.status, 201, narrow.text);
  const fresh = await preview();
  const applied = await admin.call('post', base + '/apply', { confirm: true, fingerprint: fresh.fingerprint });
  assert.equal(applied.body.assigned, 3, applied.text);
  const owner = (lead: number) => db.prepare('SELECT assigned_to FROM leads WHERE id=?').pluck().get(lead);
  assert.deepEqual([old, scored, plain].map((l) => owner(l.id)), [gulf.id, gulf.id, estate.id]);

  for (const filter of [
    {}, filterOf(), filterOf({ field: 'assignee', op: 'is', values: ['none'] }),
    filterOf({ field: 'creator', op: 'is', values: ['me'] }),
    filterOf({ field: 'campaign', op: 'is', values: ['999'] }),
    filterOf({ field: 'brand', op: 'is', values: ['999'] }),
  ])
    assert.equal((await rule('Bad', filter, gulf.id)).status, 400, JSON.stringify(filter));
});

test('assignment rules: a stored filter that cannot be read matches nothing and is not dropped', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const { admin, db, projectId: id } = fx;
  const base = `/projects/${id}/assignment-rules`;
  const bda = await fx.createUser('bea', 'Bea', 'researcher');
  const made = await admin.call('post', base, {
    name: 'Broken', conditions: {}, target_type: 'person', target_account_id: bda.id,
  });
  db.prepare('UPDATE assignment_rules SET conditions_json=? WHERE id=?')
    .run('{"country":"Germany","filter":{"match":"any","groups":[]}}', made.body.id);
  const lead = await admin.call('post', `/projects/${id}/leads`, { name: 'Sample Co', country: 'Germany' });
  assert.equal(lead.body.assigned_to, null);
  const tested = await admin.call('get', `${base}/test?lead_id=${lead.body.id}`);
  assert.match(tested.text, /can no longer be read/);
  const [rule] = (await admin.call('get', base)).body.rules;
  assert.ok(rule.conditions.filter);
  const resave = await admin.call('put', `${base}/${rule.id}`, {
    name: rule.name, enabled: true, conditions: rule.conditions,
    target_type: 'person', target_account_id: bda.id,
  });
  assert.equal(resave.status, 400);
});

test('daily share percentages: validated, exact over the day and across top-ups', async (t) => {
  const { add, admin, url, settings, a, b, tick, ledger, db } = await dailyFixture(t);
  const split = (x: number, y: number) => [
    { account_id: a.id, percent: x }, { account_id: b.id, percent: y },
  ];
  const put = (extra: object) => admin.call('put', url, { ...settings, ...extra });
  for (const percentages of [
    split(70, 20), split(100, 0), split(69.5, 30.5), split(70, 30).slice(0, 1),
    [split(70, 30)[0], split(70, 30)[0]], [split(70, 30)[0], { account_id: admin.id, percent: 30 }],
  ])
    assert.equal((await put({ percentages })).status, 400, JSON.stringify(percentages));
  assert.deepEqual((await put({})).body.settings.percentages, []);
  const saved = await put({ percentages: split(70, 30) });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.body.settings.percentages, split(70, 30));
  // A page opened before percentages existed sends none, and must not wipe them.
  assert.deepEqual((await put({})).body.settings.percentages, split(70, 30));

  const counts = () => [a, b].map((p) => ledger().filter((row) => row.account_id === p.id).length);
  for (let i = 0; i < 10; i++) add(99 - i);
  tick(1);
  assert.deepEqual(counts(), [7, 3]);
  // Bea's three are spread down the ranked list, not the three weakest.
  const places = ledger().flatMap((row, index) => (row.account_id === b.id ? [index] : []));
  assert.ok(places[0] <= 3 && places[2] >= 6, places.join());
  for (let i = 0; i < 3; i++) {
    add();
    tick(1);
  }
  assert.deepEqual(counts(), [9, 4]);
  for (let i = 0; i < 120; i++) add();
  tick(1);
  assert.deepEqual(counts(), [70, 30]);
  assert.doesNotMatch(
    (db.prepare("SELECT group_concat(detail,' ') FROM audit_events").pluck().get() as string) ?? '',
    /Ada 70|70%/,
  );
});

test('daily share: a chosen person who leaves gives their part to the others in proportion', async (t) => {
  const fx = await dailyFixture(t);
  const c = await fx.createUser('cleo', 'Cleo', 'researcher');
  const people = [fx.a, fx.b, c];
  const saved = await fx.admin.call('put', fx.url, {
    ...fx.settings, daily_limit: 40, account_ids: people.map((p) => p.id),
    percentages: [50, 30, 20].map((percent, i) => ({ account_id: people[i].id, percent })),
  });
  assert.equal(saved.status, 200, saved.text);
  fx.db.prepare('UPDATE accounts SET active=0 WHERE id=?').run(fx.a.id);
  for (let i = 0; i < 50; i++) fx.add();
  fx.tick(1);
  const counts = people.map((p) => fx.ledger().filter((row) => row.account_id === p.id).length);
  assert.deepEqual(counts, [0, 24, 16]);
});

test('daily share hands out only companies its filter matches, on top of the country', async (t) => {
  const { add, admin, url, settings, tick, ledger, db, id } = await dailyFixture(t);
  const high = add(95);
  add(75);
  const france = add(96);
  db.prepare("UPDATE leads SET country='France' WHERE id=?").run(france);
  const filter = filterOf({ field: 'fit_score', op: 'at_least', value: 90 });
  const saved = await admin.call('put', url, { ...settings, country: 'Germany', filter });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.body.settings.filter, filter);
  assert.deepEqual(saved.body.ready, { qualified: 1, review: 0 });
  tick(1);
  assert.deepEqual(ledger().map((row) => row.lead_id), [high]);
  // Broken: share nothing rather than everything.
  db.prepare("UPDATE daily_shares SET filter_json='{}'").run();
  tick(1);
  assert.equal(ledger().length, 1);
  const run = await admin.call('post', url + '/run', { confirm: true, up_to: 1000 });
  assert.equal(run.status, 409);
  assert.equal((await admin.call('put', url, { ...settings, filter: {} })).status, 400);
  db.prepare('UPDATE leads SET qualified_revision=revision WHERE project_id=? AND id=?').run(id, france);
  const pending = await admin.call('put', url, { ...settings, filter: null });
  assert.deepEqual(pending.body.ready, { qualified: 1, review: 0 });
  checkedCompany(db, id, france);
  const cleared = await admin.call('put', url, { ...settings, filter: null });
  assert.deepEqual(cleared.body.ready, { qualified: 2, review: 0 });
});

test('daily share split: largest remainder, closest running totals and fair ranking', () => {
  const people = (...weights: number[]) =>
    weights.map((weight, i) => ({ id: i + 1, name: 'Person ' + (i + 1), weight }));
  const count = (owners: number[], n: number) =>
    Array.from({ length: n }, (_, i) => owners.filter((id) => id === i + 1).length);
  const none = new Map<number, number>();
  const day = (weights: number[], limit: number) =>
    count(splitDay(people(...weights), none, limit, limit, none), weights.length);
  assert.deepEqual(day([70, 30], 100), [70, 30]);
  assert.deepEqual(day([70, 30], 7), [5, 2]);
  assert.deepEqual(day([34, 33, 33], 100), [34, 33, 33]);
  assert.deepEqual(day([60, 26, 14], 10), [6, 3, 1]);
  assert.deepEqual(splitDay([], none, 3, 3, none), []);
  // However the day arrives, it ends on the same totals and never runs ahead of them.
  for (const weights of [[70, 30], [55, 30, 15], [97, 1, 1, 1], [1, 1, 1]])
    for (const limit of [1, 9, 50])
      for (const step of [1, 2, 7]) {
        const today = new Map<number, number>();
        for (let given = 0; given < limit; ) {
          const n = Math.min(step, limit - given);
          const owners = splitDay(people(...weights), today, n, limit - given, none);
          assert.equal(owners.length, n);
          for (const id of owners) today.set(id, (today.get(id) ?? 0) + 1);
          given += n;
        }
        const sum = weights.reduce((x, y) => x + y, 0);
        weights.forEach((weight, i) => {
          const exact = (weight * limit) / sum;
          assert.ok(Math.abs((today.get(i + 1) ?? 0) - exact) < 1, `${weights} ${limit} ${step}`);
        });
      }
  assert.deepEqual(rescalePercents([50, 30, 20].map((percent, i) => ({ account_id: i, percent })), [1, 2]), [
    { account_id: 1, percent: 60 }, { account_id: 2, percent: 40 },
  ]);
  assert.deepEqual(evenPercents(3), [34, 33, 33]);
});
