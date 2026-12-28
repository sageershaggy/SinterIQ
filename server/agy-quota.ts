import { z } from 'zod';
import type { Express } from 'express';
import { MIN_AGY_RESERVE } from '../shared/project-ai';
import { pollDelay, type AgyReserve, type AgySnapshot, type AgyStatusData } from '../shared/agy-quota-view';
import { agyBridge, agyGranted } from './funding';
import type { DB } from './database';
import { bridgeRequest } from './agy-http';
import { teamHours, teamWorksBefore } from './team-hours';
import { HttpError } from './validation';

const timestamp = z
  .string()
  .max(64)
  .refine((s) => Number.isFinite(Date.parse(s)))
  .transform((s) => new Date(s).toISOString());
const bucket = z.object({ remaining: z.number().min(0).max(1), resetsAt: timestamp });
const snapshot = z.object({ weekly: bucket, fiveHour: bucket, observedAt: timestamp });
const health = new WeakMap<DB, Pick<AgyStatusData, 'auth' | 'healthy'>>();
/** Each agy worker has an account of its own, so also a reading of its own. */
const quotaKey = (worker: string) => 'agy_quota_state' + (worker === 'agy' ? '' : ':' + worker);
export function readQuota(db: DB, worker = 'agy'): AgySnapshot | null {
  const raw = db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(quotaKey(worker));
  if (typeof raw !== 'string') return null;
  try {
    return snapshot.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export const forgetQuota = (db: DB, worker: string) =>
  void db.prepare('DELETE FROM settings WHERE key=?').run(quotaKey(worker));

export function rememberQuota(db: DB, value: unknown, worker = 'agy') {
  const q = snapshot.safeParse(value).data;
  if (!q || !db.open) return null;
  try {
    db.transaction(() => {
      const current = readQuota(db, worker);
      if (!current || q.observedAt > current.observedAt)
        db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(
          quotaKey(worker),
          JSON.stringify(q),
        );
    }).immediate();
  } catch {
    // A cache write cannot invalidate an already completed, metered bridge call.
  }
  return q;
}

/**
 * What agy keeps back right now. A limit that renews before the team works again is opened down to the
 * smallest reserve. Without a present reading the saved reserve stays.
 */
export function reserveNow(db: DB, saved: AgyReserve, now = Date.now(), worker = 'agy'): AgyReserve {
  return reserveForWindows(db, saved, now, readQuota(db, worker));
}

export function reserveForWindows(
  db: DB, saved: AgyReserve, now: number,
  quota: Record<keyof AgyReserve, { resetsAt: string } | null> | null,
): AgyReserve {
  if (!quota) return saved;
  const hours = teamHours(db);
  const open = (key: 'weekly' | 'fiveHour') => {
    if (!quota[key]) return saved[key];
    const renews = Date.parse(quota[key].resetsAt);
    return renews <= now || teamWorksBefore(renews, now, hours) ? saved[key] : Math.min(saved[key], MIN_AGY_RESERVE);
  };
  return { weekly: open('weekly'), fiveHour: open('fiveHour') };
}

export function startQuotaPoller(db: DB) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: NodeJS.Timeout | undefined;
  async function poll() {
    if (signal.aborted || !db.open || !agyBridge()) return;
    let q: AgySnapshot | null = null;
    try {
      const { status, body } = await bridgeRequest('/health', 10000, undefined, undefined, signal);
      if (signal.aborted || !db.open) return;
      if (status !== 200) throw Error();
      const auth = body.auth === 'signed_in' || body.auth === 'signed_out' ? body.auth : 'unknown';
      health.set(db, { auth, healthy: body.healthy === true });
      rememberQuota(db, body.quota);
      q = readQuota(db);
    } catch {
      health.set(db, { auth: 'unknown', healthy: false });
      if (db.open) q = readQuota(db);
    }
    if (!signal.aborted && db.open) timer = setTimeout(poll, pollDelay(q)).unref();
  }
  void poll();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}

export function agyProjects(db: DB, accountId?: number) {
  if (!agyBridge()) return [];
  const rows = db
    .prepare(
      'SELECT p.id,p.ai_uid,s.agy_reserve_weekly weekly,s.agy_reserve_5h fiveHour FROM projects p ' +
        "JOIN project_ai_settings s ON s.project_id=p.id WHERE p.archived_at IS NULL AND s.source='agy' " +
        'AND (? IS NULL OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.account_id=?))',
    )
    .all(accountId ?? null, accountId ?? null) as {
    id: number;
    ai_uid: string;
    weekly: number;
    fiveHour: number;
  }[];
  return rows
    .filter(agyGranted)
    .map(({ id, weekly, fiveHour }) => ({ id, reserve: reserveNow(db, { weekly, fiveHour }) }));
}

export function installAgyQuota(app: Express, db: DB) {
  app.get('/api/agy/quota', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const viewer = req.viewAs ?? req.user;
    const manager = viewer.role === 'admin';
    const projects = agyProjects(db, manager ? undefined : viewer.id);
    if (!manager && !projects.length) throw new HttpError(403, 'Access denied.');
    const configured = !!agyBridge();
    res.json({
      configured,
      projects,
      quota: configured ? readQuota(db) : null,
      ...(health.get(db) ?? { auth: 'unknown', healthy: null }),
    } satisfies AgyStatusData);
  });
}
