import { approvedDelivery, readyForMail } from './send-gate-fixture';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { parse } from 'csv-parse/sync';
import request from 'supertest';
import { createApp } from '../server/app';
import { now } from '../server/database';
import { assertCanContact, createOutreach } from '../server/outreach';
import { exportAll, assertExportCoverage, exportedTables } from '../server/workspace-export';
import { omittedTables } from '../server/export-projections';
import { indexApolloFile, matchApolloForLead } from '../server/apollo-index';
import { saveProjectAi } from '../server/project-ai';
import { maintainExports } from '../server/workspace-export-routes';

const route = '/api/workspace';
const headers = { 'X-Requested-With': 'Innovista' };
const password = randomBytes(18).toString('hex') + 'Aa1#';
async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-export-'));
  const { app, db, secrets } = createApp({ dataDir: dir, runJobs: false });
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const manager = request.agent(app);
  const setup = await manager
    .post('/api/auth/setup')
    .set(headers)
    .send({ name: 'Workspace Manager', username: 'manager', password })
    .expect(201);
  const token = { ...headers, 'X-CSRF-Token': setup.body.csrf_token };
  const upload = (rows: string | Buffer, filename = 'list.csv') =>
    manager
      .post(route + '/suppressions/import')
      .set(token)
      .attach('file', Buffer.from(rows), filename);
  return { app, db, secrets, dir, manager, token, upload };
}

test('locked exports keep numeric personal LinkedIn identifiers but screen saved phones and company URLs', async (t) => {
  const { db, dir, manager, token } = await fixture(t);
  const project = (await manager.post('/api/projects').set(token).send({ name: 'Workshop' }).expect(201)).body.id;
  const base = '/api/projects/' + project + '/leads';
  const lead = (await manager.post(base).set(token).send({
    name: 'Example Workshop', website: 'https://workshop-tools.de/', contact_phone: '2125550149',
    company_phone: '2125550150',
  }).expect(201)).body;
  const profile = 'https://www.linkedin.com/in/carol-smith-123456789/';
  await manager.post(base + '/' + lead.id + '/contacts').set(token).send({
    name: 'Carol Smith', profile_url: profile + '?utm_source=share#private-fragment', phone: '2125550151',
  }).expect(201);
  const add = db.prepare(`INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,
    email,phone,profile_url,source_url,source_kind,evidence,created_at,created_by)
    VALUES(?,?,?,?,'CEO','management','','',?,?,'website','',?,'Manager')`);
  for (const [i, slug] of ['in/2125550100', 'in/name-2125550149', 'in/name-2125550150',
    'in/name-2125550151', 'in/jane%40private.example', 'company/private-firm-123456789'].entries()) {
    add.run(project, lead.id, 'Person ' + i, 'person ' + i, 'https://linkedin.com/' + slug,
      'https://example.com/2125550149', now());
  }
  const companies = await manager.get(base + '/export').expect(200);
  const contacts = await manager.get(base + '/export?mode=contacts').expect(200);
  const zip = unzipSync(fs.readFileSync(path.join(dir, 'exports', exportAll(db, dir).file_name)));
  const files = [companies.text, contacts.text, strFromU8(zip['lead_contacts.csv'])];
  assert.deepEqual(files.map(text => text.includes(profile)), [true, true, true]);
  for (const text of files)
    assert.doesNotMatch(text, /utm_source|private-fragment|21255501|private\.example|private-firm/);
});

test('the workspace archive cannot bypass a locked contact through the Apollo index', async (t) => {
  const { db, dir, manager, token } = await fixture(t);
  const project = (await manager.post('/api/projects').set(token).send({ name: 'Workshop' }).expect(201)).body.id;
  const lead = (await manager.post('/api/projects/' + project + '/leads').set(token)
    .send({ name: 'Example Workshop', website: 'https://workshop-tools.de/' }).expect(201)).body;
  assert.equal(lead.stage, 'NEW');
  const profile = 'https://www.linkedin.com/in/chris-morgan';
  const rows = [
    'company,website,contact_name,email,phone,linkedin',
    'Example Workshop,https://workshop-tools.de,Chris Morgan,chris@workshop-tools.de,2125550188,' + profile,
    'Other Workshop,https://elsewhere.de,Sam Smith,sam@elsewhere.de,2125550177,',
  ];
  const result = await indexApolloFile(db, 'staff.csv', Buffer.from(rows.join('\n')), 'Manager');
  assert.equal(result.contacts_added, 2);
  assert.equal(matchApolloForLead(db, project, lead.id, 'Manager'), 1);
  assert.deepEqual(db.prepare('SELECT email,phone FROM lead_contacts WHERE project_id=? AND lead_id=?')
    .get(project, lead.id), { email: 'chris@workshop-tools.de', phone: '2125550188' });
  const zip = unzipSync(fs.readFileSync(path.join(dir, 'exports', exportAll(db, dir).file_name)));
  assert.ok(strFromU8(zip['lead_contacts.csv']).includes(profile));
  assert.ok(!Object.hasOwn(zip, 'workspace_apollo_contacts.csv'));
  for (const [name, contents] of Object.entries(zip))
    assert.doesNotMatch(strFromU8(contents), /chris@workshop-tools|sam@elsewhere|2125550188|2125550177/i, name);
});

test('locked company address and LinkedIn copies are screened across archive rows and JSON', async (t) => {
  const { db, dir } = await fixture(t);
  const stamp = now();
  const project = db.prepare('INSERT INTO projects(name,created_at,updated_at) VALUES(?,?,?)')
    .run('Privacy', stamp, stamp).lastInsertRowid;
  const address = '815 Orchid Avenue';
  const linkedin = 'https://www.linkedin.com/company/orchid-industrial';
  const note = 'Visit ' + address + ' or ' + linkedin;
  for (const name of ['New', 'Open']) {
    const id = db.prepare(`INSERT INTO leads(project_id,name,name_key,address,company_linkedin,notes,list_data,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(project, name, name, address, linkedin, note,
        JSON.stringify({ [address]: linkedin, Details: note }), stamp, stamp).lastInsertRowid;
    if (name === 'Open') db.prepare(
      "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(?,?,'NEW','QUALIFIED','Manager',?)",
    ).run(project, id, stamp);
    db.prepare("INSERT INTO lead_intake(project_id,lead_id,how,detail,created_at) VALUES(?,?,'PHONE',?,?)")
      .run(project, id, note, stamp);
  }
  const zip = unzipSync(fs.readFileSync(path.join(dir, 'exports', exportAll(db, dir).file_name)));
  const rows = (name: string) => parse<Record<string, string>>(strFromU8(zip[name]), { columns: true });
  const [locked, open] = rows('leads.csv');
  const [hidden, visible] = rows('lead_intake.csv');
  assert.doesNotMatch(JSON.stringify([locked, hidden]), /orchid/i);
  assert.equal(locked.notes, 'Visit [redacted] or [redacted]');
  assert.equal(hidden.detail, locked.notes);
  assert.equal(JSON.parse(locked.list_data).Details, locked.notes);
  assert.equal(open.address, address);
  assert.equal(open.company_linkedin, linkedin);
  assert.equal(open.notes, note);
  assert.equal(visible.detail, note);
});

test('workspace zip covers the live schema, chunks 5,000 leads, protects spreadsheet cells and omits credentials', async (t) => {
  const { db, dir, token } = await fixture(t);
  assertExportCoverage(db);
  for (const table of ['lead_library_config', 'lead_library_files']) {
    assert.ok(db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get('table', table));
    assert.ok(!(table in exportedTables));
  }
  const stamp = now();
  const project = db
    .prepare('INSERT INTO projects(name,created_at,updated_at) VALUES(?,?,?)')
    .run('Unit', stamp, stamp).lastInsertRowid;
  const lead = db.prepare(
    'INSERT INTO leads(project_id,name,name_key,legacy_json,created_at,updated_at) VALUES(?,?,?,?,?,?)',
  );
  let first = 0;
  db.transaction(() => {
    for (let i = 0; i < 5000; i++) {
      const id = lead.run(
        project,
        i === 0 ? '=HYPERLINK("http://x","y")' : i === 1 ? '@text' : 'Company ' + i,
        'row' + i,
        'legacy-secret',
        stamp,
        stamp,
      ).lastInsertRowid;
      if (!i) first = Number(id);
    }
  })();
  db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run('qualify_threshold', '61');
  db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run('ai_api_key', 'provider-secret');
  db.prepare("INSERT OR REPLACE INTO system_email(id,smtp_password) VALUES(1,'smtp-secret')").run();
  db.prepare(
    "INSERT INTO whatsapp_consents(project_id,lead_id,phone,kind,source,wording,occurred_at,recorded_by_id,recorded_by,recorded_at) VALUES(?,?,'+15551234567','OPT_OUT','OTHER','Stop',?,1,'Manager',?)",
  ).run(project, first, stamp, stamp);
  db.prepare("INSERT INTO unsubscribe_tokens VALUES('unsubscribe-secret','test@x.example')").run();
  db.prepare(
    "INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at) VALUES(?,?,?,?,?,'SENT','Manager',?)",
  ).run(
    project,
    first,
    'test@x.example',
    'Quote',
    'Application\nhttps://demo.example/unsubscribe/abcdefghijklmnopqrstuvwxyz1234567890',
    stamp,
  );
  db.prepare(
    "INSERT INTO email_files(project_id,kind,filename,content_type,size,sha256,data,account_id,created_by,created_at) VALUES(?,'attachment','../unsafe.pdf','application/pdf',3,'digest',?,1,'Manager',?)",
  ).run(project, Buffer.from('PDF'), stamp);
  db.prepare(
    "INSERT INTO whatsapp_suppressions(phone,reason,created_at) VALUES('+15551234567','Opt out',?)",
  ).run(stamp);
  const hash = String(
    db.prepare('SELECT password_hash FROM accounts WHERE username=?').pluck().get('manager'),
  );
  const original = db.prepare.bind(db);
  let pages = 0;
  const mock = t.mock.method(db, 'prepare', (sql: string) => {
    if (/FROM "leads".*LIMIT 1000 OFFSET/i.test(sql)) pages++;
    return original(sql);
  });
  const result = exportAll(db, dir);
  mock.mock.restore();
  assert.ok(pages >= 5);
  const archive = path.join(dir, 'exports', result.file_name);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(archive).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(archive)).mode & 0o777, 0o700);
  }
  const bytes = fs.readFileSync(archive);
  assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(bytes.length, result.bytes);
  const zip = unzipSync(bytes);
  const files = Object.keys(zip);
  assert.deepEqual(
    files.filter((n) => n.endsWith('.csv')).sort(),
    Object.keys(exportedTables)
      .map((n) => n + '.csv')
      .sort(),
  );
  const read = (name: string) => strFromU8(zip[name]);
  const readme = read('README.txt');
  for (const name of files.filter((n) => n.endsWith('.csv'))) {
    const rows = parse(read(name)) as string[][];
    assert.ok(readme.split(/\r?\n/).includes(name + ' — ' + (rows.length - 1) + ' rows'), name);
  }
  assert.match(readme, /leads.csv — 5000 rows/);
  assert.match(read('leads.csv'), /"'=HYPERLINK/);
  assert.match(read('leads.csv'), /"'@text"/);
  assert.match(read('settings.csv'), /qualify_threshold/);
  assert.match(read('email_messages.csv'), /Application/);
  assert.match(read('whatsapp_suppressions.csv'), /'\+15551234567/);
  assert.match(read('whatsapp_consents.csv'), /OPT_OUT/);
  assert.doesNotMatch(
    files.join(','),
    /sessions|request_history|ai_service_attempts|inspection_payloads|unsubscribe_tokens|system_email|workspace_exports/,
  );
  assert.ok(files.every((name) => !name.includes('..')));
  assert.equal(read(files.find((n) => n.startsWith('files/'))!), 'PDF');
  const all = files.map(read).join('\n');
  for (const secret of [
    password,
    hash,
    token['X-CSRF-Token'],
    'legacy-secret',
    'smtp-secret',
    'provider-secret',
    'unsubscribe-secret',
    'abcdefghijklmnopqrstuvwxyz1234567890',
  ])
    assert.ok(!all.includes(secret), 'Protected data leaked');
  db.exec('CREATE TABLE test_unreviewed (secret TEXT)');
  assert.throws(() => assertExportCoverage(db), /test_unreviewed/);
  const partial = 'b'.repeat(48) + '.zip';
  assert.throws(() => exportAll(db, dir, partial), /test_unreviewed/);
  assert.ok(!fs.existsSync(path.join(dir, 'exports', partial)));
  assert.throws(() => exportAll(db, dir, '../unsafe.zip'));
  assert.throws(() => exportAll(db, dir, result.file_name));
  assert.deepEqual(fs.readFileSync(archive), bytes);
});

test('workspace export and suppression are manager-only, protected against cross-site requests and rate limited', async (t) => {
  const { app, manager, db, token, dir } = await fixture(t);
  await request(app)
    .get(route + '/exports')
    .expect(401);
  await manager
    .post(route + '/export')
    .set(headers)
    .expect(403);
  await manager
    .post(route + '/suppressions/import')
    .set(headers)
    .expect(403);
  for (const role of ['researcher', 'sales']) {
    await manager
      .post('/api/users')
      .set(token)
      .send({ username: role, name: 'Team ' + role, role, password })
      .expect(201);
    const member = request.agent(app);
    const login = await member
      .post('/api/auth/login')
      .set(headers)
      .send({ username: role, password })
      .expect(200);
    const csrf = { ...headers, 'X-CSRF-Token': login.body.csrf_token };
    for (const suffix of ['/exports', '/exports/1/download'])
      await member.get(route + suffix).expect(403);
    for (const suffix of ['/export', '/suppressions/import'])
      await member
        .post(route + suffix)
        .set(csrf)
        .expect(403);
  }
  await manager.get(route + '/exports/999/download').expect(404);
  const start = () => manager.post(route + '/export').set(token);
  const {
    body: { id, status },
  } = await start().expect(202);
  assert.equal(status, 'RUNNING');
  await start().expect(409);
  const row = () =>
    db.prepare('SELECT * FROM workspace_exports WHERE id=?').get(id) as {
      status: string;
      file_name: string;
      downloaded_at: string;
      sha256: string;
    };
  for (let i = 0; i < 300 && row().status === 'RUNNING'; i++) await delay(100);
  assert.equal(row().status, 'READY');
  await start().expect(409);
  const list = await manager.get(route + '/exports').expect(200);
  assert.equal(list.body[0].file_name, undefined);
  const link = route + '/exports/' + id + '/download';
  await manager.head(link).expect(200);
  assert.equal(row().downloaded_at, null);
  const result = await manager.get(link).responseType('arraybuffer').expect(200);
  assert.ok(Buffer.isBuffer(result.body));
  assert.equal(result.body.length, Number(result.headers['content-length']));
  assert.ok(unzipSync(result.body)['leads.csv']);
  assert.match(result.headers['content-disposition'], /^attachment/);
  assert.equal(result.headers['x-content-type-options'], 'nosniff');
  assert.equal(createHash('sha256').update(result.body).digest('hex'), row().sha256);
  assert.ok(row().downloaded_at);
  assert.match(row().file_name, /^[a-f0-9]{48}\.zip$/);
  const file = path.join(dir, 'exports', row().file_name);
  db.prepare("UPDATE workspace_exports SET expires_at='2001-01-01T00:00:00.000Z' WHERE id=?").run(
    id,
  );
  const history = await manager.get(route + '/exports').expect(200);
  assert.equal(history.body[0].status, 'EXPIRED');
  await manager.get(link).expect(410);
  assert.equal(fs.existsSync(file), false);
  assert.equal(row().status, 'EXPIRED');
  await manager.get(link).expect(404);
  db.prepare('UPDATE workspace_exports SET created_at=? WHERE id=?').run(
    new Date(Date.now() - 2 * 3600000).toISOString(),
    id,
  );
  for (let i = 3; i <= 4; i++)
    db.prepare(
      "INSERT INTO workspace_exports(requested_by_id,requested_by,status,created_at) VALUES(1,'Manager','FAILED',?)",
    ).run(new Date(Date.now() - i * 3600000).toISOString());
  await start().expect(429);
  assert.equal(
    db
      .prepare(
        "SELECT count(*) FROM audit_events WHERE action IN ('workspace.export_requested','workspace.export_downloaded')",
      )
      .pluck()
      .get(),
    2,
  );
});

test('interruption and expiry cleanup only remove managed files and leave the other files alone', async (t) => {
  const { db, dir, manager } = await fixture(t);
  const root = path.join(dir, 'exports');
  fs.mkdirSync(root, { recursive: true });
  const partial = 'a'.repeat(48) + '.zip';
  fs.writeFileSync(path.join(root, partial), 'broken');
  fs.writeFileSync(path.join(dir, 'keep'), 'keep');
  const put = db.prepare(
    "INSERT INTO workspace_exports(requested_by_id,requested_by,status,created_at,file_name) VALUES(1,'Manager','RUNNING',?,?)",
  );
  const id = put.run(now(), partial).lastInsertRowid;
  await manager.get(route + '/exports/' + id + '/download').expect(404);
  maintainExports(db, dir, true);
  assert.equal(fs.existsSync(path.join(root, partial)), false);
  assert.equal(
    db.prepare('SELECT error FROM workspace_exports WHERE id=?').pluck().get(id),
    'Interrupted',
  );
  put.run(now(), '../keep');
  maintainExports(db, dir, true);
  assert.equal(fs.readFileSync(path.join(dir, 'keep'), 'utf8'), 'keep');
});

test('two installations isolate suppression and validate uploads atomically', async (t) => {
  const a = await fixture(t),
    b = await fixture(t);
  for (const { db } of [a, b])
    for (const name of ['email_suppressions', 'whatsapp_suppressions'])
      assert.equal(
        db
          .prepare('SELECT count(*) FROM ' + name)
          .pluck()
          .get(),
        0,
      );
  const address = 'person@x.example';
  await a.upload('email\n' + (address + '\n').repeat(50001)).expect(400);
  await a.upload(Buffer.alloc(2 * 1024 * 1024 + 1, 65)).expect(400);
  await a.upload('bad\ninvalid\n').expect(400);
  await a.upload('email,email\na@x.example,b@x.example').expect(400);
  await a.upload('email\n"unterminated').expect(400);
  await a.upload(address, 'list.exe').expect(400);
  assert.doesNotThrow(() => assertCanContact(a.db, address));
  await a
    .upload('\ufeffname,Email\n"Doe, Pat",Person@X.EXAMPLE\nB,person@x.example\nC,invalid')
    .expect(200, { added: 1, already: 1, invalid: 1 });
  await a
    .upload(address + '\r\nother@x.example', 'plain.txt')
    .expect(200, { added: 1, already: 1, invalid: 0 });
  assert.throws(() => assertCanContact(a.db, address), /opted out/);
  assert.doesNotThrow(() => assertCanContact(b.db, address));
  for (const item of [a, b]) {
    // Exercise the actual outbound reservation path using an in-memory transport.
    const { db } = item;
    const stamp = now();
    const projectId = Number(
      db
        .prepare("INSERT INTO projects(name,created_at,updated_at) VALUES('Retailers',?,?)")
        .run(stamp, stamp).lastInsertRowid,
    );
    const brand = Number(
      db
        .prepare(
          "INSERT INTO brands(name,created_by,created_at,updated_at) VALUES('Private Supply','Manager',?,?)",
        )
        .run(stamp, stamp).lastInsertRowid,
    );
    const mailbox = Number(
      db
        .prepare(
          "INSERT INTO mailboxes(project_id,brand_id,from_email,smtp_host,smtp_password,created_by,created_at) VALUES(?,?,'manager@retail.example','smtp.example','fixture-only','Manager',?)",
        )
        .run(projectId, brand, stamp).lastInsertRowid,
    );
    const leadId = Number(
      db
        .prepare(
          "INSERT INTO leads(project_id,name,name_key,contact_email,brand_id,created_at,updated_at) VALUES(?,'Outlet','outlet',?,?,?,?)",
        )
        .run(projectId, address, brand, stamp, stamp).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(?,?,'ASSIGNED','QUALIFIED','Manager',?)",
    ).run(projectId, leadId, stamp);
    let sent = 0;
    const transport = createOutreach(
      db,
      async (_cfg, message) => {
        message.beforeSend?.();
        sent++;
      },
      'https://app.example',
    );
    readyForMail(db, projectId, leadId);
    const send = () =>
      transport.send(approvedDelivery(db, {
        projectId,
        leadId,
        to: address,
        actor: 'Manager',
        subject: 'Dealer forms',
        text: 'How are forms reviewed?',
        html: '',
        config: {
          configured: true,
          has_password: true,
          password: '',
          secure: true,
          host: 'smtp.example',
          username: '',
          port: 465,
          project_id: projectId,
          mailbox_id: mailbox,
          brand_id: brand,
          from_name: 'Manager',
          from_email: 'manager@retail.example',
          reply_to: '',
          signature: '',
        },
      }));
    if (item === a) await assert.rejects(send, /opted out/);
    else await send();
    assert.equal(sent, item === a ? 0 : 1);
    const result = exportAll(item.db, item.dir);
    const zip = unzipSync(fs.readFileSync(path.join(item.dir, 'exports', result.file_name)));
    assert.equal(strFromU8(zip['email_suppressions.csv']).includes(address), item === a);
    const events = item.db
      .prepare("SELECT detail FROM audit_events WHERE action='workspace.suppressions_imported'")
      .all();
    assert.equal(events.length, item === a ? 2 : 0);
    assert.doesNotMatch(JSON.stringify(events), /x\.example/);
  }
});

test('unsubscribe import includes both upper boundaries and preserves the original suppression reason', async (t) => {
  const { upload, db } = await fixture(t);
  const email = 'person@x.example';
  const seed = 'Email bounced permanently';
  db.prepare('INSERT INTO email_suppressions (recipient,reason,created_at) VALUES(?,?,?)').run(email, seed, now());
  await upload('email\n' + (email + '\n').repeat(50000)).expect(200, {
    added: 0,
    already: 50000,
    invalid: 0,
  });
  const exact = Buffer.from((email.padEnd(1023) + '\n').repeat(2048));
  assert.equal(exact.length, 2 * 1024 * 1024);
  await upload(exact, 'emails.txt').expect(200, { added: 0, already: 2048, invalid: 0 });
  assert.equal(
    db.prepare('SELECT reason FROM email_suppressions WHERE recipient=?').pluck().get(email),
    seed,
  );
});

test('host export streams the same portable format without a persisted copy, refusing missing installations', async (t) => {
  const { dir } = await fixture(t);
  const run = (root: string) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'scripts/export-all.ts', '--stdout'], {
      env: { ...process.env, INNOVISTA_DATA_DIR: root },
      maxBuffer: 10 * 1024 * 1024,
    });
  const empty = path.join(dir, 'missing');
  assert.notEqual(run(empty).status, 0);
  assert.ok(!fs.existsSync(empty));
  const result = run(dir);
  assert.equal(result.status, 0, result.stderr.toString());
  assert.match(strFromU8(unzipSync(result.stdout)['accounts.csv']), /Workspace Manager/);
  assert.equal(fs.readdirSync(path.join(dir, 'exports')).length, 0);
});

test('workspace export omits project_ai_settings and never leaks workspace or project AI/search keys', async (t) => {
  const { db, secrets, dir } = await fixture(t);
  assertExportCoverage(db);
  assert.ok(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_ai_settings'")
      .get(),
  );
  assert.ok(!('project_ai_settings' in exportedTables));
  assert.ok('project_ai_settings' in omittedTables);

  const stamp = now();
  const projectId = Number(
    db
      .prepare('INSERT INTO projects(name,created_at,updated_at) VALUES(?,?,?)')
      .run('Export AI Project', stamp, stamp).lastInsertRowid,
  );
  const wsKey = 'sk-or-v1-workspace-secret-9001';
  const projApiKey = 'sk-or-v1-project-secret-9002';
  const projTavilyKey = 'tvly-dev-project-secret-9003';
  const projPlacesKey = 'AIzaSyProjectPlacesSecret9004';

  const encWsKey = secrets.encrypt(wsKey);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('api_key',?)").run(encWsKey);

  saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: projApiKey,
      tavily_key: projTavilyKey,
      places_key: projPlacesKey,
      revision: 0,
    },
    { id: 1, name: 'Workspace Manager', role: 'admin' },
  );

  const encRow = db
    .prepare(
      'SELECT api_key, tavily_key, places_key, api_key_fp, tavily_key_fp, places_key_fp FROM project_ai_settings WHERE project_id=?',
    )
    .get(projectId) as {
    api_key: string;
    tavily_key: string;
    places_key: string;
    api_key_fp: string;
    tavily_key_fp: string;
    places_key_fp: string;
  };

  const result = exportAll(db, dir);
  const zip = unzipSync(fs.readFileSync(path.join(dir, 'exports', result.file_name)));
  const files = Object.keys(zip);
  assert.ok(!files.includes('project_ai_settings.csv'));
  const all = files.map((name) => strFromU8(zip[name])).join('\n');
  for (const secret of [
    wsKey,
    encWsKey,
    projApiKey,
    projTavilyKey,
    projPlacesKey,
    encRow.api_key,
    encRow.tavily_key,
    encRow.places_key,
    encRow.api_key_fp,
    encRow.tavily_key_fp,
    encRow.places_key_fp,
    '••••9001',
    '••••9002',
    '••••9003',
    '••••9004',
  ]) {
    assert.ok(!all.includes(secret), `Export leaked protected secret material: ${secret}`);
  }
  assert.ok(
    !strFromU8(zip['audit_events.csv']).includes('openai/gpt-4.1-mini'),
    'Audit export leaked user-supplied model name',
  );
});
