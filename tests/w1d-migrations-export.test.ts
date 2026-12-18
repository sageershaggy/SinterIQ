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
import { openDatabase } from '../server/database';
import { secretStore } from '../server/secrets';
import { assertExportCoverage, exportAll } from '../server/workspace-export';
import type { Generate } from '../server/ai';

const adminPassword = 'Disposable-w1d-mig-admin-2026';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

function tempDir(prefix = 'imt-w1d-mig-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function parseCsvRecords(csvText: string): Array<Record<string, string>> {
  const rows = parse(csvText, { columns: true, skip_empty_lines: true }) as Array<Record<string, string>>;
  return rows;
}

test('1. Fresh database: every new W1-D table & column exists, opening twice is idempotent, foreign keys hold', () => {
  const dir = tempDir();
  const first = openDatabase(dir);
  try {
    const tables = (
      first.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>
    ).map((r) => r.name);
    for (const tbl of ['deal_field_history', 'project_revenue_targets', 'tasks']) {
      assert.ok(tables.includes(tbl), `Missing table ${tbl}`);
    }

    const colsOf = (table: string) =>
      (first.db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map(
        (c) => c.name,
      );

    assert.ok(colsOf('leads').includes('sales_next_step'));
    assert.ok(colsOf('leads').includes('sales_next_step_at'));
    assert.ok(!colsOf('leads').includes('next_step_text'), 'Fresh DB must not have old next_step_text');
    assert.ok(!colsOf('leads').includes('next_step_at'), 'Fresh DB must not have old next_step_at');

    for (const col of ['expected_value', 'expected_currency', 'expected_close_date', 'confidence', 'close_date_pushes']) {
      assert.ok(colsOf('sales_handoffs').includes(col), `Missing sales_handoffs.${col}`);
    }
    for (const col of ['reason_code', 'competitor_name']) {
      assert.ok(colsOf('deals').includes(col), `Missing deals.${col}`);
    }
    for (const col of ['buying_role', 'field_sources_json']) {
      assert.ok(colsOf('lead_contacts').includes(col), `Missing lead_contacts.${col}`);
    }
    for (const col of ['project_id', 'month', 'currency', 'monthly_target', 'updated_by', 'updated_at']) {
      assert.ok(colsOf('project_revenue_targets').includes(col), `Missing project_revenue_targets.${col}`);
    }

    assertExportCoverage(first.db);
    assert.deepEqual(first.db.pragma('foreign_key_check'), []);
    assert.equal(first.db.pragma('foreign_keys', { simple: true }), 1);
  } finally {
    first.db.close();
  }

  // Opening the same database a second time is a clean no-op.
  const second = openDatabase(dir);
  try {
    assertExportCoverage(second.db);
    assert.deepEqual(second.db.pragma('foreign_key_check'), []);
  } finally {
    cleanup(dir, second.db);
  }
});

test('2. Upgraded pre-W1-D database and pass-1 database upgrade cleanly, preserve existing rows, and survive opening twice', () => {
  // Part A: Pre-W1-D database (no W1-D columns or tables, with existing project/lead/handoff/deal/contact rows).
  const dirPre = tempDir('imt-w1d-pre-');
  try {
    secretStore(dirPre);
    const dbPath = path.join(dirPre, 'innovista.db');
    const raw = new Database(dbPath);
    const stamp = '2026-06-01T10:00:00.000Z';
    raw.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE accounts (
        id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','researcher','sales')),
        active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
      );
      CREATE TABLE projects (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 1, trained_revision INTEGER, active_version INTEGER,
        rubric_json TEXT NOT NULL DEFAULT '{"summary":"","criteria":[],"exclusions":[],"questions":[]}',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE leads (
        id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), name TEXT NOT NULL,
        name_key TEXT NOT NULL, website TEXT NOT NULL DEFAULT '', website_key TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL DEFAULT '', industry TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'UNREVIEWED', score INTEGER, confidence INTEGER,
        latest_run_id INTEGER, training_version INTEGER, qualified_revision INTEGER, reviewed INTEGER NOT NULL DEFAULT 0,
        legacy_id INTEGER UNIQUE, legacy_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE sales_handoffs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id),
        lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
        note TEXT NOT NULL, source TEXT NOT NULL, incoming_message_id INTEGER, call_log_id INTEGER,
        requested_owner_id INTEGER REFERENCES accounts(id), owner_id INTEGER REFERENCES accounts(id),
        given_by_id INTEGER REFERENCES accounts(id), given_by TEXT NOT NULL, given_at TEXT NOT NULL,
        taken_at TEXT, later_on TEXT, updated_at TEXT,
        UNIQUE(project_id, lead_id)
      );
      CREATE TABLE deals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id),
        lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
        outcome TEXT NOT NULL, plan TEXT NOT NULL DEFAULT '', setup_fee INTEGER, monthly_value INTEGER,
        minimum_term_months INTEGER, currency TEXT NOT NULL DEFAULT 'USD', lost_reason TEXT NOT NULL DEFAULT '',
        created_by_id INTEGER NOT NULL REFERENCES accounts(id), created_by TEXT NOT NULL, created_at TEXT NOT NULL,
        updated_by TEXT, updated_at TEXT NOT NULL,
        UNIQUE(project_id, lead_id)
      );
      CREATE TABLE lead_contacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id),
        lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
        name TEXT NOT NULL, name_key TEXT NOT NULL, role TEXT NOT NULL DEFAULT '',
        role_category TEXT NOT NULL CHECK(role_category IN ('purchasing','marketing','engineering','management','other')),
        email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
        source_url TEXT NOT NULL, evidence TEXT NOT NULL,
        created_at TEXT NOT NULL, created_by TEXT NOT NULL,
        UNIQUE(project_id, lead_id, name_key)
      );
      INSERT INTO meta (key, value) VALUES ('initialized', '${stamp}');
      INSERT INTO meta (key, value) VALUES ('imt_stages_v1', '{"total":1,"written":1}');
      INSERT INTO accounts (id, username, name, password_hash, role, created_at)
        VALUES (1, 'legacy-mgr', 'Legacy Manager', 'scrypt:v1:aa:bb', 'admin', '${stamp}');
      INSERT INTO projects (id, name, created_at, updated_at) VALUES (1, 'Legacy P1', '${stamp}', '${stamp}');
      INSERT INTO leads (id, project_id, name, name_key, created_at, updated_at)
        VALUES (1, 1, 'Legacy Corp', 'legacycorp', '${stamp}', '${stamp}');
      INSERT INTO sales_handoffs (id, project_id, lead_id, note, source, given_by_id, given_by, given_at)
        VALUES (1, 1, 1, 'Old handoff', 'NOTE', 1, 'Legacy Manager', '${stamp}');
      INSERT INTO deals (id, project_id, lead_id, outcome, plan, monthly_value, currency, created_by_id, created_by, created_at, updated_at)
        VALUES (1, 1, 1, 'WON', 'Starter', 1200, 'USD', 1, 'Legacy Manager', '${stamp}', '${stamp}');
      INSERT INTO lead_contacts (id, project_id, lead_id, name, name_key, role, role_category, email, phone, source_url, evidence, created_at, created_by)
        VALUES (1, 1, 1, 'Old Contact', 'old contact', 'CEO', 'management', 'old@legacy.example', '', 'https://legacy.example', 'Old Contact, CEO.', '${stamp}', 'Research');
    `);
    raw.close();

    const upgraded1 = openDatabase(dirPre);
    try {
      const lead = upgraded1.db.prepare('SELECT name, sales_next_step, sales_next_step_at FROM leads WHERE id=1').get() as {
        name: string;
        sales_next_step: string;
        sales_next_step_at: string | null;
      };
      assert.deepEqual(lead, { name: 'Legacy Corp', sales_next_step: '', sales_next_step_at: null });

      const deal = upgraded1.db.prepare('SELECT plan, reason_code, competitor_name FROM deals WHERE id=1').get() as {
        plan: string;
        reason_code: string | null;
        competitor_name: string;
      };
      assert.deepEqual(deal, { plan: 'Starter', reason_code: null, competitor_name: '' });

      const contact = upgraded1.db.prepare('SELECT name, buying_role, field_sources_json FROM lead_contacts WHERE id=1').get() as {
        name: string;
        buying_role: string | null;
        field_sources_json: string;
      };
      assert.deepEqual(contact, { name: 'Old Contact', buying_role: null, field_sources_json: '{}' });
      assert.deepEqual(upgraded1.db.pragma('foreign_key_check'), []);
    } finally {
      upgraded1.db.close();
    }

    // Open twice: idempotent.
    const upgraded2 = openDatabase(dirPre);
    try {
      assert.deepEqual(upgraded2.db.pragma('foreign_key_check'), []);
      assert.equal((upgraded2.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n, 1);
    } finally {
      upgraded2.db.close();
    }
  } finally {
    cleanup(dirPre);
  }

  // Part B: Pass-1 database (had next_step_text / next_step_at and project_revenue_targets without month) upgrades cleanly!
  const dirPass1 = tempDir('imt-w1d-p1-');
  try {
    const first = openDatabase(dirPass1);
    const stamp = '2026-12-10T10:00:00.000Z';
    first.db.prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (1, ?, ?, ?)').run('P1', stamp, stamp);
    // Simulate pass-1 columns & old project_revenue_targets shape.
    first.db.exec(`
      ALTER TABLE leads ADD COLUMN next_step_text TEXT NOT NULL DEFAULT '';
      ALTER TABLE leads ADD COLUMN next_step_at TEXT;
      INSERT INTO leads (id, project_id, name, name_key, created_at, updated_at, next_step_text, next_step_at)
        VALUES (1, 1, 'Pass1 Co', 'pass1co', '${stamp}', '${stamp}', 'Call Monday', '${stamp}');
      DROP TABLE project_revenue_targets;
      CREATE TABLE project_revenue_targets (
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        currency TEXT NOT NULL,
        monthly_target INTEGER NOT NULL CHECK(monthly_target >= 0),
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, currency)
      );
      INSERT INTO project_revenue_targets (project_id, currency, monthly_target, updated_by, updated_at)
        VALUES (1, 'USD', 30000, 'Manager', '${stamp}');
    `);
    first.db.close();

    const migrated = openDatabase(dirPass1);
    try {
      const lead = migrated.db.prepare('SELECT sales_next_step, sales_next_step_at FROM leads WHERE id=1').get() as {
        sales_next_step: string;
        sales_next_step_at: string | null;
      };
      assert.deepEqual(lead, { sales_next_step: 'Call Monday', sales_next_step_at: stamp });

      const target = migrated.db
        .prepare('SELECT project_id, month, currency, monthly_target FROM project_revenue_targets WHERE project_id=1')
        .get() as { project_id: number; month: string; currency: string; monthly_target: number };
      assert.deepEqual(target, { project_id: 1, month: '2026-12', currency: 'USD', monthly_target: 30000 });
      assert.deepEqual(migrated.db.pragma('foreign_key_check'), []);
    } finally {
      migrated.db.close();
    }
    const edited = openDatabase(dirPass1);
    edited.db.exec(
      "UPDATE leads SET sales_next_step='', sales_next_step_at='2026-12-12' WHERE project_id=1 AND id=1",
    );
    edited.db.close();
    const restarted = openDatabase(dirPass1);
    try {
      assert.deepEqual(
        restarted.db
          .prepare(
            'SELECT sales_next_step,sales_next_step_at FROM leads WHERE project_id=1 AND id=1',
          )
          .get(),
        { sales_next_step: '', sales_next_step_at: '2026-12-12' },
      );
    } finally {
      restarted.db.close();
    }
  } finally {
    cleanup(dirPass1);
  }
});

test('3. Workspace export includes EVERY new W1-D table and column with real values; project deletion removes rows from every new table cleanly with foreign keys holding', async () => {
  const dir = tempDir('imt-w1d-exp-');
  const origin = 'https://w1d-export.example.com';
  const host = new URL(origin).host;
  const clock = () => Date.parse('2026-12-15T10:00:00.000Z');
  const { app, db } = createApp({ dataDir: dir, origin, runJobs: false, generate: noAi, clock });

  try {
    const agent = request.agent(app);
    const setup = await agent
      .post('/api/auth/setup')
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .send({ name: 'Manager QA', username: 'manager-qa', password: adminPassword })
      .expect(201);
    const csrf = setup.body.csrf_token as string;
    const admin = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const req = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? req : req.send(body);
    };

    const p1 = (await admin('post', '/projects', { name: 'Delete Me Project', description: 'One' }).expect(201)).body;
    const p2 = (await admin('post', '/projects', { name: 'Keep Me Project', description: 'Two' }).expect(201)).body;

    // Seed real data in EVERY W1-D table and column on BOTH projects!
    for (const [proj, tag] of [
      [p1, 'P1'],
      [p2, 'P2'],
    ] as const) {
      const lead = (
        await admin('post', `/projects/${proj.id}/leads`, {
          name: `${tag} Export Corp`,
          website: `https://${tag.toLowerCase()}.example.com`,
        }).expect(201)
      ).body;

      // Move lead to PROPOSAL and add a hand-off.
      const stamp = '2026-12-15T09:00:00.000Z';
      db.prepare(
        `INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
         VALUES (?, ?, 'NEW', 'PROPOSAL', 1, 'Manager QA', ?, 'person', '')`,
      ).run(proj.id, lead.id, stamp);
      db.prepare(
        `INSERT INTO sales_handoffs (project_id, lead_id, note, source, given_by_id, given_by, given_at)
         VALUES (?, ?, 'Real handoff note', 'NOTE', 1, 'Manager QA', ?)`,
      ).run(proj.id, lead.id, stamp);

      // Set deal fields (expected value, currency, close date, confidence, sales_next_step) + push close date once.
      const df1 = await admin('patch', `/projects/${proj.id}/leads/${lead.id}/deal-fields`, {
        expected_value: 4200,
        expected_currency: 'EUR',
        expected_close_date: '2026-12-20',
        confidence: 'likely',
        sales_next_step: `${tag} Send final SOW`,
        updated_at: null,
      }).expect(200);
      const df2 = await admin('patch', `/projects/${proj.id}/leads/${lead.id}/deal-fields`, {
        expected_close_date: '2026-12-29',
        updated_at: df1.body.updated_at,
      }).expect(200);

      // Save deal with reason_code and competitor_name.
      await admin('put', `/projects/${proj.id}/leads/${lead.id}/sales/deal`, {
        opportunity_updated_at: df2.body.opportunities[0].updated_at,
        outcome: 'LOST',
        reason_code: 'Chose a competitor',
        competitor_name: `${tag} Rival Inc`,
        lost_reason: 'Lower initial price',
      }).expect(200);

      // Add manual contact with buying_role and field_sources_json.
      await admin('post', `/projects/${proj.id}/leads/${lead.id}/contacts`, {
        name: `${tag} Layla Chief`,
        role: 'CFO',
        buying_role: 'Finance',
        email: `layla@${tag.toLowerCase()}.example.com`,
        phone: '+971 50 111 2233',
      }).expect(201);

      // Set monthly revenue target for 2026-12.
      await admin('put', `/projects/${proj.id}/scorecard/revenue-targets`, {
        month: '2026-12',
        targets: [{ currency: 'EUR', amount: 18500 }],
      }).expect(200);

      // Create both a lead-linked task and a standalone task.
      await admin('post', `/projects/${proj.id}/my-tasks`, {
        lead_id: lead.id,
        title: `${tag} Follow up CFO`,
        due_at: '2026-12-18T10:00:00.000Z',
      }).expect(201);
      await admin('post', `/projects/${proj.id}/my-tasks`, {
        title: `${tag} Weekly forecast review`,
      }).expect(201);
    }

    // 1. Run workspace export and verify REAL VALUES in every new table and column!
    assertExportCoverage(db);
    const exp = exportAll(db, dir);
    const zip = unzipSync(fs.readFileSync(path.join(dir, 'exports', exp.file_name)));
    const readTable = (name: string) => parseCsvRecords(strFromU8(zip[name + '.csv']));

    // leads.csv -> sales_next_step & sales_next_step_at
    const leadRows = readTable('leads');
    const p1LeadCsv = leadRows.find((r) => r.name === 'P1 Export Corp');
    assert.ok(p1LeadCsv);
    assert.equal(p1LeadCsv.sales_next_step, 'P1 Send final SOW');
    assert.equal(p1LeadCsv.sales_next_step_at, '2026-12-15T10:00:00.000Z');

    // opportunities.csv -> expected_value, expected_currency, expected_close_date, confidence, close_date_pushes
    const handoffRows = readTable('opportunities');
    const p1HandoffCsv = handoffRows.find((r) => r.project_id === String(p1.id));
    assert.ok(p1HandoffCsv);
    assert.equal(p1HandoffCsv.expected_value, '4200');
    assert.equal(p1HandoffCsv.expected_currency, 'EUR');
    assert.equal(p1HandoffCsv.expected_close_date, '2026-12-29');
    assert.equal(p1HandoffCsv.confidence, 'likely');
    assert.equal(p1HandoffCsv.close_date_pushes, '1');

    // deal_field_history.csv -> real field changes
    const historyRows = readTable('deal_field_history');
    assert.ok(
      historyRows.some(
        (r) =>
          r.project_id === String(p1.id) &&
          r.field === 'sales_next_step' &&
          r.new_value === 'P1 Send final SOW',
      ),
    );
    assert.ok(
      historyRows.some(
        (r) =>
          r.project_id === String(p1.id) &&
          r.field === 'expected_close_date' &&
          r.previous_value === '2026-12-20' &&
          r.new_value === '2026-12-29',
      ),
    );

    // deals.csv -> reason_code & competitor_name
    const dealRows = readTable('deals');
    const p1DealCsv = dealRows.find((r) => r.project_id === String(p1.id));
    assert.ok(p1DealCsv);
    assert.equal(p1DealCsv.reason_code, 'Chose a competitor');
    assert.equal(p1DealCsv.competitor_name, 'P1 Rival Inc');

    // lead_contacts.csv -> buying_role & field_sources_json
    const contactRows = readTable('lead_contacts');
    const p1ContactCsv = contactRows.find((r) => r.project_id === String(p1.id));
    assert.ok(p1ContactCsv);
    assert.equal(p1ContactCsv.buying_role, 'Finance');
    assert.equal(JSON.parse(p1ContactCsv.field_sources_json).buying_role, 'manual');

    // project_revenue_targets.csv -> month, currency, monthly_target
    const targetRows = readTable('project_revenue_targets');
    const p1TargetCsv = targetRows.find((r) => r.project_id === String(p1.id));
    assert.ok(p1TargetCsv);
    assert.equal(p1TargetCsv.month, '2026-12');
    assert.equal(p1TargetCsv.currency, 'EUR');
    assert.equal(p1TargetCsv.monthly_target, '18500');

    // tasks.csv -> lead-linked and standalone tasks with real values
    const taskRows = readTable('tasks');
    assert.ok(
      taskRows.some(
        (r) =>
          r.project_id === String(p1.id) &&
          r.title === 'P1 Follow up CFO' &&
          r.due_at === '2026-12-18T10:00:00.000Z',
      ),
    );
    assert.ok(
      taskRows.some(
        (r) => r.project_id === String(p1.id) && r.title === 'P1 Weekly forecast review' && r.due_at === '',
      ),
    );

    // 2. Delete Project 1 with rows in every new table -> succeeds, zero P1 rows remain, P2 untouched, FK check clean!
    const delRes = await admin('delete', `/projects/${p1.id}`, {
      confirm_name: 'Delete Me Project',
    }).expect(200);
    assert.equal(delRes.body.deleted, true);

    for (const table of [
      'deal_field_history',
      'opportunities',
      'project_revenue_targets',
      'tasks',
      'sales_handoffs',
      'deals',
      'lead_contacts',
      'leads',
    ]) {
      const p1Count = (
        db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE project_id = ?`).get(p1.id) as { n: number }
      ).n;
      const p2Count = (
        db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE project_id = ?`).get(p2.id) as { n: number }
      ).n;
      assert.equal(p1Count, 0, `Expected 0 rows for deleted P1 in ${table}`);
      assert.ok(p2Count > 0, `Expected P2 rows to remain intact in ${table}`);
    }
    assert.deepEqual(db.pragma('foreign_key_check'), []);
  } finally {
    cleanup(dir, db);
  }
});
