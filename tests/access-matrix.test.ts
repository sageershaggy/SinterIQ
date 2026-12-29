import { assistantMembers } from '../server/assistant/members';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import fs from 'node:fs';
import { Agent } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import request from 'supertest';
import { createApp } from '../server/app';
import { passwordHash } from '../server/auth';
import { SANDBOX_GUIDES_ORIGIN } from '../server/guides';
import { fallbackRevision } from '../server/worker-controls';
import { chromeExtensionId } from '../shared/extension-capture';

const project = '/api/projects/:projectId';
const deletion = 'DELETE ' + project;
const restore = 'POST ' + project + '/restore';
const restoreAccount = 'POST /api/users/:id/restore';
const callback = 'GET /api/integrations/upwork/callback';

const archivedManagerAllowlist = new Map([
  [restore, 200],
  [deletion, 200], // AGENTS.md explicitly permits deleting an archived project.
  // Managers may prepare membership before restore. This changes workspace access only.
  ['PUT /api/users/:id/projects', 200],
  ['POST /api/users/invite', 201],
]);

// These have their own entry conditions, independent of an IMT session. Still exercise
// each one with every caller. No wildcard exceptions for new auth or integration routes.
const publicRoutes = new Set([
  'GET /api/health', // Liveness probe
  'GET /api/workspace/public', // Sign-in branding
  'GET /api/auth/me', // Session discovery, including initial setup
  'POST /api/auth/setup', // First Manager only
  'POST /api/auth/login', // Starts a session
  'POST /api/auth/signup', // Domain-gated registration
  'POST /api/auth/forgot', // Request a reset link
  'POST /api/auth/set-password', // Single-use invite or reset link
  'GET /unsubscribe/:token', // Recipient confirmation page
  'POST /unsubscribe/:token', // Recipient-owned opt-out
  'GET /v/:token',
  'GET /v/:token/video',
  'GET /e/o/:file', // Opaque email open pixel
  'GET /e/c/:token', // Counted email link, leads only to the address stored at send time
  'GET /c/{*token}', // Public campaign page
  'POST /c/{*token}', // Campaign form
  'POST /f/{*token}', // Signed website form
  'GET /calendar/return', // OAuth landing page, completion requires a separate signed-in POST
  'POST /slack/command', // Signed raw Slack request
  'POST /extension/pair', // Extension origin and single-use pairing code
  'POST /extension/status', // Extension origin and read-only bearer token
]);

// The only authenticated writes that let a Manager switch or leave View as.
const sessionControls = new Set([
  'POST /api/admin/view-as',
  'DELETE /api/admin/view-as',
  'POST /api/auth/logout',
]);

type Method = 'get' | 'post' | 'put' | 'delete' | 'patch' | 'head' | 'options';
type Route = { method: Method; path: string; key: string; managerOnly: boolean };
type Layer = {
  handle: { stack?: Layer[] };
  route?: {
    path: string | string[];
    methods: Record<string, boolean>;
  };
};

// Keep the policy independent of the presence of adminOnly. Losing the middleware
// must still fail the test. Some handlers check the role after checking membership.
function requiresManager(method: Method, path: string) {
  const write = method !== 'get';
  if (path === project + '/video-sender') return true;
  if (path === project + '/nba/settings') return true;
  if (path.startsWith('/api/settings/')) {
    return (
      write ||
      ![
        'contact-rhythm',
        'imt-lists',
        'working-hours',
        'scorecard-targets',
        'sending',
        'qualification',
      ].includes(path.slice('/api/settings/'.length))
    );
  }
  if (['/api/lead-library/catalog', '/api/lead-library/jobs/active'].includes(path) && !write)
    return false;
  if (/^\/api\/(admin|ai-workers|users|mailboxes|lead-library|video-rules|bulk-imports)(\/|$)/.test(path)) return true;
  if (/^\/api\/workspace(\/|$)/.test(path)) {
    return (
      write || !['/api/workspace', '/api/workspace/public', '/api/workspace/logo'].includes(path)
    );
  }
  if (/^\/api\/(brands|dna-questions)(\/|$)/.test(path)) return write;
  if (path === '/api/projects') return write;
  if (path === '/api/integrations/upwork/callback') return true;
  if (!path.startsWith(project)) return false;
  const rel = path.slice(project.length);
  if (/^\/(alerts|assignment-rules|mailboxes|mailbox|website-forms)(\/|$)/.test(rel)) return true;
  if (/^\/signals\/(queries|upwork\/sync-services|discover-boards)(\/|$)/.test(rel)) return true;
  if (rel === '/assistant/members') return true;
  if (rel === '/assistant/audit') return true;
  if (rel === '/assistant/tools') return true;
  if (rel === '/assistant/members/:accountId/block') return true;
  if (rel.startsWith('/campaigns')) return write || /\/(link|submissions)$/.test(rel);
  return [
    'put /ai',
    'post /ai/test',
    'post /approved-answers',
    'put /approved-answers/:id',
    'post /templates/:id/approve',
    'post /templates/:id/retire',
    'delete /',
    'get /deletion-summary',
    'post /archive',
    'put /branding',
    'put /logo',
    'delete /logo',
    'post /restore',
    'get /not-a-fit',
    'get /decision-insights',
    'post /leads/:leadId/reopen',
    'post /leads/:leadId/audit/void',
    'delete /leads/:leadId/whatsapp',
    'put /leads/:leadId/sales/owner',
    'post /leads/:leadId/incoming/:messageId/remove-block',
    'get /reports/check-outcomes',
    'get /duplicates/merge-preview',
    'post /duplicates/merge',
    'post /inquiries/escalate',
    'put /scorecard/revenue-targets',
    'get /training/impact',
    'post /training/suggestions/refresh',
    'post /training/suggestions/approve',
    'put /training/suggestions/:id',
    'post /training/suggestions/:id/dismiss',
    'post /funnels',
    'post /funnels/generate',
    'put /funnels/:funnelId',
    'patch /funnels/:funnelId',
    // These probes specifically request Manager-only operations on shared endpoints.
    'post /qualification-jobs',
    'post /leads/assign',
  ].includes(method + ' ' + (rel || '/'));
}

function enumerate(app: express.Express, mounts: Map<unknown, string[]>) {
  const unique = new Map<string, Route>();
  const client = request(app);
  function walk(stack: Layer[], prefix = '') {
    for (const { route, handle } of stack) {
      if (!route) {
        if (handle.stack) {
          const prefixes = mounts.get(handle);
          assert.ok(prefixes, 'Missing Express router mount');
          for (const mount of prefixes) walk(handle.stack, prefix + mount);
        }
        continue;
      }
      for (const pattern of [route.path].flat()) {
        assert.equal(typeof pattern, 'string', 'Provide a concrete URL for a regexp route');
        const path = prefix + pattern;
        for (const [verb, enabled] of Object.entries(route.methods)) {
          if (!enabled) continue;
          const method = verb as Method;
          assert.ok(typeof client[method] === 'function', 'Unsupported HTTP method ' + verb);
          const key = verb.toUpperCase() + ' ' + path;
          // Several paths have an initial observer and a separately registered handler.
          const managerOnly = requiresManager(method, path);
          unique.set(key, { method, path, key, managerOnly });
        }
      }
    }
  }
  const routes = app as unknown as { _router?: { stack: Layer[] }; router: { stack: Layer[] } };
  walk((routes._router ?? routes.router).stack);
  // Deletion needs VACUUM INTO outside a transaction. Run it last on the disposable projects.
  return [...unique.values()].sort(
    (a, b) => Number(a.key === deletion) - Number(b.key === deletion),
  );
}

function assertCoverage(routes: Route[]) {
  const unique = new Set(routes.map((r) => r.key));
  for (const key of [
    ...publicRoutes,
    ...[
      'GET /ai',
      'PUT /ai',
      'POST /ai/test',
      'POST /approved-answers',
      'PUT /approved-answers/:id',
      'POST /templates/:id/approve',
      'POST /templates/:id/retire',
      'POST /campaigns/:id/members',
      'PATCH /campaigns/:id/members/:leadId',
      'DELETE /campaigns/:id/members/:leadId',
    ].map((entry) => entry.replace(' ', ' ' + project)),
    ...sessionControls,
    'GET /api/video-rules',
    'GET /api/video-rules/:id',
    'PUT /api/video-rules',
    'POST /api/video-rules/:id/restore',
    'DELETE /api/video-rules',
    restoreAccount,
    ...archivedManagerAllowlist.keys(),
    callback,
  ]) {
    assert.ok(unique.has(key), 'Missing expected route ' + key);
  }
}

const password = 'Disposable-matrix-2026';
const token = 'a'.repeat(64);
const uuid = '11111111-1111-4111-8111-111111111111';
const company = 'Matrix Industries';
const note = 'The company makes industrial equipment for manufacturers.';
const campaign = {
  name: 'Matrix',
  channel: 'LinkedIn ad',
  brand_id: 1,
  service: 'Research',
  lane: 'UAE SMEs',
  headline: company,
  intro: note,
  consent_text: note,
  privacy_url: 'https://matrix.example/privacy',
  assign_to: null,
  daily_cap: 100,
};
const template = { name: 'Intro', subject: company, html: note };
const snippet = { shortcut: 'intro', title: 'Intro', body: note };
const approvedAnswer = {
  question: 'What do you make?',
  answer: note,
  tags: 'products',
  brand_id: 1,
  status: 'Approved',
};
const accounts = [
  ['Manager', 'admin'],
  ['BDA', 'researcher'],
  ['Sales', 'sales'],
  ['Outsider', 'researcher'],
] as const;
// Manager deletion must follow all probes that rely on the active project's existence.
const callers = [
  'Anonymous',
  'BDA',
  'Sales',
  'Outsider',
  'View as BDA',
  'View as Sales',
  'Manager (archived)',
  'Manager',
] as const;
type Caller = (typeof callers)[number];
type Session = { cookie: string; csrf: string };

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-access-matrix-'));
  const offline = async (): Promise<never> => {
    throw new Error('Offline access matrix');
  };
  t.mock.method(globalThis, 'fetch', offline);
  t.mock.method(dns, 'lookup', offline);
  // Express 5 keeps matcher functions instead of the original mount strings.
  // Observe registrations without changing use() or replacing any middleware.
  const use = t.mock.method(
    express.Router.prototype as { use: (...args: unknown[]) => unknown },
    'use',
  );
  const { app, db } = createApp({
    dataDir: dir,
    runJobs: false,
    origin: SANDBOX_GUIDES_ORIGIN,
    guidesDir: dir,
    generate: async (_, system) =>
      system.includes('outreach email funnels')
        ? { name: company, steps: [{ subject: company, html: note }] }
        : { ok: true, answers: [] },
    converse: offline,
    createDecision: offline,
    listModels: offline,
    fetchWebsite: async (url) => ({ url, content: note, truncated: false }),
    webSearch: async () => [],
    fetchJson: offline,
    fetchPage: offline,
    fetchText: offline,
    robotsRequest: offline,
    discoverAtsBoards: offline,
    googlePlacesSearch: offline,
    tavilySearch: offline,
    upworkGraphql: offline,
    upworkTokenExchange: offline,
    extractDocument: async () => note,
    sendMail: offline,
    readInbox: offline,
    resolveTxt: async () => [],
    sendWebhook: offline,
    integrationRequest: offline,
  });
  use.mock.restore();
  const mounts = new Map<unknown, string[]>();
  for (const { arguments: args } of use.mock.calls) {
    const [mount, ...handlers] = typeof args[0] === 'function' ? ['', ...args] : args;
    if (typeof mount !== 'string' && !Array.isArray(mount)) continue;
    for (const handler of handlers.flat()) {
      if (typeof handler === 'function' && 'stack' in handler) {
        mounts.set(handler, [
          ...(mounts.get(handler) ?? []),
          ...[mount].flat().map((p) => (p === '/' ? '' : p)),
        ]);
      }
    }
  }

  // Use one loopback server. Give the synthetic clients separate test-net IPs
  // so neither the 240/min API limit nor form/login limits mask authorization.
  app.set('trust proxy', 1);
  const pool = new Agent({ keepAlive: true, maxSockets: 1 });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    pool.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const client = request(server);
  let serial = 0;
  function call(method: Method, url: string, session?: Session) {
    const n = serial++;
    const req = client[method](url)
      .agent(pool)
      .set('Host', new URL(SANDBOX_GUIDES_ORIGIN).host)
      .set('Origin', SANDBOX_GUIDES_ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .set('X-Forwarded-For', '198.18.' + Math.floor(n / 250) + '.' + (1 + (n % 250)))
      .timeout({ deadline: 5000 });
    if (session) req.set('Cookie', session.cookie).set('X-CSRF-Token', session.csrf);
    return req;
  }

  const at = new Date().toISOString();
  const hash = await passwordHash(password);
  for (const [i, [name, role]] of accounts.entries()) {
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
      VALUES(?,?,?,?,?,1,?)`,
    ).run(i + 1, name.toLowerCase(), name, role, hash, at);
  }
  db.prepare(
    `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at,active,removed_at)
     VALUES(5,'removed','Removed','researcher',?,1,?,0,?)`,
  ).run(hash, at, at);
  // A current export prevents a background export worker from outliving this fixture.
  db.prepare(
    `INSERT INTO workspace_exports(requested_by_id,requested_by,status,created_at)
     VALUES(1,'Manager','RUNNING',?)`,
  ).run(at);
  db.prepare('UPDATE brands SET services_json=? WHERE id=1').run(JSON.stringify(['Research']));
  for (const id of [1, 2, 3]) {
    db.prepare(
      'INSERT INTO projects(id,name,created_at,updated_at,archived_at) VALUES(?,?,?,?,?)',
    ).run(id, 'Project ' + id, at, at, id === 2 ? at : null);
    for (const user of id === 3 ? [4] : [2, 3]) {
      db.prepare(
        'INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(?,?,?,?)',
      ).run(id, user, 'Manager', at);
    }
    db.prepare(
      `INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at)
      VALUES(?,?,?,?,?,?)`,
    ).run(id, id, company, company.toLowerCase(), at, at);
    db.prepare(
      `INSERT INTO dna_questions(id,project_id,key,question,built_in,position,active,created_by,created_at,updated_at)
      VALUES(?,?,?,?,0,?,0,'Manager',?,?)`,
    ).run(900 + id, id, 'custom_' + id, 'Who buys?', 900 + id, at, at);
    db.prepare(
      `INSERT INTO video_rules(id,project_id,version,title,body,source,created_by,created_at)
       VALUES(?,?,1,'Video','Use plain words.','EDITED','Manager',?)`,
    ).run(id, id, at);
  }
  async function login(username: string, viewAs?: number) {
    const response = await call('post', '/api/auth/login').send({ username, password }).expect(200);
    const session = {
      cookie: response.headers['set-cookie'][0].split(';')[0],
      csrf: response.body.csrf_token as string,
    };
    if (viewAs)
      await call('post', '/api/admin/view-as', session).send({ account_id: viewAs }).expect(200);
    return session;
  }
  const manager = await login('manager');
  const sessions = {
    Manager: manager,
    BDA: await login('bda'),
    Sales: await login('sales'),
    Outsider: await login('outsider'),
    'View as BDA': await login('manager', 2),
    'View as Sales': await login('manager', 3),
    'Manager (archived)': manager,
    Anonymous: undefined,
  };
  // Make the positive probes exercise real reads and writes. Seed both projects
  // before archiving the second one. Each probe rolls back to this state.
  db.exec('UPDATE projects SET archived_at=NULL WHERE id=2');
  for (const id of [1, 2]) {
    const root = '/api/projects/' + id;
    await call('post', root + '/campaigns', manager)
      .send({ ...campaign, name: 'Existing' })
      .expect(201);
    await call('post', root + '/campaigns/' + id + '/members', manager)
      .send({ lead_ids: [id] })
      .expect(201);
    await call('post', root + '/templates', manager)
      .send(template)
      .expect(201);
    await call('post', root + '/templates/' + id + '/approve', manager)
      .send({})
      .expect(200);
    await call('post', root + '/approved-answers', manager)
      .send(approvedAnswer)
      .expect(201);
  }
  db.prepare('UPDATE projects SET archived_at=? WHERE id=2').run(at);
  await call('post', '/api/projects/1/templates', sessions.BDA)
    .send({ ...template, name: 'My draft' })
    .expect(201);
  await call('post', '/api/projects/1/snippets', sessions.BDA).send(snippet).expect(201);
  db.prepare(
    `INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at)
    VALUES(4,1,'New member','newmember',?,?)`,
  ).run(at, at);
  db.prepare(
    `INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at)
    VALUES(1,4,?,'NOTE','Manager',?)`,
  ).run(note, at);
  db.exec(
    'INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members WHERE project_id=1',
  );
  for (const [index, [caller, role]] of accounts.slice(0, 3).entries()) {
    const owner = index + 1;
    const thread = String(owner) + uuid.slice(1);
    db.prepare(
      `INSERT INTO assistant_threads(id,project_id,account_id,role,title,created_at,updated_at)
      VALUES(?,1,?,?,'Example',?,?)`,
    ).run(thread, owner, role, at, at);
    db.prepare(
      `INSERT INTO assistant_messages(id,project_id,thread_id,author,content,skill,config_key,created_at)
      VALUES(?,1,?,'assistant','Answer','start-my-day','test',?)`,
    ).run(owner, thread, at);
    const session = sessions[caller];
    await call('post', '/api/projects/1/my-tasks', session)
      .send({ title: 'Pending', lead_id: 1 })
      .expect(201);
    await call('post', '/api/projects/1/saved-views', session)
      .send({ page: 'companies', name: 'Existing' })
      .expect(201);
    await call('post', '/api/projects/1/leads/1/comments', session)
      .send({ body: 'Initial' })
      .expect(201);
  }
  const routes = enumerate(app, mounts);
  assertCoverage(routes);
  return { db, call, sessions, routes };
}

function urlFor(route: Route, id: number, caller: Caller) {
  const owner = caller === 'BDA' ? 2 : caller === 'Sales' ? 3 : 1;
  const params: Record<string, string> = {
    projectId: String(id),
    leadId: id === 1 && route.path.endsWith('/sales/take') ? '4' : String(id),
    token,
    traceId: '1'.repeat(32),
    key: 'qualify_threshold',
    phase: 'phase-1',
    file: route.path.startsWith('/e/o/') ? token + '.gif' : 'user-guide',
    image: 'example.png',
    domain: 'example.org',
  };
  if (route.path.includes('/assistant/')) {
    params.id = String(owner) + uuid.slice(1);
    params.messageId = String(owner);
  }
  if (route.path.includes('/campaigns/') || route.path.includes('/templates/'))
    params.id = String(id);
  if (route.method === 'put' && route.path.endsWith('/templates/:id')) params.id = '3';
  params.taskId = params.commentId = params.viewId = String(owner);
  params.clientTurnId = 'turn-matrix-' + String(owner);
  if (route.path.startsWith('/api/dna-questions/')) params.id = String(900 + id);
  if (route.path.startsWith('/api/video-rules/')) params.id = String(id);
  if (route.path.startsWith('/api/users/')) params.id = route.key === restoreAccount ? '5' : '4';
  return route.path
    .replace('{*token}', route.path.startsWith('/f/') ? token + '.' + 'b'.repeat(32) : token)
    .replace(/:(\w+)/g, (_, name: string) => params[name] ?? '1');
}

// Each probe is rolled back, so a project's member-list revision stays the same.
const memberRevisions = new Map<number, string>();
function probe(
  req: request.Test,
  route: Route,
  id: number,
  caller: Caller,
  projectAiUids?: Map<number, string>,
) {
  const rel = route.path.startsWith(project) ? route.path.slice(project.length) : route.path;
  if (route.method === 'get') {
    const query: Record<string, object> = {
      '/nba': { type: 'page', view: 'today' },
      '/api/dna-questions': { project_id: id },
      '/api/video-rules': { project_id: id },
      '/templates/:id/preview': { lead_id: id },
      '/saved-views': { page: 'companies' },
      '/revenue/deals': { outcome: 'WON', from: '2026-01-01', to: '2026-01-31' },
      '/assignment-rules/test': { lead_id: id },
      '/leads/check-duplicate': { name: company },
      '/duplicates/merge-preview': { keep_id: id, drop_id: 5 },
      '/duplicates/cross-project': { domain: 'matrix.example' },
    };
    return req.query(query[rel] ?? {});
  }
  if (rel === '/slack/command') return req.type('form').send({ text: company, command: '/imt' });
  if (rel === '/c/{*token}' || rel === '/f/{*token}') {
    return req
      .type('form')
      .send({ company, contact_name: 'Example', email: 'example@example.org' });
  }
  if (rel.startsWith('/extension/')) {
    req
      .set('Origin', 'chrome-extension://' + chromeExtensionId)
      .set('Authorization', 'Bearer ' + token);
  }
  if (
    ['/leads/import', '/leads/import/preview', '/api/settings/apollo-index/upload'].includes(rel)
  ) {
    return req.attach(
      'file',
      Buffer.from('Company,Country\nMatrix Industries,Germany\n'),
      'companies.csv',
    );
  }
  if (rel === '/api/workspace/suppressions/import')
    return req.attach('file', Buffer.from('Email\nmatrix@example.org\n'), 'addresses.csv');
  if (
    rel === '/api/workspace/logo' ||
    rel === '/email/files' ||
    (rel === '/logo' && route.method === 'put')
  ) {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4////fwAJ+wP9tE6ukQAAAABJRU5ErkJggg==',
      'base64',
    );
    return req.attach(rel === '/email/files' ? 'file' : 'logo', png, 'matrix.png');
  }
  if (rel === '/sources/upload')
    return req.field('revision', '1').attach('file', Buffer.from(note), 'source.txt');

  // Guard checks precede validation. Use real IDs and representative payloads, including
  // confirmation for deletion and an ordinary (non-video) email, which Sales cannot send.
  const email = 'matrix@example.org';
  const ids = [id];
  const revision = 1;
  const name = 'Matrix';
  const funnel = {
    name,
    steps: [{ delay_days: 0, send_time: '09:00', subject: name, body: note }],
  };
  const capture = { url: 'https://matrix.example/post', title: name, text: note };
  const consent = {
    phone: '+12025550123',
    source: 'THEY_MESSAGED_FIRST',
    wording: note,
    occurred_at: '2026-01-01T12:00:00Z',
  };
  const bodies: Record<string, object> = {
    'post /api/auth/setup': { name, username: 'matrix', password },
    'post /api/auth/login': { username: 'bda', password },
    'post /api/auth/signup': { name, email },
    'post /api/auth/forgot': { email },
    'post /api/auth/set-password': { token, password },
    'post /api/auth/password': { current_password: password, password: password + 'new' },
    'post /api/admin/view-as': { account_id: caller === 'View as BDA' ? 3 : 2 },
    'put /api/admin/request-history/capture': { enabled: false },
    'put /api/ai-workers/all': { paused: false },
    'put /api/ai-workers/fallbacks': { revision: fallbackRevision(), workers: [] },
    'put /api/ai-workers/:key': { paused: true },
    'post /api/ai-workers/:key/sign-in/check': { attempt: '0'.repeat(32) },
    'post /api/ai-workers/:key/sign-in/code': { code: 'matrix-code', attempt: '0'.repeat(32) },
    'delete /api/ai-workers/:key': { confirm: 'qualify_threshold' },
    'post /api/users': { name, username: 'matrix', password, role: 'researcher' },
    'patch /api/users/:id': { name },
    'put /api/users/:id/projects': { project_ids: [3, id] },
    'post /api/users/invite': { name, email, role: 'researcher', project_ids: ids },
    'put /api/account/slack': { enabled: false },
    'put /api/account/monday-summary': { enabled: false },
    'post /api/account/calendar/connect': { provider: 'google' },
    'post /api/account/calendar/callback': { state: token, code: token },
    'post /extension/pair': { code: token },
    'post /extension/status': { website: 'https://matrix.example' },
    'post /api/notifications/read': { through_id: 1 },
    'post /api/projects': { name },
    'post /api/workspace/onboarding/project': {
      name,
      description: note,
      website: 'https://matrix.example',
    },
    'post /api/dna-questions': {
      project_id: id,
      question: 'What products are sold?',
      active: false,
    },
    'put /api/dna-questions/:id': { question: 'Who are the buyers?' },
    'put /api/dna-questions/order': { ids: [900 + id] },
    'put /api/video-rules': {
      project_id: id,
      base_version: 1,
      source: 'EDITED',
      title: name,
      body: note,
    },
    'post /api/video-rules/:id/restore': { base_version: 1 },
    'delete /api/video-rules': { project_id: id, base_version: 1 },
    'post /api/brands': { name, services: ['Research'], colour: '#113355' },
    'post /api/brands/reorder': { ids: [2, 1] },
    'put /api/brands/:brandId': { name, services: ['Research'], colour: '#113355' },
    'put /api/settings/qualification-limits': {
      bda_batch_size: 10,
      bda_hourly_cap: 30,
      monthly_limit_usd: null,
    },
    'put /api/settings/qualification': { qualify_threshold: 60 },
    'post /api/settings/signup-domains': { domain: 'example.org' },
    'put /api/settings/research': { web_search: true },
    'post /api/users/:id/link': { deliver: false },
    'put /api/workspace': { company_name: company },
    'put /api/workspace/theme': { theme: 'forest' },
    'put /branding': { brand_colour: '#17211E', show_stripe: true },
    'put /api/workspace/settings/:key': { value: 60 },
    'post /api/workspace/onboarding/skip': { key: 'team' },
    'put /api/settings/calendar': {
      provider: 'google',
      client_id: 'fixture',
      client_secret: 'fixture',
    },
    'put /api/settings/slack': { bot_token: 'fixture', signing_secret: 'fixture' },
    'put /api/settings/audits': { weekly_cap: 10, stage_enabled: false },
    'put /api/settings/data-audit': { running: false, at_once: 2 },
    'put /api/settings/flow-usage': {
      monthly_credits: 500, s1_credits: 5, s4_credits: 10, renewal_day: 31,
      daily_requests: 25, reset_time: '00:00',
    },
    'put /api/settings/guide-book': { enabled: true },
    'put /api/lead-library/settings/daily-cap': { lead_library_bda_daily_cap: 5000 },
    'post /lead-library/jobs': {
      service: 'Synthetic',
      countries: ['ae'],
      contact: 'with',
      quality: [1],
      priority: ['A'],
      target: 1,
    },
    'put /api/settings/whatsapp': { enabled: false },
    'put /api/settings/working-hours': {
      time_zone: 'UTC',
      days: [1, 2, 3, 4, 5],
      start: '09:00',
      end: '17:00',
      answer_within_minutes: 60,
    },
    'put /api/settings/contact-rhythm': { revision, steps: [{ channel: 'email', delay_days: 0 }] },
    'put /api/settings/imt-lists': {
      lanes: ['UAE SMEs'],
      channels: ['LinkedIn ad'],
      consent_default: note,
    },
    'put /api/settings/video-hosts': { hosts: ['video.example.org'] },
    'put /api/settings/assistant': { enabled: false, monthly_tokens: 5000000, revision },
    'put /api/settings/ai-tasks': {
      revision,
      tasks: { screening: null, qualification: null, writing: null, dna: null, assistant: null },
    },
    'put /api/settings/ai-cost/prices': { prices: { fixture: { in_per_m: 1, out_per_m: 2 } } },
    'put /api/settings/sending': { revision },
    'put /api/settings/llm': { provider: 'gemini', model: 'fixture' },
    'post /api/settings/llm/detect': { api_key: 'fixture' },
    'put /api/settings/system-email': {
      host: 'smtp.example.org',
      port: 587,
      from_email: email,
      from_name: name,
    },
    'post /api/settings/system-email/test': { to: email },
    'post /sources/template': { template: 'ai-app-development', revision },
    'delete /sources/:sourceId': { revision },
    'put /training/rubric': {
      revision,
      rubric: { summary: note, criteria: [note], exclusions: [] },
    },
    'post /training/suggestions/approve': { ids: [1], revision },
    'put /training/suggestions/:id': { rule_text: note },
    'post /training/duplicates/remove': { revision, ids: [1] },
    'post /approved-answers': approvedAnswer,
    'put /approved-answers/:id': { ...approvedAnswer, revision },
    'post /templates': template,
    'put /templates/:id': template,
    'post /snippets': { ...snippet, shortcut: 'new' },
    'put /snippets/:id': snippet,
    'post /campaigns/:id/members': { lead_ids: [4] },
    'patch /campaigns/:id/members/:leadId': { member_status: 'POSITIVE' },
    'post /campaigns': campaign,
    'put /campaigns/:id': campaign,
    'post /campaigns/:id/status': { status: 'PAUSED' },
    'post /funnels': funnel,
    'put /funnels/:funnelId': { ...funnel, revision },
    'patch /funnels/:funnelId': { revision, status: 'PAUSED' },
    'post /funnels/:funnelId/enrollments': { lead_ids: ids },
    'post /funnels/:funnelId/preview': { lead_id: id, step: 0 },
    'post /email/templates': { name, category: 'outreach', subject: name, html: note },
    'post /email/draft-ai/batch': { lead_ids: ids },
    'put /mailbox/settings': {
      revision,
      host: 'imap.example.org',
      username: name,
      folder: 'INBOX',
      enabled: false,
    },
    'post /mailboxes': { brand_id: 1, active: false },
    'post /mailboxes/check-dns': { from_email: email },
    'put /mailboxes/:mailboxId': { revision, active: false },
    'post /quick-decisions': { lead_ids: ids },
    'post /archive/below-50': { confirm: true, expected: 1 },
    'put /scorecard/revenue-targets': { targets: [{ currency: 'USD', amount: 100 }] },
    'post /signals': capture,
    'patch /signals/:signalId/company': { company_name: company },
    'patch /signals/:signalId/workflow': { assigned_to: 2 },
    'post /signals/queries': { source: 'hn', query: company, enabled: false },
    'patch /signals/queries/:queryId': { enabled: false },
    'post /signals/bulk': { ids: [1], action: 'dismiss' },
    'post /leads/import/screen': { rows: [{ name }] },
    'post /leads/import/rows': { leads: [{ name }], list_name: name },
    'post /leads/discover': { location: 'Berlin', query: company },
    'post /leads/discover/import': { leads: [{ name }] },
    'post /leads/:leadId/dna/capture': capture,
    'post /leads/:leadId/feedback': { verdict: 'CORRECT', notes: note },
    'post /leads/:leadId/outreach-events': { outcome: 'REPLIED', notes: note },
    'patch /leads/:leadId/incoming/:messageId': { reply_category: 'QUESTION' },
    'post /leads/:leadId/call-status': { outcome: 'NO_ANSWER' },
    'put /leads/:leadId/pipeline-status': { status: 'ASSIGNED', from: 'NEW' },
    'put /leads/:leadId/lane-channel': { lane: 'UAE SMEs', channel: 'LinkedIn ad' },
    'put /leads/:leadId/came-to-us': { came_to_us: true },
    'post /leads/:leadId/website-move': { revision, choice: 'use', website: 'https://moved.example' },
    'post /leads/:leadId/conflicts/apply': { revision, field: 'city', run_id: 1 },
    'post /leads/:leadId/whatsapp/opt-in': consent,
    'post /leads/:leadId/whatsapp/opt-out': consent,
    'post /leads/:leadId/whatsapp/link': { phone: consent.phone, message: note },
    'post /leads/:leadId/sales/calls': { scheduled_at: '2030-01-07T12:00:00Z', channel: 'PHONE' },
    'post /leads/:leadId/sales/calls/:callId/result': { result: 'NO_ANSWER' },
    'put /leads/:leadId/sales/deal': { outcome: 'LOST', lost_reason: note },
    'post /leads/:leadId/sales/later': { later_on: '2030-01-07' },
    'patch /leads/:leadId/sales-next-step': { sales_next_step: note },
    'put /video-sender': { facts: ['We build tools.'], reply: 'Reply with a time.', person: 'Pat', title: 'Director', website: 'example.com', email: 'team@example.com' },
    'post /leads/:leadId/video/cost': { cost_usd: 1 },
    'delete /': { confirm_name: 'Project ' + id },
    'put /': { name, revision },
    'put /ai': {
      source: 'workspace_key',
      ai_uid: projectAiUids?.get(id) ?? 'missing-uid',
      revision: 0,
    },
    'post /ai/test': { ai_uid: projectAiUids?.get(id) ?? 'missing-uid', revision: 0 },
    'post /sources': { title: name, content: note, revision },
    'post /sources/website': { url: 'https://matrix.example', revision },
    'post /training/analyze': { revision },
    'post /training/publish': { revision },
    'post /qualification-jobs': { scope: 'all' },
    'post /qualification-jobs/estimate': { selection: { scope: 'ids', lead_ids: ids } },
    'post /qualification-jobs/code': {
      confirmation_token: 'invalid',
      selection: { scope: 'ids', lead_ids: [1, 2] },
    },
    'post /leads': { name },
    'put /leads/:leadId': { name, revision },
    'post /leads/assign': { ids, mode: 'even' },
    'post /leads/delete': { ids },
    'post /leads/decision': { ids, decision: 'QUALIFIED' },
    'post /leads/qualify-many': { ids },
    'post /leads/:leadId/outreach-hold': { run_id: 1, action: 'keep' },
    'post /leads/:leadId/review': { run_id: 1, decision: 'QUALIFIED', notes: note },
    'post /leads/:leadId/check-decision': { from_stage: 'NEW', decision: 'QUALIFIED', run_id: 1 },
    'post /leads/:leadId/reopen': { from_stage: 'NOT_A_FIT' },
    'put /leads/:leadId/assignment': { account_id: 2 },
    'post /leads/:leadId/contacts': { name, phone: '+12025550123' },
    'patch /leads/:leadId/contacts/:contactId': { name },
    'post /leads/:leadId/comments': { body: note },
    'put /leads/:leadId/comments/:commentId': { body: note },
    'post /leads/:leadId/handoff': { note, from_stage: 'QUALIFIED', from: null, to: 3 },
    'post /leads/:leadId/archive': { reason: 'OTHER', note },
    'put /leads/:leadId/brand': { brand_id: 1 },
    'put /leads/:leadId/sales/owner': { account_id: 3 },
    'post /leads/:leadId/email': { to: email, subject: name, body: note },
    'put /leads/:leadId/email/draft': {
      revision: 0,
      to: email,
      subject: name,
      preview_text: '',
      html: note,
    },
    'post /leads/:leadId/calls': { outcome: 'NO_ANSWER', notes: note },
    'post /my-tasks': { title: name, lead_id: id },
    'patch /my-tasks/:taskId': { title: name },
    'post /saved-views': { page: 'companies', name },
    'patch /saved-views/:viewId': { name },
    'put /saved-views/:viewId/pin': { pinned: true },
    'post /assignment-rules': { name, conditions: {}, target_type: 'leave_unassigned' },
    'put /assignment-rules/:ruleId': {
      name,
      enabled: true,
      conditions: {},
      target_type: 'leave_unassigned',
    },
    'post /assignment-rules/reorder': { rule_ids: [1] },
    'post /assignment-rules/apply': { confirm: true },
    'put /assignment-rules/daily-share': { enabled: true, daily_limit: 100, account_ids: [2] },
    'post /assignment-rules/daily-share/run': { confirm: true, up_to: 1000 },
    'post /duplicates/decision': { lead_a_id: id, lead_b_id: 5, decision: 'DIFFERENT' },
    'post /duplicates/merge': { keep_id: id, drop_id: 5, confirm: true },
    'post /website-forms': { campaign_id: 1, name },
    'put /website-forms/:formId': { name, daily_cap: 50, allowed_origins: [], active: true },
    'post /mailbox/incoming/:id/link': { lead_id: id },
    'put /alerts': { enabled: false },
    'put /assistant/members': {
      account_ids: [2, 3],
      revision: memberRevisions.get(id) ?? 'missing',
    },
    'put /nba/settings': { daily_limit: 50 },
    'post /nba/dismiss': { type: 'page', view: 'today', candidate_id: 'check' },
    'put /assistant/tools': { off: true, daily_limit: 150 },
    'put /assistant/members/:accountId/block': { blocked: true },
    'post /assistant/messages': {
      thread_id: null,
      text: 'Start my day',
      context: { view: 'today', company_id: null },
      tz: 'UTC',
    },
    'post /assistant/messages/:messageId/feedback': { rating: 'up' },
  };
  return req.send(bodies[route.method + ' ' + (rel || '/')] ?? {});
}

// Policy uses registered method/path names, never the server's guard functions.
// Group only methods with identical expectations for this fixture.
function methods(entries: string[]) {
  return new Set(
    entries.flatMap((entry) => {
      const [verbs, path] = entry.split(' ');
      return verbs.split(',').map((verb) => verb + ' ' + path);
    }),
  );
}

const introChanges = [
  'GET /leads/:leadId/flow-kit',
  'POST /leads/:leadId/flow-kit',
  'POST /leads/:leadId/flow-kit/upload',
  'POST /leads/:leadId/flow-kit/assemble',
  'GET /leads/:leadId/flow-kit/file',
  'PUT /leads/:leadId/flow-kit/share',
  'POST /leads/:leadId/intro-videos',
  'PUT /leads/:leadId/intro-videos/:id/script',
  'POST /leads/:leadId/intro-videos/:id/approve',
  'POST /leads/:leadId/intro-videos/:id/retry',
  'PUT /leads/:leadId/intro-videos/:id/share',
  'POST /leads/:leadId/intro-videos/:id/use',
];

const introMissing = [
  'DELETE /leads/:leadId/intro-videos/:id',
  'GET /leads/:leadId/intro-videos/:id/file',
];
const introRoutes = ['GET /leads/:leadId/intro-videos', ...introMissing, ...introChanges];

// The email probe contains no handed-off video, so Sales must be refused.
const salesAccess = methods([
  ...introRoutes,
  'GET /nba',
  'POST /nba/dismiss',
  'GET /',
  'GET /ai',
  'GET /signatures',
  'GET /logo',
  'GET /approved-answers',
  'GET /assignees',
  'GET /assistant/actions',
  'GET /assistant/actions/:id',
  'POST /assistant/actions/:id/cancel',
  'POST /assistant/actions/:id/confirm',
  'POST /assistant/actions/:id/undo',
  'GET /assistant/brief',
  'GET /assistant/suggestions',
  'POST /assistant/messages',
  'POST /assistant/messages/:messageId/feedback',
  'GET /assistant/status',
  'GET /assistant/threads',
  'GET /assistant/turns/:clientTurnId',
  'DELETE,GET /assistant/threads/:id',
  'DELETE /assistant/threads/:id/state',
  'GET /calls',
  'GET /campaigns',
  'GET /campaigns/:id',
  'GET /campaigns/:id/form-stats',
  'GET /campaigns/:id/leads',
  'GET /campaigns/:id/members',
  'GET /campaigns/:id/payback',
  'GET /changes',
  'GET /daily-list',
  'GET /lead-facets',
  'GET,POST /leads',
  'GET /leads/:leadId',
  'GET /leads/:leadId/ai-cost',
  'GET,POST /leads/:leadId/audit',
  'GET /leads/:leadId/brand-suggestion',
  'POST /leads/:leadId/call-status',
  'POST /leads/:leadId/calls',
  'GET /leads/:leadId/campaigns',
  'POST /leads/:leadId/comments',
  'DELETE,PUT /leads/:leadId/comments/:commentId',
  'GET /leads/:leadId/contact-plan',
  'GET /leads/:leadId/contacts',
  'GET /leads/:leadId/crm',
  'GET,PATCH /leads/:leadId/deal-fields',
  'GET /leads/:leadId/dna',
  'GET /leads/:leadId/dna/changes',
  'GET /leads/:leadId/dna/logo',
  'GET /leads/:leadId/dna/progress',
  'GET /leads/:leadId/dna/sources',
  'GET /leads/:leadId/handoff',
  'GET /leads/:leadId/image',
  'GET /leads/:leadId/incoming',
  'GET /leads/:leadId/intake',
  'PUT /leads/:leadId/pipeline-status',
  'GET /leads/:leadId/research-profile',
  'GET /leads/:leadId/sales',
  'PATCH /leads/:leadId/sales-next-step',
  'POST /leads/:leadId/sales/calls',
  'POST /leads/:leadId/sales/calls/:callId/result',
  'PUT /leads/:leadId/sales/deal',
  'POST /leads/:leadId/sales/later',
  'POST /leads/:leadId/sales/take',
  'GET /leads/:leadId/tasks',
  'GET /leads/:leadId/video',
  'PUT /leads/:leadId/video/link',
  'GET /leads/:leadId/video/prefill',
  'POST,PUT /leads/:leadId/video/script',
  'GET /leads/:leadId/whatsapp',
  'POST /leads/:leadId/whatsapp/draft',
  'POST /leads/:leadId/whatsapp/link',
  'POST /leads/:leadId/whatsapp/opt-in',
  'POST /leads/:leadId/whatsapp/opt-out',
  'GET /leads/check-duplicate',
  'GET,POST /my-tasks',
  'DELETE,PATCH /my-tasks/:taskId',
  'POST /my-tasks/:taskId/complete',
  'POST /my-tasks/:taskId/reopen',
  'GET /pipeline-board',
  'GET /pipeline-summary',
  'GET /revenue/deals',
  'GET /sales',
  'GET /sales/calls/:callId/invite.ics',
  'GET /sales/reasons-summary',
  'GET,POST /saved-views',
  'DELETE,PATCH /saved-views/:viewId',
  'PUT /saved-views/:viewId/pin',
  'GET /scorecard',
  'GET /scorecard/revenue-targets',
  'GET /snippets',
  'GET /templates',
  'GET /templates/:id',
  'GET /templates/:id/preview',
  'GET /templates/:id/revisions',
  'GET /today',
]);

// These routes explicitly require Manager or Sales privileges before project
// resolution. All other project probes must hide membership with exactly 404.
const roleFirst = methods([
  'GET /video-sender',
  'PUT /video-sender',
  'GET,PUT /nba/settings',
  'GET,PUT /assistant/members',
  'GET /assistant/audit',
  'PUT /assistant/tools',
  'PUT /assistant/members/:accountId/block',
  'DELETE /',
  'PUT /ai',
  'POST /ai/test',
  'PUT /branding',
  'DELETE,PUT /logo',
  'GET /api/admin/request-history/:projectId/:traceId/operations',
  'POST /api/dna-questions',
  'DELETE,PUT /api/dna-questions/:id',
  'PUT /api/dna-questions/order',
  'GET,PUT,DELETE /api/video-rules',
  'GET /api/video-rules/:id',
  'POST /api/video-rules/:id/restore',
  'POST /approved-answers',
  'PUT /approved-answers/:id',
  'GET,POST /assignment-rules',
  'DELETE,PUT /assignment-rules/:ruleId',
  'POST /assignment-rules/apply',
  'GET,PUT /assignment-rules/daily-share',
  'POST /assignment-rules/daily-share/run',
  'GET /assignment-rules/preview',
  'POST /assignment-rules/reorder',
  'GET /assignment-rules/test',
  'POST /campaigns',
  'PUT /campaigns/:id',
  'GET /campaigns/:id/link',
  'POST /campaigns/:id/members',
  'DELETE,PATCH /campaigns/:id/members/:leadId',
  'POST /campaigns/:id/rotate-link',
  'POST /campaigns/:id/status',
  'GET /campaigns/:id/submissions',
  'DELETE /campaigns/:id/submissions/:submissionId/personal-data',
  'GET /decision-insights',
  'GET /deletion-summary',
  'POST /duplicates/merge',
  'GET /duplicates/merge-preview',
  'POST /inquiries/escalate',
  'POST /leads/:leadId/audit/void',
  'POST /leads/:leadId/incoming/:messageId/remove-block',
  'POST /leads/:leadId/sales/calls',
  'POST /leads/:leadId/sales/calls/:callId/result',
  'PUT /leads/:leadId/sales/deal',
  'POST /leads/:leadId/sales/later',
  'PUT /leads/:leadId/sales/owner',
  'POST /leads/:leadId/sales/take',
  'DELETE /leads/:leadId/whatsapp',
  'GET /mailbox',
  'GET,PUT /mailbox/email',
  'GET /mailbox/email/tests',
  'POST /mailbox/email/test',
  'POST /mailbox/incoming/:id/link',
  'POST /mailbox/incoming/:id/read',
  'GET,PUT /mailbox/settings',
  'POST /mailbox/sync',
  'GET /reports/check-outcomes',
  'GET /sales',
  'PUT /scorecard/revenue-targets',
  'POST /templates/:id/approve',
  'POST /templates/:id/retire',
  'GET,POST /website-forms',
  'DELETE,PUT /website-forms/:formId',
  'POST /website-forms/:formId/rotate',
  'GET /website-forms/:formId/snippet',
]);

// Additional restrictions for the unowned, unchecked lead, the missing private
// action and the Sales-only handoff. These are denials, never successful probes.
const bdaDenied = methods([
  'GET /assistant/actions/:id',
  'POST /assistant/actions/:id/cancel',
  'POST /assistant/actions/:id/confirm',
  'POST /assistant/actions/:id/undo',
  'PUT /leads/:leadId/brand',
  'PUT /leads/:leadId/came-to-us',
  'POST /leads/:leadId/check',
  'POST /leads/:leadId/check-decision',
  'POST /leads/:leadId/outreach-hold',
  'PATCH /leads/:leadId/deal-fields',
  'POST /leads/:leadId/dna',
  'POST /leads/:leadId/dna/capture',
  'DELETE /leads/:leadId/dna/logo',
  'POST /leads/:leadId/handoff',
  'PUT /leads/:leadId/lane-channel',
  'PATCH /leads/:leadId/sales-next-step',
  'POST /leads/:leadId/sales/calls',
  'POST /leads/:leadId/sales/calls/:callId/result',
  'PUT /leads/:leadId/sales/deal',
  'POST /leads/:leadId/sales/later',
  'POST /leads/:leadId/sales/take',
  'POST /leads/:leadId/video/cost',
  'GET /sales',
]);
const salesDenied = methods([
  ...introRoutes,
  'GET /api/lead-library/catalog',
  'GET /api/lead-library/jobs/active',
  'GET /api/me/daily-progress',
  'GET /assistant/actions/:id',
  'POST /assistant/actions/:id/cancel',
  'POST /assistant/actions/:id/confirm',
  'POST /assistant/actions/:id/undo',
  'PUT /leads/:leadId/pipeline-status',
  'PUT /leads/:leadId/video/link',
  'GET /leads/:leadId/video/prefill',
  'POST,PUT /leads/:leadId/video/script',
]);
const viewDenied = methods([
  'GET /mailbox/email/tests',
  'GET /api/settings/data-audit',
  'GET /api/settings/flow-usage',
  'GET /api/video-rules',
  'GET /api/video-rules/:id',
  'GET /api/bulk-imports',
  'GET /api/bulk-imports/runs',
  'GET /api/ai-workers',
  'GET /api/admin/ai-service-logs',
  'GET /api/admin/audit',
  'GET /api/admin/request-history',
  'GET /api/admin/request-history/:projectId/:traceId/operations',
  'GET /api/admin/request-history/capture',
  'GET /api/workspace/exports/:id/download',
  'GET /api/workspace/onboarding',
  'GET /sales/calls/:callId/invite.ics',
]);

// Probes for missing child records, disabled integrations, workflow prerequisites
// and invalid input have one specific expected error. New routes default to success.
const missingRecord = methods([
  ...introMissing,
  'POST /api/bulk-imports/:id/run',
  'POST /api/bulk-imports/runs/:id/pause',
  'POST /api/bulk-imports/runs/:id/resume',
  'POST /api/bulk-imports/runs/:id/stop',
  'DELETE,GET /leads/:leadId/dna/logo',
  'GET /assistant/turns/:clientTurnId',
  'GET /lead-library/jobs/:id',
  'POST /lead-library/jobs/:id/cancel',
  'POST /lead-library/jobs/:id/add',
  'POST /lead-library/jobs/:id/preview',
  'GET /api/admin/request-history/:projectId/:traceId/operations',
  'GET /api/guides/:phase',
  'GET /api/guides/:phase/:file',
  'GET /api/guides/:phase/img/:image',
  'POST /api/notifications/:id/read',
  'POST /api/notifications/project/:id/read',
  'DELETE,PUT /api/ai-workers/:key',
  'POST /api/ai-workers/:key/sign-in',
  'POST /api/ai-workers/:key/sign-in/check',
  'POST /api/ai-workers/:key/sign-in/code',
  'DELETE,PUT /api/settings/signup-domains/:domain',
  'GET /api/workspace/exports/:id/download',
  'GET /api/workspace/limits',
  'GET /api/workspace/logo',
  'GET /logo',
  'DELETE,PUT /assignment-rules/:ruleId',
  'GET /assistant/actions/:id',
  'POST /assistant/actions/:id/cancel',
  'POST /assistant/actions/:id/confirm',
  'POST /assistant/actions/:id/undo',
  'DELETE /campaigns/:id/submissions/:submissionId/personal-data',
  'POST /duplicates/decision',
  'POST /duplicates/merge',
  'GET /duplicates/merge-preview',
  'GET /email/files/:fileId',
  'PATCH,PUT /funnels/:funnelId',
  'GET,POST /funnels/:funnelId/enrollments',
  'POST /funnels/:funnelId/enrollments/:enrollmentId/approve',
  'POST /funnels/:funnelId/enrollments/:enrollmentId/pause',
  'POST /funnels/:funnelId/enrollments/:enrollmentId/resume',
  'POST /funnels/:funnelId/preview',
  'POST /inbox/:messageId/handled',
  'POST /leads/:leadId/conflicts/apply',
  'DELETE,PATCH /leads/:leadId/contacts/:contactId',
  'GET /leads/:leadId/contacts/:contactId/campaigns',
  'PATCH /leads/:leadId/incoming/:messageId',
  'POST /leads/:leadId/incoming/:messageId/analyze',
  'POST /leads/:leadId/incoming/:messageId/remove-block',
  'POST /leads/:leadId/incoming/:messageId/suggest-reply',
  'POST /mailbox/incoming/:id/link',
  'POST /mailbox/incoming/:id/read',
  'DELETE,PUT /mailboxes/:mailboxId',
  'POST /mailboxes/:mailboxId/check-dns',
  'GET,PUT /mailboxes/:mailboxId/incoming',
  'POST /mailboxes/:mailboxId/pause',
  'POST /mailboxes/:mailboxId/resume',
  'POST /mailboxes/:mailboxId/sync',
  'POST /mailboxes/:mailboxId/test',
  'PUT /outbox/:id',
  'POST /outbox/:id/cancel',
  'POST /qualification-jobs/:jobId/stop',
  'GET /sales/calls/:callId/invite.ics',
  'POST /signals/:signalId/accept',
  'PATCH /signals/:signalId/company',
  'POST /signals/:signalId/dismiss',
  'POST /signals/:signalId/proposal',
  'PATCH /signals/:signalId/workflow',
  'DELETE,PATCH /signals/queries/:queryId',
  'POST /signals/queries/:queryId/run',
  'DELETE /sources/:sourceId',
  'GET /sources/:sourceId/download',
  'POST /tasks/:taskId/skip',
  'PUT /training/suggestions/:id',
  'POST /training/suggestions/:id/dismiss',
  'POST /training/suggestions/approve',
  'GET /training/versions/:version',
  'DELETE,PUT /website-forms/:formId',
  'POST /website-forms/:formId/rotate',
  'GET /website-forms/:formId/snippet',
]);
const prerequisite = methods([
  ...introChanges,
  'POST /api/ai-workers',
  'POST /assignment-rules/daily-share/run',
  'POST /lead-library/jobs',
  'POST /api/lead-library/refresh',
  'POST /api/account/calendar/connect',
  'PUT /api/account/slack',
  'POST /api/settings/google-places/test',
  'POST /api/settings/system-email/test',
  'POST /api/settings/tavily/test',
  'POST /api/workspace/export',
  'POST /api/workspace/onboarding/complete',
  'POST /ai/test',
  'POST /archive/below-50',
  'POST /assistant/messages',
  'POST /leads/:leadId/audit',
  'POST /leads/:leadId/audit/void',
  'POST /leads/:leadId/call-status',
  'POST /leads/:leadId/calls',
  'POST /leads/:leadId/check',
  'POST /leads/:leadId/check-decision',
  'POST /leads/:leadId/website-move',
  'POST /leads/:leadId/dna/refresh',
  'POST /leads/:leadId/email',
  'DELETE,GET,PUT /leads/:leadId/email/draft',
  'POST /leads/:leadId/email/as-template',
  'POST /leads/:leadId/email/check-fields',
  'POST /leads/:leadId/email/draft-ai',
  'POST /leads/:leadId/email/draft/approve',
  'POST /leads/:leadId/email/improve',
  'POST /leads/:leadId/email/preview',
  'POST /leads/:leadId/email/test',
  'POST /leads/:leadId/email/schedule',
  'POST /leads/:leadId/handoff',
  'POST /leads/:leadId/image',
  'PUT /leads/:leadId/pipeline-status',
  'POST /leads/:leadId/qualify',
  'POST /leads/:leadId/quick-decision',
  'POST /leads/:leadId/reopen',
  'POST /leads/:leadId/restore',
  'POST /leads/:leadId/outreach-hold',
  'POST /leads/:leadId/review',
  'POST /leads/:leadId/sales/calls',
  'POST /leads/:leadId/sales/calls/:callId/result',
  'PUT /leads/:leadId/sales/deal',
  'POST /leads/:leadId/sales/later',
  'PUT /leads/:leadId/sales/owner',
  'PUT /leads/:leadId/video/link',
  'GET /leads/:leadId/video/prefill',
  'POST,PUT /leads/:leadId/video/script',
  'POST /leads/:leadId/whatsapp/draft',
  'POST /leads/:leadId/whatsapp/link',
  'POST /leads/discover',
  'POST /leads/import/screen',
  'POST /leads/qualify-many',
  'POST /mailbox/email/test',
  'PUT /mailbox/settings',
  'POST /mailbox/sync',
  'POST /qualification-jobs',
  'POST /qualification-jobs/code',
  'POST /quick-decisions',
  'POST /restore',
  'POST /training/duplicates/remove',
]);
const invalidInput = methods([
  'POST /leads/:leadId/company-check',
  'POST /leads/:leadId/send-gate',
  'POST /api/bulk-imports',
  'POST /api/bulk-imports/preview',
  'PUT /api/bulk-imports/:id',
  'DELETE /api/bulk-imports/:id',
  'PUT /api/lead-library/settings',
  'POST /alerts/test',
  'POST /api/account/calendar/callback',
  'GET /api/integrations/upwork/callback',
  'POST /api/settings/jev/test',
  'PUT /api/settings/system-email',
  'POST /api/settings/upwork/oauth/start',
  'POST /api/settings/upwork/test',
  'POST /assignment-rules/reorder',
  'POST /outbox/:id/restore',
  'POST /signals/upwork/sync-services',
  'POST /training/analyze',
  'POST /training/publish',
]);

function expected(route: Route, caller: Caller): number[] | undefined {
  const policyKey = route.method.toUpperCase() + ' ' + (route.path.replace(project, '') || '/');
  const { method, path, key, managerOnly } = route;
  if (publicRoutes.has(key)) return;
  if (caller === 'Anonymous') return [401];
  // Neither project in this fixture uses agy. View as follows the viewed membership.
  if (key === 'GET /api/agy/quota') return caller.startsWith('Manager') ? [200] : [403];
  const dnaQuestions = path.startsWith('/api/dna-questions');
  const videoRules = path.startsWith('/api/video-rules');
  const scoped = path.includes(':projectId') || dnaQuestions || videoRules;
  if (caller.startsWith('View as')) {
    if (
      viewDenied.has(policyKey) ||
      (caller === 'View as Sales' && policyKey === 'GET /reports/email-activity') ||
      (method !== 'get' && !sessionControls.has(key)) ||
      key === callback ||
      (path.startsWith(project + '/assistant/') &&
        !path.endsWith('/brief') &&
        !path.endsWith('/suggestions'))
    )
      return [403];
  }
  if (caller === 'Manager (archived)') {
    const status = archivedManagerAllowlist.get(key);
    if (status !== undefined) return [status];
    if (path === project + '/nba' || path.startsWith(project + '/assistant/')) return [409];
    if (dnaQuestions && method !== 'get') return [409];
    if (videoRules) return [409];
    if (path === project + '/video-sender' || path.includes('/intro-videos')) return [409];
    if (scoped && method !== 'get') return [409];
    if (policyKey === 'GET /sales/calls/:callId/invite.ics') return [409];
  }
  if (caller === 'Outsider' && scoped) return [roleFirst.has(policyKey) ? 403 : 404];
  if (managerOnly && ['BDA', 'Sales', 'Outsider'].includes(caller)) return [403];
  if (caller === 'BDA' && bdaDenied.has(policyKey)) return [403];
  if (
    caller === 'Sales' &&
    (salesDenied.has(policyKey) || (path.startsWith(project) && !salesAccess.has(policyKey)))
  )
    return [403];
  if (caller === 'Manager' && policyKey === 'POST /leads/:leadId/sales/take') return [403];
  if (policyKey === 'GET /leads/:leadId/intro-videos') return [200];
  if (missingRecord.has(policyKey)) return [404];
  if (prerequisite.has(policyKey)) return [409];
  if (invalidInput.has(policyKey)) return [400];
  if (policyKey === 'POST /api/settings/llm/detect') return [422];
  if (
    ['POST /approved-answers', 'POST /campaigns/:id/members', 'POST /templates'].includes(policyKey)
  )
    return [201];
  if (
    [
      'PUT /approved-answers/:id',
      'PATCH /campaigns/:id/members/:leadId',
      'DELETE /campaigns/:id/members/:leadId',
      'POST /templates/:id/approve',
      'POST /templates/:id/retire',
    ].includes(policyKey)
  )
    return [200];
  return [200, 201, 202, 204];
}

test('matrix detects missing Manager middleware and a broken permitted handler', async () => {
  const app = express();
  const path = project + '/approved-answers';
  app.post(path, (_req, res) => res.sendStatus(201)); // deliberately missing adminOnly
  app.get(path, (_req, res) => res.sendStatus(500));
  const routes = enumerate(app, new Map());
  for (const route of routes) {
    const url = urlFor(route, 1, 'BDA');
    const res = await request(app)[route.method](url);
    const allowed = expected(route, 'BDA');
    assert.ok(allowed && !allowed.includes(res.status));
    if (route.method === 'get')
      for (const status of [403, 404, 500]) assert.ok(!allowed.includes(status));
  }
  assert.equal(routes.length, 2);
});

test(
  'HTTP access matrix across all registered methods and paths',
  { timeout: 180_000 },
  async (t) => {
    const { db, call, sessions, routes } = await fixture(t);
    const projectAiUids = new Map<number, string>(
      (
        db.prepare('SELECT id, ai_uid FROM projects').all() as Array<{ id: number; ai_uid: string }>
      ).map((row) => [row.id, row.ai_uid]),
    );
    for (const projectId of projectAiUids.keys())
      memberRevisions.set(projectId, assistantMembers(db, projectId).revision);
    const failures: string[] = [];
    let checks = 0;
    for (const route of routes) {
      for (const caller of callers) {
        const id = caller === 'Manager (archived)' ? 2 : 1;
        const url = urlFor(route, id, caller);
        const allowed = expected(route, caller);
        const label = route.key + ' | ' + caller;
        // Even point reads can update bookkeeping. Isolate every probe, including sign-out
        // and View as changes, while keeping the original session cookie and CSRF token.
        const isolate =
          route.key !== deletion || (caller !== 'Manager' && caller !== 'Manager (archived)');
        if (isolate) db.exec('SAVEPOINT probe');
        try {
          const res = await probe(
            call(route.method, url, sessions[caller]),
            route,
            id,
            caller,
            projectAiUids,
          );
          if (allowed) {
            checks++;
            if (!allowed.includes(res.status)) {
              failures.push(label + ' expected ' + allowed.join(' or ') + ', got ' + res.status);
            }
          } else if (res.status === 429 || res.status >= 500) {
            failures.push(label + ' unexpected ' + res.status);
          }
        } finally {
          if (isolate) db.exec('ROLLBACK TO probe; RELEASE probe');
        }
      }
    }
    t.diagnostic(
      routes.length +
        ' unique routes, ' +
        routes.length * callers.length +
        ' requests, ' +
        checks +
        ' status checks',
    );
    assert.deepEqual(failures, []);
  },
);
