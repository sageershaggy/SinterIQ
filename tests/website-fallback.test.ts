import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import http from 'node:http';
import { test, type TestContext } from 'node:test';
import { activeCompany, collectAudit } from '../server/audit-company';
import { fetchWebsite } from '../server/network';
import { fixture, original } from './unavailable-fixture';

const origin = 'http://pump-works.de';
const shell = '<div>Loading...</div><script>window.app = "not evidence";</script>';
const message =
  'The website builds its pages with JavaScript and could not be read. Check it in a browser.';

async function serve(t: TestContext, routes: Record<string, string>) {
  const calls: string[] = [];
  const server = http
    .createServer((req, res) => {
      const path = req.url!;
      calls.push(path);
      if (path === '/away') return res.writeHead(302, { Location: 'http://elsewhere.de/' }).end();
      res.setHeader('Content-Type', path.endsWith('.xml') ? 'application/xml' : 'text/html');
      if (!(path in routes)) res.statusCode = 404;
      res.end(routes[path]);
    })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as { port: number };
  const open = http.request;
  const hosts: string[] = [];
  t.mock.method(dns, 'lookup', async (host: string) => {
    hosts.push(host);
    return [{ address: '8.8.8.8', family: 4 }];
  });
  t.mock.method(
    http,
    'request',
    (url: URL, opts: http.RequestOptions, cb: (r: http.IncomingMessage) => void) =>
      open('http://127.0.0.1:' + port + url.pathname, { ...opts, lookup: undefined }, cb),
  );
  t.after(() => assert.deepEqual([...new Set(hosts)], ['pump-works.de']));
  return calls;
}

test('the audit reads published fallback fields, screens contacts and ignores hidden or unrelated data', async (t) => {
  const f = fixture(t);
  const id = await f.lead({ website: origin });
  const html =
    shell +
    `
    <meta NAME="description" content="Pump &amp; motor repairs">
    <meta content="Harbour Works" property="og:title">
    <meta property="og:description" content="Industrial engineering">
    <noscript><p>Our workshop in Bremen</p><span hidden>secret</span></noscript>
    <template><meta name="description" content="secret"></template>
    <script type="application/ld+json">{"name":"secret",}</script>
    <script type="application/ld+json">{"@graph":[
      {"@type":"Organization","name":"Pump Works","telephone":"+49 123 456789","email":"info@pump-works.de"},
      {"@type":["Place","LocalBusiness"],"address":{"streetAddress":"8 West Road","addressCountry":{"name":"Germany"}}},
      {"@type":"Person","name":"secret"}
    ]}</script>`;
  const calls = await serve(t, { '/': html });
  const page = await fetchWebsite(origin);
  for (const field of [
    'Pump & motor repairs',
    'Harbour Works',
    'Industrial engineering',
    'Our workshop in Bremen',
    'Pump Works',
    '8 West Road Germany',
    'info@pump-works.de',
  ])
    assert.ok(page.content.includes(field), field);
  assert.doesNotMatch(page.content, /456789|secret|not evidence/);
  const { data } = await collectAudit(f.db, activeCompany(f.db, 1, id)!);
  assert.match(data!.input.pages[0].text, /Industrial engineering/);
  assert.match(data!.input.pages[0].text, /8 West Road Germany/);
  assert.doesNotMatch(data!.input.pages[0].text, /@|456789|secret|not evidence/);
  assert.doesNotMatch(JSON.stringify(data!.input), /456789/);
  assert.deepEqual(calls, ['/', '/robots.txt', '/']);
});

test('sitemap and failed paths consume audit slots, with robots and same-origin checks on every hop', async (t) => {
  const f = fixture(t);
  const id = await f.lead({ website: origin });
  const company = activeCompany(f.db, 1, id)!;
  const limit = f.db.prepare(
    "INSERT OR REPLACE INTO settings(key,value) VALUES('dna_page_limit',?)",
  );
  const calls = await serve(t, {
    '/robots.txt': 'User-agent: *\nDisallow: /private',
    '/': shell,
    '/sitemap.xml': `<urlset>
      <url><loc>http://elsewhere.de/about</loc></url>
      <url><loc>http://127.0.0.1/contact</loc></url>
      <url><loc>${origin}/about.pdf</loc></url>
      <url><loc>${origin}/fr/company</loc></url>
    </urlset>`,
    '/fr/company': original + '<a href="/services">Services</a><a href="/products">Products</a>',
    '/services': shell,
    '/products': original,
  });
  limit.run('4');
  const { data } = await collectAudit(f.db, company);
  assert.equal(data!.input.pages[0].url, origin + '/fr/company');
  assert.deepEqual(calls.splice(0), [
    '/robots.txt',
    '/',
    '/sitemap.xml',
    '/fr/company',
    '/services',
  ]);
  limit.run('1');
  await assert.rejects(collectAudit(f.db, company), { message, retry: false });
  assert.deepEqual(calls, ['/robots.txt', '/']);
});

test('common pages are tried once, refusing off-site redirects, disallowed paths and unreadable shells', async (t) => {
  const f = fixture(t);
  const id = await f.lead({ website: origin });
  const routes = {
    '/robots.txt': 'User-agent: *\nDisallow: /contact-us',
    '/': shell,
    '/sitemap.xml': '<urlset><url><loc>/about/away</loc></url></urlset>',
    '/contact': '<script>location="/away"</script>',
    '/about': shell,
    '/about-us': original,
  };
  const calls = await serve(t, routes);
  const { data } = await collectAudit(f.db, activeCompany(f.db, 1, id)!);
  assert.equal(data!.fresh[0].url, origin + '/about-us');
  assert.deepEqual(calls.splice(0), [
    '/robots.txt',
    '/',
    '/sitemap.xml',
    '/about/away',
    '/contact',
    '/away',
    '/about',
    '/about-us',
  ]);
  routes['/about-us'] = shell;
  await assert.rejects(fetchWebsite(origin), { message, status: 422 });
  assert.deepEqual(calls, [
    '/',
    '/sitemap.xml',
    '/about/away',
    '/contact',
    '/away',
    '/contact-us',
    '/about',
    '/about-us',
  ]);
});
