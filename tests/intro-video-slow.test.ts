import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { slowPost } from '../server/intro-video-render';

test('a video that takes long is waited for, and the wait ends at its own limit', async (t) => {
  const server = http.createServer((req, res) => {
    req.resume();
    if (req.url === '/moved') return void res.writeHead(302, { location: '/film' }).end();
    if (req.url === '/205') return void res.writeHead(205).end();
    if (req.url === '/film') setTimeout(() => res.writeHead(200, { 'x-seconds': '75' }).end('film ' + req.headers.authorization), 50);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => (server.closeAllConnections(), server.close()));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  // fetch would end the wait after five minutes, whatever the limit says.
  t.mock.method(globalThis, 'fetch', () => assert.fail('fetch has a five-minute limit of its own'));
  const film = await slowPost(url.replace('http', 'HTTP') + '/film', '{}', 'abc', AbortSignal.timeout(5000));
  assert.equal(film.headers.get('x-seconds'), '75');
  assert.equal(await film.text(), 'film Bearer abc');
  await assert.rejects(slowPost(url + '/never', '{}', 'abc', AbortSignal.timeout(50)), { name: /Abort|Timeout/ });
  await assert.rejects(slowPost(url + '/205', '{}', 'abc', AbortSignal.timeout(5000)), /Unexpected answer/);
  await assert.rejects(slowPost(url + '/moved', '{}', 'abc', AbortSignal.timeout(5000)), /Unexpected answer/);
});
