import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { render } from './browser.mjs';
import { validateRead } from './guard.mjs';

const digest = (value) => createHash('sha256').update(value).digest();

export function readerServer(token, read) {
  if (!token || token.length < 32) throw Error('Set PAGE_READER_TOKEN to at least 32 characters.');
  const expected = digest('Bearer ' + token);
  let running = 0;
  const queue = [];
  function drain() {
    while (running < 2 && queue.length) {
      const run = queue.shift();
      running++;
      run().finally(() => {
        running--;
        drain();
      });
    }
  }
  return http.createServer({ requestTimeout: 10_000, headersTimeout: 10_000 }, async (req, res) => {
    const send = (status, body) => {
      if (!res.destroyed && !res.writableEnded)
        res
          .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          .end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/health') return send(200, { healthy: true });
    if (req.method !== 'POST' || req.url !== '/read') return send(404, { error: 'route' });
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected))
      return send(401, { error: 'auth' });
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? ''))
      return send(415, { error: 'type' });
    let job;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        // The audit includes up to 512 KiB of robots rules, escaped as JSON.
        if ((size += chunk.length) > 16_384 + 6 * 512 * 1024) return send(413, { error: 'size' });
        chunks.push(chunk);
      }
      job = validateRead(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch {
      return send(400, { error: 'json' });
    }
    if (!job) return send(400, { error: 'request' });
    if (queue.length >= 8) return send(503, { error: 'busy' });

    const stop = new AbortController();
    const timer = setTimeout(() => {
      stop.abort();
      send(504, { error: 'timeout' });
    }, job.timeoutMs);
    const run = async () => {
      try {
        // Chromium can refuse the very first certificate exception of a page; one retry settles it.
        const result = await read(job, stop.signal).catch((error) => {
          if (!job.ignoreCertificate || stop.signal.aborted) throw error;
          return read(job, stop.signal);
        });
        if (!stop.signal.aborted) send(200, result);
      } catch {
        send(502, { error: 'read' });
      } finally {
        clearTimeout(timer);
      }
    };
    res.once('close', () => {
      clearTimeout(timer);
      stop.abort();
      const index = queue.indexOf(run);
      if (index !== -1) queue.splice(index, 1);
    });
    queue.push(run);
    drain();
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // This service runs only in its Linux container. Never start a local Windows profile.
  if (process.platform !== 'linux') throw Error('Run the page reader in Docker.');
  const { PAGE_READER_TOKEN, ...env } = process.env;
  const server = readerServer(PAGE_READER_TOKEN, (job, signal) => render(browser, job, signal));
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({
    env,
    args: [
      '--disable-quic',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
  browser.once('disconnected', () => process.exit(1));
  server.listen(8793, '0.0.0.0');
}
