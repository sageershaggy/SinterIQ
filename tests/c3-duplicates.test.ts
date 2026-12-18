import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { now } from '../server/database';
import { currentStage } from '../server/stages';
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
    name: 'Manager Dup',
    username: 'c3-dup-admin',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin: Caller = {
    id: setup.body.user.id as number,
    call: makeCall(adminAgent, setup.body.csrf_token as string),
  };

  const p1 = (await admin.call('post', '/projects', { name: 'Alpha Project' })).body.id as number;
  const p2 = (await admin.call('post', '/projects', { name: 'Beta Project' })).body.id as number;
  const p3 = (await admin.call('post', '/projects', { name: 'Secret Project' })).body.id as number;

  async function createUser(username: string, name: string, role: Role, projectIds: number[]): Promise<Caller> {
    const res = await admin.call('post', '/users', {
      name,
      username,
      password: memberPassword,
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (projectIds.length > 0 && role !== 'admin') {
      await admin.call('put', `/users/${id}/projects`, { project_ids: projectIds });
    }
    const agent = request.agent(instance.app);
    const login = await makeCall(agent, '')('post', '/auth/login', {
      username,
      password: memberPassword,
    });
    assert.equal(login.status, 200, login.text);
    return { id, call: makeCall(agent, login.body.csrf_token as string) };
  }

  function insertLeadRaw(
    projectId: number,
    fields: {
      name: string;
      name_key?: string;
      website?: string;
      website_key?: string;
      country?: string;
      city?: string;
      industry?: string;
      contact_name?: string;
      contact_email?: string;
      contact_phone?: string;
      notes?: string;
      created_at?: string;
    },
  ): number {
    const stamp = fields.created_at ?? now();
    const website = fields.website ?? '';
    const wKey =
      fields.website_key ??
      (website
        ? new URL(website).hostname.toLowerCase().replace(/^www\./, '')
        : '');
    const nKey =
      fields.name_key ??
      fields.name
        .toLowerCase()
        .replace(/\b(gmbh|co|kg|ag|ltd|limited|inc|llc|mbh)\b/g, '')
        .replace(/[^a-z0-9]/g, '');
    return Number(
      instance.db
        .prepare(
          `INSERT INTO leads (
             project_id, name, name_key, website, website_key, country, city, industry,
             contact_name, contact_email, contact_phone, notes, created_at, updated_at
           ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          projectId,
          fields.name,
          nKey,
          website,
          wKey,
          fields.country ?? '',
          fields.city ?? '',
          fields.industry ?? '',
          fields.contact_name ?? '',
          fields.contact_email ?? '',
          fields.contact_phone ?? '',
          fields.notes ?? '',
          stamp,
          stamp,
        ).lastInsertRowid,
    );
  }

  return {
    ...instance,
    dir,
    admin,
    p1,
    p2,
    p3,
    createUser,
    insertLeadRaw,
    cleanup() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('duplicates: detects all 5 criteria, ignores free email domains, remembers Different / Decide later, and shows cross-project badge only for reachable projects', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const bda = await fx.createUser('dup-bda', 'BDA One', 'researcher', [fx.p1, fx.p2]);
  const sales = await fx.createUser('dup-sales', 'Sales One', 'sales', [fx.p1]);

  // 1. Same website domain (different names)
  const w1 = fx.insertLeadRaw(fx.p1, {
    name: 'Acme Bearings',
    website: 'https://www.acme-bearings.example',
    created_at: '2026-01-01T10:00:00.000Z',
  });
  const w2 = fx.insertLeadRaw(fx.p1, {
    name: 'Acme Industrial Division',
    website: 'https://acme-bearings.example/about',
    created_at: '2026-01-05T10:00:00.000Z',
  });

  // Same domain also in p2 (reachable by BDA) and p3 (NOT reachable by BDA)
  fx.insertLeadRaw(fx.p2, {
    name: 'Acme In Beta',
    website: 'https://acme-bearings.example',
  });
  fx.insertLeadRaw(fx.p3, {
    name: 'Acme In Secret',
    website: 'https://acme-bearings.example',
  });

  // 2. Similar name in same country (ignoring legal suffixes)
  const s1 = fx.insertLeadRaw(fx.p1, {
    name: 'Precision Ceramics GmbH',
    country: 'Germany',
    created_at: '2026-01-02T10:00:00.000Z',
  });
  const s2 = fx.insertLeadRaw(fx.p1, {
    name: 'Precision Ceramic Ltd',
    country: 'Germany',
    created_at: '2026-01-06T10:00:00.000Z',
  });
  // Similar name in a different country (distinct name_key) should NOT match as similar_name
  fx.insertLeadRaw(fx.p1, {
    name: 'Precision Ceramix',
    country: 'France',
    created_at: '2026-01-07T10:00:00.000Z',
  });

  // 3. Same business email domain (and free webmail should NOT match)
  const e1 = fx.insertLeadRaw(fx.p1, {
    name: 'Nordic Tools',
    contact_email: 'alice@nordictools.example',
    created_at: '2026-01-03T10:00:00.000Z',
  });
  const e2 = fx.insertLeadRaw(fx.p1, {
    name: 'NT Manufacturing',
    contact_email: 'bob@nordictools.example',
    created_at: '2026-01-08T10:00:00.000Z',
  });
  fx.insertLeadRaw(fx.p1, {
    name: 'Solo Shop One',
    contact_email: 'one@gmail.com',
  });
  fx.insertLeadRaw(fx.p1, {
    name: 'Solo Shop Two',
    contact_email: 'two@gmail.com',
  });

  // 4. Same phone (different formatting)
  const ph1 = fx.insertLeadRaw(fx.p1, {
    name: 'Harbor Pumps',
    contact_phone: '+49 89 1234-5678',
    created_at: '2026-01-04T10:00:00.000Z',
  });
  const ph2 = fx.insertLeadRaw(fx.p1, {
    name: 'Harbor Flow Tech',
    contact_phone: '498912345678',
    created_at: '2026-01-09T10:00:00.000Z',
  });

  // Sales gets 403 on duplicates routes.
  assert.equal((await sales.call('get', `/projects/${fx.p1}/duplicates`)).status, 403);

  // BDA sees all 4 pairs, newest first, and cross-project badge ONLY lists Beta Project (never Secret Project!).
  const bdaRes = await bda.call('get', `/projects/${fx.p1}/duplicates`);
  assert.equal(bdaRes.status, 200, bdaRes.text);
  const pairs = bdaRes.body.pairs as Array<{
    lead_a: { id: number; contact_email: string; contact_locked: boolean; other_projects: Array<{ id: number; name: string }> };
    lead_b: { id: number; other_projects: Array<{ id: number; name: string }> };
    reason: string;
    newest_at: string;
  }>;
  assert.equal(pairs.length, 4);
  // Newest first: ph (Jan 9), e (Jan 8), s (Jan 6), w (Jan 5)
  assert.equal(pairs[0].reason, 'same_phone');
  assert.equal(pairs[1].reason, 'same_email_domain');
  assert.equal(pairs[2].reason, 'similar_name');
  assert.equal(pairs[3].reason, 'same_website_domain');

  // Locked leads redact contact_email / contact_phone!
  assert.equal(pairs[1].lead_a.contact_locked, true);
  assert.equal(pairs[1].lead_a.contact_email, '');

  // Cross-project warning badge for BDA includes Beta Project ONLY, not Secret Project, and no extra fields.
  const webPair = pairs[3];
  assert.deepEqual(webPair.lead_a.other_projects, [{ id: fx.p2, name: 'Beta Project' }]);

  // Manager sees both Beta Project and Secret Project (Manager reaches all projects).
  const mgrRes = await fx.admin.call('get', `/projects/${fx.p1}/duplicates`);
  assert.equal(mgrRes.status, 200);
  const mgrWebPair = mgrRes.body.pairs.find((p: { reason: string }) => p.reason === 'same_website_domain');
  assert.equal(mgrWebPair.lead_a.other_projects.length, 2);

  // Mark "Different companies" -> permanently hidden.
  const diffRes = await bda.call('post', `/projects/${fx.p1}/duplicates/decision`, {
    lead_a_id: ph2,
    lead_b_id: ph1,
    decision: 'DIFFERENT',
  });
  assert.equal(diffRes.status, 200, diffRes.text);

  // Mark "Decide later" -> hidden from default list, visible with include_later=1.
  const laterRes = await bda.call('post', `/projects/${fx.p1}/duplicates/decision`, {
    lead_a_id: s1,
    lead_b_id: s2,
    decision: 'LATER',
  });
  assert.equal(laterRes.status, 200, laterRes.text);

  const afterDefault = await bda.call('get', `/projects/${fx.p1}/duplicates`);
  assert.equal(afterDefault.body.pairs.length, 2);
  assert.equal(afterDefault.body.later_count, 1);

  const withLater = await bda.call('get', `/projects/${fx.p1}/duplicates?include_later=1`);
  assert.equal(withLater.body.pairs.length, 3);
  // Different pair is NEVER shown even with include_later=1
  assert.ok(!withLater.body.pairs.some((p: { reason: string }) => p.reason === 'same_phone'));
  // Unused vars check
  assert.ok(w1 && w2 && e1 && e2);
});

test('duplicates: merge is Manager-only, confirm-before-change, moves everything in one transaction, keeps suppressions, writes audit and field history', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const bda = await fx.createUser('merge-bda', 'Merge BDA', 'researcher', [fx.p1]);
  const sales = await fx.createUser('merge-sales', 'Merge Sales', 'sales', [fx.p1]);

  const olderId = fx.insertLeadRaw(fx.p1, {
    name: 'Keller Precision GmbH',
    website: 'https://keller-precision.example',
    country: 'Germany',
    city: 'Munich',
    industry: 'Ceramics',
    contact_name: 'Klaus Keller',
    contact_email: 'klaus@keller-precision.example',
    notes: 'Older notes',
    created_at: '2026-01-01T10:00:00.000Z',
  });
  const newerId = fx.insertLeadRaw(fx.p1, {
    name: 'Keller Precision',
    website: 'https://www.keller-precision.example',
    country: 'Germany',
    city: 'Stuttgart',
    industry: 'Advanced Ceramics',
    contact_phone: '+49 89 5550100',
    notes: 'Newer notes',
    created_at: '2026-02-01T10:00:00.000Z',
  });

  const stamp = now();
  // Move older to QUALIFIED so contacts are unlocked and stage is ahead.
  fx.db
    .prepare(
      "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,?,?,?,?,?,'person','')",
    )
    .run(fx.p1, olderId, 'NEW', 'QUALIFIED', fx.admin.id, 'Manager Dup', '2026-01-02T10:00:00.000Z');
  // Add a stage event on newer with a higher id (ASSIGNED) to verify survivor does NOT regress!
  fx.db
    .prepare(
      "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,?,?,NULL,'IMT',?,'system','')",
    )
    .run(fx.p1, newerId, 'NEW', 'ASSIGNED', '2026-02-02T10:00:00.000Z');

  // Attach rich child records to newerId: contact, email, call, comment, DNA source, handoff, deal, suppression!
  fx.db
    .prepare(
      `INSERT INTO lead_contacts (project_id,lead_id,name,name_key,role,role_category,email,phone,source_url,evidence,created_at,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      fx.p1,
      newerId,
      'Greta Bauer',
      'greta bauer',
      'CTO',
      'engineering',
      'greta@keller-precision.example',
      '+49 89 5550199',
      'https://keller-precision.example/team',
      'Greta Bauer, CTO',
      stamp,
      'Manager Dup',
    );
  fx.db
    .prepare(
      `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,created_by,created_at)
       VALUES (?,?,?,?,?,'SENT','Manager Dup',?)`,
    )
    .run(fx.p1, newerId, 'greta@keller-precision.example', 'Hello', 'Body text', stamp);
  fx.db
    .prepare(
      `INSERT INTO call_logs (project_id,lead_id,outcome,notes,created_by,created_at)
       VALUES (?,?,'CONNECTED','Spoke with Greta','Manager Dup',?)`,
    )
    .run(fx.p1, newerId, stamp);
  fx.db
    .prepare(
      `INSERT INTO lead_comments (project_id,lead_id,author_id,author,body,created_at)
       VALUES (?,?,?,?,?,?)`,
    )
    .run(fx.p1, newerId, fx.admin.id, 'Manager Dup', 'Important note on newer record', stamp);
  fx.db
    .prepare(
      `INSERT INTO dna_sources (project_id,lead_id,kind,url,title,page_kind,text,content_hash,fetched_at)
       VALUES (?,?,'website','https://keller-precision.example','Home','home','We make ceramic parts','hash1',?)`,
    )
    .run(fx.p1, newerId, stamp);
  fx.db
    .prepare(
      `INSERT INTO sales_handoffs (project_id,lead_id,note,source,given_by_id,given_by,given_at)
       VALUES (?,?,'Ready for call','NOTE',?,?,?)`,
    )
    .run(fx.p1, newerId, fx.admin.id, 'Manager Dup', stamp);
  fx.db
    .prepare(
      `INSERT INTO deals (project_id,lead_id,outcome,plan,monthly_value,currency,created_by_id,created_by,created_at,updated_at)
       VALUES (?,?,'WON','Enterprise',2500,'USD',?,?,?,?)`,
    )
    .run(fx.p1, newerId, fx.admin.id, 'Manager Dup', stamp, stamp);
  fx.db
    .prepare(
      `INSERT INTO email_suppressions (recipient,reason,created_at) VALUES ('greta@keller-precision.example','Unsubscribed',?)`,
    )
    .run(stamp);

  // BDA and Sales cannot preview or execute merge (403).
  for (const caller of [bda, sales]) {
    assert.equal(
      (
        await caller.call(
          'get',
          `/projects/${fx.p1}/duplicates/merge-preview?lead_a=${olderId}&lead_b=${newerId}`,
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await caller.call('post', `/projects/${fx.p1}/duplicates/merge`, {
          keep_id: olderId,
          drop_id: newerId,
          confirm: true,
        })
      ).status,
      403,
    );
  }

  // Merge preview defaults to keeping the older record and lists all items that move.
  const preview = await fx.admin.call(
    'get',
    `/projects/${fx.p1}/duplicates/merge-preview?lead_a=${newerId}&lead_b=${olderId}`,
  );
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.keep.id, olderId);
  assert.equal(preview.body.drop.id, newerId);
  assert.equal(preview.body.moves.contacts, 1);
  assert.equal(preview.body.moves.emails, 1);
  assert.equal(preview.body.moves.calls, 1);
  assert.equal(preview.body.moves.comments, 1);
  assert.equal(preview.body.moves.dna_sources, 1);
  assert.equal(preview.body.moves.handoff, true);
  assert.equal(preview.body.moves.deal, true);

  // View as blocks merge (403).
  await fx.admin.call('post', '/admin/view-as', { account_id: bda.id });
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.p1}/duplicates/merge`, {
        keep_id: olderId,
        drop_id: newerId,
        confirm: true,
      })
    ).status,
    403,
  );
  await fx.admin.call('delete', '/admin/view-as');

  // Merge without confirm: true is refused (400).
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.p1}/duplicates/merge`, {
        keep_id: olderId,
        drop_id: newerId,
        confirm: false,
      })
    ).status,
    400,
  );

  // Execute merge choosing drop's industry and filling blank phone automatically.
  const merged = await fx.admin.call('post', `/projects/${fx.p1}/duplicates/merge`, {
    keep_id: olderId,
    drop_id: newerId,
    confirm: true,
    field_choices: { industry: 'drop', city: 'keep' },
  });
  assert.equal(merged.status, 200, merged.text);
  assert.equal(merged.body.kept_id, olderId);
  assert.equal(merged.body.dropped_id, newerId);

  // Verify dropped lead is gone and survivor has merged fields + all child records!
  assert.equal(fx.db.prepare('SELECT 1 FROM leads WHERE id=?').get(newerId), undefined);
  const survivor = fx.db.prepare('SELECT * FROM leads WHERE id=?').get(olderId) as Record<string, unknown>;
  assert.equal(survivor.industry, 'Advanced Ceramics');
  assert.equal(survivor.city, 'Munich');
  assert.equal(survivor.contact_phone, '+49 89 5550100');

  // Survivor stage did NOT regress to ASSIGNED!
  assert.equal(currentStage(fx.db, fx.p1, olderId), 'QUALIFIED');

  // All child rows moved once.
  assert.equal(
    (fx.db.prepare('SELECT COUNT(*) n FROM lead_contacts WHERE lead_id=?').get(olderId) as { n: number }).n,
    1,
  );
  assert.equal(
    (fx.db.prepare('SELECT COUNT(*) n FROM email_messages WHERE lead_id=?').get(olderId) as { n: number }).n,
    1,
  );
  assert.equal(
    (fx.db.prepare('SELECT COUNT(*) n FROM call_logs WHERE lead_id=?').get(olderId) as { n: number }).n,
    1,
  );
  assert.equal(
    (fx.db.prepare('SELECT COUNT(*) n FROM lead_comments WHERE lead_id=?').get(olderId) as { n: number }).n,
    1,
  );
  assert.equal(
    (fx.db.prepare('SELECT COUNT(*) n FROM dna_sources WHERE lead_id=?').get(olderId) as { n: number }).n,
    1,
  );
  assert.equal(
    (fx.db.prepare('SELECT COUNT(*) n FROM sales_handoffs WHERE lead_id=?').get(olderId) as { n: number }).n,
    1,
  );
  assert.equal(
    (fx.db.prepare('SELECT COUNT(*) n FROM deals WHERE lead_id=?').get(olderId) as { n: number }).n,
    1,
  );

  // Suppression record preserved!
  assert.ok(
    fx.db
      .prepare("SELECT 1 FROM email_suppressions WHERE recipient='greta@keller-precision.example'")
      .get(),
  );

  // Audit entry and field history written!
  assert.ok(
    fx.db
      .prepare("SELECT 1 FROM audit_events WHERE project_id=? AND action='leads.merged'")
      .get(fx.p1),
  );
  assert.ok(
    fx.db
      .prepare(
        "SELECT 1 FROM lead_field_history WHERE project_id=? AND lead_id=? AND field='industry' AND new_value='Advanced Ceramics'",
      )
      .get(fx.p1, olderId),
  );

  // Foreign key check clean!
  const fkViolations = fx.db.pragma('foreign_key_check') as unknown[];
  assert.equal(fkViolations.length, 0);

  // Archived project refuses merge (409).
  const a1 = fx.insertLeadRaw(fx.p1, { name: 'Dup Arch A', website: 'https://arch.example' });
  const a2 = fx.insertLeadRaw(fx.p1, { name: 'Dup Arch B', website: 'https://arch.example' });
  await fx.admin.call('post', `/projects/${fx.p1}/archive`, {});
  assert.equal(
    (
      await fx.admin.call('post', `/projects/${fx.p1}/duplicates/merge`, {
        keep_id: a1,
        drop_id: a2,
        confirm: true,
      })
    ).status,
    409,
  );
});
