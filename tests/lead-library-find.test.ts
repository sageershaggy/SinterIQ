import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../server/app';
import { nameKey, websiteKey } from '../server/database';
import type { DriveTransport } from '../server/lead-library-drive';
import { sweepLibraryJobs } from '../server/lead-library-jobs';
import { assertExportCoverage, exportedTables } from '../server/workspace-export';

const header =
  'country lead_quality priority company_id company_name category industry region city address domain website company_email company_phone size revenue founded contact_name contact_title contact_email contact_phone contact_mobile contact_linkedin contacts_in_library company_linkedin sources'.split(
    ' ',
  );
const key = JSON.stringify({
  type: 'service_account',
  client_email: 'test@example.org',
  private_key: generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString(),
});
const password = randomBytes(18).toString('hex') + 'Aa1!';
const headers = { 'X-Requested-With': 'Innovista' };
const jobs = '/api/projects/1/lead-library/jobs';
const catalog = '/api/lead-library/catalog';
const cap = '/api/lead-library/settings/daily-cap';
const filters = {
  service: 'Web',
  countries: ['uk'],
  contact: 'with',
  quality: [1, 2],
  priority: ['A', 'B'],
  target: 10,
  include_overlaps: false,
};
const date = '2026-12-19T23:30:00.000Z';
const sha = 'a'.repeat(64);
function line(id: number, extra: Record<string, string> = {}) {
  const row: Record<string, string> = {
    company_name: 'Firm ' + id,
    company_id: 'C' + id,
    lead_quality: '1 - good',
    priority: 'A - high',
    country: 'UK',
    city: 'Leeds',
    industry: 'Metal',
    contact_title: 'Owner',
    contact_email: 'test' + id + '@example.org',
    domain: 'example' + id + '.org',
    ...extra,
  };
  return header.map((k) => '"' + (row[k] ?? '').replaceAll('"', '""') + '"').join(',') + '\r\n';
}
const first = header.join(',') + '\r\n';

async function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'imt-find-'));
  const files = new Map<string, Buffer>();
  const calls: { id: string; range?: string; signal?: AbortSignal; deadline?: number }[] = [];
  const fake = { changed: false, quota: false, drop: 0, hold: false, short: false };
  const driveTransport: DriveTransport = {
    async request(url) {
      const id = new URL(url).pathname.split('/').at(-1)!;
      const data =
        id === 'token'
          ? { access_token: 'test', expires_in: 3600 }
          : {
              id,
              name: id + '.csv',
              modifiedTime: fake.changed ? '2026-12-20T00:00:00Z' : date,
              size: String(files.get(id)!.length),
              sha256Checksum: sha,
              trashed: false,
            };
      return { url, status: 200, contentType: 'application/json', text: JSON.stringify(data) };
    },
    async stream(url, opts) {
      const id = new URL(url).pathname.split('/').at(-1)!;
      const range = opts?.headers?.Range;
      const offset = Number(range?.match(/\d+/)?.[0] ?? 0);
      calls.push({ id, range, signal: opts?.signal, deadline: opts?.deadline });
      if (fake.quota)
        return {
          status: 403,
          headers: {},
          body: Readable.from([
            Buffer.from(
              JSON.stringify({ error: { errors: [{ reason: 'downloadQuotaExceeded' }] } }),
            ),
          ]),
        };
      const bytes = files.get(id)!;
      let body: Readable = Readable.from([bytes.subarray(offset)]);
      if (fake.hold) {
        body = new PassThrough();
        opts?.signal?.addEventListener('abort', () => body.destroy(new Error('cancelled')), {
          once: true,
        });
      } else if (fake.drop && !offset) {
        body = Readable.from(
          (async function* () {
            yield bytes.subarray(0, fake.drop);
            await delay(10);
            if (fake.short) return;
            throw new Error('private provider data');
          })(),
        );
      }
      return {
        status: range ? 206 : 200,
        headers: {
          'content-range': 'bytes ' + offset + '-' + (bytes.length - 1) + '/' + bytes.length,
        },
        body,
      };
    },
  };
  const options = { dataDir, runJobs: false, driveTransport, clock: () => Date.parse(date) };
  const { app, db, secrets } = createApp(options);
  t.after(() => {
    if (db.open) db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const admin = request.agent(app);
  const setup = await admin
    .post('/api/auth/setup')
    .set(headers)
    .send({ username: 'manager', name: 'Manager', password })
    .expect(201);
  const auth = { ...headers, 'X-CSRF-Token': setup.body.csrf_token };
  for (const name of ['Local', 'Shared', 'Hidden'])
    db.prepare('INSERT INTO projects(name,created_at,updated_at) VALUES(?,?,?)').run(
      name,
      date,
      date,
    );
  db.prepare(
    "INSERT INTO lead_library_config VALUES(1,'root','test@example.org',?,?,'Manager',?,'')",
  ).run(secrets.encrypt(key), date, date);
  function file(id: string, lines: string[], country = 'uk', withContact = true, heading = first) {
    const bytes = Buffer.from(heading + lines.join(''));
    files.set(id, bytes);
    db.prepare(
      `INSERT INTO lead_library_files
      (drive_file_id,service,file_name,country,has_contact,rows,bytes,sha256,counts_json,drive_modified_at)
      VALUES(?,'Web',?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      id + '.csv',
      country,
      +withContact,
      lines.length,
      bytes.length,
      sha,
      JSON.stringify({ '1|A': lines.length }),
      date,
    );
  }
  function lead(name: string, site: string, project = 1) {
    const website = 'https://' + site;
    return Number(
      db
        .prepare(
          `INSERT INTO leads(project_id,name,name_key,website,website_key,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?)`,
        )
        .run(project, name, nameKey(name), website, websiteKey(website), date, date)
        .lastInsertRowid,
    );
  }
  function ledger(project: number, company: string, lead: number | null = null) {
    const job = db
      .prepare(
        `INSERT INTO lead_library_jobs(project_id,started_by,status,filters_json,target,include_overlaps,started_at,updated_at)
      VALUES(?,1,'DONE','{}',1,0,?,?)`,
      )
      .run(project, date, date).lastInsertRowid;
    db.prepare('INSERT INTO lead_library_ledger VALUES(?,?,?,?,?)').run(
      project,
      company,
      lead,
      job,
      date,
    );
  }
  async function person(role: 'researcher' | 'sales') {
    await admin
      .post('/api/users')
      .set(auth)
      .send({ username: role, name: role, role, password })
      .expect(201);
    const agent = request.agent(app);
    const logged = await agent
      .post('/api/auth/login')
      .set(headers)
      .send({ username: role, password })
      .expect(200);
    const id = db.prepare('SELECT id FROM accounts WHERE username=?').pluck().get(role) as number;
    for (const project of [1, 2])
      db.prepare('INSERT INTO project_members VALUES(?,?,?,?)').run(project, id, 'Manager', date);
    return { agent, id, auth: { ...headers, 'X-CSRF-Token': logged.body.csrf_token } };
  }
  async function start(input: object = {}, agent = admin, token = auth) {
    return (
      await agent
        .post(jobs)
        .set(token)
        .send({ ...filters, ...input })
        .expect(202)
    ).body.id as number;
  }
  async function wait(id: number, agent = admin) {
    for (let i = 0; i < 200; i++) {
      const status = await agent.get(jobs + '/' + id).expect(200);
      if (status.body.status !== 'FINDING') return status.body;
      await delay(10);
    }
    throw new Error('Find timed out');
  }
  const cancel = (id: number) =>
    admin
      .post(jobs + '/' + id + '/cancel')
      .set(auth)
      .expect(200);
  const offsets = (id: number) =>
    JSON.parse(
      db
        .prepare('SELECT offsets_json FROM lead_library_jobs WHERE project_id=1 AND id=?')
        .pluck()
        .get(id) as string,
    );
  function commitCursor(id: number) {
    db.prepare(
      `INSERT INTO lead_library_cursors VALUES(1,@service,@drive_file_id,@filter_sig,@byte_offset,@rows_read,@drive_modified_at,@updated_at)`,
    ).run({ ...offsets(id)[0], updated_at: date });
  }
  return {
    app,
    admin,
    auth,
    db,
    options,
    file,
    lead,
    ledger,
    calls,
    person,
    start,
    wait,
    cancel,
    offsets,
    commitCursor,
    fake,
  };
}

test('spread by file size in rows, carry a shortfall, filter both file types and abort exactly at target', async (t) => {
  const f = await fixture(t);
  f.file('big', [
    line(2, { lead_quality: '5' }),
    line(3, { priority: 'C' }),
    line(4, { city: 'London' }),
    line(5, { industry: 'Other' }),
    line(6, { industry: 'Other', category: 'metals' }),
    line(7, { priority: 'B', lead_quality: '2 - fair' }),
    line(8),
    line(9),
  ]);
  f.file(
    'small',
    [line(1, { country: 'Ireland', domain: '' }), line(10, { country: 'Ireland' })],
    'ie',
    false,
  );
  const picker = (await f.admin.get(catalog).expect(200)).body;
  assert.equal(picker.remaining, null);
  assert.equal(picker.services[0].countries[0].website_only, 2);
  const job = await f.wait(
    await f.start({
      countries: ['uk', 'ie'],
      contact: 'both',
      target: 4,
      text: { city: 'EEd', industry: 'MeT' },
    }),
  );
  assert.equal(job.status, 'READY', job.last_error);
  assert.deepEqual(
    f.calls.map((c) => c.id),
    ['small', 'big'],
  );
  assert.ok(f.calls[1].signal?.aborted);
  assert.ok(f.calls[1].deadline! > Date.parse(date) + 120000);
  assert.equal(job.scanned, 9);
  assert.equal(job.fresh, 4);
  assert.deepEqual(
    job.preview.map((p: { name: string }) => p.name),
    ['Firm 10', 'Firm 6', 'Firm 7', 'Firm 8'],
  );
  assert.equal(job.quality[2], 1);
  assert.ok(!JSON.stringify(job).includes('@example.org'));
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM leads').pluck().get(), 0);
  await f.cancel(job.id);
  const website = await f.wait(await f.start({ countries: ['uk', 'ie'], contact: 'website_only' }));
  assert.equal(website.fresh, 1);
  assert.equal(f.calls.length, 3);
});

test('UTF-8, quoted newlines and CRLF resume on the exact boundary, signature and modified time reset', async (t) => {
  const f = await fixture(t);
  const a = line(1, { company_name: 'Café, "Office"', industry: 'Tools\nMetal' });
  f.file('uk', [a, line(2), line(3)]);
  const one = await f.wait(await f.start({ target: 1 }));
  assert.equal(one.status, 'READY', one.last_error);
  const end = Buffer.byteLength(first + a);
  assert.equal(f.offsets(one.id)[0].byte_offset, end);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM lead_library_cursors').pluck().get(), 0);
  f.commitCursor(one.id);
  await f.cancel(one.id);
  const two = await f.wait(await f.start({ target: 2, quality: [2, 1] }));
  assert.equal(f.calls[1].range, 'bytes=' + end + '-');
  assert.equal(two.preview[0].name, 'Firm 2');
  assert.equal(f.offsets(two.id)[0].rows_read, 3);
  await f.cancel(two.id);
  const three = await f.wait(await f.start({ quality: [1] }));
  assert.equal(f.calls[2].range, undefined);
  assert.equal(three.fresh, 3);
  await f.cancel(three.id);
  f.db.exec("UPDATE lead_library_cursors SET drive_modified_at='old'");
  assert.equal((await f.wait(await f.start())).fresh, 3);
  assert.equal(f.calls[3].range, undefined);
});

test('strict project dedupe, ledger tombstones, ambiguous matches, internal duplicates and suppression counts', async (t) => {
  const f = await fixture(t);
  const existing = f.lead('One', 'one.org');
  f.lead('Two', 'two.org');
  f.ledger(1, 'C1', existing);
  f.db
    .prepare(
      `INSERT INTO lead_field_history
    (project_id,lead_id,field,previous_value,new_value,origin,changed_at,changed_by)
    VALUES(1,?,'name','','Original','import',?,'Manager')`,
    )
    .run(existing, date);
  f.db.prepare('UPDATE leads SET archived_at=? WHERE project_id=1 AND id=?').run(date, existing);
  const gone = f.lead('Deleted', 'gone.org');
  f.ledger(1, 'C2', gone);
  f.db.prepare('DELETE FROM leads WHERE project_id=1 AND id=?').run(gone);
  f.db
    .exec(`INSERT INTO email_suppressions(recipient,reason,created_at) VALUES('test6@example.org','stop','now');
    INSERT INTO email_bounces(recipient,source,created_at) VALUES('test7@example.org','SMTP','now')`);
  f.file('uk', [
    line(1),
    line(2),
    line(3, { company_name: 'One GmbH' }),
    line(4, { website: 'www.two.org/path' }),
    line(5, { company_name: 'Two', domain: 'one.org' }),
    'bad,line\r\n',
    line(6),
    line(7),
    line(8, { company_id: 'C6' }),
    line(9, { company_name: 'Firm 7 Ltd' }),
    line(10, { domain: 'example6.org' }),
    line(11, { company_name: 'ORIGINAL' }),
  ]);
  const job = await f.wait(await f.start());
  assert.equal(job.status, 'READY', job.last_error);
  assert.equal(job.already_in_project, 5);
  assert.equal(job.deleted_before, 1);
  assert.equal(job.ambiguous, 1);
  assert.equal(job.skipped, 3);
  assert.equal(job.failed, 1);
  assert.equal(job.fresh, 2);
  assert.equal(job.blocked_contacts, 2);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM email_suppressions').pluck().get(), 1);
});

test('domain and company ID overlaps stay separate, with live viewer visibility and no hidden details', async (t) => {
  const f = await fixture(t);
  const bda = await f.person('researcher');
  f.lead('Private', 'example1.org', 3);
  f.ledger(3, 'C2');
  const visible = f.lead('Reachable', 'example3.org', 2);
  f.ledger(2, 'C3', visible);
  f.file('uk', [line(1), line(2), line(3), line(4), line(5)]);
  const id = await f.start({ include_overlaps: true, target: 4 }, bda.agent, bda.auth);
  const job = await f.wait(id, bda.agent);
  assert.equal(job.status, 'READY', job.last_error);
  assert.equal(job.fresh, 2);
  assert.equal(job.overlaps, 3);
  assert.equal(job.overlap.hidden, 2);
  assert.deepEqual(job.overlap.projects, [{ id: 2, name: 'Shared', count: 1 }]);
  assert.doesNotMatch(JSON.stringify(job), /Hidden|Private|example1.org/);
  const manager = await f.wait(id);
  assert.equal(manager.overlap.hidden, 0);
  assert.equal(
    manager.overlap.projects.find((p: { name: string }) => p.name === 'Hidden').count,
    2,
  );
  assert.equal(manager.preview.length, 4);
  assert.equal(manager.preview[0].name, 'Firm 1');
  f.db
    .prepare(
      `INSERT INTO lead_status_events
    (project_id,lead_id,from_status,to_status,created_by,created_at)
    VALUES(2,?,'PROPOSAL','WON','Manager',?)`,
    )
    .run(visible, date);
  const protectedResult = await f.wait(id, bda.agent);
  assert.equal(protectedResult.overlap.details[0].restricted, true);
  assert.equal(protectedResult.overlap.details[0].projects[0].won, true);
  assert.equal(protectedResult.preview.length, 2);
  f.db.exec('DELETE FROM project_members WHERE project_id=2');
  assert.equal((await f.wait(id, bda.agent)).overlap.hidden, 3);
  await f.cancel(id);
  const excluded = await f.wait(await f.start());
  assert.equal(excluded.overlaps, 3);
  assert.equal(excluded.preview.length, 2);
});

test('workspace-day cap clamps only BDAs, role and membership guards precede search, both active locks hold', async (t) => {
  const f = await fixture(t);
  f.file('uk', [line(1), line(2), line(3)]);
  const bda = await f.person('researcher');
  const sales = await f.person('sales');
  await sales.agent.get(catalog).expect(403);
  await sales.agent.post(jobs).set(sales.auth).send(filters).expect(403);
  await bda.agent.post(jobs.replace('/1/', '/3/')).set(bda.auth).send(filters).expect(404);
  await bda.agent.get(cap).expect(403);
  await bda.agent.put(cap).set(bda.auth).send({ lead_library_bda_daily_cap: 9 }).expect(403);
  assert.equal((await f.admin.get(cap)).body.lead_library_bda_daily_cap, 5000);
  await f.admin.put(cap).set(f.auth).send({ lead_library_bda_daily_cap: 5 }).expect(200);
  f.db.exec("INSERT OR REPLACE INTO settings VALUES('workspace_time_zone','Asia/Dubai')");
  f.db.prepare("INSERT INTO lead_library_usage VALUES(?,'2026-12-20',3)").run(bda.id);
  assert.equal((await bda.agent.get(catalog)).body.remaining, 2);
  const job = await f.wait(await f.start({}, bda.agent, bda.auth), bda.agent);
  assert.equal(job.target, 2);
  assert.equal(job.fresh, 2);
  await f.admin.post(jobs).set(f.auth).send(filters).expect(409);
  const other = jobs.replace('/1/', '/2/');
  await bda.agent.post(other).set(bda.auth).send(filters).expect(409);
  await bda.agent.get(other + '/' + job.id).expect(404);
  await f.cancel(job.id);
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_library_candidates').pluck().get(), 0);
  f.db.exec('UPDATE lead_library_usage SET companies_added=5');
  await bda.agent.post(jobs).set(bda.auth).send(filters).expect(409);
  assert.equal((await f.wait(await f.start())).fresh, 3);
});

test('restart fails interrupted work, expires old results, retains recent previews until hourly sweep', async (t) => {
  const f = await fixture(t);
  f.file('uk', [line(1)]);
  const ready = await f.wait(await f.start());
  f.db
    .exec(`INSERT INTO lead_library_jobs(project_id,started_by,status,filters_json,target,include_overlaps,started_at,updated_at)
    VALUES(2,1,'FAILED','{}',1,0,'then','then')`);
  await f.person('researcher');
  f.db.exec(`UPDATE lead_library_jobs SET started_by=2,status='FINDING' WHERE project_id=2;
    UPDATE lead_library_jobs SET ready_at='2026-12-17T01:00:00.000Z' WHERE project_id=1`);
  f.db.close();
  const { db } = createApp(f.options);
  try {
    assertExportCoverage(db);
    const interrupted = db
      .prepare('SELECT status,last_error FROM lead_library_jobs WHERE project_id=2')
      .get() as { status: string; last_error: string };
    assert.equal(interrupted.status, 'FAILED');
    assert.match(interrupted.last_error, /restarted/);
    assert.equal(
      db.prepare('SELECT status FROM lead_library_jobs WHERE project_id=1').pluck().get(),
      'EXPIRED',
    );
    assert.equal(db.prepare('SELECT count(*) FROM lead_library_candidates').pluck().get(), 0);
    db.prepare(
      "UPDATE lead_library_jobs SET status='READY',ready_at=? WHERE project_id=1 AND id=?",
    ).run(date, ready.id);
    sweepLibraryJobs(db, Date.parse(date) + 23 * 3600000);
    assert.equal(
      db.prepare('SELECT status FROM lead_library_jobs WHERE project_id=1').pluck().get(),
      'READY',
    );
    sweepLibraryJobs(db, Date.parse(date) + 24 * 3600000);
    assert.equal(
      db.prepare('SELECT status FROM lead_library_jobs WHERE project_id=1').pluck().get(),
      'EXPIRED',
    );
  } finally {
    db.close();
  }
});

test('project delete discovers jobs, candidates, ledger and cursors but leaves workspace usage and other projects', async (t) => {
  const f = await fixture(t);
  f.file('uk', [line(1)]);
  f.ledger(1, 'previous');
  f.ledger(2, 'other');
  f.db.prepare('INSERT INTO lead_library_usage VALUES(1,?,3)').run(date);
  const job = await f.wait(await f.start());
  f.commitCursor(job.id);
  assertExportCoverage(f.db);
  assert.equal(exportedTables.lead_library_ledger, 'company_id,lead_id,project_id,job_id,added_at');
  for (const suffix of ['jobs', 'candidates', 'usage', 'cursors'])
    assert.ok(!('lead_library_' + suffix in exportedTables));
  const removed = await f.admin
    .delete('/api/projects/1')
    .set(f.auth)
    .send({ confirm_name: 'Local' })
    .expect(200);
  for (const suffix of ['jobs', 'candidates', 'ledger', 'cursors'])
    assert.ok(removed.body.removed['lead_library_' + suffix] > 0);
  assert.equal(f.db.prepare('SELECT company_id FROM lead_library_ledger').pluck().get(), 'other');
  assert.equal(f.db.prepare('SELECT companies_added FROM lead_library_usage').pluck().get(), 3);
  assert.deepEqual(f.db.pragma('foreign_key_check'), []);
});

test('metadata changes, Drive quota, bad headers and unparseable files fail cleanly', async (t) => {
  const f = await fixture(t);
  await f.admin.post(jobs).set(f.auth).send(filters).expect(409);
  f.file('uk', [line(1)], 'uk', true, 'wrong,header\n');
  f.fake.changed = true;
  const changed = await f.wait(await f.start());
  assert.equal(changed.status, 'FAILED');
  assert.match(changed.last_error, /refresh/);
  assert.equal(f.calls.length, 0);
  f.fake.changed = false;
  f.fake.quota = true;
  assert.match((await f.wait(await f.start())).last_error, /Google has limited downloads/);
  f.fake.quota = false;
  assert.match((await f.wait(await f.start())).last_error, /parsed/);
  f.db.exec('DELETE FROM lead_library_files');
  f.file('broken', ['"secret content\r\n']);
  const bad = await f.wait(await f.start());
  assert.equal(bad.status, 'FAILED');
  assert.doesNotMatch(bad.last_error, /secret/);
  f.db.exec('DELETE FROM lead_library_config');
  await f.admin.post(jobs).set(f.auth).send(filters).expect(409);
});

test('dropped download resumes at a complete record and cancel aborts a pending download', async (t) => {
  const f = await fixture(t);
  f.file('uk', [line(1), line(2), line(3)]);
  const end = Buffer.byteLength(first + line(1));
  f.fake.drop = end + 17;
  const job = await f.wait(await f.start());
  assert.equal(job.fresh, 3, job.last_error);
  assert.equal(job.scanned, 3);
  assert.equal(f.calls[1].range, 'bytes=' + end + '-');
  await f.cancel(job.id);
  f.fake.short = true;
  const resumed = await f.wait(await f.start());
  assert.equal(resumed.fresh, 3);
  assert.equal(resumed.scanned, 3);
  assert.equal(f.calls[3].range, 'bytes=' + end + '-');
  await f.cancel(resumed.id);
  f.fake.hold = true;
  const id = await f.start();
  await f.cancel(id);
  assert.ok(f.calls[4].signal?.aborted);
  assert.equal((await f.wait(id)).status, 'CANCELLED');
});

test('lost membership between batches fails the job and discards staged contacts', async (t) => {
  const f = await fixture(t);
  const bda = await f.person('researcher');
  f.file(
    'uk',
    Array.from({ length: 301 }, (_, i) => line(i)),
  );
  f.db.exec(`CREATE TEMP TRIGGER revoke_after_batch AFTER INSERT ON lead_library_candidates
    WHEN NEW.seq=300 BEGIN DELETE FROM project_members WHERE project_id=1; END`);
  const job = await f.wait(await f.start({ target: 301 }, bda.agent, bda.auth));
  assert.equal(job.status, 'FAILED');
  assert.match(job.last_error, /access/);
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_library_candidates').pluck().get(), 0);
  await bda.agent.get(jobs + '/' + job.id).expect(404);
});

test('cross-batch collisions, progress boundary, bounded preview and ten starts per hour', async (t) => {
  const f = await fixture(t);
  const rows = Array.from({ length: 500 }, (_, i) => line(i));
  rows.push(line(501, { company_id: 'C499' }));
  for (let i = 502; i <= 5000; i++) rows.push(line(i, { priority: 'C' }));
  rows.push(line(5001));
  f.file('uk', rows);
  const job = await f.wait(await f.start({ target: 501 }));
  assert.equal(job.scanned, 5001);
  assert.equal(job.fresh, 501);
  assert.equal(job.skipped, 1);
  assert.equal(job.preview.length, 20);
  await f.cancel(job.id);
  for (let i = 1; i < 10; i++) await f.cancel(await f.start({ target: 1 }));
  await f.admin.post(jobs).set(f.auth).send(filters).expect(429);
});
