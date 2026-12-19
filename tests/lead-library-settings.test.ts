import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { type DriveTransport } from '../server/lead-library-drive';
import { parseDriveFolder } from '../server/lead-library-settings';
import { assertExportCoverage, exportedTables } from '../server/workspace-export';

const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString();
const email = 'library@example.org';
const key = JSON.stringify({ type: 'service_account', client_email: email, private_key: pem });
const path = '/api/lead-library/settings';
const refresh = '/api/lead-library/refresh';
const folder = 'https://drive.google.com/drive/u/0/folders/ab_-01?usp=sharing';
const headers = { 'X-Requested-With': 'Innovista' };
const password = randomBytes(20).toString('hex') + 'Aa1!';
const service = 'Website Development';
const entry = {
  service,
  file: service + '/uae.csv',
  country: 'uae',
  has_contact: true,
  part: null,
  rows: 3,
  bad_rows_dropped: 0,
  bytes: 100,
  sha256: 'a'.repeat(64),
  counts: { '1|A': 2, '?|?': 1 },
};
const csv = {
  name: 'uae.csv',
  id: 'file1',
  mimeType: 'text/csv',
  size: '100',
  sha256Checksum: entry.sha256,
  modifiedTime: '2026-11-01T00:00:00Z',
};
const manifest = {
  version: 1,
  header:
    'country lead_quality priority company_id company_name category industry region city address domain website company_email company_phone size revenue founded contact_name contact_title contact_email contact_phone contact_mobile contact_linkedin contacts_in_library company_linkedin sources'.split(
      ' ',
    ),
  sort: ['lead_quality', 'priority', 'company_name'],
  files: [entry],
  total_rows: 3,
  total_bytes: 100,
};
function screened(value: string) {
  for (const secret of [key, pem.slice(40, 90), 'fake-bearer'])
    assert.ok(!value.includes(secret), 'Credential leaked');
}

async function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'imt-library-'));
  const fake = {
    tokens: 0,
    root: [
      { name: 'manifest.json', id: 'manifest', mimeType: 'application/json' },
      { name: service, id: 'service', mimeType: 'application/vnd.google-apps.folder' },
    ],
    files: [csv, { ...csv, id: 'extra', name: 'extra.csv' }],
    manifest: structuredClone(manifest),
    offline: false,
  };
  const driveTransport: DriveTransport = {
    async request(url, options) {
      if (fake.offline) throw new Error(key);
      const parsed = new URL(url);
      function json(data: unknown) {
        return { url, status: 200, contentType: 'application/json', text: JSON.stringify(data) };
      }
      if (parsed.hostname === 'oauth2.googleapis.com') {
        fake.tokens++;
        return json({ access_token: 'fake-bearer', expires_in: 3600 });
      }
      assert.equal(options?.headers?.Authorization, 'Bearer fake-bearer');
      if (parsed.pathname.endsWith('/manifest')) return json(fake.manifest);
      const q = parsed.searchParams.get('q');
      if (q === "'ab_-01' in parents and trashed = false") return json({ files: fake.root });
      assert.equal(q, "'service' in parents and trashed = false");
      return json({ files: fake.files });
    },
    async stream() {
      throw new Error('Unexpected CSV download');
    },
  };
  const { app, db, secrets } = createApp({ dataDir, runJobs: false, driveTransport });
  t.after(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const admin = request.agent(app);
  const setup = await admin
    .post('/api/auth/setup')
    .set(headers)
    .send({ username: 'manager', name: 'Manager', password })
    .expect(201);
  const auth = { ...headers, 'X-CSRF-Token': setup.body.csrf_token };
  function call(method: 'get' | 'post' | 'put' | 'delete', body?: object, status = 200) {
    const req = admin[method](method === 'post' ? refresh : path).set(auth);
    if (body) req.send(body);
    return req.expect((res) => screened(res.text)).expect(status);
  }
  return { app, db, admin, auth, secrets, call, fake };
}

test('folder IDs and Drive links only', () => {
  assert.equal(parseDriveFolder(folder), 'ab_-01');
  assert.equal(parseDriveFolder('https://drive.google.com/drive/folders/ab_-01/'), 'ab_-01');
  assert.equal(parseDriveFolder('ab_-01'), 'ab_-01');
  for (const bad of [
    'id/child',
    "x' or true",
    folder.replace('.com', '.com.example'),
    folder.replace('https', 'http'),
  ])
    assert.throws(() => parseDriveFolder(bad));
});

test('Manager only, CSRF, encryption, count-only audits, no credentials in errors, responses or exports', async (t) => {
  const { app, admin, db, secrets, auth, call, fake } = await fixture(t);
  await request(app).get(path).expect(401);
  await admin.put(path).set(headers).send({ folder, key }).expect(403);
  await admin
    .post('/api/users')
    .set(auth)
    .send({ name: 'Member', username: 'member', role: 'researcher', password })
    .expect(201);
  const member = request.agent(app);
  const login = await member
    .post('/api/auth/login')
    .set(headers)
    .send({ username: 'member', password })
    .expect(200);
  for (const method of ['get', 'post', 'put', 'delete'] as const) {
    await member[method](method === 'post' ? refresh : path)
      .set({ ...headers, 'X-CSRF-Token': login.body.csrf_token })
      .expect(403);
  }
  await call('put', { folder }, 400);
  await call('put', { folder, key: key.slice(1) }, 400);
  await call('put', { folder, key: key.repeat(20) }, 400);
  assert.equal(fake.tokens, 0);
  const saved = await call('put', { key, folder });
  assert.equal(saved.body.connected, true);
  assert.equal(saved.body.drive_folder_id, 'ab_-01');
  assert.equal(saved.body.service_account_email, email);
  assert.equal(saved.body.last_error, '');
  assert.equal(saved.headers['cache-control'], 'no-store');
  assert.deepEqual(saved.body.summary, {
    files: 1,
    total_rows: 3,
    services: [{ service, rows: 3, countries: 1 }],
    warnings: ['Skipped unlisted CSV ' + service + '/extra.csv'],
  });
  assert.deepEqual((await call('get')).body, saved.body);
  const encrypted = db
    .prepare('SELECT key_secret FROM lead_library_config')
    .pluck()
    .get() as string;
  assert.match(encrypted, /^enc:v1:/);
  assert.equal(secrets.decrypt(encrypted), key);
  assertExportCoverage(db);
  assert.ok(!('lead_library_config' in exportedTables || 'lead_library_files' in exportedTables));
  await call('post');
  assert.equal(fake.tokens, 1);
  await call('put', { folder: 'ab_-01' });
  assert.equal(fake.tokens, 2);
  fake.offline = true;
  assert.ok((await call('post')).body.last_error);
  screened(JSON.stringify(db.prepare('SELECT last_error FROM lead_library_config').get()));
  const removed = await call('delete');
  assert.equal(removed.body.connected, false);
  assert.equal(removed.body.summary.files, 0);
  assert.deepEqual(removed.body.summary.warnings, []);
  assert.equal(db.prepare('SELECT COUNT(*) FROM lead_library_config').pluck().get(), 0);
  const events = db
    .prepare("SELECT * FROM audit_events WHERE action LIKE 'Lead Library %'")
    .all() as { detail: string }[];
  screened(JSON.stringify(events));
  assert.ok(events.length >= 6);
  for (const event of events) {
    const detail = JSON.parse(event.detail);
    assert.deepEqual(Object.keys(detail).sort(), ['files', 'rows', 'warnings']);
    assert.ok(Object.values(detail).every(Number.isInteger));
  }
});

test('duplicate, missing or changed files and broken manifests preserve the last good catalog', async (t) => {
  const { db, call, fake } = await fixture(t);
  const first = (await call('put', { key, folder })).body;
  assert.ok(first.last_refresh_at);
  const read = () => db.prepare('SELECT * FROM lead_library_files').all();
  const before = read();
  async function refused(message: RegExp) {
    const res = await call('post');
    assert.match(res.body.last_error, message);
    assert.equal(res.body.last_refresh_at, first.last_refresh_at);
    assert.deepEqual(res.body.summary, first.summary);
    assert.deepEqual(read(), before);
    assert.equal((await call('get')).body.last_error, res.body.last_error);
  }
  fake.files = [csv, { ...csv, id: 'duplicate' }];
  await refused(/same name/);
  fake.files = [];
  await refused(/missing/);
  fake.files = [{ ...csv, size: '101' }];
  await refused(/size/);
  fake.files = [{ ...csv, sha256Checksum: 'b'.repeat(64) }];
  await refused(/checksum/);
  fake.files = [csv];
  fake.manifest.header.reverse();
  await refused(/invalid/);
  fake.manifest.header.reverse();
  fake.manifest.files[0].counts = { '9|Z': 3 } as unknown as typeof entry.counts;
  await refused(/invalid/);
  fake.manifest = structuredClone(manifest);
  fake.root.push(fake.root[0]);
  await refused(/same name/);
  fake.root.pop();
  fake.files.push({ ...csv, id: 'part2', name: 'uae_part2.csv' });
  fake.manifest.files.push({ ...entry, file: service + '/uae_part2.csv' });
  fake.manifest.total_rows = 6;
  fake.manifest.total_bytes = 200;
  const updated = (await call('post')).body;
  assert.equal(updated.last_error, '');
  assert.deepEqual(updated.summary, {
    files: 2,
    total_rows: 6,
    services: [{ service, rows: 6, countries: 1 }],
    warnings: [],
  });
  await call('post');
  await call('put', { key, folder }, 429);
});
