import { readyForMail } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import request from 'supertest';
import { createApp } from '../server/app';
import { openDatabase } from '../server/database';
import { applyBrandAdoption, planBrandAdoption } from '../server/brand-schema';
import { brandScores, suggestedBrand, type Brand } from '../shared/brands';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';

const execute = promisify(execFile);

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-brands-admin-2026';
const bdaPassword = 'Disposable-brands-bda-2026';
const salesPassword = 'Disposable-brands-sales-2026';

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

function tempDir(prefix = 'innovista-brands-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

const smtpConfig = {
  host: '8.8.8.8',
  port: 465,
  username: 'outreach@innovista.example',
  password: 'Disposable-smtp-2026',
  from_email: 'outreach@innovista.example',
  from_name: 'Innovista Digital',
  reply_to: 'outreach@innovista.example',
  copy_to: 'copy@innovista.example',
  signature: 'Innovista Digital',
};

/** The qualified gate (task 1.3) refuses sends before Qualified; these tests are about brands. */
function markStageQualified(db: import('../server/database').DB, projectId: number, leadId: number) {
  readyForMail(db, projectId, leadId);
  db.prepare(
    `INSERT INTO lead_status_events
      (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
     VALUES (?,?,'NEW','QUALIFIED',NULL,'Test','2026-12-13T00:00:00.000Z','system','')`,
  ).run(projectId, leadId);
}

async function createFixture(options?: { sendMail?: Send; generate?: Generate }) {
  const dir = tempDir();
  const origin = 'https://brands.example.com';
  const host = new URL(origin).host;
  const messages: Parameters<Send>[1][] = [];
  const instance = createApp({
    dataDir: dir,
    origin,
    generate: options?.generate ?? noAi,
    fetchWebsite: async (url) => ({
      url,
      content: 'Company builds industrial systems. Contact: team@company.example.',
      truncated: false,
    }),
    sendMail:
      options?.sendMail ??
      (async (_config, message) => {
        message.beforeSend?.();
        messages.push(message);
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

  async function createUser(name: string, username: string, password: string, role: 'researcher' | 'sales') {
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

  const bda1 = await createUser('BDA One', 'bda-one', bdaPassword, 'researcher');
  const bda2 = await createUser('BDA Two', 'bda-two', bdaPassword, 'researcher');
  const sales = await createUser('Sales One', 'sales-one', salesPassword, 'sales');

  const projRes = await admin('post', '/projects', {
    name: 'Brand Project',
    website: 'https://example.org',
  });
  assert.equal(projRes.status, 201, projRes.text);
  const project = projRes.body as Project;

  const proj2Res = await admin('post', '/projects', {
    name: 'Other Project',
    website: 'https://other.example.org',
  });
  assert.equal(proj2Res.status, 201, proj2Res.text);
  const project2 = proj2Res.body as Project;

  for (const member of [bda1, bda2, sales]) {
    const mem = await admin('put', `/users/${member.id}/projects`, {
      project_ids: [project.id],
    });
    assert.equal(mem.status, 200, mem.text);
  }

  const mailRes = await admin('put', `/projects/${project.id}/mailbox/email`, smtpConfig);
  assert.equal(mailRes.status, 200, mailRes.text);

  return {
    ...instance,
    dir,
    admin,
    bda1,
    bda2,
    sales,
    project,
    project2,
    messages,
    dispose: () => cleanup(dir, instance.db),
  };
}

test('1. boot seeds exactly two brands once (brands_v1); deleting one and rebooting does not seed again', () => {
  const dir = tempDir();
  try {
    const first = openDatabase(dir);
    try {
      const seeded = first.db
        .prepare('SELECT id, name, services_json, colour, sort_order, archived_at FROM brands ORDER BY sort_order, id')
        .all() as Array<{
        id: number;
        name: string;
        services_json: string;
        colour: string;
        sort_order: number;
        archived_at: string | null;
      }>;
      assert.equal(seeded.length, 2);
      assert.equal(seeded[0].name, 'Innovista Digital');
      assert.deepEqual(JSON.parse(seeded[0].services_json), [
        'AI Lead Desk',
        'Growth Desk',
        'Build Desk',
        'Launch Kit + Care',
      ]);
      assert.equal(seeded[0].sort_order, 0);
      assert.equal(seeded[1].name, 'Second brand');
      assert.deepEqual(JSON.parse(seeded[1].services_json), ['Partner Desk', 'IMT Lead Engine']);
      assert.equal(seeded[1].sort_order, 1);
      assert.ok(first.db.prepare("SELECT 1 FROM meta WHERE key='brands_v1'").get());

      // Delete the second brand and reboot; meta.brands_v1 stops re-seeding.
      first.db.prepare('DELETE FROM brands WHERE id=?').run(seeded[1].id);
    } finally {
      first.db.close();
    }

    const second = openDatabase(dir);
    try {
      const after = second.db
        .prepare('SELECT id, name FROM brands ORDER BY sort_order, id')
        .all() as Array<{ id: number; name: string }>;
      assert.equal(after.length, 1);
      assert.equal(after[0].name, 'Innovista Digital');
    } finally {
      second.db.close();
    }
  } finally {
    cleanup(dir);
  }
});

test('2. brandScores: GOOD -> 60, POSSIBLE -> 35, none -> 0; trimmed case-insensitive; ties go to lower sort_order', () => {
  const brands: Brand[] = [
    {
      id: 1,
      name: 'Innovista Digital',
      services: ['AI Lead Desk', 'Build Desk'],
      colour: '#2f6f4e',
      sort_order: 0,
    },
    {
      id: 2,
      name: 'Second brand',
      services: ['Partner Desk', 'IMT Lead Engine'],
      colour: '#b45309',
      sort_order: 1,
    },
  ];

  // GOOD match on second brand -> 60 vs 0
  const s1 = brandScores([{ category: '  partner desk ', fit: 'GOOD' }], brands);
  assert.equal(s1[0].brand_id, 1);
  assert.equal(s1[0].score, 0);
  assert.equal(s1[1].brand_id, 2);
  assert.equal(s1[1].score, 60);
  assert.match(s1[1].reason, /Partner Desk fits well/);
  assert.equal(suggestedBrand([{ category: '  partner desk ', fit: 'GOOD' }], brands), 2);

  // POSSIBLE only -> 35
  const s2 = brandScores([{ category: 'IMT LEAD ENGINE', fit: 'POSSIBLE' }], brands);
  assert.equal(s2[0].score, 0);
  assert.equal(s2[1].score, 35);
  assert.match(s2[1].reason, /IMT Lead Engine could fit/);
  assert.equal(suggestedBrand([{ category: 'IMT LEAD ENGINE', fit: 'POSSIBLE' }], brands), 2);

  // GOOD beats POSSIBLE
  const s3 = brandScores(
    [
      { category: 'AI Lead Desk', fit: 'POSSIBLE' },
      { category: 'Partner Desk', fit: 'GOOD' },
    ],
    brands,
  );
  assert.equal(s3[0].score, 35);
  assert.equal(s3[1].score, 60);
  assert.equal(
    suggestedBrand(
      [
        { category: 'AI Lead Desk', fit: 'POSSIBLE' },
        { category: 'Partner Desk', fit: 'GOOD' },
      ],
      brands,
    ),
    2,
  );

  // Tie at 60 -> lower sort_order wins
  assert.equal(
    suggestedBrand(
      [
        { category: 'AI Lead Desk', fit: 'GOOD' },
        { category: 'Partner Desk', fit: 'GOOD' },
      ],
      brands,
    ),
    1,
  );

  // Tie at 0 -> lower sort_order wins (default brand)
  assert.equal(suggestedBrand([{ category: 'Unrelated', fit: 'GOOD' }], brands), 1);
  assert.equal(suggestedBrand([], brands), 1);

  // Reversed sort_order -> tie goes to lower sort_order (brand 2)
  const reordered: Brand[] = [
    { ...brands[0], sort_order: 1 },
    { ...brands[1], sort_order: 0 },
  ];
  assert.equal(suggestedBrand([], reordered), 2);
});

test('3. Manager: create, rename, change services, reorder, archive -> 2xx with audit; validation 400 and conflicts 409', async () => {
  const f = await createFixture();
  try {
    // 13 services -> 400
    const tooMany = await f.admin('post', '/brands', {
      name: 'Too Many',
      services: Array.from({ length: 13 }, (_, i) => 'Service ' + (i + 1)),
    });
    assert.equal(tooMany.status, 400, tooMany.text);

    // 81-char name -> 400
    const tooLong = await f.admin('post', '/brands', {
      name: 'A'.repeat(81),
      services: [],
    });
    assert.equal(tooLong.status, 400, tooLong.text);

    // Duplicate active name -> 409
    const dup = await f.admin('post', '/brands', {
      name: '  innovista digital ',
      services: [],
    });
    assert.equal(dup.status, 409, dup.text);
    assert.match(dup.body.error, /already exists/i);

    // Create third brand -> 201
    const created = await f.admin('post', '/brands', {
      name: 'Third Brand',
      services: ['Advisory'],
      colour: '#1D4ED8',
    });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.name, 'Third Brand');
    assert.equal(created.body.colour, '#1d4ed8');
    assert.equal(created.body.sort_order, 2);

    const list1 = await f.admin('get', '/brands');
    assert.equal(list1.status, 200);
    const brands = list1.body as Brand[];
    assert.equal(brands.length, 3);
    const secondBrand = brands[1];
    const thirdBrand = brands[2];

    // Rename Second brand -> 200 with audit "Brand renamed: Second brand → New Brand"
    const renamed = await f.admin('put', `/brands/${secondBrand.id}`, {
      name: 'New Brand',
      services: secondBrand.services,
      colour: secondBrand.colour,
    });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.body.name, 'New Brand');

    // Change services -> 200 with audit "Brand services changed: New Brand"
    const svcChanged = await f.admin('put', `/brands/${secondBrand.id}`, {
      name: 'New Brand',
      services: ['Partner Desk', 'Custom Service'],
      colour: secondBrand.colour,
    });
    assert.equal(svcChanged.status, 200, svcChanged.text);
    assert.deepEqual(svcChanged.body.services, ['Partner Desk', 'Custom Service']);

    // Duplicate name on PUT -> 409
    const dupPut = await f.admin('put', `/brands/${thirdBrand.id}`, {
      name: 'New Brand',
      services: [],
      colour: '#1d4ed8',
    });
    assert.equal(dupPut.status, 409, dupPut.text);

    // Reorder with wrong set -> 400
    const badReorder = await f.admin('post', '/brands/reorder', { ids: [brands[0].id, secondBrand.id] });
    assert.equal(badReorder.status, 400, badReorder.text);

    // Reorder -> 200
    const reordered = await f.admin('post', '/brands/reorder', {
      ids: [thirdBrand.id, brands[0].id, secondBrand.id],
    });
    assert.equal(reordered.status, 200, reordered.text);
    assert.deepEqual(
      (reordered.body as Brand[]).map((b) => b.id),
      [thirdBrand.id, brands[0].id, secondBrand.id],
    );

    // Archive two of the three brands -> 200
    assert.equal((await f.admin('post', `/brands/${thirdBrand.id}/archive`)).status, 200);
    assert.equal((await f.admin('post', `/brands/${secondBrand.id}/archive`)).status, 200);

    // Archiving the last active brand -> 409 "Keep at least one brand."
    const lastArchive = await f.admin('post', `/brands/${brands[0].id}/archive`);
    assert.equal(lastArchive.status, 409, lastArchive.text);
    assert.equal(lastArchive.body.error, 'Keep at least one brand.');

    // GET /api/brands?archived=1 returns all 3 for Manager
    const withArchived = await f.admin('get', '/brands?archived=1');
    assert.equal(withArchived.status, 200, withArchived.text);
    assert.equal((withArchived.body as Brand[]).length, 3);

    // Audit events check
    const audits = f.db
      .prepare("SELECT action, detail FROM audit_events WHERE action LIKE 'brand.%' ORDER BY id")
      .all() as Array<{ action: string; detail: string }>;
    assert.ok(audits.some((a) => a.action === 'brand.updated' && a.detail === 'Brand renamed: Second brand → New Brand'));
    assert.ok(audits.some((a) => a.action === 'brand.updated' && a.detail === 'Brand services changed: New Brand'));
    assert.ok(audits.some((a) => a.action === 'brand.archived'));
  } finally {
    f.dispose();
  }
});

test('4. BDA and Sales: every brand write route -> 403; GET /api/brands -> 200; ?archived=1 -> 403', async () => {
  const f = await createFixture();
  try {
    const brands = (await f.admin('get', '/brands')).body as Brand[];
    for (const caller of [f.bda1.call, f.sales.call]) {
      assert.equal((await caller('get', '/brands')).status, 200);
      assert.equal((await caller('get', '/brands?archived=1')).status, 403);
      assert.equal((await caller('post', '/brands', { name: 'Nope', services: [] })).status, 403);
      assert.equal(
        (await caller('put', `/brands/${brands[0].id}`, { name: 'Nope', services: [] })).status,
        403,
      );
      assert.equal(
        (await caller('post', '/brands/reorder', { ids: brands.map((b) => b.id) })).status,
        403,
      );
      assert.equal((await caller('post', `/brands/${brands[1].id}/archive`)).status, 403);
    }
  } finally {
    f.dispose();
  }
});

test('5. Owning BDA chooses a brand -> 200; non-owner BDA -> 403; Sales -> 403; archived brand -> 404; other project lead -> 404', async () => {
  const f = await createFixture();
  try {
    const brands = (await f.admin('get', '/brands')).body as Brand[];
    const third = (
      await f.admin('post', '/brands', { name: 'Archived Brand', services: [] })
    ).body as Brand;
    assert.equal((await f.admin('post', `/brands/${third.id}/archive`)).status, 200);

    const leadRes = await f.admin('post', `/projects/${f.project.id}/leads`, {
      name: 'Brand Choice Co',
      contact_email: 'ceo@choice.example',
    });
    assert.equal(leadRes.status, 201, leadRes.text);
    const lead = leadRes.body as Lead;

    // Assign lead to bda1
    assert.equal(
      (await f.admin('put', `/projects/${f.project.id}/leads/${lead.id}/assignment`, {
        account_id: f.bda1.id,
      })).status,
      200,
    );

    // Lead in other project
    const otherLead = (
      await f.admin('post', `/projects/${f.project2.id}/leads`, { name: 'Other Co' })
    ).body as Lead;

    // Non-owner BDA -> 403
    const nonOwner = await f.bda2.call('put', `/projects/${f.project.id}/leads/${lead.id}/brand`, {
      brand_id: brands[1].id,
    });
    assert.equal(nonOwner.status, 403, nonOwner.text);
    assert.equal(
      nonOwner.body.error,
      'Only the person who has this company, or a Manager, can choose the brand.',
    );

    // Sales -> 403 (via salesGuard)
    const salesRes = await f.sales.call('put', `/projects/${f.project.id}/leads/${lead.id}/brand`, {
      brand_id: brands[1].id,
    });
    assert.equal(salesRes.status, 403, salesRes.text);

    // Archived brand -> 404
    const archivedRes = await f.bda1.call('put', `/projects/${f.project.id}/leads/${lead.id}/brand`, {
      brand_id: third.id,
    });
    assert.equal(archivedRes.status, 404, archivedRes.text);

    // Another project's lead -> 404
    const crossProject = await f.admin('put', `/projects/${f.project.id}/leads/${otherLead.id}/brand`, {
      brand_id: brands[1].id,
    });
    assert.equal(crossProject.status, 404, crossProject.text);

    // Owning BDA chooses Second brand -> 200 and brand.in_use changes
    const chosen = await f.bda1.call('put', `/projects/${f.project.id}/leads/${lead.id}/brand`, {
      brand_id: brands[1].id,
    });
    assert.equal(chosen.status, 200, chosen.text);
    assert.equal(chosen.body.brand_id, brands[1].id);
    assert.equal(chosen.body.brand.in_use, brands[1].id);

    // Audit recorded
    const auditRow = f.db
      .prepare("SELECT detail FROM audit_events WHERE project_id=? AND action='lead.brand_chosen'")
      .get(f.project.id) as { detail: string } | undefined;
    assert.equal(auditRow?.detail, 'Brand Choice Co: emails go out as Second brand');

    // Lead list also carries brand_id, brand_fixed_at, brand
    const listRes = await f.bda1.call('get', `/projects/${f.project.id}/leads`);
    assert.equal(listRes.status, 200, listRes.text);
    const listed = (listRes.body.leads as Lead[]).find((l) => l.id === lead.id);
    assert.equal(listed?.brand_id, brands[1].id);
    assert.equal(listed?.brand?.in_use, brands[1].id);
  } finally {
    f.dispose();
  }
});

test('6. composer send fixes the brand; later PUT .../brand -> 409; Phase 1 non-default brand send -> 409', async () => {
  const f = await createFixture();
  try {
    const brands = (await f.admin('get', '/brands')).body as Brand[];
    const leadRes = await f.admin('post', `/projects/${f.project.id}/leads`, {
      name: 'Compose Co',
      contact_email: 'buyer@compose.example',
    });
    assert.equal(leadRes.status, 201, leadRes.text);
    const lead = leadRes.body as Lead;
    markStageQualified(f.db, f.project.id, lead.id);

    // Choose non-default brand -> Phase 1 send refused with 409 and does NOT fix brand
    assert.equal(
      (await f.admin('put', `/projects/${f.project.id}/leads/${lead.id}/brand`, {
        brand_id: brands[1].id,
      })).status,
      200,
    );
    const refused = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'buyer@compose.example',
      subject: 'Hello Compose Co',
      body: 'Hello, would a quick conversation about our services be useful?',
    });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.body.error, 'There is no mailbox for Second brand yet.');
    const stillUnfixed = (
      await f.admin('get', `/projects/${f.project.id}/leads/${lead.id}`)
    ).body as Lead;
    assert.equal(stillUnfixed.brand_fixed_at, null);

    // Switch back to default brand (Innovista Digital) and send
    assert.equal(
      (await f.admin('put', `/projects/${f.project.id}/leads/${lead.id}/brand`, {
        brand_id: brands[0].id,
      })).status,
      200,
    );
    const sent = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'buyer@compose.example',
      subject: 'Hello Compose Co',
      body: 'Hello, would a quick conversation about our services be useful?',
    });
    assert.equal(sent.status, 201, sent.text);

    const detail = (
      await f.admin('get', `/projects/${f.project.id}/leads/${lead.id}`)
    ).body as Lead;
    assert.equal(detail.brand_id, brands[0].id);
    assert.ok(detail.brand_fixed_at, 'Expected brand_fixed_at to be set after first send');

    // Later PUT .../brand -> 409 with exact message
    const afterFix = await f.admin('put', `/projects/${f.project.id}/leads/${lead.id}/brand`, {
      brand_id: brands[1].id,
    });
    assert.equal(afterFix.status, 409, afterFix.text);
    assert.equal(
      afterFix.body.error,
      'The brand is fixed after the first email, so replies stay in one thread.',
    );
  } finally {
    f.dispose();
  }
});

test('7. send refused before reservation (suppressed recipient) leaves brand_fixed_at NULL', async () => {
  const f = await createFixture();
  try {
    const leadRes = await f.admin('post', `/projects/${f.project.id}/leads`, {
      name: 'Suppressed Co',
      contact_email: 'optout@suppressed.example',
    });
    const lead = leadRes.body as Lead;

    f.db
      .prepare('INSERT INTO email_suppressions (recipient, reason, created_at) VALUES (?,?,?)')
      .run('optout@suppressed.example', 'Recipient requested unsubscribe.', new Date().toISOString());

    const refused = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'optout@suppressed.example',
      subject: 'Hello Suppressed Co',
      body: 'Hello, would a quick conversation about our services be useful?',
    });
    assert.equal(refused.status, 409, refused.text);

    const detail = (
      await f.admin('get', `/projects/${f.project.id}/leads/${lead.id}`)
    ).body as Lead;
    assert.equal(detail.brand_fixed_at, null);
    assert.equal(detail.brand_id, null);
  } finally {
    f.dispose();
  }
});

test('8. send whose SMTP call fails after reservation still fixes the brand', async () => {
  const f = await createFixture({
    sendMail: async () => {
      throw new Error('SMTP connection dropped mid-DATA');
    },
  });
  try {
    const brands = (await f.admin('get', '/brands')).body as Brand[];
    const leadRes = await f.admin('post', `/projects/${f.project.id}/leads`, {
      name: 'SmtpFail Co',
      contact_email: 'ops@smtpfail.example',
    });
    const lead = leadRes.body as Lead;
    markStageQualified(f.db, f.project.id, lead.id);

    const failed = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'ops@smtpfail.example',
      subject: 'Hello SmtpFail Co',
      body: 'Hello, would a quick conversation about our services be useful?',
    });
    assert.equal(failed.status, 502, failed.text);

    const detail = (
      await f.admin('get', `/projects/${f.project.id}/leads/${lead.id}`)
    ).body as Lead;
    assert.equal(detail.brand_id, brands[0].id);
    assert.ok(detail.brand_fixed_at, 'Expected brand_fixed_at to be set even when SMTP fails');

    const change = await f.admin('put', `/projects/${f.project.id}/leads/${lead.id}/brand`, {
      brand_id: brands[1].id,
    });
    assert.equal(change.status, 409, change.text);
  } finally {
    f.dispose();
  }
});

test('9. D7 dry run and apply: 3 SENT (one with 2 messages), 2 Contacted without email, 4 untouched; idempotent on re-run', async () => {
  const dir = tempDir();
  const { db } = openDatabase(dir);
  try {
    const stamp = '2026-12-01T10:00:00.000Z';
    const projectId = Number(
      db
        .prepare(
          'INSERT INTO projects (name,description,website,created_at,updated_at) VALUES (?,?,?,?,?)',
        )
        .run('D7 Project', '', 'https://d7.example', stamp, stamp).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO project_mailboxes
        (project_id,smtp_host,smtp_port,smtp_username,smtp_password,from_email,from_name)
       VALUES (?,'8.8.8.8',465,'hello@innovista.example','enc','hello@innovista.example','Innovista')`,
    ).run(projectId);

    const insertLead = (name: string) =>
      Number(
        db
          .prepare(
            'INSERT INTO leads (project_id,name,name_key,created_at,updated_at) VALUES (?,?,?,?,?)',
          )
          .run(projectId, name, name.toLowerCase().replace(/\s+/g, ''), stamp, stamp).lastInsertRowid,
      );

    // 3 leads with SENT email (lead1 has two SENT messages; earliest should be brand_fixed_at)
    const sent1 = insertLead('Sent One');
    const sent2 = insertLead('Sent Two');
    const sent3 = insertLead('Sent Three');
    const earliest = '2026-11-10T08:00:00.000Z';
    const later = '2026-11-15T12:00:00.000Z';
    const insertEmail = (leadId: number, status: 'SENT' | 'FAILED', createdAt: string) => {
      db.prepare(
        `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at)
         VALUES (?,?,?,'Sub','Body',?,'','QA',?)`,
      ).run(projectId, leadId, 'a@b.example', status, createdAt);
    };
    insertEmail(sent1, 'SENT', later);
    insertEmail(sent1, 'SENT', earliest);
    insertEmail(sent2, 'SENT', '2026-11-12T09:00:00.000Z');
    insertEmail(sent3, 'SENT', '2026-11-13T09:00:00.000Z');

    // 2 leads at Contacted or later without SENT email
    const contacted1 = insertLead('Contacted No Email 1');
    const contacted2 = insertLead('Later No Email 2');
    const setStage = (leadId: number, to: string) => {
      db.prepare(
        `INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'NEW',?,NULL,'IMT',?,'system','')`,
      ).run(projectId, leadId, to, stamp);
    };
    setStage(contacted1, 'CONTACTED');
    setStage(contacted2, 'LATER');

    // 4 untouched leads (NEW, ASSIGNED, QUALIFIED, NOT_A_FIT — including one with only a FAILED email)
    const untouched1 = insertLead('Untouched New');
    const untouched2 = insertLead('Untouched Qualified');
    const untouched3 = insertLead('Untouched Not A Fit');
    const untouched4 = insertLead('Untouched Failed Email');
    setStage(untouched2, 'QUALIFIED');
    setStage(untouched3, 'NOT_A_FIT');
    insertEmail(untouched4, 'FAILED', '2026-11-14T09:00:00.000Z');

    // Dry run counts
    const plan = planBrandAdoption(db);
    assert.equal(plan.fixed, 3);
    assert.equal(plan.default_not_fixed, 2);
    assert.equal(plan.untouched, 4);
    const projSummary = plan.projects.find((p) => p.project_id === projectId);
    assert.ok(projSummary);
    assert.equal(projSummary.from_email, 'hello@innovista.example');
    assert.equal(projSummary.fixed, 3);
    assert.equal(projSummary.default_not_fixed, 2);
    assert.equal(projSummary.untouched, 4);

    // Dry-run CLI script prints per-project mailbox and counts
    db.pragma('wal_checkpoint(TRUNCATE)');
    const { stdout } = await execute(
      process.execPath,
      ['--import', 'tsx', 'scripts/stage-migration.ts', path.join(dir, 'innovista.db')],
      { env: { ...process.env } },
    );
    assert.match(stdout, /hello@innovista\.example/);
    assert.match(stdout, /D7 Project/);

    // Apply
    const applied = applyBrandAdoption(db);
    assert.equal(applied.applied, true);
    assert.equal(applied.fixed, 3);
    assert.equal(applied.default_not_fixed, 2);
    assert.equal(applied.untouched, 4);

    const defaultBrandId = (
      db
        .prepare('SELECT id FROM brands WHERE archived_at IS NULL ORDER BY sort_order ASC, id ASC LIMIT 1')
        .get() as { id: number }
    ).id;
    const readLead = (id: number) =>
      db.prepare('SELECT brand_id, brand_fixed_at FROM leads WHERE id=?').get(id) as {
        brand_id: number | null;
        brand_fixed_at: string | null;
      };

    assert.deepEqual(readLead(sent1), { brand_id: defaultBrandId, brand_fixed_at: earliest });
    assert.deepEqual(readLead(sent2), {
      brand_id: defaultBrandId,
      brand_fixed_at: '2026-11-12T09:00:00.000Z',
    });
    assert.deepEqual(readLead(sent3), {
      brand_id: defaultBrandId,
      brand_fixed_at: '2026-11-13T09:00:00.000Z',
    });
    assert.deepEqual(readLead(contacted1), { brand_id: defaultBrandId, brand_fixed_at: null });
    assert.deepEqual(readLead(contacted2), { brand_id: defaultBrandId, brand_fixed_at: null });
    for (const id of [untouched1, untouched2, untouched3, untouched4]) {
      assert.deepEqual(readLead(id), { brand_id: null, brand_fixed_at: null });
    }

    // Running applyBrandAdoption again changes nothing (guarded by brand_adoption_v1)
    const extra = insertLead('Added After Adoption');
    insertEmail(extra, 'SENT', '2026-12-05T09:00:00.000Z');
    const secondRun = applyBrandAdoption(db);
    assert.equal(secondRun.applied, false);
    assert.deepEqual(readLead(extra), { brand_id: null, brand_fixed_at: null });
  } finally {
    cleanup(dir, db);
  }
});
