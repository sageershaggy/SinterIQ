import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

// The app's Docker build context deliberately omits Compose and .dockerignore.
const checkout = { skip: !existsSync('Dockerfile') };

test(
  'each bridge disables forwarding and joins only its two external networks',
  checkout,
  async () => {
    for (const name of ['imt-agy', 'imt-codex']) {
      const path = 'deploy/' + name.slice(4) + '/docker-compose.yml';
      const compose = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
      assert.match(compose, /^    sysctls: \{ net\.ipv4\.ip_forward: 0 \}$/m);
      assert.equal(compose.match(/^    networks: (.+)$/m)?.[1], `[${name}-prod, ${name}-sb]`);
      assert.equal(
        compose.split('\nnetworks:\n')[1].trimEnd(),
        `  ${name}-prod:\n    external: true\n  ${name}-sb:\n    external: true`,
      );
    }
  },
);

// Shadow docker in the verifier's shell. Record the actual probe inputs without opening sockets.
const dockerFixture = String.raw`
docker() {
  case "$1" in
    info) ;;
    ps)
      if [ "$2" = -aq ]; then return 0; fi
      if [ "$extra" = yes ]; then printf '%s\n' 'imt-codex-2|codex'; fi
      printf '%s\n' 'imt-agy|agy' 'imt-codex|codex' 'imt-production-app|app' 'imt-sandbox-app|app' \
        'budai-app|app' 'db|postgres' 'imt-other-app|app' ;;
    network)
      if [ "$3" != --format ]; then return 0; fi
      case "$4" in
        *Containers*)
          case "$5" in imt-codex-2-prod) echo imt-codex-2 ;; imt-codex-*) echo imt-codex ;; imt-agy-*) echo imt-agy ;; esac
          case "$5" in *-prod) echo imt-production-app ;; *-sb) echo imt-sandbox-app ;; esac
          if [ "$broken:$5" = yes:imt-codex-sb ] || [ "$broken:$5" = yes:imt-codex-2-prod ]; then echo db; fi ;;
        *Gateway*) echo 10.0.0.1 ;;
        *) return 1 ;;
      esac ;;
    inspect)
      case "$3" in
        *State.Running*) echo true ;;
        *Config.Image*) echo "$4" ;;
        *NetworkMode*) echo bridge ;;
        *ReadonlyRootfs*) if [ "$broken:$4" = yes:imt-codex ]; then echo false; else echo true; fi ;;
        *Mounts*)
          case "$4" in imt-codex) echo volume:imt-codex-home:/home/codex ;; imt-agy) echo volume:imt-agy-home:/home/agy ;; imt-codex-2) echo volume:imt-codex-2-home:/home/codex ;; esac
          echo "volume:$4-logs:/var/lib/imt-logs"
          echo tmpfs::/tmp
          if [ "$broken:$4" = yes:imt-codex ]; then echo bind::/data; fi ;;
        *IPAddress*)
          case "$4" in db) echo 10.0.1.2 ;; budai-app) echo 10.0.1.3 ;; imt-other-app) echo 10.0.1.4 ;; *) echo 10.0.1.5 ;; esac ;;
        *Gateway*) echo 10.0.0.1 ;;
        *Networks*)
          case "$4" in
            imt-codex-2) echo imt-codex-2-prod ;;
            imt-codex|imt-agy) printf '%s\n' "$4-prod" "$4-sb" ;;
            imt-production-app) printf '%s\n' imt-agy-prod imt-codex-prod imt-codex-2-prod ;;
            imt-sandbox-app) printf '%s\n' imt-agy-sb imt-codex-sb ;;
            *) echo separate ;;
          esac
          if [ "$broken:$4" = yes:imt-codex ]; then echo imt-agy-sb; fi ;;
        *NetworkSettings.Ports*) if [ "$broken:$4" = yes:imt-codex ]; then echo '8790/tcp|127.0.0.1|8790'; fi ;;
        *PortBindings*|*ExposedPorts*) ;;
        *) return 1 ;;
      esac ;;
    exec)
      if [ "$2" = -u ]; then
        if [ "$broken:$4" = yes:imt-codex ]; then echo 1; else echo 0; fi
      elif [ "$2" = -i ]; then
        if [ "$3" = -u ]; then case "$5" in "imt-$4"|"imt-$4-2") ;; *) return 1 ;; esac; shift 2; fi
        while IFS= read -r spec; do echo "$3 $spec"; done
      else return 1; fi ;;
    *) return 1 ;;
  esac
}
`;

test(
  'isolation checks both bridges and rejects Codex topology and hardening violations',
  checkout,
  async () => {
    const script = await readFile('deploy/agy/check-isolation.sh', 'utf8');
    const verify = (broken: string, extra = 'no') =>
      spawnSync('sh', ['-s', '--', '--budai-app', 'budai-app', '--db', 'db'], {
        input: 'broken=' + broken + '\nextra=' + extra + '\n' + dockerFixture + script,
        encoding: 'utf8',
      });
    const valid = verify('no');
    assert.equal(valid.status, 0, valid.stderr);
    for (const bridge of ['imt-codex', 'imt-agy']) {
      for (const target of ['budai-app', 'db', 'imt-other-app']) {
        assert(valid.stdout.includes(`${bridge} forbid_dns:${target}`));
        assert(
          valid.stdout
            .split('\n')
            .some(
              (line) =>
                line.startsWith(bridge + ' forbid_tcp:') && line.includes(':' + target + '|'),
            ),
        );
      }
      for (const app of ['imt-production-app', 'imt-sandbox-app'])
        assert(
          valid.stdout.includes(`${app} allow_http401:${app}->${bridge}|${bridge}|8790|/health`),
        );
    }
    assert(valid.stdout.includes('imt-sandbox-app forbid_dns:imt-production-app'));
    assert(valid.stdout.includes('imt-production-app forbid_dns:imt-sandbox-app'));
    assert(!valid.stdout.includes('imt-codex-2'));
    // A worker added on the AI workers page is found and checked by itself. The sandbox may not reach it.
    const added = verify('no', 'yes');
    assert.equal(added.status, 0, added.stderr);
    for (const target of ['budai-app', 'db', 'imt-other-app', 'imt-sandbox-app'])
      assert(added.stdout.includes(`imt-codex-2 forbid_dns:${target}`), target);
    assert(added.stdout.includes('imt-production-app allow_http401:imt-production-app->imt-codex-2|imt-codex-2|8790|/health'));
    assert(!added.stdout.includes('imt-sandbox-app->imt-codex-2'));
    assert(verify('yes', 'yes').stderr.includes('imt-codex-2-prod unexpected members'));
    const invalid = verify('yes');
    assert.equal(invalid.status, 1);
    for (const violation of [
      'imt-codex-sb unexpected members',
      'imt-codex network mismatch',
      'imt-codex unexpectedly publishes host ports',
      'imt-codex root filesystem is NOT read-only',
      'imt-codex has unexpected mounts',
      'imt-codex ip_forward',
    ])
      assert(invalid.stderr.includes(violation), invalid.stderr);
  },
);

test('Compose caps resources and rotates bridge logs', checkout, async () => {
  const compose = await readFile('deploy/agy/docker-compose.yml', 'utf8');
  const service = compose.replaceAll('\r\n', '\n').split('  imt-agy:\n')[1].split(/^\S/m)[0];
  assert.match(service, /^    mem_limit: 2560m$/m);
  assert.match(service, /^    memswap_limit: 2560m$/m);
  assert.match(service, /^    cpus: '2\.0'$/m);
  assert.match(service, /^    pids_limit: 512$/m);
  assert.match(service, /^      JOB_SLOTS: \$\{JOB_SLOTS:-6\}$/m);
  const codex = await readFile('deploy/codex/docker-compose.yml', 'utf8');
  assert.match(codex, /^      JOB_SLOTS: \$\{JOB_SLOTS:-2\}\r?$/m);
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

test('the production app joins the network of every worker the manager can add', checkout, async () => {
  const compose = await readFile('docker-compose.production.yml', 'utf8');
  const joined = compose.match(/^    networks: \[(imt-production_net.+)\]/m)![1].split(', ');
  for (const key of ['agy-2', 'agy-3', 'codex-2', 'codex-3']) {
    assert(joined.includes(`imt-${key}-prod`), key);
    assert.match(compose, new RegExp(`^  imt-${key}-prod:\\r?\\n    name: imt-${key}-prod\\r?\\n    external: true`, 'm'));
  }
});
