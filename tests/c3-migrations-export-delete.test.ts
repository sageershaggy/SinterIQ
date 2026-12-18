import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { unzipSync, strFromU8 } from 'fflate';
import { parse } from 'csv-parse/sync';
import request from 'supertest';
import { createApp } from '../server/app';
import { now, openDatabase } from '../server/database';
import { assertExportCoverage, exportAll } from '../server/workspace-export';

const ORIGIN = 'https://c3-mig.example.com';
const HOST = 'c3-mig.example.com';

const NEW_TABLES = [
  'assignment_rules',
  'duplicate_decisions',
  'website_forms',
  'inbound_escalations',
] as const;

const UTM_COLS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;

function hasTable(db: Database.Database, name: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name),
  );
}

function tableColumns(db: Database.Database, name: string): Set<string> {
  return new Set(
    (db.prepare('SELECT name FROM pragma_table_info(?)').all(name) as Array<{ name: string }>).map(
      (c) => c.name,
    ),
  );
}

test('migrations: fresh database, upgraded pre-C3 database, and opening twice are all clean and idempotent', () => {
  const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-fresh-'));
  const upgradeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-upgrade-'));
  try {
    // 1. Fresh database has all new tables and columns.
    const fresh = openDatabase(freshDir);
    for (const tbl of NEW_TABLES) {
      assert.ok(hasTable(fresh.db, tbl), `fresh DB missing table ${tbl}`);
    }
    for (const tbl of ['leads', 'lead_intake', 'campaign_submissions'] as const) {
      const cols = tableColumns(fresh.db, tbl);
      for (const col of UTM_COLS) {
        assert.ok(cols.has(col), `fresh DB ${tbl} missing column ${col}`);
      }
    }
    const csCols = tableColumns(fresh.db, 'campaign_submissions');
    for (const col of ['website', 'form_kind', 'website_form_id']) {
      assert.ok(csCols.has(col), `fresh DB campaign_submissions missing column ${col}`);
    }
    assert.deepEqual(fresh.db.pragma('foreign_key_check'), []);
    fresh.db.close();

    // 2. Opening the same database twice is idempotent.
    const reopen = openDatabase(freshDir);
    for (const tbl of NEW_TABLES) {
      assert.ok(hasTable(reopen.db, tbl));
    }
    assert.deepEqual(reopen.db.pragma('foreign_key_check'), []);
    reopen.db.close();

    // 3. Upgraded database: build a pre-C3 database by stripping our new tables & columns
    // while keeping pre-existing project, lead, campaign, submission and intake rows.
    const seed = openDatabase(upgradeDir);
    const stamp = now();
    const accId = Number(
      seed.db
        .prepare(
          "INSERT INTO accounts (username,name,password_hash,role,active,created_at) VALUES ('mgr','Mgr','h','admin',1,?)",
        )
        .run(stamp).lastInsertRowid,
    );
    const projId = Number(
      seed.db
        .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
        .run('Pre-C3 Project', stamp, stamp).lastInsertRowid,
    );
    const leadId = Number(
      seed.db
        .prepare(
          "INSERT INTO leads (project_id,name,name_key,created_at,updated_at) VALUES (?,'Legacy Co','legacyco',?,?)",
        )
        .run(projId, stamp, stamp).lastInsertRowid,
    );
    const brandId = Number(
      seed.db
        .prepare(
          "INSERT INTO brands (name,services_json,colour,sort_order,created_by,created_at,updated_at) VALUES ('Legacy Brand','[]','#2f6f4e',1,'Mgr',?,?)",
        )
        .run(stamp, stamp).lastInsertRowid,
    );
    const campId = Number(
      seed.db
        .prepare(
          `INSERT INTO campaigns
             (project_id,name,channel,brand_id,service,lane,headline,intro,consent_text,privacy_url,
              status,daily_cap,revision,token_hash,token_enc,created_by_id,created_by,created_at,updated_at)
           VALUES (?,'Old Camp','LinkedIn ad',?,'','UAE SMEs','Hi','','Consent text long enough here','',
                   'LIVE',200,1,'hash-old','enc-old',?,'Mgr',?,?)`,
        )
        .run(projId, brandId, accId, stamp, stamp).lastInsertRowid,
    );
    const subId = Number(
      seed.db
        .prepare(
          `INSERT INTO campaign_submissions
             (project_id,campaign_id,campaign_revision,lead_id,outcome,company,contact_name,
              contact_email,contact_phone,ask,consent_text,consent_at,created_at)
           VALUES (?,?,1,?,'CREATED','Legacy Co','Pat','pat@legacy.example','','Need bearings','Consent',?,?)`,
        )
        .run(projId, campId, leadId, stamp, stamp).lastInsertRowid,
    );
    seed.db
      .prepare(
        `INSERT INTO lead_intake (project_id,lead_id,how,campaign_id,submission_id,detail,created_at)
         VALUES (?,?,'CAMPAIGN_FORM',?,?,'Need bearings',?)`,
      )
      .run(projId, leadId, campId, subId, stamp);
    seed.db.close();

    // Strip C3 tables & columns directly using raw SQLite to simulate a pre-C3 database file.
    const raw = new Database(path.join(upgradeDir, 'innovista.db'));
    raw.pragma('foreign_keys = OFF');
    for (const tbl of NEW_TABLES) {
      raw.exec(`DROP TABLE IF EXISTS "${tbl}"`);
    }
    for (const col of UTM_COLS) {
      raw.exec(`ALTER TABLE leads DROP COLUMN "${col}"`);
      raw.exec(`ALTER TABLE lead_intake DROP COLUMN "${col}"`);
      raw.exec(`ALTER TABLE campaign_submissions DROP COLUMN "${col}"`);
    }
    raw.exec('ALTER TABLE campaign_submissions DROP COLUMN "website"');
    raw.exec('ALTER TABLE campaign_submissions DROP COLUMN "form_kind"');
    raw.exec('ALTER TABLE campaign_submissions DROP COLUMN "website_form_id"');
    raw.close();

    // Reopen through openDatabase: upgrade must add all tables & columns cleanly and preserve data.
    const upgraded = openDatabase(upgradeDir);
    for (const tbl of NEW_TABLES) {
      assert.ok(hasTable(upgraded.db, tbl), `upgraded DB missing table ${tbl}`);
    }
    const upgradedLead = upgraded.db
      .prepare('SELECT name, utm_source, utm_campaign FROM leads WHERE id=?')
      .get(leadId) as { name: string; utm_source: string; utm_campaign: string };
    assert.deepEqual(upgradedLead, { name: 'Legacy Co', utm_source: '', utm_campaign: '' });
    const upgradedSub = upgraded.db
      .prepare('SELECT company, form_kind, website, website_form_id FROM campaign_submissions WHERE id=?')
      .get(subId) as { company: string; form_kind: string; website: string; website_form_id: number | null };
    assert.deepEqual(upgradedSub, {
      company: 'Legacy Co',
      form_kind: 'HOSTED',
      website: '',
      website_form_id: null,
    });
    assert.deepEqual(upgraded.db.pragma('foreign_key_check'), []);
    upgraded.db.close();

    // Open upgraded database a second time to verify idempotency.
    const upgradedTwice = openDatabase(upgradeDir);
    assert.equal(
      (upgradedTwice.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n,
      1,
    );
    assert.deepEqual(upgradedTwice.db.pragma('foreign_key_check'), []);
    upgradedTwice.db.close();
  } finally {
    fs.rmSync(freshDir, { recursive: true, force: true });
    fs.rmSync(upgradeDir, { recursive: true, force: true });
  }
});

test('export coverage: real values in every new table and column export cleanly and website form secrets stay out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-export-'));
  const instance = createApp({ dataDir: dir, origin: ORIGIN, runJobs: false });
  try {
    assertExportCoverage(instance.db);

    const agent = request.agent(instance.app);
    const setup = await agent
      .post('/api/auth/setup')
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .send({ name: 'Export Mgr', username: 'expmgr', password: 'StrongPassword!1234' });
    assert.equal(setup.status, 201);
    const csrf = setup.body.csrf_token as string;
    const call = (m: 'get' | 'post' | 'put', url: string, body?: object) => {
      const r = agent[m]('/api' + url)
        .set('Host', HOST)
        .set('Origin', ORIGIN)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };

    const proj = await call('post', '/projects', { name: 'Export Project' });
    const projectId = proj.body.id as number;
    const brand = await call('post', '/brands', {
      name: 'Export Brand',
      services: ['AI'],
      colour: '#2f6f4e',
    });
    const camp = await call('post', `/projects/${projectId}/campaigns`, {
      name: 'Export Campaign',
      channel: 'LinkedIn ad',
      brand_id: brand.body.id,
      service: 'AI',
      lane: 'UAE SMEs',
      headline: 'Export Form',
      intro: 'Test',
      consent_text: 'I agree that Export Brand may contact me about this inquiry. Opt out anytime.',
      privacy_url: 'https://export.example/privacy',
      assign_to: null,
      daily_cap: 100,
    });
    await call('post', `/projects/${projectId}/campaigns/${camp.body.id}/status`, { status: 'LIVE' });

    // Populate website_forms + submit with real UTM & website values.
    const wf = await call('post', `/projects/${projectId}/website-forms`, {
      campaign_id: camp.body.id,
      name: 'Landing Form Export',
      daily_cap: 150,
    });
    const snip = await call('get', `/projects/${projectId}/website-forms/${wf.body.id}/snippet`);
    const signedToken = String(snip.body.url).split('/f/')[1];
    const rawToken = signedToken.split('.')[0];

    const sub = await request(instance.app)
      .post(`/f/${signedToken}`)
      .set('Host', HOST)
      .set('Origin', 'https://client.example')
      .set('Accept', 'application/json')
      .set('Content-Type', 'application/json')
      .send({
        company: 'UTM Export Co',
        website: 'https://utm-export.example',
        name: 'Dana',
        email: 'dana@utm-export.example',
        message: 'Interested in AI',
        consent: 'yes',
        utm_source: 'linkedin',
        utm_medium: 'paid_social',
        utm_campaign: 'q2_launch',
        utm_content: 'hero_ad',
        utm_term: 'ceramic_bearings',
      });
    assert.equal(sub.status, 200, sub.text);

    const lead1Id = (
      instance.db.prepare('SELECT id FROM leads WHERE name=?').get('UTM Export Co') as { id: number }
    ).id;
    const lead2 = await call('post', `/projects/${projectId}/leads`, { name: 'Second Export Co' });
    const lead2Id = lead2.body.id as number;

    // Populate assignment_rules, duplicate_decisions, inbound_escalations.
    const rule = await call('post', `/projects/${projectId}/assignment-rules`, {
      name: 'Export Rule One',
      conditions: { country: 'UAE', came_to_us: true },
      target_type: 'leave_unassigned',
    });
    assert.equal(rule.status, 201);

    const dec = await call('post', `/projects/${projectId}/duplicates/decision`, {
      lead_a_id: lead1Id,
      lead_b_id: lead2Id,
      decision: 'DIFFERENT',
    });
    assert.equal(dec.status, 200);

    instance.db
      .prepare(
        `INSERT INTO inbound_escalations (project_id, lead_id, came_to_us_at, escalated_at, working_minutes, notified_count)
         VALUES (?, ?, ?, ?, 265, 1)`,
      )
      .run(projectId, lead1Id, '2026-06-12T09:00:00.000Z', '2026-06-12T13:25:00.000Z');

    const storedForm = instance.db
      .prepare('SELECT token_hash, token_enc FROM website_forms WHERE id=?')
      .get(wf.body.id) as { token_hash: string; token_enc: string };

    // Run full workspace export.
    const result = exportAll(instance.db, dir);
    const archivePath = path.join(dir, 'exports', result.file_name);
    const zip = unzipSync(fs.readFileSync(archivePath));

    const parseCsv = (name: string) =>
      parse(strFromU8(zip[name]), { columns: true, skip_empty_lines: true }) as Array<
        Record<string, string>
      >;

    // Verify all 4 new tables are exported with real values.
    const rulesCsv = parseCsv('assignment_rules.csv');
    assert.equal(rulesCsv.length, 1);
    assert.equal(rulesCsv[0].name, 'Export Rule One');

    const decCsv = parseCsv('duplicate_decisions.csv');
    assert.equal(decCsv.length, 1);
    assert.equal(decCsv[0].decision, 'DIFFERENT');

    const wfCsv = parseCsv('website_forms.csv');
    assert.equal(wfCsv.length, 1);
    assert.equal(wfCsv[0].name, 'Landing Form Export');
    assert.equal(wfCsv[0].daily_cap, '150');
    assert.equal('token_hash' in wfCsv[0], false);
    assert.equal('token_enc' in wfCsv[0], false);

    const escCsv = parseCsv('inbound_escalations.csv');
    assert.equal(escCsv.length, 1);
    assert.equal(escCsv[0].working_minutes, '265');

    // Verify real UTM and website form columns on leads, lead_intake, campaign_submissions.
    const leadsCsv = parseCsv('leads.csv');
    const exportedLead = leadsCsv.find((r) => r.name === 'UTM Export Co');
    assert.ok(exportedLead);
    assert.equal(exportedLead.utm_source, 'linkedin');
    assert.equal(exportedLead.utm_medium, 'paid_social');
    assert.equal(exportedLead.utm_campaign, 'q2_launch');
    assert.equal(exportedLead.utm_content, 'hero_ad');
    assert.equal(exportedLead.utm_term, 'ceramic_bearings');

    const intakeCsv = parseCsv('lead_intake.csv');
    assert.equal(intakeCsv[0].utm_source, 'linkedin');
    assert.equal(intakeCsv[0].utm_term, 'ceramic_bearings');

    const subsCsv = parseCsv('campaign_submissions.csv');
    assert.equal(subsCsv[0].website, 'https://utm-export.example');
    assert.equal(subsCsv[0].form_kind, 'WEBSITE');
    assert.equal(subsCsv[0].website_form_id, String(wf.body.id));
    assert.equal(subsCsv[0].utm_campaign, 'q2_launch');

    // Verify no website form secret token (raw, hash, or encrypted) appears anywhere in the archive.
    for (const [entryName, data] of Object.entries(zip)) {
      const text = strFromU8(data);
      assert.ok(!text.includes(rawToken), `raw token leaked in ${entryName}`);
      assert.ok(!text.includes(storedForm.token_hash), `token_hash leaked in ${entryName}`);
      assert.ok(!text.includes(storedForm.token_enc), `token_enc leaked in ${entryName}`);
    }
  } finally {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('project deletion removes rows in every new C3 table for the deleted project while keeping other projects intact', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-delete-'));
  const instance = createApp({ dataDir: dir, origin: ORIGIN, runJobs: false });
  try {
    const agent = request.agent(instance.app);
    const setup = await agent
      .post('/api/auth/setup')
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .send({ name: 'Delete Mgr', username: 'delmgr', password: 'StrongPassword!1234' });
    assert.equal(setup.status, 201);
    const csrf = setup.body.csrf_token as string;
    const call = (m: 'get' | 'post' | 'delete', url: string, body?: object) => {
      const r = agent[m]('/api' + url)
        .set('Host', HOST)
        .set('Origin', ORIGIN)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };

    const brand = await call('post', '/brands', {
      name: 'Del Brand',
      services: ['SEO'],
      colour: '#2f6f4e',
    });

    const populateProject = async (name: string) => {
      const proj = await call('post', '/projects', { name });
      const projectId = proj.body.id as number;
      const l1 = await call('post', `/projects/${projectId}/leads`, { name: `${name} Co 1` });
      const l2 = await call('post', `/projects/${projectId}/leads`, { name: `${name} Co 2` });
      await call('post', `/projects/${projectId}/assignment-rules`, {
        name: `${name} Rule`,
        conditions: { country: 'Germany' },
        target_type: 'leave_unassigned',
      });
      await call('post', `/projects/${projectId}/duplicates/decision`, {
        lead_a_id: l1.body.id,
        lead_b_id: l2.body.id,
        decision: 'DIFFERENT',
      });
      const camp = await call('post', `/projects/${projectId}/campaigns`, {
        name: `${name} Camp`,
        channel: 'LinkedIn ad',
        brand_id: brand.body.id,
        service: 'SEO',
        lane: 'UAE SMEs',
        headline: 'H',
        intro: 'I',
        consent_text: 'I agree that Del Brand may contact me about this inquiry. Opt out anytime.',
        privacy_url: 'https://del.example/privacy',
        assign_to: null,
        daily_cap: 100,
      });
      await call('post', `/projects/${projectId}/campaigns/${camp.body.id}/status`, { status: 'LIVE' });
      const wf = await call('post', `/projects/${projectId}/website-forms`, {
        campaign_id: camp.body.id,
        name: `${name} Form`,
      });
      const snip = await call('get', `/projects/${projectId}/website-forms/${wf.body.id}/snippet`);
      const signedToken = String(snip.body.url).split('/f/')[1];
      await request(instance.app)
        .post(`/f/${signedToken}`)
        .set('Host', HOST)
        .set('Origin', 'https://site.example')
        .set('Accept', 'application/json')
        .set('Content-Type', 'application/json')
        .send({
          company: `${name} Inbound`,
          email: `in@${name.toLowerCase().replace(/\s+/g, '')}.example`,
          consent: 'yes',
          utm_source: 'google',
        });
      instance.db
        .prepare(
          `INSERT INTO inbound_escalations (project_id, lead_id, came_to_us_at, escalated_at, working_minutes, notified_count)
           VALUES (?, ?, '2026-06-12T09:00:00.000Z', '2026-06-12T13:30:00.000Z', 270, 1)`,
        )
        .run(projectId, l1.body.id);
      return projectId;
    };

    const projectA = await populateProject('Project A');
    const projectB = await populateProject('Project B');

    // Delete Project A.
    const delRes = await call('delete', `/projects/${projectA}`, { confirm_name: 'Project A' });
    assert.equal(delRes.status, 200, delRes.text);
    assert.equal(delRes.body.deleted, true);

    assert.deepEqual(instance.db.pragma('foreign_key_check'), []);

    for (const tbl of [...NEW_TABLES, 'campaign_submissions', 'lead_intake'] as const) {
      const remA = (
        instance.db.prepare(`SELECT COUNT(*) n FROM "${tbl}" WHERE project_id=?`).get(projectA) as {
          n: number;
        }
      ).n;
      const remB = (
        instance.db.prepare(`SELECT COUNT(*) n FROM "${tbl}" WHERE project_id=?`).get(projectB) as {
          n: number;
        }
      ).n;
      assert.equal(remA, 0, `Project A still has rows in ${tbl}`);
      assert.ok(remB > 0, `Project B lost rows in ${tbl}`);
    }
  } finally {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
