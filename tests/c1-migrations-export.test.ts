import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { parse } from 'csv-parse/sync';
import { unzipSync, strFromU8 } from 'fflate';
import request from 'supertest';
import { createApp } from '../server/app';
import { openDatabase, now } from '../server/database';
import { assertExportCoverage, exportAll } from '../server/workspace-export';
import type { Generate } from '../server/ai';
import type { Project } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

const noAi: Generate = async () => {
  throw new Error('This test must not call an AI provider.');
};

test('fresh DB, upgraded legacy DB, opening twice, and workspace export coverage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c1-mig-'));
  const openHandles: Array<{ open: boolean; close(): void }> = [];
  const track = <T extends { open: boolean; close(): void }>(db: T): T => {
    openHandles.push(db);
    return db;
  };
  try {
    // 1. Fresh app/DB opens cleanly and passes export coverage
    const firstApp = createApp({ dataDir: dir, runJobs: false, generate: noAi });
    track(firstApp.db);
    assertExportCoverage(firstApp.db);

    // Check new tables and columns exist
    const supCols = (firstApp.db.prepare("SELECT name FROM pragma_table_info('email_suppressions')").all() as Array<{ name: string }>).map((c) => c.name);
    assert.ok(supCols.includes('source'));
    assert.ok(supCols.includes('incoming_message_id'));

    const callCols = (firstApp.db.prepare("SELECT name FROM pragma_table_info('sales_calls')").all() as Array<{ name: string }>).map((c) => c.name);
    assert.ok(callCols.includes('replaces_call_id'));

    const auditCols = (firstApp.db.prepare("SELECT name FROM pragma_table_info('audit_events')").all() as Array<{ name: string }>).map((c) => c.name);
    assert.ok(auditCols.includes('account_id'));

    assert.ok(firstApp.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='alert_deliveries'").get());
    assert.ok(firstApp.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='auth_events'").get());

    // Export ZIP includes every new column and omits auth_events and alert_deliveries with reasons
    const exported = exportAll(firstApp.db, dir);
    const zip = unzipSync(fs.readFileSync(path.join(dir, 'exports', exported.file_name)));
    const headerOf = (file: string) => (parse(strFromU8(zip[file])) as string[][])[0];
    assert.deepEqual(headerOf('email_suppressions.csv'), [
      'recipient',
      'reason',
      'created_at',
      'source',
      'incoming_message_id',
    ]);
    assert.ok(headerOf('sales_calls.csv').includes('replaces_call_id'));
    assert.ok(headerOf('audit_events.csv').includes('account_id'));
    assert.equal(zip['auth_events.csv'], undefined, 'auth_events must be omitted from workspace export');
    assert.equal(zip['alert_deliveries.csv'], undefined, 'alert_deliveries must be omitted from workspace export');
    const readme = strFromU8(zip['README.txt']);
    assert.match(readme, /auth_events — /);
    assert.match(readme, /alert_deliveries — /);
    firstApp.db.close();

    // 2. Simulate an upgraded pre-W1-B database (old tables without new columns/tables + seeded rows)
    const dbFile = path.join(dir, 'innovista.db');
    const raw = track(new Database(dbFile));
    raw.pragma('foreign_keys = OFF');
    raw.transaction(() => {
      raw.exec('DROP TABLE IF EXISTS alert_deliveries');
      raw.exec('DROP TABLE IF EXISTS auth_events');

      // Rebuild email_suppressions as legacy 3-column table with rows of every legacy kind
      raw.exec('DROP TABLE email_suppressions');
      raw.exec('CREATE TABLE email_suppressions (recipient TEXT PRIMARY KEY, reason TEXT NOT NULL, created_at TEXT NOT NULL)');
      const stamp = now();
      raw.prepare('INSERT INTO email_suppressions VALUES (?,?,?)').run('bounced@old.example', 'Email bounced: permanent 550', stamp);
      raw.prepare('INSERT INTO email_suppressions VALUES (?,?,?)').run('imported@old.example', 'Imported by Manager on 2026-12-01', stamp);
      raw.prepare('INSERT INTO email_suppressions VALUES (?,?,?)').run('link@old.example', 'Recipient requested unsubscribe.', stamp);
      raw.prepare('INSERT INTO email_suppressions VALUES (?,?,?)').run('person@old.example', 'Unsubscribe recorded by the team.', stamp);

      // Rebuild sales_calls without replaces_call_id
      raw.exec('DROP TABLE sales_calls');
      raw.exec(`CREATE TABLE sales_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id),
        lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
        scheduled_at TEXT NOT NULL,
        channel TEXT NOT NULL,
        caller_id INTEGER NOT NULL REFERENCES accounts(id),
        status TEXT NOT NULL DEFAULT 'SCHEDULED',
        result TEXT,
        call_log_id INTEGER,
        created_by_id INTEGER NOT NULL REFERENCES accounts(id),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        closed_at TEXT
      )`);

      // Rebuild audit_events without account_id
      raw.exec('DROP TABLE audit_events');
      raw.exec(`CREATE TABLE audit_events (
        id INTEGER PRIMARY KEY, project_id INTEGER REFERENCES projects(id), actor TEXT NOT NULL,
        action TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL
      )`);
      raw.prepare("INSERT INTO audit_events (project_id, actor, action, detail, created_at) VALUES (NULL, 'Legacy', 'project.created', 'Legacy row', ?)").run(stamp);
    })();
    raw.close();

    // Open upgraded DB: migrations succeed and classify legacy suppressions conservatively
    const upgraded = openDatabase(dir);
    track(upgraded.db);
    assertExportCoverage(upgraded.db);
    assert.deepEqual(upgraded.db.pragma('foreign_key_check'), []);
    const sources = Object.fromEntries(
      (upgraded.db.prepare('SELECT recipient, source FROM email_suppressions').all() as Array<{ recipient: string; source: string }>).map(
        (r) => [r.recipient, r.source],
      ),
    );
    assert.equal(sources['bounced@old.example'], 'bounce');
    assert.equal(sources['imported@old.example'], 'import');
    assert.equal(sources['link@old.example'], 'link');
    assert.equal(sources['person@old.example'], 'person');
    upgraded.db.close();

    // 3. Opening a second time is completely idempotent
    const reopened = openDatabase(dir);
    track(reopened.db);
    assertExportCoverage(reopened.db);
    assert.deepEqual(reopened.db.pragma('foreign_key_check'), []);
    assert.equal(
      (reopened.db.prepare('SELECT COUNT(*) AS n FROM email_suppressions').get() as { n: number }).n,
      4,
    );
    reopened.db.close();
  } finally {
    for (const h of openHandles) {
      if (h.open) h.close();
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('project deletion succeeds cleanly with rows in all new W1-B tables and detaches auto_reply suppressions without deleting them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c1-projdel-'));
  const host = 'projdel.example.com';
  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    runJobs: false,
    generate: noAi,
    clock: () => Date.parse('2026-12-14T05:00:00.000Z'),
  });
  try {
    const agent = request.agent(instance.app);
    const setup = await agent
      .post('/api/auth/setup')
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .send({ name: 'Manager Del', username: 'manager-del', password: 'Disposable-del-password-2026' });
    assert.equal(setup.status, 201, setup.text);
    const csrf = setup.body.csrf_token as string;
    const admin = (method: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) => {
      const c = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? c : c.send(body);
    };

    const project = (await admin('post', '/projects', { name: 'Doomed C1 Project' })).body as Project;
    const salesUser = (
      await admin('post', '/users', {
        name: 'Sales Del',
        username: 'sales-del',
        password: 'Disposable-sales-password-2026',
        role: 'sales',
      })
    ).body;
    await admin('put', `/users/${salesUser.id}/projects`, { project_ids: [project.id] });

    const lead = (
      await admin('post', `/projects/${project.id}/leads`, {
        name: 'Doomed Co',
        contact_email: 'auto-kept@doomed.example.com',
      })
    ).body;
    const stamp = '2026-12-14T05:00:00.000Z';

    // Populate ALL W1-B tables/columns for this project:
    // 1. sales_calls with replaces_call_id chain
    const call1 = Number(
      instance.db
        .prepare(
          `INSERT INTO sales_calls (project_id, lead_id, scheduled_at, channel, caller_id, status, created_by_id, created_by, created_at)
           VALUES (?, ?, '2026-12-15T06:00:00.000Z', 'PHONE', ?, 'MOVED', 1, 'Manager Del', ?)`,
        )
        .run(project.id, lead.id, salesUser.id, stamp).lastInsertRowid,
    );
    instance.db
      .prepare(
        `INSERT INTO sales_calls (project_id, lead_id, scheduled_at, channel, caller_id, status, created_by_id, created_by, created_at, replaces_call_id)
         VALUES (?, ?, '2026-12-16T06:00:00.000Z', 'VIDEO', ?, 'SCHEDULED', 1, 'Manager Del', ?, ?)`,
      )
      .run(project.id, lead.id, salesUser.id, stamp, call1);

    // 2. alert_deliveries + project_alert_webhooks
    await admin('put', `/projects/${project.id}/alerts`, { bell_deal_won: true });
    instance.db
      .prepare(
        `INSERT INTO alert_deliveries (project_id, event, object_key, recipient_key, bell_status, bell_sent_at, webhook_status, updated_at)
         VALUES (?, 'deal_won', 'deal:1:WON', 'account:1', 'SENT', ?, 'SKIPPED', ?)`,
      )
      .run(project.id, stamp, stamp);

    // 3. incoming_messages + email_suppressions referencing that incoming_message_id (source='auto_reply')
    const msgId = Number(
      instance.db
        .prepare(
          `INSERT INTO incoming_messages
            (mailbox_project_id, account_key, uid_validity, uid, internet_message_id, references_json, from_email, from_name, to_email, subject, body, received_at, attachment_count, notice, project_id, lead_id, created_at)
           VALUES (?, 'ak', 'uv', 1, '<m1@doomed.example>', '[]', 'auto-kept@doomed.example.com', 'Alex', 'box@example.com', 'Re: hi', 'Unsubscribe', ?, 0, '', ?, ?, ?)`,
        )
        .run(project.id, stamp, project.id, lead.id, stamp).lastInsertRowid,
    );
    instance.db
      .prepare(
        "INSERT INTO email_suppressions (recipient, reason, created_at, source, incoming_message_id) VALUES (?, 'Auto unsub', ?, 'auto_reply', ?)",
      )
      .run('auto-kept@doomed.example.com', stamp, msgId);

    // 4. auth_events (workspace-level)
    instance.db
      .prepare("INSERT INTO auth_events (event, account_id, username_typed, ip_hash, created_at) VALUES ('sign_in', 1, 'manager-del', 'aaaaaaaaaaaaaaaa', ?)")
      .run(stamp);

    // Delete the project
    const del = await admin('delete', `/projects/${project.id}`, { confirm_name: 'Doomed C1 Project' });
    assert.equal(del.status, 200, del.text);
    assert.equal(del.body.deleted, true);

    // Project-scoped new tables are completely cleaned
    assert.equal(
      (instance.db.prepare('SELECT COUNT(*) AS n FROM alert_deliveries WHERE project_id=?').get(project.id) as { n: number }).n,
      0,
    );
    assert.equal(
      (instance.db.prepare('SELECT COUNT(*) AS n FROM sales_calls WHERE project_id=?').get(project.id) as { n: number }).n,
      0,
    );

    // Workspace-wide suppression SURVIVED with incoming_message_id cleared to NULL
    const keptSup = instance.db
      .prepare('SELECT recipient, source, incoming_message_id FROM email_suppressions WHERE recipient=?')
      .get('auto-kept@doomed.example.com') as
      | { recipient: string; source: string; incoming_message_id: number | null }
      | undefined;
    assert.ok(keptSup, 'workspace-wide suppression must survive project deletion');
    assert.equal(keptSup.source, 'auto_reply');
    assert.equal(keptSup.incoming_message_id, null, 'incoming_message_id must be detached (NULL)');

    // auth_events survived
    assert.ok(
      (instance.db.prepare('SELECT COUNT(*) AS n FROM auth_events').get() as { n: number }).n >= 1,
    );

    // Foreign key check clean
    assert.deepEqual(instance.db.pragma('foreign_key_check'), []);
  } finally {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
