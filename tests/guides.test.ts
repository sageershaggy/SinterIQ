import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash } from '../server/database';
import {
  SANDBOX_GUIDES_ORIGIN,
  isSandboxGuidesOrigin,
  renderGuideMarkdown,
} from '../server/guides';
import type { Generate } from '../server/ai';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

const SANDBOX_ORIGIN = 'https://imt.sb.zengineeringapp.com';
const SANDBOX_HOST = 'imt.sb.zengineeringapp.com';
const PROD_ORIGIN = 'https://innovista-research-ai.zengineeringapp.com';
const teamGuides = [
  ['/api/guides/book', '<h3 id="your-daily-routine">Your daily routine</h3>'],
  ['/api/guides/parity/user-guide', '<h1 id="chapter-1-manager">Chapter 1: Manager</h1>'],
  ['/api/guides/parity/test-guide', 'IMT sandbox test guide'],
  ['/api/guides/parity/release-notes', 'Sales Team Release Notes'],
] as const;
const teamGuidePaths = [
  ...teamGuides.map(([url]) => url),
  '/api/guides/parity',
  '/api/guides/parity/user-guide.md',
  '/api/guides/parity/test-guide.md',
  '/api/guides/parity/release-notes.md',
];

// Valid 1x1 transparent PNG bytes (for offline fixture tests).
const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const adminPassword = 'Disposable-guides-admin-2026';
const bdaPassword = 'Disposable-guides-bda-2026';
const salesPassword = 'Disposable-guides-sales-2026';

type RoleUser = {
  id: number;
  agent: ReturnType<typeof request.agent>;
  csrf: string;
  get: (url: string) => request.Test;
  post: (url: string, body?: object) => request.Test;
};

async function createGuideFixture(options?: {
  origin?: string;
  production?: boolean;
  guidesDir?: string;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-guides-'));
  const origin = options && 'origin' in options ? options.origin : SANDBOX_ORIGIN;
  const host = origin ? new URL(origin).host : '127.0.0.1:3000';
  const instance = createApp({
    dataDir: dir,
    origin,
    production: options?.production ?? false,
    guidesDir: options?.guidesDir,
    generate: noAi,
    sendMail: async () => undefined,
    runJobs: false,
  });

  const makeAgentHelper = (
    agent: ReturnType<typeof request.agent>,
    csrf: string,
    id: number,
  ): RoleUser => ({
    id,
    agent,
    csrf,
    get: (url) => agent.get(url).set('Host', host),
    post: (url, body) => {
      const req = agent
        .post(url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? req : req.send(body);
    },
  });

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', host)
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Sandbox Manager',
      username: 'sb-manager',
      password: adminPassword,
    });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeAgentHelper(
    adminAgent,
    setup.body.csrf_token as string,
    setup.body.user.id as number,
  );

  const createRoleUser = async (
    username: string,
    name: string,
    role: 'researcher' | 'sales',
    password: string,
  ): Promise<RoleUser> => {
    const created = await admin.post('/api/users', { username, name, password, role });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .send({ username, password });
    assert.equal(login.status, 200, login.text);
    return makeAgentHelper(
      agent,
      login.body.csrf_token as string,
      created.body.id as number,
    );
  };

  const bda = await createRoleUser('sb-bda', 'Sandbox BDA', 'researcher', bdaPassword);
  const sales = await createRoleUser('sb-sales', 'Sandbox Sales', 'sales', salesPassword);

  const anonGet = (url: string) => request(instance.app).get(url).set('Host', host);

  return {
    app: instance.app,
    db: instance.db,
    host,
    admin,
    bda,
    sales,
    anonGet,
    dispose: () => {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function createTempGuidesDir() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-guides-files-'));
  const guidesDir = path.join(parent, 'guides');
  fs.mkdirSync(path.join(guidesDir, 'phase-1', 'img', 'nested'), { recursive: true });
  fs.mkdirSync(path.join(guidesDir, 'phase-3'), { recursive: true });
  fs.mkdirSync(path.join(guidesDir, 'phase-7'), { recursive: true });
  fs.mkdirSync(path.join(guidesDir, 'phase-0'), { recursive: true });
  fs.mkdirSync(path.join(guidesDir, 'parity', 'img'), { recursive: true });
  fs.writeFileSync(path.join(guidesDir, 'parity', 'img', 'private.png'), VALID_PNG);
  fs.writeFileSync(path.join(guidesDir, 'parity', 'test-companies.csv'), 'private');
  fs.writeFileSync(path.join(guidesDir, 'phase-1', 'release-notes.md'), '# Private');

  // Secret outside guides root (traversal target).
  fs.writeFileSync(path.join(parent, 'secret.txt'), 'TOP_SECRET_VALUE_DO_NOT_LEAK', 'utf8');

  // Unreviewed files that must never be listed or served.
  fs.writeFileSync(path.join(guidesDir, 'README.md'), '# Unreviewed root readme', 'utf8');
  fs.writeFileSync(path.join(guidesDir, 'internal-notes.md'), 'Internal secret notes', 'utf8');
  fs.writeFileSync(path.join(guidesDir, 'phase-1', 'draft.md'), '# Unreviewed draft', 'utf8');
  fs.writeFileSync(path.join(guidesDir, 'phase-1', 'notes.txt'), 'Scratch notes', 'utf8');
  fs.writeFileSync(path.join(guidesDir, 'phase-1', 'script.sh'), '#!/bin/sh\necho hi\n', 'utf8');
  fs.writeFileSync(
    path.join(guidesDir, 'phase-1', 'img', 'debug.html'),
    '<script>alert(1)</script>',
    'utf8',
  );
  fs.writeFileSync(
    path.join(guidesDir, 'phase-1', 'img', 'fake.png'),
    'not actually png bytes',
    'utf8',
  );
  fs.writeFileSync(path.join(guidesDir, 'phase-1', 'img', 'nested', 'pic.png'), VALID_PNG);
  fs.writeFileSync(
    path.join(guidesDir, 'phase-3', 'unreviewed-only.md'),
    '# Not on allowlist',
    'utf8',
  );
  fs.writeFileSync(
    path.join(guidesDir, 'phase-7', 'user-guide.md'),
    '# Out-of-range phase 7',
    'utf8',
  );
  fs.writeFileSync(
    path.join(guidesDir, 'phase-0', 'user-guide.md'),
    '# Out-of-range phase 0',
    'utf8',
  );

  // Allowlisted files in phase-1.
  fs.writeFileSync(path.join(guidesDir, 'phase-1', 'img', 'valid-shot.png'), VALID_PNG);
  fs.writeFileSync(
    path.join(guidesDir, 'phase-1', 'test-companies.csv'),
    'company_name,website\nAcme Test,https://acme.example.com\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(guidesDir, 'phase-1', 'test-guide.md'),
    [
      '# Phase 1 Test Guide',
      '',
      'Use [`test-companies.csv`](test-companies.csv) for testing.',
      '',
      '| ID | Role | Steps |',
      '|---|---|---|',
      '| 1.1 | Manager | Check (`Manager \\| BDA \\| Sales`) with `<script>alert(1)</script>` |',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(guidesDir, 'phase-1', 'user-guide.md'),
    [
      '# Safe <script>alert("h1")</script> Guide',
      '',
      'Raw HTML <script>alert(1)</script> and <img src=x onerror=alert(1)> and <svg onload=alert(1)>.',
      'Inline **strong <tag>**, *italic*, and `code <company> & "quotes"`.',
      '',
      '> Safety note with <b>raw</b> text.',
      '',
      '1. First item',
      '   - Nested bullet',
      '2. Second item',
      '',
      '![Safe "alt" <tag>](img/valid-shot.png)',
      '![External pixel](https://evil.example/pixel.png)',
      '![Traversal image](../../secret.png)',
      '',
      'Links: [CSV](test-companies.csv), [Bad JS](javascript:alert(1)), [External](https://evil.example/phish), [Plan](../../plans/task.md).',
      '',
      '```text',
      '<script>inside-code-block</script>',
      '```',
    ].join('\n'),
    'utf8',
  );

  return {
    parent,
    guidesDir,
    cleanup: () => fs.rmSync(parent, { recursive: true, force: true }),
  };
}

test('1. exact sandbox origin helper accepts only https://imt.sb.zengineeringapp.com', () => {
  assert.equal(SANDBOX_GUIDES_ORIGIN, 'https://imt.sb.zengineeringapp.com');
  assert.equal(isSandboxGuidesOrigin('https://imt.sb.zengineeringapp.com'), true);
  assert.equal(isSandboxGuidesOrigin('https://imt.sb.zengineeringapp.com/'), true);
  assert.equal(isSandboxGuidesOrigin('https://innovista-research-ai.zengineeringapp.com'), false);
  assert.equal(isSandboxGuidesOrigin('http://imt.sb.zengineeringapp.com'), false);
  assert.equal(isSandboxGuidesOrigin('https://imt.sb.zengineeringapp.com:8443'), false);
  assert.equal(isSandboxGuidesOrigin('https://imt.sb.zengineeringapp.com.evil.com'), false);
  assert.equal(isSandboxGuidesOrigin('https://sub.imt.sb.zengineeringapp.com'), false);
  assert.equal(isSandboxGuidesOrigin('http://127.0.0.1:3000'), false);
  assert.equal(isSandboxGuidesOrigin(''), false);
  assert.equal(isSandboxGuidesOrigin(undefined), false);
});

test('2. anonymous requests to /api/guides and assets are refused with 401', async () => {
  const f = await createGuideFixture({ origin: SANDBOX_ORIGIN });
  try {
    const paths = [
      ...teamGuidePaths,
      '/api/guides',
      '/api/guides/styles.css',
      '/api/guides/phase-1/user-guide',
      '/api/guides/phase-1/user-guide.md',
      '/api/guides/phase-1/test-guide',
      '/api/guides/phase-1/test-guide.md',
      '/api/guides/phase-1/test-companies.csv',
      '/api/guides/phase-1/img/manager-switcher.png',
    ];
    for (const p of paths) {
      const res = await f.anonGet(p);
      assert.equal(res.status, 401, `${p} expected 401, got ${res.status}`);
      assert.ok(!res.text.includes('IMT Phase 1'), `${p} leaked guide text to anonymous caller`);
    }
  } finally {
    f.dispose();
  }
});

test('3. all three signed-in roles (Manager, BDA, Sales) and View-as access /api/guides on sandbox', async () => {
  const f = await createGuideFixture({ origin: SANDBOX_ORIGIN });
  try {
    for (const [label, user] of [
      ['Manager', f.admin],
      ['BDA', f.bda],
      ['Sales', f.sales],
    ] as const) {
      const index = await user.get('/api/guides');
      assert.equal(index.status, 200, `${label} index failed: ${index.text}`);
      assert.match(index.headers['content-type'] || '', /text\/html/i);
      assert.equal(index.headers['cache-control'], 'no-store');
      assert.equal(index.headers['x-content-type-options'], 'nosniff');
      assert.ok(index.text.includes('Testing guides'), `${label} index missing title`);
      assert.ok(index.text.includes('/api/guides/styles.css'), `${label} missing local stylesheet`);
      assert.ok(index.text.includes('/api/guides/phase-1/user-guide'), `${label} missing phase-1 user guide`);
      assert.ok(index.text.includes('/api/guides/phase-1/test-guide'), `${label} missing phase-1 test guide`);
      assert.ok(index.text.includes('/api/guides/phase-1/test-companies.csv'), `${label} missing phase-1 csv`);
      assert.ok(index.text.includes('/api/guides/phase-2/user-guide'), `${label} missing phase-2 user guide`);
      assert.ok(index.text.includes('/api/guides/phase-2/test-guide'), `${label} missing phase-2 test guide`);
      assert.ok(!/<script/i.test(index.text), `${label} index must contain zero script tags`);
      assert.ok(index.text.includes('Team Guide Book'));
      assert.ok(index.text.includes('id="parity"'));
      for (const [url, content] of teamGuides) {
        assert.ok(index.text.includes(`href="${url}"`), `${label} missing ${url}`);
        const page = await user.get(url);
        assert.equal(page.status, 200, `${label} ${url}`);
        assert.match(page.headers['content-type'], /text\/html/i);
        assert.equal(page.headers['cache-control'], 'no-store');
        assert.equal(page.headers['x-content-type-options'], 'nosniff');
        assert.equal(page.headers['referrer-policy'], 'no-referrer');
        assert.ok(page.text.includes('/api/guides/styles.css'));
        assert.ok(page.text.includes(content), `${url} missing ${content}`);
        assert.doesNotMatch(page.text, /<script|<h[1-6]>/i);
      }

      const css = await user.get('/api/guides/styles.css');
      assert.equal(css.status, 200, `${label} styles.css failed`);
      assert.match(css.headers['content-type'] || '', /text\/css/i);
      assert.ok(!/https?:\/\//i.test(css.text), 'styles.css must not reference external resources');
      assert.ok(!/@import/i.test(css.text), 'styles.css must not use @import');

      const guide = await user.get('/api/guides/phase-1/user-guide');
      assert.equal(guide.status, 200, `${label} phase-1 user-guide failed`);
      assert.match(guide.headers['content-type'] || '', /text\/html/i);
      assert.ok(guide.text.includes('IMT Phase 1 Team Guide'));
    }

    const parity = await f.sales.get('/api/guides/parity');
    assert.equal(parity.status, 302);
    assert.equal(parity.headers.location, '/api/guides#parity');
    const notes = await f.bda.get('/api/guides/parity/release-notes.md');
    assert.equal(notes.status, 200);
    assert.match(notes.headers['content-disposition'], /attachment; filename="parity-release-notes.md"/);

    // Manager in View-as mode can still read guides (GET is read-only).
    const viewAsStart = await f.admin.post('/api/admin/view-as', { account_id: f.sales.id });
    assert.equal(viewAsStart.status, 200, viewAsStart.text);
    const viewedGuides = await f.admin.get('/api/guides');
    assert.equal(viewedGuides.status, 200, viewedGuides.text);
  } finally {
    f.dispose();
  }
});

test('reader access excludes unreferenced PNGs, code examples and test-only phases', async () => {
  const tmp = createTempGuidesDir();
  const f = await createGuideFixture({ origin: PROD_ORIGIN, guidesDir: tmp.guidesDir });
  try {
    const phase = path.join(tmp.guidesDir, 'phase-1');
    fs.writeFileSync(path.join(phase, 'img', 'private.png'), VALID_PNG);
    fs.appendFileSync(path.join(phase, 'user-guide.md'), '\n`![Example](img/private.png)`\n');
    fs.writeFileSync(path.join(tmp.guidesDir, 'phase-3', 'test-guide.md'), '# Tests only');
    await f.admin.agent.put('/api/settings/guide-book').set('Host', f.host)
      .set('X-Requested-With', 'Innovista').set('X-CSRF-Token', f.admin.csrf)
      .send({ enabled: true }).expect(200);
    const index = await f.sales.get('/api/guides').expect(200);
    assert.doesNotMatch(index.text, /phase-3|Tests only/);
    await f.sales.get('/api/guides/phase-3').expect(404);
    await f.sales.get('/api/guides/phase-1/img/valid-shot.png').expect(200);
    await f.sales.get('/api/guides/phase-1/img/private.png').expect(404);
    fs.writeFileSync(path.join(phase, 'user-guide.md'), 'New ![Screenshot](img/private.png)');
    await f.sales.get('/api/guides/phase-1/img/valid-shot.png').expect(404);
    await f.sales.get('/api/guides/phase-1/img/private.png').expect(200);
    const login = await request(f.app).post('/api/auth/login').set('Host', f.host)
      .set('X-Requested-With', 'Innovista').send({ username: 'sb-sales', password: salesPassword });
    assert.equal(login.body.guide_mode, 'reader');
  } finally {
    f.dispose();
    tmp.cleanup();
  }
});

test('4. non-sandbox origins default to 404 even for signed-in users and spoofed request headers', async () => {
  const nonSandboxOrigins: Array<string | undefined> = [
    PROD_ORIGIN,
    'http://imt.sb.zengineeringapp.com',
    'https://imt.sb.zengineeringapp.com.evil.com',
    'https://staging.zengineeringapp.com',
    undefined,
  ];

  for (const origin of nonSandboxOrigins) {
    const f = await createGuideFixture({ origin });
    try {
      for (const user of [f.admin, f.bda, f.sales]) {
        const res = await user
          .get('/api/guides')
          .set('X-Forwarded-Host', SANDBOX_HOST)
          .set('X-Original-Host', SANDBOX_HOST)
          .set('Forwarded', `host=${SANDBOX_HOST};proto=https`);
        assert.equal(
          res.status,
          404,
          `origin=${String(origin)} must return 404, got ${res.status}`,
        );
      }

      const subPaths = [
        ...teamGuidePaths,
        '/api/guides/styles.css',
        '/api/guides/phase-1/user-guide',
        '/api/guides/phase-1/user-guide.md',
        '/api/guides/phase-1/test-companies.csv',
        '/api/guides/phase-1/img/manager-switcher.png',
      ];
      for (const p of subPaths) {
        const res = await f.admin
          .get(p)
          .set('X-Forwarded-Host', SANDBOX_HOST);
        assert.equal(res.status, 404, `origin=${String(origin)} ${p} expected 404`);
      }

      // Anonymous still gets 401 on non-sandbox (auth gate before 404).
      const anon = await f.anonGet('/api/guides');
      assert.equal(anon.status, 401);
    } finally {
      f.dispose();
    }
  }
});

test('5. real guides render embedded local screenshots, responsive tables, CSV and Markdown downloads', async () => {
  const f = await createGuideFixture({ origin: SANDBOX_ORIGIN });
  try {
    // Phase 1 user guide embeds local screenshots
    const p1User = await f.bda.get('/api/guides/phase-1/user-guide');
    assert.equal(p1User.status, 200, p1User.text);
    assert.ok(
      p1User.text.includes('src="/api/guides/phase-1/img/manager-switcher.png"'),
      'phase-1 user guide should embed manager-switcher.png',
    );
    assert.ok(
      p1User.text.includes('<div class="table-wrap"><table>'),
      'phase-1 user guide should wrap tables in responsive .table-wrap',
    );
    assert.ok(!/<script/i.test(p1User.text));

    // Local screenshot binary response
    const img = await f.bda.get('/api/guides/phase-1/img/manager-switcher.png');
    assert.equal(img.status, 200);
    assert.match(img.headers['content-type'] || '', /image\/png/i);
    assert.equal(img.headers['x-content-type-options'], 'nosniff');
    assert.ok(Buffer.isBuffer(img.body));
    assert.deepEqual(
      img.body.subarray(0, 8),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    // Phase 2 user guide embeds its screenshots
    const p2Img = await f.sales.get('/api/guides/phase-2/img/bda-inbox.png');
    assert.equal(p2Img.status, 200);
    assert.match(p2Img.headers['content-type'] || '', /image\/png/i);

    // Phase 1 test guide links CSV and renders escaped pipe cleanly in table cell
    const p1Test = await f.admin.get('/api/guides/phase-1/test-guide');
    assert.equal(p1Test.status, 200);
    assert.ok(
      p1Test.text.includes('href="/api/guides/phase-1/test-companies.csv"'),
      'test guide should rewrite relative test-companies.csv link',
    );
    assert.ok(
      p1Test.text.includes('<code>Manager | BDA | Sales</code>'),
      'escaped pipe in markdown table cell should stay inside one cell',
    );

    // CSV download
    const csv = await f.sales.get('/api/guides/phase-1/test-companies.csv');
    assert.equal(csv.status, 200);
    assert.match(csv.headers['content-type'] || '', /text\/csv/i);
    assert.match(
      csv.headers['content-disposition'] || '',
      /attachment;\s*filename="phase-1-test-companies\.csv"/i,
    );
    assert.equal(csv.headers['x-content-type-options'], 'nosniff');
    assert.ok(csv.text.includes('company_name,website'));
    assert.ok(csv.text.includes('Cedar Smile Dental Clinic'));

    // Markdown downloads
    const md = await f.bda.get('/api/guides/phase-1/user-guide.md');
    assert.equal(md.status, 200);
    assert.match(md.headers['content-type'] || '', /text\/markdown/i);
    assert.match(
      md.headers['content-disposition'] || '',
      /attachment;\s*filename="phase-1-user-guide\.md"/i,
    );
    assert.ok(md.text.startsWith('# IMT Phase 1 Team Guide'));

    const testMd = await f.bda.get('/api/guides/phase-2/test-guide.md');
    assert.equal(testMd.status, 200);
    assert.match(testMd.headers['content-type'] || '', /text\/markdown/i);
    assert.match(
      testMd.headers['content-disposition'] || '',
      /attachment;\s*filename="phase-2-test-guide\.md"/i,
    );
    assert.ok(testMd.text.startsWith('# IMT Phase 2 Sandbox Test Guide'));
  } finally {
    f.dispose();
  }
});

test('6. strict allowlist refuses traversal, arbitrary paths, invalid PNGs, and unreviewed files', async () => {
  const tmp = createTempGuidesDir();
  const f = await createGuideFixture({ origin: SANDBOX_ORIGIN, guidesDir: tmp.guidesDir });
  try {
    // Index exposes only phase-1 (never phase-3 with unreviewed-only, phase-0, phase-7, or README)
    const index = await f.admin.get('/api/guides');
    assert.equal(index.status, 200);
    assert.ok(index.text.includes('phase-1'));
    assert.ok(!index.text.includes('phase-3'));
    assert.ok(!index.text.includes('phase-7'));
    assert.ok(!index.text.includes('phase-0'));
    assert.ok(!index.text.includes('README'));
    assert.ok(!index.text.includes('draft.md'));
    assert.ok(!index.text.includes('internal-notes'));
    assert.doesNotMatch(index.text, /id="(?:book|parity)"/);

    // Valid allowlisted image succeeds
    const validImg = await f.admin.get('/api/guides/phase-1/img/valid-shot.png');
    assert.equal(validImg.status, 200);

    // Every disallowed / traversal / unreviewed path returns 404 without leaking secrets
    const refusedPaths = [
      '/api/guides/README.md',
      '/api/guides/book',
      '/api/guides/book/user-guide',
      '/api/guides/imt-guide-book.md',
      '/api/guides/parity/test-companies.csv',
      '/api/guides/parity/img/private.png',
      '/api/guides/parity/..%2Fsecret.txt',
      '/api/guides/phase-1/release-notes',
      '/api/guides/phase-1/release-notes.md',
      '/api/guides/internal-notes.md',
      '/api/guides/phase-1/draft.md',
      '/api/guides/phase-1/draft',
      '/api/guides/phase-1/notes.txt',
      '/api/guides/phase-1/script.sh',
      '/api/guides/phase-1/img/debug.html',
      '/api/guides/phase-1/img/fake.png',
      '/api/guides/phase-1/img/nested/pic.png',
      '/api/guides/phase-1/img/..%2Fuser-guide.md',
      '/api/guides/phase-1/img/..%2F..%2Fsecret.txt',
      '/api/guides/phase-1/%2e%2e%2fsecret.txt',
      '/api/guides/%2e%2e/secret.txt',
      '/api/guides/phase-1/..%5C..%5Csecret.txt',
      '/api/guides/phase-1/img/valid-shot.png%00.txt',
      '/api/guides/phase-0/user-guide',
      '/api/guides/phase-7/user-guide',
      '/api/guides/phase-7/user-guide.md',
      '/api/guides/phase-3/unreviewed-only.md',
      '/api/guides/phase-3/user-guide',
      '/api/guides/plans/imt-v2/phase-1/task-01.md',
    ];
    for (const p of refusedPaths) {
      const res = await f.admin.get(p);
      assert.equal(res.status, 404, `${p} expected 404, got ${res.status}`);
      assert.ok(!res.text.includes('TOP_SECRET_VALUE_DO_NOT_LEAK'), `${p} leaked secret`);
      assert.ok(!res.text.includes('Unreviewed'), `${p} leaked unreviewed content`);
    }

    // Symlink pointing outside guidesDir must also be refused when the OS allows creating symlinks.
    const symlinkTarget = path.join(tmp.parent, 'outside.png');
    fs.writeFileSync(symlinkTarget, VALID_PNG);
    const symlinkPath = path.join(tmp.guidesDir, 'phase-1', 'img', 'escape-link.png');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(symlinkTarget, symlinkPath);
      symlinkCreated = true;
    } catch {
      // Unprivileged Windows environments may disallow symlinks.
    }
    if (symlinkCreated) {
      const escaped = await f.admin.get('/api/guides/phase-1/img/escape-link.png');
      assert.equal(escaped.status, 404, 'symlink escaping guidesDir must be refused');
    }
  } finally {
    f.dispose();
    tmp.cleanup();
  }
});

test('7. markdown rendering safely escapes raw HTML and blocks external resources and javascript: links', async () => {
  const tmp = createTempGuidesDir();
  const f = await createGuideFixture({ origin: SANDBOX_ORIGIN, guidesDir: tmp.guidesDir });
  try {
    const res = await f.bda.get('/api/guides/phase-1/user-guide');
    assert.equal(res.status, 200, res.text);
    const html = res.text;

    // Zero raw HTML / XSS / external URLs
    assert.ok(!/<script/i.test(html), 'must not emit <script>');
    assert.ok(
      !/<[^>]*\bon(?:error|load)\s*=/i.test(html),
      'must not emit inline event handler attributes on any HTML tag',
    );
    assert.ok(!/<svg/i.test(html), 'must not emit <svg>');
    assert.ok(!/javascript:/i.test(html), 'must not emit javascript: href');
    assert.ok(!/evil\.example/i.test(html), 'must not emit external URLs');
    assert.ok(!/href="[^"]*\.\./i.test(html), 'must not emit traversal href');
    assert.ok(!/src="[^"]*\.\./i.test(html), 'must not emit traversal img src');

    // Escaped plain text is preserved
    assert.ok(html.includes('&lt;script&gt;alert(&quot;h1&quot;)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(html.includes('&lt;svg onload=alert(1)&gt;'));
    assert.ok(html.includes('&lt;b&gt;raw&lt;/b&gt;'));

    // Safe Markdown constructs render cleanly
    assert.ok(html.includes('<strong>strong &lt;tag&gt;</strong>'));
    assert.ok(html.includes('<em>italic</em>'));
    assert.ok(html.includes('<code>code &lt;company&gt; &amp; &quot;quotes&quot;</code>'));
    assert.ok(html.includes('<blockquote>'));
    assert.ok(html.includes('<ol>'));
    assert.ok(html.includes('<ul>'));
    assert.ok(html.includes('<pre><code>&lt;script&gt;inside-code-block&lt;/script&gt;</code></pre>'));
    assert.ok(
      html.includes(
        '<img src="/api/guides/phase-1/img/valid-shot.png" alt="Safe &quot;alt&quot; &lt;tag&gt;" loading="lazy">',
      ),
    );
    assert.ok(html.includes('<a href="/api/guides/phase-1/test-companies.csv" download>CSV</a>'));

    // Also verify table cell escaping on test-guide
    const testRes = await f.bda.get('/api/guides/phase-1/test-guide');
    assert.equal(testRes.status, 200);
    assert.ok(!/<script/i.test(testRes.text));
    assert.ok(testRes.text.includes('<code>&lt;script&gt;alert(1)&lt;/script&gt;</code>'));
  } finally {
    f.dispose();
    tmp.cleanup();
  }
});

test('8. renderGuideMarkdown handles ordered list start offsets and escapes quotes in attributes', () => {
  const html = renderGuideMarkdown(
    '1. One\n\n![Shot](img/step-1.png)\n\n3. Three\n4. Four\n',
    'phase-2',
  );
  assert.ok(html.includes('<ol>'));
  assert.ok(html.includes('<ol start="3">'));
  assert.ok(html.includes('src="/api/guides/phase-2/img/step-1.png"'));
});

test('guide heading ids strip punctuation and stay unique across levels and blockquotes', () => {
  const html = renderGuideMarkdown(
    "# What's new?\n## Same\n### Same\n> #### Same\n##### Same\n###### !!!",
    'book',
  );
  assert.deepEqual(
    Array.from(html.matchAll(/<h[1-6] id="([^"]+)">/g), (match) => match[1]),
    ['whats-new', 'same', 'same-2', 'same-3', 'same-4', 'section'],
  );
});

test('9. AccountMenu uses the server guide mode for visibility and label', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = fs.readFileSync(path.join(repoRoot, 'src', 'AccountMenu.tsx'), 'utf8');
  assert.ok(source.includes("mode !== 'off' &&"));
  assert.ok(source.includes("mode === 'sandbox' ? 'Testing guides' : 'Guide book'"));
  assert.ok(source.includes('href="/api/guides"'), 'AccountMenu link must point to /api/guides');
  assert.ok(!source.includes('window.location.origin'));
});

test('10. production-mode app with sandbox origin keeps strict CSP intact on /api/guides', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-guides-csp-'));
  const instance = createApp({
    dataDir: dir,
    origin: SANDBOX_ORIGIN,
    production: true,
    generate: noAi,
    sendMail: async () => undefined,
    runJobs: false,
  });
  try {
    const accountId = Number(
      instance.db
        .prepare(
          `INSERT INTO accounts (username,name,password_hash,role,active,password_set,created_at)
           VALUES ('csp-mgr','CSP Manager','scrypt:v1:aa:bb','admin',1,1,'2026-12-13T00:00:00.000Z')`,
        )
        .run().lastInsertRowid,
    );
    const token = crypto.randomBytes(32).toString('hex');
    const csrf = crypto.randomBytes(32).toString('hex');
    instance.db
      .prepare('INSERT INTO sessions (token_hash,account_id,csrf_token,expires_at) VALUES (?,?,?,?)')
      .run(hash(token), accountId, csrf, Date.now() + 60_000);

    const res = await request(instance.app)
      .get('/api/guides')
      .set('Host', SANDBOX_HOST)
      .set('Cookie', `innovista_session=${token}`);
    assert.equal(res.status, 200, res.text);
    const csp = String(res.headers['content-security-policy'] || '');
    assert.ok(csp.includes("default-src 'self'"), `unexpected CSP: ${csp}`);
    assert.ok(csp.includes("script-src 'self'"), `production script-src must stay strict: ${csp}`);
    assert.ok(!csp.includes('unsafe-eval'), `CSP must not allow unsafe-eval: ${csp}`);
    assert.ok(csp.includes("frame-ancestors 'none'"), `CSP must keep frame-ancestors none: ${csp}`);
  } finally {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('11. assistant guides are served on sandbox to signed-in users, 404 elsewhere, and other directories stay refused', async () => {
  const f = await createGuideFixture({ origin: SANDBOX_ORIGIN });
  try {
    for (const p of [
      '/api/guides/assistant',
      '/api/guides/assistant/user-guide',
      '/api/guides/assistant/user-guide.md',
      '/api/guides/assistant/test-guide',
      '/api/guides/assistant/test-guide.md',
    ]) {
      const anon = await f.anonGet(p);
      assert.equal(anon.status, 401, `${p} expected 401 for anonymous caller`);
    }

    for (const [label, user] of [
      ['Manager', f.admin],
      ['BDA', f.bda],
      ['Sales', f.sales],
    ] as const) {
      const index = await user.get('/api/guides');
      assert.equal(index.status, 200, `${label} index failed: ${index.text}`);
      assert.ok(index.text.includes('id="assistant"'), `${label} index missing assistant card`);
      assert.ok(index.text.includes('>Assistant<'), `${label} index missing Assistant badge`);
      assert.ok(!index.text.includes('Phase nt'), `${label} index must not slice assistant as Phase`);
      assert.ok(index.text.includes('/api/guides/assistant/user-guide'), `${label} missing assistant user guide`);
      assert.ok(index.text.includes('/api/guides/assistant/test-guide'), `${label} missing assistant test guide`);

      const redir = await user.get('/api/guides/assistant');
      assert.equal(redir.status, 302, `${label} /api/guides/assistant should redirect`);
      assert.equal(redir.headers.location, '/api/guides#assistant');

      const userGuide = await user.get('/api/guides/assistant/user-guide');
      assert.equal(userGuide.status, 200, `${label} assistant user-guide failed`);
      assert.match(userGuide.headers['content-type'] || '', /text\/html/i);
      assert.ok(userGuide.text.includes('<span>Assistant</span>'), `${label} breadcrumb should say Assistant`);
      assert.ok(!/<script/i.test(userGuide.text));

      const testGuide = await user.get('/api/guides/assistant/test-guide');
      assert.equal(testGuide.status, 200, `${label} assistant test-guide failed`);
      assert.match(testGuide.headers['content-type'] || '', /text\/html/i);
      assert.ok(!/<script/i.test(testGuide.text));

      const userMd = await user.get('/api/guides/assistant/user-guide.md');
      assert.equal(userMd.status, 200);
      assert.match(
        userMd.headers['content-disposition'] || '',
        /attachment;\s*filename="assistant-user-guide\.md"/i,
      );

      const testMd = await user.get('/api/guides/assistant/test-guide.md');
      assert.equal(testMd.status, 200);
      assert.match(
        testMd.headers['content-disposition'] || '',
        /attachment;\s*filename="assistant-test-guide\.md"/i,
      );
    }

    // Other directory names remain refused even if files exist on disk.
    const extraDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-guides-extra-'));
    try {
      fs.mkdirSync(path.join(extraDir, 'assistant'), { recursive: true });
      fs.mkdirSync(path.join(extraDir, 'assistant-2'), { recursive: true });
      fs.mkdirSync(path.join(extraDir, 'other'), { recursive: true });
      fs.writeFileSync(path.join(extraDir, 'assistant', 'user-guide.md'), '# Assistant guide\n', 'utf8');
      fs.writeFileSync(path.join(extraDir, 'assistant-2', 'user-guide.md'), '# Blocked 2\n', 'utf8');
      fs.writeFileSync(path.join(extraDir, 'other', 'user-guide.md'), '# Blocked other\n', 'utf8');
      const fExtra = await createGuideFixture({ origin: SANDBOX_ORIGIN, guidesDir: extraDir });
      try {
        const idx = await fExtra.admin.get('/api/guides');
        assert.equal(idx.status, 200);
        assert.ok(idx.text.includes('/api/guides/assistant/user-guide'));
        assert.ok(!idx.text.includes('assistant-2'));
        assert.ok(!idx.text.includes('Blocked other'));
        for (const bad of [
          '/api/guides/assistant-2/user-guide',
          '/api/guides/assistant-2/user-guide.md',
          '/api/guides/other/user-guide',
          '/api/guides/other/user-guide.md',
        ]) {
          const res = await fExtra.admin.get(bad);
          assert.equal(res.status, 404, `${bad} expected 404, got ${res.status}`);
        }
      } finally {
        fExtra.dispose();
      }
    } finally {
      fs.rmSync(extraDir, { recursive: true, force: true });
    }
  } finally {
    f.dispose();
  }

  for (const origin of [PROD_ORIGIN, undefined]) {
    const fNon = await createGuideFixture({ origin });
    try {
      for (const user of [fNon.admin, fNon.bda, fNon.sales]) {
        for (const p of [
          '/api/guides/assistant/user-guide',
          '/api/guides/assistant/user-guide.md',
          '/api/guides/assistant/test-guide',
          '/api/guides/assistant/test-guide.md',
        ]) {
          const res = await user.get(p).set('X-Forwarded-Host', SANDBOX_HOST);
          assert.equal(res.status, 404, `origin=${String(origin)} ${p} expected 404`);
        }
      }
    } finally {
      fNon.dispose();
    }
  }
});

// The build context leaves out Dockerfile and .dockerignore; this repository check runs outside it.
const dockerFilesPresent = ['Dockerfile', '.dockerignore'].every((name) =>
  fs.existsSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', name)),
);
test('12. Docker ships reader files everywhere and keeps test files in the sandbox', {
  skip: !dockerFilesPresent && 'Dockerfile and .dockerignore are not in the build context',
}, () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
  const dockerignore = fs.readFileSync(path.join(repoRoot, '.dockerignore'), 'utf8');

  const sandboxBlock = dockerfile.match(
    /if \[ "\$INNOVISTA_ORIGIN" = "https:\/\/imt\.sb\.zengineeringapp\.com" \]; then[\s\S]*?done; fi/,
  );
  assert.ok(sandboxBlock, 'Dockerfile must have a sandbox-only guides copy block');
  const copyList = (block: string) =>
    block.match(/for file in ([\s\S]*?); do/)?.[1].split(/\s+/) ?? [];
  const readers = copyList(dockerfile.slice(0, sandboxBlock.index));
  const tests = copyList(sandboxBlock[0]);
  const rules = dockerignore.split(/\r?\n/);
  assert.ok(rules.includes('!docs/guides'));
  assert.ok(!rules.includes('!docs/guides/**'));
  for (const file of [
    'assistant/user-guide.md',
    'imt-guide-book.md',
    'parity/user-guide.md',
    'parity/release-notes.md',
    'phase-[1-6]/user-guide.md',
  ]) {
    assert.ok(readers.includes(file), 'Missing reader file ' + file);
    assert.ok(rules.includes('!docs/guides/' + file));
  }
  for (const file of [
    'assistant/test-guide.md',
    'parity/test-guide.md',
    'phase-[1-6]/test-guide.md',
    'phase-[1-6]/test-companies.csv',
  ]) {
    assert.ok(tests.includes(file), 'Missing sandbox file ' + file);
    assert.ok(rules.includes('!docs/guides/' + file));
  }
  assert.ok(!readers.some((file) => /test-|\*/.test(file)));
  const images = [];
  for (const phase of ['assistant', ...Array.from({ length: 6 }, (_, i) => 'phase-' + (i + 1))]) {
    const md = fs.readFileSync(path.join(repoRoot, 'docs/guides', phase, 'user-guide.md'), 'utf8');
    for (const match of md.matchAll(/\]\((?:\.\/)?(img\/[^)]+\.png)\)/g)) {
      images.push(phase + '/' + match[1]);
    }
  }
  assert.deepEqual(readers.filter((file) => file.endsWith('.png')).sort(), [...new Set(images)].sort());
});
