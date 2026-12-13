import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { scoreBrands, resolveBrand } from '../server/brand-suggestion';
import type { Generate } from '../server/ai';
import type { Brand, BrandSuggestionResponse } from '../shared/brands';
import type { Lead, Project } from '../shared/types';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-bsug-admin-2026';
const bdaPassword = 'Disposable-bsug-bda-2026';
const salesPassword = 'Disposable-bsug-sales-2026';

const noAi: Generate = async () => {
  throw new Error('This test must never call an AI provider.');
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

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-brand-suggestion-'));
  const origin = 'https://brand-suggestion.example.com';
  const host = new URL(origin).host;
  const instance = createApp({
    dataDir: dir,
    origin,
    generate: noAi,
    fetchWebsite: async (url) => ({
      url,
      content: 'Company builds industrial systems. Contact: team@company.example.',
      truncated: false,
    }),
  });

  const adminAgent = request.agent(instance.app);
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
    const agent = request.agent(instance.app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id: created.body.id as number,
      call: makeCaller(agent, login.body.csrf_token, host),
    };
  }

  const bda = await createUser('BDA One', 'bda-one', bdaPassword, 'researcher');
  const sales = await createUser('Sales One', 'sales-one', salesPassword, 'sales');

  const proj1Res = await admin('post', '/projects', {
    name: 'Project One',
    website: 'https://one.example.org',
  });
  assert.equal(proj1Res.status, 201, proj1Res.text);
  const project1 = proj1Res.body as Project;

  const proj2Res = await admin('post', '/projects', {
    name: 'Project Two',
    website: 'https://two.example.org',
  });
  assert.equal(proj2Res.status, 201, proj2Res.text);
  const project2 = proj2Res.body as Project;

  // Assign BDA and Sales to project1 only (never project2).
  for (const member of [bda, sales]) {
    const res = await admin('put', `/users/${member.id}/projects`, { project_ids: [project1.id] });
    assert.equal(res.status, 200, res.text);
  }

  return {
    ...instance,
    dir,
    admin,
    bda,
    sales,
    project1,
    project2,
    dispose: () => cleanup(dir, instance.db),
  };
}

const sampleBrands = [
  {
    id: 1,
    name: 'Innovista Digital',
    sort_order: 0,
    services: ['AI Lead Desk', 'Build Desks'],
  },
  {
    id: 2,
    name: 'Second brand',
    sort_order: 1,
    services: ['Partner Desk', 'IMT Lead Engine'],
  },
];

test('1. scoreBrands: GOOD category for brand A and nothing for B scores 60 + strength vs strength only', () => {
  const result = scoreBrands({
    brands: sampleBrands,
    service_fit: [{ category: 'AI Lead Desk', fit: 'GOOD' }],
    best_service: '',
    opportunity_summary: '',
    score: 80,
    current: true,
  });

  // strength = round(15 * 80 / 100) = 12
  assert.equal(result.suggested_brand_id, 1);
  assert.equal(result.weak, false);
  assert.equal(result.brands.length, 2);

  const a = result.brands[0];
  const b = result.brands[1];
  assert.equal(a.brand_id, 1);
  assert.equal(a.name, 'Innovista Digital');
  assert.deepEqual(a.services, ['AI Lead Desk', 'Build Desks']);
  assert.deepEqual(a.components, { fit: 60, evidence: 0, strength: 12 });
  assert.equal(a.score, 72);
  assert.match(a.reason, /fits well/i);
  assert.equal(a.reason, 'AI Lead Desk fits well. The check rated it Good.');

  assert.equal(b.brand_id, 2);
  assert.deepEqual(b.components, { fit: 0, evidence: 0, strength: 12 });
  assert.equal(b.score, 12);
  assert.equal(b.reason, 'Nothing this brand offers matches what the check found.');
});

test('2. scoreBrands: POSSIBLE gives 35 and case difference ("ai lead desk") still matches', () => {
  const result = scoreBrands({
    brands: sampleBrands,
    service_fit: [{ category: '  ai lead desk ', fit: 'POSSIBLE' }],
    best_service: '',
    opportunity_summary: '',
    score: 0,
    current: true,
  });

  const a = result.brands[0];
  assert.equal(a.brand_id, 1);
  assert.deepEqual(a.components, { fit: 35, evidence: 0, strength: 0 });
  assert.equal(a.score, 35);
  assert.equal(a.reason, 'AI Lead Desk could fit. The check rated it Possible.');
  assert.equal(result.suggested_brand_id, 1);
  assert.equal(result.weak, false);
});

test('3. scoreBrands: evidence adds 25 in best_service, 15 in summary only, and 0 inside another word', () => {
  // In best_service -> +25
  const inBest = scoreBrands({
    brands: sampleBrands,
    service_fit: [],
    best_service: 'Build Desks',
    opportunity_summary: 'They also mentioned Partner Desk in passing.',
    score: null,
    current: true,
  });
  assert.deepEqual(inBest.brands[0].components, { fit: 0, evidence: 25, strength: 0 });
  assert.equal(inBest.brands[0].score, 25);
  assert.equal(
    inBest.brands[0].reason,
    'Nothing this brand offers matches what the check found. It is named in the opportunity summary.',
  );

  // In summary only -> +15
  assert.deepEqual(inBest.brands[1].components, { fit: 0, evidence: 15, strength: 0 });
  assert.equal(inBest.brands[1].score, 15);
  assert.equal(
    inBest.brands[1].reason,
    'Nothing this brand offers matches what the check found. It is named in the opportunity summary.',
  );

  // As part of another word ("Build Desks" inside "Rebuild Desks") -> +0
  const partialWord = scoreBrands({
    brands: sampleBrands,
    service_fit: [],
    best_service: 'Rebuild Desks',
    opportunity_summary: 'Looking to Rebuild Desks across offices.',
    score: null,
    current: true,
  });
  assert.deepEqual(partialWord.brands[0].components, { fit: 0, evidence: 0, strength: 0 });
  assert.equal(partialWord.brands[0].score, 0);
  assert.equal(
    partialWord.brands[0].reason,
    'Nothing this brand offers matches what the check found.',
  );
});

test('4. scoreBrands: tie goes to lower sort_order; both under 30 sets weak: true and still suggests a brand', () => {
  const tiedHigh = scoreBrands({
    brands: [
      { id: 10, name: 'Higher Sort', sort_order: 2, services: ['Partner Desk'] },
      { id: 20, name: 'Lower Sort', sort_order: 0, services: ['AI Lead Desk'] },
    ],
    service_fit: [
      { category: 'AI Lead Desk', fit: 'GOOD' },
      { category: 'Partner Desk', fit: 'GOOD' },
    ],
    best_service: '',
    opportunity_summary: '',
    score: 60,
    current: true,
  });
  assert.equal(tiedHigh.brands[0].brand_id, 20);
  assert.equal(tiedHigh.brands[0].score, tiedHigh.brands[1].score);
  assert.equal(tiedHigh.suggested_brand_id, 20);
  assert.equal(tiedHigh.weak, false);

  const bothUnder30 = scoreBrands({
    brands: [
      { id: 10, name: 'Higher Sort', sort_order: 2, services: ['Partner Desk'] },
      { id: 20, name: 'Lower Sort', sort_order: 0, services: ['AI Lead Desk'] },
    ],
    service_fit: [],
    best_service: '',
    opportunity_summary: 'Could maybe use Partner Desk later.',
    score: 50,
    current: true,
  });
  // Lower Sort: 0 + 0 + 8 = 8; Higher Sort: 0 + 15 + 8 = 23 (< 30)
  assert.equal(bothUnder30.suggested_brand_id, 10);
  assert.equal(bothUnder30.weak, true);

  const tiedUnder30 = scoreBrands({
    brands: [
      { id: 10, name: 'Higher Sort', sort_order: 2, services: ['Partner Desk'] },
      { id: 20, name: 'Lower Sort', sort_order: 0, services: ['AI Lead Desk'] },
    ],
    service_fit: [],
    best_service: '',
    opportunity_summary: '',
    score: 100,
    current: true,
  });
  // Both score 15 (< 30), tie goes to lower sort_order (20)
  assert.equal(tiedUnder30.suggested_brand_id, 20);
  assert.equal(tiedUnder30.weak, true);
});

test('5. scoreBrands: current: false zeroes strength and adds the out-of-date sentence', () => {
  const result = scoreBrands({
    brands: sampleBrands,
    service_fit: [{ category: 'AI Lead Desk', fit: 'GOOD' }],
    best_service: 'AI Lead Desk',
    opportunity_summary: '',
    score: 90,
    current: false,
  });

  assert.deepEqual(result.brands[0].components, { fit: 60, evidence: 25, strength: 0 });
  assert.equal(result.brands[0].score, 85);
  assert.equal(
    result.brands[0].reason,
    'AI Lead Desk fits well. The check rated it Good. It is named in the opportunity summary. The result is out of date. Check the company again.',
  );
  assert.deepEqual(result.brands[1].components, { fit: 0, evidence: 0, strength: 0 });
  assert.equal(
    result.brands[1].reason,
    'Nothing this brand offers matches what the check found. The result is out of date. Check the company again.',
  );
});

test('6. Lead with no run at all: every brand scores 0, weak: true, suggestion is the first brand, and leads.brand_id stays null', async () => {
  const f = await createFixture();
  try {
    const brands = (await f.admin('get', '/brands')).body as Brand[];
    const leadRes = await f.admin('post', `/projects/${f.project1.id}/leads`, {
      name: 'Unchecked Co',
      contact_email: 'info@unchecked.example',
    });
    assert.equal(leadRes.status, 201, leadRes.text);
    const lead = leadRes.body as Lead;

    const res = await f.admin(
      'get',
      `/projects/${f.project1.id}/leads/${lead.id}/brand-suggestion`,
    );
    assert.equal(res.status, 200, res.text);
    const body = res.body as BrandSuggestionResponse;

    assert.equal(body.brands.length, brands.length);
    for (const b of body.brands) {
      assert.equal(b.score, 0);
      assert.deepEqual(b.components, { fit: 0, evidence: 0, strength: 0 });
    }
    assert.equal(body.weak, true);
    assert.equal(body.suggested_brand_id, brands[0].id);
    assert.equal(body.brand_id, null);
    assert.equal(body.fixed, false);

    // Suggestion route must never write leads.brand_id by itself
    const stored = f.db
      .prepare('SELECT brand_id, brand_fixed_at FROM leads WHERE id=? AND project_id=?')
      .get(lead.id, f.project1.id) as { brand_id: number | null; brand_fixed_at: string | null };
    assert.equal(stored.brand_id, null);
    assert.equal(stored.brand_fixed_at, null);
  } finally {
    f.dispose();
  }
});

test('7. Route access and fixed flag: 404 cross-project/unreachable; BDA and Sales get 200; fixed flips true after SENT delivery', async () => {
  const f = await createFixture();
  try {
    const lead1 = (
      await f.admin('post', `/projects/${f.project1.id}/leads`, {
        name: 'Project One Lead',
        contact_email: 'one@lead.example',
      })
    ).body as Lead;
    const lead2 = (
      await f.admin('post', `/projects/${f.project2.id}/leads`, {
        name: 'Project Two Lead',
        contact_email: 'two@lead.example',
      })
    ).body as Lead;

    // 404 for lead belonging to another project
    const crossLead = await f.admin(
      'get',
      `/projects/${f.project1.id}/leads/${lead2.id}/brand-suggestion`,
    );
    assert.equal(crossLead.status, 404, crossLead.text);

    // 404 for unreachable project (BDA and Sales are not assigned to project2)
    const bdaUnreachable = await f.bda.call(
      'get',
      `/projects/${f.project2.id}/leads/${lead2.id}/brand-suggestion`,
    );
    assert.equal(bdaUnreachable.status, 404, bdaUnreachable.text);

    const salesUnreachable = await f.sales.call(
      'get',
      `/projects/${f.project2.id}/leads/${lead2.id}/brand-suggestion`,
    );
    assert.equal(salesUnreachable.status, 404, salesUnreachable.text);

    // BDA and Sales both get 200 on assigned project
    const bdaOk = await f.bda.call(
      'get',
      `/projects/${f.project1.id}/leads/${lead1.id}/brand-suggestion`,
    );
    assert.equal(bdaOk.status, 200, bdaOk.text);
    assert.equal((bdaOk.body as BrandSuggestionResponse).fixed, false);

    const salesOk = await f.sales.call(
      'get',
      `/projects/${f.project1.id}/leads/${lead1.id}/brand-suggestion`,
    );
    assert.equal(salesOk.status, 200, salesOk.text);
    assert.equal((salesOk.body as BrandSuggestionResponse).fixed, false);

    // Insert a SENT delivery for lead1 -> fixed flips to true
    f.db
      .prepare(
        `INSERT INTO email_deliveries
          (delivery_key, project_id, lead_id, recipient, status, message_id, started_at, error)
         VALUES (?, ?, ?, ?, 'SENT', NULL, ?, '')`,
      )
      .run('test:sent:1', f.project1.id, lead1.id, 'one@lead.example', Date.now());

    const afterSent = await f.bda.call(
      'get',
      `/projects/${f.project1.id}/leads/${lead1.id}/brand-suggestion`,
    );
    assert.equal(afterSent.status, 200, afterSent.text);
    assert.equal((afterSent.body as BrandSuggestionResponse).fixed, true);
  } finally {
    f.dispose();
  }
});

test('8. resolveBrand returns lead.brand_id over the suggestion and never writes leads.brand_id', async () => {
  const f = await createFixture();
  try {
    const brands = (await f.admin('get', '/brands')).body as Brand[];
    assert.ok(brands.length >= 2);
    const brandA = brands[0];
    const brandB = brands[1];

    const lead = (
      await f.admin('post', `/projects/${f.project1.id}/leads`, {
        name: 'Resolve Co',
        contact_email: 'owner@resolve.example',
      })
    ).body as Lead;

    // Seed a current published training and qualification run that strongly favors brandB
    const stamp = new Date().toISOString();
    f.db
      .prepare(
        `INSERT INTO training_versions (project_id, version, revision, snapshot_json, created_at, created_by)
         VALUES (?, 1, 1, '{}', ?, 'QA')`,
      )
      .run(f.project1.id, stamp);
    f.db
      .prepare('UPDATE projects SET active_version=1, revision=1, trained_revision=1 WHERE id=?')
      .run(f.project1.id);
    const runResult = {
      service_fit: [{ category: 'Partner Desk', fit: 'GOOD', reason: 'Strong partner channel', source_ids: [] }],
      opportunity: { summary: 'Clear fit for Partner Desk expansion.' },
      outreach: { why_qualified: 'Partner Desk fit.', call_script: '' },
    };
    const runId = Number(
      f.db
        .prepare(
          `INSERT INTO qualification_runs
            (project_id, lead_id, training_version, lead_revision, result_json, evidence_json, provider, model, created_at, created_by)
           VALUES (?, ?, 1, 1, ?, '[]', 'test', 'fixture', ?, 'QA')`,
        )
        .run(f.project1.id, lead.id, JSON.stringify(runResult), stamp).lastInsertRowid,
    );
    f.db
      .prepare(
        `UPDATE leads
         SET latest_run_id=?, qualified_revision=revision, training_version=1, score=80, service_fit=?
         WHERE id=? AND project_id=?`,
      )
      .run(runId, JSON.stringify([{ category: 'Partner Desk', fit: 'GOOD' }]), lead.id, f.project1.id);

    // Without brand_id chosen, resolveBrand returns the scored suggestion (brandB) and does NOT persist it
    const rawUnchosen = f.db
      .prepare('SELECT * FROM leads WHERE id=? AND project_id=?')
      .get(lead.id, f.project1.id) as Lead;
    assert.equal(resolveBrand(f.db, rawUnchosen), brandB.id);
    const stillNull = f.db
      .prepare('SELECT brand_id FROM leads WHERE id=? AND project_id=?')
      .get(lead.id, f.project1.id) as { brand_id: number | null };
    assert.equal(stillNull.brand_id, null);

    // Route confirms brandB is suggested with full fit + evidence + strength = 60 + 25 + 12 = 97
    const sugRes = await f.admin(
      'get',
      `/projects/${f.project1.id}/leads/${lead.id}/brand-suggestion`,
    );
    assert.equal(sugRes.status, 200, sugRes.text);
    const sug = sugRes.body as BrandSuggestionResponse;
    assert.equal(sug.suggested_brand_id, brandB.id);
    assert.equal(sug.weak, false);
    const bScore = sug.brands.find((b) => b.brand_id === brandB.id);
    assert.ok(bScore);
    assert.deepEqual(bScore.components, { fit: 60, evidence: 25, strength: 12 });
    assert.equal(bScore.score, 97);

    // Once the lead has its own brand_id (brandA), resolveBrand returns brandA over suggestion brandB
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project1.id}/leads/${lead.id}/brand`, {
          brand_id: brandA.id,
        })
      ).status,
      200,
    );
    const rawChosen = f.db
      .prepare('SELECT * FROM leads WHERE id=? AND project_id=?')
      .get(lead.id, f.project1.id) as Lead;
    assert.equal(resolveBrand(f.db, rawChosen), brandA.id);

    // And if brand_fixed_at is set, the suggestion still never alters leads.brand_id
    f.db
      .prepare('UPDATE leads SET brand_fixed_at=? WHERE id=? AND project_id=?')
      .run(stamp, lead.id, f.project1.id);
    const afterFixed = await f.admin(
      'get',
      `/projects/${f.project1.id}/leads/${lead.id}/brand-suggestion`,
    );
    assert.equal(afterFixed.status, 200, afterFixed.text);
    const fixedBody = afterFixed.body as BrandSuggestionResponse;
    assert.equal(fixedBody.brand_id, brandA.id);
    assert.equal(fixedBody.fixed, true);
    assert.equal(fixedBody.suggested_brand_id, brandB.id);
    const storedAfter = f.db
      .prepare('SELECT brand_id, brand_fixed_at FROM leads WHERE id=? AND project_id=?')
      .get(lead.id, f.project1.id) as { brand_id: number | null; brand_fixed_at: string | null };
    assert.equal(storedAfter.brand_id, brandA.id);
    assert.equal(storedAfter.brand_fixed_at, stamp);
  } finally {
    f.dispose();
  }
});
