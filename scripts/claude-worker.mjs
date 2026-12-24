/*
 * Runs on the owner's computer: node scripts/claude-worker.mjs [workers] [model] [ssh-host] [container]
 * Collects bulk qualification jobs from the app and answers them with the signed-in Claude Code CLI.
 */
import { spawn } from 'node:child_process';
import { ask, modelFor, log, readUsage, running, totals, validJob } from './claude-ask.mjs';
import { onLines, toLine } from './claude-lines.mjs';

const [workers = '3', model = 'claude-haiku-5-5', host = 'hostinger', container = 'imt-production-app'] =
  process.argv.slice(2);
let failures = 0;

function connect() {
  const relay = ['--import', 'tsx', 'scripts/claude-relay.ts', String(Number(workers))];
  // 'local' runs the relay beside this script, to try it against a development server.
  const link = host === 'local'
    ? spawn(process.execPath, relay, { windowsHide: true })
    : spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', host,
        'docker exec -i -w /app ' + container + ' node ' + relay.join(' ')], { windowsHide: true });
  const send = (body) => link.stdin.writable && link.stdin.write(toLine(body));
  const beat = setInterval(() => send({ beat: 1 }), 10_000);
  link.stdin.on('error', () => {});
  link.stderr.setEncoding('utf8').on('data', (text) => log('ssh:', text.trim().slice(0, 200)));
  onLines(link.stdout, async (job) => {
    if (job.ready) { failures = 0; send({ usage: readUsage() }); return log('Connected with', job.ready, 'workers,', model); }
    if (job.cancel) return running.get(job.id)?.kill();
    if (!validJob(job) || running.size >= Number(workers)) return send({ id: job.id, error: 'agy_failed' });
    const answer = await ask(job, modelFor(job.op, model)).catch(() => ({ error: 'agy_failed' }));
    totals[answer.error ? 'failed' : 'ok']++;
    if (answer.error) log(job.op, answer.error);
    send({ id: job.id, ...answer });
    send({ usage: readUsage() });
  });
  link.once('close', () => {
    clearInterval(beat);
    for (const child of running.values()) child.kill();
    const wait = Math.min(60, 5 * ++failures);
    log('Disconnected. Trying again in', wait, 'seconds.');
    setTimeout(connect, wait * 1000);
  });
}
setInterval(() => {
  const n = totals.ok || 1;
  log(`answers ${totals.ok}, failed ${totals.failed}, average ${Math.round(totals.ms / n / 1000)}s,`,
    `tokens in ${totals.input} out ${totals.output}`);
}, 5 * 60_000);
process.on('SIGINT', () => process.exit(0));
connect();
