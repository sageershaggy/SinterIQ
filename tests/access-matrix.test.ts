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
import { adminOnly, passwordHash } from '../server/auth';
import { SANDBOX_GUIDES_ORIGIN } from '../server/guides';
import { salesAllowlist } from '../server/roles';
import { chromeExtensionId } from '../shared/extension-capture';

const project = '/api/projects/:projectId';
const deletion = 'DELETE ' + project;
const restore = 'POST ' + project + '/restore';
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
  'GET /e/o/:file', // Opaque email open pixel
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
    stack: { handle: express.RequestHandler }[];
  };
};

// Assigned BDAs manage campaign membership. Campaign settings remain Manager-only.
const campaignMemberWrites = new Set([
  'post /campaigns/:id/members',
  'patch /campaigns/:id/members/:leadId',
  'delete /campaigns/:id/members/:leadId',
]);

// Keep the policy independent of the presence of adminOnly. Losing the middleware
// must still fail the test. Some handlers check the role after checking membership.
function requiresManager(method: Method, path: string) {
  const write = method !== 'get';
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
  if (/^\/api\/(admin|users|mailboxes)(\/|$)/.test(path)) return true;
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
  if (campaignMemberWrites.has(method + ' ' + rel)) return false;
  if (rel.startsWith('/campaigns')) return write || /\/(link|submissions)$/.test(rel);
  return [
    'delete /',
    'get /deletion-summary',
    'post /archive',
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
          const managerOnly =
            unique.get(key)?.managerOnly ||
            requiresManager(method, path) ||
            route.stack.some((layer) => layer.handle === adminOnly);
          unique.set(key, { method, path, key, managerOnly });
        }
      }
    }
  }
  const routes = app as unknown as { _router?: { stack: Layer[] }; router: { stack: Layer[] } };
  walk((routes._router ?? routes.router).stack);
  for (const key of [
    ...publicRoutes,
    ...sessionControls,
    ...archivedManagerAllowlist.keys(),
    callback,
  ]) {
    assert.ok(unique.has(key), 'Missing expected route ' + key);
  }
  // Deletion needs VACUUM INTO outside a transaction. Run it last on the disposable projects.
  return [...unique.values()].sort(
    (a, b) => Number(a.key === deletion) - Number(b.key === deletion),
  );
}

const password = 'Disposable-matrix-2026';
const token = 'a'.repeat(64);
const uuid = '11111111-1111-4111-8111-111111111111';
const company = 'Matrix Industries';
const note = 'The company makes industrial equipment for manufacturers.';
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
    generate: async () => ({ ok: true }),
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
  return { db, call, sessions, routes: enumerate(app, mounts) };
}

function urlFor(route: Route, id: number) {
  const params: Record<string, string> = {
    projectId: String(id),
    leadId: String(id),
    token,
    traceId: '1'.repeat(32),
    key: 'qualify_threshold',
    phase: 'phase-1',
    file: route.path.startsWith('/e/o/') ? token + '.gif' : 'user-guide',
    image: 'example.png',
    domain: 'example.org',
  };
  if (route.path.includes('/assistant/')) params.id = uuid;
  if (route.path.startsWith('/api/dna-questions/')) params.id = String(900 + id);
  if (route.path.startsWith('/api/users/')) params.id = '4';
  return route.path
    .replace('{*token}', route.path.startsWith('/f/') ? token + '.' + 'b'.repeat(32) : token)
    .replace(/:(\w+)/g, (_, name: string) => params[name] ?? '1');
}

function probe(req: request.Test, route: Route, id: number, caller: Caller) {
  const rel = route.path.startsWith(project) ? route.path.slice(project.length) : route.path;
  if (route.method === 'get') {
    const query: Record<string, object> = {
      '/api/dna-questions': { project_id: id },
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
  if (rel === '/api/workspace/logo' || rel === '/email/files') {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==',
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
  const campaign = {
    name,
    channel: 'LinkedIn ad',
    brand_id: 1,
    service: 'Research',
    lane: 'UAE SMEs',
    headline: name,
    intro: note,
    consent_text: note,
    privacy_url: 'https://matrix.example/privacy',
    assign_to: null,
    daily_cap: 100,
  };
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
    'post /api/brands': { name, services: ['Research'], colour: '#113355' },
    'post /api/brands/reorder': { ids: [2, 1] },
    'put /api/brands/:brandId': { name, services: ['Research'], colour: '#113355' },
    'put /api/settings/qualification': { qualify_threshold: 60 },
    'post /api/settings/signup-domains': { domain: 'example.org' },
    'put /api/settings/research': { web_search: true },
    'post /api/users/:id/link': { deliver: false },
    'put /api/workspace': { company_name: company },
    'put /api/workspace/settings/:key': { value: 60 },
    'post /api/workspace/onboarding/skip': { key: 'team' },
    'put /api/settings/calendar': {
      provider: 'google',
      client_id: 'fixture',
      client_secret: 'fixture',
    },
    'put /api/settings/slack': { bot_token: 'fixture', signing_secret: 'fixture' },
    'put /api/settings/audits': { weekly_cap: 10, stage_enabled: false },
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
    'post /leads/:leadId/conflicts/apply': { revision, field: 'city', run_id: 1 },
    'post /leads/:leadId/whatsapp/opt-in': consent,
    'post /leads/:leadId/whatsapp/opt-out': consent,
    'post /leads/:leadId/whatsapp/link': { phone: consent.phone, message: note },
    'post /leads/:leadId/sales/calls': { scheduled_at: '2030-01-07T12:00:00Z', channel: 'PHONE' },
    'post /leads/:leadId/sales/calls/:callId/result': { result: 'NO_ANSWER' },
    'put /leads/:leadId/sales/deal': { outcome: 'LOST', lost_reason: note },
    'post /leads/:leadId/sales/later': { later_on: '2030-01-07' },
    'patch /leads/:leadId/sales-next-step': { sales_next_step: note },
    'post /leads/:leadId/video/cost': { cost_usd: 1 },
    'delete /': { confirm_name: 'Project ' + id },
    'put /': { name, revision },
    'post /sources': { title: name, content: note, revision },
    'post /sources/website': { url: 'https://matrix.example', revision },
    'post /training/analyze': { revision },
    'post /training/publish': { revision },
    'post /qualification-jobs': { scope: 'all' },
    'post /leads': { name },
    'put /leads/:leadId': { name, revision },
    'post /leads/assign': { ids, mode: 'even' },
    'post /leads/delete': { ids },
    'post /leads/decision': { ids, decision: 'QUALIFIED' },
    'post /leads/qualify-many': { ids },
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
    'post /duplicates/decision': { lead_a_id: id, lead_b_id: 5, decision: 'DIFFERENT' },
    'post /duplicates/merge': { keep_id: id, drop_id: 5, confirm: true },
    'post /website-forms': { campaign_id: 1, name },
    'put /website-forms/:formId': { name, daily_cap: 50, allowed_origins: [], active: true },
    'post /mailbox/incoming/:id/link': { lead_id: id },
    'put /alerts': { enabled: false },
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

function expected(route: Route, caller: Caller, url: string): number[] | undefined {
  const { method, path, key, managerOnly } = route;
  if (publicRoutes.has(key)) return;
  if (caller === 'Anonymous') return [401];
  const dnaQuestions = path.startsWith('/api/dna-questions');
  const scoped = path.includes(':projectId') || dnaQuestions;
  if (caller.startsWith('View as')) {
    if (
      (method !== 'get' && !sessionControls.has(key)) ||
      key === callback ||
      (path.startsWith(project + '/assistant/') && !path.endsWith('/brief'))
    )
      return [403];
  }
  if (caller === 'Manager (archived)') {
    const status = archivedManagerAllowlist.get(key);
    if (status !== undefined) return [status];
    if (path.startsWith(project + '/assistant/')) return [409];
    if (dnaQuestions && method !== 'get') return [409];
    if (scoped && method !== 'get') return [409, 403];
  }
  // Some routes check the role before resolving membership, others hide the project first.
  if (caller === 'Outsider' && scoped) return [403, 404];
  if (path.startsWith(project) && campaignMemberWrites.has(method + ' ' + path.slice(project.length))) {
    if (caller === 'Sales') return [403];
    // The fixture has no campaign. Assigned BDAs must reach the project-scoped lookup.
    if (caller === 'BDA' || caller === 'Manager') return [404];
  }
  if (managerOnly && ['BDA', 'Sales', 'Outsider'].includes(caller)) return [403];
  if (caller === 'Sales' && path.startsWith(project)) {
    const rel = url.slice('/api/projects/1'.length);
    if (
      (path === project + '/leads/:leadId/email' && method === 'post') ||
      !salesAllowlist.some(
        (entry) => entry.method === method.toUpperCase() && entry.pattern.test(rel),
      )
    )
      return [403];
  }
}

test(
  'HTTP access matrix across all registered methods and paths',
  { timeout: 180_000 },
  async (t) => {
    const { db, call, sessions, routes } = await fixture(t);
    const failures: string[] = [];
    let checks = 0;
    for (const route of routes) {
      for (const caller of callers) {
        const id = caller === 'Manager (archived)' ? 2 : 1;
        const url = urlFor(route, id);
        const allowed = expected(route, caller, url);
        const label = route.key + ' | ' + caller;
        // Even point reads can update bookkeeping. Isolate every probe, including sign-out
        // and View as changes, while keeping the original session cookie and CSRF token.
        const isolate =
          route.key !== deletion || (caller !== 'Manager' && caller !== 'Manager (archived)');
        if (isolate) db.exec('SAVEPOINT probe');
        try {
          const res = await probe(call(route.method, url, sessions[caller]), route, id, caller);
          if (allowed) {
            checks++;
            if (!allowed.includes(res.status)) {
              failures.push(label + ' expected ' + allowed.join(' or ') + ', got ' + res.status);
            }
          } else if (res.status === 429 || (res.status === 401 && !publicRoutes.has(route.key))) {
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
