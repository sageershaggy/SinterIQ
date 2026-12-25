import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request } from 'node:http';

/*
 * Creates and removes IMT's added worker containers, and nothing else. It holds the Docker socket so
 * that IMT does not have to. A caller chooses a kind, a number and the token the new container
 * answers to. Image, limits, network and volumes are fixed here. The first agy and Codex containers
 * have no number, so they are out of reach.
 */
const token = process.env.WORKER_MANAGER_TOKEN ?? '';
if (!/^[a-f0-9]{64}$/.test(token)) throw Error('WORKER_MANAGER_TOKEN must be 64 hex characters');
const socketPath = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
const megabyte = 1024 * 1024;
/** Added workers of all kinds together. The app has the same number (server/funding.ts). */
const most = 6;
const bridgeHealth = "const t=process.env.AGY_BRIDGE_TOKENS.split(',')[0].split(':')[1];fetch('http://127.0.0.1:8790/health',{headers:{Authorization:'Bearer '+t}}).then(r=>r.json()).then(s=>process.exit(s.healthy?0:1)).catch(()=>process.exit(1))";
/** An extra agy or Codex worker: only the app may call it, no chat, and signed in from the page. */
const bridge = (kind, memory, slots, pids, env = []) => ({
  image: `imt-${kind}-imt-${kind}`, app: 'imt-' + kind, numbers: [2, 3],
  // Alone with the app, so extra workers cannot reach each other or the first ones.
  network: (name) => name + '-prod',
  volumes: { home: '/home/' + kind, logs: '/var/lib/imt-logs' },
  // The bridge wants two callers. Nobody knows the second token.
  env: (bearer) => ['AGY_BRIDGE_TOKENS=production:' + bearer + ',sandbox:' + randomBytes(32).toString('hex'),
    'JOB_SLOTS=' + slots, 'CHAT_ENABLED=0', 'PAGE_SIGN_IN=1', 'AGY_MAX_INPUT_BYTES=1048576', ...env],
  health: bridgeHealth, memory, pids, tmp: 'size=512m,mode=1777',
  host: { CapAdd: ['SETUID', 'SETGID'], Sysctls: { 'net.ipv4.ip_forward': '0' } },
});
/** Keep these in step with the compose files in deploy/claude, deploy/agy and deploy/codex. */
const kinds = {
  claude: {
    image: 'imt-claude', app: 'imt-claude', numbers: [1, 2, 3, 4, 5],
    network: () => 'imt-claude-prod',
    volumes: { home: '/home/claude' },
    env: (bearer) => ['CLAUDE_BRIDGE_TOKEN=' + bearer, 'CLAUDE_MODEL=claude-haiku-5-5', 'JOB_SLOTS=12'],
    health: "fetch('http://127.0.0.1:8790/health',{headers:{Authorization:'Bearer '+process.env.CLAUDE_BRIDGE_TOKEN}}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
    memory: 2560, pids: 512, tmp: 'size=256m,mode=1777', host: {},
  },
  // Kept small: the first agy container takes up to 50 at once, so more of them add little.
  agy: bridge('agy', 1536, 4, 512, ['AGY_RESERVE_FLOOR=0.05']),
  // The models come from this helper's own settings, never from a caller.
  codex: bridge('codex', 1024, 2, 256, ['CODEX_MODEL', 'CODEX_TASK_MODELS'].flatMap((key) =>
    process.env[key] ? [key + '=' + process.env[key]] : [])),
};
const everyone = Object.entries(kinds).flatMap(([kind, { numbers }]) => numbers.map((n) => ({ kind, n })));
const name = ({ kind, n }) => 'imt-' + kind + '-' + n;
const volumesOf = (worker) => Object.keys(kinds[worker.kind].volumes).map((part) => name(worker) + '-' + part);
const log = (...parts) => console.log(new Date().toISOString(), ...parts);

function docker(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body && JSON.stringify(body);
    const req = request({
      socketPath, method, path: '/v1.44' + path, timeout: 60_000,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
    }, (res) => {
      let out = '';
      res.setEncoding('utf8').on('data', (chunk) => (out += chunk));
      res.on('error', reject);
      res.on('end', () => {
        let data = {};
        try { data = JSON.parse(out); } catch { /* Many answers have no body. */ }
        resolve({ status: res.statusCode, data });
      });
    });
    req.once('timeout', () => req.destroy(Error('Docker did not answer')));
    req.once('error', reject);
    req.end(payload);
  });
}
async function must(step, allowed = []) {
  const { status, data } = await step;
  if (status < 300 || allowed.includes(status)) return data;
  throw Error('Docker answered ' + status + ': ' + String(data.message ?? '').slice(0, 200));
}

/** Our own worker, or null. A container that only shares the name is never touched. */
async function find(worker) {
  const { status, data } = await docker('GET', `/containers/${name(worker)}/json`);
  if (status === 404) return null;
  if (status !== 200) throw Error('Docker answered ' + status);
  if (data.Name !== '/' + name(worker) || data.Config?.Labels?.['com.zengineering.app'] !== kinds[worker.kind].app)
    throw Error(name(worker) + ' is not one of IMT\'s workers');
  return data;
}

/** A sign-in volume may outlive its container. It is only ours to delete when it carries our label. */
async function findVolume(worker, volume) {
  const { status, data } = await docker('GET', '/volumes/' + volume);
  if (status === 404) return null;
  if (status !== 200) throw Error('Docker answered ' + status);
  return { volume, ours: data.Labels?.['com.zengineering.app'] === kinds[worker.kind].app };
}
const findVolumes = async (worker) =>
  (await Promise.all(volumesOf(worker).map((volume) => findVolume(worker, volume)))).filter(Boolean);

/** Workers in use: by a container, or by a sign-in that was kept. */
async function list() {
  const all = await Promise.all(everyone.map(async (worker) =>
    ({ worker, found: await find(worker), kept: await findVolumes(worker) })));
  return all.filter(({ found, kept }) => found || kept.length)
    .map(({ worker, found }) => ({ ...worker, running: !!found?.State?.Running }));
}

async function create(worker, bearer) {
  const used = await list();
  if (used.some((one) => name(one) === name(worker))) return 'exists';
  if (used.length >= most) return 'full';
  const kind = kinds[worker.kind], memory = kind.memory * megabyte;
  try {
    for (const volume of volumesOf(worker))
      await must(docker('POST', '/volumes/create', { Name: volume, Labels: { 'com.zengineering.app': kind.app } }));
    await must(docker('POST', '/containers/create?name=' + name(worker), {
      Image: kind.image,
      Env: kind.env(bearer),
      Healthcheck: { Test: ['CMD', 'node', '-e', kind.health], Interval: 60e9, Timeout: 10e9, Retries: 3, StartPeriod: 60e9 },
      HostConfig: {
        Binds: Object.entries(kind.volumes).map(([part, path]) => name(worker) + '-' + part + ':' + path),
        NetworkMode: kind.network(name(worker)),
        RestartPolicy: { Name: 'unless-stopped' },
        LogConfig: { Type: 'json-file', Config: { 'max-size': '20m', 'max-file': '5' } },
        Memory: memory, MemorySwap: memory, NanoCpus: 1e9, CpuShares: 256, PidsLimit: kind.pids,
        ReadonlyRootfs: true, Tmpfs: { '/tmp': kind.tmp },
        CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'], ...kind.host,
      },
    }));
    await must(docker('POST', `/containers/${name(worker)}/start`));
  } catch (error) {
    await remove(worker).catch(() => {});
    throw error;
  }
  return '';
}

async function remove(worker) {
  const found = await find(worker);
  // Workers made by hand have no label on their volume, but they do use it.
  const kept = (await findVolumes(worker)).map(({ volume, ours }) => ({
    volume, ours: ours || !!found?.Mounts?.some((mount) => mount.Type === 'volume' && mount.Name === volume),
  }));
  const other = kept.find(({ ours }) => !ours);
  if (found) await must(docker('DELETE', `/containers/${name(worker)}?force=true`), [404]);
  else if (other) throw Error(other.volume + ' was not made here, so it is left alone');
  for (const { volume, ours } of kept)
    if (ours) {
      // Docker may need a moment to let go of it. Later, a volume without a label is no longer known as ours.
      for (let tries = 0; tries < 5; tries++) {
        if ((await docker('DELETE', '/volumes/' + volume)).status !== 409) break;
        await new Promise((resolve) => { setTimeout(resolve, 500); });
      }
      if (await findVolume(worker, volume)) throw Error(volume + ' could not be removed');
    }
}

/** Claude keeps its short address, so an app from before the other kinds still works. */
function workerAt(url) {
  const [, kind = 'claude', digit] = /^\/workers\/(?:(agy|codex)\/)?(\d)$/.exec(url) ?? [];
  const n = Number(digit);
  return kinds[kind].numbers.includes(n) ? { kind, n } : null;
}

const send = (res, status, body) =>
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
const authorized = (value = '') => {
  const given = Buffer.from(value), wanted = Buffer.from('Bearer ' + token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
};
async function readToken(req) {
  let body = '';
  for await (const chunk of req.setEncoding('utf8')) if ((body += chunk).length > 1000) return;
  try { return JSON.parse(body).token; } catch { return; }
}

// One change at a time, so two requests cannot fight over a number.
let turn = Promise.resolve();
const change = (work) => {
  const next = turn.then(work);
  turn = next.catch(() => {});
  return next;
};

createServer(async (req, res) => {
  try {
    if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'unauthorized' });
    if (req.method === 'GET' && req.url === '/workers') {
      const all = await list();
      return send(res, 200, {
        workers: all.filter(({ kind }) => kind === 'claude').map(({ n, running }) => ({ n, running })),
        more: all.filter(({ kind }) => kind !== 'claude'),
        kinds: Object.keys(kinds),
      });
    }
    const worker = workerAt(req.url);
    if (worker && req.method === 'POST') {
      const bearer = await readToken(req);
      if (typeof bearer !== 'string' || !/^[a-f0-9]{64}$/.test(bearer)) return send(res, 400, { error: 'bad_request' });
      const refused = await change(() => create(worker, bearer));
      if (!refused) log('Created', name(worker));
      return refused ? send(res, 409, { error: refused }) : send(res, 201, { n: worker.n });
    }
    if (worker && req.method === 'DELETE') {
      await change(() => remove(worker));
      log('Removed', name(worker));
      return send(res, 200, { n: worker.n });
    }
    send(res, 404, { error: 'not_found' });
  } catch (error) {
    log(error.message);
    if (!res.headersSent) send(res, 502, { error: 'docker_failed' });
  }
}).listen(Number(process.env.PORT || 8791));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
