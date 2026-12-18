import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash } from '../server/database';
import { SANDBOX_GUIDES_ORIGIN } from '../server/guides';

const setting = '/api/settings/guide-book';
const book = '/api/guides/book';
const testGuide = '/api/guides/parity/test-guide';
const csv = '/api/guides/phase-1/test-companies.csv';
const screenshot = '/api/guides/phase-1/img/manager-switcher.png';

function fixture(t: TestContext, origin = 'https://innovista-research-ai.zengineeringapp.com') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-guide-toggle-'));
  const { app, db } = createApp({
    dataDir,
    origin,
    production: true,
    runJobs: false,
    generate: async () => assert.fail('No AI calls'),
    sendMail: async () => assert.fail('No mail'),
  });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const host = new URL(origin).host;
  const anon = (url: string) => request(app).get(url).set('Host', host);
  function session(role: 'admin' | 'researcher' | 'sales') {
    const id = db
      .prepare(
        `INSERT INTO accounts (username,name,password_hash,role,active,password_set,created_at)
       VALUES (?,?,'scrypt:v1:aa:bb',?,1,1,?)`,
      )
      .run(role, role, role, new Date().toISOString()).lastInsertRowid;
    const token = crypto.randomBytes(32).toString('hex');
    const csrf = crypto.randomBytes(32).toString('hex');
    db.prepare(
      'INSERT INTO sessions (token_hash,account_id,csrf_token,expires_at) VALUES (?,?,?,?)',
    ).run(hash(token), id, csrf, Date.now() + 120_000);
    const cookie = 'innovista_session=' + token;
    const write = (method: 'put' | 'post' | 'delete', url: string, csrfToken = csrf) =>
      request(app)
        [method](url)
        .set('Host', host)
        .set('Origin', origin)
        .set('Cookie', cookie)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrfToken);
    return {
      id: Number(id),
      get: (url: string) => anon(url).set('Cookie', cookie),
      put: (enabled: unknown, csrfToken = csrf) => write('put', setting, csrfToken).send({ enabled }),
      startViewAs: (accountId: number) =>
        write('post', '/api/admin/view-as').send({ account_id: accountId }),
      endViewAs: () => write('delete', '/api/admin/view-as'),
    };
  }
  return {
    db,
    anon,
    manager: session('admin'),
    bda: session('researcher'),
    sales: session('sales'),
  };
}

test('only Managers can read or change the default-off setting, with CSRF and audit on change', async (t) => {
  const { db, anon, manager, bda, sales } = fixture(t);
  await anon(setting).expect(401);
  await manager.get(setting).expect(200, { enabled: false });
  for (const member of [bda, sales]) {
    await member.get(setting).expect(403);
    await member.put(true).expect(403);
  }
  await manager.put(true, 'wrong').expect(403);
  await manager.put('true').expect(400);
  for (const enabled of [false, true, true, false]) {
    await manager.put(enabled).expect(200, { enabled });
    await manager.get(setting).expect(200, { enabled });
  }
  const events = db
    .prepare(
      "SELECT actor, detail FROM audit_events WHERE action='settings.guide_book_toggled' ORDER BY id",
    )
    .all();
  assert.deepEqual(events, [
    { actor: 'admin', detail: 'Team guide book switched on.' },
    { actor: 'admin', detail: 'Team guide book switched off.' },
  ]);
  db.prepare('UPDATE sessions SET view_as_account_id=? WHERE account_id=?').run(bda.id, manager.id);
  await manager.put(true).expect(403);
});

test('production serves only reader documents to every signed-in role until switched off', async (t) => {
  const { anon, manager, bda, sales } = fixture(t);
  for (const member of [manager, bda, sales]) {
    assert.equal((await member.get('/api/auth/me')).body.guide_mode, 'off');
    await member.get(book).expect(404);
  }
  await manager.put(true).expect(200);
  assert.equal((await anon('/api/auth/me')).body.guide_mode, 'off');
  for (const url of ['/api/guides', book, screenshot]) await anon(url).expect(401);
  for (const member of [manager, bda, sales]) {
    assert.equal((await member.get('/api/auth/me')).body.guide_mode, 'reader');
    const index = await member.get('/api/guides').expect(200);
    assert.match(index.text, /<h1>Guide book<\/h1>/);
    assert.doesNotMatch(index.text, /test-guide|test-companies|sandbox only|testing guides/i);
    const page = await member.get(book).expect(200).expect('Cache-Control', 'no-store');
    assert.match(page.text, /<strong>Parity Sandbox Test Guide<\/strong>/);
    assert.match(page.text, /href="\/api\/guides\/parity\/user-guide"/);
    assert.doesNotMatch(page.text, /href="[^"]*test-guide/);
    for (const url of [testGuide, testGuide + '.md', '/api/guides/assistant/test-guide', csv]) {
      await member
        .get(url)
        .set('X-Forwarded-Host', new URL(SANDBOX_GUIDES_ORIGIN).host)
        .expect(404);
    }
  }
  const notes = await sales.get('/api/guides/parity/release-notes').expect(200);
  assert.match(notes.text, /Follow the Sandbox Test Guide to tick/);
  assert.doesNotMatch(notes.text, /href="[^"]*test-guide/);
  for (const phase of [
    'parity',
    'assistant',
    ...Array.from({ length: 6 }, (_, i) => 'phase-' + (i + 1)),
  ]) {
    const url = '/api/guides/' + phase + '/user-guide';
    const page = await bda.get(url).expect(200);
    assert.doesNotMatch(page.text, /href="[^"]*(test-guide|test-companies)/);
    await bda.get(url + '.md').expect(200);
    for (const image of page.text.matchAll(/<img [^>]*src="([^"]+)"/g)) {
      await bda
        .get(image[1])
        .expect(200)
        .expect('Content-Type', /image\/png/);
    }
  }
  await manager.put(false).expect(200);
  assert.equal((await sales.get('/api/auth/me')).body.guide_mode, 'off');
  for (const url of ['/api/guides', book, screenshot, '/api/guides/styles.css']) {
    await sales.get(url).expect(404);
  }
});

test('sandbox keeps the full guide library with either setting', async (t) => {
  const { manager, sales, anon } = fixture(t, SANDBOX_GUIDES_ORIGIN);
  for (const enabled of [true, false]) {
    await manager.put(enabled).expect(200);
    assert.equal((await sales.get('/api/auth/me')).body.guide_mode, 'sandbox');
    assert.equal((await anon('/api/auth/me')).body.guide_mode, 'off');
    const page = await sales.get(book).expect(200);
    assert.ok(page.text.includes('href="' + testGuide + '"'));
    for (const url of [testGuide, csv, screenshot]) await sales.get(url).expect(200);
  }
});

test('View as on a non-sandbox install follows guide_book_enabled for /api/auth/me and /api/guides', async (t) => {
  const { db, manager, bda, sales } = fixture(t);

  for (const target of [bda, sales]) {
    await manager.startViewAs(target.id).expect(200);
    const meOff = await manager.get('/api/auth/me').expect(200);
    assert.equal(meOff.body.view_as?.id, target.id);
    assert.equal(meOff.body.guide_mode, 'off');
    for (const url of ['/api/guides', book, testGuide, screenshot]) {
      await manager.get(url).expect(404);
    }
    await manager.endViewAs().expect(200);
  }

  await manager.put(true).expect(200, { enabled: true });
  assert.equal(
    (db.prepare("SELECT value FROM settings WHERE key='guide_book_enabled'").get() as { value: string })
      .value,
    '1',
  );

  for (const target of [bda, sales]) {
    await manager.startViewAs(target.id).expect(200);
    const meOn = await manager.get('/api/auth/me').expect(200);
    assert.equal(meOn.body.view_as?.id, target.id);
    assert.equal(meOn.body.guide_mode, 'reader');

    const index = await manager.get('/api/guides').expect(200);
    assert.match(index.text, /<h1>Guide book<\/h1>/);
    assert.doesNotMatch(index.text, /test-guide|test-companies|sandbox only|testing guides/i);

    const page = await manager.get(book).expect(200).expect('Cache-Control', 'no-store');
    assert.doesNotMatch(page.text, /href="[^"]*test-guide/);
    await manager.get(screenshot).expect(200).expect('Content-Type', /image\/png/);

    for (const url of [testGuide, testGuide + '.md', csv]) {
      await manager
        .get(url)
        .set('X-Forwarded-Host', new URL(SANDBOX_GUIDES_ORIGIN).host)
        .expect(404);
    }
    await manager.put(false).expect(403);
    await manager.endViewAs().expect(200);
  }

  await manager.put(false).expect(200, { enabled: false });
  assert.equal(
    (db.prepare("SELECT value FROM settings WHERE key='guide_book_enabled'").get() as { value: string })
      .value,
    '0',
  );

  for (const target of [bda, sales]) {
    await manager.startViewAs(target.id).expect(200);
    const meDisabled = await manager.get('/api/auth/me').expect(200);
    assert.equal(meDisabled.body.view_as?.id, target.id);
    assert.equal(meDisabled.body.guide_mode, 'off');
    for (const url of ['/api/guides', book, testGuide, screenshot, '/api/guides/styles.css']) {
      await manager.get(url).expect(404);
    }
    await manager.endViewAs().expect(200);
  }
});
