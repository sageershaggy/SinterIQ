import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import http from 'node:http';
import { once } from 'node:events';
import zlib from 'node:zlib';
import { fetchWebsite, publicRequest } from '../server/network';

const prose =
  'Harbour Pump Works repairs centrifugal pumps for food factories and small water plants. ';
const page = '<html><head><title>Pumps</title></head><body>' + prose.repeat(3) + '</body></html>';
type Reply = { headers?: http.OutgoingHttpHeaders; body: Buffer | string; status?: number };

/** Keeps the real pinning and reading code. Only the socket goes to this computer. */
async function serve(t: TestContext, routes: Record<string, Reply | ((res: http.ServerResponse) => void)>) {
  const server = http
    .createServer((req, res) => {
      const route = routes[req.url!];
      if (typeof route === 'function') return route(res);
      res.writeHead(route.status ?? 200, { 'Content-Type': 'text/html', ...route.headers });
      res.end(route.body);
    })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as { port: number };
  const open = http.request;
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  t.mock.method(
    http,
    'request',
    (url: URL, options: http.RequestOptions, cb: (res: http.IncomingMessage) => void) =>
      open('http://127.0.0.1:' + port + url.pathname, { ...options, lookup: undefined }, cb),
  );
  return (path: string) => 'http://public.example' + path;
}
const coded = (encoding: string, body: Buffer): Reply => ({
  headers: { 'Content-Encoding': encoding },
  body,
});

test('only a real plain-text response is marked as plain text', async (t) => {
  const body = prose + 'Contact <office@workshop.example>';
  const at = await serve(t, {
    '/plain': { headers: { 'Content-Type': 'Text/Plain; charset=UTF-8' }, body },
    '/fake': { headers: { 'Content-Type': 'text/plain-invalid' }, body },
  });
  const result = await fetchWebsite(at('/plain'), { includeHtml: true });
  assert.equal(result.contentType, 'text/plain');
  assert.equal(result.content, body);
  assert.equal(result.html, undefined);
  await assert.rejects(fetchWebsite(at('/fake')), { status: 422 });
});

test('a page sent compressed, although we asked for plain, is read as its text', async (t) => {
  const at = await serve(t, {
    '/gzip': coded('gzip', zlib.gzipSync(page)),
    '/x-gzip': coded('X-GZIP', zlib.gzipSync(page)),
    '/deflate': coded('deflate', zlib.deflateSync(page)),
    '/raw-deflate': coded('deflate', zlib.deflateRawSync(page)),
    '/br': coded('br', zlib.brotliCompressSync(page)),
    '/twice': coded('gzip, br', zlib.brotliCompressSync(zlib.gzipSync(page))),
    '/identity': coded('identity', Buffer.from(page)),
    '/empty': coded('gzip', Buffer.alloc(0)),
    '/hop': { status: 302, headers: { Location: '/br', 'Content-Encoding': 'gzip' }, body: 'not gzip' },
    '/meta': coded('gzip', zlib.gzipSync('<meta http-equiv="refresh" content="0;url=/gzip">')),
  });
  for (const path of ['/gzip', '/x-gzip', '/deflate', '/raw-deflate', '/br', '/twice', '/identity'])
    assert.equal((await publicRequest(at(path))).text, page, path);
  assert.equal((await publicRequest(at('/empty'))).text, '');
  assert.equal((await fetchWebsite(at('/hop'))).url, at('/br'));
  assert.equal((await fetchWebsite(at('/meta'))).url, at('/gzip'));
});

test('the size limit counts decoded bytes, so a small bomb is refused', async (t) => {
  const bomb = Buffer.alloc(40_000_000, 'a');
  const at = await serve(t, {
    '/gzip': coded('gzip', zlib.gzipSync(bomb)),
    '/br': coded('br', zlib.brotliCompressSync(bomb, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 1 } })),
    '/fits': coded('gzip', zlib.gzipSync('a'.repeat(1000))),
  });
  for (const path of ['/gzip', '/br'])
    await assert.rejects(publicRequest(at(path), { maxBytes: 100_000 }), { status: 413 });
  assert.equal((await publicRequest(at('/fits'), { maxBytes: 1000 })).text.length, 1000);
  await assert.rejects(publicRequest(at('/fits'), { maxBytes: 999 }), { status: 413 });
});

test('a body that cannot be turned into text is a failed read', async (t) => {
  const zip = zlib.gzipSync(page);
  const noise = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7919 + (i >> 3) * 104729) % 256));
  const at = await serve(t, {
    '/cut': coded('gzip', zip.subarray(0, zip.length - 20)),
    '/wrong': coded('br', Buffer.from(page)),
    '/unknown': coded('zstd', Buffer.from(page)),
    '/undeclared': { body: zip },
    '/pdf': { body: '%PDF-1.7\n' + prose.repeat(5) },
    '/noise': { body: noise },
    '/noise-latin': { headers: { 'Content-Type': 'text/html; charset=windows-1252' }, body: noise },
    '/error': { status: 503, headers: { 'Content-Encoding': 'gzip', 'Retry-After': '7' }, body: 'broken' },
    '/image': { headers: { 'Content-Type': 'image/png' }, body: noise },
  });
  for (const path of ['/cut', '/wrong', '/unknown', '/undeclared', '/pdf', '/noise', '/noise-latin'])
    await assert.rejects(fetchWebsite(at(path)), { status: 422 }, path);
  // The status of an error answer matters more than its body.
  const error = await publicRequest(at('/error'));
  assert.deepEqual([error.status, error.headers?.['retry-after']], [503, '7']);
  // Images are asked for byte by byte.
  const image = await publicRequest(at('/image'), { encoding: 'latin1' });
  assert.deepEqual(Buffer.from(image.text, 'latin1'), noise);
});

test('the charset named in the header or in the page is used', async (t) => {
  // "Pumps in Dubai" and "Zürich café" in the encodings such sites still use.
  const arabic = Buffer.from([0xe3, 0xd6, 0xce, 0xc7, 0xca, 0x20, 0xdd, 0xed, 0x20, 0xcf, 0xc8, 0xed]);
  const arabicPage = (head: string) =>
    Buffer.concat([Buffer.from('<head>' + head + '</head>' + prose), arabic]);
  const at = await serve(t, {
    '/header': { headers: { 'Content-Type': 'text/html; charset="Windows-1256"' }, body: arabicPage('') },
    '/meta': { body: arabicPage('<meta charset=windows-1256>') },
    '/old-meta': {
      body: arabicPage('<meta http-equiv="Content-Type" content="text/html; charset=windows-1256">'),
    },
    '/header-first': {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      body: '<meta charset="windows-1256">' + prose + 'Zürich café',
    },
    '/made-up': { headers: { 'Content-Type': 'text/html; charset=nonsense' }, body: prose + 'Zürich café' },
    '/bom': { body: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(prose + 'Zürich', 'utf16le')]) },
  });
  for (const path of ['/header', '/meta', '/old-meta'])
    assert.match((await fetchWebsite(at(path))).content, /مضخات في دبي$/, path);
  for (const path of ['/header-first', '/made-up'])
    assert.match((await fetchWebsite(at(path))).content, /Zürich café$/, path);
  assert.match((await fetchWebsite(at('/bom'))).content, /^Harbour.*Zürich$/);
});

test('garbled words around readable markup are not page text', async (t) => {
  const markup = '<div class="grid column wide"></div>'.repeat(200);
  const at = await serve(t, {
    '/garbled': { body: Buffer.concat([Buffer.from(markup), Buffer.alloc(300, 0xe3)]) },
  });
  await assert.rejects(fetchWebsite(at('/garbled')), { status: 422 });
});

test('a compressed event stream still arrives piece by piece', async (t) => {
  let finish = () => {};
  const at = await serve(t, {
    '/events': (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Content-Encoding': 'gzip' });
      const gzip = zlib.createGzip();
      gzip.pipe(res);
      gzip.write('data: one\n\n');
      gzip.flush();
      finish = () => gzip.end('data: two\n\n');
    },
  });
  let seen = '';
  await publicRequest(at('/events'), {
    onEventStreamChunk: (chunk) => {
      seen += chunk;
      if (seen === 'data: one\n\n') finish();
    },
  });
  assert.equal(seen, 'data: one\n\ndata: two\n\n');
});
