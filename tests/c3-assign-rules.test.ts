import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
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

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-assign-rules-'));
  const instance = createApp({ dataDir: dir, generate: noAi, runJobs: false });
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
