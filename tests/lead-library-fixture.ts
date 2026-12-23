import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, PassThrough } from 'node:stream';
import { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../server/app';
import { nameKey, websiteKey } from '../server/database';
import type { DriveTransport } from '../server/lead-library-drive';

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

async function fixture(t: TestContext, overrides: Partial<Parameters<typeof createApp>[0]> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'imt-find-'));
  const files = new Map<string, Buffer>();
  const calls: { id: string; range?: string; signal?: AbortSignal; deadline?: number }[] = [];
  const fake = { changed: false, quota: false, drop: 0, hold: false, short: false, reset: false };
  const metadataDeadlines: (number | undefined)[] = [];
  const driveTransport: DriveTransport = {
    async request(url, opts) {
      const id = new URL(url).pathname.split('/').at(-1)!;
      if (id !== 'token') metadataDeadlines.push(opts?.deadline);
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
      if (fake.reset) {
        fake.reset = false;
        throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
      }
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
  const options = {
    dataDir,
    runJobs: false,
    driveTransport,
    clock: () => Date.parse(date),
    ...overrides,
  };
  const { app, db, secrets, bulkImports, qualificationJobs } = createApp(options);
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
      if (!['FINDING', 'ADDING'].includes(status.body.status)) return status.body;
      await delay(10);
    }
    throw new Error('Lead Library job timed out');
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
    secrets,
    bulkImports,
    qualificationJobs,
    admin,
    auth,
    db,
    options,
    file,
    lead,
    ledger,
    calls,
    metadataDeadlines,
    person,
    start,
    wait,
    cancel,
    offsets,
    commitCursor,
    fake,
  };
}

export { cap, catalog, date, filters, first, fixture, jobs, line };
