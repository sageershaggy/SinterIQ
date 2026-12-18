import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { smoke } from '../scripts/smoke-check';
import { createApp } from '../server/app';
import { createInitialAdministrator } from '../server/auth';

test('deployment smoke uses only login and reads on the first active project', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-smoke-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const server = http.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;

  // createApp takes a directory for secrets and always joins innovista.db onto it.
  const join = path.join;
  const dbPath = t.mock.method(path, 'join', (...parts: string[]) =>
    parts[0] === dataDir && parts[1] === 'innovista.db' ? ':memory:' : join(...parts),
  );
  const { app, db } = createApp({ dataDir, origin, runJobs: false });
  dbPath.mock.restore();
  t.after(() => {
    db.close();
  });
  assert.ok(db.memory);
  const username = 'smoke.manager';
  const password = crypto.randomUUID();
  await createInitialAdministrator(db, { username, password, name: 'Manager' });
  db.exec(`INSERT INTO projects(id,name,created_at,updated_at,archived_at)
    VALUES (1,'Old',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
           (2,'First',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL),
           (3,'Next',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL)`);
  app.get('/', (_req, res) => res.sendFile(path.resolve('index.html')));
  const requests: string[] = [];
  const healthAttempts: number[] = [];
  server.on('request', (req, res) => {
    requests.push(req.method + ' ' + req.url);
    if (req.url === '/api/health') healthAttempts.push(performance.now());
    if (req.url === '/api/health' && healthAttempts.length === 1) {
      res.writeHead(429, { 'Retry-After': '1' }).end();
      return;
    }
    app(req, res);
  });
  const output: string[] = [];
  const result = await smoke(
    { SMOKE_ORIGIN: origin, SMOKE_USERNAME: username, SMOKE_PASSWORD: password },
    (line) => output.push(line),
  );
  const report = output.join('\n');
  for (const value of [origin, username, password]) assert.ok(!report.includes(value));
  assert.deepEqual(
    requests.filter((r) => !r.startsWith('GET ')),
    ['POST /api/auth/login'],
  );
  assert.equal(result, 0, report);
  assert.equal(healthAttempts.length, 2);
  assert.ok(healthAttempts[1] - healthAttempts[0] >= 1000);
  assert.match(report, /Assistant +PASS .*locked/);
  assert.ok(requests.includes('GET /api/projects/2/mailboxes'));
  assert.ok(requests.includes('GET /api/projects/2/today'));
  assert.ok(!requests.some((r) => /projects\/[13]\b/.test(r)));
});
