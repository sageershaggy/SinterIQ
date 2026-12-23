import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { ask, limited, log, running, totals, validJob } from '../../scripts/claude-ask.mjs';

/*
 * One signed-in Claude Code account for IMT's bulk company checks. It speaks the same protocol as
 * scripts/claude-relay.ts. GET /health reports 0 slots while the account is signed out or at its
 * limit, so the app sends it nothing.
 */
const token = process.env.CLAUDE_BRIDGE_TOKEN ?? '';
if (!/^[a-f0-9]{64}$/.test(token)) throw Error('CLAUDE_BRIDGE_TOKEN must be 64 hex characters');
const slots = Number(process.env.JOB_SLOTS || 8);
if (!Number.isInteger(slots) || slots < 1 || slots > 12) throw Error('JOB_SLOTS must be 1 to 12');
const model = process.env.CLAUDE_MODEL || 'claude-haiku-5-5';
const maxBody = 3 * 1024 * 1024;
const status = { quota_exhausted: 429, signed_out: 503, busy: 503, timeout: 504, agy_failed: 502 };
const leases = new Map();
let active = 0;
let auth = 'unknown';

function checkLogin() {
  const { CLAUDE_BRIDGE_TOKEN: _token, ...env } = process.env;
  const child = spawn('claude', ['auth', 'status'], { env, stdio: 'ignore', timeout: 30_000 });
  const done = (next) => {
    if (next !== auth) log('Claude account:', (auth = next));
    // Notice a new sign-in quickly. A working one is confirmed by every answer.
    setTimeout(checkLogin, auth === 'signed_in' ? 300_000 : 15_000).unref();
  };
  child.once('error', () => done('unknown'));
  child.once('exit', (code) => done(code === 0 ? 'signed_in' : 'signed_out'));
}

const send = (res, code, body) => {
  if (!res.writableEnded && !res.destroyed)
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
};
const refuse = (res, error) => send(res, status[error], { error });
const authorized = (value = '') => {
  const given = Buffer.from(value), wanted = Buffer.from('Bearer ' + token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
};
const refusal = () => (auth !== 'signed_in' ? 'signed_out' : limited() ? 'quota_exhausted' : null);

const server = createServer((req, res) => {
  if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'unauthorized' });
  if (req.method === 'GET' && req.url === '/health')
    return send(res, 200, { healthy: true, auth, limited: limited(), slots: refusal() ? 0 : slots, active });
  if (req.method !== 'POST' || !['/imt/lease', '/imt/run'].includes(req.url))
    return send(res, 404, { error: 'not_found' });
  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > maxBody) {
      send(res, 413, { error: 'input_too_large' });
      req.destroy();
    } else chunks.push(chunk);
  });
  req.on('end', async () => {
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return send(res, 400, { error: 'bad_request' });
    }
    if (req.url === '/imt/lease') {
      const error = refusal() ?? (leases.size + active >= slots ? 'busy' : null);
      if (error) return refuse(res, error);
      const lease = randomBytes(32).toString('hex');
      leases.set(lease, setTimeout(() => leases.delete(lease), 20_000).unref());
      return send(res, 200, { lease });
    }
    const timer = typeof body?.lease === 'string' && leases.get(body.lease);
    if (!timer) return send(res, 409, { error: 'busy' });
    clearTimeout(timer);
    leases.delete(body.lease);
    const { op, system, input, schema } = body;
    const job = { id: randomBytes(8).toString('hex'), op, system, input, schema };
    if (!validJob(job)) return send(res, 400, { error: 'bad_request' });
    active++;
    // The app gave up on this company: stop asking.
    res.once('close', () => running.get(job.id)?.kill());
    const answer = await ask(job, model).catch(() => ({ error: 'agy_failed' }));
    active--;
    totals[answer.error ? 'failed' : 'ok']++;
    if (!answer.error) return send(res, 200, answer);
    log(typeof op === 'string' ? op.slice(0, 40) : 'job', answer.error);
    if (answer.error === 'signed_out') auth = 'signed_out';
    refuse(res, answer.error);
  });
});
setInterval(() => {
  if (totals.ok + totals.failed)
    log(`answers ${totals.ok}, failed ${totals.failed}, average ${Math.round(totals.ms / (totals.ok || 1) / 1000)}s`);
}, 5 * 60_000).unref();
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
server.listen(Number(process.env.PORT || 8790));
checkLogin();
