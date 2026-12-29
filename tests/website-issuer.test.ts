import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createSecureContext } from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fetchWebsite, publicRequest, WebsiteHttpError } from '../server/network';
import { createGuardedCompanyFetch } from '../server/dna-sources';
import { websiteChain } from '../server/website-issuer';

// Generate short-lived test certificates. No private keys or trust changes survive the test.
function certificates(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'imt-issuer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const openssl = (...args: string[]) =>
    execFileSync('openssl', args, { cwd: dir, stdio: 'pipe', windowsHide: true });
  for (const [name, parent] of [
    ['root', ''],
    ['issuer', 'root'],
    ['default', 'root'],
    ['expired.example', 'root'],
    ['site.example', 'issuer'],
  ]) {
    const leaf = name === 'site.example';
    writeFileSync(
      join(dir, 'extensions'),
      leaf
        ? 'basicConstraints=CA:FALSE\nsubjectAltName=DNS:site.example\nauthorityInfoAccess=caIssuers;URI:http://issuer.example/ca.der\n'
        : parent === 'root' && name !== 'issuer'
          ? 'basicConstraints=CA:FALSE\n'
          : 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n',
    );
    openssl(
      'req',
      '-new',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      name + '.key',
      '-subj',
      '/CN=' + name,
      '-out',
      'req',
    );
    openssl(
      'x509',
      '-req',
      '-in',
      'req',
      '-extfile',
      'extensions',
      '-out',
      name,
      ...(name === 'expired.example' ? ['-days', '0'] : []),
      ...(parent
        ? ['-CA', parent, '-CAkey', parent + '.key', '-CAcreateserial']
        : ['-signkey', name + '.key']),
    );
  }
  const load = (file: string) => readFileSync(join(dir, file));
  return {
    fallback: { key: load('default.key'), cert: load('default') },
    expired: { key: load('expired.example.key'), cert: load('expired.example') },
    key: load('site.example.key'),
    cert: load('site.example'),
    root: load('root'),
    issuer: new X509Certificate(load('issuer')),
  };
}

async function listen(t: TestContext, server: http.Server | https.Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as { port: number }).port;
}

test('website and robots recover a missing intermediate, still requiring a trusted root and correct hostname', async (t) => {
  const { key, cert, root, issuer, fallback, expired } = certificates(t);
  assert.equal(new X509Certificate(fallback.cert).subjectAltName, undefined);
  const partial = createSecureContext({ key, cert });
  const complete = createSecureContext({ key, cert: cert.toString() + issuer.toString() });
  const names: string[] = [];
  let fullChain = false;
  let downloads = 0;
  let trustRoot = false;
  let issuerAddress = '127.0.0.1';
  let issuerLookups = 0;
  let reply: 'redirect' | 'large' | 'valid' = 'redirect';
  const caPort = await listen(
    t,
    http.createServer((req, res) => {
      downloads++;
      assert.equal(req.url, '/ca.der');
      assert.equal(req.method, 'GET');
      assert.equal(req.headers.authorization, undefined);
      if (reply === 'redirect')
        res.writeHead(302, { Location: 'http://issuer.example/other' }).end();
      else if (reply === 'large') res.end(Buffer.concat([issuer.raw, Buffer.alloc(65536)]));
      else res.end(issuer.raw);
    }),
  );
  const port = await listen(
    t,
    https.createServer(
      {
        ...fallback,
        SNICallback(name, done) {
          names.push(name);
          if (name === 'expired.example') return done(null, createSecureContext(expired));
          if (name === 'mismatch.example') return done(null, partial);
          done(null, name === 'site.example' ? (fullChain ? complete : partial) : undefined);
        },
      },
      (req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end(
          req.url === '/robots.txt'
            ? 'User-agent: *\nAllow: /'
            : '<p>Our own workshop makes industrial pumps in France.</p>'.repeat(3),
        );
      },
    ),
  );
  t.mock.method(dns, 'lookup', async (host: string) => {
    if (host === 'issuer.example') issuerLookups++;
    const address = host === 'issuer.example' ? issuerAddress : '8.8.8.8';
    return [{ address, family: address.includes(':') ? 6 : 4 }];
  });
  const plain = http.request;
  const secure = https.request;
  type Receive = (response: http.IncomingMessage) => void;
  const issuerRequests = t.mock.method(http, 'request', (url: URL, opts: http.RequestOptions, cb: Receive) =>
    plain('http://127.0.0.1:' + caPort + url.pathname, { ...opts, lookup: undefined }, cb),
  );
  t.mock.method(https, 'request', (url: URL, opts: https.RequestOptions, cb: Receive) => {
    const chain = opts.ca as string[] | undefined;
    return secure(
      'https://127.0.0.1:' + port + url.pathname,
      {
        ...opts,
        lookup: undefined,
        ca: trustRoot ? [...(chain ?? []), root.toString()] : chain,
      },
      cb,
    );
  });
  const site = 'https://site.example/';
  const missing = { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' };
  await assert.rejects(publicRequest(site), missing);
  await assert.rejects(fetchWebsite(site), missing);
  assert.equal(downloads, 0);
  for (issuerAddress of ['168.63.129.16', '::ffff:8.8.8.8']) {
    const before = issuerLookups;
    await assert.rejects(
      publicRequest(site + 'robots.txt', { robots: true, readerAddress: true }),
      missing,
    );
    assert.equal(issuerLookups, before + 1);
    assert.equal(issuerRequests.mock.callCount(), 0);
    assert.equal(downloads, 0);
  }
  issuerAddress = '8.8.8.8';
  await assert.rejects(fetchWebsite(site), missing);
  reply = 'large';
  await assert.rejects(fetchWebsite(site), missing);
  assert.equal(downloads, 2);
  reply = 'valid';
  await assert.rejects(fetchWebsite(site), { code: 'UNABLE_TO_GET_ISSUER_CERT' });
  trustRoot = true;
  names.length = 0;
  const guarded = await createGuardedCompanyFetch(site);
  assert.match((await guarded.fetchPage(site)).content, /industrial pumps/);
  // Robots and the homepage each need the original SNI on both handshakes.
  assert.deepEqual(names, Array(4).fill('site.example'));
  await assert.rejects(fetchWebsite('https://mismatch.example/'), {
    code: 'ERR_TLS_CERT_ALTNAME_INVALID',
  });
  assert.deepEqual(names.slice(4), ['mismatch.example', 'mismatch.example']);
  fullChain = true;
  assert.match((await fetchWebsite(site)).content, /industrial pumps/);
  assert.equal(names.length, 7);
  await assert.rejects(fetchWebsite('https://wrong.example/'), {
    code: 'ERR_TLS_CERT_ALTNAME_INVALID',
  });
  await assert.rejects(fetchWebsite('https://expired.example/'), {
    code: 'CERT_HAS_EXPIRED',
    message: "The website's security certificate has expired. Check it in a browser.",
  });
  const handshakes = names.length;
  await assert.rejects(fetchWebsite('https://8.8.8.8/'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  assert.equal(names.length, handshakes, 'IP literals do not send SNI');
  assert.equal(downloads, 3);
  const wrong = { infoAccess: 'CA Issuers - URI:http://issuer.example/root' } as X509Certificate;
  assert.equal(await websiteChain(wrong, async () => root), undefined);
});

test('large intermediate bodies cannot hide a redirect, 403, 429 or 5xx, and literal redirects stay guarded', async (t) => {
  const port = await listen(
    t,
    http.createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html');
      if (req.url === '/hop') return res.end('<script>window.location.href="/ok"</script>');
      if (req.url === '/private')
        return res.end('<script>location.assign("http://127.0.0.1/")</script>');
      if (req.url === '/ok') return res.end('Company website '.repeat(8));
      res.writeHead(Number(req.url!.slice(1)), { Location: '/hop' }).end('x'.repeat(10000));
    }),
  );
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const open = http.request;
  t.mock.method(
    http,
    'request',
    (url: URL, opts: http.RequestOptions, cb: (r: http.IncomingMessage) => void) =>
      open('http://127.0.0.1:' + port + url.pathname, { ...opts, lookup: undefined }, cb),
  );
  const read = (path: string) => fetchWebsite('http://public.example/' + path, { maxBytes: 200 });
  assert.equal((await read('307')).url, 'http://public.example/ok');
  for (const status of [403, 429, 503])
    await assert.rejects(
      read(String(status)),
      (e) => e instanceof WebsiteHttpError && e.remoteStatus === status,
    );
  await assert.rejects(read('private'), { status: 400 });
  await assert.rejects(read('200'), { status: 413 });
});
