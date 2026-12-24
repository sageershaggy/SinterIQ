import type { Express, Request, RequestHandler } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { canFallBack, type UsageWindow, type View, type Worker, type WorkerUsage } from '../shared/ai-workers';
import { adminOnly, recheckAdminWrite } from './auth';
import { learnClaudeSlots, maxBridgeSlots, maxContainerSlots } from './bridge-slots';
import { audit, type DB } from './database';
import {
  agyBridge, claudeBridge, claudeContainers, claudeContainersFile, codexBridge, containerUrl,
  maxClaudeContainers, maxClaudeWorkers, ownComputer, type BridgeRoute,
} from './funding';
import { HttpError } from './validation';
import { atLimit, look, workerRoute } from './worker-pool';
import {
  allPaused, dropFallback, fallbackOrder, fallbackRevision, forgetWorker, installWorkerDays, loadWorkerControls, pauseAll, removingWorkers,
  setFallbacks, setWorkerControl, workerControl, workerDay, workerLimit, workerName, workerPaused,
} from './worker-controls';

/*
 * The "AI workers" page: what does company checks, how much each does at once, who takes over
 * daily work when agy can't, and adding or deleting Claude containers. Containers are made by deploy/workers, never by this app.
 */
type Load = () => { active: Record<string, number>; waiting: number; resting: (key: string) => boolean };
type Reply = { status: number; body: Record<string, unknown> };

export const workerManagerFile = 'worker-manager.json';
const dataFile = (name: string) => path.join(path.resolve(process.env.INNOVISTA_DATA_DIR || 'data'), name);

function manager(): { origin: string; token: string } | null {
  try {
    const { url, token } = JSON.parse(readFileSync(dataFile(workerManagerFile), 'utf8'));
    return typeof url === 'string' && /^http:\/\/(imt-workers|127\.0\.0\.1):\d{2,5}$/.test(url) &&
      typeof token === 'string' && /^[a-f0-9]{64}$/.test(token) ? { origin: url, token } : null;
  } catch {
    return null;
  }
}

/** Null when nothing usable came back in time. */
async function call(
  route: { origin: string; token: string }, method: string, url: string, timeout: number, body?: object,
): Promise<Reply | null> {
  try {
    const res = await fetch(route.origin + url, {
      method, redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { Authorization: 'Bearer ' + route.token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    return data && typeof data === 'object' ? { status: res.status, body: data } : null;
  } catch {
    return null;
  }
}
const health = async (route: BridgeRoute | null) => {
  const reply = route && (await call(route, 'GET', '/health', 4000));
  return reply?.status === 200 ? reply.body : null;
};
const whole = (value: unknown, least: number, most: number, otherwise: number) =>
  Number.isInteger(value) ? Math.min(Math.max(Number(value), least), most) : otherwise;

const month = 31 * 86_400_000;
function usageWindow(value: unknown): UsageWindow | null {
  const { used, resetsAt, observedAt } = (value ?? {}) as Record<string, unknown>;
  const now = Date.now();
  const near = (at: unknown) => {
    const time = typeof at === 'string' && at.length <= 64 ? Date.parse(at) : NaN;
    return Math.abs(time - now) <= month ? time : null;
  };
  const resets = near(resetsAt), observed = near(observedAt);
  if (typeof used !== 'number' || !Number.isFinite(used) || resets === null || observed === null) return null;
  return {
    used: Math.min(100, Math.max(0, used)),
    resetsAt: new Date(resets).toISOString(), observedAt: new Date(Math.min(observed, now)).toISOString(),
  };
}
/** What a worker says about its limits. Anything unusable counts as not reported. */
function usageOf(value: unknown): WorkerUsage {
  const { fiveHour, weekly } = (value ?? {}) as Record<string, unknown>;
  return { fiveHour: usageWindow(fiveHour), weekly: usageWindow(weekly) };
}
/** agy reports what is left. This page shows what is used. */
function agyUsage(value: unknown) {
  const { fiveHour, weekly, observedAt } = (value ?? {}) as Record<string, unknown>;
  const [five, week] = [fiveHour, weekly].map((window) => {
    const { remaining, resetsAt } = (window ?? {}) as Record<string, unknown>;
    return { used: typeof remaining === 'number' ? (1 - remaining) * 100 : null, resetsAt, observedAt };
  });
  return { fiveHour: five, weekly: week };
}

/** The file is replaced in one step: a running job reads it at any moment. */
function saveContainers(change: (list: { url?: unknown }[]) => object[]) {
  const file = dataFile(claudeContainersFile);
  let list: { url?: unknown }[] = [];
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(saved)) list = saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const next = file + '.' + randomBytes(6).toString('hex');
  try {
    writeFileSync(next, JSON.stringify(change(list)), { mode: 0o600, flag: 'wx' });
    chmodSync(next, 0o600);
    renameSync(next, file);
  } finally {
    // It holds the tokens: never leave it behind when a step fails.
    rmSync(next, { force: true });
  }
}

const linkHosts = ['claude.ai', 'claude.com', 'anthropic.com'];
function signInLink(value: unknown) {
  if (typeof value !== 'string' || value.length > 4000 || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.port &&
    linkHosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host)) ? url.href : null;
}

const allBody = z.object({ paused: z.boolean() }).strict();
const changeBody = z.object({
  paused: z.boolean().optional(),
  limit: z.number().int().min(1).optional(),
}).strict().refine((body) => body.paused !== undefined || body.limit !== undefined, 'Nothing to change.');
const fallbackBody = z.object({
  revision: z.number().int().min(0),
  workers: z.array(z.string().max(40)).max(12),
}).strict();
const codeBody = z.object({ code: z.string().trim().min(8).max(2000), attempt: z.string().regex(/^[a-f0-9]{32}$/) }).strict();

export function installAiWorkers(
  app: Express,
  { db, load, limit, pollMs = 3000 }: { db: DB; load: Load; limit: RequestHandler; pollMs?: number },
) {
  installWorkerDays(db);
  loadWorkerControls(db);

  const container = (key: string) =>
    claudeContainers().find((helper) => workerName(helper.key) === key) ?? null;
  /** Tells a worker from an earlier one with the same number, without showing its token. */
  const idOf = (key: string) => {
    const token = container(key)?.route.token;
    return token ? key + '-' + createHash('sha256').update(token).digest('hex').slice(0, 12) : key;
  };
  const numberOf = (key: string) => Number(/^claude-([1-4])$/.exec(key)?.[1]) || 0;

  async function workers(): Promise<Worker[]> {
    const managed = !!manager();
    const { active, resting } = load();
    const today = new Map((db.prepare('SELECT worker,done,failed FROM ai_worker_days WHERE day=?')
      .all(workerDay(db)) as { worker: string; done: number; failed: number }[]).map((row) => [row.worker, row]));
    const describe = (
      key: string, name: string, kind: Worker['kind'], max: number, problem: Worker['state'] | null,
      usage: unknown, ends: unknown = null,
    ): Worker => {
      const paused = workerPaused(key), running = active[key] ?? 0;
      const state: Worker['state'] = workerControl(key).removing ? 'removing'
        : paused ? (running ? 'finishing' : 'paused')
          : problem ?? (running ? 'working' : 'ready');
      return {
        key, id: idOf(key), name, kind, state, paused: !!workerControl(key).paused, active: running, limit: workerLimit(key, max), max,
        done_today: today.get(key)?.done ?? 0, failed_today: today.get(key)?.failed ?? 0,
        sign_in_ends: typeof ends === 'string' ? ends : null,
        can_sign_in: kind === 'container' && problem !== 'offline' && !workerControl(key).removing,
        can_delete: kind === 'container' && managed && numberOf(key) > 0 && !workerControl(key).removing,
        usage: usageOf(usage),
      };
    };
    const bridge = async (key: 'agy' | 'codex', name: string, route: BridgeRoute | null) => {
      if (!route) return [];
      const now = await health(route);
      return [describe(key, name, key, whole(now?.slots, 1, maxBridgeSlots, 1),
        !now ? 'offline' : now.auth === 'signed_out' ? 'signed_out' : atLimit(db, key) ? 'limited' : null,
        key === 'agy' ? agyUsage(now?.quota) : now?.usage)];
    };
    const claude = claudeContainers().map(async ({ key, route }) => {
      const now = await health(route), name = workerName(key);
      const problem = !now ? 'offline' : now.auth !== 'signed_in' ? 'signed_out' : now.limited || atLimit(db, name) ? 'limited' : null;
      return describe(name, 'Claude ' + name.replace('claude-', ''), 'container',
        whole(now?.max ?? (now?.slots || null), 1, maxContainerSlots, 8), problem, now?.usage, now?.sign_in_ends);
    });
    const computer = claudeBridge();
    const found = await Promise.all([
      ...claude.map(async (one) => [await one]),
      health(computer).then((now) => [describe(ownComputer, 'Claude on the owner’s computer', 'computer',
        computer?.workers ?? maxClaudeWorkers, !computer ? 'offline' : resting(ownComputer) ? 'limited' : null, now?.usage)]),
      bridge('agy', 'agy', agyBridge()),
      bridge('codex', 'Codex', codexBridge()),
    ]);
    return found.flat();
  }

  async function view(): Promise<View> {
    const list = await workers();
    const add_note = !manager() ? 'Adding workers is not set up on this server yet.'
      : claudeContainers().length >= maxClaudeContainers
        ? 'You have ' + maxClaudeContainers + ' Claude workers, the most this server allows.' : '';
    return {
      all_paused: allPaused(), waiting: load().waiting, max_containers: maxClaudeContainers,
      can_add: !add_note, add_note, workers: list,
      fallbacks: { revision: fallbackRevision(), workers: [...fallbackOrder()] },
    };
  }

  // Deleting waits for the companies in progress. It is remembered, so a restart carries on.
  let busy = false;
  const failures = new Map<string, number>();
  async function finishRemovals() {
    if (busy || !db.open) return;
    busy = true;
    try {
      const { active } = load();
      for (const key of removingWorkers()) {
        if (active[key]) continue;
        const helper = manager();
        const done = helper && (await call(helper, 'DELETE', '/workers/' + numberOf(key), 90_000));
        if (!db.open) return;
        if (done?.status === 200) {
          saveContainers((list) => list.filter((entry) => entry?.url !== containerUrl(numberOf(key))));
          forgetWorker(db, key);
          failures.delete(key);
          audit(db, null, 'IMT', 'ai_worker.deleted', 'Deleted AI worker ' + key + '.');
        } else if ((failures.get(key) ?? 0) >= 4) {
          // Leave it paused, so a Manager can see it and try again.
          setWorkerControl(db, key, { removing: false });
          failures.delete(key);
        } else failures.set(key, (failures.get(key) ?? 0) + 1);
      }
    } catch (error) {
      if (db.open) console.error('[ai-workers] Removal failed:', (error as { code?: string })?.code || (error as Error)?.name);
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(() => {
    if (!db.open) return clearInterval(timer);
    if (removingWorkers().length) void finishRemovals();
  }, pollMs).unref();

  const known = async (key: string) => {
    const worker = (await workers()).find((one) => one.key === key);
    if (!worker) throw new HttpError(404, 'This AI worker no longer exists.');
    if (worker.state === 'removing') throw new HttpError(409, 'This AI worker is being deleted.');
    return worker;
  };
  const signedIn = (key: string) => {
    const helper = container(key);
    if (!helper) throw new HttpError(404, 'Only a Claude worker on the server can be signed in here.');
    if (workerControl(key).removing) throw new HttpError(409, 'This AI worker is being deleted.');
    return helper.route;
  };
  const note = (req: Request, action: string, detail: string) =>
    audit(db, null, req.user.name, 'ai_worker.' + action, detail, req.user.id);

  app.use('/api/ai-workers', adminOnly, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.viewAs) throw new HttpError(403, 'Manager access required.');
    next();
  });
  app.get('/api/ai-workers', async (req, res) => {
    const body = await view();
    recheckAdminWrite(db, req);
    res.json(body);
  });
  app.put('/api/ai-workers/all', async (req, res) => {
    const { paused } = allBody.parse(req.body);
    pauseAll(db, paused);
    note(req, paused ? 'paused' : 'resumed', (paused ? 'Paused' : 'Resumed') + ' all AI workers.');
    res.json(await view());
  });
  /** The order for daily work when agy is full or fails. Bulk imports never read it. */
  app.put('/api/ai-workers/fallbacks', async (req, res) => {
    const { revision, workers: keys } = fallbackBody.parse(req.body);
    const list = await workers();
    recheckAdminWrite(db, req);
    if (revision !== fallbackRevision())
      throw new HttpError(409, 'Another Manager changed this order. Check it and save again.');
    if (new Set(keys).size !== keys.length) throw new HttpError(400, 'Choose each worker only once.');
    const chosen = keys.map((key) => list.find((worker) => worker.key === key && canFallBack(worker)));
    if (!chosen.every((worker) => !!worker && !workerControl(worker.key).removing))
      throw new HttpError(400, 'Choose Codex or a Claude worker that is still on this page.');
    // A container may have been deleted while the workers were asked.
    if (!keys.every((key) => workerRoute(key)))
      throw new HttpError(400, 'Choose Codex or a Claude worker that is still on this page.');
    setFallbacks(db, keys);
    note(req, 'fallbacks', keys.length
      ? "Order when agy can't answer: " + chosen.map((worker) => worker!.name).join(', ') + '.'
      : 'Removed all fallback workers. Daily work runs on agy only.');
    // Learns their places now, so the first request does not wait for it.
    void look(db, keys);
    res.json(await view());
  });
  app.put('/api/ai-workers/:key', async (req, res) => {
    const change = changeBody.parse(req.body);
    const worker = await known(req.params.key);
    if (change.limit && change.limit > worker.max)
      throw new HttpError(400, worker.name + ' can check at most ' + worker.max + ' companies at a time.');
    recheckAdminWrite(db, req);
    if (workerControl(worker.key).removing) throw new HttpError(409, 'This AI worker is being deleted.');
    setWorkerControl(db, worker.key, change);
    note(req, 'changed', [
      worker.name + ':',
      change.paused === undefined ? '' : change.paused ? 'paused.' : 'resumed.',
      change.limit ? change.limit + ' companies at a time.' : '',
    ].filter(Boolean).join(' '));
    res.json(await view());
  });

  let adding = false;
  app.post('/api/ai-workers', limit, async (req, res) => {
    const helper = manager();
    if (!helper) throw new HttpError(409, 'Adding workers is not set up on this server yet.');
    if (adding) throw new HttpError(409, 'A worker is already being added. Wait for it to finish.');
    adding = true;
    try {
      const made = await call(helper, 'GET', '/workers', 10_000);
      if (made?.status !== 200 || !Array.isArray(made.body.workers))
        throw new HttpError(502, 'The server could not list its workers. Try again in a minute.');
      const used = new Set([
        ...(made.body.workers as { n?: unknown }[]).map((one) => Number(one?.n)),
        ...claudeContainers().map(({ key }) => numberOf(workerName(key))),
      ]);
      const n = Array.from({ length: maxClaudeContainers }, (_, i) => i + 1).find((i) => !used.has(i));
      if (!n || claudeContainers().length >= maxClaudeContainers)
        throw new HttpError(409, 'You have the most Claude workers this server allows.');
      recheckAdminWrite(db, req);
      const token = randomBytes(32).toString('hex'), key = 'claude-' + n, url = containerUrl(n);
      // Listed first: if IMT stops halfway, the page still shows the worker and can delete it.
      forgetWorker(db, key);
      saveContainers((list) => [...list.filter((entry) => entry?.url !== url), { url, token }]);
      const created = await call(helper, 'POST', '/workers/' + n, 90_000, { token });
      if (created?.status !== 201) {
        // Without a clear answer the container may exist. It stays listed unless it is surely gone.
        const gone = created?.status === 409 ||
          (await call(helper, 'DELETE', '/workers/' + n, 90_000))?.status === 200;
        if (gone) saveContainers((list) => list.filter((entry) => entry?.url !== url));
        throw new HttpError(502, 'The server could not create the worker. Try again in a minute.');
      }
      note(req, 'added', 'Added AI worker ' + key + '.');
      const route: BridgeRoute = { origin: url, token, engine: 'claude' };
      for (let tries = 0; tries < 20 && !(await health(route)); tries++)
        await new Promise((resolve) => { setTimeout(resolve, Math.min(500, pollMs)); });
      res.status(201).json({ ...(await view()), added: key });
    } finally {
      adding = false;
    }
  });

  app.post('/api/ai-workers/:key/sign-in', limit, async (req, res) => {
    const reply = await call(signedIn(String(req.params.key)), 'POST', '/imt/login', 20_000, {});
    const url = reply?.status === 200 ? signInLink(reply.body.url) : null;
    const attempt = reply?.body.attempt;
    if (!url || typeof attempt !== 'string') throw new HttpError(502, 'Claude did not give a sign-in link. Try again in a minute.');
    recheckAdminWrite(db, req);
    res.json({ url, attempt });
  });
  app.post('/api/ai-workers/:key/sign-in/code', limit, async (req, res) => {
    const key = String(req.params.key);
    // Never repeat the code back, not even in a validation message.
    const parsed = codeBody.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Paste the whole code from the Claude page.');
    const reply = await call(signedIn(key), 'POST', '/imt/login/code', 40_000, parsed.data);
    if (!reply) throw new HttpError(502, 'The worker did not answer. Get a new link and try again.');
    if (reply.status !== 200)
      throw new HttpError(400, 'Claude did not accept this code. Get a new link and try again.');
    note(req, 'signed_in', 'Signed in AI worker ' + key + '.');
    await learnClaudeSlots();
    res.json(await view());
  });
  app.delete('/api/ai-workers/:key', async (req, res) => {
    const key = String(req.params.key);
    const { confirm } = z.object({ confirm: z.string().max(100) }).strict().parse(req.body);
    const worker = await known(key);
    if (confirm !== worker.id || confirm !== idOf(key))
      throw new HttpError(409, 'This is a different worker now. Refresh the page and look again.');
    if (!worker.can_delete) throw new HttpError(409, 'This AI worker cannot be deleted here.');
    recheckAdminWrite(db, req);
    setWorkerControl(db, key, { paused: true, removing: true });
    dropFallback(db, key);
    note(req, 'deleting', 'Asked to delete ' + worker.name + '.');
    void finishRemovals();
    res.json(await view());
  });
}
