import type { Express, Request, RequestHandler } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  addKinds, badWorkerName, bothNames, canFallBack, cleanWorkerName, kindName, signInLink as pageLink, type AddKind,
  type View, type Worker,
} from '../shared/ai-workers';
import { agyProjects, forgetQuota, readQuota, reserveNow } from './agy-quota';
import { adminOnly, recheckAdminWrite } from './auth';
import { learnClaudeSlots, maxBridgeSlots, maxContainerSlots } from './bridge-slots';
import { audit, type DB } from './database';
import {
  agyBridge, bridgeContainersFile, claudeBridge, claudeContainers, claudeContainersFile, codexBridge,
  containerUrl, extraBridges, extraNumbers, extraUrl, maxAddedWorkers, maxClaudeContainers, ownComputer, type BridgeRoute,
} from './funding';
import { notifyProjectAccount } from './notifications';
import { HttpError } from './validation';
import { noteWeekly, reservedWeek, weeklyPace } from './weekly-keep';
import { atLimit, look, startAfresh, workerRoute } from './worker-pool';
import { agyUsage, usageOf } from './worker-usage';
import { createWorkerWatch } from './worker-watch';
import {
  allPaused, dropFallback, fallbackOrder, fallbackRevision, forgetWorker, installWorkerDays, loadWorkerControls, pauseAll, removingWorkers,
  setFallbacks, setWorkerControl, workerControl, workerDay, workerLimit, workerName, workerPaused,
} from './worker-controls';

/*
 * The "AI workers" page: what does company checks, how much each does at once, who takes over
 * daily work when agy can't, and adding or deleting workers. Containers are made by deploy/workers, never by this app.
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

/** The file is replaced in one step: a running job reads it at any moment. */
function saveContainers(name: string, change: (list: { url?: unknown }[]) => object[]) {
  const file = dataFile(name);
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

/** Claude's own sites may use any of their subdomains. Google's and OpenAI's page has one address. */
function signInLink(value: unknown, kind: AddKind) {
  if (typeof value !== 'string' || value.length > 4000 || !URL.canParse(value)) return null;
  if (kind !== 'claude') return pageLink(value, kind);
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.port &&
    ['claude.ai', 'claude.com', 'anthropic.com'].some((host) => url.hostname === host || url.hostname.endsWith('.' + host))
    ? url.href : null;
}

/** Where a worker made on the page is kept and answers, and how deploy/workers calls it. */
function place(key: string) {
  const [, kind, digit] = /^(claude|agy|codex)-(\d)$/.exec(key) as unknown as [string, AddKind, string];
  return kind === 'claude'
    ? { kind, file: claudeContainersFile, url: containerUrl(Number(digit)), path: '/workers/' + digit, entry: {} }
    : { kind, file: bridgeContainersFile, url: extraUrl(key), path: '/workers/' + kind + '/' + digit, entry: { key } };
}
const numbers = (kind: AddKind) =>
  kind === 'claude' ? Array.from({ length: maxClaudeContainers }, (_, i) => i + 1) : extraNumbers;
/** Why no more of this kind fit. Every worker keeps memory for itself, so the server allows six. */
function addNote(kind: AddKind) {
  const claude = claudeContainers().length, extra = extraBridges();
  if (!manager()) return 'Adding workers is not set up on this server yet.';
  const most = numbers(kind).length;
  const have = kind === 'claude' ? claude : extra.filter((route) => route.engine === kind).length;
  if (claude + extra.length >= maxAddedWorkers)
    return 'You have ' + maxAddedWorkers + ' added workers in all. The server has no memory to spare for more.';
  return have < most ? ''
    : 'You have ' + most + (kind === 'claude' ? ' Claude workers' : ' extra ' + kindName[kind] + ' workers') + ', the most this server allows.';
}

/** The worker for the audit trail, with the Manager's name for it. */
function called(key: string) {
  const { name } = workerControl(key);
  return name ? key + ' (' + name + ')' : key;
}

const allBody = z.object({ paused: z.boolean() }).strict();
const workerNameField = z
  .string()
  .refine((value) => !badWorkerName(value), 'Use plain text without control characters.')
  .transform(cleanWorkerName)
  .pipe(z.string().max(40));
const changeBody = z.object({
  paused: z.boolean().optional(),
  limit: z.number().int().min(1).optional(),
  name: workerNameField.optional(),
  // The worker the page showed. A number can be used again for another one.
  id: z.string().max(200).optional(),
}).strict().refine(
  (body) => body.paused !== undefined || body.limit !== undefined || body.name !== undefined,
  'Nothing to change.',
);
const fallbackBody = z.object({
  revision: z.number().int().min(0),
  workers: z.array(z.string().max(40)).max(12),
}).strict();
const addBody = z.object({ kind: z.enum(addKinds).default('claude') }).strict();
const checkBody = z.object({ attempt: z.string().regex(/^[a-f0-9]{32}$/) }).strict();
const codeBody = z.object({ code: z.string().trim().min(8).max(2000), attempt: z.string().regex(/^[a-f0-9]{32}$/) }).strict();

export function installAiWorkers(
  app: Express,
  { db, load, limit, pollMs = 3000, bulkWorkers, watch = false }: {
    db: DB; load: Load; limit: RequestHandler; pollMs?: number;
    /** Workers the running imports may use now, with the projects of those imports. */
    bulkWorkers?: () => Map<string, number[]>;
    watch?: boolean;
  },
) {
  installWorkerDays(db);
  loadWorkerControls(db);

  /** A worker with a container of its own, made on this page or by hand. Not the first agy and Codex. */
  const container = (key: string) =>
    claudeContainers().find((helper) => workerName(helper.key) === key)?.route ??
    extraBridges().find((route) => route.worker === key) ?? null;
  /** Tells a worker from an earlier one with the same number, without showing its token. */
  const idOf = (key: string) => {
    const token = container(key)?.token;
    return token ? key + '-' + createHash('sha256').update(token).digest('hex').slice(0, 12) : key;
  };
  const made = (key: string) => /^(claude-[1-5]|(agy|codex)-[23])$/.test(key);

  async function workers(): Promise<Worker[]> {
    const managed = !!manager();
    const { active, resting } = load();
    const today = new Map((db.prepare('SELECT worker,done,failed FROM ai_worker_days WHERE day=?')
      .all(workerDay(db)) as { worker: string; done: number; failed: number }[]).map((row) => [row.worker, row]));
    const describe = (
      key: string, usual_name: string, kind: Worker['kind'], max: number, problem: Worker['state'] | null,
      usage: unknown, ends: unknown = null,
    ): Worker => {
      const control = workerControl(key);
      const name = control.name || usual_name;
      const seen = usageOf(usage);
      // The owner's computer is only asked here, so a job could not refresh its reading.
      if (seen.weekly && kind !== 'computer') noteWeekly(db, key, seen.weekly);
      const paused = workerPaused(key), running = active[key] ?? 0;
      const state: Worker['state'] = control.removing ? 'removing'
        : paused ? (running ? 'finishing' : 'paused')
          : problem ?? (running ? 'working' : 'ready');
      return {
        key, id: idOf(key), name, usual_name, kind, state, paused: !!control.paused, active: running, limit: workerLimit(key, max), max,
        done_today: today.get(key)?.done ?? 0, failed_today: today.get(key)?.failed ?? 0,
        sign_in_ends: typeof ends === 'string' ? ends : null,
        // agy and Codex workers take one sign-in. Another account is another worker.
        can_sign_in: !!container(key) && (kind === 'container' ? problem !== 'offline' : problem === 'signed_out') &&
          !control.removing,
        can_delete: !!container(key) && managed && made(key) && !control.removing,
        usage: seen, weekly_pace: weeklyPace(db, key, Date.now()),
        weekly_reserved: kind === 'agy'
          ? Object.fromEntries(agyProjects(db).map(({ id }) => [id, reservedWeek(db, id, key)])) : {},
      };
    };
    const bridge = async (key: string, name: string, route: BridgeRoute | null) => {
      if (!route) return [];
      const now = await health(route);
      return [describe(key, name, route.engine as 'agy' | 'codex', whole(now?.slots, 1, maxBridgeSlots(key), 1),
        // An added worker can be signed in here, so it says so unless it surely is.
        !now || now.healthy === false ? 'offline' : (route.worker ? now.auth !== 'signed_in' : now.auth === 'signed_out') ? 'signed_out' : atLimit(db, key) ? 'limited' : null,
        route.engine === 'agy' ? agyUsage(now?.quota) : now?.usage)];
    };
    const claude = claudeContainers().sort((a, b) => a.key.localeCompare(b.key)).map(async ({ key, route }) => {
      const now = await health(route), name = workerName(key);
      const problem = !now ? 'offline' : now.auth !== 'signed_in' ? 'signed_out' : now.limited || atLimit(db, name) ? 'limited' : null;
      return describe(name, 'Claude ' + name.replace('claude-', ''), 'container',
        whole(now?.max ?? (now?.slots || null), 1, maxContainerSlots, 8), problem, now?.usage, now?.sign_in_ends);
    });
    const computer = claudeBridge();
    const extra = (kind: 'agy' | 'codex') => extraBridges().filter((route) => route.engine === kind)
      .sort((a, b) => a.worker.localeCompare(b.worker))
      .map((route) => bridge(route.worker, kindName[kind] + ' ' + route.worker.slice(-1), route));
    const found = await Promise.all([
      bridge('agy', 'agy', agyBridge()),
      ...extra('agy'),
      bridge('codex', 'Codex', codexBridge()),
      ...extra('codex'),
      ...claude.map(async (one) => [await one]),
      // Someone has to connect it by hand. Until then there is nothing to show or choose.
      computer ? health(computer).then((now) => [describe(ownComputer, 'Claude on the owner’s computer', 'computer',
        computer.workers, resting(ownComputer) ? 'limited' : null, now?.usage)]) : [],
    ]);
    return found.flat();
  }

  async function view(): Promise<View> {
    const list = await workers();
    return {
      all_paused: allPaused(), waiting: load().waiting, workers: list,
      add: { agy: addNote('agy'), codex: addNote('codex'), claude: addNote('claude') },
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
        const done = helper && (await call(helper, 'DELETE', place(key).path, 90_000));
        if (!db.open) return;
        if (done?.status === 200) {
          const gone = called(key);
          const { file, url } = place(key);
          saveContainers(file, (list) => list.filter((entry) => entry?.url !== url));
          forgetWorker(db, key);
          forgetQuota(db, key);
          startAfresh(db, key);
          failures.delete(key);
          audit(db, null, 'IMT', 'ai_worker.deleted', 'Deleted AI worker ' + gone + '.');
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

  /** What agy keeps back for daily work and other tools is not the import's to take. */
  const spare = (key: string, project: number) => {
    const quota = /^agy/.test(key) ? readQuota(db, key) : null;
    const saved = quota && (db.prepare(
      'SELECT agy_reserve_weekly weekly,agy_reserve_5h fiveHour FROM project_ai_settings WHERE project_id=?',
    ).get(project) as { weekly: number; fiveHour: number } | undefined);
    if (!quota || !saved) return true;
    const kept = reserveNow(db, saved, Date.now(), key);
    // Close to what is kept, few companies run and the last ones are refused.
    return quota.weekly.remaining > kept.weekly + 0.01 && quota.fiveHour.remaining > kept.fiveHour + 0.01;
  };
  const projects = new Map<string, number>();
  const checkStuck = createWorkerWatch({
    look: async () => {
      const wanted = bulkWorkers?.() ?? new Map<string, number[]>();
      if (!wanted.size) return [];
      return (await workers()).filter(({ kind }) => kind !== 'computer').map((worker) => {
        const project = wanted.get(worker.key)?.find((one) => spare(worker.key, one));
        if (project) projects.set(worker.key, project);
        return {
          key: worker.key, id: worker.id, name: worker.name, finished: worker.done_today + worker.failed_today,
          expected: (worker.state === 'ready' || worker.state === 'working') && !!project,
        };
      });
    },
    restart: async (key) => {
      const route = container(key) ?? (key === 'agy' ? agyBridge() : key === 'codex' ? codexBridge() : null);
      const reply = route && (await call(route, 'POST', '/imt/restart', 10_000, {}));
      return reply?.status === 200 ? 'restarted' : reply?.status === 409 ? 'working' : 'failed';
    },
    tell: (key, event, text) => {
      if (!db.open) return;
      const project = projects.get(key)!;
      audit(db, null, 'IMT', 'ai_worker.' + event, text);
      for (const id of db.prepare("SELECT id FROM accounts WHERE role='admin' AND active=1").pluck().all() as number[])
        notifyProjectAccount(db, project, id, 'worker_stuck', text);
    },
  });
  if (watch) {
    let looking = false;
    const guard = setInterval(() => {
      if (!db.open) return clearInterval(guard);
      if (looking) return;
      looking = true;
      checkStuck()
        .catch((error) => db.open && console.error('[ai-workers] Watching failed:', (error as Error)?.name))
        .finally(() => { looking = false; });
    }, 60_000).unref();
  }

  const known = async (key: string) => {
    const worker = (await workers()).find((one) => one.key === key);
    if (!worker) throw new HttpError(404, 'This AI worker no longer exists.');
    if (worker.state === 'removing') throw new HttpError(409, 'This AI worker is being deleted.');
    return worker;
  };
  const signedIn = (key: string) => {
    const route = container(key);
    if (!route) throw new HttpError(404, 'Only a worker that was added here can be signed in here.');
    if (workerControl(key).removing) throw new HttpError(409, 'This AI worker is being deleted.');
    return route;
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
      throw new HttpError(400, 'Choose a worker that is still on this page and is not the first agy.');
    // A container may have been deleted while the workers were asked.
    if (!keys.every((key) => workerRoute(key)))
      throw new HttpError(400, 'Choose a worker that is still on this page and is not the first agy.');
    setFallbacks(db, keys);
    note(req, 'fallbacks', keys.length
      ? "Order when agy can't answer: " + chosen.map((worker) => bothNames(worker!)).join(', ') + '.'
      : 'Removed all fallback workers. Daily work runs on agy only.');
    // Learns their places now, so the first request does not wait for it.
    void look(db, keys);
    res.json(await view());
  });
  app.put('/api/ai-workers/:key', async (req, res) => {
    const change = changeBody.parse(req.body);
    const list = await workers();
    const worker = list.find((one) => one.key === req.params.key);
    if (!worker) throw new HttpError(404, 'This AI worker no longer exists.');
    if (worker.state === 'removing') throw new HttpError(409, 'This AI worker is being deleted.');
    if (change.limit && change.limit > worker.max)
      throw new HttpError(400, worker.name + ' can check at most ' + worker.max + ' companies at a time.');
    const nextName =
      change.name === undefined ? undefined : change.name === worker.usual_name ? '' : change.name;
    if (nextName) {
      const wanted = nextName.toLowerCase();
      if (
        list.some(
          (other) =>
            other.key !== worker.key &&
            // The live name: another Manager may have saved one while the workers were asked.
            [workerControl(other.key).name, other.usual_name].some((name) => name?.toLowerCase() === wanted),
        ) ||
        // Kept for a worker that may be added later.
        (wanted !== worker.usual_name.toLowerCase() && /^(agy|codex|claude)( \d+)?$/.test(wanted))
      )
        throw new HttpError(409, 'Another AI worker already uses that name.');
    }
    recheckAdminWrite(db, req);
    if (workerControl(worker.key).removing) throw new HttpError(409, 'This AI worker is being deleted.');
    if (change.id !== undefined && (change.id !== worker.id || change.id !== idOf(worker.key)))
      throw new HttpError(409, 'This is a different worker now. Refresh the page and look again.');
    setWorkerControl(db, worker.key, {
      ...(change.paused !== undefined && { paused: change.paused }),
      ...(change.limit !== undefined && { limit: change.limit }),
      ...(nextName !== undefined && { name: nextName }),
    });
    note(req, 'changed', [
      bothNames(worker) + ':',
      nextName === undefined ? '' : 'named ' + (nextName || worker.usual_name) + '.',
      change.paused === undefined ? '' : change.paused ? 'paused.' : 'resumed.',
      change.limit ? change.limit + ' companies at a time.' : '',
    ].filter(Boolean).join(' '));
    res.json(await view());
  });

  let adding = false;
  app.post('/api/ai-workers', limit, async (req, res) => {
    const { kind } = addBody.parse(req.body ?? {});
    const helper = manager(), refused = addNote(kind);
    if (!helper || refused) throw new HttpError(409, refused);
    if (adding) throw new HttpError(409, 'A worker is already being added. Wait for it to finish.');
    adding = true;
    try {
      const listed = await call(helper, 'GET', '/workers', 10_000);
      const { workers: claude, more, kinds } = listed?.body ?? {};
      if (listed?.status !== 200 || !Array.isArray(claude))
        throw new HttpError(502, 'The server could not list its workers. Try again in a minute.');
      // A helper from before this feature only knows Claude.
      if (kind !== 'claude' && !(Array.isArray(kinds) && kinds.includes(kind) && Array.isArray(more)))
        throw new HttpError(409, 'The server helper has to be updated before it can add ' + kindName[kind] + ' workers.');
      const used = new Set([
        ...(claude as { n?: unknown }[]).map((one) => 'claude-' + one?.n),
        ...(Array.isArray(more) ? more : []).map((one) => one?.kind + '-' + one?.n),
        ...claudeContainers().map((one) => workerName(one.key)),
        ...extraBridges().map((route) => route.worker),
      ]);
      const key = numbers(kind).map((n) => kind + '-' + n).find((name) => !used.has(name));
      if (!key) throw new HttpError(409, 'You have the most ' + kindName[kind] + ' workers this server allows.');
      recheckAdminWrite(db, req);
      const token = randomBytes(32).toString('hex'), { file, url, path: to, entry } = place(key);
      // Listed first: if IMT stops halfway, the page still shows the worker and can delete it.
      forgetWorker(db, key);
      forgetQuota(db, key);
      startAfresh(db, key);
      saveContainers(file, (list) => [...list.filter((one) => one?.url !== url), { ...entry, url, token }]);
      const created = await call(helper, 'POST', to, 90_000, { token });
      if (created?.status !== 201) {
        // Without a clear answer the container may exist. It stays listed unless it is surely gone.
        const gone = created?.status === 409 || (await call(helper, 'DELETE', to, 90_000))?.status === 200;
        if (gone) saveContainers(file, (list) => list.filter((one) => one?.url !== url));
        throw new HttpError(502, 'The server could not create the worker. Try again in a minute.');
      }
      note(req, 'added', 'Added AI worker ' + key + '.');
      const route: BridgeRoute = { origin: url, token, engine: kind };
      // It answers first and finds out a moment later that nobody is signed in.
      for (let tries = 0; tries < 30; tries++) {
        const now = await health(route);
        if (now && now.auth !== 'unknown') break;
        await new Promise((resolve) => { setTimeout(resolve, Math.min(500, pollMs)); });
      }
      res.status(201).json({ ...(await view()), added: key });
    } finally {
      adding = false;
    }
  });

  const kindOf = (route: BridgeRoute) => kindName[route.engine];
  const signedInNow = async (req: Request, key: string) => {
    note(req, 'signed_in', 'Signed in AI worker ' + called(key) + '.');
    startAfresh(db, key);
    forgetQuota(db, key);
    if (key.startsWith('claude') || key.startsWith('local')) await learnClaudeSlots();
    const body = await view();
    recheckAdminWrite(db, req);
    return body;
  };
  app.post('/api/ai-workers/:key/sign-in', limit, async (req, res) => {
    const route = signedIn(String(req.params.key));
    const reply = await call(route, 'POST', '/imt/login', 25_000, {});
    if (reply?.status === 409) throw new HttpError(409, 'This worker is already signed in.');
    const url = reply?.status === 200 ? signInLink(reply.body.url, route.engine) : null;
    const { attempt, user_code } = reply?.body ?? {};
    const code = typeof user_code === 'string' && /^[A-Z0-9]{4}-[A-Z0-9]{4,6}$/.test(user_code) ? user_code : undefined;
    if (!url || typeof attempt !== 'string' || (route.engine === 'codex' && !code))
      throw new HttpError(502, kindOf(route) + ' did not give a sign-in link. Try again in a minute.');
    recheckAdminWrite(db, req);
    res.json({ url, attempt, ...(route.engine === 'codex' && { user_code: code }) });
  });
  /** Codex takes no code back: the person types one at OpenAI, and the worker hears of it there. */
  app.post('/api/ai-workers/:key/sign-in/check', limit, async (req, res) => {
    const key = String(req.params.key);
    const { attempt } = checkBody.parse(req.body);
    const route = signedIn(key);
    if (route.engine !== 'codex') throw new HttpError(404, 'This worker is signed in with a code.');
    const reply = await call(route, 'POST', '/imt/login/check', 40_000, { attempt });
    recheckAdminWrite(db, req);
    if (!reply) throw new HttpError(502, 'The worker did not answer. Try again in a minute.');
    if (reply.body.state === 'waiting')
      throw new HttpError(409, 'OpenAI has not confirmed the sign-in yet. Finish the steps there, then check again.');
    if (reply.status !== 200 || reply.body.state !== 'signed_in')
      throw new HttpError(400, 'The sign-in did not work or took too long. Get a new link and try again.');
    res.json(await signedInNow(req, key));
  });
  app.post('/api/ai-workers/:key/sign-in/code', limit, async (req, res) => {
    const key = String(req.params.key);
    // Never repeat the code back, not even in a validation message.
    const parsed = codeBody.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Paste the whole code from the sign-in page.');
    const route = signedIn(key);
    if (route.engine === 'codex') throw new HttpError(404, 'This worker is not signed in with a code.');
    const reply = await call(route, 'POST', '/imt/login/code', 90_000, parsed.data);
    recheckAdminWrite(db, req);
    if (!reply) throw new HttpError(502, 'The worker did not answer. Get a new link and try again.');
    if (reply.status !== 200)
      throw new HttpError(400, kindOf(route) + ' did not accept this code. Get a new link and try again.');
    res.json(await signedInNow(req, key));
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
    note(req, 'deleting', 'Asked to delete ' + bothNames(worker) + '.');
    void finishRemovals();
    res.json(await view());
  });
}
