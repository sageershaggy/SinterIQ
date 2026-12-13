import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash, type DB } from '../server/database';
import {
  applyLaneChannelBackfill,
  installCampaignSchema,
  planLaneChannelBackfill,
} from '../server/campaign-schema';
import { insertLead } from '../server/lead-import';
import type { Generate } from '../server/ai';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-campaigns-admin-2026';
const bdaPassword = 'Disposable-campaigns-bda-2026';
const salesPassword = 'Disposable-campaigns-sales-2026';

const noAi: Generate = async () => {
  throw new Error('This suite must never call a provider.');
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string, host?: string): Caller {
  return (method, url, body) => {
    let req = agent[method]('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    if (host) req = req.set('Host', host);
    return body === undefined ? req : req.send(body);
  };
}

function tempDir(prefix = 'innovista-campaigns-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

const columns = (db: DB, table: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map(
    (c) => c.name,
  );

const indexes = (db: DB, table: string) =>
  (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=?")
      .all(table) as Array<{ name: string }>
  ).map((i) => i.name);

const validConsent =
  'I agree that Innovista Digital may contact me about AI Lead Desk by email and phone, using the details I have given here. I can ask to stop at any time.';

async function createFixture() {
  const dir = tempDir();
  const origin = 'https://campaigns.example.com';
  const host = new URL(origin).host;
  const instance = createApp({ dataDir: dir, origin, generate: noAi });
  const { app, db, secrets } = instance;

  const adminAgent = request.agent(app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager QA',
    username: 'manager-qa',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);

  async function createUser(
    name: string,
    username: string,
    password: string,
    role: 'researcher' | 'sales',
  ) {
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id: created.body.id as number,
      call: makeCaller(agent, login.body.csrf_token, host),
    };
  }

  const bda = await createUser('BDA One', 'bda-one', bdaPassword, 'researcher');
  const bda2 = await createUser('BDA Two', 'bda-two', bdaPassword, 'researcher');
  const outsiderBda = await createUser('Outsider BDA', 'outsider-bda', bdaPassword, 'researcher');
  const sales = await createUser('Sales One', 'sales-one', salesPassword, 'sales');
  const outsiderSales = await createUser('Outsider Sales', 'outsider-sales', salesPassword, 'sales');

  const p1Res = await admin('post', '/projects', {
    name: 'Project Alpha',
    description: 'Alpha',
  });
  assert.equal(p1Res.status, 201, p1Res.text);
  const projectId = p1Res.body.id as number;

  const p2Res = await admin('post', '/projects', {
    name: 'Project Beta',
    description: 'Beta',
  });
  assert.equal(p2Res.status, 201, p2Res.text);
  const otherProjectId = p2Res.body.id as number;

  const assignProjects = async (userId: number, projectIds: number[]) => {
    const res = await admin('put', `/users/${userId}/projects`, { project_ids: projectIds });
    assert.equal(res.status, 200, res.text);
  };
  await assignProjects(bda.id, [projectId, otherProjectId]);
  await assignProjects(bda2.id, [projectId]);
  await assignProjects(sales.id, [projectId]);

  const brandsRes = await admin('get', '/brands');
  assert.equal(brandsRes.status, 200, brandsRes.text);
  const brand = brandsRes.body[0] as { id: number; name: string; services: string[] };
  const secondBrand = brandsRes.body[1] as { id: number; name: string; services: string[] };

  const anon = makeCaller(request.agent(app), '', host);

  return {
    app,
    db,
    secrets,
    dir,
    origin,
    host,
    admin,
    bda,
    bda2,
    outsiderBda,
    sales,
    outsiderSales,
    anon,
    projectId,
    otherProjectId,
    brand,
    secondBrand,
    dispose() {
      cleanup(dir, db);
    },
  };
}

function validCampaignPayload(
  brand: { id: number; services: string[] },
  overrides: Record<string, unknown> = {},
) {
  return {
    name: 'UAE SMEs LinkedIn Q1',
    channel: 'LinkedIn ad',
    brand_id: brand.id,
    service: brand.services[0],
    lane: 'UAE SMEs',
    headline: 'Get a free AI audit',
    intro: 'Tell us about your team and we will follow up within one business day.',
    consent_text: validConsent,
    privacy_url: 'https://innovista.example/privacy',
    assign_to: null,
    daily_cap: 200,
    ...overrides,
  };
}

test('1. Schema: tables, columns and indexes exist and installer is idempotent', async () => {
  const fx = await createFixture();
  try {
    const campaignCols = columns(fx.db, 'campaigns');
    for (const col of [
      'id',
      'project_id',
      'name',
      'channel',
      'brand_id',
      'service',
      'lane',
      'headline',
      'intro',
      'consent_text',
      'privacy_url',
      'assign_to',
      'status',
      'daily_cap',
      'token_hash',
      'token_enc',
      'revision',
      'created_by_id',
      'created_by',
      'created_at',
      'updated_at',
    ]) {
      assert.ok(campaignCols.includes(col), `missing campaigns.${col}`);
    }

    const leadCols = columns(fx.db, 'leads');
    for (const col of ['campaign_id', 'lane', 'channel']) {
      assert.ok(leadCols.includes(col), `missing leads.${col}`);
    }

    const campaignIdx = indexes(fx.db, 'campaigns');
    assert.ok(campaignIdx.includes('campaigns_project_name'), 'missing campaigns_project_name');
    assert.ok(campaignIdx.includes('campaigns_project'), 'missing campaigns_project');

    const leadIdx = indexes(fx.db, 'leads');
    assert.ok(leadIdx.includes('leads_project_lane'), 'missing leads_project_lane');
    assert.ok(leadIdx.includes('leads_project_channel'), 'missing leads_project_channel');
    assert.ok(leadIdx.includes('leads_campaign'), 'missing leads_campaign');

    // Running installer a second time changes nothing.
    installCampaignSchema(fx.db);
    assert.deepEqual(columns(fx.db, 'campaigns'), campaignCols);
    assert.deepEqual(columns(fx.db, 'leads'), leadCols);
  } finally {
    fx.dispose();
  }
});

test('2. Backfill dry run prints counts and writes nothing; apply updates import and discovery only and is a no-op second time', async () => {
  const fx = await createFixture();
  try {
    const at = new Date().toISOString();
    const insertRawLead = (name: string, via: string | null) =>
      Number(
        fx.db
          .prepare(
            'INSERT INTO leads (project_id,name,name_key,created_via,created_at,updated_at) VALUES (?,?,?,?,?,?)',
          )
          .run(fx.projectId, name, name.toLowerCase().replace(/[^a-z0-9]/g, ''), via, at, at)
          .lastInsertRowid,
      );

    const impId = insertRawLead('Import Co', 'import');
    const discId = insertRawLead('Discovery Co', 'discovery');
    const manId = insertRawLead('Manual Co', 'manual');
    const inqId = insertRawLead('Inquiry Co', 'inquiry');
    const nullId = insertRawLead('Legacy Co', null);

    const plan = planLaneChannelBackfill(fx.db);
    assert.equal(plan.to_database, 1);
    assert.equal(plan.to_online_search, 1);
    assert.equal(plan.untouched, 3);

    const dryLogs: string[] = [];
    const dryRes = applyLaneChannelBackfill(fx.db, {
      dryRun: true,
      log: (line) => dryLogs.push(line),
    });
    assert.equal(dryRes.applied, false);
    assert.equal(dryRes.dry_run, true);
    assert.ok(dryLogs.length > 0, 'dry run must print counts');

    // Dry run wrote nothing.
    const channelsAfterDry = fx.db
      .prepare('SELECT id, lane, channel FROM leads ORDER BY id')
      .all() as Array<{ id: number; lane: string | null; channel: string | null }>;
    assert.ok(channelsAfterDry.every((r) => r.channel === null && r.lane === null));
    assert.equal(fx.db.prepare("SELECT 1 FROM meta WHERE key='lane_channel_v1'").get(), undefined);

    // Apply writes import -> Database, discovery -> Online search, leaves others and all lanes NULL.
    const applyLogs: string[] = [];
    const applyRes = applyLaneChannelBackfill(fx.db, { log: (line) => applyLogs.push(line) });
    assert.equal(applyRes.applied, true);
    assert.ok(applyLogs.length > 0, 'apply must print counts');
    assert.ok(fx.db.prepare("SELECT 1 FROM meta WHERE key='lane_channel_v1'").get());

    const readLead = (id: number) =>
      fx.db.prepare('SELECT lane, channel FROM leads WHERE id=?').get(id) as {
        lane: string | null;
        channel: string | null;
      };
    assert.deepEqual(readLead(impId), { lane: null, channel: 'Database' });
    assert.deepEqual(readLead(discId), { lane: null, channel: 'Online search' });
    assert.deepEqual(readLead(manId), { lane: null, channel: null });
    assert.deepEqual(readLead(inqId), { lane: null, channel: null });
    assert.deepEqual(readLead(nullId), { lane: null, channel: null });

    // Second apply is a no-op even if a new raw import row exists.
    const laterImpId = insertRawLead('Later Import Co', 'import');
    const secondRes = applyLaneChannelBackfill(fx.db, { log: () => {} });
    assert.equal(secondRes.applied, false);
    assert.deepEqual(readLead(laterImpId), { lane: null, channel: null });
  } finally {
    fx.dispose();
  }
});

test('3. Create as Manager: 201, DRAFT, token_hash/token_enc valid, plain token never stored anywhere', async () => {
  const fx = await createFixture();
  try {
    const res = await fx.admin(
      'post',
      `/projects/${fx.projectId}/campaigns`,
      validCampaignPayload(fx.brand),
    );
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.status, 'DRAFT');
    assert.equal(res.body.revision, 1);
    assert.equal(res.body.token_hash, undefined);
    assert.equal(res.body.token_enc, undefined);
    assert.equal(res.body.token, undefined);
    assert.equal(res.body.url, undefined);

    const row = fx.db
      .prepare('SELECT token_hash, token_enc FROM campaigns WHERE id=? AND project_id=?')
      .get(res.body.id, fx.projectId) as { token_hash: string; token_enc: string };
    assert.match(row.token_hash, /^[0-9a-f]{64}$/);

    const plainToken = fx.secrets.decrypt(row.token_enc);
    assert.match(plainToken, /^[0-9a-f]{64}$/);
    assert.equal(hash(plainToken), row.token_hash);

    // Link endpoint returns origin + /c/ + plainToken.
    const linkRes = await fx.admin(
      'get',
      `/projects/${fx.projectId}/campaigns/${res.body.id}/link`,
    );
    assert.equal(linkRes.status, 200, linkRes.text);
    assert.equal(linkRes.body.url, `${fx.origin}/c/${plainToken}`);

    // Plain token appears in no column of any table in SQLite.
    const tables = fx.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    for (const { name } of tables) {
      const rows = fx.db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>;
      for (const r of rows) {
        for (const [col, val] of Object.entries(r)) {
          if (typeof val === 'string') {
            assert.ok(
              !val.includes(plainToken),
              `plain token leaked in table ${name}.${col}`,
            );
          }
        }
      }
    }
  } finally {
    fx.dispose();
  }
});

test('4. Access control: role guards, unauthenticated 401, non-member 404, cross-project campaign id 404 on every route', async () => {
  const fx = await createFixture();
  try {
    // Unauthenticated -> 401
    assert.equal((await fx.anon('get', `/projects/${fx.projectId}/campaigns`)).status, 401);
    assert.equal(
      (
        await fx.anon(
          'post',
          `/projects/${fx.projectId}/campaigns`,
          validCampaignPayload(fx.brand),
        )
      ).status,
      401,
    );

    // Create as researcher -> 403; as sales -> 403
    assert.equal(
      (
        await fx.bda.call(
          'post',
          `/projects/${fx.projectId}/campaigns`,
          validCampaignPayload(fx.brand),
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await fx.sales.call(
          'post',
          `/projects/${fx.projectId}/campaigns`,
          validCampaignPayload(fx.brand),
        )
      ).status,
      403,
    );

    // Non-member project -> 404 (for both researcher and sales on readable routes)
    assert.equal(
      (await fx.outsiderBda.call('get', `/projects/${fx.projectId}/campaigns`)).status,
      404,
    );
    assert.equal(
      (await fx.outsiderSales.call('get', `/projects/${fx.projectId}/campaigns`)).status,
      404,
    );

    // Create a campaign in otherProjectId, then probe it under projectId on every campaign route -> 404
    const createdOther = await fx.admin(
      'post',
      `/projects/${fx.otherProjectId}/campaigns`,
      validCampaignPayload(fx.brand, { name: 'Beta Only Campaign' }),
    );
    assert.equal(createdOther.status, 201, createdOther.text);
    const foreignId = createdOther.body.id as number;

    assert.equal(
      (
        await fx.admin(
          'put',
          `/projects/${fx.projectId}/campaigns/${foreignId}`,
          validCampaignPayload(fx.brand, { name: 'Hijacked' }),
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await fx.admin('post', `/projects/${fx.projectId}/campaigns/${foreignId}/status`, {
          status: 'LIVE',
        })
      ).status,
      404,
    );
    assert.equal(
      (await fx.admin('get', `/projects/${fx.projectId}/campaigns/${foreignId}/link`)).status,
      404,
    );
    assert.equal(
      (await fx.admin('post', `/projects/${fx.projectId}/campaigns/${foreignId}/rotate-link`))
        .status,
      404,
    );
    assert.equal(
      (await fx.admin('get', `/projects/${fx.projectId}/campaigns/${foreignId}/leads`)).status,
      404,
    );
    assert.equal(
      (await fx.bda.call('get', `/projects/${fx.projectId}/campaigns/${foreignId}/leads`)).status,
      404,
    );
    assert.equal(
      (await fx.sales.call('get', `/projects/${fx.projectId}/campaigns/${foreignId}/leads`))
        .status,
      404,
    );
  } finally {
    fx.dispose();
  }
});

test('5. Validation: rejects invalid fields, duplicates (409), bad URLs, non-ad channels, outsider assign_to, extra fields', async () => {
  const fx = await createFixture();
  try {
    const post = (body: Record<string, unknown>) =>
      fx.admin('post', `/projects/${fx.projectId}/campaigns`, body);

    // Create baseline campaign for duplicate check
    const ok = await post(validCampaignPayload(fx.brand, { name: 'Baseline Ad' }));
    assert.equal(ok.status, 201, ok.text);

    // Duplicate ignoring case -> 409
    const dup = await post(validCampaignPayload(fx.brand, { name: 'baseline ad' }));
    assert.equal(dup.status, 409, dup.text);

    // Name empty / 121 chars
    assert.equal((await post(validCampaignPayload(fx.brand, { name: '' }))).status, 400);
    assert.equal((await post(validCampaignPayload(fx.brand, { name: 'a'.repeat(121) }))).status, 400);

    // Channel not in list or non-ad channel
    assert.equal(
      (await post(validCampaignPayload(fx.brand, { name: 'C1', channel: 'TikTok ad' }))).status,
      400,
    );
    assert.equal(
      (await post(validCampaignPayload(fx.brand, { name: 'C2', channel: 'Database' }))).status,
      400,
    );

    // Unknown brand
    assert.equal(
      (await post(validCampaignPayload(fx.brand, { name: 'C3', brand_id: 999999 }))).status,
      400,
    );

    // Service not belonging to brand
    assert.equal(
      (
        await post(
          validCampaignPayload(fx.brand, {
            name: 'C4',
            service: fx.secondBrand.services[0],
          }),
        )
      ).status,
      400,
    );

    // Lane not in list
    assert.equal(
      (await post(validCampaignPayload(fx.brand, { name: 'C5', lane: 'Antarctica' }))).status,
      400,
    );

    // Consent under 20, over 600, or containing '<'
    assert.equal(
      (await post(validCampaignPayload(fx.brand, { name: 'C6', consent_text: 'Too short.' })))
        .status,
      400,
    );
    assert.equal(
      (
        await post(
          validCampaignPayload(fx.brand, { name: 'C7', consent_text: 'x'.repeat(601) }),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await post(
          validCampaignPayload(fx.brand, {
            name: 'C8',
            consent_text: 'I agree <b>to be contacted</b> by email and phone anytime.',
          }),
        )
      ).status,
      400,
    );

    // privacy_url http: or javascript:
    assert.equal(
      (
        await post(
          validCampaignPayload(fx.brand, {
            name: 'C9',
            privacy_url: 'http://innovista.example/privacy',
          }),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await post(
          validCampaignPayload(fx.brand, {
            name: 'C10',
            privacy_url: 'javascript:alert(1)',
          }),
        )
      ).status,
      400,
    );

    // assign_to outside the project -> 400
    assert.equal(
      (
        await post(
          validCampaignPayload(fx.brand, {
            name: 'C11',
            assign_to: fx.outsiderBda.id,
          }),
        )
      ).status,
      400,
    );

    // daily_cap 0 and 2001 -> 400
    assert.equal(
      (await post(validCampaignPayload(fx.brand, { name: 'C12', daily_cap: 0 }))).status,
      400,
    );
    assert.equal(
      (await post(validCampaignPayload(fx.brand, { name: 'C13', daily_cap: 2001 }))).status,
      400,
    );

    // Unknown extra field -> 400
    assert.equal(
      (await post(validCampaignPayload(fx.brand, { name: 'C14', extra_field: 'nope' }))).status,
      400,
    );
  } finally {
    fx.dispose();
  }
});

test('6. Start and pause: DRAFT->LIVE, refused 409 without consent text, PAUSED->LIVE, LIVE->PAUSED, invalid status 400', async () => {
  const fx = await createFixture();
  try {
    const created = await fx.admin(
      'post',
      `/projects/${fx.projectId}/campaigns`,
      validCampaignPayload(fx.brand, { name: 'Lifecycle Campaign' }),
    );
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;

    // Invalid status value -> 400
    assert.equal(
      (
        await fx.admin('post', `/projects/${fx.projectId}/campaigns/${id}/status`, {
          status: 'DRAFT',
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await fx.admin('post', `/projects/${fx.projectId}/campaigns/${id}/status`, {
          status: 'DELETED',
        })
      ).status,
      400,
    );

    // Refused (409) without consent text
    fx.db.prepare("UPDATE campaigns SET consent_text='' WHERE id=?").run(id);
    const refused = await fx.admin('post', `/projects/${fx.projectId}/campaigns/${id}/status`, {
      status: 'LIVE',
    });
    assert.equal(refused.status, 409, refused.text);

    // Restore valid consent text and start: DRAFT -> LIVE
    fx.db.prepare('UPDATE campaigns SET consent_text=? WHERE id=?').run(validConsent, id);
    const live = await fx.admin('post', `/projects/${fx.projectId}/campaigns/${id}/status`, {
      status: 'LIVE',
    });
    assert.equal(live.status, 200, live.text);
    assert.equal(live.body.status, 'LIVE');

    // LIVE -> PAUSED
    const paused = await fx.admin('post', `/projects/${fx.projectId}/campaigns/${id}/status`, {
      status: 'PAUSED',
    });
    assert.equal(paused.status, 200, paused.text);
    assert.equal(paused.body.status, 'PAUSED');

    // PAUSED -> LIVE
    const relived = await fx.admin('post', `/projects/${fx.projectId}/campaigns/${id}/status`, {
      status: 'LIVE',
    });
    assert.equal(relived.status, 200, relived.text);
    assert.equal(relived.body.status, 'LIVE');
  } finally {
    fx.dispose();
  }
});

test('7. List as researcher and sales: 200, same rows, no secrets/link; GET link forbidden for researcher and sales', async () => {
  const fx = await createFixture();
  try {
    const created = await fx.admin(
      'post',
      `/projects/${fx.projectId}/campaigns`,
      validCampaignPayload(fx.brand, { name: 'Visible Campaign' }),
    );
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;

    const adminList = await fx.admin('get', `/projects/${fx.projectId}/campaigns`);
    const bdaList = await fx.bda.call('get', `/projects/${fx.projectId}/campaigns`);
    const salesList = await fx.sales.call('get', `/projects/${fx.projectId}/campaigns`);
    assert.equal(adminList.status, 200, adminList.text);
    assert.equal(bdaList.status, 200, bdaList.text);
    assert.equal(salesList.status, 200, salesList.text);

    assert.deepEqual(bdaList.body.campaigns, adminList.body.campaigns);
    assert.deepEqual(salesList.body.campaigns, adminList.body.campaigns);
    assert.equal(bdaList.body.campaigns.length, 1);

    const item = bdaList.body.campaigns[0] as Record<string, unknown>;
    assert.equal('token_enc' in item, false);
    assert.equal('token_hash' in item, false);
    assert.equal('token' in item, false);
    assert.equal('link' in item, false);
    assert.equal('url' in item, false);

    // GET link as researcher -> 403; as sales -> 403
    assert.equal(
      (await fx.bda.call('get', `/projects/${fx.projectId}/campaigns/${id}/link`)).status,
      403,
    );
    assert.equal(
      (await fx.sales.call('get', `/projects/${fx.projectId}/campaigns/${id}/link`)).status,
      403,
    );
    // Write routes as researcher and sales -> 403
    for (const caller of [fx.bda.call, fx.sales.call]) {
      assert.equal(
        (
          await caller(
            'put',
            `/projects/${fx.projectId}/campaigns/${id}`,
            validCampaignPayload(fx.brand, { name: 'Nope' }),
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await caller('post', `/projects/${fx.projectId}/campaigns/${id}/status`, {
            status: 'LIVE',
          })
        ).status,
        403,
      );
      assert.equal(
        (await caller('post', `/projects/${fx.projectId}/campaigns/${id}/rotate-link`)).status,
        403,
      );
    }

    // GET leads as researcher and sales -> 200
    assert.equal(
      (await fx.bda.call('get', `/projects/${fx.projectId}/campaigns/${id}/leads`)).status,
      200,
    );
    assert.equal(
      (await fx.sales.call('get', `/projects/${fx.projectId}/campaigns/${id}/leads`)).status,
      200,
    );
  } finally {
    fx.dispose();
  }
});

test('8. Counts: leads, qualified and interested are exact and scoped to campaign and project', async () => {
  const fx = await createFixture();
  try {
    const c1 = await fx.admin(
      'post',
      `/projects/${fx.projectId}/campaigns`,
      validCampaignPayload(fx.brand, { name: 'Target Campaign' }),
    );
    assert.equal(c1.status, 201, c1.text);
    const c1Id = c1.body.id as number;

    const c2 = await fx.admin(
      'post',
      `/projects/${fx.projectId}/campaigns`,
      validCampaignPayload(fx.brand, { name: 'Other Same-Project Campaign' }),
    );
    assert.equal(c2.status, 201, c2.text);
    const c2Id = c2.body.id as number;

    const cOtherProj = await fx.admin(
      'post',
      `/projects/${fx.otherProjectId}/campaigns`,
      validCampaignPayload(fx.brand, { name: 'Other Project Campaign' }),
    );
    assert.equal(cOtherProj.status, 201, cOtherProj.text);
    const cOtherProjId = cOtherProj.body.id as number;

    const at = new Date().toISOString();
    const addLead = (
      projectId: number,
      campaignId: number,
      name: string,
      status: string,
      stage?: string,
    ) => {
      const leadId = Number(
        fx.db
          .prepare(
            'INSERT INTO leads (project_id,campaign_id,name,name_key,status,contact_email,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
          )
          .run(
            projectId,
            campaignId,
            name,
            name.toLowerCase().replace(/[^a-z0-9]/g, ''),
            status,
            'secret@company.example',
            at,
            at,
          ).lastInsertRowid,
      );
      if (stage) {
        fx.db
          .prepare(
            `INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
             VALUES (?,?,'NEW',?,NULL,'Test',?,'system','')`,
          )
          .run(projectId, leadId, stage, at);
      }
      return leadId;
    };

    // Five companies in c1: one Replied, one Won, one qualified, two plain
    addLead(fx.projectId, c1Id, 'Replied Co', 'QUALIFIED', 'REPLIED');
    addLead(fx.projectId, c1Id, 'Won Co', 'QUALIFIED', 'WON');
    addLead(fx.projectId, c1Id, 'Qualified Co', 'QUALIFIED', 'QUALIFIED');
    addLead(fx.projectId, c1Id, 'Plain One Co', 'UNREVIEWED');
    addLead(fx.projectId, c1Id, 'Plain Two Co', 'UNREVIEWED');

    // Noise in c2 and in other project
    addLead(fx.projectId, c2Id, 'Other Camp Co', 'QUALIFIED', 'WON');
    addLead(fx.otherProjectId, cOtherProjId, 'Other Proj Co', 'QUALIFIED', 'WON');

    const listRes = await fx.admin('get', `/projects/${fx.projectId}/campaigns`);
    assert.equal(listRes.status, 200, listRes.text);
    const foundC1 = listRes.body.campaigns.find((c: { id: number }) => c.id === c1Id);
    assert.ok(foundC1);
    assert.equal(foundC1.leads, 5);
    assert.equal(foundC1.qualified, 3);
    assert.equal(foundC1.interested, 2);

    const foundC2 = listRes.body.campaigns.find((c: { id: number }) => c.id === c2Id);
    assert.ok(foundC2);
    assert.equal(foundC2.leads, 1);
    assert.equal(foundC2.qualified, 1);
    assert.equal(foundC2.interested, 1);

    // Paged leads endpoint also enforces the qualified gate (redacts locked leads' contact_email).
    const leadsRes = await fx.sales.call(
      'get',
      `/projects/${fx.projectId}/campaigns/${c1Id}/leads`,
    );
    assert.equal(leadsRes.status, 200, leadsRes.text);
    assert.equal(leadsRes.body.total, 5);
    const plainLead = leadsRes.body.leads.find((l: { name: string }) => l.name === 'Plain One Co');
    assert.equal(plainLead.contact_locked, true);
    assert.equal(plainLead.contact_email, '');
  } finally {
    fx.dispose();
  }
});

test('9. Rotate link: old token_hash gone, new link differs, token_enc decrypts to new token, audit excludes token', async () => {
  const fx = await createFixture();
  try {
    const created = await fx.admin(
      'post',
      `/projects/${fx.projectId}/campaigns`,
      validCampaignPayload(fx.brand, { name: 'Rotate Campaign' }),
    );
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;

    const beforeRow = fx.db
      .prepare('SELECT token_hash, token_enc FROM campaigns WHERE id=?')
      .get(id) as { token_hash: string; token_enc: string };
    const beforeLink = (
      await fx.admin('get', `/projects/${fx.projectId}/campaigns/${id}/link`)
    ).body.url as string;

    const rotated = await fx.admin(
      'post',
      `/projects/${fx.projectId}/campaigns/${id}/rotate-link`,
    );
    assert.equal(rotated.status, 200, rotated.text);
    const newLink = rotated.body.url as string;
    assert.notEqual(newLink, beforeLink);

    const afterRow = fx.db
      .prepare('SELECT token_hash, token_enc FROM campaigns WHERE id=?')
      .get(id) as { token_hash: string; token_enc: string };
    assert.notEqual(afterRow.token_hash, beforeRow.token_hash);
    assert.equal(
      fx.db.prepare('SELECT 1 FROM campaigns WHERE token_hash=?').get(beforeRow.token_hash),
      undefined,
    );

    const newToken = fx.secrets.decrypt(afterRow.token_enc);
    assert.equal(newLink, `${fx.origin}/c/${newToken}`);
    assert.equal(hash(newToken), afterRow.token_hash);

    const audits = fx.db
      .prepare("SELECT action, detail FROM audit_events WHERE project_id=? AND action='campaign.link_rotated'")
      .all(fx.projectId) as Array<{ action: string; detail: string }>;
    assert.equal(audits.length, 1);
    assert.ok(!audits[0].detail.includes(newToken));
    assert.ok(!audits[0].detail.includes(fx.secrets.decrypt(beforeRow.token_enc)));
  } finally {
    fx.dispose();
  }
});

test('10. Lane/channel edit: Manager and owning BDA 200, non-owner BDA 403, Sales 403, invalid 400, null clears, revision/qualification untouched, history written', async () => {
  const fx = await createFixture();
  try {
    const createdLead = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Lane Test Co',
      website: 'https://lanetest.example',
      country: 'UAE',
      assign_to: fx.bda.id,
    });
    assert.equal(createdLead.status, 201, createdLead.text);
    const leadId = createdLead.body.id as number;

    const before = fx.db
      .prepare('SELECT revision, status, score, qualified_revision FROM leads WHERE id=?')
      .get(leadId) as {
      revision: number;
      status: string;
      score: number | null;
      qualified_revision: number | null;
    };

    // Sales -> 403
    assert.equal(
      (
        await fx.sales.call('put', `/projects/${fx.projectId}/leads/${leadId}/lane-channel`, {
          lane: 'UAE SMEs',
          channel: 'Referral',
        })
      ).status,
      403,
    );

    // Non-owner BDA -> 403
    assert.equal(
      (
        await fx.bda2.call('put', `/projects/${fx.projectId}/leads/${leadId}/lane-channel`, {
          lane: 'UAE SMEs',
          channel: 'Referral',
        })
      ).status,
      403,
    );

    // Value not in list -> 400
    assert.equal(
      (
        await fx.bda.call('put', `/projects/${fx.projectId}/leads/${leadId}/lane-channel`, {
          lane: 'Unknown Lane',
          channel: 'Referral',
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await fx.bda.call('put', `/projects/${fx.projectId}/leads/${leadId}/lane-channel`, {
          lane: 'UAE SMEs',
          channel: 'Carrier Pigeon',
        })
      ).status,
      400,
    );

    // Owning BDA -> 200
    const bdaEdit = await fx.bda.call(
      'put',
      `/projects/${fx.projectId}/leads/${leadId}/lane-channel`,
      { lane: 'UAE SMEs', channel: 'Referral' },
    );
    assert.equal(bdaEdit.status, 200, bdaEdit.text);
    assert.equal(bdaEdit.body.lane, 'UAE SMEs');
    assert.equal(bdaEdit.body.channel, 'Referral');

    // Manager -> 200 and null clears
    const adminClear = await fx.admin(
      'put',
      `/projects/${fx.projectId}/leads/${leadId}/lane-channel`,
      { lane: null, channel: null },
    );
    assert.equal(adminClear.status, 200, adminClear.text);
    assert.equal(adminClear.body.lane, null);
    assert.equal(adminClear.body.channel, null);

    // Revision and qualification untouched
    const after = fx.db
      .prepare('SELECT revision, status, score, qualified_revision FROM leads WHERE id=?')
      .get(leadId) as typeof before;
    assert.deepEqual(after, before);

    // History lines written in lead_field_history and audit_events
    const history = fx.db
      .prepare(
        "SELECT field, previous_value, new_value, origin FROM lead_field_history WHERE project_id=? AND lead_id=? AND field IN ('lane','channel') ORDER BY id",
      )
      .all(fx.projectId, leadId) as Array<{
      field: string;
      previous_value: string;
      new_value: string;
      origin: string;
    }>;
    assert.ok(history.some((h) => h.field === 'lane' && h.new_value === 'UAE SMEs'));
    assert.ok(history.some((h) => h.field === 'channel' && h.new_value === 'Referral'));
    assert.ok(history.some((h) => h.field === 'lane' && h.previous_value === 'UAE SMEs' && h.new_value === ''));

    const auditRows = fx.db
      .prepare("SELECT action FROM audit_events WHERE project_id=? AND action='lead.lane_changed'")
      .all(fx.projectId);
    assert.equal(auditRows.length, 2);
  } finally {
    fx.dispose();
  }
});

test('11. Lists setting: Manager adds lane, 21st item 400, duplicate ignoring case 400, removed lane stays on company', async () => {
  const fx = await createFixture();
  try {
    // Any signed-in account can read
    const bdaGet = await fx.bda.call('get', '/settings/imt-lists');
    const salesGet = await fx.sales.call('get', '/settings/imt-lists');
    assert.equal(bdaGet.status, 200, bdaGet.text);
    assert.equal(salesGet.status, 200, salesGet.text);
    assert.deepEqual(bdaGet.body.lanes, ['Partner Tech', 'UAE SMEs', 'US/UK agencies']);

    // Non-Manager cannot write
    assert.equal(
      (await fx.bda.call('put', '/settings/imt-lists', bdaGet.body)).status,
      403,
    );
    assert.equal(
      (await fx.sales.call('put', '/settings/imt-lists', bdaGet.body)).status,
      403,
    );

    // Manager can add a lane
    const added = await fx.admin('put', '/settings/imt-lists', {
      ...bdaGet.body,
      lanes: [...bdaGet.body.lanes, 'DACH Industrial'],
    });
    assert.equal(added.status, 200, added.text);
    assert.ok(added.body.lanes.includes('DACH Industrial'));

    // Assign that lane to a company
    const leadRes = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Dach Co',
      website: 'https://dach.example',
    });
    assert.equal(leadRes.status, 201, leadRes.text);
    const setRes = await fx.admin(
      'put',
      `/projects/${fx.projectId}/leads/${leadRes.body.id}/lane-channel`,
      { lane: 'DACH Industrial', channel: 'Database' },
    );
    assert.equal(setRes.status, 200, setRes.text);

    // 21st item -> 400
    const twentyOne = Array.from({ length: 21 }, (_, i) => `Lane ${i + 1}`);
    assert.equal(
      (
        await fx.admin('put', '/settings/imt-lists', {
          ...added.body,
          lanes: twentyOne,
        })
      ).status,
      400,
    );

    // Duplicate ignoring case -> 400
    assert.equal(
      (
        await fx.admin('put', '/settings/imt-lists', {
          ...added.body,
          lanes: ['UAE SMEs', 'uae smes'],
        })
      ).status,
      400,
    );

    // Remove the lane from settings; company keeps showing it
    const removed = await fx.admin('put', '/settings/imt-lists', {
      ...added.body,
      lanes: ['Partner Tech', 'UAE SMEs', 'US/UK agencies'],
    });
    assert.equal(removed.status, 200, removed.text);

    const leadDetail = await fx.admin('get', `/projects/${fx.projectId}/leads/${leadRes.body.id}`);
    assert.equal(leadDetail.status, 200, leadDetail.text);
    assert.equal(leadDetail.body.lane, 'DACH Industrial');
  } finally {
    fx.dispose();
  }
});

test('12. Project deletion removes the project campaigns cleanly with no FK failures', async () => {
  const fx = await createFixture();
  try {
    const camp = await fx.admin(
      'post',
      `/projects/${fx.projectId}/campaigns`,
      validCampaignPayload(fx.brand, { name: 'Delete Me Campaign' }),
    );
    assert.equal(camp.status, 201, camp.text);

    const otherCamp = await fx.admin(
      'post',
      `/projects/${fx.otherProjectId}/campaigns`,
      validCampaignPayload(fx.brand, { name: 'Keep Me Campaign' }),
    );
    assert.equal(otherCamp.status, 201, otherCamp.text);

    // Attach a lead to the doomed campaign
    const at = new Date().toISOString();
    fx.db
      .prepare(
        'INSERT INTO leads (project_id,campaign_id,name,name_key,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run(fx.projectId, camp.body.id, 'Campaign Lead', 'campaignlead', at, at);

    const del = await fx.admin('delete', `/projects/${fx.projectId}`, {
      confirm_name: 'Project Alpha',
    });
    assert.equal(del.status, 200, del.text);

    assert.equal(
      (
        fx.db
          .prepare('SELECT COUNT(*) n FROM campaigns WHERE project_id=?')
          .get(fx.projectId) as { n: number }
      ).n,
      0,
    );
    assert.equal(
      (
        fx.db
          .prepare('SELECT COUNT(*) n FROM campaigns WHERE project_id=?')
          .get(fx.otherProjectId) as { n: number }
      ).n,
      1,
    );
    assert.deepEqual(fx.db.pragma('foreign_key_check'), []);
  } finally {
    fx.dispose();
  }
});

test('13. Audit: every write produces an audit_events row and none contains any form token', async () => {
  const fx = await createFixture();
  try {
    const tokens: string[] = [];

    const created = await fx.admin(
      'post',
      `/projects/${fx.projectId}/campaigns`,
      validCampaignPayload(fx.brand, { name: 'Audited Campaign' }),
    );
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    const link1 = (
      await fx.admin('get', `/projects/${fx.projectId}/campaigns/${id}/link`)
    ).body.url as string;
    tokens.push(link1.split('/c/')[1]);

    const edited = await fx.admin(
      'put',
      `/projects/${fx.projectId}/campaigns/${id}`,
      validCampaignPayload(fx.brand, { name: 'Audited Campaign v2' }),
    );
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.body.revision, 2);

    assert.equal(
      (
        await fx.admin('post', `/projects/${fx.projectId}/campaigns/${id}/status`, {
          status: 'LIVE',
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fx.admin('post', `/projects/${fx.projectId}/campaigns/${id}/status`, {
          status: 'PAUSED',
        })
      ).status,
      200,
    );

    const rot = await fx.admin('post', `/projects/${fx.projectId}/campaigns/${id}/rotate-link`);
    assert.equal(rot.status, 200, rot.text);
    tokens.push((rot.body.url as string).split('/c/')[1]);

    const actions = (
      fx.db
        .prepare("SELECT action, detail FROM audit_events WHERE project_id=? AND action LIKE 'campaign.%'")
        .all(fx.projectId) as Array<{ action: string; detail: string }>
    );
    const actionNames = actions.map((a) => a.action);
    assert.ok(actionNames.includes('campaign.created'));
    assert.ok(actionNames.includes('campaign.updated'));
    assert.ok(actionNames.includes('campaign.started'));
    assert.ok(actionNames.includes('campaign.paused'));
    assert.ok(actionNames.includes('campaign.link_rotated'));

    const allAudits = fx.db.prepare('SELECT detail FROM audit_events').all() as Array<{
      detail: string;
    }>;
    for (const token of tokens) {
      for (const row of allAudits) {
        assert.ok(!row.detail.includes(token), 'token must never appear in audit_events');
      }
    }
  } finally {
    fx.dispose();
  }
});

test('insertLead defaults channel for import and discovery and accepts explicit lane and channel', async () => {
  const fx = await createFixture();
  try {
    const baseLead = {
      website: '',
      country: '',
      city: '',
      industry: '',
      employee_count: '',
      contact_name: '',
      contact_role: '',
      contact_email: '',
      contact_phone: '',
      notes: '',
      list_data: {},
    };
    const rImp = insertLead(
      fx.db,
      fx.projectId,
      { ...baseLead, name: 'Imp Default Co' },
      { origin: 'import', actor: 'QA', via: 'import' },
    );
    const rDisc = insertLead(
      fx.db,
      fx.projectId,
      { ...baseLead, name: 'Disc Default Co' },
      { origin: 'import', actor: 'QA', via: 'discovery' },
    );
    const rExplicit = insertLead(
      fx.db,
      fx.projectId,
      { ...baseLead, name: 'Explicit Lane Co' },
      { origin: 'import', actor: 'QA', via: 'import', lane: 'Partner Tech', channel: 'Event' },
    );
    const read = (id: number) =>
      fx.db.prepare('SELECT lane, channel FROM leads WHERE id=?').get(id) as {
        lane: string | null;
        channel: string | null;
      };
    assert.deepEqual(read(rImp.id!), { lane: null, channel: 'Database' });
    assert.deepEqual(read(rDisc.id!), { lane: null, channel: 'Online search' });
    assert.deepEqual(read(rExplicit.id!), { lane: 'Partner Tech', channel: 'Event' });
  } finally {
    fx.dispose();
  }
});
