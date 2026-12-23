import { test } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import http from 'node:http';
import { EventEmitter, once } from 'node:events';
import { text } from 'node:stream/consumers';
import { publicStream } from '../server/network';

test('publicStream pins DNS, passes headers, streams before EOF and never follows redirects', async (t) => {
  const calls: string[] = [];
  const server = http
    .createServer((req, res) => {
      calls.push(req.url!);
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: 'http://public.example/target' }).end();
      } else if (req.url === '/range') {
        res.writeHead(206, { 'Content-Range': 'bytes 3-5/6', 'X-Range': req.headers.range ?? '' });
        res.end('def');
      } else {
        res.write('abc');
      }
    })
    .listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  const request = http.request;
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  // Keep the production pinning path. Substitute loopback only at the socket boundary.
  t.mock.method(
    http,
    'request',
    (url: URL, options: http.RequestOptions, cb: (res: http.IncomingMessage) => void) => {
      options.lookup!(url.hostname, {}, (_err, address) => assert.equal(address, '8.8.8.8'));
      return request(
        'http://127.0.0.1:' + port + url.pathname,
        { ...options, lookup: undefined },
        cb,
      );
    },
  );
  const base = 'http://public.example';
  const range = await publicStream(base + '/range', {
    headers: { Range: 'bytes=3-' },
    maxBytes: 3,
  });
  assert.equal(range.status, 206);
  assert.equal(range.headers['x-range'], 'bytes=3-');
  assert.equal(await text(range.body), 'def');
  const redirect = await publicStream(base + '/redirect');
  assert.equal(redirect.status, 302);
  await text(redirect.body);
  assert.deepEqual(calls, ['/range', '/redirect']);
  const oversized = await publicStream(base + '/range', { maxBytes: 2 });
  await assert.rejects(text(oversized.body), /too large/);
  const controller = new AbortController();
  const stream = await publicStream(base + '/pause', { signal: controller.signal });
  const iterator = stream.body[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).value.toString(), 'abc');
  controller.abort();
  await assert.rejects(iterator.next());
  const stalled = await publicStream(base + '/pause', { deadline: Date.now() + 500 });
  await assert.rejects(text(stalled.body));
  await assert.rejects(publicStream(base, { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(publicStream(base, { deadline: Date.now() - 1 }), /deadline/);
  t.mock.method(dns, 'lookup', async () => [{ address: '127.0.0.1', family: 4 }]);
  await assert.rejects(publicStream(base), /private/);
});

test('an address that fails at once is an ordinary error, not a crash', async (t) => {
  t.mock.method(dns, 'lookup', async () => [{ address: '2a02:4780:84::32', family: 6 }]);
  let returned = false;
  t.mock.method(http, 'request', (_url: URL, options: http.RequestOptions) => {
    const request = Object.assign(new EventEmitter(), { end() {} });
    // With no route the error comes as soon as the address does. Unheard, it would be thrown.
    options.lookup!('public.example', {}, () => {
      request.emit('error', Object.assign(new Error('no route'), { code: 'ENETUNREACH' }));
    });
    returned = true;
    return request;
  });
  await assert.rejects(publicStream('http://public.example/'), { code: 'ENETUNREACH' });
  assert.ok(returned);
});
