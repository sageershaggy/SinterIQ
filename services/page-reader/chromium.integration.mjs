// Run separately with node --test and Playwright installed. Use a warmed profile
// for launch only. Both visits run in disposable contexts with local fixtures.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { render } from './browser.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

test('Chromium cannot load a shared worker or its excluded data during a read', async (t) => {
  const profile =
    process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA, 'pw-chrome-profile')
      : process.env.IMT_TEST_CHROME_PROFILE;
  assert.ok(profile && existsSync(join(profile, 'Local State')), 'Use an existing Chrome profile');
  const launch = await chromium.launchPersistentContext(profile, {
    channel: 'chrome',
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  t.after(() => launch.close());
  const browser = launch.browser();
  const hits = [];
  const origin = 'http://93.184.216.34';
  const fixture = http.createServer((req, res) => {
    const path = new URL(req.url, origin).pathname;
    hits.push(path);
    if (path === '/worker.js')
      return res
        .writeHead(200, { 'Content-Type': 'text/javascript' })
        .end("onconnect = e => fetch('/excluded').then(() => e.ports[0].postMessage('loaded'))");
    if (path === '/')
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
        <script>
          fetch('/allowed'); fetch('/händler/direct'); fetch('/redirect');
          document.addEventListener('securitypolicyviolation', event => {
            if (event.effectiveDirective === 'worker-src') document.title = 'blocked';
          });
          const w = new SharedWorker('/worker.js');
          w.port.onmessage = e => document.title = e.data;
        </script>`);
    if (path === '/redirect')
      return res.writeHead(302, { Location: '/h%C3%A4ndler/redirected' }).end();
    res.end();
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  t.after(() => {
    fixture.close();
    fixture.closeAllConnections();
  });
  const port = fixture.address().port;
  // Positive control: the same browser can use the worker without the reader policy.
  const control = await browser.newContext({ proxy: { server: 'http://127.0.0.1:' + port } });
  const page = await control.newPage();
  await page.goto(origin);
  await page.waitForFunction(() => document.title === 'loaded', null, { timeout: 5000 });
  await page.waitForLoadState('networkidle');
  await control.close();
  assert.ok(hits.includes('/excluded'));
  assert.ok(hits.includes('/h%C3%A4ndler/direct') && hits.includes('/h%C3%A4ndler/redirected'));
  hits.length = 0;

  // Only replace the proxy's final TCP destination. Chromium, CDP and routing are real.
  const get = http.get;
  t.mock.method(http, 'get', (options, receive) => {
    assert.equal(options.host, '93.184.216.34');
    return get({ ...options, host: '127.0.0.1', port }, receive);
  });
  const result = await render(
    browser,
    {
      url: origin + '/',
      maxBytes: 65536,
      timeoutMs: 10000,
      ignoreCertificate: false,
      robots: 'User-agent: *\nDisallow: /excluded\nDisallow: /händler/',
      requestLimit: 128,
    },
    AbortSignal.timeout(15000),
  );
  assert.ok(result.title === 'blocked');
  assert.ok(hits.includes('/allowed') && hits.includes('/redirect'));
  assert.ok(!hits.includes('/worker.js') && !hits.includes('/excluded'));
  assert.ok(!hits.some((path) => path.startsWith('/h%C3%A4ndler/')));
});
