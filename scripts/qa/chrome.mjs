/**
 * One invocation creates a fresh workspace per scenario. The CLI deliberately
 * takes no origin, credentials, existing data directory or arbitrary module.
 */
import '../../tests/env.ts';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withWorkspace } from './workspace.mjs';
import { delivery } from './delivery.mjs';
import { discovery } from './discovery.mjs';
import { guided } from './guided.mjs';
import { qualification } from './qualification.mjs';
import { companies } from './companies.mjs';
import { profile } from './profile.mjs';
import { refresh } from './refresh.mjs';

const scenarios = new Map([
  ['sequence', (qa) => delivery(qa, true)],
  ['missing', (qa) => delivery(qa, false)],
  ['dna', refresh],
  ['profile', profile],
  ['companies', companies],
  ['qualification', qualification],
  ['guided', guided],
  ['discovery', discovery],
]);
const requested = process.argv.slice(2);
if (requested.some((name) => !scenarios.has(name))) {
  throw Error('Choose one or more scenarios: sequence, missing, dna, profile, companies, qualification, guided, discovery.');
}

const root = fileURLToPath(new URL('../../', import.meta.url));
if (!fs.existsSync(path.join(root, 'dist/index.html'))) throw Error('Run npm run build first.');
const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.IMT_PLAYWRIGHT_CORE
    ? path.resolve(process.env.IMT_PLAYWRIGHT_CORE)
    : 'playwright-core',
);
const results = path.join(root, 'test-results');
fs.mkdirSync(results, { recursive: true });
const run = fs.mkdtempSync(path.join(results, 'local-chrome-'));
console.log('Evidence directory', run);
const browser = await chromium.launch({
  ...(process.env.IMT_CHROME
    ? { executablePath: path.resolve(process.env.IMT_CHROME) }
    : { channel: 'chrome' }),
  headless: true,
  args: [
    '--disable-background-networking',
    '--disable-sync',
    '--no-first-run',
    '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ],
});
try {
  for (const name of requested.length ? new Set(requested) : scenarios.keys()) {
    const out = path.join(run, name);
    fs.mkdirSync(out);
    const rows = [];
    function check(test, pass, actual) {
      rows.push({ test, pass: Boolean(pass), actual });
      if (!pass) throw Error(test);
    }
    try {
      await withWorkspace(
        { browser, root, out, check, withEvidence: name !== 'missing' },
        scenarios.get(name),
      );
      console.log(name, rows.length, 'checks passed');
    } catch (error) {
      // Never dump a trace, request, DOM or response that could contain a token.
      const message = String(error.message)
        .split('\n')[0]
        .replace(/[a-f0-9]{24,}/gi, '[redacted]')
        .slice(0, 180);
      console.error(name, 'failed:', message);
      if (!rows.length || rows.at(-1).pass) rows.push({ test: 'Scenario completed', pass: false });
      process.exitCode = 1;
    } finally {
      fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(rows, null, 2) + '\n');
    }
  }
} finally {
  await browser.close();
}
