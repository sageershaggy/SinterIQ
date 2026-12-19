import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import express from 'express';
import { createApp } from '../../server/app.ts';

const randomPassword = () => crypto.randomBytes(18).toString('hex') + 'Qa!';
const unavailable = async () => {
  throw Error('External service disabled for browser QA');
};

function transports() {
  const inbox = { uid_validity: '1', last_uid: 0, messages: [] };
  const sent = [];
  const web = { changed: false, reads: 0, calls: 0 };
  const options = {
    runJobs: false,
    clock: () => web.now ?? Date.now(),
    sendMail: async (_config, message) => {
      message.beforeSend?.();
      sent.push(message);
    },
    readInbox: async () => inbox,
    resolveTxt: async (name) =>
      name.startsWith('_dmarc')
        ? ['v=DMARC1; p=none']
        : name.includes('._domainkey.')
          ? ['v=DKIM1; k=rsa; p=FAKE']
          : ['v=spf1 -all'],
    fetchWebsite: async (url) => {
      if (new URL(url).hostname !== 'kestrel.example') throw Error('Unexpected fixture host');
      web.reads++;
      return {
        url,
        content:
          'Kestrel distributes industrial valves across regional service centers. Our logistics warehouse supports overnight spare parts delivery. We partner with European engineering brands.' +
          (web.changed
            ? ' Kestrel shifted focus from regional distribution to building in-house turbines for offshore energy.'
            : ''),
        truncated: false,
      };
    },
    generate: async (_config, _system, input, opts) => {
      if (web.plan && Array.isArray(input.slots)) return web.plan(input.slots, opts);
      if (web.evaluate) {
        if (input.approved_training) return web.evaluate(input, opts);
        if (_system.includes('extract company facts')) return { fields: [], notes: [] };
      }
      if (Array.isArray(input.questions) && typeof input.sources === 'string') {
        const match = /<source id="(\d+)"[^>]*>([\s\S]*?)<\/source>/.exec(input.sources);
        const quote = match?.[2].trim().slice(0, 70) || '';
        return {
          answers: input.questions.map(({ key }, index) => ({
            key,
            found: index === 0 && !!quote,
            answer: index ? '' : quote,
            evidence: index || !quote ? [] : [{ source_id: Number(match[1]), quote }],
          })),
        };
      }
      web.calls++;
      opts?.onUsage?.({ input_tokens: 350, output_tokens: 90 });
      return {
        notes: [
          {
            id: input.candidates[0].id,
            text: 'Shifted focus from regional distribution to building in-house turbines.',
          },
        ],
        material: true,
      };
    },
    fetchText: async () => '', // empty local robots.txt
    sendWebhook: unavailable,
    createDecision: unavailable,
    tavilySearch: async ({ query }) => {
      if (!web.searches) return unavailable();
      web.searches.push(query);
      return [
        {
          title: 'Harbour Freight LLC',
          url: 'https://harbour.example/',
          content: 'Request a quote for freight forwarding.',
        },
      ];
    },
    webSearch: unavailable,
    fetchPage: unavailable,
    robotsRequest: unavailable,
    fetchJson: unavailable,
  };
  return { options, inbox, web, sent };
}

// Activation requires HTTPS. Trust the ephemeral certificate only in these
// disposable browser contexts, which may load only their own loopback origin.
async function startServer(dir) {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-keyout',
      'key.pem',
      '-out',
      'cert.pem',
    ],
    { cwd: dir, stdio: 'ignore', windowsHide: true },
  );
  const server = https.createServer({
    key: fs.readFileSync(path.join(dir, 'key.pem')),
    cert: fs.readFileSync(path.join(dir, 'cert.pem')),
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

export async function withWorkspace({ browser, root, out, check, withEvidence }, scenario) {
  const parent = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(parent, 'imt-local-qa-'));
  const contexts = [],
    errors = [];
  let instance, server;
  try {
    server = await startServer(dir);
    const origin = 'https://127.0.0.1:' + server.address().port;
    const { options, inbox, web, sent } = transports();
    instance = createApp({ ...options, origin, dataDir: dir });
    instance.app.use(express.static(path.join(root, 'dist')));
    server.on('request', instance.app);

    async function account(username, role, admin) {
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 950 },
        serviceWorkers: 'block',
      });
      contexts.push(ctx);
      await ctx.route('**/*', (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
      );
      const page = await ctx.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror', (e) => errors.push(e.name));
      page.on('response', (r) => {
        if (
          r.status() === 502 &&
          r.url() === web.expectedFailure &&
          r.request().method() === 'POST'
        ) {
          web.expectedFailure = undefined;
          return;
        }
        if (r.status() >= 500) errors.push(r.status());
      });
      let token = '';
      async function req(method, url, body, expect = 200, label) {
        const target = new URL('/api' + url, origin);
        if (target.origin !== origin) throw Error('Only local requests allowed');
        const response = await ctx.request.fetch(target.href, {
          method,
          maxRedirects: 0,
          headers: { 'X-Requested-With': 'Innovista', 'X-CSRF-Token': token, Origin: origin },
          data: body,
        });
        if (label) check(label, response.status() === expect, response.status());
        if (response.status() !== expect)
          throw Error(
            method +
              ' ' +
              target.pathname +
              ' expected ' +
              expect +
              ', received ' +
              response.status(),
          );
        return response.json();
      }
      const password = randomPassword(),
        name = 'QA ' + username;
      if (admin) await admin.req('POST', '/users', { name, username, password, role }, 201);
      const login = await req(
        'POST',
        admin ? '/auth/login' : '/auth/setup',
        admin ? { username, password } : { name, username, password },
        admin ? 200 : 201,
        username + ' session',
      );
      token = login.csrf_token;
      return { name, id: login.user.id, page, req };
    }

    const manager = await account('manager-qa', 'admin');
    const owner = await account('bda-qa', 'researcher', manager);
    const sales = await account('sales-qa', 'sales', manager);
    const other = await account('bda-two', 'researcher', manager);
    const project = await manager.req('POST', '/projects', { name: 'Disposable QA' }, 201);
    const base = '/projects/' + project.id;
    for (const user of [owner, other, sales])
      await manager.req('PUT', '/users/' + user.id + '/projects', { project_ids: [project.id] });
    async function go({ page }, view, text) {
      await page.goto(origin + '/#' + base + '/' + view);
      await page.getByText(text, { exact: true }).first().waitFor();
      return page;
    }

    const email = 'qa@kestrel.example';
    const { id } = await manager.req(
      'POST',
      base + '/leads',
      { name: 'Kestrel Pumps', contact_email: email },
      201,
    );
    seedQualification(instance.db, project.id, id, owner.id, withEvidence);
    await scenario({
      instance,
      inbox,
      web,
      sent,
      manager,
      owner,
      sales,
      other,
      project,
      base,
      id,
      email,
      origin,
      go,
      check,
      out,
      randomPassword,
    });
    check(
      'No uncaught browser errors or unexpected HTTP 5xx responses',
      errors.length === 0,
      errors.length,
    );
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    if (server) {
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
    if (instance?.db.open) instance.db.close();
    // Never recurse into a supplied path. Reject replacement links before cleanup.
    if (
      path.dirname(dir) !== parent ||
      !path.basename(dir).startsWith('imt-local-qa-') ||
      fs.realpathSync(dir) !== dir
    )
      throw Error('Unexpected disposable workspace path');
    fs.rmSync(dir, { recursive: true, maxRetries: 3 });
  }
}

// Set up the state that would otherwise require training and a paid check.
// No test identity override or production database is used.
function seedQualification(db, projectId, leadId, ownerId, withEvidence) {
  const stamp = new Date().toISOString();
  const snapshot = {
    project: { name: 'Disposable QA', description: 'test', website: '' },
    rubric: { summary: 'Test', criteria: [], exclusions: [], questions: [], categories: [] },
    sources: [],
  };
  const result = {
    outreach: {
      contact_name: 'QA Visitor',
      contact_role: 'Company director',
      contact_source_ids: [],
      why_qualified: 'Slow mobile catalog',
      call_script: 'Talk about service',
    },
    opportunity: { summary: 'Simplify quote requests', source_ids: ['E1'] },
    criteria: [],
    gaps: [],
    blockers: [],
    exclusions: [],
    next_steps: [],
    service_fit: [
      { category: 'Catalog', fit: 'GOOD', reason: 'Simplify quote requests', source_ids: ['E1'] },
    ],
  };
  const evidence = withEvidence
    ? [
        {
          id: 'E1',
          kind: 'site_health',
          title: 'Website health',
          url: 'https://kestrel.example',
          content: 'Slow mobile catalog',
          captured_at: stamp,
        },
      ]
    : [];
  db.transaction(() => {
    db.prepare(
      "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES (?,?,'NEW','QUALIFIED','Tester',?)",
    ).run(projectId, leadId, stamp);
    db.prepare('UPDATE projects SET revision=1,trained_revision=1,active_version=1 WHERE id=?').run(
      projectId,
    );
    db.prepare(
      "INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,1,?,?,'Tester')",
    ).run(projectId, JSON.stringify(snapshot), stamp);
    const run = db
      .prepare(
        "INSERT INTO qualification_runs(project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by) VALUES(?,?,1,1,?,?,'test','test',?,'Tester')",
      )
      .run(projectId, leadId, JSON.stringify(result), JSON.stringify(evidence), stamp);
    db.prepare(
      "UPDATE leads SET status='QUALIFIED',score=85,latest_run_id=?,training_version=1,qualified_revision=revision,assigned_to=?,website='https://kestrel.example' WHERE project_id=? AND id=?",
    ).run(run.lastInsertRowid, ownerId, projectId, leadId);
  })();
}
