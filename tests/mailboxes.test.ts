import { readyForMail, approveSteps } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { openDatabase } from '../server/database';
import {
  migrateToMailboxes,
  planMailboxesMigration,
} from '../server/mailbox-schema';
import { pickMailbox } from '../server/mailbox-pick';
import type { Send, SmtpConfig } from '../server/email';
import type { InboxCursor, ReadInbox, ReceivedMail } from '../server/imap';
import type { Brand } from '../shared/brands';
import type { MailboxPublic } from '../shared/mailbox';
import type { Lead, Project } from '../shared/types';

function tempDir(prefix = 'innovista-mailboxes-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function disposeDir(dir: string) {
  assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
  fs.rmSync(dir, { recursive: true, force: true });
}

type Batch = Awaited<ReturnType<ReadInbox>>;
const emptyBatch: Batch = { uid_validity: '1', last_uid: 0, messages: [] };

const makeReply = (
  uid: number,
  reference = '',
  extra: Partial<ReceivedMail> = {},
): ReceivedMail => ({
  uid,
  message_id: `<mb-reply-${uid}@customer.example>`,
  references: reference ? [reference] : [],
  from_email: 'buyer@customer.example',
  from_name: 'Buyer',
  to_email: 'box@sender.example',
  subject: 'Re: Hello',
  body: 'Thanks, happy to talk next week.',
  received_at: new Date().toISOString(),
  attachment_count: 0,
  notice: '',
  ...extra,
});

function qualifyLeadDirect(db: ReturnType<typeof openDatabase>['db'], projectId: number, leadId: number) {
  db.prepare(
    `INSERT INTO lead_status_events
      (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
     VALUES (?,?,'NEW','QUALIFIED',1,'Admin QA',?,'person','')`,
  ).run(projectId, leadId, new Date().toISOString());
}

async function createFixture(options?: {
  clock?: () => number;
  readInbox?: ReadInbox;
  sendMail?: Send;
}) {
  const dir = tempDir();
  const batches = new Map<string, Batch>();
  const polls: Array<{ username: string; folder: string; cursor: InboxCursor | null }> = [];
  const sentMessages: Parameters<Send>[1][] = [];
  const sentConfigs: SmtpConfig[] = [];
  const instance = createApp({
    clock: options?.clock,
    dataDir: dir,
    origin: 'https://mail.example.com',
    readInbox:
      options?.readInbox ||
      (async (config, cursor) => {
        polls.push({ username: config.username, folder: config.folder, cursor });
        return batches.get(config.username) || emptyBatch;
      }),
    sendMail:
      options?.sendMail ||
      (async (config, message) => {
        message.beforeSend?.();
        sentConfigs.push(config);
        sentMessages.push(message);
      }),
  });

  async function loginAs(username: string, password: string) {
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', 'mail.example.com')
      .set('X-Requested-With', 'Innovista')
      .send({ username, password });
    assert.equal(login.status, 200, login.text);
    const csrf = login.body.csrf_token as string;
    const call = (
      method: 'get' | 'post' | 'put' | 'patch' | 'delete',
      url: string,
      body?: object,
    ) => {
      const r = agent[method]('/api' + url)
        .set('Host', 'mail.example.com')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };
    return { id: login.body.user.id as number, call };
  }

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', 'mail.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Manager QA',
      username: 'manager-qa',
      password: 'Disposable-manager-QA-2026',
    });
  assert.equal(setup.status, 201, setup.text);
  const adminCsrf = setup.body.csrf_token as string;
  const adminId = setup.body.user.id as number;
  const admin = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    url: string,
    body?: object,
  ) => {
    const r = adminAgent[method]('/api' + url)
      .set('Host', 'mail.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', adminCsrf);
    return body === undefined ? r : r.send(body);
  };

  async function createUser(
    name: string,
    username: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[] = [],
  ) {
    const password = 'Disposable-' + username + '-2026!';
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    if (projectIds.length) {
      const assign = await admin('put', `/users/${created.body.id}/projects`, {
        project_ids: projectIds,
      });
      assert.equal(assign.status, 200, assign.text);
    }
    return loginAs(username, password);
  }

  const projRes = await admin('post', '/projects', { name: 'Alpha Project' });
  assert.equal(projRes.status, 201, projRes.text);
  const project = projRes.body as Project;
  const brands = (await admin('get', '/brands')).body as Brand[];
  assert.ok(brands.length >= 2, 'Expected two seeded brands');

  async function addLead(
    projectId: number,
    name: string,
    contactEmail: string,
    qualified = true,
  ) {
    const res = await admin('post', `/projects/${projectId}/leads`, {
      name,
      contact_email: contactEmail,
    });
    assert.equal(res.status, 201, res.text);
    const lead = res.body as Lead;
    if (qualified) qualifyLeadDirect(instance.db, projectId, lead.id);
    if (qualified) readyForMail(instance.db, projectId, lead.id);
    return lead;
  }

  async function addMailbox(
    projectId: number,
    overrides: Partial<{
      brand_id: number;
      owner_id: number | null;
      active: boolean;
      host: string;
      port: number;
      secure: boolean;
      username: string;
      password: string;
      from_name: string;
      from_email: string;
      reply_to: string;
      copy_to: string;
      signature: string;
    }> = {},
  ) {
    const res = await admin('post', `/projects/${projectId}/mailboxes`, {
      brand_id: brands[0].id,
      owner_id: null,
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: overrides.from_email || 'desk@sender.example',
      password: 'fixture-smtp-secret-value',
      from_name: 'Desk Team',
      from_email: 'desk@sender.example',
      copy_to: 'copy@sender.example',
      signature: 'Desk Team\nOffice 12, Dubai Media City, Dubai',
      ...overrides,
    });
    return res;
  }

  return {
    ...instance,
    dir,
    adminId,
    admin,
    createUser,
    project,
    brands,
    addLead,
    addMailbox,
    batches,
    polls,
    sentMessages,
    sentConfigs,
    dispose() {
      instance.db.close();
      disposeDir(dir);
    },
  };
}

test('1. migration: two projects (one configured, one blank) gains one mailbox, default brand, byte-identical ciphertext, snapshot, idempotent', () => {
  const dir = tempDir('innovista-mb-mig1-');
  const { db, secrets } = openDatabase(dir);
  try {
    const stamp = '2026-11-01T10:00:00.000Z';
    const p1 = Number(
      db
        .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
        .run('Configured Project', stamp, stamp).lastInsertRowid,
    );
    const p2 = Number(
      db
        .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
        .run('Blank Project', stamp, stamp).lastInsertRowid,
    );
    const firstBrandId = (
      db
        .prepare('SELECT id FROM brands WHERE archived_at IS NULL ORDER BY sort_order, id LIMIT 1')
        .get() as { id: number }
    ).id;

    // Simulate pre-2.1 state: remove mailboxes_v1 and seed project_mailboxes.
    db.prepare("DELETE FROM meta WHERE key='mailboxes_v1'").run();
    db.prepare('DELETE FROM mailboxes').run();
    db.prepare('DELETE FROM project_mailboxes').run();

    const smtpCipher = secrets.encrypt('fixture-mig-smtp-pw');
    const imapCipher = secrets.encrypt('fixture-mig-imap-pw');
    db.prepare(
      `INSERT INTO project_mailboxes
        (project_id,smtp_host,smtp_port,smtp_secure,smtp_username,smtp_password,
         from_name,from_email,reply_to,copy_to,signature,booking_link,outreach_proof,
         imap_host,imap_username,imap_password,imap_folder,imap_enabled,imap_enabled_by,
         revision,last_sync,last_error)
       VALUES (?,'8.8.8.8',465,1,'sender@p1.example',?,
         'Project One','sender@p1.example','reply@p1.example','copy@p1.example','Sig\nOffice 1, Dubai',
         'https://cal.example.com/p1','Proof line',
         '8.8.8.8','inbox@p1.example',?,'INBOX',1,1,3,?,'')`,
    ).run(p1, smtpCipher, imapCipher, stamp);
    // Blank project row (no smtp_host, no from_email, no imap_host).
    db.prepare('INSERT INTO project_mailboxes (project_id) VALUES (?)').run(p2);

    const pmBefore = db
      .prepare('SELECT * FROM project_mailboxes ORDER BY project_id')
      .all();

    const result = migrateToMailboxes(db, dir);
    assert.equal(result.projects, 1);
    assert.equal(result.mailboxes, 1);

    const rows = db.prepare('SELECT * FROM mailboxes ORDER BY id').all() as Array<
      Record<string, unknown>
    >;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].project_id, p1);
    assert.equal(rows[0].brand_id, firstBrandId);
    assert.equal(rows[0].owner_id, null);
    assert.equal(rows[0].active, 1);
    assert.equal(rows[0].smtp_password, smtpCipher);
    assert.equal(rows[0].imap_password, imapCipher);
    assert.equal(rows[0].imap_enabled, 1);
    assert.equal(rows[0].imap_enabled_by, 1);
    assert.equal(rows[0].revision, 3);
    assert.equal(rows[0].from_email, 'sender@p1.example');
    assert.equal(rows[0].copy_to, 'copy@p1.example');

    // project_mailboxes rows stay completely untouched.
    const pmAfter = db
      .prepare('SELECT * FROM project_mailboxes ORDER BY project_id')
      .all();
    assert.deepEqual(pmAfter, pmBefore);

    // Safety snapshot was written before applying.
    const backupsDir = path.join(dir, 'backups');
    assert.ok(fs.existsSync(backupsDir), 'Expected backups directory to exist');
    const snaps = fs
      .readdirSync(backupsDir)
      .filter((name) => name.startsWith('before-mailboxes-migration-') && name.endsWith('.db'));
    assert.equal(snaps.length, 1);

    // Meta guard written; running twice adds nothing.
    assert.ok(db.prepare("SELECT 1 FROM meta WHERE key='mailboxes_v1'").get());
    const second = migrateToMailboxes(db, dir);
    assert.equal(second.mailboxes, 0);
    assert.equal(
      (db.prepare('SELECT COUNT(*) n FROM mailboxes').get() as { n: number }).n,
      1,
    );
  } finally {
    db.close();
    disposeDir(dir);
  }
});

test('2. migration stamps: email_messages, email_deliveries, incoming_messages and cursors follow; counts equal dry-run print', () => {
  const dir = tempDir('innovista-mb-mig2-');
  const { db, secrets } = openDatabase(dir);
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  try {
    const stamp = '2026-11-02T10:00:00.000Z';
    const p1 = Number(
      db
        .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
        .run('First Project', stamp, stamp).lastInsertRowid,
    );
    const p2 = Number(
      db
        .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
        .run('Second Project', stamp, stamp).lastInsertRowid,
    );

    db.prepare("DELETE FROM meta WHERE key='mailboxes_v1'").run();
    db.prepare('DELETE FROM mailboxes').run();
    db.prepare('DELETE FROM project_mailboxes').run();
    db.prepare('DELETE FROM project_mailbox_cursors').run();

    const secret = secrets.encrypt('fixture-pw');
    db.prepare(
      `INSERT INTO project_mailboxes (project_id,smtp_host,smtp_password,from_email,imap_host,imap_enabled)
       VALUES (?,'8.8.8.8',?,'a@p1.example','8.8.8.8',1)`,
    ).run(p1, secret);
    db.prepare(
      `INSERT INTO project_mailboxes (project_id,smtp_host,smtp_password,from_email)
       VALUES (?,'9.9.9.9',?,'b@p2.example')`,
    ).run(p2, secret);
    db.prepare(
      "INSERT INTO project_mailbox_cursors (project_id,uid_validity,last_uid) VALUES (?,'42',999)",
    ).run(p1);

    const lead1 = Number(
      db
        .prepare(
          'INSERT INTO leads (project_id,name,name_key,created_at,updated_at) VALUES (?,?,?,?,?)',
        )
        .run(p1, 'Lead One', 'leadone', stamp, stamp).lastInsertRowid,
    );
    const lead2 = Number(
      db
        .prepare(
          'INSERT INTO leads (project_id,name,name_key,created_at,updated_at) VALUES (?,?,?,?,?)',
        )
        .run(p2, 'Lead Two', 'leadtwo', stamp, stamp).lastInsertRowid,
    );

    const msg1 = Number(
      db
        .prepare(
          `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,created_by,created_at,from_email)
           VALUES (?,?,'c1@ex.com','S1','Body','SENT','QA',?,'a@p1.example')`,
        )
        .run(p1, lead1, stamp).lastInsertRowid,
    );
    const msg2 = Number(
      db
        .prepare(
          `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,created_by,created_at,from_email)
           VALUES (?,?,'c2@ex.com','S2','Body','SENT','QA',?,'b@p2.example')`,
        )
        .run(p2, lead2, stamp).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO email_deliveries (delivery_key,project_id,lead_id,recipient,status,message_id,started_at)
       VALUES ('k1',?,?,'c1@ex.com','SENT',?,1000),('k2',?,?,'c2@ex.com','SENT',?,2000)`,
    ).run(p1, lead1, msg1, p2, lead2, msg2);
    db.prepare(
      `INSERT INTO incoming_messages
        (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,
         from_email,from_name,to_email,subject,body,received_at,created_at)
       VALUES (?,'k','42',1,'<m1@ex.com>','[]','c1@ex.com','C1','a@p1.example','Re','Hi',?,?)`,
    ).run(p1, stamp, stamp);

    const plan = planMailboxesMigration(db);
    assert.deepEqual(plan, {
      projects: 2,
      mailboxes: 2,
      cursors: 1,
      incoming_messages: 1,
      email_messages: 2,
      email_deliveries: 2,
    });

    const applied = migrateToMailboxes(db, dir);
    assert.deepEqual(applied, plan);

    const printed = logs.join('\n');
    assert.match(printed, /projects=2/);
    assert.match(printed, /mailboxes=2/);
    assert.match(printed, /cursors=1/);
    assert.match(printed, /incoming_messages=1/);
    assert.match(printed, /email_messages=2/);
    assert.match(printed, /email_deliveries=2/);

    const m1 = (
      db.prepare('SELECT id FROM mailboxes WHERE project_id=?').get(p1) as { id: number }
    ).id;
    const m2 = (
      db.prepare('SELECT id FROM mailboxes WHERE project_id=?').get(p2) as { id: number }
    ).id;
    assert.equal(
      (db.prepare('SELECT mailbox_id FROM email_messages WHERE id=?').get(msg1) as { mailbox_id: number }).mailbox_id,
      m1,
    );
    assert.equal(
      (db.prepare('SELECT mailbox_id FROM email_messages WHERE id=?').get(msg2) as { mailbox_id: number }).mailbox_id,
      m2,
    );
    assert.equal(
      (db.prepare("SELECT mailbox_id FROM email_deliveries WHERE delivery_key='k1'").get() as { mailbox_id: number }).mailbox_id,
      m1,
    );
    assert.equal(
      (db.prepare("SELECT mailbox_id FROM email_deliveries WHERE delivery_key='k2'").get() as { mailbox_id: number }).mailbox_id,
      m2,
    );
    assert.equal(
      (db.prepare('SELECT mailbox_id FROM incoming_messages LIMIT 1').get() as { mailbox_id: number }).mailbox_id,
      m1,
    );
    assert.deepEqual(
      db.prepare('SELECT mailbox_id,project_id,uid_validity,last_uid FROM mailbox_imap_cursors').all(),
      [{ mailbox_id: m1, project_id: p1, uid_validity: '42', last_uid: 999 }],
    );
  } finally {
    console.log = origLog;
    db.close();
    disposeDir(dir);
  }
});

test('3. a failing migration leaves no mailboxes_v1 key and boot throws', () => {
  const dir = tempDir('innovista-mb-mig3-');
  const first = openDatabase(dir);
  try {
    const stamp = new Date().toISOString();
    const p1 = Number(first.db
      .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
      .run('Migration rollback', stamp, stamp).lastInsertRowid);
    first.db.prepare("DELETE FROM meta WHERE key='mailboxes_v1'").run();
    first.db.prepare('DELETE FROM mailboxes').run();
    first.db
      .prepare(
        "INSERT OR REPLACE INTO project_mailboxes (project_id,smtp_host,from_email) VALUES (?,'8.8.8.8','a@p1.example')",
      )
      .run(p1);
    first.db.exec(`
      CREATE TRIGGER fail_mailbox_migration BEFORE INSERT ON mailboxes
      BEGIN
        SELECT RAISE(ABORT, 'forced migration failure');
      END;
    `);
  } finally {
    first.db.close();
  }

  try {
    assert.throws(() => openDatabase(dir), /forced migration failure/);

    // Verify with direct read-only inspection that mailboxes_v1 was NOT written and 0 rows were inserted.
    const Database = first.db.constructor as typeof import('better-sqlite3');
    const check = new Database(path.join(dir, 'innovista.db'), { readonly: true });
    try {
      assert.equal(check.prepare("SELECT 1 FROM meta WHERE key='mailboxes_v1'").get(), undefined);
      assert.equal(
        (check.prepare('SELECT COUNT(*) n FROM mailboxes').get() as { n: number }).n,
        0,
      );
    } finally {
      check.close();
    }
  } finally {
    disposeDir(dir);
  }
});

test('4. GET /mailboxes: researcher 403, unassigned/foreign project 404, Sales 403, no passwords or ciphertext in JSON', async () => {
  const f = await createFixture();
  try {
    const smtpPass = 'super-secret-smtp-password-999';
    const imapPass = 'super-secret-imap-password-888';
    const created = await f.addMailbox(f.project.id, {
      from_email: 'secret-check@sender.example',
      password: smtpPass,
    });
    assert.equal(created.status, 201, created.text);
    const mbId = (created.body as MailboxPublic).id;
    const inc = await f.admin('put', `/projects/${f.project.id}/mailboxes/${mbId}/incoming`, {
      revision: 0,
      host: '8.8.8.8',
      username: 'secret-check@sender.example',
      password: imapPass,
      folder: 'INBOX',
      enabled: true,
    });
    assert.equal(inc.status, 200, inc.text);

    const storedRow = f.db
      .prepare('SELECT smtp_password, imap_password FROM mailboxes WHERE id=?')
      .get(mbId) as { smtp_password: string; imap_password: string };
    assert.ok(storedRow.smtp_password.startsWith('enc:v1:'));
    assert.ok(storedRow.imap_password.startsWith('enc:v1:'));

    const memberBda = await f.createUser('Member BDA', 'member-bda', 'researcher', [f.project.id]);
    const outsideBda = await f.createUser('Outside BDA', 'outside-bda', 'researcher', []);
    const salesUser = await f.createUser('Sales Rep', 'sales-rep', 'sales', [f.project.id]);

    // Assigned researcher -> 403 on project mailboxes and workspace mailboxes
    assert.equal((await memberBda.call('get', `/projects/${f.project.id}/mailboxes`)).status, 403);
    assert.equal((await memberBda.call('get', '/mailboxes')).status, 403);
    // Unassigned researcher -> 404 before role check on project mailboxes
    assert.equal((await outsideBda.call('get', `/projects/${f.project.id}/mailboxes`)).status, 404);
    // Sales -> 403 via salesGuard and adminOnly
    assert.equal((await salesUser.call('get', `/projects/${f.project.id}/mailboxes`)).status, 403);
    assert.equal((await salesUser.call('get', '/mailboxes')).status, 403);
    // Admin on nonexistent project -> 404
    assert.equal((await f.admin('get', '/projects/999999/mailboxes')).status, 404);

    // Admin reads both project list and workspace list: never contains password or ciphertext.
    const projList = await f.admin('get', `/projects/${f.project.id}/mailboxes`);
    assert.equal(projList.status, 200, projList.text);
    const wsList = await f.admin('get', '/mailboxes');
    assert.equal(wsList.status, 200, wsList.text);
    assert.ok(
      (wsList.body.items as MailboxPublic[]).some(
        (m) => m.id === mbId && m.project_name === f.project.name,
      ),
    );

    for (const payload of [projList.text, wsList.text, created.text, inc.text]) {
      assert.ok(!payload.includes(smtpPass), 'SMTP password leaked');
      assert.ok(!payload.includes(imapPass), 'IMAP password leaked');
      assert.ok(!payload.includes(storedRow.smtp_password), 'SMTP ciphertext leaked');
      assert.ok(!payload.includes(storedRow.imap_password), 'IMAP ciphertext leaked');
      assert.ok(!payload.includes('enc:v1:'), 'Encryption envelope leaked');
    }
  } finally {
    f.dispose();
  }
});

test('5. POST /mailboxes duplicate address 409, private host 400, unknown brand/non-member owner 404, DELETE guard', async () => {
  const f = await createFixture();
  try {
    const first = await f.addMailbox(f.project.id, { from_email: 'Dup@Sender.Example' });
    assert.equal(first.status, 201, first.text);
    const mbId = (first.body as MailboxPublic).id;

    // Duplicate sender address (case-insensitive) -> 409
    const dup = await f.addMailbox(f.project.id, { from_email: 'dup@sender.example' });
    assert.equal(dup.status, 409, dup.text);

    // Private hosts and relay port 25 -> 400
    for (const host of ['127.0.0.1', 'localhost', '10.0.0.1', 'mail.internal']) {
      const bad = await f.addMailbox(f.project.id, {
        host,
        from_email: `priv-${host.replace(/\./g, '')}@sender.example`,
      });
      assert.equal(bad.status, 400, `Expected 400 for host ${host}`);
    }
    const badPort = await f.addMailbox(f.project.id, {
      port: 25,
      from_email: 'relay@sender.example',
    });
    assert.equal(badPort.status, 400, badPort.text);

    // Unknown brand_id -> 404
    const badBrand = await f.addMailbox(f.project.id, {
      brand_id: 999999,
      from_email: 'nobrand@sender.example',
    });
    assert.equal(badBrand.status, 404, badBrand.text);

    // Owner not a member of the project -> 404
    const outsider = await f.createUser('Outsider', 'outsider-bda', 'researcher', []);
    const badOwner = await f.addMailbox(f.project.id, {
      owner_id: outsider.id,
      from_email: 'badowner@sender.example',
    });
    assert.equal(badOwner.status, 404, badOwner.text);

    // DELETE unused mailbox -> 200
    const unused = await f.addMailbox(f.project.id, { from_email: 'unused@sender.example' });
    assert.equal(unused.status, 201, unused.text);
    const delUnused = await f.admin(
      'delete',
      `/projects/${f.project.id}/mailboxes/${(unused.body as MailboxPublic).id}`,
    );
    assert.equal(delUnused.status, 200, delUnused.text);

    // Send a message from mbId, then DELETE must answer 409
    const lead = await f.addLead(f.project.id, 'History Co', 'ceo@history.example');
    const sent = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'ceo@history.example',
      subject: 'Hello History Co',
      body: 'Hello, would a short call about your setup make sense?',
    });
    assert.equal(sent.status, 201, sent.text);
    const delUsed = await f.admin('delete', `/projects/${f.project.id}/mailboxes/${mbId}`);
    assert.equal(delUsed.status, 409, delUsed.text);
    assert.equal(delUsed.body.error, 'Switch it off instead; its history stays.');
  } finally {
    f.dispose();
  }
});

test('6. PUT /mailboxes/:id stale revision 409, host change without password 400, project defaults route', async () => {
  const f = await createFixture();
  try {
    const created = await f.addMailbox(f.project.id, { from_email: 'edit@sender.example' });
    assert.equal(created.status, 201, created.text);
    const mb = created.body as MailboxPublic;
    assert.equal(mb.revision, 0);

    // Changing host without a new password -> 400
    const hostNoPass = await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}`, {
      revision: 0,
      host: '9.9.9.9',
    });
    assert.equal(hostNoPass.status, 400, hostNoPass.text);
    assert.equal(hostNoPass.body.error, 'Enter a new password when changing the host or account.');

    // Valid update bumps revision to 1
    const updated = await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}`, {
      revision: 0,
      from_name: 'Renamed Desk',
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.body.revision, 1);
    assert.equal(updated.body.from_name, 'Renamed Desk');

    // Stale revision 0 -> 409
    const stale = await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}`, {
      revision: 0,
      from_name: 'Stale Name',
    });
    assert.equal(stale.status, 409, stale.text);

    // Project-level booking link & proof
    const badBooking = await f.admin('put', `/projects/${f.project.id}/mailbox/project`, {
      booking_link: 'http://insecure.example.com/book',
      outreach_proof: '',
    });
    assert.equal(badBooking.status, 400, badBooking.text);

    const goodProject = await f.admin('put', `/projects/${f.project.id}/mailbox/project`, {
      booking_link: 'https://cal.example.com/team/intro',
      outreach_proof: 'Dubai clinic: bookings up 40% in 8 weeks.',
    });
    assert.equal(goodProject.status, 200, goodProject.text);
    assert.equal(goodProject.body.booking_link, 'https://cal.example.com/team/intro');
    assert.equal(goodProject.body.outreach_proof, 'Dubai clinic: bookings up 40% in 8 weeks.');
  } finally {
    f.dispose();
  }
});

test('7. pickMailbox: own > shared > other (admin only), pinned exact or 409, no cross-brand fallback', async () => {
  const f = await createFixture();
  try {
    const bda1 = await f.createUser('BDA One', 'bda-one', 'researcher', [f.project.id]);
    const bda2 = await f.createUser('BDA Two', 'bda-two', 'researcher', [f.project.id]);
    const [brand1, brand2] = f.brands;

    // Create mailboxes for brand1: bda2's personal (#1), shared (#2), bda1's personal (#3)
    const mbOther = (
      await f.addMailbox(f.project.id, {
        brand_id: brand1.id,
        owner_id: bda2.id,
        from_email: 'bda2@brand1.example',
      })
    ).body as MailboxPublic;
    const mbShared = (
      await f.addMailbox(f.project.id, {
        brand_id: brand1.id,
        owner_id: null,
        from_email: 'shared@brand1.example',
      })
    ).body as MailboxPublic;
    const mbOwn = (
      await f.addMailbox(f.project.id, {
        brand_id: brand1.id,
        owner_id: bda1.id,
        from_email: 'bda1@brand1.example',
      })
    ).body as MailboxPublic;

    // Own mailbox of brand1 beats shared (even though shared has lower id)
    const pickOwn = pickMailbox(f.db, f.secrets, {
      projectId: f.project.id,
      brandId: brand1.id,
      accountId: bda1.id,
      accountRole: 'researcher',
      kind: 'outreach',
      nowMs: Date.now(),
    });
    assert.equal(pickOwn.mailbox_id, mbOwn.id);

    // Switch off bda1's own mailbox -> falls back to shared
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project.id}/mailboxes/${mbOwn.id}`, {
          revision: 0,
          active: false,
        })
      ).status,
      200,
    );
    const pickShared = pickMailbox(f.db, f.secrets, {
      projectId: f.project.id,
      brandId: brand1.id,
      accountId: bda1.id,
      accountRole: 'researcher',
      kind: 'outreach',
      nowMs: Date.now(),
    });
    assert.equal(pickShared.mailbox_id, mbShared.id);

    // Switch off shared too -> only bda2's mailbox remains
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project.id}/mailboxes/${mbShared.id}`, {
          revision: 0,
          active: false,
        })
      ).status,
      200,
    );
    // bda1 (researcher) CANNOT use bda2's personal mailbox -> 409
    assert.throws(
      () =>
        pickMailbox(f.db, f.secrets, {
          projectId: f.project.id,
          brandId: brand1.id,
          accountId: bda1.id,
          accountRole: 'researcher',
          kind: 'outreach',
          nowMs: Date.now(),
        }),
      (err: { status?: number; message?: string }) =>
        err.status === 409 && /No mailbox for .* is ready to send/.test(err.message || ''),
    );
    // Admin CAN fall back to another person's mailbox
    const pickAdminOther = pickMailbox(f.db, f.secrets, {
      projectId: f.project.id,
      brandId: brand1.id,
      accountId: f.adminId,
      accountRole: 'admin',
      kind: 'outreach',
      nowMs: Date.now(),
    });
    assert.equal(pickAdminOther.mailbox_id, mbOther.id);

    // Pinned mailbox: exact match works when active, 409 when inactive (never silently swaps)
    const pickPinned = pickMailbox(f.db, f.secrets, {
      projectId: f.project.id,
      brandId: brand1.id,
      accountId: bda1.id,
      accountRole: 'researcher',
      kind: 'reply',
      pinnedMailboxId: mbOther.id,
      nowMs: Date.now(),
    });
    assert.equal(pickPinned.mailbox_id, mbOther.id);

    assert.throws(
      () =>
        pickMailbox(f.db, f.secrets, {
          projectId: f.project.id,
          brandId: brand1.id,
          accountId: f.adminId,
          accountRole: 'admin',
          kind: 'reply',
          pinnedMailboxId: mbOwn.id, // switched off
          nowMs: Date.now(),
        }),
      (err: { status?: number }) => err.status === 409,
    );

    // No cross-brand fallback: brand2 has NO mailbox even though brand1 has mbOther ready -> 409
    assert.throws(
      () =>
        pickMailbox(f.db, f.secrets, {
          projectId: f.project.id,
          brandId: brand2.id,
          accountId: f.adminId,
          accountRole: 'admin',
          kind: 'outreach',
          nowMs: Date.now(),
        }),
      (err: { status?: number; message?: string }) =>
        err.status === 409 && err.message === `There is no mailbox for ${brand2.name} yet.`,
    );
  } finally {
    f.dispose();
  }
});

test('8. mailbox with imap_enabled=1 and imap_last_error is not picked, and funnel worker pauses when project has no other usable mailbox', async () => {
  const failingAccounts = new Set(['failing-imap@sender.example']);
  const f = await createFixture({
    readInbox: async (config) => {
      if (failingAccounts.has(config.username)) throw new Error('provider outage');
      return emptyBatch;
    },
  });
  try {
    const mbRes = await f.addMailbox(f.project.id, {
      from_email: 'failing-imap@sender.example',
      copy_to: 'copy@sender.example',
    });
    assert.equal(mbRes.status, 201, mbRes.text);
    const mb = mbRes.body as MailboxPublic;

    // Enable IMAP and trigger failing sync -> sets imap_last_error
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}/incoming`, {
          revision: 0,
          host: '8.8.8.8',
          username: 'failing-imap@sender.example',
          password: 'fixture-imap-password',
          folder: 'INBOX',
          enabled: true,
        })
      ).status,
      200,
    );

    // Create published training & qualified lead & active funnel before failure
    const stamp = new Date().toISOString();
    f.db
      .prepare(
        "UPDATE projects SET active_version=1, trained_revision=revision WHERE id=?",
      )
      .run(f.project.id);
    f.db
      .prepare(
        "INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,1,'{}',?,'QA')",
      )
      .run(f.project.id, stamp);
    const lead = await f.addLead(f.project.id, 'Paused Co', 'ops@paused.example', true);
    const runId = Number(
      f.db
        .prepare(
          `INSERT INTO qualification_runs
            (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by)
           VALUES (?,?,1,1,'{}','[]','test','test',?,'QA')`,
        )
        .run(f.project.id, lead.id, stamp).lastInsertRowid,
    );
    f.db
      .prepare(
        "UPDATE leads SET status='QUALIFIED', score=85, latest_run_id=?, training_version=1, qualified_revision=revision WHERE id=?",
      )
      .run(runId, lead.id);
    const funnelRes = await f.admin('post', `/projects/${f.project.id}/funnels`, {
      name: 'Pause Test',
      audience: 'Qualified',
      steps: [
        {
          delay_days: 0,
          subject: 'Hello {{company}}',
          body: 'Hello team at {{company}}, would a short call make sense?',
        },
      ],
    });
    assert.equal(funnelRes.status, 201, funnelRes.text);
    const funnelId = funnelRes.body.id as number;
    assert.equal(
      (
        await f.admin('post', `/projects/${f.project.id}/funnels/${funnelId}/enrollments`, {
          lead_ids: [lead.id],
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await f.admin('patch', `/projects/${f.project.id}/funnels/${funnelId}`, {
          status: 'ACTIVE',
          revision: 1,
        })
      ).status,
      200,
    );

    await approveSteps(f.db, f.admin);
    // Trigger IMAP failure on the only mailbox
    const syncFail = await f.admin('post', `/projects/${f.project.id}/mailboxes/${mb.id}/sync`);
    assert.equal(syncFail.status, 502, syncFail.text);

    // pickMailbox refuses to pick the errored mailbox
    assert.throws(
      () =>
        pickMailbox(f.db, f.secrets, {
          projectId: f.project.id,
          brandId: f.brands[0].id,
          accountId: f.adminId,
          accountRole: 'admin',
          kind: 'outreach',
          nowMs: Date.now(),
        }),
      (err: { status?: number }) => err.status === 409,
    );

    // Funnel worker sends nothing while the only mailbox is in error
    const future = Date.now() + 10 * 86_400_000;
    await f.funnels.tick(future);
    assert.equal(f.sentMessages.length, 0);
    const enrollRow = f.db
      .prepare('SELECT status FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
      .get(f.project.id, lead.id) as { status: string };
    assert.equal(enrollRow.status, 'QUEUED');

    // Clear failure, re-sync -> funnel worker resumes and delivers
    failingAccounts.clear();
    assert.equal(
      (await f.admin('post', `/projects/${f.project.id}/mailboxes/${mb.id}/sync`)).status,
      200,
    );
    await f.funnels.tick(future);
    assert.equal(f.sentMessages.length, 1);
    assert.equal(f.sentConfigs[0].mailbox_id, mb.id);
  } finally {
    f.dispose();
  }
});

test('9. outreach.send sets leads.brand_id once at first send, stamps mailbox_id/sent_by_account_id/kind, and never overwrites brand_id', async () => {
  let time = Date.now();
  const f = await createFixture({ clock: () => time });
  try {
    const [brand1, brand2] = f.brands;
    const mb1 = (
      await f.addMailbox(f.project.id, {
        brand_id: brand1.id,
        from_email: 'b1@sender.example',
      })
    ).body as MailboxPublic;
    const mb2 = (
      await f.addMailbox(f.project.id, {
        brand_id: brand2.id,
        from_email: 'b2@sender.example',
      })
    ).body as MailboxPublic;

    const lead = await f.addLead(f.project.id, 'Brand Lock Co', 'ceo@brandlock.example');
    // Choose brand2 before first send
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project.id}/leads/${lead.id}/brand`, {
          brand_id: brand2.id,
        })
      ).status,
      200,
    );

    // First send goes through mb2 (brand2)
    const first = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'ceo@brandlock.example',
      subject: 'Hello Brand Lock Co',
      body: 'Hello, would you like to review our proposal next week?',
    });
    assert.equal(first.status, 201, first.text);
    assert.equal(f.sentConfigs[0].from_email, 'b2@sender.example');

    const afterFirst = (
      await f.admin('get', `/projects/${f.project.id}/leads/${lead.id}`)
    ).body as Lead;
    assert.equal(afterFirst.brand_id, brand2.id);
    assert.ok(afterFirst.brand_fixed_at);

    // Verify email_messages and email_deliveries columns
    const msgRow = f.db
      .prepare('SELECT mailbox_id, sent_by_account_id, kind FROM email_messages WHERE id=?')
      .get(first.body.id) as {
      mailbox_id: number;
      sent_by_account_id: number;
      kind: string;
    };
    assert.deepEqual(msgRow, {
      mailbox_id: mb2.id,
      sent_by_account_id: f.adminId,
      kind: 'outreach',
    });
    const delivRow = f.db
      .prepare('SELECT mailbox_id FROM email_deliveries WHERE message_id=?')
      .get(first.body.id) as { mailbox_id: number };
    assert.equal(delivRow.mailbox_id, mb2.id);

    // Changing brand after first send is refused (409)
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project.id}/leads/${lead.id}/brand`, {
          brand_id: brand1.id,
        })
      ).status,
      409,
    );

    // Second send still uses brand2 (mb2) and never overwrites leads.brand_id (even if mb1 has lower id)
    assert.ok(mb1.id < mb2.id);
    time += 86_400_000;
    const second = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'ceo@brandlock.example',
      subject: 'Follow-up Brand Lock Co',
      body: 'Following up on our earlier note about your requirements.',
    });
    assert.equal(second.status, 201, second.text);
    assert.equal(f.sentConfigs[1].mailbox_id, mb2.id);
    const afterSecond = (
      await f.admin('get', `/projects/${f.project.id}/leads/${lead.id}`)
    ).body as Lead;
    assert.equal(afterSecond.brand_id, brand2.id);
  } finally {
    f.dispose();
  }
});

test('10. a reply to an incoming message goes out from the mailbox that received it, and 409 if that mailbox is off', async () => {
  const f = await createFixture();
  try {
    const [brand1] = f.brands;
    // Mailbox 1 (lower id, shared) and Mailbox 2 (higher id, personal or second address)
    const mb1 = (
      await f.addMailbox(f.project.id, {
        brand_id: brand1.id,
        from_email: 'box1@sender.example',
      })
    ).body as MailboxPublic;
    const mb2 = (
      await f.addMailbox(f.project.id, {
        brand_id: brand1.id,
        from_email: 'box2@sender.example',
      })
    ).body as MailboxPublic;
    assert.ok(mb1.id < mb2.id);

    // Connect IMAP on mb2
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb2.id}/incoming`, {
          revision: 0,
          host: '8.8.8.8',
          username: 'box2@sender.example',
          password: 'fixture-imap-password',
          folder: 'INBOX',
          enabled: true,
        })
      ).status,
      200,
    );

    const lead = await f.addLead(f.project.id, 'Reply Co', 'buyer@customer.example');
    // Send initial message (goes out from mb1)
    const initial = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'buyer@customer.example',
      subject: 'Initial intro',
      body: 'Hello, would a quick conversation about our work make sense?',
    });
    assert.equal(initial.status, 201, initial.text);
    assert.equal(f.sentConfigs[0].mailbox_id, mb1.id);

    // Reply arrives in mb2's inbox referencing initial message
    const incomingMail = makeReply(10, f.sentMessages[0].messageId, {
      to_email: 'box2@sender.example',
    });
    f.batches.set('box2@sender.example', {
      uid_validity: '1',
      last_uid: 10,
      messages: [incomingMail],
    });
    const synced = await f.admin('post', `/projects/${f.project.id}/mailboxes/${mb2.id}/sync`);
    assert.equal(synced.status, 200, synced.text);
    assert.equal(synced.body.received, 1);

    const incomingRows = (
      await f.admin('get', `/projects/${f.project.id}/leads/${lead.id}/incoming`)
    ).body as Array<{ id: number }>;
    assert.equal(incomingRows.length, 1);
    const incomingId = incomingRows[0].id;

    // Reply to that incoming message -> MUST leave from mb2 (not mb1!) and be kind='reply'
    const replyRes = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'buyer@customer.example',
      subject: 'Re: Hello',
      body: 'Thanks for replying, happy to send over a few times this week.',
      reply_to_message_id: incomingId,
    });
    assert.equal(replyRes.status, 201, replyRes.text);
    assert.equal(f.sentConfigs[1].mailbox_id, mb2.id);
    assert.equal(f.sentConfigs[1].from_email, 'box2@sender.example');
    const replyRow = f.db
      .prepare('SELECT mailbox_id, kind FROM email_messages WHERE id=?')
      .get(replyRes.body.id) as { mailbox_id: number; kind: string };
    assert.deepEqual(replyRow, { mailbox_id: mb2.id, kind: 'reply' });

    // Switch off mb2 -> another reply to incomingId answers 409, never falls back to mb1
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb2.id}`, {
          revision: 1,
          active: false,
        })
      ).status,
      200,
    );
    const blockedReply = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'buyer@customer.example',
      subject: 'Re: Hello again',
      body: 'Checking in once more with available slots for our call.',
      reply_to_message_id: incomingId,
    });
    assert.equal(blockedReply.status, 409, blockedReply.text);
    assert.equal(f.sentConfigs.length, 2);
  } finally {
    f.dispose();
  }
});

test('11. two mailboxes on one project poll independently with separate cursors and account keys; one failing does not stop the other; folder filter works', async () => {
  const broken = new Set<string>();
  const f = await createFixture({
    readInbox: async (config, cursor) => {
      f.polls.push({ username: config.username, folder: config.folder, cursor });
      if (broken.has(config.username)) throw new Error('IMAP boom');
      return f.batches.get(config.username) || emptyBatch;
    },
  });
  try {
    const mb1 = (
      await f.addMailbox(f.project.id, { from_email: 'poll1@sender.example' })
    ).body as MailboxPublic;
    const mb2 = (
      await f.addMailbox(f.project.id, { from_email: 'poll2@sender.example' })
    ).body as MailboxPublic;

    for (const [mb, user] of [
      [mb1, 'poll1@sender.example'],
      [mb2, 'poll2@sender.example'],
    ] as const) {
      assert.equal(
        (
          await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}/incoming`, {
            revision: 0,
            host: '8.8.8.8',
            username: user,
            password: 'fixture-imap-password',
            folder: 'INBOX',
            enabled: true,
          })
        ).status,
        200,
      );
    }

    f.batches.set('poll1@sender.example', {
      uid_validity: '10',
      last_uid: 101,
      messages: [makeReply(101, '', { to_email: 'poll1@sender.example', subject: 'From box 1' })],
    });
    f.batches.set('poll2@sender.example', {
      uid_validity: '20',
      last_uid: 202,
      messages: [makeReply(202, '', { to_email: 'poll2@sender.example', subject: 'From box 2' })],
    });

    const firstAll = await f.mailbox.syncAll();
    assert.equal(firstAll.received, 2);
    assert.deepEqual(firstAll.failures, []);

    const cursors = f.db
      .prepare('SELECT mailbox_id, uid_validity, last_uid FROM mailbox_imap_cursors ORDER BY mailbox_id')
      .all();
    assert.deepEqual(cursors, [
      { mailbox_id: mb1.id, uid_validity: '10', last_uid: 101 },
      { mailbox_id: mb2.id, uid_validity: '20', last_uid: 202 },
    ]);

    const keys = f.db
      .prepare('SELECT mailbox_id, account_key FROM incoming_messages ORDER BY mailbox_id')
      .all() as Array<{ mailbox_id: number; account_key: string }>;
    assert.equal(keys.length, 2);
    assert.equal(keys[0].mailbox_id, mb1.id);
    assert.equal(keys[1].mailbox_id, mb2.id);
    assert.notEqual(keys[0].account_key, keys[1].account_key);

    // Filter folder by mailbox_id
    const inbox1 = await f.admin(
      'get',
      `/projects/${f.project.id}/mailbox?folder=inbox&mailbox_id=${mb1.id}`,
    );
    assert.equal(inbox1.status, 200, inbox1.text);
    assert.equal(inbox1.body.total, 1);
    assert.equal(inbox1.body.items[0].subject, 'From box 1');

    const inbox2 = await f.admin(
      'get',
      `/projects/${f.project.id}/mailbox?folder=inbox&mailbox_id=${mb2.id}`,
    );
    assert.equal(inbox2.status, 200, inbox2.text);
    assert.equal(inbox2.body.total, 1);
    assert.equal(inbox2.body.items[0].subject, 'From box 2');

    // Now break mb1 only: mb2 still polls and receives a new message
    broken.add('poll1@sender.example');
    f.batches.set('poll2@sender.example', {
      uid_validity: '20',
      last_uid: 203,
      messages: [makeReply(203, '', { to_email: 'poll2@sender.example', subject: 'Second on box 2' })],
    });
    const partial = await f.mailbox.syncAll();
    assert.equal(partial.received, 1);
    assert.equal(partial.failures.length, 1);

    const list = (await f.admin('get', `/projects/${f.project.id}/mailboxes`)).body
      .items as MailboxPublic[];
    const state1 = list.find((m) => m.id === mb1.id)!;
    const state2 = list.find((m) => m.id === mb2.id)!;
    assert.match(state1.incoming.last_error, /Incoming connection failed/);
    assert.equal(state2.incoming.last_error, '');
  } finally {
    f.dispose();
  }
});

test('12. project delete removes mailboxes and mailbox_imap_cursors and foreign_key_check stays clean', async () => {
  const f = await createFixture();
  try {
    const mb1 = (
      await f.addMailbox(f.project.id, { from_email: 'del1@sender.example' })
    ).body as MailboxPublic;
    const mb2 = (
      await f.addMailbox(f.project.id, {
        brand_id: f.brands[1].id,
        from_email: 'del2@sender.example',
      })
    ).body as MailboxPublic;

    assert.equal(
      (
        await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb1.id}/incoming`, {
          revision: 0,
          host: '8.8.8.8',
          username: 'del1@sender.example',
          password: 'fixture-imap-password',
          folder: 'INBOX',
          enabled: true,
        })
      ).status,
      200,
    );
    f.batches.set('del1@sender.example', {
      uid_validity: '5',
      last_uid: 50,
      messages: [makeReply(50, '', { to_email: 'del1@sender.example' })],
    });
    assert.equal(
      (await f.admin('post', `/projects/${f.project.id}/mailboxes/${mb1.id}/sync`)).status,
      200,
    );

    const lead = await f.addLead(f.project.id, 'Delete Co', 'ceo@delete.example');
    assert.equal(
      (
        await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
          to: 'ceo@delete.example',
          subject: 'Hello Delete Co',
          body: 'Hello, would a brief call about your plans be useful?',
        })
      ).status,
      201,
    );

    // Confirm summary reports mailbox=true
    const sum = await f.admin('get', `/projects/${f.project.id}/deletion-summary`);
    assert.equal(sum.status, 200, sum.text);
    assert.equal(sum.body.mailbox, true);

    const del = await f.admin('delete', `/projects/${f.project.id}`, {
      confirm_name: f.project.name,
    });
    assert.equal(del.status, 200, del.text);

    assert.equal(
      (
        f.db
          .prepare('SELECT COUNT(*) n FROM mailboxes WHERE project_id=?')
          .get(f.project.id) as { n: number }
      ).n,
      0,
    );
    assert.equal(
      (
        f.db
          .prepare('SELECT COUNT(*) n FROM mailbox_imap_cursors WHERE project_id=?')
          .get(f.project.id) as { n: number }
      ).n,
      0,
    );
    assert.equal(
      (
        f.db
          .prepare('SELECT COUNT(*) n FROM mailboxes WHERE id IN (?,?)')
          .get(mb1.id, mb2.id) as { n: number }
      ).n,
      0,
    );
    assert.deepEqual(f.db.pragma('foreign_key_check'), []);
  } finally {
    f.dispose();
  }
});
