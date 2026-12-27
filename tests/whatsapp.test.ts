import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { chatLink, draftMessage, normalizePhone } from '../server/whatsapp';
import { HttpError } from '../server/validation';
import type { Generate } from '../server/ai';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import type { LeadContact } from '../shared/research';
import { WHATSAPP_REMAINS_NOTICE, type WhatsAppLeadState } from '../shared/whatsapp';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;

const adminPassword = 'Disposable-wa-admin-2026';
const bdaPassword = 'Disposable-wa-bda-2026';
const salesPassword = 'Disposable-wa-sales-2026';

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

function tempDir(prefix = 'innovista-whatsapp-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

const qualifyAi: Generate = async (_config, system, input) => {
  if (system.includes('candidate official website domains')) return { domains: [] };
  if (system.includes('extract company facts')) return { fields: [], notes: [] };
  const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
  if (!snapshot) return {};
  return {
    decision: 'QUALIFIED',
    score: 90,
    confidence: 95,
    summary: 'The company manufactures industrial pumps and buys third-party bearings.',
    criteria: snapshot.rubric.criteria.map((criterion) => ({
      criterion,
      outcome: 'MATCH',
      evidence: 'The official website states it manufactures industrial pumps.',
      source_ids: ['E2'],
    })),
    exclusions: snapshot.rubric.exclusions.map((criterion) => ({
      criterion,
      outcome: 'NO_MATCH',
      evidence: 'The official website states it buys third-party bearings.',
      source_ids: ['E2'],
    })),
    gaps: [],
    next_steps: ['Reach out to engineering.'],
  };
};

const fetchPumpSite = async (url: string) => ({
  url,
  content:
    'Pump Works GmbH manufactures industrial pumps with an in-house engineering team. It buys third-party bearings and does not manufacture bearings.',
  truncated: false,
  health: {
    viewport: false,
    socialLink: true,
    bytes: 12000,
    durationMs: 300,
    copyrightYear: 2026,
  },
});

const fetchHealthySite = async (url: string) => ({
  url,
  content:
    'Clean Pumps GmbH manufactures industrial pumps with an in-house engineering team. It buys third-party bearings and does not manufacture bearings.',
  truncated: false,
  health: {
    viewport: true,
    socialLink: true,
    bytes: 12000,
    durationMs: 300,
    copyrightYear: 2026,
  },
});

async function createFixture(options?: { weakSite?: boolean }) {
  const dir = tempDir();
  const origin = 'https://wa.example.com';
  const host = new URL(origin).host;
  const instance = createApp({
    dataDir: dir,
    origin,
    runJobs: false,
    haltPollMs: 20,
    stopGraceMs: 2000,
    generate: qualifyAi,
    fetchWebsite: options?.weakSite === false ? fetchHealthySite : fetchPumpSite,
  });

  const adminAgent = request.agent(instance.app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager WA',
    username: 'manager-wa',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);
  const adminUser = setup.body.user as { id: number; name: string };

  async function createProject(name: string, weakSiteOpportunity = false): Promise<Project> {
    const pRes = await admin('post', '/projects', {
      name,
      description: 'Find industrial pump manufacturers.',
      website: 'https://example.org',
      weak_site_opportunity: weakSiteOpportunity,
    });
    assert.equal(pRes.status, 201, pRes.text);
    let project = pRes.body as Project;

    const s1 = await admin('post', `/projects/${project.id}/sources`, {
      revision: project.revision,
      title: 'Training brief',
      content: 'Target industrial pump makers with engineers. Exclude bearing manufacturers.',
    });
    assert.equal(s1.status, 201, s1.text);
    project = (await admin('get', `/projects/${project.id}`)).body.project as Project;

    const s2 = await admin('post', `/projects/${project.id}/sources/website`, {
      revision: project.revision,
      url: 'https://example.org',
    });
    assert.equal(s2.status, 201, s2.text);
    project = (await admin('get', `/projects/${project.id}`)).body.project as Project;

    const rub = await admin('put', `/projects/${project.id}/training/rubric`, {
      revision: project.revision,
      rubric: {
        summary: 'Find industrial pump manufacturers with engineering teams.',
        criteria: ['Manufactures industrial pumps'],
        exclusions: ['Manufactures bearings'],
        questions: [],
      },
    });
    assert.equal(rub.status, 200, rub.text);

    const pub = await admin('post', `/projects/${project.id}/training/publish`, {
      revision: rub.body.revision,
    });
    assert.equal(pub.status, 200, pub.text);
    return pub.body as Project;
  }

  async function createUser(
    username: string,
    name: string,
    role: 'researcher' | 'sales',
    password: string,
    projectIds: number[],
  ) {
    const created = await admin('post', '/users', {
      name,
      username,
      password,
      role,
    });
    assert.equal(created.status, 201, created.text);
    const userId = created.body.id as number;
    if (projectIds.length) {
      const assigned = await admin('put', `/users/${userId}/projects`, { project_ids: projectIds });
      assert.equal(assigned.status, 200, assigned.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', {
      username,
      password,
    });
    assert.equal(login.status, 200, login.text);
    return {
      id: login.body.user.id as number,
      name: login.body.user.name as string,
      call: makeCaller(agent, login.body.csrf_token, host),
    };
  }

  async function createLead(
    projectId: number,
    overrides?: Partial<{
      name: string;
      website: string;
      contact_name: string;
      contact_phone: string;
      contact_email: string;
    }>,
  ): Promise<Lead> {
    const res = await admin('post', `/projects/${projectId}/leads`, {
      name: overrides?.name ?? 'Pump Works GmbH',
      website: overrides?.website ?? 'https://pumpworks.example',
      country: 'UAE',
      industry: 'Industrial Machinery',
      contact_name: overrides?.contact_name ?? 'Amina Haddad',
      contact_phone: overrides?.contact_phone ?? '+971 50 123 4567',
      contact_email: overrides?.contact_email ?? 'amina@pumpworks.example',
    });
    assert.equal(res.status, 201, res.text);
    return res.body as Lead;
  }

  async function qualifyLead(projectId: number, leadId: number) {
    const qRes = await admin('post', `/projects/${projectId}/leads/${leadId}/qualify`, {});
    assert.equal(qRes.status, 200, qRes.text);
    checkedCompany(instance.db,projectId,leadId);
    const decRes = await admin('post', `/projects/${projectId}/leads/${leadId}/check-decision`, {
      decision: 'QUALIFIED',
      from_stage: 'NEW',
    });
    assert.equal(decRes.status, 200, decRes.text);
  }

  async function moveToReplied(projectId: number, leadId: number) {
    const res = await admin('put', `/projects/${projectId}/leads/${leadId}/pipeline-status`, {
      from: 'QUALIFIED',
      status: 'REPLIED',
      reason: 'They asked for a technical follow-up and pricing.',
    });
    assert.equal(res.status, 200, res.text);
  }

  return {
    dir,
    app: instance.app,
    db: instance.db,
    admin,
    adminUser,
    createProject,
    createUser,
    createLead,
    qualifyLead,
    moveToReplied,
    dispose: () => cleanup(dir, instance.db),
  };
}

const VALID_OPT_IN = {
  phone: '+971 50 123 4567',
  source: 'THEY_MESSAGED_FIRST',
  wording: 'Please message me on WhatsApp with the technical brochure.',
  occurred_at: '2026-12-10T09:00:00.000Z',
};

test('1. normalizePhone formats country-coded numbers and rejects invalid ones with 400', () => {
  assert.equal(normalizePhone('+971 50 123 4567'), '+971501234567');
  assert.equal(normalizePhone('00971501234567'), '+971501234567');
  assert.equal(normalizePhone('(+971) 50-123-4567'), '+971501234567');

  for (const bad of ['0501234567', '12345', '+1234567890123456', 'abc', '']) {
    assert.throws(
      () => normalizePhone(bad),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        /country code/i.test(err.message),
      `Expected 400 for "${bad}"`,
    );
  }
});

test('2. chatLink builds exact wa.me URL and percent-encodes reserved characters', () => {
  assert.equal(
    chatLink('+971501234567', 'Hi there'),
    'https://wa.me/971501234567?text=Hi%20there',
  );
  const encoded = chatLink('+971501234567', 'a&b=c#d');
  assert.equal(encoded, 'https://wa.me/971501234567?text=a%26b%3Dc%23d');
  const parsed = new URL(encoded);
  assert.equal(parsed.origin, 'https://wa.me');
  assert.equal(parsed.pathname, '/971501234567');
  assert.equal(parsed.hash, '');
  assert.deepEqual([...parsed.searchParams.keys()], ['text']);
  assert.equal(parsed.searchParams.get('text'), 'a&b=c#d');
});

test('3. No opt-in: /link answers 409 even when switch is on and company is qualified', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Project 3');
    const lead = await f.createLead(project.id);
    await f.qualifyLead(project.id, lead.id);

    const toggle = await f.admin('put', '/settings/whatsapp', { enabled: true });
    assert.equal(toggle.status, 200, toggle.text);

    const res = await f.admin('post', `/projects/${project.id}/leads/${lead.id}/whatsapp/link`, {
      phone: '+971 50 123 4567',
      message: 'Hello from Innovista.',
    });
    assert.equal(res.status, 409, res.text);
  } finally {
    f.dispose();
  }
});

test('4. Opt-in recorded, switch off -> 409; after admin turns on -> 201 and logs whatsapp_chats', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Project 4');
    const lead = await f.createLead(project.id);
    await f.qualifyLead(project.id, lead.id);

    const optIn = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
      VALID_OPT_IN,
    );
    assert.equal(optIn.status, 201, optIn.text);

    const offRes = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/link`,
      {
        phone: '+971 50 123 4567',
        message: 'Hi Amina, following up as agreed.',
      },
    );
    assert.equal(offRes.status, 409, offRes.text);
    assert.match(offRes.body.error, /not switched on/i);

    const getSettingsOff = await f.admin('get', '/settings/whatsapp');
    assert.equal(getSettingsOff.status, 200);
    assert.equal(getSettingsOff.body.enabled, false);

    const toggle = await f.admin('put', '/settings/whatsapp', { enabled: true });
    assert.equal(toggle.status, 200, toggle.text);
    assert.equal(toggle.body.enabled, true);

    const onRes = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/link`,
      {
        phone: '+971 50 123 4567',
        message: 'Hi Amina, following up as agreed.',
      },
    );
    assert.equal(onRes.status, 201, onRes.text);
    assert.equal(
      onRes.body.url,
      'https://wa.me/971501234567?text=Hi%20Amina%2C%20following%20up%20as%20agreed.',
    );
    assert.equal(typeof onRes.body.chat_id, 'number');

    const chats = f.db
      .prepare('SELECT * FROM whatsapp_chats WHERE project_id=? AND lead_id=?')
      .all(project.id, lead.id) as Array<{ id: number; phone: string; message: string }>;
    assert.equal(chats.length, 1);
    assert.equal(chats[0].id, onRes.body.chat_id);
  } finally {
    f.dispose();
  }
});

test('5. Gate: before Qualified gets 409 on /link and /draft, GET masks phone; at Qualified shows full number', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Project 5');
    const lead = await f.createLead(project.id);
    assert.equal((await f.admin('put', '/settings/whatsapp', { enabled: true })).status, 200);

    // Recording opt-in works even before Qualified (inbound lead).
    const optIn = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
      VALID_OPT_IN,
    );
    assert.equal(optIn.status, 201, optIn.text);

    // GET masks phone before Qualified.
    const lockedGet = await f.admin('get', `/projects/${project.id}/leads/${lead.id}/whatsapp`);
    assert.equal(lockedGet.status, 200, lockedGet.text);
    const lockedBody = lockedGet.body as WhatsAppLeadState;
    assert.ok(lockedBody.numbers.length >= 1);
    assert.ok(!JSON.stringify(lockedBody).includes('971501234567'));
    assert.ok(!JSON.stringify(lockedBody).includes('501234567'));
    assert.match(lockedBody.numbers[0].phone_masked, /4567$/);
    assert.equal(lockedBody.numbers[0].phone, null);

    // /link and /draft refuse with 409 before Qualified.
    const linkLocked = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/link`,
      { phone: '+971 50 123 4567', message: 'Hello' },
    );
    assert.equal(linkLocked.status, 409, linkLocked.text);

    const draftLocked = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/draft`,
      { phone: '+971 50 123 4567' },
    );
    assert.equal(draftLocked.status, 409, draftLocked.text);

    // At Qualified, GET reveals the full number.
    await f.qualifyLead(project.id, lead.id);
    const openGet = await f.admin('get', `/projects/${project.id}/leads/${lead.id}/whatsapp`);
    assert.equal(openGet.status, 200, openGet.text);
    const openBody = openGet.body as WhatsAppLeadState;
    assert.equal(openBody.numbers[0].phone, '+971501234567');
  } finally {
    f.dispose();
  }
});

test('6. Roles: sales 404 unassigned, 403/409 at Qualified, 201 at Replied; researcher unassigned 404; admin-only settings and erase', async () => {
  const f = await createFixture();
  try {
    const p1 = await f.createProject('WA Assigned Project');
    const p2 = await f.createProject('WA Other Project');
    const lead1 = await f.createLead(p1.id);
    const lead2 = await f.createLead(p2.id, { name: 'Other Pumps' });

    const bda = await f.createUser('bda-wa', 'BDA WA', 'researcher', bdaPassword, [p1.id]);
    const sales = await f.createUser('sales-wa', 'Sales WA', 'sales', salesPassword, [p1.id]);

    assert.equal((await f.admin('put', '/settings/whatsapp', { enabled: true })).status, 200);
    await f.qualifyLead(p1.id, lead1.id);
    assert.equal(
      (
        await bda.call(
          'post',
          `/projects/${p1.id}/leads/${lead1.id}/whatsapp/opt-in`,
          VALID_OPT_IN,
        )
      ).status,
      201,
    );

    // Unassigned project -> 404 for sales and researcher.
    assert.equal(
      (await sales.call('get', `/projects/${p2.id}/leads/${lead2.id}/whatsapp`)).status,
      404,
    );
    assert.equal(
      (
        await sales.call('post', `/projects/${p2.id}/leads/${lead2.id}/whatsapp/link`, {
          phone: '+971501234567',
          message: 'Hi',
        })
      ).status,
      404,
    );
    assert.equal(
      (await bda.call('get', `/projects/${p2.id}/leads/${lead2.id}/whatsapp`)).status,
      404,
    );

    // Sales at Qualified -> 403 or 409 on /link and /draft.
    const salesAtQual = await sales.call(
      'post',
      `/projects/${p1.id}/leads/${lead1.id}/whatsapp/link`,
      { phone: '+971501234567', message: 'Hi Amina' },
    );
    assert.ok(
      salesAtQual.status === 403 || salesAtQual.status === 409,
      `Expected 403 or 409 for sales at Qualified, got ${salesAtQual.status}`,
    );

    // Move to Replied -> Sales gets 201 on /link.
    await f.moveToReplied(p1.id, lead1.id);
    const salesAtReplied = await sales.call(
      'post',
      `/projects/${p1.id}/leads/${lead1.id}/whatsapp/link`,
      { phone: '+971501234567', message: 'Hi Amina, happy to share next steps.' },
    );
    assert.equal(salesAtReplied.status, 201, salesAtReplied.text);

    // PUT /api/settings/whatsapp and DELETE .../whatsapp -> 403 for researcher and sales.
    assert.equal((await bda.call('put', '/settings/whatsapp', { enabled: false })).status, 403);
    assert.equal((await sales.call('put', '/settings/whatsapp', { enabled: false })).status, 403);
    assert.equal((await bda.call('get', '/settings/whatsapp')).status, 403);
    assert.equal((await sales.call('get', '/settings/whatsapp')).status, 403);
    assert.equal(
      (await bda.call('delete', `/projects/${p1.id}/leads/${lead1.id}/whatsapp`)).status,
      403,
    );
    assert.equal(
      (await sales.call('delete', `/projects/${p1.id}/leads/${lead1.id}/whatsapp`)).status,
      403,
    );
  } finally {
    f.dispose();
  }
});

test('7. Opt-out after opt-in: /link answers 409, whatsapp_suppressions holds phone, later opt-in is 409', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Project 7');
    const lead = await f.createLead(project.id);
    await f.qualifyLead(project.id, lead.id);
    assert.equal((await f.admin('put', '/settings/whatsapp', { enabled: true })).status, 200);

    assert.equal(
      (
        await f.admin(
          'post',
          `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
          VALID_OPT_IN,
        )
      ).status,
      201,
    );

    const optOut = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-out`,
      {
        phone: '+971 50 123 4567',
        source: 'OTHER',
        wording: 'Please stop messaging me on WhatsApp from now on.',
        occurred_at: '2026-12-11T10:00:00.000Z',
      },
    );
    assert.equal(optOut.status, 201, optOut.text);

    const linkAfterOptOut = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/link`,
      { phone: '+971 50 123 4567', message: 'Checking in' },
    );
    assert.equal(linkAfterOptOut.status, 409, linkAfterOptOut.text);

    const sup = f.db
      .prepare('SELECT phone FROM whatsapp_suppressions WHERE phone=?')
      .get('+971501234567') as { phone: string } | undefined;
    assert.equal(sup?.phone, '+971501234567');

    const reOptIn = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
      VALID_OPT_IN,
    );
    assert.equal(reOptIn.status, 409, reOptIn.text);
    assert.match(reOptIn.body.error, /asked not to be contacted on WhatsApp/i);
  } finally {
    f.dispose();
  }
});

test('8. Append-only: recording twice leaves two rows in whatsapp_consents', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Project 8');
    const lead = await f.createLead(project.id);

    assert.equal(
      (
        await f.admin(
          'post',
          `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
          VALID_OPT_IN,
        )
      ).status,
      201,
    );
    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`, {
          ...VALID_OPT_IN,
          source: 'CALL',
          wording: 'Confirmed again on our call that WhatsApp updates are fine.',
          occurred_at: '2026-12-11T11:00:00.000Z',
        })
      ).status,
      201,
    );

    const rows = f.db
      .prepare('SELECT id, source FROM whatsapp_consents WHERE project_id=? AND lead_id=? ORDER BY id')
      .all(project.id, lead.id) as Array<{ id: number; source: string }>;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].source, 'THEY_MESSAGED_FIRST');
    assert.equal(rows[1].source, 'CALL');

    // Source check: no UPDATE on whatsapp_consents anywhere in server/whatsapp.ts
    const src = fs.readFileSync(path.join(process.cwd(), 'server', 'whatsapp.ts'), 'utf8');
    assert.ok(!/\bUPDATE\s+whatsapp_consents\b/i.test(src), 'whatsapp_consents must never be updated');
  } finally {
    f.dispose();
  }
});

test('9. Evidence: evidence_call_id of another lead is 404; of this lead is 201', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Project 9');
    const leadA = await f.createLead(project.id, { name: 'Lead A' });
    const leadB = await f.createLead(project.id, { name: 'Lead B', website: 'https://leadb.example' });
    await f.qualifyLead(project.id, leadA.id);
    await f.qualifyLead(project.id, leadB.id);

    const callA = await f.admin('post', `/projects/${project.id}/leads/${leadA.id}/calls`, {
      outcome: 'CONNECTED',
      notes: 'Agreed to WhatsApp follow-up.',
    });
    assert.equal(callA.status, 201, callA.text);
    const callAId = (
      f.db
        .prepare('SELECT id FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
        .get(project.id, leadA.id) as { id: number }
    ).id;

    const callB = await f.admin('post', `/projects/${project.id}/leads/${leadB.id}/calls`, {
      outcome: 'CONNECTED',
      notes: 'Call on lead B.',
    });
    assert.equal(callB.status, 201, callB.text);
    const callBId = (
      f.db
        .prepare('SELECT id FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
        .get(project.id, leadB.id) as { id: number }
    ).id;

    // Foreign lead's call -> 404.
    const badEvidence = await f.admin(
      'post',
      `/projects/${project.id}/leads/${leadA.id}/whatsapp/opt-in`,
      {
        ...VALID_OPT_IN,
        source: 'CALL',
        evidence_call_id: callBId,
      },
    );
    assert.equal(badEvidence.status, 404, badEvidence.text);

    // Same lead's call -> 201.
    const goodEvidence = await f.admin(
      'post',
      `/projects/${project.id}/leads/${leadA.id}/whatsapp/opt-in`,
      {
        ...VALID_OPT_IN,
        source: 'CALL',
        evidence_call_id: callAId,
      },
    );
    assert.equal(goodEvidence.status, 201, goodEvidence.text);
  } finally {
    f.dispose();
  }
});

test('10. occurred_at tomorrow is 400 and wording of 5 characters is 400', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Project 10');
    const lead = await f.createLead(project.id);

    const tomorrow = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    const futureRes = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
      {
        ...VALID_OPT_IN,
        occurred_at: tomorrow,
      },
    );
    assert.equal(futureRes.status, 400, futureRes.text);

    const before2020 = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
      {
        ...VALID_OPT_IN,
        occurred_at: '2019-12-31T23:59:59.000Z',
      },
    );
    assert.equal(before2020.status, 400, before2020.text);

    const shortWording = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
      {
        ...VALID_OPT_IN,
        wording: 'short',
      },
    );
    assert.equal(shortWording.status, 400, shortWording.text);
  } finally {
    f.dispose();
  }
});

test('11. Erase removes consents and chats, keeps suppression, and audits whatsapp.erased', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Project 11');
    const lead = await f.createLead(project.id);
    await f.qualifyLead(project.id, lead.id);
    assert.equal((await f.admin('put', '/settings/whatsapp', { enabled: true })).status, 200);

    assert.equal(
      (
        await f.admin(
          'post',
          `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
          VALID_OPT_IN,
        )
      ).status,
      201,
    );
    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead.id}/whatsapp/link`, {
          phone: '+971501234567',
          message: 'Hello there from Innovista.',
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-out`, {
          phone: '+971501234567',
          source: 'OTHER',
          wording: 'Do not contact me on WhatsApp anymore.',
          occurred_at: '2026-12-11T12:00:00.000Z',
        })
      ).status,
      201,
    );

    const del = await f.admin('delete', `/projects/${project.id}/leads/${lead.id}/whatsapp`);
    assert.equal(del.status, 200, del.text);

    const consentCount = (
      f.db
        .prepare('SELECT COUNT(*) n FROM whatsapp_consents WHERE project_id=? AND lead_id=?')
        .get(project.id, lead.id) as { n: number }
    ).n;
    const chatCount = (
      f.db
        .prepare('SELECT COUNT(*) n FROM whatsapp_chats WHERE project_id=? AND lead_id=?')
        .get(project.id, lead.id) as { n: number }
    ).n;
    assert.equal(consentCount, 0);
    assert.equal(chatCount, 0);

    const sup = f.db
      .prepare('SELECT phone FROM whatsapp_suppressions WHERE phone=?')
      .get('+971501234567') as { phone: string } | undefined;
    assert.equal(sup?.phone, '+971501234567');

    const auditRow = f.db
      .prepare("SELECT action, detail FROM audit_events WHERE action='whatsapp.erased' ORDER BY id DESC LIMIT 1")
      .get() as { action: string; detail: string } | undefined;
    assert.equal(auditRow?.action, 'whatsapp.erased');
  } finally {
    f.dispose();
  }
});

test('12. Delete lead, then delete project: foreign_key_check is clean and whatsapp_suppressions survives', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Delete Project');
    const lead1 = await f.createLead(project.id, { name: 'Delete Lead One' });
    const lead2 = await f.createLead(project.id, {
      name: 'Delete Lead Two',
      website: 'https://leadtwo.example',
      contact_phone: '+971 50 999 8888',
    });
    await f.qualifyLead(project.id, lead1.id);
    await f.qualifyLead(project.id, lead2.id);
    assert.equal((await f.admin('put', '/settings/whatsapp', { enabled: true })).status, 200);

    // Lead 1: opt-in, chat, opt-out -> delete lead 1.
    assert.equal(
      (
        await f.admin(
          'post',
          `/projects/${project.id}/leads/${lead1.id}/whatsapp/opt-in`,
          VALID_OPT_IN,
        )
      ).status,
      201,
    );
    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead1.id}/whatsapp/link`, {
          phone: '+971501234567',
          message: 'Follow-up message',
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead1.id}/whatsapp/opt-out`, {
          phone: '+971501234567',
          source: 'OTHER',
          wording: 'Please remove my WhatsApp number from your list.',
          occurred_at: '2026-12-11T12:00:00.000Z',
        })
      ).status,
      201,
    );

    const delLead = await f.admin('delete', `/projects/${project.id}/leads/${lead1.id}`);
    assert.equal(delLead.status, 200, delLead.text);
    assert.deepEqual(f.db.pragma('foreign_key_check'), []);

    // Lead 2: opt-in, chat, opt-out -> delete entire project.
    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead2.id}/whatsapp/opt-in`, {
          phone: '+971 50 999 8888',
          source: 'WEB_FORM',
          wording: 'Yes, you can contact me on WhatsApp regarding this inquiry.',
          occurred_at: '2026-12-11T08:00:00.000Z',
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead2.id}/whatsapp/link`, {
          phone: '+971509998888',
          message: 'Following up on your web inquiry.',
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead2.id}/whatsapp/opt-out`, {
          phone: '+971509998888',
          source: 'OTHER',
          wording: 'No more WhatsApp messages please.',
          occurred_at: '2026-12-11T13:00:00.000Z',
        })
      ).status,
      201,
    );

    const delProject = await f.admin('delete', `/projects/${project.id}`, {
      confirm_name: project.name,
    });
    assert.equal(delProject.status, 200, delProject.text);
    assert.deepEqual(f.db.pragma('foreign_key_check'), []);

    const remaining = f.db
      .prepare('SELECT phone FROM whatsapp_suppressions ORDER BY phone')
      .all() as Array<{ phone: string }>;
    assert.deepEqual(
      remaining.map((r) => r.phone),
      ['+971501234567', '+971509998888'],
    );
  } finally {
    f.dispose();
  }
});

test('13. Audit rows contain at most four digits of the phone and never wording or message', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Audit Project');
    const lead = await f.createLead(project.id);
    await f.qualifyLead(project.id, lead.id);
    assert.equal((await f.admin('put', '/settings/whatsapp', { enabled: true })).status, 200);

    const secretWording = 'UniqueSecretWordingPhraseXYZ123 agreed on call';
    const secretMessage = 'UniqueSecretWhatsAppMessageABC987 hello';

    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`, {
          phone: '+971 50 123 4567',
          source: 'CALL',
          wording: secretWording,
          occurred_at: '2026-12-10T09:00:00.000Z',
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead.id}/whatsapp/link`, {
          phone: '+971 50 123 4567',
          message: secretMessage,
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await f.admin('post', `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-out`, {
          phone: '+971 50 123 4567',
          source: 'OTHER',
          wording: 'UniqueSecretOptOutPhraseQRS456 stop now',
          occurred_at: '2026-12-11T09:00:00.000Z',
        })
      ).status,
      201,
    );
    assert.equal(
      (await f.admin('delete', `/projects/${project.id}/leads/${lead.id}/whatsapp`)).status,
      200,
    );

    const events = f.db
      .prepare("SELECT action, detail FROM audit_events WHERE action LIKE 'whatsapp.%' OR action='settings.whatsapp_toggled'")
      .all() as Array<{ action: string; detail: string }>;
    assert.ok(events.length >= 4);
    for (const ev of events) {
      assert.ok(!ev.detail.includes(secretWording), `Wording leaked in ${ev.action}`);
      assert.ok(!ev.detail.includes(secretMessage), `Message leaked in ${ev.action}`);
      assert.ok(!ev.detail.includes('UniqueSecretOptOutPhraseQRS456'), `Opt-out wording leaked`);
      assert.ok(!ev.detail.includes('971501234567'), `Full phone leaked in ${ev.action}`);
      assert.ok(!ev.detail.includes('501234567'), `Phone suffix >4 digits leaked in ${ev.action}`);
      const digitRuns = ev.detail.match(/\d+/g) ?? [];
      for (const run of digitRuns) {
        assert.ok(run.length <= 4, `Audit detail has >4 digit run "${run}" in ${ev.action}: ${ev.detail}`);
      }
    }
  } finally {
    f.dispose();
  }
});

test('14. Draft contains first verified weak fact and sender name, no link, under 500 chars; handles no weak fact gracefully', async () => {
  const fWeak = await createFixture({ weakSite: true });
  try {
    const project = await fWeak.createProject('WA Draft Weak', true);
    const lead = await fWeak.createLead(project.id);
    await fWeak.qualifyLead(project.id, lead.id);
    assert.equal(
      (
        await fWeak.admin(
          'post',
          `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
          VALID_OPT_IN,
        )
      ).status,
      201,
    );

    const draftRes = await fWeak.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/draft`,
      { phone: '+971 50 123 4567' },
    );
    assert.equal(draftRes.status, 200, draftRes.text);
    const text = draftRes.body.text as string;
    assert.ok(text.length > 0 && text.length < 500, `Expected <500 chars, got ${text.length}`);
    assert.ok(text.includes('Manager WA'), `Expected sender name in "${text}"`);
    assert.ok(/mobile viewport/i.test(text), `Expected verified weak fact in "${text}"`);
    assert.ok(!/https?:\/\/|www\./i.test(text), `Draft must not contain links: "${text}"`);

    // Direct helper check too.
    const fullLead = (await fWeak.admin('get', `/projects/${project.id}/leads/${lead.id}`)).body as Lead;
    const direct = draftMessage(fWeak.db, project, fullLead, fWeak.adminUser);
    assert.ok(direct.includes('Manager WA'));
    assert.ok(direct.length < 500);
  } finally {
    fWeak.dispose();
  }

  // With no verified weak fact, returns a short greeting (200, no 500).
  const fClean = await createFixture({ weakSite: false });
  try {
    const project = await fClean.createProject('WA Draft Clean', false);
    const lead = await fClean.createLead(project.id, { name: 'Clean Pumps GmbH' });
    await fClean.qualifyLead(project.id, lead.id);
    assert.equal(
      (
        await fClean.admin(
          'post',
          `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
          VALID_OPT_IN,
        )
      ).status,
      201,
    );

    const draftRes = await fClean.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/draft`,
      { phone: '+971 50 123 4567' },
    );
    assert.equal(draftRes.status, 200, draftRes.text);
    const text = draftRes.body.text as string;
    assert.ok(text.length > 0 && text.length < 500);
    assert.ok(text.includes('Manager WA'));
    assert.ok(!/https?:\/\/|www\./i.test(text));
  } finally {
    fClean.dispose();
  }
});

test('15. Source-only check: server/whatsapp.ts imports no HTTP client so nothing can send', () => {
  const filePath = path.join(process.cwd(), 'server', 'whatsapp.ts');
  const source = fs.readFileSync(filePath, 'utf8');
  assert.ok(!/\bfetch\b/.test(source), 'server/whatsapp.ts must not use fetch');
  assert.ok(!/node:https?\b/.test(source), 'server/whatsapp.ts must not import node:http/https');
  assert.ok(!/['"]\.\/network['"]/.test(source), 'server/whatsapp.ts must not import ./network');
  assert.ok(!/server\/network/.test(source), 'server/whatsapp.ts must not reference server/network');
  assert.ok(!/\baxios\b|\bundici\b|\bgot\b/.test(source), 'server/whatsapp.ts must not use an HTTP client');
});

test('16. Contact erasure nulls contact_id on consents and notifies when WhatsApp records remain', async () => {
  const f = await createFixture();
  try {
    const project = await f.createProject('WA Contact Hook');
    const lead = await f.createLead(project.id);
    const addContact = await f.admin('post', `/projects/${project.id}/leads/${lead.id}/contacts`, {
      name: 'Nadia Mansour',
      role: 'Operations Director',
      phone: '+971 50 444 5555',
    });
    assert.equal(addContact.status, 201, addContact.text);
    const contact = addContact.body.contact as LeadContact;

    const optIn = await f.admin(
      'post',
      `/projects/${project.id}/leads/${lead.id}/whatsapp/opt-in`,
      {
        phone: '+971 50 444 5555',
        source: 'EMAIL_REPLY',
        wording: 'Feel free to reach me on WhatsApp using this number.',
        occurred_at: '2026-12-10T10:00:00.000Z',
        contact_id: contact.id,
      },
    );
    assert.equal(optIn.status, 201, optIn.text);

    const erase = await f.admin(
      'delete',
      `/projects/${project.id}/leads/${lead.id}/contacts/${contact.id}`,
    );
    assert.equal(erase.status, 200, erase.text);
    assert.equal(erase.headers['x-whatsapp-notice'], WHATSAPP_REMAINS_NOTICE);
    assert.equal(erase.body.whatsapp_notice, WHATSAPP_REMAINS_NOTICE);

    const row = f.db
      .prepare('SELECT contact_id FROM whatsapp_consents WHERE project_id=? AND lead_id=?')
      .get(project.id, lead.id) as { contact_id: number | null };
    assert.equal(row.contact_id, null);
  } finally {
    f.dispose();
  }
});
