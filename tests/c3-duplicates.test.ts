import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import Database from 'better-sqlite3';
import { preventLeadIdReuse } from '../server/duplicates-schema';
import { createApp } from '../server/app';
import { nameKey, now, websiteKey } from '../server/database';
import { currentStage, markQualified } from '../server/stages';
import type { Generate } from '../server/ai';
import type { Role } from '../shared/roles';

const adminPassword = 'Disposable-c3-dup-admin-2026!';
const memberPassword = 'Disposable-c3-dup-member-2026!';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-duplicates-'));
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
    name: 'Dup Manager',
    username: 'c3-dup-admin',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin: Caller = {
    id: setup.body.user.id as number,
    agent: adminAgent,
    csrf: setup.body.csrf_token as string,
    call: makeCall(adminAgent, setup.body.csrf_token as string),
  };

  const proj1 = (await admin.call('post', '/projects', { name: 'Alpha Project' })).body.id as number;
  const proj2 = (await admin.call('post', '/projects', { name: 'Beta Project' })).body.id as number;
  const proj3 = (await admin.call('post', '/projects', { name: 'Gamma Secret Project' })).body
    .id as number;

  async function createUser(
    username: string,
    name: string,
    role: Role,
    projectIds: number[],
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

  function insertRawLead(
    projectId: number,
    fields: {
      name: string;
      website?: string;
      country?: string;
      city?: string;
      industry?: string;
      notes?: string;
      contact_name?: string;
      contact_email?: string;
      contact_phone?: string;
      assigned_to?: number | null;
      brand_id?: number | null;
      brand_fixed_at?: string | null;
      created_at?: string;
    },
  ): number {
    const stamp = fields.created_at ?? now();
    const w = fields.website ?? '';
    return Number(
      instance.db
        .prepare(
          `INSERT INTO leads (
             project_id, name, name_key, website, website_key, country, city, industry, notes,
             contact_name, contact_email, contact_phone, assigned_to, brand_id, brand_fixed_at,
             created_at, updated_at
           ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          projectId,
          fields.name,
          nameKey(fields.name),
          w,
          websiteKey(w),
          fields.country ?? '',
          fields.city ?? '',
          fields.industry ?? '',
          fields.notes ?? '',
          fields.contact_name ?? '',
          fields.contact_email ?? '',
          fields.contact_phone ?? '',
          fields.assigned_to ?? null,
          fields.brand_id ?? null,
          fields.brand_fixed_at ?? null,
          stamp,
          stamp,
        ).lastInsertRowid,
    );
  }

  return {
    ...instance,
    dir,
    admin,
    proj1,
    proj2,
    proj3,
    createUser,
    insertRawLead,
    cleanup() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('duplicates: matches same website domain (ignoring www/scheme/path), newest first, older survives', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const older = fx.insertRawLead(fx.proj1, {
    name: 'Acme Bearings',
    website: 'https://www.acme-bearings.example/products',
    created_at: '2026-01-01T10:00:00.000Z',
  });
  const newer = fx.insertRawLead(fx.proj1, {
    name: 'Acme Industrial Division',
    website: 'http://acme-bearings.example/',
    created_at: '2026-02-01T10:00:00.000Z',
  });

  const res = await fx.admin.call('get', `/projects/${fx.proj1}/duplicates`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.pairs.length, 1);
  assert.equal(res.body.pairs[0].reason, 'same_website_domain');
  assert.equal(res.body.pairs[0].lead_a.id, older);
  assert.equal(res.body.pairs[0].lead_b.id, newer);
});

test('duplicates: matches same normalised name (umlauts, punctuation, legal suffixes)', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const a = fx.insertRawLead(fx.proj1, {
    name: 'Müller Antriebstechnik GmbH',
    created_at: '2026-01-01T10:00:00.000Z',
  });
  const b = fx.insertRawLead(fx.proj1, {
    name: 'Mueller Antriebstechnik Ltd.',
    created_at: '2026-01-05T10:00:00.000Z',
  });

  const res = await fx.admin.call('get', `/projects/${fx.proj1}/duplicates`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.pairs.length, 1);
  assert.equal(res.body.pairs[0].reason, 'same_name');
  assert.deepEqual([res.body.pairs[0].lead_a.id, res.body.pairs[0].lead_b.id], [a, b]);
});

test('duplicates: matches similar name ignoring legal suffixes in same country only', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const de1 = fx.insertRawLead(fx.proj1, {
    name: 'Nordic Precision Pumps GmbH',
    country: 'Germany',
    created_at: '2026-01-02T10:00:00.000Z',
  });
  const de2 = fx.insertRawLead(fx.proj1, {
    name: 'Nordic Precision Pump AG',
    country: 'Germany',
    created_at: '2026-01-03T10:00:00.000Z',
  });
  // Different country must NOT trigger similar_name match.
  fx.insertRawLead(fx.proj1, {
    name: 'Nordic Precision Pumps Ltd',
    country: 'Canada',
    created_at: '2026-01-04T10:00:00.000Z',
  });
  // Unrelated name in same country must NOT match.
  fx.insertRawLead(fx.proj1, {
    name: 'Bavaria Ceramic Valves GmbH',
    country: 'Germany',
    created_at: '2026-01-05T10:00:00.000Z',
  });

  const res = await fx.admin.call('get', `/projects/${fx.proj1}/duplicates`);
  assert.equal(res.status, 200, res.text);
  const similarPairs = (res.body.pairs as Array<{ reason: string; lead_a: { id: number }; lead_b: { id: number }; similarity: number | null }>).filter(
    (p) => p.reason === 'similar_name',
  );
  assert.equal(similarPairs.length, 1);
  assert.deepEqual([similarPairs[0].lead_a.id, similarPairs[0].lead_b.id], [de1, de2]);
  assert.ok((similarPairs[0].similarity ?? 0) >= 0.85);
});

test('duplicates: matches same business email domain (including lead_contacts) and ignores free email domains', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const e1 = fx.insertRawLead(fx.proj1, {
    name: 'Helix Robotics',
    contact_email: 'ceo@helixrobotics.example',
    created_at: '2026-01-01T10:00:00.000Z',
  });
  const e2 = fx.insertRawLead(fx.proj1, {
    name: 'Helix Automation Group',
    created_at: '2026-01-02T10:00:00.000Z',
  });
  // Put matching business email in lead_contacts on e2.
  fx.db
    .prepare(
      `INSERT INTO lead_contacts (project_id, lead_id, name, name_key, role, role_category, email, phone, source_url, evidence, created_at, created_by)
       VALUES (?,?, 'Maria', 'maria', 'VP', 'management', 'maria@helixrobotics.example', '', 'https://helixrobotics.example', 'Team page', ?, 'Admin')`,
    )
    .run(fx.proj1, e2, now());

  // Two distinct companies using gmail.com must NOT match.
  fx.insertRawLead(fx.proj1, {
    name: 'Solar Works Alpha',
    contact_email: 'alpha@gmail.com',
  });
  fx.insertRawLead(fx.proj1, {
    name: 'Desert Logistics Beta',
    contact_email: 'beta@gmail.com',
  });

  const res = await fx.admin.call('get', `/projects/${fx.proj1}/duplicates`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.pairs.length, 1);
  assert.equal(res.body.pairs[0].reason, 'same_email_domain');
  assert.deepEqual([res.body.pairs[0].lead_a.id, res.body.pairs[0].lead_b.id], [e1, e2]);
});

test('duplicates: matches same phone across formatting variants and lead_contacts', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const p1 = fx.insertRawLead(fx.proj1, {
    name: 'Summit Hydraulics',
    contact_phone: '+49 (89) 123-4567',
    created_at: '2026-01-01T10:00:00.000Z',
  });
  const p2 = fx.insertRawLead(fx.proj1, {
    name: 'Alpine Fluid Power',
    created_at: '2026-01-02T10:00:00.000Z',
  });
  fx.db
    .prepare(
      `INSERT INTO lead_contacts (project_id, lead_id, name, name_key, role, role_category, email, phone, source_url, evidence, created_at, created_by)
       VALUES (?,?, 'Hans', 'hans', 'Ops', 'other', '', '0049 89 1234567', 'https://alpine.example', 'Contact page', ?, 'Admin')`,
    )
    .run(fx.proj1, p2, now());

  const res = await fx.admin.call('get', `/projects/${fx.proj1}/duplicates`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.pairs.length, 1);
  assert.equal(res.body.pairs[0].reason, 'same_phone');
  const bda = await fx.createUser('dup_phones', 'Phones', 'researcher', [fx.proj1]);
  const member = await bda.call('get', `/projects/${fx.proj1}/duplicates`);
  assert.equal(member.status, 200);
  for (const response of [res,member]) {
    assert.equal(response.body.pairs[0].detail, 'Same phone number');
    assert.doesNotMatch(response.text, /49891234567|0049 89 1234567|49 \(89\) 123-4567/);
  }
  assert.deepEqual([res.body.pairs[0].lead_a.id, res.body.pairs[0].lead_b.id], [p1, p2]);
});

test('duplicates: Different companies is remembered permanently and Decide later hides until include_later=1', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const a = fx.insertRawLead(fx.proj1, { name: 'Dup A', website: 'https://shared-pair.example' });
  const b = fx.insertRawLead(fx.proj1, { name: 'Dup B', website: 'https://shared-pair.example' });
  const c = fx.insertRawLead(fx.proj1, { name: 'Later A', website: 'https://later-pair.example' });
  const d = fx.insertRawLead(fx.proj1, { name: 'Later B', website: 'https://later-pair.example' });

  // Mark (a, b) DIFFERENT (pass reversed order to verify canonicalization).
  const diffRes = await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/decision`, {
    lead_a_id: b,
    lead_b_id: a,
    decision: 'DIFFERENT',
  });
  assert.equal(diffRes.status, 200, diffRes.text);

  // Mark (c, d) LATER.
  const laterRes = await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/decision`, {
    lead_a_id: c,
    lead_b_id: d,
    decision: 'LATER',
  });
  assert.equal(laterRes.status, 200, laterRes.text);

  // Default list hides both.
  const def = await fx.admin.call('get', `/projects/${fx.proj1}/duplicates`);
  assert.equal(def.status, 200);
  assert.equal(def.body.pairs.length, 0);
  assert.equal(def.body.later_count, 1);

  // include_later=1 shows ONLY the LATER pair; DIFFERENT never reappears.
  const withLater = await fx.admin.call('get', `/projects/${fx.proj1}/duplicates?include_later=1`);
  assert.equal(withLater.status, 200);
  assert.equal(withLater.body.pairs.length, 1);
  assert.deepEqual([withLater.body.pairs[0].lead_a.id, withLater.body.pairs[0].lead_b.id], [c, d]);
});

test('duplicates: cross-project warning shows ONLY reachable project name (no other company data, no unreachable projects)', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const bda = await fx.createUser('bda_cross', 'BDA Cross', 'researcher', [fx.proj1, fx.proj2]);

  fx.insertRawLead(fx.proj1, {
    name: 'Global Pump 1',
    website: 'https://globalpump.example',
  });
  fx.insertRawLead(fx.proj1, {
    name: 'Global Pump 2',
    website: 'https://globalpump.example',
  });
  // Same domain in proj2 (BDA can reach) with confidential data.
  fx.insertRawLead(fx.proj2, {
    name: 'Secret Beta Lead Name',
    website: 'https://globalpump.example',
    contact_email: 'secret@globalpump.example',
    notes: 'Top secret deal notes',
  });
  // Same domain in proj3 (BDA CANNOT reach; Manager CAN reach).
  fx.insertRawLead(fx.proj3, {
    name: 'Secret Gamma Lead Name',
    website: 'https://globalpump.example',
  });

  // BDA sees ONLY Beta Project { id, name }, never Gamma Secret Project, never any lead data from Beta.
  const bdaList = await bda.call('get', `/projects/${fx.proj1}/duplicates`);
  assert.equal(bdaList.status, 200, bdaList.text);
  const bdaOther = bdaList.body.pairs[0].lead_a.other_projects as Array<Record<string, unknown>>;
  assert.deepEqual(bdaOther, [{ id: fx.proj2, name: 'Beta Project' }]);
  assert.deepEqual(Object.keys(bdaOther[0]).sort(), ['id', 'name']);
  assert.ok(!bdaList.text.includes('Secret Beta Lead Name'));
  assert.ok(!bdaList.text.includes('Top secret deal notes'));
  assert.ok(!bdaList.text.includes('Gamma Secret Project'));

  // Manager sees both Beta Project and Gamma Secret Project (still ONLY { id, name }).
  const mgrCross = await fx.admin.call(
    'get',
    `/projects/${fx.proj1}/duplicates/cross-project?domain=globalpump.example`,
  );
  assert.equal(mgrCross.status, 200);
  assert.deepEqual(mgrCross.body.projects, [
    { id: fx.proj2, name: 'Beta Project' },
    { id: fx.proj3, name: 'Gamma Secret Project' },
  ]);
});

test('duplicates & merge: role access (Manager only merge, BDA/Sales 403), View as 403, archived project 409', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const bda = await fx.createUser('bda_perm', 'BDA Perm', 'researcher', [fx.proj1]);
  const outsideBda = await fx.createUser('bda_out', 'BDA Outside', 'researcher', [fx.proj2]);
  const sales = await fx.createUser('sales_perm', 'Sales Perm', 'sales', [fx.proj1]);

  const keepId = fx.insertRawLead(fx.proj1, { name: 'Perm Co A', website: 'https://perm.example' });
  const dropId = fx.insertRawLead(fx.proj1, { name: 'Perm Co B', website: 'https://perm.example' });

  // Unassigned BDA -> 404.
  assert.equal((await outsideBda.call('get', `/projects/${fx.proj1}/duplicates`)).status, 404);

  // Assigned BDA -> can read duplicates and record decisions, 403 on merge-preview and merge.
  assert.equal((await bda.call('get', `/projects/${fx.proj1}/duplicates`)).status, 200);
  assert.equal(
    (
      await bda.call(
        'get',
        `/projects/${fx.proj1}/duplicates/merge-preview?keep_id=${keepId}&drop_id=${dropId}`,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await bda.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
        keep_id: keepId,
        drop_id: dropId,
        confirm: true,
      })
    ).status,
    403,
  );

  // Sales -> 403 on ALL duplicate and merge routes.
  assert.equal((await sales.call('get', `/projects/${fx.proj1}/duplicates`)).status, 403);
  assert.equal(
    (
      await sales.call('post', `/projects/${fx.proj1}/duplicates/decision`, {
        lead_a_id: keepId,
        lead_b_id: dropId,
        decision: 'DIFFERENT',
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await sales.call(
        'get',
        `/projects/${fx.proj1}/duplicates/merge-preview?keep_id=${keepId}&drop_id=${dropId}`,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await sales.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
        keep_id: keepId,
        drop_id: dropId,
        confirm: true,
      })
    ).status,
    403,
  );

  // Confirm required on merge (confirm: false -> 400).
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
        keep_id: keepId,
        drop_id: dropId,
        confirm: false,
      })
    ).status,
    400,
  );

  // View as -> read-only (403 on POST decision and POST merge).
  const va = await fx.admin.call('post', '/admin/view-as', { account_id: bda.id });
  assert.equal(va.status, 200);
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/decision`, {
        lead_a_id: keepId,
        lead_b_id: dropId,
        decision: 'LATER',
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
        keep_id: keepId,
        drop_id: dropId,
        confirm: true,
      })
    ).status,
    403,
  );
  await fx.admin.call('delete', '/admin/view-as');

  // Archived project -> 409 on POST decision and POST merge.
  assert.equal((await fx.admin.call('post', `/projects/${fx.proj1}/archive`, {})).status, 200);
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/decision`, {
        lead_a_id: keepId,
        lead_b_id: dropId,
        decision: 'DIFFERENT',
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
        keep_id: keepId,
        drop_id: dropId,
        confirm: true,
      })
    ).status,
    409,
  );
});

test('merging in either direction refuses to restore erased contact fields or people', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const p = fx.proj1;
  const erased = fx.insertRawLead(p, { name: 'Erased' });
  const other = fx.insertRawLead(p, { name: 'Duplicate', contact_email: 'gone@example.org' });
  fx.db.prepare('UPDATE leads SET contacts_erased_at=? WHERE project_id=? AND id=?').run(now(), p, erased);
  const refuse = async (keep_id: number, drop_id: number) => {
    const res = await fx.admin.call('post', '/projects/' + p + '/duplicates/merge', {
      keep_id, drop_id, confirm: true, field_choices: {},
    });
    assert.equal(res.status, 409, res.text);
    assert.match(res.body.error, /eras/i);
  };
  await refuse(erased, other);
  await refuse(other, erased);
  fx.db.prepare("UPDATE leads SET contact_email='' WHERE project_id=? AND id=?").run(p, other);
  fx.db.prepare(`INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,email,
    source_url,evidence,source_kind,created_at,created_by)
    VALUES(?,?,'Lee','lee','','other','gone@example.org','','','manual',?,'Manager')`).run(p, other, now());
  await refuse(erased, other);
});

test('merge refuses conflicting edited drafts for one sender and preserves both', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const p = fx.proj1;
  const keep_id = fx.insertRawLead(p, { name: 'First' });
  const drop_id = fx.insertRawLead(p, { name: 'Second' });
  for (const id of [keep_id, drop_id]) {
    fx.db.prepare(`INSERT INTO email_drafts(project_id,lead_id,account_id,revision,document_json,updated_at,ai_unapproved)
      VALUES(?,?,1,1,?,?,1)`).run(p, id, JSON.stringify({ subject: 'Draft ' + id }), now());
    fx.db.prepare(`INSERT INTO email_ai_origins(project_id,lead_id,account_id,body_hash,source,flags_json)
      VALUES(?,?,1,'previous','batch','{}')`).run(p, id);
  }
  const res = await fx.admin.call('post', '/projects/' + p + '/duplicates/merge', {
    keep_id, drop_id, confirm: true, field_choices: {},
  });
  assert.equal(res.status, 409, res.text);
  assert.match(res.body.error, /draft/i);
  assert.equal(fx.db.prepare('SELECT count(*) FROM email_drafts WHERE project_id=?').pluck().get(p), 2);
});

test('merging a later stage cannot unlock an unchecked survivor', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const keep = fx.insertRawLead(fx.proj1, { name: 'Unchecked' });
  const drop = fx.insertRawLead(fx.proj1, { name: 'Answered' });
  fx.db.prepare(`INSERT INTO lead_status_events
    (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
    VALUES (?,?,'CONTACTED','REPLIED',NULL,'IMT',?,'system','')`).run(fx.proj1, drop, now());
  const res = await fx.admin.call('post', '/projects/' + fx.proj1 + '/duplicates/merge', {
    keep_id: keep, drop_id: drop, confirm: true, field_choices: {},
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(currentStage(fx.db, fx.proj1, keep), 'NEW');
});

test('merge preserves the earliest fixed brand and rejects conflicting locks', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const brand = (name: string) =>
    Number(
      fx.db
        .prepare(
          "INSERT INTO brands(name,services_json,colour,sort_order,created_by,created_at,updated_at) VALUES (?,'[]','#111111',1,'Admin',?,?)",
        )
        .run(name, now(), now()).lastInsertRowid,
    );
  const a = brand('First'),
    b = brand('Second');
  const keep = fx.insertRawLead(fx.proj1, { name: 'A', brand_id: a });
  for (const [brand_id, stamp, status] of [
    [b, '2026-02-02', 200],
    [b, '2026-01-01', 200],
    [a, '2025-01-01', 409],
  ] as const) {
    const drop = fx.insertRawLead(fx.proj1, { name: stamp, brand_id, brand_fixed_at: stamp });
    const res = await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
      keep_id: keep,
      drop_id: drop,
      confirm: true,
      field_choices: { brand_id: 'keep' },
    });
    assert.equal(res.status, status, res.text);
    assert.deepEqual(
      fx.db
        .prepare('SELECT brand_id,brand_fixed_at FROM leads WHERE project_id=? AND id=?')
        .get(fx.proj1, keep),
      { brand_id: b, brand_fixed_at: status === 409 ? '2026-01-01' : stamp },
    );
  }
});

test('lead ID floor ignores embedded IDs, free text, untrusted JSON and text columns', (t) => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE leads(id INTEGER PRIMARY KEY AUTOINCREMENT);
    INSERT INTO leads VALUES(1);
    CREATE TABLE audit_events(action TEXT, detail TEXT);
    INSERT INTO audit_events VALUES
      ('lead.created','Company #9007199254740991'),
      ('lead.sales_next_step_updated','Company #9007199254740991'),
      ('lead.sales_next_step_updated','Company #9007199253740990'),
      ('leads.merged','Merged "Bad" (#9999) into "Name" (#42) into "Other" (#1).'),
      ('lead.created','{"lead_id":8000}'),
      ('lead.created','Merged "Fake" (#8888) into "Other" (#1).'),
      ('leads.merged','Merged "Company #9007199254740991" (#31) into "Lead #800" (#1).'),
      ('sales.opportunity_closed','Company #12, deal #40000, WON');
    CREATE TABLE assistant_actions(kind TEXT,plan_json TEXT);
    INSERT INTO assistant_actions VALUES
      ('bda','{"steps":[{"lead_id":29}],"notes":{"lead_id":9999}}'),
      ('campaign','{"rows":[{"id":9999}]}');
    CREATE TABLE lead_field_history(evidence TEXT);
    INSERT INTO lead_field_history VALUES('Merged from duplicate company #18 (Company #512)');
    CREATE TABLE lead_status_events(reason TEXT);
    INSERT INTO lead_status_events VALUES('Merged duplicate company #500 because of a referral');
    CREATE TABLE imported(lead_id TEXT);
    INSERT INTO imported VALUES('9000');
    CREATE TABLE external_import(lead_id INTEGER);
    INSERT INTO external_import VALUES(9000);
  `);
  preventLeadIdReuse(db, '.');
  preventLeadIdReuse(db, '.');
  assert.equal(db.prepare('INSERT INTO leads DEFAULT VALUES').run().lastInsertRowid, 32);
  assert.equal(db.prepare('INSERT INTO leads DEFAULT VALUES').run().lastInsertRowid, 33);
});

test('recheck quoted merge names on v1 installations without reserving another gap', (t) => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE leads(id INTEGER PRIMARY KEY AUTOINCREMENT);
    INSERT INTO leads VALUES(12);
    CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO meta VALUES('initialized','1'),('lead_id_floor_v1','12');
    CREATE TABLE audit_events(action TEXT,detail TEXT);
    INSERT INTO audit_events VALUES
      ('lead.sales_next_step_updated','Company #9007199254740991'),
      ('leads.merged','Merged "Acme "Pro" Pumps" (#50) into "Acme "Ltd"" (#12).');
  `);
  preventLeadIdReuse(db, '.');
  preventLeadIdReuse(db, '.');
  assert.equal(db.prepare('INSERT INTO leads DEFAULT VALUES').run().lastInsertRowid, 51);
});

test('unsafe reference leaves the installed sequence unchanged, including on restart', (t) => {
  for (const invalid of [
    "INSERT INTO audit_events VALUES('duplicates.marked_different','Pair #6 and #9007199254740991')",
    "INSERT INTO audit_events VALUES('sales.opportunity_closed','Company #9007199254740990, deal #1, WON')",
    'INSERT INTO email_deliveries VALUES(9223372036854775807)',
    `INSERT INTO assistant_messages VALUES('[{"company_id":9007199254740992}]')`,
  ]) {
    const db = new Database(':memory:');
    t.after(() => db.close());
    db.exec(`
      CREATE TABLE leads(id INTEGER PRIMARY KEY AUTOINCREMENT);
      INSERT INTO leads VALUES(12);
      CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);
      INSERT INTO meta VALUES('initialized','1');
      CREATE TABLE audit_events(action TEXT,detail TEXT);
      CREATE TABLE email_deliveries(lead_id INTEGER);
      INSERT INTO email_deliveries VALUES(50);
      CREATE TABLE assistant_messages(links_json TEXT);
    `);
    db.exec(invalid);
    preventLeadIdReuse(db, '.');
    preventLeadIdReuse(db, '.');
    assert.equal(db.prepare('INSERT INTO leads DEFAULT VALUES').run().lastInsertRowid, 13, invalid);
  }
});

test('merge previews video history and refuses two active audits without losing either', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const p = fx.proj1;
  const ids = ['Alpha', 'Beta'].map((name) => fx.insertRawLead(p, { name }));
  for (const id of ids) {
    fx.db
      .prepare(
        "INSERT INTO lead_videos(project_id,lead_id,created_by,created_at,updated_at) VALUES(?,?,'QA',?,?)",
      )
      .run(p, id, now(), now());
    fx.db
      .prepare(
        `INSERT INTO lead_audits(project_id,lead_id,channel,status,sent_by_id,sent_by,created_at,sent_at,week_start)
      SELECT ?,?,'MANUAL','SENT',id,name,?,?,? FROM accounts WHERE role='admin' LIMIT 1`,
      )
      .run(p, id, now(), now(), '2026-12-07');
  }
  const base = `/projects/${p}/duplicates/merge`;
  const preview = () => fx.admin.call('get', base + `-preview?keep_id=${ids[0]}&drop_id=${ids[1]}`);
  const merge = () =>
    fx.admin.call('post', base, {
      keep_id: ids[0],
      drop_id: ids[1],
      confirm: true,
      field_choices: {},
    });
  assert.equal((await preview()).status, 409);
  assert.equal((await merge()).status, 409);
  fx.db
    .prepare('UPDATE lead_audits SET voided_at=? WHERE project_id=? AND lead_id=?')
    .run(now(), p, ids[1]);
  assert.equal((await preview()).body.supersede_drop_video, true);
  const res = await merge();
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(
    fx.db
      .prepare(
        'SELECT superseded_at IS NULL FROM lead_videos WHERE project_id=? AND lead_id=? ORDER BY id',
      )
      .pluck()
      .all(p, ids[0]),
    [1, 0],
  );
  assert.equal(
    fx.db
      .prepare('SELECT count(*) FROM lead_audits WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(p, ids[0]),
    2,
  );
});

test('merge: moves every related table row exactly once (including runtime tasks & deal fields), applies field choices, writes audit & field history, removes loser', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const bda = await fx.createUser('bda_fullmerge', 'BDA Merge', 'researcher', [fx.proj1]);
  const stamp = now();

  const brand1 = Number(
    fx.db
      .prepare(
        "INSERT INTO brands (name, services_json, colour, sort_order, created_by, created_at, updated_at) VALUES ('Brand One','[]','#111111',1,'Admin',?,?)",
      )
      .run(stamp, stamp).lastInsertRowid,
  );
  const brand2 = Number(
    fx.db
      .prepare(
        "INSERT INTO brands (name, services_json, colour, sort_order, created_by, created_at, updated_at) VALUES ('Brand Two','[]','#222222',2,'Admin',?,?)",
      )
      .run(stamp, stamp).lastInsertRowid,
  );

  // Create keep (with fixed brand1) and drop (with richer city, industry, contact, sales_next_step).
  const keepId = fx.insertRawLead(fx.proj1, {
    name: 'CeramTech GmbH',
    website: 'https://ceramtech.example',
    country: 'Germany',
    city: 'Munich',
    industry: 'Bearings',
    notes: 'Keep notes',
    contact_email: 'keep@ceramtech.example',
    assigned_to: bda.id,
    brand_id: brand1,
    brand_fixed_at: stamp,
    created_at: '2026-01-01T10:00:00.000Z',
  });
  const dropId = fx.insertRawLead(fx.proj1, {
    name: 'CeramTech Industrial',
    website: 'https://ceramtech.example',
    country: 'Germany',
    city: 'Berlin',
    industry: 'Precision Ceramics',
    notes: 'Drop notes',
    contact_name: 'Anna Drop',
    contact_email: 'drop@ceramtech.example',
    contact_phone: '+4930123456',
    brand_id: brand2,
    created_at: '2026-02-01T10:00:00.000Z',
  });
  fx.db.prepare('UPDATE leads SET sales_next_step=? WHERE id=?').run('Send CAD sample', dropId);

  // Seed a training version and current qualification run on keepId before qualifying keep.
  fx.db
    .prepare(
      `INSERT INTO training_versions (project_id, version, revision, snapshot_json, created_at, created_by)
       VALUES (?, 1, 1, '{}', ?, 'Admin')`,
    )
    .run(fx.proj1, stamp);
  fx.db
    .prepare('UPDATE projects SET active_version=1, trained_revision=revision WHERE id=?')
    .run(fx.proj1);
  const keepRunId = Number(
    fx.db
      .prepare(
        `INSERT INTO qualification_runs (project_id, lead_id, training_version, lead_revision, result_json, evidence_json, provider, model, created_at, created_by)
         VALUES (?, ?, 1, 1, '{"decision":"QUALIFIED","score":88}', '[]', 'fake', 'fake-1', ?, 'Admin')`,
      )
      .run(fx.proj1, keepId, stamp).lastInsertRowid,
  );
  fx.db
    .prepare(
      "UPDATE leads SET latest_run_id=?, training_version=1, qualified_revision=revision, status='QUALIFIED', score=88 WHERE id=?",
    )
    .run(keepRunId, keepId);

  // Qualify keep so contact details are unlocked in preview.
  checkedCompany(fx.db,fx.proj1,keepId);
  markQualified(fx.db, {
    projectId: fx.proj1,
    leadId: keepId,
    user: { id: fx.admin.id, name: 'Dup Manager' },
  });

  checkedCompany(fx.db,fx.proj1,dropId);
  // Seed EVERY related table on dropId (and a colliding contact + existing rows on keepId).
  fx.db
    .prepare(
      `INSERT INTO lead_contacts (project_id, lead_id, name, name_key, role, role_category, email, phone, source_url, evidence, buying_role, created_at, created_by)
       VALUES (?, ?, 'Max Shared', 'maxshared', 'Engineer', 'engineering', 'max@ceramtech.example', '', 'https://ceramtech.example', 'About', NULL, ?, 'Admin')`,
    )
    .run(fx.proj1, keepId, stamp);
  fx.db
    .prepare(
      `INSERT INTO lead_contacts (project_id, lead_id, name, name_key, role, role_category, email, phone, source_url, evidence, buying_role, created_at, created_by)
       VALUES (?, ?, 'Max Shared', 'maxshared', '', 'engineering', '', '+4989000111', 'https://ceramtech.example', 'Contact', 'Decision maker', ?, 'Admin')`,
    )
    .run(fx.proj1, dropId, stamp);
  fx.db
    .prepare(
      `INSERT INTO lead_contacts (project_id, lead_id, name, name_key, role, role_category, email, phone, source_url, evidence, buying_role, created_at, created_by)
       VALUES (?, ?, 'Lisa Unique', 'lisaunique', 'Buyer', 'purchasing', 'lisa@ceramtech.example', '+4989000222', 'https://ceramtech.example', 'Team', 'Champion', ?, 'Admin')`,
    )
    .run(fx.proj1, dropId, stamp);

  fx.db
    .prepare(
      `INSERT INTO email_messages (project_id, lead_id, to_email, subject, body, status, created_by, created_at)
       VALUES (?, ?, 'drop@ceramtech.example', 'Hello', 'Body', 'SENT', 'Admin', ?)`,
    )
    .run(fx.proj1, dropId, stamp);
  fx.db
    .prepare(
      `INSERT INTO incoming_messages (account_key, uid_validity, uid, internet_message_id, references_json, from_email, from_name, to_email, subject, body, received_at, project_id, lead_id, created_at, mailbox_project_id)
       VALUES ('proj:1', '1', 101, '<msg-101@ceramtech.example>', '[]', 'drop@ceramtech.example', 'Anna', 'team@imt.example', 'Re: Hello', 'Interested', ?, ?, ?, ?, ?)`,
    )
    .run(stamp, fx.proj1, dropId, stamp, fx.proj1);
  fx.db
    .prepare(
      `INSERT INTO call_logs (project_id, lead_id, outcome, notes, created_by, created_at)
       VALUES (?, ?, 'CONNECTED', 'Spoke to buyer', 'Admin', ?)`,
    )
    .run(fx.proj1, dropId, stamp);
  fx.db
    .prepare(
      `INSERT INTO lead_comments (project_id, lead_id, author_id, author, body, created_at)
       VALUES (?, ?, ?, 'Dup Manager', 'Drop comment', ?)`,
    )
    .run(fx.proj1, dropId, fx.admin.id, stamp);
  fx.db
    .prepare(
      `INSERT INTO qualification_runs (project_id, lead_id, training_version, lead_revision, result_json, evidence_json, provider, model, created_at, created_by)
       VALUES (?, ?, 1, 1, '{"decision":"QUALIFIED","score":82}', '[]', 'fake', 'fake-1', ?, 'Admin')`,
    )
    .run(fx.proj1, dropId, stamp);
  fx.db
    .prepare(
      `INSERT INTO lead_research_runs (project_id, lead_id, origin, lead_revision, result_revision, summary_json, created_at, created_by)
       VALUES (?, ?, 'manual', 1, 1, '{}', ?, 'Admin')`,
    )
    .run(fx.proj1, dropId, stamp);
  fx.db
    .prepare(
      `INSERT INTO lead_research_citations (project_id, lead_id, field, value, evidence, source_url, source_kind, created_at, created_by)
       VALUES (?, ?, 'industry', 'Ceramics', 'Quote', 'https://ceramtech.example', 'website', ?, 'Admin')`,
    )
    .run(fx.proj1, dropId, stamp);
  fx.db
    .prepare(
      `INSERT INTO dna_sources (project_id, lead_id, kind, url, title, page_kind, text, content_hash, http_status, fetched_at)
       VALUES (?, ?, 'website', 'https://ceramtech.example/about', 'About', 'about', 'Ceramics', 'hash-about', 200, ?)`,
    )
    .run(fx.proj1, dropId, stamp);
  fx.db
    .prepare(
      `INSERT INTO dna_runs (project_id, lead_id, source_ids_json, questions_json, provider, model, input_tokens, output_tokens, created_by, created_at)
       VALUES (?, ?, '[]', '[]', 'fake', 'fake-1', 10, 10, 'Admin', ?)`,
    )
    .run(fx.proj1, dropId, stamp);
  fx.db
    .prepare(
      `INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
       VALUES (?, ?, 'NEW', 'ASSIGNED', ?, 'Dup Manager', ?, 'system', '')`,
    )
    .run(fx.proj1, dropId, fx.admin.id, stamp);
  fx.db
    .prepare(
      `INSERT INTO sales_handoffs (project_id, lead_id, note, source, expected_value, expected_currency, expected_close_date, confidence, close_date_pushes, given_by_id, given_by, given_at, updated_at)
       VALUES (?, ?, 'Ready for Sales', 'CALL', 5000, 'USD', '2026-09-30', 'likely', 1, ?, 'Dup Manager', ?, ?)`,
    )
    .run(fx.proj1, dropId, fx.admin.id, stamp, stamp);
  fx.db
    .prepare(
      `INSERT INTO deals (project_id, lead_id, outcome, plan, setup_fee, monthly_value, minimum_term_months, currency, competitor_name, created_by_id, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, 'OPEN', 'Enterprise', 1000, 5000, 12, 'USD', 'RivalCorp', ?, 'Dup Manager', ?, 'Dup Manager', ?)`,
    )
    .run(fx.proj1, dropId, fx.admin.id, stamp, stamp);
  fx.db
    .prepare(
      `INSERT INTO tasks (project_id, lead_id, owner_id, title, due_at, created_by_id, created_by, created_at, updated_at)
       VALUES (?, ?, ?, 'Send quote PDF', '2026-07-01', ?, 'Dup Manager', ?, ?)`,
    )
    .run(fx.proj1, dropId, bda.id, fx.admin.id, stamp, stamp);
  fx.db
    .prepare(
      `INSERT INTO lead_intake (project_id, lead_id, how, detail, created_at) VALUES (?, ?, 'PHONE', 'Called reception', ?)`,
    )
    .run(fx.proj1, dropId, stamp);
  fx.db
    .prepare(
      `INSERT INTO inbound_escalations (project_id, lead_id, came_to_us_at, escalated_at, working_minutes, notified_count)
       VALUES (?, ?, ?, ?, 250, 1)`,
    )
    .run(fx.proj1, dropId, stamp, stamp);
  fx.db
    .prepare(
      `INSERT INTO notifications (account_id, project_id, lead_id, kind, title, created_at)
       VALUES (?, ?, ?, 'created', 'Drop added', ?)`,
    )
    .run(fx.admin.id, fx.proj1, dropId, stamp);

  // Preview reports accurate move counts including tasks, deal, handoff, etc.
  const preview = await fx.admin.call(
    'get',
    `/projects/${fx.proj1}/duplicates/merge-preview?keep_id=${keepId}&drop_id=${dropId}`,
  );
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.moves.contacts, 2);
  assert.equal(preview.body.moves.emails, 1);
  assert.equal(preview.body.moves.incoming_messages, 1);
  assert.equal(preview.body.moves.calls, 1);
  assert.equal(preview.body.moves.comments, 1);
  assert.equal(preview.body.moves.research, 3);
  assert.equal(preview.body.moves.dna_sources, 2);
  assert.equal(preview.body.moves.handoff, true);
  assert.equal(preview.body.moves.deal, true);
  assert.equal(preview.body.moves.tasks, 1);
  assert.equal(preview.body.moves.intake, 1);

  fx.db.prepare("UPDATE lead_contacts SET source_kind='manual', source_url='', evidence='' WHERE project_id=? AND lead_id=? AND name_key='maxshared'").run(fx.proj1, dropId);
  const shared = (lead: number) =>
    fx.db
      .prepare("SELECT id FROM lead_contacts WHERE project_id=? AND lead_id=? AND name_key='maxshared'")
      .pluck()
      .get(fx.proj1, lead) as number;
  const named = Number(
    fx.db
      .prepare(
        `INSERT INTO email_deliveries(delivery_key,project_id,lead_id,recipient,status,started_at,contact_id)
         VALUES('merge-named',?,?,'max@shared.example','SENT',1,?)`,
      )
      .run(fx.proj1, dropId, shared(dropId)).lastInsertRowid,
  );
  fx.db.prepare('DELETE FROM email_drafts WHERE project_id=? AND account_id=?').run(fx.proj1, fx.admin.id);
  fx.db
    .prepare(
      `INSERT INTO email_drafts(project_id,lead_id,account_id,revision,document_json,updated_at) VALUES(?,?,?,1,?,?)`,
    )
    .run(fx.proj1, dropId, fx.admin.id, JSON.stringify({ to: 'max@shared.example', contact_id: shared(dropId) }), stamp);
  const lisa = fx.db.prepare("SELECT id FROM lead_contacts WHERE project_id=? AND lead_id=? AND name_key='lisaunique'")
    .pluck().get(fx.proj1, dropId);
  const group = (id: number) => JSON.stringify({
    to: 'lisa@ceramtech.example',
    contacts: [{ id: lisa, email: 'lisa@ceramtech.example' }, { id, email: 'max@ceramtech.example' }],
  });
  fx.db.prepare(
    'INSERT INTO email_drafts(project_id,lead_id,account_id,revision,document_json,updated_at) VALUES(?,?,?,1,?,?)',
  ).run(fx.proj1, dropId, bda.id, group(shared(dropId)), stamp);
  fx.db.prepare(
    `INSERT INTO scheduled_emails(project_id,lead_id,account_id,contact_id,created_by,to_email,subject,
      lead_revision,scheduled_for,created_at,updated_at)
     VALUES(?,?,?,?,'QA','max@ceramtech.example','Hello',1,1,?,?)`,
  ).run(fx.proj1, dropId, bda.id, shared(dropId), stamp, stamp);
  // Execute merge choosing drop's city, industry, notes and trying to overwrite fixed brand_id.
  const mergeRes = await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
    keep_id: keepId,
    drop_id: dropId,
    confirm: true,
    field_choices: {
      city: 'drop',
      industry: 'drop',
      notes: 'drop',
      brand_id: 'drop',
    },
  });
  assert.equal(mergeRes.status, 200, mergeRes.text);
  assert.equal(mergeRes.body.kept_id, keepId);
  assert.equal(mergeRes.body.dropped_id, dropId);
  assert.equal(
    fx.db.prepare('SELECT contact_id FROM email_deliveries WHERE id=?').pluck().get(named),
    shared(keepId),
  );
  assert.deepEqual(
    fx.db.prepare('SELECT contact_id,status FROM scheduled_emails WHERE project_id=? AND lead_id=?')
      .get(fx.proj1, keepId),
    { contact_id: shared(keepId), status: 'BLOCKED' },
  );
  assert.equal(
    fx.db.prepare('SELECT document_json FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?')
      .pluck().get(fx.proj1, keepId, bda.id),
    group(shared(keepId)),
  );
  // Approval compares the stored text, so the id must stay a whole number.
  assert.equal(
    fx.db
      .prepare('SELECT document_json FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?')
      .pluck()
      .get(fx.proj1, keepId, fx.admin.id),
    JSON.stringify({ to: 'max@shared.example', contact_id: shared(keepId) }),
  );

  const sources = JSON.parse(
    String(
      fx.db
        .prepare(
          "SELECT field_sources_json FROM lead_contacts WHERE project_id=? AND lead_id=? AND name_key='maxshared'",
        )
        .pluck()
        .get(fx.proj1, keepId),
    ),
  );
  assert.equal(sources.phone, 'manual');
  assert.equal(sources.email, 'website');
  // Losing lead is gone; FK check clean.
  assert.equal(fx.db.prepare('SELECT 1 FROM leads WHERE id=?').get(dropId), undefined);
  assert.deepEqual(fx.db.pragma('foreign_key_check'), []);

  // Survivor has field choices applied and fixed brand preserved.
  const kept = fx.db.prepare('SELECT * FROM leads WHERE id=?').get(keepId) as Record<string, unknown>;
  assert.equal(kept.city, 'Berlin');
  assert.equal(kept.industry, 'Precision Ceramics');
  assert.equal(kept.notes, 'Drop notes');
  assert.equal(kept.brand_id, brand1, 'fixed brand on survivor must never be overwritten');

  // Every related table moved onto keepId exactly once!
  const countFor = (tbl: string) =>
    (
      fx.db.prepare(`SELECT COUNT(*) n FROM "${tbl}" WHERE project_id=? AND lead_id=?`).get(fx.proj1, keepId) as {
        n: number;
      }
    ).n;
  assert.equal(countFor('company_checks'),2);
  assert.equal(countFor('address_confirmations'),0);
  assert.ok(countFor('address_confirmation_history')>=2);
  assert.equal(fx.db.prepare('SELECT count(*) FROM company_checks WHERE project_id=? AND lead_id=? AND voided_at IS NULL').pluck().get(fx.proj1,keepId),0);
  assert.equal(countFor('lead_contacts'), 2); // Max Shared merged + Lisa Unique moved
  const mergedMax = fx.db
    .prepare("SELECT email, phone, buying_role FROM lead_contacts WHERE project_id=? AND lead_id=? AND name_key='maxshared'")
    .get(fx.proj1, keepId) as { email: string; phone: string; buying_role: string };
  assert.deepEqual(mergedMax, {
    email: 'max@ceramtech.example',
    phone: '+4989000111',
    buying_role: 'Decision maker',
  });
  assert.equal(countFor('email_messages'), 1);
  assert.equal(countFor('incoming_messages'), 1);
  assert.equal(countFor('call_logs'), 1);
  assert.equal(countFor('lead_comments'), 1);
  assert.equal(countFor('qualification_runs'), 2); // keep's original run + drop's moved run
  assert.equal(countFor('lead_research_runs'), 1);
  assert.equal(countFor('lead_research_citations'), 1);
  assert.equal(countFor('dna_sources'), 1);
  assert.equal(countFor('dna_runs'), 1);
  assert.equal(countFor('sales_handoffs'), 1);
  assert.equal(countFor('deals'), 1);
  assert.equal(countFor('tasks'), 1);
  assert.equal(countFor('lead_intake'), 1);
  assert.equal(countFor('inbound_escalations'), 1);
  assert.equal(countFor('notifications'), 1);

  // Deal and hand-off forecast fields preserved on moved rows.
  const movedDeal = fx.db
    .prepare('SELECT plan, competitor_name FROM deals WHERE project_id=? AND lead_id=?')
    .get(fx.proj1, keepId) as { plan: string; competitor_name: string };
  assert.deepEqual(movedDeal, {
    plan: 'Enterprise',
    competitor_name: 'RivalCorp',
  });
  const movedHandoff = fx.db
    .prepare(
      'SELECT expected_value, expected_currency, expected_close_date, confidence, close_date_pushes FROM sales_handoffs WHERE project_id=? AND lead_id=?',
    )
    .get(fx.proj1, keepId) as {
    expected_value: number | null;
    expected_currency: string | null;
    expected_close_date: string | null;
    confidence: string | null;
    close_date_pushes: number;
  };
  assert.deepEqual(movedHandoff, {
    expected_value: 5000,
    expected_currency: 'USD',
    expected_close_date: '2026-09-30',
    confidence: 'likely',
    close_date_pushes: 1,
  });

  // Survivor stage did not regress from QUALIFIED.
  assert.equal(currentStage(fx.db, fx.proj1, keepId), 'QUALIFIED');

  // Audit event and field history written.
  const auditRow = fx.db
    .prepare("SELECT detail FROM audit_events WHERE project_id=? AND action='leads.merged'")
    .get(fx.proj1) as { detail: string } | undefined;
  assert.ok(auditRow?.detail.includes(`#${dropId}`));
  const historyFields = (
    fx.db
      .prepare('SELECT field, previous_value, new_value FROM lead_field_history WHERE project_id=? AND lead_id=?')
      .all(fx.proj1, keepId) as Array<{ field: string; previous_value: string; new_value: string }>
  );
  assert.ok(historyFields.some((h) => h.field === 'city' && h.previous_value === 'Munich' && h.new_value === 'Berlin'));
  assert.ok(historyFields.some((h) => h.field === 'industry' && h.new_value === 'Precision Ceramics'));

  // Blank sales_next_step on survivor should copy from drop.
  assert.equal(kept.sales_next_step, 'Send CAD sample');
});

test('merge: merges blank deal fields (including runtime W1-D columns) when both companies have deals, and preserves conflicting handoff note', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const stamp = now();

  const keepId = fx.insertRawLead(fx.proj1, { name: 'Dual Deal Keep', website: 'https://dualdeal.example' });
  const dropId = fx.insertRawLead(fx.proj1, { name: 'Dual Deal Drop', website: 'https://dualdeal.example' });

  fx.db
    .prepare(
      `INSERT INTO deals (project_id, lead_id, outcome, plan, setup_fee, monthly_value, minimum_term_months, currency, competitor_name, created_by_id, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, 'OPEN', 'Starter', 500, 2000, 6, 'USD', '', ?, 'Admin', ?, 'Admin', ?)`,
    )
    .run(fx.proj1, keepId, fx.admin.id, stamp, stamp);
  fx.db
    .prepare(
      `INSERT INTO deals (project_id, lead_id, outcome, plan, setup_fee, monthly_value, minimum_term_months, currency, competitor_name, created_by_id, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, 'OPEN', 'Enterprise', 1000, 9000, 12, 'USD', 'AcmeCompetitor', ?, 'Admin', ?, 'Admin', ?)`,
    )
    .run(fx.proj1, dropId, fx.admin.id, stamp, stamp);

  fx.db
    .prepare(
      `INSERT INTO sales_handoffs (project_id, lead_id, note, source, expected_value, expected_currency, expected_close_date, confidence, close_date_pushes, given_by_id, given_by, given_at, updated_at)
       VALUES (?, ?, 'Keep handoff note', 'REPLY', NULL, NULL, NULL, NULL, 0, ?, 'Admin', ?, ?)`,
    )
    .run(fx.proj1, keepId, fx.admin.id, stamp, stamp);
  fx.db
    .prepare(
      `INSERT INTO sales_handoffs (project_id, lead_id, note, source, expected_value, expected_currency, expected_close_date, confidence, close_date_pushes, given_by_id, given_by, given_at, updated_at)
       VALUES (?, ?, 'Drop handoff note', 'CALL', 9000, 'USD', '2026-11-15', 'likely', 1, ?, 'Admin', ?, ?)`,
    )
    .run(fx.proj1, dropId, fx.admin.id, stamp, stamp);

  const res = await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
    keep_id: keepId,
    drop_id: dropId,
    confirm: true,
  });
  assert.equal(res.status, 200, res.text);

  // Survivor keeps its own non-empty plan/monthly_value, while adopting drop's non-empty competitor_name.
  const deal = fx.db
    .prepare('SELECT plan, monthly_value, competitor_name FROM deals WHERE project_id=? AND lead_id=?')
    .get(fx.proj1, keepId) as {
    plan: string;
    monthly_value: number;
    competitor_name: string;
  };
  assert.deepEqual(deal, {
    plan: 'Starter',
    monthly_value: 2000,
    competitor_name: 'AcmeCompetitor',
  });

  // Drop's handoff note was preserved as a comment on keepId.
  const comments = fx.db
    .prepare('SELECT body FROM lead_comments WHERE project_id=? AND lead_id=?')
    .all(fx.proj1, keepId) as Array<{ body: string }>;
  assert.ok(comments.some((c) => c.body.includes('Drop handoff note')));

  // Survivor's hand-off adopts drop's non-empty forecast fields when blank on survivor.
  const handoff = fx.db
    .prepare(
      'SELECT expected_value, expected_currency, expected_close_date, confidence, close_date_pushes FROM sales_handoffs WHERE project_id=? AND lead_id=?',
    )
    .get(fx.proj1, keepId) as {
    expected_value: number | null;
    expected_currency: string | null;
    expected_close_date: string | null;
    confidence: string | null;
    close_date_pushes: number;
  };
  assert.deepEqual(handoff, {
    expected_value: 9000,
    expected_currency: 'USD',
    expected_close_date: '2026-11-15',
    confidence: 'likely',
    close_date_pushes: 1,
  });
});

test('merge: keeps workspace-wide email and WhatsApp suppression rows completely untouched', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const stamp = now();
  const keepId = fx.insertRawLead(fx.proj1, {
    name: 'Suppress Keep Co',
    website: 'https://suppress-merge.example',
    contact_email: 'keep@suppress-merge.example',
    contact_phone: '+49111222333',
  });
  const dropId = fx.insertRawLead(fx.proj1, {
    name: 'Suppress Drop Co',
    website: 'https://suppress-merge.example',
    contact_email: 'drop@suppress-merge.example',
    contact_phone: '+49444555666',
  });

  fx.db
    .prepare('INSERT INTO email_suppressions (recipient, reason, created_at) VALUES (?,?,?)')
    .run('keep@suppress-merge.example', 'unsubscribed', stamp);
  fx.db
    .prepare('INSERT INTO email_suppressions (recipient, reason, created_at) VALUES (?,?,?)')
    .run('drop@suppress-merge.example', 'bounced', stamp);
  fx.db
    .prepare('INSERT INTO whatsapp_suppressions (phone, reason, created_at) VALUES (?,?,?)')
    .run('+49444555666', 'Opt out', stamp);

  const emailSupBefore = fx.db
    .prepare('SELECT * FROM email_suppressions ORDER BY recipient')
    .all();
  const waSupBefore = fx.db
    .prepare('SELECT * FROM whatsapp_suppressions ORDER BY phone')
    .all();

  const res = await fx.admin.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
    keep_id: keepId,
    drop_id: dropId,
    confirm: true,
  });
  assert.equal(res.status, 200, res.text);

  assert.deepEqual(
    fx.db.prepare('SELECT * FROM email_suppressions ORDER BY recipient').all(),
    emailSupBefore,
  );
  assert.deepEqual(
    fx.db.prepare('SELECT * FROM whatsapp_suppressions ORDER BY phone').all(),
    waSupBefore,
  );
});

test('merge: two concurrent merges at once serialize cleanly with one success and one 404 (never 500 or duplicate moves)', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const keepId = fx.insertRawLead(fx.proj1, { name: 'Race Keep', website: 'https://race.example' });
  const dropId = fx.insertRawLead(fx.proj1, { name: 'Race Drop', website: 'https://race.example' });
  fx.db
    .prepare(
      'INSERT INTO lead_comments (project_id, lead_id, author_id, author, body, created_at) VALUES (?,?,?,?,?,?)',
    )
    .run(fx.proj1, dropId, fx.admin.id, 'Dup Manager', 'Only once', now());

  const [r1, r2] = await Promise.all([
    fx.admin.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
      keep_id: keepId,
      drop_id: dropId,
      confirm: true,
    }),
    fx.admin.call('post', `/projects/${fx.proj1}/duplicates/merge`, {
      keep_id: dropId,
      drop_id: keepId,
      confirm: true,
    }),
  ]);

  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 404]);

  const remainingLeads = fx.db
    .prepare('SELECT id FROM leads WHERE project_id=?')
    .all(fx.proj1) as Array<{ id: number }>;
  assert.equal(remainingLeads.length, 1);

  const commentCount = (
    fx.db
      .prepare('SELECT COUNT(*) n FROM lead_comments WHERE project_id=? AND lead_id=?')
      .get(fx.proj1, remainingLeads[0].id) as { n: number }
  ).n;
  assert.equal(commentCount, 1);
  assert.deepEqual(fx.db.pragma('foreign_key_check'), []);
});

test('QA 1 - replay cannot merge an unrelated company after deletion', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const keep = fx.insertRawLead(fx.proj1, { name: 'Green Pumps' });
  const drop = fx.insertRawLead(fx.proj1, { name: 'Green Parts' });
  const merge = () =>
    fx.admin.call('post', '/projects/' + fx.proj1 + '/duplicates/merge', {
      keep_id: keep,
      drop_id: drop,
      confirm: true,
    });
  assert.equal((await merge()).status, 200);
  const other = fx.insertRawLead(fx.proj1, { name: 'Blue Media', industry: 'Publishing' });
  assert.equal((await merge()).status, 404);
  assert.ok(other > drop);
  assert.deepEqual(
    fx.db.prepare('SELECT name,industry FROM leads WHERE project_id=? ORDER BY id').all(fx.proj1),
    [
      { name: 'Green Pumps', industry: '' },
      { name: 'Blue Media', industry: 'Publishing' },
    ],
  );
});

test('QA 6 - contact-only merge rejects a stale company form', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const base = '/projects/' + fx.proj1;
  const keep = fx.insertRawLead(fx.proj1, { name: 'Forge', contact_phone: '+15558881212' });
  const drop = fx.insertRawLead(fx.proj1, {
    name: 'West Forge',
    contact_phone: '+15558881212',
    contact_name: 'June Forge',
  });
  const url = base + '/leads/' + keep;
  const { revision } = (await fx.admin.call('get', url)).body;
  assert.equal(
    (
      await fx.admin.call('post', base + '/duplicates/merge', {
        keep_id: keep,
        drop_id: drop,
        confirm: true,
      })
    ).status,
    200,
  );
  assert.equal(
    (await fx.admin.call('put', url, { name: 'Forge', revision, city: 'Lima' })).status,
    409,
  );
  assert.deepEqual(
    fx.db
      .prepare('SELECT revision,contact_name FROM leads WHERE project_id=? AND id=?')
      .get(fx.proj1, keep),
    { revision: revision + 1, contact_name: 'June Forge' },
  );
});

test('QA 1 - upgrading lead IDs preserves children, indexes, triggers and custom columns', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-lead-ids-'));
  const db = new Database(path.join(dir, 'old.db'));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE leads (id INTEGER PRIMARY KEY, name TEXT NOT NULL, custom TEXT UNIQUE);
    CREATE INDEX by_name ON leads(name);
    CREATE TABLE children (lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE);
    CREATE TRIGGER add_child AFTER INSERT ON leads BEGIN
      INSERT INTO children VALUES(NEW.id);
    END;
    INSERT INTO leads VALUES(41,'Keep','Custom'),(42,'Drop',NULL);
  `);
  preventLeadIdReuse(db, dir);
  const next = Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='leads'").pluck().get()) + 1;
  assert.ok(next > 42);
  preventLeadIdReuse(db, dir);
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 1);
  db.exec("DELETE FROM leads WHERE name='Drop'; INSERT INTO leads(name) VALUES('Other')");
  assert.deepEqual(
    db.prepare('SELECT id,custom FROM leads INDEXED BY by_name ORDER BY name').all(),
    [
      { id: 41, custom: 'Custom' },
      { id: next, custom: null },
    ],
  );
  assert.deepEqual(
    db.prepare('SELECT lead_id FROM children ORDER BY lead_id').pluck().all(),
    [41, next],
  );
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('QA 1 - merge confirmation rejects a stale preview of either company', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const path = '/projects/' + fx.proj1 + '/duplicates/merge';
  const keep = fx.insertRawLead(fx.proj1, { name: 'Keep' });
  const drop = fx.insertRawLead(fx.proj1, { name: 'Drop' });
  for (const id of [keep, drop]) {
    const preview = await fx.admin.call(
      'get',
      path + '-preview?keep_id=' + keep + '&drop_id=' + drop,
    );
    assert.equal(preview.status, 200);
    fx.db
      .prepare('UPDATE leads SET revision=revision+1 WHERE project_id=? AND id=?')
      .run(fx.proj1, id);
    const response = await fx.admin.call('post', path, {
      keep_id: keep,
      drop_id: drop,
      confirm: true,
      preview_version: preview.body.preview_version,
    });
    assert.equal(response.status, 409);
  }
});

test('delta: upgrade and repair reserve IDs from deleted companies and retained history', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-historical-ids-'));
  const db = new Database(path.join(dir, 'old.db'));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE leads(id INTEGER PRIMARY KEY);
    INSERT INTO leads VALUES(1),(2);
    DELETE FROM leads WHERE id=2;
    CREATE TABLE email_deliveries(lead_id INTEGER);
    INSERT INTO email_deliveries VALUES(2);
    CREATE TABLE lead_field_history(evidence TEXT);
    INSERT INTO lead_field_history VALUES('Merged from duplicate company #40');
    CREATE TABLE audit_events(action TEXT, detail TEXT);
    INSERT INTO audit_events VALUES('leads.merged','Merged "Old" (#51) into "Kept" (#1).');
    CREATE TABLE lead_status_events(lead_id INTEGER,reason TEXT);
    INSERT INTO lead_status_events VALUES(1,'Merged duplicate company #55');
    CREATE TABLE qualification_jobs(current_lead_id INTEGER);
    INSERT INTO qualification_jobs VALUES(60);
  `);
  preventLeadIdReuse(db, dir);
  assert.ok(Number(db.prepare('INSERT INTO leads DEFAULT VALUES').run().lastInsertRowid) > 60);
  // Reproduce a database on which the previous AUTOINCREMENT migration already ran.
  db.exec(`DELETE FROM leads WHERE id>1;
    UPDATE sqlite_sequence SET seq=1 WHERE name='leads';
    INSERT INTO audit_events VALUES('sales.opportunity_closed','Company #95, deal #100, WON');`);
  preventLeadIdReuse(db, dir);
  const seq = () =>
    Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='leads'").pluck().get());
  assert.ok(seq() >= 95);
  const high = seq();
  preventLeadIdReuse(db, dir);
  assert.equal(seq(), high);
  assert.equal(db.pragma('quick_check', { simple: true }), 'ok');
});

test('delta: an upgraded workspace reserves each historical reference independently', () => {
  // Use IDs above the fallback gap so it cannot mask a missed reference.
  for (const [column, value] of [
    ['audit_events.detail', 'Merged "Gone" (#1700004) into "Kept" (#1).'],
    ['lead_status_events.reason', 'Merged duplicate company #1700004'],
    ['lead_field_history.evidence', 'Merged from duplicate company #1700004 (Gone)'],
    ['assistant_actions.plan_json', '{"company":{"details":[{"id":1700004}]}}'],
    ['assistant_messages.links_json', '[{"company_id":1700004}]'],
    ['rule_suggestions.lead_ids_json', '{"negative":[1700004]}'],
    ['email_deliveries.lead_id', 1700004],
  ] as const) {
    const db = new Database(':memory:');
    try {
      const [table, field] = column.split('.');
      db.exec(`
        CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);
        INSERT INTO meta VALUES('initialized','1');
        CREATE TABLE leads(id INTEGER PRIMARY KEY AUTOINCREMENT);
        INSERT INTO leads VALUES(1);
        CREATE TABLE ${table}(${field} ${typeof value === 'number' ? 'INTEGER' : 'TEXT'});
      `);
      db.prepare(`INSERT INTO ${table} VALUES(?)`).run(value);
      preventLeadIdReuse(db, '.');
      preventLeadIdReuse(db, '.');
      assert.equal(db.prepare('INSERT INTO leads DEFAULT VALUES').run().lastInsertRowid, 1700005, column);
    } finally {
      db.close();
    }
  }
});

test('merge moves intro files and replies, previewing and retiring only same-service conflicts', async t => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());
  const {db, proj1:p} = fx;
  const folder = path.join(path.dirname(db.name),'intro-videos');
  fs.mkdirSync(folder, {recursive:true});
  const add = db.prepare(`INSERT INTO intro_videos(project_id,lead_id,brand_id,service,state,facts_json,file,created_by,created_at,updated_at)
    VALUES(?,?,(SELECT min(id) FROM brands),?,'READY','[]',?,1,'now','now')`);
  const base = '/projects/'+p+'/duplicates/merge';
  for (const conflict of [false,true]) {
    const keep = fx.insertRawLead(p,{name:'Larkspur Works'});
    const drop = fx.insertRawLead(p,{name:'Larkspur Pumps'});
    const file = drop+'-2.mp4';
    fs.writeFileSync(path.join(folder,file),'film');
    const id = add.run(p,drop,'Repairs',file).lastInsertRowid;
    db.prepare(`INSERT INTO lead_videos(project_id,lead_id,video_url,created_by,created_at,updated_at)
      VALUES(?,?,?,'QA','now','now')`).run(p,drop,'intro:'+id+':1');
    const preview = async () => (await fx.admin.call('get',base+'-preview?keep_id='+keep+'&drop_id='+drop).expect(200)).body;
    const merge = (version:string) => fx.admin.call('post',base,{keep_id:keep,drop_id:drop,field_choices:{},confirm:true,preview_version:version});
    const first = await preview();
    if (conflict) {
      add.run(p,keep,'repairs',keep+'-1.mp4');
      await merge(first.preview_version).expect(409);
      assert.ok(fs.existsSync(path.join(folder,file)));
    }
    const current = await preview();
    assert.deepEqual(current.deleted_intro_services,conflict?['Repairs']:[]);
    await merge(current.preview_version).expect(200);
    assert.equal(db.prepare('SELECT file FROM intro_videos WHERE project_id=? AND lead_id=?').pluck().get(p,keep),conflict?keep+'-1.mp4':file);
    assert.equal(Boolean(db.prepare('SELECT superseded_at FROM lead_videos WHERE project_id=? AND lead_id=?').pluck().get(p,keep)),conflict);
    assert.equal(fs.existsSync(path.join(folder,file)),!conflict);
  }
});
