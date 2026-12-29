import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { test } from 'node:test';
import { addressGuard, publicAddress, targetUrl, validateRead } from './guard.mjs';
import { openProxy } from './proxy.mjs';
import { readerServer } from './server.mjs';

const job = {
  url: 'https://public.example/',
  maxBytes: 2097152,
  timeoutMs: 10000,
  ignoreCertificate: false,
  robots: '',
  requestLimit: 128,
};
const token = 'a'.repeat(32);

test('private, reserved, loopback and metadata addresses are rejected for both families', () => {
  for (const ip of [
    '0.0.0.0',
    '127.1.1.1',
    '10.1.2.3',
    '172.31.255.255',
    '192.168.0.1',
    '169.254.169.254',
    '100.100.100.200',
    '168.63.129.16',
    '192.0.2.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe',
    'fe80::1',
    'fd00:ec2::254',
    'ff02::1',
    '2001:db8::1',
    '2002:7f00:1::',
    '64:ff9b::7f00:1',
    '2::1',
    '4000::1',
    'invalid',
  ])
    assert.equal(publicAddress(ip), false, ip);
  for (const ip of ['93.184.216.34', '2606:4700:4700::1111']) assert.equal(publicAddress(ip), true);
});

test('the route and proxy share public DNS pins and fail closed on empty or mixed DNS', async () => {
  let calls = 0;
  const guard = addressGuard(async () => [
    { address: ++calls === 1 ? '93.184.216.34' : '127.0.0.1' },
  ]);
  assert.equal((await guard(job.url)).address, '93.184.216.34');
  assert.equal((await guard(job.url + 'script.js')).address, '93.184.216.34');
  assert.equal(calls, 1);
  await assert.rejects(guard('https://other.example/'));
  for (const records of [[], [{ address: '93.184.216.34' }, { address: 'fd00::42' }]]) {
    await assert.rejects(addressGuard(async () => records)(job.url));
  }
});

test('reject invalid URLs, credentials, nonstandard ports and out-of-bounds jobs', () => {
  assert.deepEqual(validateRead(job), job);
  assert.equal(validateRead(null), undefined);
  for (const url of [
    'data:text/plain,hello',
    'file:///etc/passwd',
    'ftp://public.example/',
    'ws://public.example/',
    'https://user:pass@public.example/',
    'http://public.example:8080/',
    'http://localhost./',
    'http://metadata.google.internal/',
    'http://[::ffff:7f00:1]/',
    'http://0x7f000001/',
    'http://2130706433/',
    'http://[fe80::1]/',
    'http://168.63.129.16/',
    '',
    null,
  ]) {
    assert.equal(targetUrl(url), undefined);
    assert.equal(validateRead({ ...job, url }), undefined);
  }
  for (const patch of [
    { maxBytes: 0 },
    { maxBytes: 2097153 },
    { maxBytes: 2.5 },
    { timeoutMs: 0 },
    { timeoutMs: 30001 },
    { timeoutMs: '5' },
    { ignoreCertificate: 'false' },
    { ignoreCertificate: undefined },
    { robots: undefined },
    { robots: 'x'.repeat(512 * 1024 + 1) },
    { requestLimit: 0 },
    { requestLimit: 129 },
    { headers: {} },
  ])
    assert.equal(validateRead({ ...job, ...patch }), undefined);
});

async function fixture(t, read) {
  const server = readerServer(token, read);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (body = job, key = token) =>
    fetch(base + '/read', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    });
  return { base, post };
}

test('health, authentication, input limits and sanitized failures', async (t) => {
  let calls = 0;
  const { base, post } = await fixture(t, async () => {
    calls++;
    throw Error('sensitive');
  });
  assert.equal((await fetch(base + '/health')).status, 200);
  assert.equal((await post(job, 'wrong')).status, 401);
  assert.equal((await post({})).status, 400);
  assert.equal((await post('x'.repeat(4 * 1024 * 1024))).status, 413);
  assert.equal(calls, 0);
  const result = await post();
  assert.equal(result.status, 502);
  assert.deepEqual(await result.json(), { error: 'read' });
  assert.equal(calls, 1);
});

test('malformed upstream headers affect only their exchange and the next job completes', async (t) => {
  const upstream = net.createServer((socket) => {
    socket.once('data', () =>
      socket.end(
        'HTTP/1.1 200 OK\r\nContent-Length: 2\r\nTrailer: X-Checksum\r\n' +
          'Connection: close, X-Local\r\nX-Local: remove\r\n\r\nok',
      ),
    );
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  const get = http.get;
  t.mock.method(http, 'get', (options, receive) =>
    get({ ...options, port: upstream.address().port }, (incoming) => {
      // Force a synchronous writeHead error even after removing hop-by-hop headers.
      if (options.path === '/bad') incoming.headers['x-invalid'] = '\n';
      receive(incoming);
    }),
  );
  const { post } = await fixture(t, async ({ url }, signal) => {
    const proxy = await openProxy(
      (raw) => ({ url: new URL(raw), address: '127.0.0.1' }),
      signal,
      assert.fail,
    );
    const request = get(proxy, { path: url });
    const [response] = await once(request, 'response');
    response.resume();
    await once(response, 'end');
    return { status: response.statusCode, headers: response.headers };
  });
  const url = 'http://public.example/';
  const bad = await post({ ...job, url: url + 'bad' });
  assert.equal(bad.status, 502);
  const good = await post({ ...job, url });
  assert.equal(good.status, 200);
  const result = await good.json();
  assert.equal(result.status, 200);
  assert.equal(result.headers['content-length'], '2');
  assert.equal(result.headers.trailer, undefined);
  assert.equal(result.headers['x-local'], undefined);
});

test('only two renders at once and bounded waiting', async (t) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let active = 0,
    peak = 0;
  const { post } = await fixture(t, async () => {
    peak = Math.max(peak, ++active);
    await gate;
    active--;
    return { finalUrl: job.url, status: 200, html: '', title: '' };
  });
  const responses = Array.from({ length: 11 }, () => post());
  const first = await Promise.race(responses);
  assert.equal(first.status, 503);
  assert.equal(active, 2);
  release();
  const statuses = (await Promise.all(responses)).map((r) => r.status);
  assert.equal(statuses.filter((status) => status === 200).length, 10);
  assert.equal(peak, 2);
});

test('expired work is cancelled and never starts after waiting', async (t) => {
  let calls = 0;
  const both = Promise.withResolvers();
  const { post } = await fixture(t, async (_, signal) => {
    if (++calls === 2) both.resolve();
    await once(signal, 'abort');
    throw Error('cancelled');
  });
  const pending = [post({ ...job, timeoutMs: 400 }), post({ ...job, timeoutMs: 400 })];
  await both.promise;
  const expired = await post({ ...job, timeoutMs: 50 });
  assert.equal(expired.status, 504);
  assert.deepEqual(
    (await Promise.all(pending)).map((r) => r.status),
    [504, 504],
  );
  assert.equal(calls, 2);
});
