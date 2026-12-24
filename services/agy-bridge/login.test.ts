import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { loginLane, pageLogin, readSignIn, type LoginCommand } from './login.ts';
import { createBridge } from './server.ts';

const prod = 'a'.repeat(64), sb = 'b'.repeat(64);
const google = 'https://accounts.google.com/o/oauth2/auth?client_id=x&response_type=code';
const secret = '4/0Agood-code';

/** A stand-in for the real CLI: prints its link, then waits. */
async function setup(t: TestContext, engine: 'agy' | 'codex', script: string, env: object = { PAGE_SIGN_IN: '1' }) {
  const dir = await mkdtemp(resolve('.tmp-bridge-'));
  const cli = join(dir, 'cli.mjs'), jobs = join(dir, 'jobs');
  await mkdir(jobs);
  await writeFile(cli, script);
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => lines.push(String(line)));
  const server = createBridge({
    tokens: `production:${prod},sandbox:${sb}`, jobs,
    initial: { auth: 'signed_out', quota: null },
    cleanHome: async () => {},
    login: { command: process.execPath, args: [cli], options: { env: process.env } },
    spawn: async (args) => {
      if (args[0] !== 'login') throw Error('no usage');
      const signedIn = existsSync(join(dir, 'in'));
      if (engine === 'codex') return signedIn ? 'Logged in using ChatGPT\n' : 'Not logged in';
      return signedIn ? 'Signed in as fake@example.org (Google OAuth).' : 'Logged out';
    },
  }, { BRIDGE_ENGINE: engine, ...env });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  // Closing the bridge stops the CLI, which still holds the folder.
  t.after(async () => {
    const closed = new Promise((done) => { server.close(done); });
    server.closeAllConnections();
    await closed;
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const client = request(server);
  const post = (path: string, body: object = {}, token = prod) =>
    client.post(path).auth(token, { type: 'bearer' }).send(body);
  const auth = async () => (await client.get('/health').auth(prod, { type: 'bearer' })).body.auth;
  return { dir, post, auth, lines };
}
const agyCli = (link = google) => `
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
console.log('Copy and paste the URL:\\n\\x1b[4m${link}\\x1b[0m\\nPaste the authorization code and press Enter:');
createInterface({ input: process.stdin }).once('line', (code) => {
  if (code !== '${secret}') process.exit(1);
  writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'in'), '');
  process.exit(0);
});`;
const codexCli = (wait: number) => `
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
console.log('1. Open this link\\n   \\x1b[94mhttps://auth.openai.com/codex/device\\x1b[0m\\n2. Enter this one-time code\\n   \\x1b[94mABCD-12345\\x1b[0m\\n');
setTimeout(() => { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'in'), ''); process.exit(0); }, ${wait});`;

test('agy signs in with a link and a code, and neither is ever logged', async (t) => {
  const { post, auth, lines } = await setup(t, 'agy', agyCli());
  const first = (await post('/imt/login').expect(200)).body;
  assert.equal(first.url, google);
  assert.match(first.attempt, /^[a-f0-9]{32}$/);
  const again = (await post('/imt/login').expect(200)).body;
  await post('/imt/login/code', { code: secret, attempt: first.attempt }).expect(400);
  const wrong = await post('/imt/login/code', { code: '4/0Awrong-code', attempt: again.attempt }).expect(400);
  assert.doesNotMatch(wrong.text, /wrong-code/);
  assert.equal(await auth(), 'signed_out');
  const last = (await post('/imt/login').expect(200)).body;
  await post('/imt/login/code', { code: secret + '\nrm', attempt: last.attempt }).expect(400);
  await post('/imt/login/code', { code: secret, attempt: last.attempt }).expect(200);
  assert.equal(await auth(), 'signed_in');
  await post('/imt/login').expect(409);
  const log = lines.join('\n');
  for (const hidden of [secret, 'wrong-code', 'client_id', last.attempt]) assert.ok(!log.includes(hidden), hidden);
});

test('Codex shows its own page and a short code, and is asked whether the person finished', async (t) => {
  const { post, auth, lines } = await setup(t, 'codex', codexCli(400));
  const start = (await post('/imt/login').expect(200)).body;
  assert.deepEqual([start.url, start.user_code], ['https://auth.openai.com/codex/device', 'ABCD-12345']);
  assert.equal((await post('/imt/login/check', { attempt: start.attempt }).expect(200)).body.state, 'waiting');
  await post('/imt/login/code', { code: 'something-else', attempt: start.attempt }).expect(400);
  assert.equal((await post('/imt/login/check', { attempt: '0'.repeat(32) }).expect(200)).body.state, 'failed');
  await new Promise((done) => { setTimeout(done, 900); });
  assert.equal((await post('/imt/login/check', { attempt: start.attempt }).expect(200)).body.state, 'signed_in');
  assert.equal(await auth(), 'signed_in');
  assert.ok(!lines.join('\n').includes('ABCD-12345'));
});

test('the first agy and Codex containers and the sandbox cannot be signed in this way', async (t) => {
  const off = await setup(t, 'agy', agyCli(), {});
  for (const path of ['/imt/login', '/imt/login/code', '/imt/login/check']) await off.post(path).expect(404);
  const on = await setup(t, 'agy', agyCli());
  await on.post('/imt/login', {}, sb).expect(404);
});

test('only the providers own sign-in pages count as a link', async (t) => {
  for (const link of ['http://accounts.google.com/o', 'https://accounts.google.com.example.org/o', 'https://example.org/?https://accounts.google.com/'])
    assert.equal(readSignIn('agy', link + '\n'), null, link);
  assert.equal(readSignIn('agy', google), null, 'the rest may still be on its way');
  assert.equal(readSignIn('agy', google + '\x1b[0m')?.url, google);
  assert.equal(readSignIn('codex', 'https://auth.openai.com/codex/device\n'), null, 'no code yet');
  assert.equal(readSignIn('codex', 'https://auth.openai.com.example.org/codex/device\nABCD-12345\n'), null);
  const { post } = await setup(t, 'agy', "console.log('No link today')");
  await post('/imt/login').expect(502);
});

test('the container runs agy in a terminal of its own and Codex with its device code', () => {
  const agy = pageLogin('agy'), codex = pageLogin('codex');
  assert.equal(agy.command, '/usr/bin/script');
  assert.match(agy.args.join(' '), /\/opt\/agy\/bin\/agy login --no-browser \/dev\/null$/);
  assert.deepEqual([codex.command, ...codex.args], ['/usr/local/bin/codex', 'login', '--device-auth']);
});

test('agy also takes the address of the page the person landed on', async (t) => {
  const page = 'http://localhost:1234/cb?state=x&code=4%2F0Agood-code';
  const { post } = await setup(t, 'agy', agyCli().replace(secret, page));
  const { attempt } = (await post('/imt/login').expect(200)).body;
  await post('/imt/login/code', { code: page, attempt }).expect(200);
});

/** Only the sign-in lane. Each CLI notes that it started, and whether an earlier one was still alive. */
async function lane(t: TestContext, script: string, guard = (work: () => Promise<void>) => work(), command?: (cli: string) => LoginCommand) {
  const dir = await mkdtemp(resolve('.tmp-bridge-')), cli = join(dir, 'cli.mjs'), jobs = join(dir, 'jobs');
  await mkdir(jobs);
  await writeFile(cli, `
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const log = ${JSON.stringify(join(dir, 'starts'))};
for (const pid of existsSync(log) ? readFileSync(log, 'utf8').split('\\n').filter(Number) : []) {
  try { process.kill(Number(pid), 0); appendFileSync(log, 'overlap\\n'); } catch {}
}
appendFileSync(log, process.pid + '\\n');
` + script);
  const login = loginLane('agy', jobs, guard, command?.(cli) ?? { command: process.execPath, args: [cli], options: { env: process.env } });
  t.after(async () => {
    login.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  });
  const starts = async () => (await readFile(join(dir, 'starts'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
  return { ...login, starts };
}
const prints = `console.log('${google}');`;

test('the login tool starts only once it has the home folder', async (t) => {
  let free = () => {};
  const cleaned = new Promise<void>((done) => { free = done; });
  const login = await lane(t, prints + 'setInterval(() => {}, 1000);', async (work) => { await cleaned; await work(); });
  const link = login.start();
  await pause(700);
  assert.deepEqual(await login.starts(), []);
  free();
  assert.equal((await link)?.url, google);
});

test('one login tool runs at a time, and a replaced attempt is never handed out', async (t) => {
  const login = await lane(t, prints + 'setInterval(() => {}, 1000);');
  const [first, second] = await Promise.all([login.start(), login.start()]);
  assert.equal(first, null);
  assert.equal(second?.url, google);
  assert.equal((await login.start())?.url, google);
  assert.ok(!(await login.starts()).includes('overlap'));
});

test('while a code is being used no other login starts, and closing ends it', async (t) => {
  const login = await lane(t, prints + `process.stdin.once('data', () => setTimeout(() => process.exit(0), 700)); setInterval(() => {}, 1000);`);
  const { attempt } = (await login.start())!;
  const done = login.finish('some-good-code', attempt);
  assert.equal(await login.start(), null);
  assert.equal(await done, true);
  assert.equal((await login.starts()).length, 1);
  const slow = await lane(t, prints + 'setInterval(() => {}, 1000);');
  const begun = Date.now();
  const ending = slow.finish('some-good-code', (await slow.start())!.attempt);
  slow.close();
  assert.equal(await ending, false);
  assert.ok(Date.now() - begun < 15_000);
});

test('agy in its own terminal really ends, even when it ignores being asked',
  { skip: !existsSync('/usr/bin/script') || process.platform === 'win32' }, async (t) => {
    const login = await lane(t, `for (const s of ['SIGHUP', 'SIGTERM']) process.on(s, () => {}); setInterval(() => {}, 1000);` + prints,
      undefined, (cli) => {
        const { command, args } = pageLogin('agy');
        return { command, options: { env: process.env },
          args: args.map((arg) => arg.replace('/opt/agy/bin/agy login --no-browser', `'${process.execPath}' '${cli}'`)) };
      });
    assert.equal((await login.start())?.url, google);
    assert.equal((await login.start())?.url, google);
    const starts = await login.starts();
    assert.equal(starts.length, 2, starts.join());
  });

test('a refused code never counts as signed in, and a finished check counts once', async (t) => {
  const agy = await setup(t, 'agy', agyCli());
  const { attempt } = (await agy.post('/imt/login').expect(200)).body;
  await agy.post('/imt/login/code', { code: secret, attempt }).expect(200);
  await agy.post('/imt/login/code', { code: 'some-other-code', attempt }).expect(400);
  const codex = await setup(t, 'codex', codexCli(0));
  const start = (await codex.post('/imt/login').expect(200)).body;
  await pause(700);
  const check = async () => (await codex.post('/imt/login/check', { attempt: start.attempt }).expect(200)).body.state;
  assert.equal(await check(), 'signed_in');
  assert.equal(await check(), 'failed');
  await codex.post('/imt/login/code', { code: 'some-other-code', attempt: start.attempt }).expect(400);
});
