import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import {
  extractAtsBoardsFromHtml,
  scanLeadForAtsBoards,
} from '../server/signal-sources/ats-discover';

const password = 'Disposable-track2-ats-2026';
type Agent = ReturnType<typeof request.agent>;

function call(
  agent: Agent,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  url: string,
  csrf: string,
) {
  return agent[method]('/api' + url)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', csrf);
}

test('extractAtsBoardsFromHtml detects Greenhouse, Lever, and Ashby board tokens and deduplicates', () => {
  const html = `
    <html><body>
      <a href="https://boards.greenhouse.io/acme/jobs/123">Role 1</a>
      <a href="https://boards.greenhouse.io/acme">All Acme roles</a>
      <a href="https://jobs.lever.co/beta-inc/456-abc">Lever role</a>
      <a href="https://jobs.ashbyhq.com/gamma_hq/apply">Ashby role</a>
      <a href="https://example.com/about">About</a>
    </body></html>
  `;
  const boards = extractAtsBoardsFromHtml(html, 'https://acme.example');
  assert.deepEqual(boards, [
    { source: 'greenhouse', board_token: 'acme' },
    { source: 'lever', board_token: 'beta-inc' },
    { source: 'ashby', board_token: 'gamma_hq' },
  ]);
});

test('scanLeadForAtsBoards inspects homepage and /careers page including redirects', async () => {
  const seen: string[] = [];
  const found = await scanLeadForAtsBoards('https://kestrel.example', async (url) => {
    seen.push(url);
    if (url === 'https://kestrel.example' || url === 'https://kestrel.example/') {
      return {
        url: 'https://kestrel.example/',
        status: 200,
        contentType: 'text/html',
        text: '<a href="/careers">Careers</a>',
      };
    }
    if (url === 'https://kestrel.example/careers') {
      return {
        url: 'https://boards.greenhouse.io/kestrel-labs',
        status: 200,
        contentType: 'text/html',
        text: '<html>Kestrel Careers</html>',
      };
    }
    throw new Error('Unexpected URL: ' + url);
  });

  assert.equal(seen.length, 2);
  assert.deepEqual(found, [{ source: 'greenhouse', board_token: 'kestrel-labs' }]);
});

test('POST /signals/discover-boards enforces admin/project scope and marks already configured boards', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track2-ats-api-'));
  const scannedWebsites: string[] = [];
  const app = createApp({
    dataDir,
    runJobs: false,
    discoverAtsBoards: async (website) => {
      scannedWebsites.push(website);
      if (website.includes('acme.example'))
        return [{ source: 'greenhouse', board_token: 'acme' }];
      if (website.includes('beta.example'))
        return [{ source: 'lever', board_token: 'beta-co' }];
      return [];
    },
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Admin',
    username: 'ats-admin',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const p1 = (await admin('post', '/projects').send({ name: 'Project A' })).body.id as number;
  const p2 = (await admin('post', '/projects').send({ name: 'Project B' })).body.id as number;

  // Create researcher assigned only to p1
  const resUser = await admin('post', '/users').send({
    name: 'Researcher',
    username: 'ats-researcher',
    password,
    role: 'researcher',
  });
  assert.equal(resUser.status, 201);
  await admin('put', `/users/${resUser.body.id}/projects`).send({ project_ids: [p1] });

  const researcher = request.agent(app.app);
  const login = await call(researcher, 'post', '/auth/login', '').send({
    username: 'ats-researcher',
    password,
    portal: 'guest',
  });
  assert.equal(login.status, 200);

  // Assigned researcher -> 403
  assert.equal(
    (
      await call(
        researcher,
        'post',
        `/projects/${p1}/signals/discover-boards`,
        login.body.csrf_token,
      ).send({})
    ).status,
    403,
  );
  // Unassigned project -> 404
  assert.equal(
    (
      await call(
        researcher,
        'post',
        `/projects/${p2}/signals/discover-boards`,
        login.body.csrf_token,
      ).send({})
    ).status,
    404,
  );

  // Add two leads in p1 and configure acme greenhouse query already
  const l1 = await admin('post', `/projects/${p1}/leads`).send({
    name: 'Acme Corp',
    website: 'https://acme.example',
  });
  const l2 = await admin('post', `/projects/${p1}/leads`).send({
    name: 'Beta Co',
    website: 'https://beta.example',
  });
  assert.equal(l1.status, 201);
  assert.equal(l2.status, 201);

  const existingQ = await admin('post', `/projects/${p1}/signals/queries`).send({
    source: 'greenhouse',
    board_token: 'acme',
  });
  assert.equal(existingQ.status, 201);

  const discovered = await admin('post', `/projects/${p1}/signals/discover-boards`).send({});
  assert.equal(discovered.status, 200, discovered.text);
  assert.equal(discovered.body.scanned, 2);
  assert.equal(scannedWebsites.length, 2);
  assert.equal(discovered.body.boards.length, 2);

  const acmeBoard = discovered.body.boards.find(
    (b: { board_token: string }) => b.board_token === 'acme',
  );
  const betaBoard = discovered.body.boards.find(
    (b: { board_token: string }) => b.board_token === 'beta-co',
  );
  assert.equal(acmeBoard.already_configured, true);
  assert.equal(acmeBoard.source, 'greenhouse');
  assert.equal(acmeBoard.company_name, 'Acme Corp');
  assert.equal(betaBoard.already_configured, false);
  assert.equal(betaBoard.source, 'lever');
  assert.equal(betaBoard.company_name, 'Beta Co');
});
