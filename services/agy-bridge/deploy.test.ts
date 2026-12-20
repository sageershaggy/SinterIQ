import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

// The app's Docker build context deliberately omits Compose and .dockerignore.
const checkout = { skip: !existsSync('Dockerfile') };

test('Compose caps resources and rotates bridge logs', checkout, async () => {
  const compose = await readFile('deploy/agy/docker-compose.yml', 'utf8');
  const service = compose.replaceAll('\r\n', '\n').split('  imt-agy:\n')[1].split(/^\S/m)[0];
  assert.match(service, /^    mem_limit: 1g$/m);
  assert.match(service, /^    memswap_limit: 1g$/m);
  assert.match(service, /^    cpus: '1\.0'$/m);
  assert.match(service, /^    pids_limit: 256$/m);
  assert.match(
    service,
    /^    logging:\n      driver: json-file\n      options:\n        max-size: "20m"\n        max-file: "5"$/m,
  );
});

test('manual agy skips setpriv only for uid 10001 and always clears the environment', async (t) => {
  const script = await readFile('deploy/agy/entrypoint.sh', 'utf8');
  const cwd = await mkdtemp(resolve('.tmp-bridge-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  // Capture the actual command and argv without changing users or invoking the CLI.
  for (const command of ['env', 'setpriv']) {
    await writeFile(join(cwd, command), '#!/bin/sh\nprintf "%s\\n" "${0##*/}" "$@"\n', {
      mode: 0o755,
    });
  }
  for (const uid of [10001, 0]) {
    const stub = 'PATH="$PWD:$PATH"\nid() { echo ' + uid + '; }\n';
    const output = execFileSync('sh', ['-c', stub + script, 'agy', 'login', '--no-browser'], {
      cwd,
      encoding: 'utf8',
    });
    assert.deepEqual(output.trim().split(/\r?\n/), [
      ...(uid === 0 ? ['setpriv', '--reuid=10001', '--regid=10001', '--init-groups'] : []),
      'env',
      '-i',
      'HOME=/home/agy',
      'PATH=/opt/agy/bin:/usr/local/bin:/usr/bin:/bin',
      'XDG_RUNTIME_DIR=/tmp/runtime-agy',
      'DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/runtime-agy/bus',
      '/opt/agy/bin/agy',
      'login',
      '--no-browser',
    ]);
  }
});

test('classic builder includes only the three agy deployment inputs', checkout, async () => {
  const rules = (await readFile('.dockerignore', 'utf8')).split(/\r?\n/);
  const deploy = rules.filter((line) => /^!?deploy\/(agy\b|\*\*)/.test(line));
  assert.deepEqual(deploy, [
    'deploy/**',
    '!deploy/agy',
    'deploy/agy/**',
    '!deploy/agy/entrypoint.sh',
    '!deploy/agy/imt-worker.md',
    '!deploy/agy/locked.json',
  ]);
});
