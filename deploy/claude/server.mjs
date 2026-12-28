import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import {
  ask, modelFor, clearLimit, clearUsage, limited, log, readUsage, running, totals, validJob,
} from '../../scripts/claude-ask.mjs';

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
const started = new Map();
let auth = 'unknown';

const { CLAUDE_BRIDGE_TOKEN: _token, ...env } = process.env;

/** When this sign-in stops working. Only the date is read; nothing else leaves the file. */
function signInEnds() {
  try {
    const file = (process.env.HOME || '/home/claude') + '/.claude/.credentials.json';
    const ends = JSON.parse(readFileSync(file, 'utf8')).claudeAiOauth?.refreshTokenExpiresAt;
    return Number.isFinite(ends) ? new Date(ends).toISOString() : null;
  } catch {
    return null;
  }
}

/*
 * A Manager signs this account in from IMT: the CLI prints a link, the Manager approves it in a
 * browser and gives back a code. Neither is logged. A new attempt replaces the one before.
 */
let login;
function startLogin() {
  login?.kill();
  const child = spawn('claude', ['auth', 'login', '--claudeai'], { env });
  child.attempt = randomBytes(16).toString('hex');
  login = child;
  child.stdin.on('error', () => {});
  const expire = setTimeout(() => child.kill(), 10 * 60_000).unref();
  child.once('close', () => {
    clearTimeout(expire);
    if (login === child) login = undefined;
  });
  return new Promise((resolve) => {
    let out = '';
    const timer = setTimeout(() => child.kill(), 15_000);
    const read = (chunk) => {
      if (out.length > 20_000) return;
      out += chunk;
      const url = /https:\/\/[^\s\x1b]+(?=\s)/.exec(out)?.[0];
      if (!url) return;
      clearTimeout(timer);
      resolve({ url, attempt: child.attempt });
    };
    child.stdout.setEncoding('utf8').on('data', read);
    child.stderr.setEncoding('utf8').on('data', read);
    const failed = () => { clearTimeout(timer); resolve(null); };
    child.once('error', failed);
    child.once('close', failed);
  });
}
function finishLogin(code, attempt) {
  // Each link takes one code, so two people cannot both be told that theirs worked.
  const child = login;
  // A code from an older link must not use up the newer attempt.
  if (!child || attempt !== child.attempt) return Promise.resolve(false);
  login = undefined;
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill(), 30_000);
    child.once('close', (exit) => {
      clearTimeout(timer);
      if (exit === 0) {
        clearLimit();
        auth = 'signed_in';
        log('Claude account: signed in from IMT');
      }
      resolve(exit === 0);
    });
    child.stdin.write(code + '\n');
  });
}

function checkLogin() {
  const child = spawn('claude', ['auth', 'status'], { env, stdio: 'ignore', timeout: 30_000 });
  const done = (next) => {
    // Someone signed in with docker exec, perhaps to another account.
    if (auth === 'signed_out' && next === 'signed_in') clearUsage();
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
    return send(res, 200, { healthy: true, auditReaders: true, auth, limited: limited(), slots: refusal() ? 0 : slots, max: slots, active,
      sign_in_ends: auth === 'signed_in' ? signInEnds() : null, usage: auth === 'signed_in' ? readUsage() : null });
  if (req.method !== 'POST' || !['/imt/lease', '/imt/run', '/imt/login', '/imt/login/code', '/imt/restart'].includes(req.url))
    return send(res, 404, { error: 'not_found' });
  if (req.url === '/imt/restart') {
    // IMT asks this when nothing has finished here for a long time. Docker starts the worker again.
    req.resume();
    if (leases.size || [...started.values()].some((at) => Date.now() - at < 10 * 60_000)) return send(res, 409, { error: 'busy' });
    res.once('finish', () => process.exit(1));
    return send(res, 200, { restarting: true });
  }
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
    if (req.url === '/imt/login') {
      const link = await startLogin();
      return link ? send(res, 200, link) : send(res, 502, { error: 'no_link' });
    }
    if (req.url === '/imt/login/code') {
      const code = body?.code;
      if (typeof code !== 'string' || !/^[\w#.~+/=-]{8,2000}$/.test(code)) return send(res, 400, { error: 'bad_code' });
      return (await finishLogin(code, body.attempt)) ? send(res, 200, { signed_in: true }) : send(res, 400, { error: 'bad_code' });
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
    started.set(job.id, Date.now());
    // The app gave up on this company: stop asking.
    res.once('close', () => running.get(job.id)?.kill());
    const answer = await ask(job, modelFor(op, model)).catch(() => ({ error: 'agy_failed' }));
    active--;
    started.delete(job.id);
    totals[answer.error ? 'failed' : 'ok']++;
    if (!answer.error) return send(res, 200, answer);
    log(typeof op === 'string' ? op.slice(0, 40) : 'job', answer.error);
    if (answer.error === 'signed_out') auth = 'signed_out';
    if (answer.error === 'agy_failed' && typeof op === 'string' && op.startsWith('audit_'))
      return send(res, status.agy_failed, { error: answer.error, modelUnavailable: !!answer.modelUnavailable });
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
