import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import path from 'node:path';
import { onLines, toLine } from './claude-lines.mjs';
import { claudeWorkerFile, maxClaudeWorkers } from '../server/funding';

/*
 * Runs inside the app container while the owner's computer is connected (scripts/claude-worker.mjs
 * starts it). It speaks the bridge protocol on loopback and passes each job to that computer as a
 * line on stdout, then reads the answer as a line on stdin. It opens no port to the network. When
 * the connection ends, the capacity file goes away and the app stops offering it work.
 */
const workers = Math.min(maxClaudeWorkers, Math.max(1, Math.trunc(Number(process.argv[2]) || 1)));
const maxBody = 3 * 1024 * 1024;
const token = randomBytes(32).toString('hex');
const file = path.join(path.resolve(process.env.INNOVISTA_DATA_DIR || 'data'), claudeWorkerFile);
const status: Record<string, number> = {
  quota_exhausted: 429, signed_out: 503, busy: 503, timeout: 504, agy_failed: 502,
};
const leases = new Map<string, NodeJS.Timeout>();
const waiting = new Map<string, ServerResponse>();
let heard = Date.now();
/** The limits of the computer's account, for the AI workers page. The app checks the values. */
let usage: unknown = null;

const send = (res: ServerResponse, code: number, body: unknown) => {
  if (res.writableEnded) return;
  res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
};
const authorized = (value = '') => {
  const given = Buffer.from(value), wanted = Buffer.from('Bearer ' + token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
};
const server = createServer((req, res) => {
  if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'unauthorized' });
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, { healthy: true, usage });
  if (req.method !== 'POST' || !['/imt/lease', '/imt/run'].includes(req.url ?? ''))
    return send(res, 404, { error: 'not_found' });
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > maxBody) {
      send(res, 413, { error: 'input_too_large' });
      req.destroy();
    } else chunks.push(chunk);
  });
  req.on('end', () => {
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return send(res, 400, { error: 'bad_request' });
    }
    if (req.url === '/imt/lease') {
      if (leases.size + waiting.size >= workers) return send(res, 503, { error: 'busy' });
      const lease = randomBytes(32).toString('hex');
      leases.set(lease, setTimeout(() => leases.delete(lease), 20_000).unref());
      return send(res, 200, { lease });
    }
    const lease = String(body.lease);
    const timer = leases.get(lease);
    if (!timer) return send(res, 409, { error: 'busy' });
    clearTimeout(timer);
    leases.delete(lease);
    const id = randomBytes(8).toString('hex');
    waiting.set(id, res);
    res.once('close', () => {
      if (waiting.delete(id)) process.stdout.write(toLine({ id, cancel: true }));
    });
    const { op, system, input, schema } = body;
    process.stdout.write(toLine({ id, op, system, input, schema }));
  });
});

onLines(process.stdin, (answer) => {
  heard = Date.now();
  if (typeof answer.id !== 'string') {
    if (answer.usage) ({ usage } = answer);
    return;
  }
  const res = waiting.get(answer.id);
  if (!res) return;
  waiting.delete(answer.id);
  if (answer.error) {
    const error = typeof answer.error === 'string' && Object.hasOwn(status, answer.error) ? answer.error : 'agy_failed';
    send(res, status[error], { error });
  } else send(res, 200, { data: answer.data, usage: answer.usage, model: answer.model });
});
process.stdin.on('close', () => stop());

function stop() {
  rmSync(file, { force: true });
  process.exit(0);
}
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, stop);
process.stdout.on('error', stop);
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address() as { port: number };
  writeFileSync(file + '.tmp', JSON.stringify({ port, token, workers }), { mode: 0o600 });
  chmodSync(file + '.tmp', 0o600);
  renameSync(file + '.tmp', file);
  process.stdout.write(toLine({ ready: workers }));
  setInterval(() => {
    // The computer sends a line every 10 seconds. Silence means the connection is gone.
    if (Date.now() - heard > 45_000) return stop();
    try {
      utimesSync(file, new Date(), new Date());
    } catch {
      stop();
    }
  }, 10_000);
});
