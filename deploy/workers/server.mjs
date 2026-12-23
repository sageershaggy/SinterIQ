import { timingSafeEqual } from 'node:crypto';
import { createServer, request } from 'node:http';

/*
 * Creates and removes IMT's Claude worker containers, and nothing else. It holds the Docker socket
 * so that IMT does not have to. A caller chooses a number from 1 to 4 and the token the new
 * container answers to. Image, limits, network and volume are fixed here.
 */
const token = process.env.WORKER_MANAGER_TOKEN ?? '';
if (!/^[a-f0-9]{64}$/.test(token)) throw Error('WORKER_MANAGER_TOKEN must be 64 hex characters');
const socketPath = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
const image = 'imt-claude';
const network = 'imt-claude-prod';
const name = (n) => 'imt-claude-' + n;
const volume = (n) => name(n) + '-home';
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
async function find(n) {
  const { status, data } = await docker('GET', `/containers/${name(n)}/json`);
  if (status === 404) return null;
  if (status !== 200) throw Error('Docker answered ' + status);
  if (data.Name !== '/' + name(n) || data.Config?.Labels?.['com.zengineering.app'] !== 'imt-claude')
    throw Error(name(n) + ' is not one of IMT\'s workers');
  return data;
}

/** A sign-in volume may outlive its container. It is only ours to delete when it carries our label. */
async function findVolume(n) {
  const { status, data } = await docker('GET', '/volumes/' + volume(n));
  if (status === 404) return null;
  if (status !== 200) throw Error('Docker answered ' + status);
  return { ours: data.Labels?.['com.zengineering.app'] === 'imt-claude' };
}

/** Numbers in use: by a container, or by a sign-in that was kept. */
async function list() {
  const all = await Promise.all([1, 2, 3, 4].map(async (n) => ({ n, found: await find(n), kept: await findVolume(n) })));
  return all.filter(({ found, kept }) => found || kept).map(({ n, found }) => ({ n, running: !!found?.State?.Running }));
}

async function create(n, bearer) {
  if ((await find(n)) || (await findVolume(n))) return false;
  const memory = 2560 * 1024 * 1024;
  await must(docker('POST', '/volumes/create', { Name: volume(n), Labels: { 'com.zengineering.app': 'imt-claude' } }));
  try {
    await must(docker('POST', '/containers/create?name=' + name(n), {
      Image: image,
      Env: ['CLAUDE_BRIDGE_TOKEN=' + bearer, 'CLAUDE_MODEL=claude-haiku-5-5', 'JOB_SLOTS=12'],
      Healthcheck: {
        Test: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:8790/health',{headers:{Authorization:'Bearer '+process.env.CLAUDE_BRIDGE_TOKEN}}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],
        Interval: 60e9, Timeout: 10e9, Retries: 3,
      },
      HostConfig: {
        Binds: [volume(n) + ':/home/claude'],
        NetworkMode: network,
        RestartPolicy: { Name: 'unless-stopped' },
        LogConfig: { Type: 'json-file', Config: { 'max-size': '20m', 'max-file': '5' } },
        Memory: memory, MemorySwap: memory, NanoCpus: 1e9, CpuShares: 256, PidsLimit: 512,
        ReadonlyRootfs: true, Tmpfs: { '/tmp': 'size=256m,mode=1777' },
        CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'],
      },
    }));
    await must(docker('POST', `/containers/${name(n)}/start`));
  } catch (error) {
    await remove(n).catch(() => {});
    throw error;
  }
  return true;
}

async function remove(n) {
  const found = await find(n), kept = await findVolume(n);
  // Workers made by hand have no label on their volume, but they do use it.
  const ours = kept?.ours || !!found?.Mounts?.some((mount) => mount.Type === 'volume' && mount.Name === volume(n));
  if (found) await must(docker('DELETE', `/containers/${name(n)}?force=true`), [404]);
  else if (kept && !ours) throw Error(volume(n) + ' was not made here, so it is left alone');
  if (kept && ours) await must(docker('DELETE', '/volumes/' + volume(n)), [404]);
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
    if (req.method === 'GET' && req.url === '/workers') return send(res, 200, { workers: await list() });
    const n = Number(/^\/workers\/([1-4])$/.exec(req.url)?.[1]);
    if (n && req.method === 'POST') {
      const bearer = await readToken(req);
      if (typeof bearer !== 'string' || !/^[a-f0-9]{64}$/.test(bearer)) return send(res, 400, { error: 'bad_request' });
      const made = await change(() => create(n, bearer));
      if (made) log('Created', name(n));
      return made ? send(res, 201, { n }) : send(res, 409, { error: 'exists' });
    }
    if (n && req.method === 'DELETE') {
      await change(() => remove(n));
      log('Removed', name(n));
      return send(res, 200, { n });
    }
    send(res, 404, { error: 'not_found' });
  } catch (error) {
    log(error.message);
    if (!res.headersSent) send(res, 502, { error: 'docker_failed' });
  }
}).listen(Number(process.env.PORT || 8791));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
