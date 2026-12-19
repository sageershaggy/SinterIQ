import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { crc32 } from 'node:zlib';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createApp } from '../server/app';
import { passwordHash } from '../server/auth';
import { hash, now } from '../server/database';
import { installProjectBrandingSchema } from '../server/project-branding-schema';
import { suggestReadableColour } from '../shared/appearance';

const theme = '/api/workspace/theme';
const publicProfile = '/api/workspace/public';
const projects = '/api/projects';
const branding = { brand_colour: '#0f6e6a', show_stripe: false };
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4////fwAJ+wP9tE6ukQAAAABJRU5ErkJggg==',
  'base64',
);
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8Af3//2Q==',
  'base64',
);

async function fixture(t: TestContext) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-appearance-'));
  const { app, db } = createApp({ dataDir, runJobs: false });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  function session(role: 'admin' | 'researcher' | 'sales') {
    const id = db
      .prepare(
        `INSERT INTO accounts (username,name,password_hash,role,active,password_set,created_at)
       VALUES (?,?,'scrypt:v1:aa:bb',?,1,1,?)`,
      )
      .run(role, role, role, now()).lastInsertRowid;
    const token = randomBytes(32).toString('hex');
    const csrf = randomBytes(32).toString('hex');
    db.prepare(
      'INSERT INTO sessions (token_hash,account_id,csrf_token,expires_at) VALUES (?,?,?,?)',
    ).run(hash(token), id, csrf, Date.now() + 120_000);
    return {
      id: Number(id),
      call: (method: 'get' | 'put' | 'post' | 'delete', url: string) =>
        request(app)
          [method](url)
          .set('Cookie', 'innovista_session=' + token)
          .set('X-Requested-With', 'Innovista')
          .set('X-CSRF-Token', csrf),
    };
  }
  const manager = session('admin');
  const { body: project } = await manager
    .call('post', projects)
    .send({ name: 'Sample' })
    .expect(201);
  const base = projects + '/' + project.id;
  const assign = (id: number) =>
    manager
      .call('put', `/api/users/${id}/projects`)
      .send({ project_ids: [project.id] })
      .expect(200);
  return {
    app,
    db,
    manager,
    bda: session('researcher'),
    sales: session('sales'),
    project,
    base,
    assign,
  };
}

test('the additive migration preserves existing projects and saved branding on restart', (t) => {
  const db = new Database(':memory:');
  t.after(() => {
    db.close();
  });
  db.exec("CREATE TABLE projects (name TEXT); INSERT INTO projects VALUES ('Existing')");
  installProjectBrandingSchema(db);
  assert.deepEqual(db.prepare('SELECT * FROM projects').get(), {
    name: 'Existing',
    brand_colour: null,
    logo: null,
    logo_type: null,
    logo_updated_at: '',
    show_stripe: 1,
  });
  db.exec("UPDATE projects SET brand_colour='#17211E',show_stripe=0");
  installProjectBrandingSchema(db);
  assert.deepEqual(db.prepare('SELECT brand_colour,show_stripe FROM projects').get(), {
    brand_colour: '#17211E',
    show_stripe: 0,
  });
});

test('workspace theme defaults to teal and only valid changes are saved and audited', async (t) => {
  const { app, manager, bda, db } = await fixture(t);
  assert.equal((await request(app).get(publicProfile)).body.theme, 'teal');
  assert.equal((await bda.call('get', '/api/auth/me')).body.workspace_theme, 'teal');
  await manager.call('put', theme).unset('X-CSRF-Token').send({ theme: 'forest' }).expect(403);
  await manager.call('put', theme).send({ theme: 'unknown' }).expect(400);
  await manager.call('put', theme).send({ theme: 'berry' }).expect(200, { theme: 'berry' });
  assert.equal((await request(app).get(publicProfile)).body.theme, 'berry');
  assert.equal((await bda.call('get', '/api/auth/me')).body.workspace_theme, 'berry');
  assert.equal(
    db.prepare("SELECT value FROM settings WHERE key='workspace_theme'").pluck().get(),
    'berry',
  );
  assert.deepEqual(
    db
      .prepare("SELECT actor,detail FROM audit_events WHERE action='workspace.theme_updated'")
      .all(),
    [{ actor: 'admin', detail: 'berry' }],
  );
});

test('login returns the current workspace theme with the new session', async (t) => {
  const { app, manager, bda, db } = await fixture(t);
  const password = randomBytes(20).toString('hex');
  db.prepare('UPDATE accounts SET password_hash=? WHERE id=?').run(
    await passwordHash(password),
    bda.id,
  );
  await manager.call('put', theme).send({ theme: 'berry' }).expect(200);
  const agent = request.agent(app);
  const login = await agent
    .post('/api/auth/login')
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'researcher', password })
    .expect(200);
  assert.equal(login.body.workspace_theme, 'berry');
  assert.equal((await agent.get('/api/auth/me')).body.workspace_theme, login.body.workspace_theme);
});

test('only Managers outside View as can change appearance', async (t) => {
  const { manager, bda, sales, base, assign } = await fixture(t);
  await assign(bda.id);
  await assign(sales.id);
  await manager.call('post', '/api/admin/view-as').send({ account_id: bda.id }).expect(200);
  for (const { call } of [bda, sales, manager]) {
    await call('put', theme).send({ theme: 'forest' }).expect(403);
    await call('put', base + '/branding')
      .send(branding)
      .expect(403);
    await call('put', base + '/logo')
      .attach('logo', png, 'logo.png')
      .expect(403);
    await call('delete', base + '/logo').expect(403);
  }
});

test('project branding validates contrast, normalises colour and leaves training current', async (t) => {
  const {
    manager: { call },
    base,
    project,
    db,
  } = await fixture(t);
  assert.equal(project.brand_colour, null);
  assert.equal(project.show_stripe, true);
  assert.equal(project.has_logo, false);
  assert.equal(project.logo_version, '');
  const save = (brand_colour: string | null) =>
    call('put', base + '/branding').send({ ...branding, brand_colour });
  await save('123456').expect(400);
  await save('#eeeeee').expect(400, {
    error: `This colour is too light for white text. Try ${suggestReadableColour('#eeeeee')}.`,
  });
  const saved = (await save(branding.brand_colour).expect(200)).body;
  assert.equal(saved.revision, project.revision);
  assert.equal(saved.brand_colour, '#0F6E6A');
  assert.equal(saved.show_stripe, false);
  assert.equal(
    db
      .prepare("SELECT project_id FROM audit_events WHERE action='project.branding_updated'")
      .pluck()
      .get(),
    project.id,
  );
  assert.equal((await save(null).expect(200)).body.brand_colour, null);
});

test('logo reads require membership and project payloads carry only logo metadata', async (t) => {
  const {
    manager: { call },
    bda,
    sales,
    base,
    project,
    assign,
    db,
  } = await fixture(t);
  const logo = base + '/logo';
  const upload = (data: Buffer) => call('put', logo).attach('logo', data, 'logo.png');
  await call('get', logo).expect(404);
  await upload(Buffer.from('<svg/>')).expect(400);
  await upload(Buffer.alloc(201 * 1024)).expect(413);
  const wide = Buffer.from(png);
  wide.writeUInt32BE(1201, 16);
  wide.writeUInt32BE(crc32(wide.subarray(12, 29)), 29);
  await upload(wide).expect(400, { error: 'Choose a valid image up to 1,200 pixels wide.' });
  await call('put', base + '/branding')
    .send(branding)
    .expect(200);
  const first = (await upload(png).expect(200)).body;
  assert.ok(first.logo_version);
  const saved = (await upload(png).expect(200)).body;
  assert.notEqual(saved.logo_version, first.logo_version);
  await bda.call('get', logo).expect(404, { error: 'Project not found.' });
  for (const member of [bda, sales]) {
    await assign(member.id);
    const response = await member
      .call('get', logo + '?v=' + saved.logo_version)
      .expect(200)
      .expect('Content-Type', 'image/png')
      .expect('X-Content-Type-Options', 'nosniff')
      .expect('Cache-Control', 'no-store')
      .expect('Content-Security-Policy', "default-src 'none'; sandbox");
    assert.deepEqual(response.body, png);
  }
  const list = (await bda.call('get', projects).expect(200)).body;
  const detail = (await bda.call('get', base).expect(200)).body.project;
  for (const row of [saved, list[0], detail]) {
    assert.equal(row.id, project.id);
    assert.equal(row.brand_colour, '#0F6E6A');
    assert.equal(row.show_stripe, false);
    assert.equal(row.has_logo, true);
    assert.equal(row.logo_version, saved.logo_version);
    for (const key of ['logo', 'logo_type', 'logo_updated_at']) assert.ok(!(key in row));
  }
  const removed = (await call('delete', logo).expect(200)).body;
  assert.equal(removed.has_logo, false);
  assert.notEqual(removed.logo_version, saved.logo_version);
  await call('get', logo).expect(404);
  assert.deepEqual(
    db
      .prepare(
        "SELECT action FROM audit_events WHERE project_id=? AND action LIKE 'project.logo_%' ORDER BY id",
      )
      .pluck()
      .all(project.id),
    ['project.logo_updated', 'project.logo_updated', 'project.logo_removed'],
  );
});

test('logo uploads recheck Manager access after multipart parsing', async (t) => {
  const { app, manager, bda, base, db, project } = await fixture(t);
  const pipe = app.request.pipe;
  let changeAccess: () => void;
  // Multer starts reading the request after the initial access checks.
  t.mock.method(
    app.request,
    'pipe',
    function (this: typeof app.request, ...args: Parameters<typeof pipe>) {
      this.once('data', () => changeAccess());
      return pipe.apply(this, args);
    },
  );
  const upload = (url: string) => manager.call('put', url).attach('logo', png, 'logo.png');
  const projectLogo = base + '/logo';
  const workspaceLogo = '/api/workspace/logo';
  const setRole = db.prepare('UPDATE accounts SET role=? WHERE id=?');
  changeAccess = () => setRole.run('researcher', manager.id);
  await upload(projectLogo).expect(403, { error: 'Administrator access required.' });
  setRole.run('admin', manager.id);

  const viewAs = db.prepare('UPDATE sessions SET view_as_account_id=? WHERE account_id=?');
  changeAccess = () => viewAs.run(bda.id, manager.id);
  await upload(workspaceLogo).expect(403, { error: 'Read-only while viewing as someone else.' });
  viewAs.run(null, manager.id);

  const expired = { error: 'Your session has expired. Please sign in again.' };
  changeAccess = () => db.prepare('UPDATE accounts SET active=0 WHERE id=?').run(manager.id);
  await upload(projectLogo).expect(401, expired);
  db.prepare('UPDATE accounts SET active=1 WHERE id=?').run(manager.id);
  changeAccess = () => db.prepare('DELETE FROM sessions WHERE account_id=?').run(manager.id);
  await upload(workspaceLogo).expect(401, expired);

  assert.equal(db.prepare('SELECT logo FROM projects WHERE id=?').pluck().get(project.id), null);
  assert.equal(db.prepare('SELECT logo FROM workspace_profile WHERE id=1').pluck().get(), null);
});

test('project and workspace logos reject incomplete images and preserve valid uploads', async (t) => {
  const { manager, base } = await fixture(t);
  const invalid = { error: 'Choose a valid image up to 1,200 pixels wide.' };
  const badChecksum = Buffer.from(png);
  badChecksum[41] ^= 1;
  const badFrame = Buffer.from(jpeg);
  badFrame.writeUInt16BE(8, jpeg.indexOf(Buffer.from([0xff, 0xc0])) + 2);
  // The comment contains FF D9, but the image itself has no end marker.
  const truncated = Buffer.concat([jpeg.subarray(0, -2), Buffer.of(0xff, 0xfe, 0, 4, 0xff, 0xd9)]);
  for (const url of [base + '/logo', '/api/workspace/logo']) {
    const upload = (data: Buffer, name: string) =>
      manager.call('put', url).attach('logo', data, name);
    await upload(png, 'logo.png').expect(200);
    await upload(png.subarray(0, 24), 'logo.png').expect(400, invalid);
    await upload(png.subarray(0, -1), 'logo.png').expect(400, invalid);
    await upload(badChecksum, 'logo.png').expect(400, invalid);
    assert.deepEqual((await manager.call('get', url).expect(200)).body, png);
    await upload(jpeg, 'logo.jpg').expect(200);
    await upload(Buffer.concat([jpeg, Buffer.of(0)]), 'logo.jpg').expect(200);
    const padded = Buffer.concat([jpeg, Buffer.of(13, 10)]);
    await upload(padded, 'logo.jpg').expect(200);
    await upload(jpeg.subarray(0, -2), 'logo.jpg').expect(400, invalid);
    await upload(jpeg.subarray(0, -1), 'logo.jpg').expect(400, invalid);
    await upload(truncated, 'logo.jpg').expect(400, invalid);
    await upload(badFrame, 'logo.jpeg').expect(400, invalid);
    assert.deepEqual((await manager.call('get', url).expect(200)).body, padded);
  }
});

test('archived projects refuse branding and logo changes', async (t) => {
  const {
    manager: { call },
    base,
  } = await fixture(t);
  await call('post', base + '/archive').expect(200);
  await call('put', base + '/branding')
    .send(branding)
    .expect(409);
  await call('put', base + '/logo')
    .attach('logo', png, 'logo.png')
    .expect(409);
  await call('delete', base + '/logo').expect(409);
});
