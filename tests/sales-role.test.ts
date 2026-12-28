import { confirmAddress, approveSteps } from './send-gate-fixture';
import { confirmedBatch } from './qualification-mail';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash } from '../server/database';
import { secretStore } from '../server/secrets';
import { installCrmSchema } from '../server/crm-schema';
import { installSignalsSchema } from '../server/signals-schema';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import type { FunnelStep } from '../shared/funnels';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;

const adminPassword = 'Disposable-sales-admin-2026';
const bdaPassword = 'Disposable-sales-bda-2026';
const salesPassword = 'Disposable-sales-user-2026';

const noAi: Generate = async () => {
  throw new Error('This test must never call an AI provider.');
};

const sampleSteps: FunnelStep[] = [
  {
    delay_days: 0,
    subject: 'Hello {{company}}',
    body: 'Hello, could our services help {{company}}? Best regards, {{sender_name}}.',
  },
  {
    delay_days: 3,
    subject: 'Following up',
    body: 'Following up on our introduction. Would a conversation be useful?',
  },
];

const qualifyAi: Generate = async (_config, system, input) => {
  if (system.includes('candidate official website domains')) return { domains: [] };
  if (system.includes('extract company facts')) return { fields: [], notes: [] };
  const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
  if (!snapshot) return {};
  return {
    decision: 'QUALIFIED',
    score: 100,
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
    next_steps: ['Call the engineering contact.'],
  };
};

const fetchPumpSite = async (url: string) => ({
  url,
  content:
    'Pump Works GmbH manufactures industrial pumps with an in-house engineering team. It buys third-party bearings and does not manufacture bearings. Contact: sales@pumpworks.example.',
  truncated: false,
});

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

function tempDir(prefix = 'innovista-sales-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function createFixture(options?: {
  origin?: string;
  generate?: Generate;
  sendMail?: Send;
  runJobs?: boolean;
}) {
  const dir = tempDir();
  const origin = options?.origin ?? 'https://sales.example.com';
  const host = origin ? new URL(origin).host : undefined;
  const messages: Parameters<Send>[1][] = [];
  const instance = createApp({
    dataDir: dir,
    origin,
    runJobs: options?.runJobs ?? false,
    haltPollMs: 20,
    stopGraceMs: 2000,
    generate: options?.generate ?? qualifyAi,
    fetchWebsite: fetchPumpSite,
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
  const adminId = setup.body.user.id as number;
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);

  async function loginAs(username: string, password: string) {
    const agent = request.agent(instance.app);
    const res = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(res.status, 200, res.text);
    return {
      agent,
      csrf: res.body.csrf_token as string,
      call: makeCaller(agent, res.body.csrf_token, host),
    };
  }

  async function createUser(
    username: string,
    name: string,
    role: 'admin' | 'researcher' | 'sales',
    password: string,
    projectIds: number[] = [],
  ) {
    const created = await admin('post', '/users', { username, name, password, role });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (projectIds.length) {
      const assigned = await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(assigned.status, 200, assigned.text);
    }
    const session = await loginAs(username, password);
    return { id, username, name, ...session };
  }

  async function createPublishedProject(name: string) {
    const pRes = await admin('post', '/projects', {
      name,
      description: 'Find industrial pump manufacturers.',
      website: 'https://example.org',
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

  async function configureMailbox(projectId: number) {
    const res = await admin('put', `/projects/${projectId}/mailbox/email`, {
      host: '8.8.8.8',
      port: 587,
      username: 'outreach@example.com',
      password: 'fake-smtp-password',
      from_email: 'outreach@example.com',
      from_name: 'Outreach Team',
      signature: 'Outreach signature',
      copy_to: 'copy@example.com',
    });
    assert.equal(res.status, 200, res.text);
  }

  let leadSeq = 0;
  async function addLead(projectId: number, name: string, extra: Record<string, unknown> = {}) {
    leadSeq++;
    const res = await admin('post', `/projects/${projectId}/leads`, {
      name,
      website: `https://pumpworks-${leadSeq}.example`,
      contact_name: 'Elena Weber',
      contact_role: 'Head of Engineering',
      contact_email: `elena-${leadSeq}@pumpworks.example`,
      contact_phone: '+49 89 123456',
      ...extra,
    });
    assert.equal(res.status, 201, res.text);
    return res.body as Lead;
  }

  return {
    dir,
    host,
    messages,
    instance,
    app: instance.app,
    db: instance.db,
    adminId,
    admin,
    adminAgent,
    adminCsrf: setup.body.csrf_token as string,
    createUser,
    loginAs,
    createPublishedProject,
    configureMailbox,
    addLead,
    dispose: () => cleanup(dir, instance.db),
  };
}

/**
 * Builds an old pre-task-1.1 database on disk with CHECK(role IN ('admin','researcher')),
 * the ALTER TABLE columns added by installAccountSchema, and dependent rows across parent-child
 * tables (including signals.assigned_to ON DELETE SET NULL).
 */
function buildOldDatabase(dir: string) {
  secretStore(dir);
  const dbPath = path.join(dir, 'innovista.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const created = '2026-01-10T09:00:00.000Z';
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','researcher')),
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
      csrf_token TEXT NOT NULL, expires_at INTEGER NOT NULL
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
      legacy_id INTEGER UNIQUE, legacy_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      contact_name TEXT NOT NULL DEFAULT '', contact_role TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '', employee_count TEXT NOT NULL DEFAULT '',
      contact_email TEXT NOT NULL DEFAULT '', contact_phone TEXT NOT NULL DEFAULT '',
      assigned_to INTEGER REFERENCES accounts(id), assigned_at TEXT,
      created_by INTEGER REFERENCES accounts(id), created_via TEXT
    );
    CREATE TABLE project_members (
      project_id INTEGER NOT NULL REFERENCES projects(id), account_id INTEGER NOT NULL REFERENCES accounts(id),
      assigned_by TEXT NOT NULL, assigned_at TEXT NOT NULL, PRIMARY KEY (project_id, account_id)
    );
    CREATE TABLE call_logs (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      outcome TEXT NOT NULL CHECK(outcome IN ('CONNECTED','NO_ANSWER','CALLBACK','NOT_INTERESTED','WRONG_CONTACT','MEETING_BOOKED')),
      notes TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    ALTER TABLE accounts ADD COLUMN email TEXT;
    ALTER TABLE accounts ADD COLUMN removed_at TEXT;
    ALTER TABLE accounts ADD COLUMN last_seen_at TEXT;
    ALTER TABLE accounts ADD COLUMN password_set INTEGER NOT NULL DEFAULT 1;
    CREATE UNIQUE INDEX accounts_email ON accounts(email) WHERE email IS NOT NULL;
    CREATE TABLE account_tokens (
      token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
      purpose TEXT NOT NULL CHECK(purpose IN ('invite','reset')),
      expires_at INTEGER NOT NULL, used_at INTEGER, created_at TEXT NOT NULL,
      delivered INTEGER
    );
    CREATE TABLE signup_domains (
      domain TEXT PRIMARY KEY, added_by TEXT NOT NULL, added_at TEXT NOT NULL
    );
    CREATE TABLE system_email (
      id INTEGER PRIMARY KEY CHECK(id=1), smtp_host TEXT, smtp_port INTEGER, smtp_secure INTEGER,
      smtp_username TEXT, smtp_password TEXT, from_email TEXT, from_name TEXT,
      last_error TEXT, updated_at TEXT
    );
  `);
  installCrmSchema(db);
  installSignalsSchema(db);

  db.prepare("INSERT INTO meta (key,value) VALUES ('initialized',?)").run(created);
  db.prepare("INSERT INTO meta (key,value) VALUES ('signup_domains_v1','1')").run();
  db.prepare("INSERT INTO meta (key,value) VALUES ('imt_stages_v1','{\"total\":0,\"written\":0}')").run();

  db.prepare(
    'INSERT INTO accounts (id,username,name,password_hash,role,active,created_at,email,removed_at,last_seen_at,password_set) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run(1, 'old-admin', 'Old Admin', 'scrypt:v1:aa:bb', 'admin', 1, created, 'admin@innovista.com', null, '2026-06-01T10:00:00.000Z', 1);
  db.prepare(
    'INSERT INTO accounts (id,username,name,password_hash,role,active,created_at,email,removed_at,last_seen_at,password_set) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run(2, 'old-bda-1', 'Old BDA One', 'scrypt:v1:cc:dd', 'researcher', 1, created, 'bda1@innovista.com', null, '2026-06-02T10:00:00.000Z', 1);
  db.prepare(
    'INSERT INTO accounts (id,username,name,password_hash,role,active,created_at,email,removed_at,last_seen_at,password_set) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run(3, 'old-bda-2', 'Old BDA Two', 'scrypt:v1:ee:ff', 'researcher', 0, created, 'bda2@innovista.com', '2026-06-03T10:00:00.000Z', null, 0);

  const rawSessionToken = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token_hash,account_id,csrf_token,expires_at) VALUES (?,?,?,?)').run(
    hash(rawSessionToken),
    1,
    'csrf-old-session',
    Date.now() + 60 * 60_000,
  );

  db.prepare(
    'INSERT INTO projects (id,name,description,website,created_at,updated_at) VALUES (1,?,?,?,?,?)',
  ).run('Legacy Project', 'Desc', 'https://example.org', created, created);
  db.prepare(
    'INSERT INTO project_members (project_id,account_id,assigned_by,assigned_at) VALUES (1,2,?,?)',
  ).run('Old Admin', created);
  db.prepare(
    'INSERT INTO leads (id,project_id,name,name_key,assigned_to,assigned_at,created_by,created_at,updated_at) VALUES (1,1,?,?,?,?,?,?,?)',
  ).run('Old Lead GmbH', 'oldlead', 2, created, 2, created, created);
  db.prepare(
    "INSERT INTO call_logs (id,project_id,lead_id,outcome,notes,created_by,created_at) VALUES (1,1,1,'CONNECTED','Spoke with engineer.','Old BDA One',?)",
  ).run(created);
  db.prepare(
    "INSERT INTO lead_comments (id,project_id,lead_id,author_id,author,body,created_at) VALUES (1,1,1,2,'Old BDA One','Interested in bearings.',?)",
  ).run(created);
  db.prepare(
    `INSERT INTO signals (id,project_id,source,url,title,captured_at,text,company_name,company_website,quote,status,created_by,assigned_to)
     VALUES (1,1,'web','https://example.org/news/1','Expansion',?,'Expanding plant','Old Lead GmbH','https://example.org','Expanding plant','NEW','Old BDA One',2)`,
  ).run(created);
  db.prepare(
    "INSERT INTO account_tokens (token_hash,account_id,purpose,expires_at,created_at,delivered) VALUES ('tokhash-1',2,'reset',?,?,1)",
  ).run(Date.now() + 60_000, created);

  const accountsBefore = db.prepare('SELECT * FROM accounts ORDER BY id').all();
  db.close();
  return { rawSessionToken, accountsBefore };
}

// ---------------------------------------------------------------------------
// Schema (Tests 1-4)
// ---------------------------------------------------------------------------

test('1. fresh install accepts role=sales and refuses role=owner', () => {
  const dir = tempDir();
  const { db } = createApp({ dataDir: dir, generate: noAi });
  try {
    const at = new Date().toISOString();
    assert.doesNotThrow(() => {
      db.prepare(
        'INSERT INTO accounts (username,name,password_hash,role,created_at) VALUES (?,?,?,?,?)',
      ).run('sales-fresh', 'Sales Fresh', 'scrypt:v1:aa:bb', 'sales', at);
    });
    assert.throws(() => {
      db.prepare(
        'INSERT INTO accounts (username,name,password_hash,role,created_at) VALUES (?,?,?,?,?)',
      ).run('owner-bad', 'Owner Bad', 'scrypt:v1:aa:bb', 'owner', at);
    }, /CHECK constraint failed/i);
  } finally {
    cleanup(dir, db);
  }
});

test('2. rebuilds an old accounts table with foreign keys off, keeping every row and child reference intact', async () => {
  const dir = tempDir();
  const { rawSessionToken, accountsBefore } = buildOldDatabase(dir);
  const instance = createApp({ dataDir: dir, generate: noAi });
  try {
    const { db, app } = instance;
    const tableSql = (
      db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='accounts'").get() as {
        sql: string;
      }
    ).sql;
    assert.ok(tableSql.includes("'sales'"), `Expected widened CHECK in SQL: ${tableSql}`);

    const accountsAfter = db.prepare('SELECT * FROM accounts ORDER BY id').all();
    assert.deepEqual(accountsAfter, accountsBefore);

    // Existing session still signs in.
    const me = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `innovista_session=${rawSessionToken}`);
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.user?.id, 1);
    assert.equal(me.body.user?.role, 'admin');

    // Child references unchanged (no implicit DELETE / ON DELETE SET NULL).
    const signal = db.prepare('SELECT assigned_to FROM signals WHERE id=1').get() as {
      assigned_to: number | null;
    };
    assert.equal(signal.assigned_to, 2);
    const lead = db.prepare('SELECT assigned_to FROM leads WHERE id=1').get() as {
      assigned_to: number | null;
    };
    assert.equal(lead.assigned_to, 2);
    const comment = db.prepare('SELECT author_id, body FROM lead_comments WHERE id=1').get() as {
      author_id: number;
      body: string;
    };
    assert.deepEqual(comment, { author_id: 2, body: 'Interested in bearings.' });
    const token = db
      .prepare("SELECT account_id, purpose FROM account_tokens WHERE token_hash='tokhash-1'")
      .get() as { account_id: number; purpose: string };
    assert.deepEqual(token, { account_id: 2, purpose: 'reset' });

    // Foreign keys valid and back ON.
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    assert.equal(db.pragma('foreign_keys', { simple: true }), 1);

    // accounts_email unique index recreated and UNIQUE(username) enforced.
    const emailIdx = db
      .prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='accounts_email'")
      .get() as { sql: string } | undefined;
    assert.ok(emailIdx?.sql, 'accounts_email index missing after rebuild');
    assert.throws(() => {
      db.prepare(
        'INSERT INTO accounts (username,name,password_hash,role,created_at) VALUES (?,?,?,?,?)',
      ).run('old-admin', 'Duplicate', 'scrypt:v1:aa:bb', 'sales', new Date().toISOString());
    }, /UNIQUE constraint failed/i);

    // Exactly one readable backup snapshot created.
    const backupsDir = path.join(dir, 'backups');
    const files = fs.readdirSync(backupsDir).filter((f) => /^before-roles-widen-.*\.db$/.test(f));
    assert.equal(files.length, 1, `Expected 1 snapshot, found ${files.join(', ')}`);
    const snap = new Database(path.join(backupsDir, files[0]), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      assert.equal(snap.pragma('quick_check', { simple: true }), 'ok');
    } finally {
      snap.close();
    }
  } finally {
    cleanup(dir, instance.db);
  }
});

test('3. opening an already-widened database a second time is a no-op with no new snapshot', () => {
  const dir = tempDir();
  buildOldDatabase(dir);
  const first = createApp({ dataDir: dir, generate: noAi });
  const sqlFirst = (
    first.db
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='accounts'")
      .get() as { sql: string }
  ).sql;
  const snapsFirst = fs.readdirSync(path.join(dir, 'backups'));
  first.db.close();

  const second = createApp({ dataDir: dir, generate: noAi });
  try {
    const sqlSecond = (
      second.db
        .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='accounts'")
        .get() as { sql: string }
    ).sql;
    const snapsSecond = fs.readdirSync(path.join(dir, 'backups'));
    assert.equal(sqlSecond, sqlFirst);
    assert.deepEqual(snapsSecond, snapsFirst);
    // This old schema needs both parent-table upgrades, each with one safety snapshot.
    assert.equal(snapsSecond.length, 2);
    assert.equal(snapsSecond.filter((file) => file.startsWith('before-roles-widen-')).length, 1);
    assert.equal(snapsSecond.filter((file) => file.startsWith('before-lead-ids-')).length, 1);
  } finally {
    cleanup(dir, second.db);
  }
});

test('4. accounts table without a role CHECK makes createApp throw and leaves the table unchanged', () => {
  const dir = tempDir();
  secretStore(dir);
  const dbPath = path.join(dir, 'innovista.db');
  const raw = new Database(dbPath);
  raw.exec(`
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      password_hash TEXT NOT NULL, role TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );
    INSERT INTO accounts (username,name,password_hash,role,created_at)
    VALUES ('keep-me','Keep Me','scrypt:v1:aa:bb','admin','2026-01-01T00:00:00.000Z');
  `);
  raw.close();

  try {
    assert.throws(() => createApp({ dataDir: dir, generate: noAi }), /role CHECK/i);
    const verify = new Database(dbPath, { readonly: true });
    try {
      const sql = (
        verify
          .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='accounts'")
          .get() as { sql: string }
      ).sql;
      assert.ok(!/CHECK/i.test(sql));
      const row = verify.prepare("SELECT username FROM accounts WHERE username='keep-me'").get();
      assert.ok(row);
    } finally {
      verify.close();
    }
    assert.equal(fs.existsSync(path.join(dir, 'backups')), false);
  } finally {
    cleanup(dir);
  }
});

// ---------------------------------------------------------------------------
// Account management (Tests 5-9)
// ---------------------------------------------------------------------------

test('5. Manager invites a Sales person and user list shows role=sales', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Sales Invite Project');
    const invited = await f.admin('post', '/users/invite', {
      name: 'Omar Sales',
      email: 'omar@innovista.com',
      role: 'sales',
      project_ids: [project.id],
    });
    assert.equal(invited.status, 201, invited.text);
    const list = await f.admin('get', '/users');
    assert.equal(list.status, 200, list.text);
    const omar = (list.body as Array<{ id: number; role: string; project_ids: number[] }>).find(
      (u) => u.id === invited.body.id,
    );
    assert.ok(omar);
    assert.equal(omar.role, 'sales');
    assert.deepEqual(omar.project_ids, [project.id]);
  } finally {
    f.dispose();
  }
});

test('6. changing a BDA to Sales takes effect on the very next request without signing in again', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Role Switch Project');
    const bda = await f.createUser('switch-bda', 'Switch BDA', 'researcher', bdaPassword, [
      project.id,
    ]);
    assert.equal((await bda.call('get', `/projects/${project.id}/funnels`)).status, 200);

    const changed = await f.admin('patch', `/users/${bda.id}`, { role: 'sales' });
    assert.equal(changed.status, 200, changed.text);

    // Same session immediately sees role=sales and is denied BDA routes.
    const me = await bda.call('get', '/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.role, 'sales');
    const denied = await bda.call('get', `/projects/${project.id}/funnels`);
    assert.equal(denied.status, 403, denied.text);
    assert.equal(denied.body.error, 'Sales cannot do this.');
  } finally {
    f.dispose();
  }
});

test('7. the only active Manager cannot be changed to Sales by themselves or another Manager', async () => {
  const f = await createFixture();
  try {
    // By themselves.
    const selfChange = await f.admin('patch', `/users/${f.adminId}`, { role: 'sales' });
    assert.equal(selfChange.status, 400, selfChange.text);
    assert.equal(selfChange.body.error, 'Keep at least one active administrator.');

    // By another admin account whose password is not yet set (so f.adminId is still the ONLY active Manager).
    const invitedAdmin = await f.admin('post', '/users/invite', {
      name: 'Pending Manager',
      email: 'pending-mgr@innovista.com',
      role: 'admin',
    });
    assert.equal(invitedAdmin.status, 201, invitedAdmin.text);
    const token = crypto.randomBytes(32).toString('hex');
    const csrf = crypto.randomBytes(32).toString('hex');
    f.db
      .prepare('INSERT INTO sessions (token_hash,account_id,csrf_token,expires_at) VALUES (?,?,?,?)')
      .run(hash(token), invitedAdmin.body.id, csrf, Date.now() + 60_000);
    const otherChange = await request(f.app)
      .patch(`/api/users/${f.adminId}`)
      .set('Host', f.host!)
      .set('Cookie', `innovista_session=${token}`)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf)
      .send({ role: 'sales' });
    assert.equal(otherChange.status, 400, otherChange.text);
    assert.equal(otherChange.body.error, 'Keep at least one active administrator.');

    // Confirm original Manager is still admin.
    const role = (
      f.db.prepare('SELECT role FROM accounts WHERE id=?').get(f.adminId) as { role: string }
    ).role;
    assert.equal(role, 'admin');
  } finally {
    f.dispose();
  }
});

test('8. BDA and Sales get 403 on user management routes', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('User Mgmt Guard');
    const bda = await f.createUser('guard-bda', 'Guard BDA', 'researcher', bdaPassword, [
      project.id,
    ]);
    const sales = await f.createUser('guard-sales', 'Guard Sales', 'sales', salesPassword, [
      project.id,
    ]);
    for (const actor of [bda, sales]) {
      assert.equal(
        (
          await actor.call('post', '/users/invite', {
            name: 'Someone',
            email: 'someone@innovista.com',
            role: 'sales',
          })
        ).status,
        403,
      );
      assert.equal((await actor.call('patch', `/users/${bda.id}`, { role: 'sales' })).status, 403);
      assert.equal(
        (await actor.call('put', `/users/${bda.id}/projects`, { project_ids: [project.id] }))
          .status,
        403,
      );
    }
  } finally {
    f.dispose();
  }
});

test('9. changing a BDA who owns 3 leads to Sales releases all 3 assignments', async () => {
  const f = await createFixture();
  try {
    const p1 = await f.createPublishedProject('Release P1');
    const p2 = await f.createPublishedProject('Release P2');
    const bda = await f.createUser('owner-bda', 'Owner BDA', 'researcher', bdaPassword, [
      p1.id,
      p2.id,
    ]);
    const l1 = await f.addLead(p1.id, 'Owned One GmbH');
    const l2 = await f.addLead(p1.id, 'Owned Two GmbH');
    const l3 = await f.addLead(p2.id, 'Owned Three GmbH');
    for (const [pid, lid] of [
      [p1.id, l1.id],
      [p1.id, l2.id],
      [p2.id, l3.id],
    ]) {
      const assign = await f.admin('put', `/projects/${pid}/leads/${lid}/assignment`, {
        account_id: bda.id,
      });
      assert.equal(assign.status, 200, assign.text);
    }

    const res = await f.admin('patch', `/users/${bda.id}`, { role: 'sales' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.released, 3);

    const stillAssigned = (
      f.db.prepare('SELECT COUNT(*) n FROM leads WHERE assigned_to=?').get(bda.id) as { n: number }
    ).n;
    assert.equal(stillAssigned, 0);
    for (const lid of [l1.id, l2.id, l3.id]) {
      const row = f.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(lid) as {
        assigned_to: number | null;
      };
      assert.equal(row.assigned_to, null);
    }
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Sales access, table-driven (Tests 10-14)
// ---------------------------------------------------------------------------

test('10. Sales gets the same 403 on every denied project route across assigned, unassigned and nonexistent projects', async () => {
  const denyList: Array<[Method, (leadId: number, funnelId: number) => string, object?]> = [
    // Sending and drafting
    ['post', (l) => `/leads/${l}/email`, { to: 'elena@pumpworks.example', subject: 'Hi', body: 'Hello world testing body.' }],
    ['get', () => '/mailbox/email/tests'],
    ['post', (l) => `/leads/${l}/email/test`, {}],
    ['post', (l) => `/leads/${l}/email/preview`, { to: 'elena@pumpworks.example', subject: 'Hi', body: 'Hello' }],
    ['post', (l) => `/leads/${l}/email/improve`, { subject: 'Hi', body: 'Hello' }],
    ['post', (l) => `/leads/${l}/email/draft-ai`, {}],
    ['get', (l) => `/leads/${l}/email/draft`],
    ['delete', (l) => `/leads/${l}/email/draft`],
    ['put', (l) => `/leads/${l}/email/draft`, { subject: 'Hi', body: 'Hello' }],
    ['post', () => '/email/draft-ai/batch', { lead_ids: [1] }],
    ['get', () => '/email/templates'],
    ['post', () => '/email/templates', { name: 'T', subject: 'S', body: 'B' }],
    ['get', () => '/email/files'],
    ['post', () => '/email/files', {}],
    ['get', () => '/email/files/1'],
    ['delete', () => '/email/files/1'],
    ['get', (l) => `/leads/${l}/email/files`],
    ['post', (l) => `/leads/${l}/incoming/1/analyze`, {}],
    ['post', (l) => `/leads/${l}/incoming/1/suggest-reply`, {}],
    // Funnels
    ['get', () => '/funnels'],
    ['post', () => '/funnels', { name: 'F', steps: sampleSteps }],
    ['post', () => '/funnels/generate', { goal: 'Book calls' }],
    ['put', (_l, fn) => `/funnels/${fn}`, { name: 'F2', steps: sampleSteps }],
    ['patch', (_l, fn) => `/funnels/${fn}`, { status: 'PAUSED' }],
    ['get', (_l, fn) => `/funnels/${fn}/enrollments`],
    ['post', (_l, fn) => `/funnels/${fn}/enrollments`, { lead_ids: [1] }],
    ['post', (_l, fn) => `/funnels/${fn}/preview`, { lead_id: 1 }],
    ['post', (l) => `/leads/${l}/outreach-events`, { outcome: 'REPLIED', notes: 'Replied.' }],
    ['get', (l) => `/leads/${l}/contacts/1/campaigns`],
    // Checks & qualification
    ['post', (l) => `/leads/${l}/research`, {}],
    ['post', (l) => `/leads/${l}/qualify`, {}],
    ['post', (l) => `/leads/${l}/review`, { run_id: 1, decision: 'QUALIFIED', notes: 'Detailed human review notes.' }],
    ['post', (l) => `/leads/${l}/feedback`, { verdict: 'CORRECT', notes: 'Detailed training feedback notes.' }],
    ['post', () => '/leads/decision', { ids: [1], decision: 'QUALIFIED' }],
    ['post', (l) => `/leads/${l}/quick-decision`, {}],
    ['post', () => '/quick-decisions', { lead_ids: [1] }],
    ['get', () => '/qualification-jobs/current'],
    ['post', () => '/qualification-jobs', { scope: 'ids', lead_ids: [1] }],
    ['post', () => '/qualification-jobs/1/stop', {}],
    ['post', (l) => `/leads/${l}/conflicts/apply`, { run_id: 1, field: 'city', revision: 1 }],
    // Assigning
    ['put', (l) => `/leads/${l}/assignment`, { account_id: 1 }],
    ['post', () => '/leads/assign', { ids: [1], account_id: 1 }],
    // Import and discovery
    ['post', () => '/leads/import', {}],
    ['post', () => '/leads/import/preview', {}],
    ['post', () => '/leads/import/screen', { rows: [] }],
    ['post', () => '/leads/import/rows', { rows: [] }],
    ['get', () => '/leads/discover/status'],
    ['post', () => '/leads/discover', { query: 'pumps' }],
    ['post', () => '/leads/discover/import', { leads: [] }],
    ['post', () => '/leads/match-apollo', { lead_ids: [1] }],
    // Editing, erasing, archive
    ['put', (l) => `/leads/${l}`, { name: 'Edited', revision: 1 }],
    ['delete', (l) => `/leads/${l}`],
    ['post', () => '/leads/delete', { ids: [1] }],
    ['delete', (l) => `/leads/${l}/contact`],
    ['post', (l) => `/leads/${l}/contacts`, { name: 'John Doe' }],
    ['delete', (l) => `/leads/${l}/contacts`],
    ['delete', (l) => `/leads/${l}/contacts/1`],
    ['post', (l) => `/leads/${l}/archive`, { reason: 'OTHER', note: 'Old' }],
    ['post', (l) => `/leads/${l}/restore`, {}],
    ['get', () => '/archive/candidates'],
    ['post', () => '/archive/bulk', { ids: [1], reason: 'OTHER', note: 'Old' }],
    // Export
    ['get', () => '/leads/export'],
    // Signals, sources, training, alerts, mailbox, analytics, research-log, activity, usage, project mutations
    ['get', () => '/signals'],
    ['post', () => '/signals', {}],
    ['get', () => '/signals/context'],
    ['get', () => '/signal-queries'],
    ['post', () => '/sources', { title: 'S', content: 'Content' }],
    ['put', () => '/training/rubric', { revision: 1, rubric: {} }],
    ['post', () => '/training/publish', { revision: 1 }],
    ['get', () => '/training/uploads'],
    ['get', () => '/alerts'],
    ['put', () => '/alerts', {}],
    ['get', () => '/mailbox'],
    ['get', () => '/mailbox/settings'],
    ['get', () => '/mailbox/email'],
    ['get', () => '/analytics/conversion'],
    ['get', () => '/research-log'],
    ['get', () => '/activity'],
    ['get', () => '/usage'],
    ['get', () => '/calls/warm-leads'],
    ['get', () => '/deletion-summary'],
    ['put', () => '', { name: 'Renamed', revision: 1 }],
    ['delete', () => '', { confirm_name: 'Assigned Project' }],
  ];

  // Split across chunks so no single app instance exceeds the 240 req/min /api rate limiter.
  const chunkSize = 55;
  for (let start = 0; start < denyList.length; start += chunkSize) {
    const chunk = denyList.slice(start, start + chunkSize);
    const f = await createFixture();
    try {
      const p1 = await f.createPublishedProject('Assigned Project');
      const p2 = await f.createPublishedProject('Unassigned Project');
      await f.configureMailbox(p1.id);
      const lead = await f.addLead(p1.id, 'Pump Works GmbH');
      assert.equal(
        (await f.admin('post', `/projects/${p1.id}/leads/${lead.id}/qualify`, {})).status,
        200,
      );
      const funnelRes = await f.admin('post', `/projects/${p1.id}/funnels`, {
        name: 'Denied Funnel',
        steps: sampleSteps,
      });
      assert.equal(funnelRes.status, 201, funnelRes.text);
      const funnelId = funnelRes.body.id as number;
      const sales = await f.createUser('sales-deny', 'Sales Deny', 'sales', salesPassword, [p1.id]);

      for (const [method, buildPath, body] of chunk) {
        const suffix = buildPath(lead.id, funnelId);
        const rAssigned = await sales.call(method, `/projects/${p1.id}${suffix}`, body);
        const rUnassigned = await sales.call(method, `/projects/${p2.id}${suffix}`, body);
        const rMissing = await sales.call(method, `/projects/999999${suffix}`, body);

        assert.equal(
          rAssigned.status,
          403,
          `Expected 403 for Sales on assigned ${method.toUpperCase()} ${suffix}, got ${rAssigned.status}: ${rAssigned.text}`,
        );
        assert.equal(rAssigned.body.error, 'Sales cannot do this.');
        assert.equal(
          rUnassigned.status,
          403,
          `Expected 403 for Sales on unassigned ${method.toUpperCase()} ${suffix}, got ${rUnassigned.status}`,
        );
        assert.deepEqual(rUnassigned.body, rAssigned.body);
        assert.equal(
          rMissing.status,
          403,
          `Expected 403 for Sales on missing ${method.toUpperCase()} ${suffix}, got ${rMissing.status}`,
        );
        assert.deepEqual(rMissing.body, rAssigned.body);
      }
    } finally {
      f.dispose();
    }
  }
});

test('11. Sales gets normal answers on every allowlisted project route for assigned project and 404 for unassigned', async () => {
  const f = await createFixture();
  try {
    const p1 = await f.createPublishedProject('Allowed Project');
    const p2 = await f.createPublishedProject('Hidden Project');
    const lead1 = await f.addLead(p1.id, 'Allowed Lead GmbH');
    const lead2 = await f.addLead(p2.id, 'Hidden Lead GmbH');
    const sales = await f.createUser('sales-allow', 'Sales Allow', 'sales', salesPassword, [p1.id]);
    f.db.prepare("INSERT INTO assistant_members VALUES(?,?,'Manager',datetime('now'))").run(p1.id, sales.id);

    const simpleReads: Array<[string, number]> = [
      ['', 200],
      ['/ai', 200],
      ['/leads', 200],
      ['/leads/check-duplicate?name=Allowed', 200],
      ['/lead-facets', 200],
      ['/pipeline-board', 200],
      [`/leads/${lead1.id}`, 200],
      [`/leads/${lead1.id}/crm`, 200],
      ['/calls', 200],
      [`/leads/${lead1.id}/contacts`, 200],
      [`/leads/${lead1.id}/research-profile`, 200],
      [`/leads/${lead1.id}/incoming`, 200],
      ['/sales', 200],
      [`/leads/${lead1.id}/sales`, 200],
      ['/scorecard', 200],
      ['/scorecard/revenue-targets', 200],
      ['/revenue/deals?from=2026-12-01&to=2026-12-31&outcome=WON', 200],
      ['/sales/reasons-summary', 200],
      [`/leads/${lead1.id}/deal-fields`, 200],
      ['/my-tasks', 200],
      ['/daily-list', 200],
      [`/leads/${lead1.id}/tasks`, 200],
      ['/assignees', 200],
      ['/today', 200],
      ['/assistant/brief', 200],
      ['/assistant/suggestions?view=calls', 200],
      ['/assistant/status', 200],
      ['/assistant/threads', 200],
    ];

    const question = {
      thread_id: null,
      text: 'What is next?',
      context: { view: 'sales', company_id: null },
      tz: 'UTC',
    };
    await sales.call('post', `/projects/${p1.id}/assistant/messages`, question).expect(409, {
      error: 'The assistant is not switched on yet.',
    });
    await sales.call('post', `/projects/${p2.id}/assistant/messages`, question).expect(404);
    await sales.call('post', `/projects/${p1.id}/assistant/messages/extra`, question).expect(403);
    const thread = crypto.randomUUID();
    for (const method of ['get', 'delete'] as const) {
      const base = `/projects/${p1.id}/assistant/threads/`;
      await sales.call(method, base + thread).expect(404);
      for (const invalid of ['1', 'x' + thread, thread + 'x', thread + '/extra'])
        await sales.call(method, base + invalid).expect(403);
    }

    for (const [suffix, expected] of simpleReads) {
      const ok = await sales.call('get', `/projects/${p1.id}${suffix}`);
      assert.equal(ok.status, expected, `GET ${suffix} on assigned: ${ok.status} ${ok.text}`);
      const hiddenSuffix = suffix.replace(String(lead1.id), String(lead2.id));
      const hidden = await sales.call('get', `/projects/${p2.id}${hiddenSuffix}`);
      assert.equal(hidden.status, 404, `GET ${hiddenSuffix} on unassigned: ${hidden.status}`);
    }

    // POST /leads (add a company; no assign_to).
    const added = await sales.call('post', `/projects/${p1.id}/leads`, {
      name: 'Sales Added Co',
      website: 'https://salesadded.example',
    });
    assert.equal(added.status, 201, added.text);
    const addedHidden = await sales.call('post', `/projects/${p2.id}/leads`, {
      name: 'Sales Hidden Co',
    });
    assert.equal(addedHidden.status, 404, addedHidden.text);
    const addedWithAssign = await sales.call('post', `/projects/${p1.id}/leads`, {
      name: 'No Assign Field Co',
      assign_to: f.adminId,
    });
    assert.equal(addedWithAssign.status, 403, addedWithAssign.text);

    // PUT /leads/:leadId/pipeline-status (Sales may move a company at REPLIED or later to PROPOSAL).
    f.db
      .prepare(
        "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'CONTACTED','REPLIED',NULL,'IMT',?,'system','')",
      )
      .run(p1.id, lead1.id, new Date().toISOString());
    const statusOk = await sales.call('put', `/projects/${p1.id}/leads/${lead1.id}/pipeline-status`, {
      from: 'REPLIED',
      status: 'PROPOSAL',
    });
    assert.equal(statusOk.status, 200, statusOk.text);
    const statusHidden = await sales.call(
      'put',
      `/projects/${p2.id}/leads/${lead2.id}/pipeline-status`,
      { from: 'REPLIED', status: 'PROPOSAL' },
    );
    assert.equal(statusHidden.status, 404, statusHidden.text);

    // POST, PUT, DELETE /leads/:leadId/comments[/:commentId].
    const commentPost = await sales.call('post', `/projects/${p1.id}/leads/${lead1.id}/comments`, {
      body: 'Spoke on phone.',
    });
    assert.equal(commentPost.status, 201, commentPost.text);
    const commentId = (commentPost.body.comments as Array<{ id: number }>)[0].id;
    assert.equal(
      (
        await sales.call('post', `/projects/${p2.id}/leads/${lead2.id}/comments`, {
          body: 'Hidden comment.',
        })
      ).status,
      404,
    );

    const commentPut = await sales.call(
      'put',
      `/projects/${p1.id}/leads/${lead1.id}/comments/${commentId}`,
      { body: 'Updated phone note.' },
    );
    assert.equal(commentPut.status, 200, commentPut.text);
    assert.equal(
      (
        await sales.call('put', `/projects/${p2.id}/leads/${lead2.id}/comments/${commentId}`, {
          body: 'Nope.',
        })
      ).status,
      404,
    );

    const commentDel = await sales.call(
      'delete',
      `/projects/${p1.id}/leads/${lead1.id}/comments/${commentId}`,
    );
    assert.equal(commentDel.status, 200, commentDel.text);
    assert.equal(
      (await sales.call('delete', `/projects/${p2.id}/leads/${lead2.id}/comments/${commentId}`))
        .status,
      404,
    );

    // POST /leads/:leadId/calls and POST /leads/:leadId/call-status.
    const callOk = await sales.call('post', `/projects/${p1.id}/leads/${lead1.id}/calls`, {
      outcome: 'CONNECTED',
      notes: 'Good introductory call.',
    });
    assert.equal(callOk.status, 201, callOk.text);
    assert.equal(
      (
        await sales.call('post', `/projects/${p2.id}/leads/${lead2.id}/calls`, {
          outcome: 'CONNECTED',
          notes: 'Should be 404.',
        })
      ).status,
      404,
    );

    const callStatusOk = await sales.call(
      'post',
      `/projects/${p1.id}/leads/${lead1.id}/call-status`,
      { outcome: 'CALLBACK', notes: 'Call back Friday.' },
    );
    assert.equal(callStatusOk.status, 201, callStatusOk.text);
    assert.equal(
      (
        await sales.call('post', `/projects/${p2.id}/leads/${lead2.id}/call-status`, {
          outcome: 'CALLBACK',
          notes: 'Should be 404.',
        })
      ).status,
      404,
    );

    // W1-D Sales-allowed write routes: assigned project succeeds, unassigned 404, View as 403, archived 409.
    f.db
      .prepare(
        `INSERT INTO sales_handoffs (project_id, lead_id, note, source, owner_id, given_by_id, given_by, given_at)
         VALUES (?, ?, 'Handoff note', 'NOTE', ?, ?, 'Manager QA', ?)`,
      )
      .run(p1.id, lead1.id, sales.id, f.adminId, new Date().toISOString());

    const dfOk = await sales.call('patch', `/projects/${p1.id}/leads/${lead1.id}/deal-fields`, {
      expected_value: 2500,
      expected_currency: 'USD',
      expected_close_date: '2026-12-28',
      confidence: 'likely',
      updated_at: null,
    });
    assert.equal(dfOk.status, 200, dfOk.text);
    assert.equal(
      (
        await sales.call('patch', `/projects/${p2.id}/leads/${lead2.id}/deal-fields`, {
          expected_value: 1000,
          updated_at: null,
        })
      ).status,
      404,
    );

    const nsOk = await sales.call('patch', `/projects/${p1.id}/leads/${lead1.id}/sales-next-step`, {
      sales_next_step: 'Follow up with CFO',
      updated_at: null,
    });
    assert.equal(nsOk.status, 200, nsOk.text);
    assert.equal(
      (
        await sales.call('patch', `/projects/${p2.id}/leads/${lead2.id}/sales-next-step`, {
          sales_next_step: 'Hidden',
          updated_at: null,
        })
      ).status,
      404,
    );

    const taskCreate = await sales.call('post', `/projects/${p1.id}/my-tasks`, {
      lead_id: lead1.id,
      title: 'Send contract',
    });
    assert.equal(taskCreate.status, 201, taskCreate.text);
    const taskId = taskCreate.body.id as number;
    assert.equal(
      (await sales.call('post', `/projects/${p2.id}/my-tasks`, { title: 'Hidden' })).status,
      404,
    );
    assert.equal(
      (await sales.call('patch', `/projects/${p1.id}/my-tasks/${taskId}`, { title: 'Send revised contract' })).status,
      200,
    );
    assert.equal(
      (await sales.call('patch', `/projects/${p2.id}/my-tasks/${taskId}`, { title: 'Hidden' })).status,
      404,
    );
    assert.equal(
      (await sales.call('post', `/projects/${p1.id}/my-tasks/${taskId}/complete`, {})).status,
      200,
    );
    assert.equal(
      (await sales.call('post', `/projects/${p2.id}/my-tasks/${taskId}/complete`, {})).status,
      404,
    );
    assert.equal(
      (await sales.call('post', `/projects/${p1.id}/my-tasks/${taskId}/reopen`, {})).status,
      200,
    );
    assert.equal(
      (await sales.call('post', `/projects/${p2.id}/my-tasks/${taskId}/reopen`, {})).status,
      404,
    );
    assert.equal(
      (await sales.call('delete', `/projects/${p2.id}/my-tasks/${taskId}`)).status,
      404,
    );
    assert.equal(
      (await sales.call('delete', `/projects/${p1.id}/my-tasks/${taskId}`)).status,
      200,
    );

    // View as blocks writes with 403.
    await f.admin('post', '/admin/view-as', { account_id: sales.id }).expect(200);
    assert.equal(
      (
        await f.admin('patch', `/projects/${p1.id}/leads/${lead1.id}/sales-next-step`, {
          sales_next_step: 'Blocked in view-as',
          updated_at: nsOk.body.updated_at,
        })
      ).status,
      403,
    );
    assert.equal(
      (await f.admin('post', `/projects/${p1.id}/my-tasks`, { title: 'Blocked' })).status,
      403,
    );
    await f.admin('delete', '/admin/view-as').expect(200);

    // Archived project blocks writes with 409 while reads remain 200.
    await f.admin('post', `/projects/${p1.id}/archive`, {}).expect(200);
    assert.equal(
      (await sales.call('get', `/projects/${p1.id}/leads/${lead1.id}/deal-fields`)).status,
      200,
    );
    assert.equal(
      (await sales.call('get', `/projects/${p1.id}/my-tasks`)).status,
      200,
    );
    assert.equal(
      (
        await sales.call('patch', `/projects/${p1.id}/leads/${lead1.id}/deal-fields`, {
          expected_value: 3000,
          updated_at: dfOk.body.updated_at,
        })
      ).status,
      409,
    );
    assert.equal(
      (await sales.call('post', `/projects/${p1.id}/my-tasks`, { title: 'Archived' })).status,
      409,
    );
  } finally {
    f.dispose();
  }
});

test('12. self-updating router walk: every project route outside the allowlist answers 403 for Sales', async () => {
  const f = await createFixture();
  try {
    const p1 = await f.createPublishedProject('Router Walk Project');
    const sales = await f.createUser('sales-walk', 'Sales Walk', 'sales', salesPassword, [p1.id]);

    const allowlist = new Set([
      'GET ',
      'GET /ai',
      'GET /signatures',
      'GET /logo',
      'GET /leads',
      'GET /leads/check-duplicate',
      'POST /leads',
      'GET /lead-facets',
      'GET /pipeline-summary',
      'GET /saved-views',
      'POST /saved-views',
      'PATCH /saved-views/:viewId',
      'DELETE /saved-views/:viewId',
      'PUT /saved-views/:viewId/pin',
      'GET /pipeline-board',
      'GET /leads/:leadId',
      'GET /leads/:leadId/image',
      'GET /leads/:leadId/crm',
      'PUT /leads/:leadId/pipeline-status',
      'POST /leads/:leadId/comments',
      'PUT /leads/:leadId/comments/:commentId',
      'DELETE /leads/:leadId/comments/:commentId',
      'GET /calls',
      'POST /leads/:leadId/calls',
      'POST /leads/:leadId/call-status',
      'GET /leads/:leadId/contacts',
      'GET /leads/:leadId/research-profile',
      'GET /leads/:leadId/dna',
      'GET /leads/:leadId/dna/logo',
      'GET /leads/:leadId/dna/sources',
      'GET /leads/:leadId/dna/progress',
      'GET /leads/:leadId/audit',
      'POST /leads/:leadId/audit',
      'GET /leads/:leadId/video',
      'GET /leads/:leadId/video/prefill',
      'POST /leads/:leadId/video/script',
      'PUT /leads/:leadId/video/script',
      'PUT /leads/:leadId/video/link',
      // Each one also checks that the company was given to Sales.
      'GET /leads/:leadId/flow-kit',
      'POST /leads/:leadId/flow-kit',
      'POST /leads/:leadId/flow-kit/upload',
      'POST /leads/:leadId/flow-kit/assemble',
      'GET /leads/:leadId/flow-kit/file',
      'PUT /leads/:leadId/flow-kit/share',
      'GET /leads/:leadId/intro-videos',
      'POST /leads/:leadId/intro-videos',
      'PUT /leads/:leadId/intro-videos/:id/script',
      'POST /leads/:leadId/intro-videos/:id/approve',
      'POST /leads/:leadId/intro-videos/:id/retry',
      'DELETE /leads/:leadId/intro-videos/:id',
      'GET /leads/:leadId/intro-videos/:id/file',
      'PUT /leads/:leadId/intro-videos/:id/share',
      'POST /leads/:leadId/intro-videos/:id/use',
      // Keep plain /email in the denied set. Only a specific video reply may pass.
      'GET /leads/:leadId/incoming',
      'GET /leads/:leadId/handoff',
      'GET /leads/:leadId/brand-suggestion',
      'GET /leads/:leadId/contact-plan',
      'GET /sales',
      'GET /leads/:leadId/sales',
      'POST /leads/:leadId/sales/take',
      'POST /leads/:leadId/sales/calls',
      'POST /leads/:leadId/sales/calls/:callId/result',
      'GET /sales/calls/:callId/invite.ics',
      'PUT /leads/:leadId/sales/deal',
      'POST /leads/:leadId/sales/later',
      'GET /leads/:leadId/ai-cost',
      'GET /leads/:leadId/whatsapp',
      'POST /leads/:leadId/whatsapp/opt-in',
      'POST /leads/:leadId/whatsapp/opt-out',
      'POST /leads/:leadId/whatsapp/draft',
      'POST /leads/:leadId/whatsapp/link',
      'GET /assignees',
      'GET /campaigns',
      'GET /campaigns/:id',
      'GET /campaigns/:id/members',
      'GET /campaigns/:id/payback',
      'GET /campaigns/:id/leads',
      'GET /campaigns/:id/form-stats',
      'GET /leads/:leadId/campaigns',
      'GET /templates',
      'GET /templates/:id',
      'GET /templates/:id/revisions',
      'GET /templates/:id/preview',
      'GET /snippets',
      'GET /leads/:leadId/intake',
      'GET /changes',
      'GET /leads/:leadId/dna/changes',
      'GET /today',
      'GET /assistant/actions',
      'GET /approved-answers',
      'POST /assistant/actions/:id/confirm',
      'POST /assistant/actions/:id/cancel',
      'GET /assistant/brief',
      'GET /assistant/suggestions',
      'GET /assistant/status',
      'GET /nba',
      'POST /nba/dismiss',
      'GET /assistant/threads',
      'GET /assistant/threads/:id',
      'DELETE /assistant/threads/:id',
      'DELETE /assistant/threads/:id/state',
      'POST /assistant/messages',
      'POST /assistant/messages/:messageId/feedback',
      'GET /scorecard',
      'GET /scorecard/revenue-targets',
      'GET /revenue/deals',
      'GET /sales/reasons-summary',
      'GET /leads/:leadId/deal-fields',
      'PATCH /leads/:leadId/deal-fields',
      'PATCH /leads/:leadId/sales-next-step',
      'GET /my-tasks',
      'GET /leads/:leadId/tasks',
      'POST /my-tasks',
      'PATCH /my-tasks/:taskId',
      'POST /my-tasks/:taskId/complete',
      'POST /my-tasks/:taskId/reopen',
      'DELETE /my-tasks/:taskId',
      'GET /daily-list',
    ]);

    type StackLayer = {
      route?: { path: string | string[]; methods: Record<string, boolean> };
      handle?: { stack?: StackLayer[] };
    };
    const collected: Array<{ method: Method; routePath: string; rel: string }> = [];
    const walk = (stack: StackLayer[]) => {
      for (const layer of stack) {
        if (layer.route) {
          const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
          const methods = Object.keys(layer.route.methods).filter(
            (m) => layer.route!.methods[m] && ['get', 'post', 'put', 'patch', 'delete'].includes(m),
          ) as Method[];
          for (const routePath of paths) {
            if (
              routePath === '/api/projects/:projectId' ||
              routePath.startsWith('/api/projects/:projectId/')
            ) {
              const rel = routePath.slice('/api/projects/:projectId'.length);
              for (const method of methods) collected.push({ method, routePath, rel });
            }
          }
        } else if (layer.handle?.stack) {
          walk(layer.handle.stack);
        }
      }
    };
    const router = (f.app as unknown as { router: { stack: StackLayer[] } }).router;
    assert.ok(Array.isArray(router?.stack), 'Expected Express 5 app.router.stack');
    walk(router.stack);
    assert.ok(collected.length >= 60, `Expected >= 60 project routes, found ${collected.length}`);

    const denied = collected.filter(
      (r) => !allowlist.has(`${r.method.toUpperCase()} ${r.rel}`),
    );
    assert.ok(denied.length >= 40, `Expected >= 40 denied routes, found ${denied.length}`);

    for (const entry of denied) {
      const url = entry.routePath
        .slice('/api'.length)
        .replace(':projectId', String(p1.id))
        .replace(/:[A-Za-z0-9_]+/g, '1');
      let res = await sales.call(entry.method, url, entry.method === 'get' ? undefined : {});
      // The walk covers more routes than the per-minute API limit: wait out the window once.
      if (res.status === 429) {
        const reset = Number(/t=(\d+)/.exec(String(res.headers['ratelimit'] ?? ''))?.[1] ?? 60);
        await new Promise((resolve) => setTimeout(resolve, (reset + 1) * 1000));
        res = await sales.call(entry.method, url, entry.method === 'get' ? undefined : {});
      }
      assert.equal(
        res.status,
        403,
        `Unlisted route ${entry.method.toUpperCase()} ${entry.routePath} returned ${res.status} (${res.text}) for Sales`,
      );
      assert.equal(res.body.error, 'Sales cannot do this.');
    }
  } finally {
    f.dispose();
  }
});

test('13. workspace admin routes stay closed to Sales with 403', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Workspace Guard');
    const sales = await f.createUser('sales-ws', 'Sales WS', 'sales', salesPassword, [project.id]);
    for (const url of [
      '/users',
      '/admin/team-activity',
      '/settings/llm',
      '/settings/data-audit',
      `/projects/${project.id}/mailbox/settings`,
    ]) {
      const res = await sales.call('get', url);
      assert.equal(res.status, 403, `Expected 403 on ${url}, got ${res.status}: ${res.text}`);
    }
  } finally {
    f.dispose();
  }
});

test('14. Sales GET /api/projects lists only assigned projects', async () => {
  const f = await createFixture();
  try {
    const p1 = await f.createPublishedProject('Visible To Sales');
    const p2 = await f.createPublishedProject('Invisible To Sales');
    const sales = await f.createUser('sales-proj', 'Sales Proj', 'sales', salesPassword, [p1.id]);

    const res = await sales.call('get', '/projects');
    assert.equal(res.status, 200, res.text);
    const ids = (res.body as Project[]).map((p) => p.id);
    assert.deepEqual(ids, [p1.id]);
    assert.ok(!ids.includes(p2.id));
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Send paths & qualification jobs (Tests 15-16)
// ---------------------------------------------------------------------------

test('15. funnel tick blocks an enrollment whose enrolling BDA was changed to Sales, and composer beforeSend also blocks', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Funnel Demote Project');
    await f.configureMailbox(project.id);
    const bda = await f.createUser('funnel-bda', 'Funnel BDA', 'researcher', bdaPassword, [
      project.id,
    ]);
    // This company will enroll in a sequence.
    const lead = await f.addLead(project.id, 'Funnel Lead GmbH');
    confirmAddress(f.db, project.id, lead.id);
    assert.equal(
      (await bda.call('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {})).status,
      200,
    );
    assert.equal(
      (
        await bda.call('post', `/projects/${project.id}/leads/decision`, {
          ids: [lead.id],
          decision: 'QUALIFIED',
        })
      ).status,
      200,
    );

    const createdFunnel = await f.admin('post', `/projects/${project.id}/funnels`, {
      name: 'Outreach Seq',
      steps: sampleSteps,
    });
    assert.equal(createdFunnel.status, 201, createdFunnel.text);
    const funnelId = createdFunnel.body.id as number;
    const activated = await f.admin('patch', `/projects/${project.id}/funnels/${funnelId}`, {
      status: 'ACTIVE',
      revision: createdFunnel.body.revision,
    });
    assert.equal(activated.status, 200, activated.text);

    // BDA enrolls the qualified lead.
    const enrolled = await bda.call(
      'post',
      `/projects/${project.id}/funnels/${funnelId}/enrollments`,
      { lead_ids: [lead.id] },
    );
    assert.equal(enrolled.status, 201, enrolled.text);

    await approveSteps(f.db, f.admin);
    // Manager changes BDA to Sales before the funnel tick runs.
    const demoted = await f.admin('patch', `/users/${bda.id}`, { role: 'sales' });
    assert.equal(demoted.status, 200, demoted.text);

    const due = (
      f.db
        .prepare('SELECT next_send_at FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
        .get(project.id, lead.id) as { next_send_at: number }
    ).next_send_at;
    await f.instance.funnels.tick(due);

    assert.equal(f.messages.length, 0);
    const row = f.db
      .prepare('SELECT status, reason FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
      .get(project.id, lead.id) as { status: string; reason: string };
    assert.equal(row.status, 'BLOCKED');
    assert.equal(row.reason, 'The person who started this sequence can no longer send outreach.');
    const deliveries = (
      f.db.prepare('SELECT COUNT(*) n FROM email_deliveries').get() as { n: number }
    ).n;
    assert.equal(deliveries, 0);
  } finally {
    f.dispose();
  }

  // Also check composer beforeSend when role flips to sales right before delivery.
  let flipToSales = () => {};
  const f2 = await createFixture({
    sendMail: async (_config, message) => {
      flipToSales();
      message.beforeSend?.();
    },
  });
  try {
    const project = await f2.createPublishedProject('Composer Demote Project');
    await f2.configureMailbox(project.id);
    const bda = await f2.createUser('compose-bda', 'Compose BDA', 'researcher', bdaPassword, [
      project.id,
    ]);
    const lead = await f2.addLead(project.id, 'Composer Lead GmbH');
    confirmAddress(f2.db, project.id, lead.id, 'elena@pumpworks.example');
    assert.equal(
      (await bda.call('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {})).status,
      200,
    );
    assert.equal(
      (
        await bda.call('post', `/projects/${project.id}/leads/decision`, {
          ids: [lead.id],
          decision: 'QUALIFIED',
        })
      ).status,
      200,
    );
    flipToSales = () => {
      f2.db.prepare("UPDATE accounts SET role='sales' WHERE id=?").run(bda.id);
    };
    const sendRes = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/email`, {
      to: 'elena@pumpworks.example',
      subject: 'Hello Pump Works',
      body: 'Hello Elena, would a short call about pump bearings be useful?',
    });
    assert.equal(sendRes.status, 409, sendRes.text);
    assert.equal(
      sendRes.body.error,
      'The person who started this sequence can no longer send outreach.',
    );
  } finally {
    f2.dispose();
  }
});

test('16. qualification job stops after the lead in progress when its starter changes to Sales', async () => {
  let enterLead1!: () => void;
  let releaseLead1!: () => void;
  const lead1Entered = new Promise<void>((resolve) => (enterLead1 = resolve));
  const lead1Released = new Promise<void>((resolve) => (releaseLead1 = resolve));
  const judged: string[] = [];

  const controlledAi: Generate = async (config, system, input) => {
    const payload = input as { approved_training?: TrainingSnapshot; lead?: { name: string } };
    if (payload.approved_training && payload.lead) {
      judged.push(payload.lead.name);
      if (payload.lead.name === 'Job Lead One') {
        enterLead1();
        await lead1Released;
      }
    }
    return qualifyAi(config, system, input, { op: 'diagnostic' });
  };

  const f = await createFixture({ generate: controlledAi, runJobs: false });
  try {
    const project = await f.createPublishedProject('Job Stop Project');
    const bda = await f.createUser('job-bda', 'Job BDA', 'researcher', bdaPassword, [project.id]);
    const l1 = await f.addLead(project.id, 'Job Lead One', {
      website: 'https://jobone.example',
    });
    const l2 = await f.addLead(project.id, 'Job Lead Two', {
      website: 'https://jobtwo.example',
    });

    const started = await bda.call('post', `/projects/${project.id}/qualification-jobs`,
      await confirmedBatch(f.instance, f.messages, bda.call, project.id, 2, {
        scope: 'ids', lead_ids: [l1.id, l2.id],
      }),
    );
    assert.equal(started.status, 201, started.text);

    // Step lead 1 into progress, change starter to Sales, then release lead 1 and step again.
    const firstStep = f.instance.qualificationJobs.runNext(project.id);
    try {
      await lead1Entered;
      const demoted = await f.admin('patch', `/users/${bda.id}`, { role: 'sales' });
      assert.equal(demoted.status, 200, demoted.text);
    } finally {
      releaseLead1();
      await firstStep.catch(() => {});
    }
    await f.instance.qualificationJobs.drain(project.id);

    const job = f.db
      .prepare('SELECT status, done, last_error FROM qualification_jobs WHERE project_id=?')
      .get(project.id) as { status: string; done: number; last_error: string };
    assert.equal(job.status, 'STOPPED');
    assert.equal(job.done, 1);
    assert.deepEqual(judged, ['Job Lead One']);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Assignment (Test 17) & No regressions (Test 18)
// ---------------------------------------------------------------------------

test('17. Sales cannot be assigned a lead, is omitted from /assignees, and import with assign_to=sales fails cleanly', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Assign Guard Project');
    const bda = await f.createUser('assign-bda', 'Assign BDA', 'researcher', bdaPassword, [
      project.id,
    ]);
    const sales = await f.createUser('assign-sales', 'Assign Sales', 'sales', salesPassword, [
      project.id,
    ]);
    const lead = await f.addLead(project.id, 'Assign Target GmbH');

    // PUT .../assignment to Sales -> 400.
    const putAssign = await f.admin(
      'put',
      `/projects/${project.id}/leads/${lead.id}/assignment`,
      { account_id: sales.id },
    );
    assert.equal(putAssign.status, 400, putAssign.text);
    assert.equal(
      putAssign.body.error,
      'Sales people take companies from Sales leads, not by assignment.',
    );

    // GET .../assignees omits Sales but includes Manager and BDA.
    const assigneesRes = await f.admin('get', `/projects/${project.id}/assignees`);
    assert.equal(assigneesRes.status, 200, assigneesRes.text);
    const ids = (assigneesRes.body as Array<{ id: number; role: string }>).map((a) => a.id);
    assert.ok(ids.includes(f.adminId));
    assert.ok(ids.includes(bda.id));
    assert.ok(!ids.includes(sales.id));

    // Import with assign_to = Sales -> 400 and nothing imported.
    const csv = Buffer.from('Company Name,Website\nImported One GmbH,https://imp1.example\n');
    const importRes = await f.adminAgent
      .post(`/api/projects/${project.id}/leads/import`)
      .set('Host', f.host!)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', f.adminCsrf)
      .field('assign_to', String(sales.id))
      .attach('file', csv, 'leads.csv');
    assert.equal(importRes.status, 400, importRes.text);
    assert.equal(
      importRes.body.error,
      'Sales people take companies from Sales leads, not by assignment.',
    );
    const count = (
      f.db
        .prepare("SELECT COUNT(*) n FROM leads WHERE project_id=? AND name='Imported One GmbH'")
        .get(project.id) as { n: number }
    ).n;
    assert.equal(count, 0);
  } finally {
    f.dispose();
  }
});

test('18. BDA (researcher) can still research, qualify, take a lead and send email', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('BDA Regression Project');
    await f.configureMailbox(project.id);
    const bda = await f.createUser('reg-bda', 'Regression BDA', 'researcher', bdaPassword, [
      project.id,
    ]);
    const lead = await f.addLead(project.id, 'BDA Target GmbH');

    const researched = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/research`, {});
    assert.equal(researched.status, 200, researched.text);

    const qualified = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {});
    assert.equal(qualified.status, 200, qualified.text);

    confirmAddress(f.db, project.id, lead.id, 'elena@pumpworks.example');
    const marked = await bda.call('post', `/projects/${project.id}/leads/decision`, {
      ids: [lead.id],
      decision: 'QUALIFIED',
    });
    assert.equal(marked.status, 200, marked.text);

    const taken = await bda.call('put', `/projects/${project.id}/leads/${lead.id}/assignment`, {
      account_id: bda.id,
    });
    assert.equal(taken.status, 200, taken.text);

    const sent = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/email`, {
      to: 'elena@pumpworks.example',
      subject: 'Hello from BDA',
      body: 'Hello Elena, we noticed your pump manufacturing line and would like to connect.',
    });
    assert.equal(sent.status, 201, sent.text);
    assert.equal(f.messages.length, 1);
  } finally {
    f.dispose();
  }
});
