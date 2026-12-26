import { previewMessage, readyForMail } from './send-gate-fixture';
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

const ORIGIN = 'https://c4-mig.example.com';
const HOST = 'c4-mig.example.com';

const NEW_TABLES = [
  'email_template_revisions',
  'email_snippets',
  'scheduled_emails',
  'sequence_step_tasks',
  'campaign_members',
] as const;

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

test('migrations: fresh DB, upgraded pre-C4 DB, and idempotent reopen all pass with clean foreign keys', () => {
  const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c4-fresh-'));
  const upgradeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c4-upg-'));
  const openDbs: Database.Database[] = [];
  const track = <T extends { db: Database.Database }>(res: T): T => {
    openDbs.push(res.db);
    return res;
  };
  try {
    const fresh = track(openDatabase(freshDir));
    for (const tbl of NEW_TABLES) {
      assert.ok(hasTable(fresh.db, tbl), `fresh DB missing ${tbl}`);
    }
    assert.ok(tableColumns(fresh.db, 'brands').has('voice_kit_json'));
    assert.ok(tableColumns(fresh.db, 'campaigns').has('campaign_type'));
    assert.ok(tableColumns(fresh.db, 'campaigns').has('actual_cost'));
    assert.ok(tableColumns(fresh.db, 'funnel_enrollments').has('paused_at'));
    assert.ok(tableColumns(fresh.db, 'email_messages').has('template_id'));
    assert.ok(tableColumns(fresh.db, 'email_drafts').has('ai_unapproved'));
    assert.deepEqual(fresh.db.pragma('foreign_key_check'), []);
    fresh.db.close();

    // Reopen twice (idempotent).
    const reopen = track(openDatabase(freshDir));
    assert.ok(tableColumns(reopen.db, 'scheduled_emails').has('contact_id'));
    assert.ok(tableColumns(reopen.db, 'mailboxes').has('signature_design'));
    assert.ok(tableColumns(reopen.db, 'mailboxes').has('signature_logo'));
    assert.deepEqual(reopen.db.pragma('foreign_key_check'), []);
    reopen.db.close();

    // Seed pre-C4 DB, drop C4 tables, reopen and confirm clean backfill + preservation.
    const seed = track(openDatabase(upgradeDir));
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
        .run('Pre-C4 Project', stamp, stamp).lastInsertRowid,
    );
    const brandId = (seed.db.prepare('SELECT id FROM brands ORDER BY id LIMIT 1').get() as { id: number }).id;
    const campId = Number(
      seed.db
        .prepare(
          `INSERT INTO campaigns
             (project_id,name,channel,brand_id,service,lane,headline,intro,consent_text,privacy_url,
              status,daily_cap,revision,token_hash,token_enc,created_by_id,created_by,created_at,updated_at)
           VALUES (?,'Legacy Camp','LinkedIn ad',?,'AI Lead Desk','UAE SMEs','Hi','','Consent wording long enough here','',
                   'LIVE',200,1,'hash-c4-old','enc-c4-old',?,'Mgr',?,?)`,
        )
        .run(projId, brandId, accId, stamp, stamp).lastInsertRowid,
    );
    const leadId = Number(
      seed.db
        .prepare(
          "INSERT INTO leads (project_id,name,name_key,campaign_id,created_at,updated_at) VALUES (?,'Old Camp Lead','oldcamplead',?,?,?)",
        )
        .run(projId, campId, stamp, stamp).lastInsertRowid,
    );
    const tplId = Number(
      seed.db
        .prepare(
          "INSERT INTO project_email_templates (project_id,name,category,description,subject,preview_text,blocks_json,html,created_by,created_at) VALUES (?,'Legacy Tpl','follow_up','','Subj','','[]','<p>Body</p>','Mgr',?)",
        )
        .run(projId, stamp).lastInsertRowid,
    );
    seed.db.close();

    const raw = new Database(path.join(upgradeDir, 'innovista.db'));
    openDbs.push(raw);
    raw.pragma('foreign_keys = OFF');
    raw.exec('ALTER TABLE mailboxes DROP COLUMN signature_design');
    raw.exec('ALTER TABLE mailboxes DROP COLUMN signature_logo');
    const mailboxId = raw.prepare(
      "INSERT INTO mailboxes(project_id,brand_id,signature,created_at,created_by) VALUES (?,?,'Legacy text',?,'Mgr')",
    ).run(projId, brandId, stamp).lastInsertRowid;
    for (const tbl of NEW_TABLES) {
      raw.exec(`DROP TABLE IF EXISTS "${tbl}"`);
    }
    raw.close();

    const upgraded = track(openDatabase(upgradeDir));
    assert.ok(tableColumns(upgraded.db, 'scheduled_emails').has('contact_id'));
    assert.deepEqual(
      upgraded.db.prepare(
        'SELECT signature,signature_design,signature_logo FROM mailboxes WHERE project_id=? AND id=?',
      ).get(projId, mailboxId),
      { signature: 'Legacy text', signature_design: null, signature_logo: null },
    );
    for (const tbl of NEW_TABLES) {
      assert.ok(hasTable(upgraded.db, tbl), `upgraded DB missing ${tbl}`);
    }
    // Backfilled campaign_members for legacy lead.campaign_id!
    const member = upgraded.db
      .prepare('SELECT campaign_id, lead_id FROM campaign_members WHERE project_id=? AND lead_id=?')
      .get(projId, leadId) as { campaign_id: number; lead_id: number } | undefined;
    assert.deepEqual(member, { campaign_id: campId, lead_id: leadId });
    // Backfilled revision 1 for legacy template!
    const rev = upgraded.db
      .prepare('SELECT template_id, revision FROM email_template_revisions WHERE template_id=?')
      .get(tplId) as { template_id: number; revision: number } | undefined;
    assert.deepEqual(rev, { template_id: tplId, revision: 1 });
    assert.deepEqual(upgraded.db.pragma('foreign_key_check'), []);
    upgraded.db.close();
  } finally {
    for (const d of openDbs) {
      if (d.open) d.close();
    }
    fs.rmSync(freshDir, { recursive: true, force: true });
    fs.rmSync(upgradeDir, { recursive: true, force: true });
  }
});

test('export coverage and project deletion cover every new C4 table and column cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c4-expdel-'));
  const instance = createApp({ dataDir: dir, origin: ORIGIN, runJobs: false });
  try {
    assertExportCoverage(instance.db);

    const agent = request.agent(instance.app);
    const setup = await agent
      .post('/api/auth/setup')
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .send({ name: 'Mgr', username: 'mgr', password: 'StrongPassword!1234' });
    const csrf = setup.body.csrf_token as string;
    const call = (m: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) => {
      const r = agent[m]('/api' + url)
        .set('Host', HOST)
        .set('Origin', ORIGIN)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };

    const brands = (await call('get', '/brands')).body as Array<{ id: number; services: string[] }>;
    const brand = brands[0];
    await call('put', `/brands/${brand.id}/voice-kit`, {
      tone_rules: ['Short plain lines'],
      proof_points: [{ claim: '20% faster delivery', source_note: '2026 log' }],
      banned_phrases: ['synergy'],
    });

    async function seedProject(name: string) {
      const p = (await call('post', '/projects', { name })).body;
      const email = `a@${name.toLowerCase().replace(/\s+/g, '')}.example`;
      const lead = (
        await call('post', `/projects/${p.id}/leads`, {
          name: `${name} Lead`,
          country: 'Germany',
          contact_email: email,
        })
      ).body;
      lead.contact_email = email;
      await call('put', `/projects/${p.id}/mailbox/email`, {
        host: '8.8.8.8',
        port: 587,
        username: 'out@example.com',
        password: 'pw',
        from_email: 'out@example.com',
        from_name: 'Out',
        signature: 'Sig',
        copy_to: 'copy@example.com',
      });
      instance.db
        .prepare(
          `INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
           VALUES (?,?,'NEW','QUALIFIED',NULL,'Test',?,'person','')`,
        )
        .run(p.id, lead.id, now());
      const tpl = (
        await call('post', `/projects/${p.id}/templates`, {
          name: `${name} Tpl`,
          purpose: 'first_email',
          subject: 'Hi {{company}}',
          html: '<p>Hello {{company}}.</p>',
        })
      ).body;
      await call('post', `/projects/${p.id}/templates/${tpl.id}/approve`);
      await call('post', `/projects/${p.id}/snippets`, {
        shortcut: 'hello',
        title: 'Hello',
        body: 'Quick intro snippet.',
      });
      const camp = (
        await call('post', `/projects/${p.id}/campaigns`, {
          name: `${name} Event`,
          campaign_type: 'EVENT',
          channel: 'Event',
          brand_id: brand.id,
          service: brand.services[0],
          lane: 'UAE SMEs',
          actual_cost: 2500,
          cost_currency: 'EUR',
        })
      ).body;
      await call('post', `/projects/${p.id}/campaigns/${camp.id}/members`, { lead_ids: [lead.id] });
      readyForMail(instance.db, p.id, lead.id, email);
      const path = `/projects/${p.id}/leads/${lead.id}/email`;
      const doc = { to: lead.contact_email, subject: 'Hi {{company}}', html: '<p>Hello {{company}}, quick note.</p>' };
      const sched = await call('post', path + '/schedule', {
        ...doc,
        reviewed: await previewMessage(call, path, doc),
        scheduled_for: '2027-01-11T09:00:00.000Z',
      });
      assert.equal(sched.status, 201, sched.text);
      return p.id as number;
    }

    const pA = await seedProject('Delete Me');
    const pB = await seedProject('Keep Me');

    // Export all and confirm CSVs contain real data for new tables & columns.
    const exp = exportAll(instance.db, dir);
    const zip = unzipSync(fs.readFileSync(path.join(dir, 'exports', exp.file_name)));
    const readCsv = (name: string) =>
      parse(strFromU8(zip[name]), { columns: true, skip_empty_lines: true }) as Array<Record<string, string>>;
    assert.ok(readCsv('email_template_revisions.csv').length >= 2);
    assert.ok(readCsv('email_snippets.csv').length >= 2);
    assert.ok(readCsv('scheduled_emails.csv').length >= 2);
    assert.ok(readCsv('campaign_members.csv').length >= 2);
    assert.ok(readCsv('brands.csv').some((r) => r.voice_kit_json.includes('20% faster delivery')));
    assert.ok(readCsv('campaigns.csv').some((r) => r.campaign_type === 'EVENT' && r.actual_cost === '2500'));

    // Delete Project A; Project B keeps its rows and foreign_key_check is clean.
    const del = await call('delete', `/projects/${pA}`, { confirm_name: 'Delete Me' });
    assert.equal(del.status, 200, del.text);
    assert.deepEqual(instance.db.pragma('foreign_key_check'), []);

    for (const tbl of ['email_template_revisions', 'email_snippets', 'scheduled_emails', 'campaign_members'] as const) {
      const aCount = (
        instance.db.prepare(`SELECT COUNT(*) n FROM "${tbl}" WHERE project_id=?`).get(pA) as { n: number }
      ).n;
      const bCount = (
        instance.db.prepare(`SELECT COUNT(*) n FROM "${tbl}" WHERE project_id=?`).get(pB) as { n: number }
      ).n;
      assert.equal(aCount, 0, `${tbl} still has rows for deleted project`);
      assert.ok(bCount > 0, `${tbl} lost rows for surviving project`);
    }
  } finally {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
