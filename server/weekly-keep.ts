import type { UsageWindow } from '../shared/ai-workers';
import { lastsUntil } from '../shared/weekly-keep';
import type { DB } from './database';
import { teamHours, teamWorksBefore } from './team-hours';

/*
 * How fast each worker uses its weekly limit, so a bulk import can leave the last part of it alone.
 * Kept in the settings table, because a restart must not forget why a worker is held back.
 */
type Reading = { at: number; used: number };
type State = {
  resets: number;
  readings: Reading[];
  /** Percent an hour when a worker was held back, by what was kept. A resting worker looks slow. */
  holds: Record<string, number>;
};
const key = 'ai_worker_weekly';
const minute = 60_000, hour = 60 * minute;
const spacing = 10 * minute, most = 40;
/** Claude reports its use only with an answer. After this long a held worker may do one check. */
const stale = 2 * hour;

const states = new WeakMap<DB, Record<string, State>>();
function load(db: DB) {
  let all = states.get(db);
  if (!all) {
    all = {};
    try {
      const saved = JSON.parse(
        (db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(key) as string | undefined) ?? '{}');
      for (const [worker, state] of Object.entries(saved as Record<string, State>))
        if (Number.isFinite(state?.resets) && Array.isArray(state.readings) && state.readings.length &&
          state.readings.every((r) => Number.isFinite(r?.at) && Number.isFinite(r?.used)))
          all[worker] = {
            resets: state.resets, readings: state.readings,
            holds: Object.fromEntries(Object.entries(state.holds ?? {}).filter(([, pace]) => Number.isFinite(pace) && pace > 0)),
          };
    } catch {
      // Unreadable readings are collected again.
    }
    states.set(db, all);
  }
  return all;
}
const save = (db: DB) =>
  void db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, JSON.stringify(load(db)));

/** The last reading still counts if a worker temporarily stops reporting its usage. */
export function weeklyExhausted(db: DB, worker: string, now: number) {
  const state = load(db)[worker];
  return !!state && state.resets > now && state.readings.at(-1)!.used >= 100;
}

/** Respect a reserve already protecting this account, even if its import is paused. */
export function weeklyBlocked(db: DB, worker: string, now: number) {
  const state = load(db)[worker];
  if (!state || state.resets <= now) return false;
  if (weeklyExhausted(db, worker, now)) return true;
  return Object.keys(state.holds).some(key => {
    const [percent, reserved] = key.split('+').map(Number);
    return !!heldBack(db, worker, percent, now, reserved);
  });
}

/**
 * Adds what a worker reported. A later reset or a clear fall in use starts a new week. Null: it
 * answered without a reading, as after a sign-in to another account, so the earlier ones go.
 */
export function noteWeekly(db: DB, worker: string, window: UsageWindow | null | undefined) {
  if (window === null) return forgetWeekly(db, worker);
  if (!window) return;
  const all = load(db);
  const next = { at: Date.parse(window.observedAt), used: window.used }, resets = Date.parse(window.resetsAt);
  const state = all[worker], last = state?.readings.at(-1);
  if (last && next.at <= last.at) return;
  if (!state || !last || Math.abs(resets - state.resets) > 2 * hour || next.used < last.used - 5) {
    all[worker] = { resets, readings: [next], holds: {} };
    return save(db);
  }
  state.resets = resets;
  const before = state.readings.at(-2);
  // The newest reading always counts. Only one in ten minutes is kept and written.
  if (before && last.at - before.at < spacing) state.readings[state.readings.length - 1] = next;
  else {
    state.readings.push(next);
    state.readings.splice(0, state.readings.length - most);
    save(db);
  }
}
export function forgetWeekly(db: DB, worker: string) {
  if (load(db)[worker]) {
    delete load(db)[worker];
    save(db);
  }
}

/** Percent an hour: the last six hours, or the whole week so far when that is faster. */
function measured({ resets, readings }: State) {
  const last = readings.at(-1)!;
  const first = readings.find((r) => r.at >= last.at - 6 * hour)!;
  const hours = (last.at - first.at) / hour;
  const recent = hours >= 0.5 ? (last.used - first.used) / hours : 0;
  return Math.max(recent, last.used / Math.max(1, (last.at - (resets - 168 * hour)) / hour));
}
/** Null without a reading of the present week. A worker held back keeps the pace it had. */
export function weeklyPace(db: DB, worker: string, now: number) {
  const state = load(db)[worker];
  return state && state.resets > now ? Math.max(measured(state), ...Object.values(state.holds)) : null;
}

/** Percent of agy's week the project leaves to other tools on the same account. IMT never uses it. */
export function reservedWeek(db: DB, project: number, worker: string) {
  if (worker !== 'agy' && !worker.startsWith('agy-')) return 0;
  const share = db.prepare("SELECT agy_reserve_weekly FROM project_ai_settings WHERE project_id=? AND source='agy'")
    .pluck().get(project) as number | undefined;
  return Math.round((share ?? 0) * 100);
}

/**
 * Whether bulk checks leave this worker alone: no more than `percent` of its week is left for IMT, and
 * that would not last until the reset. `reserved` is not IMT's to use, so it does not count as left.
 * `probe`: its reading is old, so one check may refresh it.
 */
export function heldBack(
  db: DB, worker: string, percent: number, now: number, reserved = 0, remember = false,
) {
  const state = load(db)[worker];
  if (!state || state.resets <= now) return null;
  const last = state.readings.at(-1)!, left = Math.max(0, Math.round((100 - last.used - reserved) * 1e6) / 1e6);
  const kept = percent + '+' + reserved;
  // Back at work, its pace is measured anew. The old one could hide that it is too fast again.
  const free = () => {
    if (remember && state.holds[kept] !== undefined) {
      delete state.holds[kept];
      save(db);
    }
    return null;
  };
  // Nobody works before the week renews: what is kept would be lost.
  if (left > percent || !teamWorksBefore(state.resets, now, teamHours(db))) return free();
  const pace = state.holds[kept] ?? measured(state);
  if (lastsUntil(left, pace, now) >= state.resets) return free();
  if (remember && state.holds[kept] === undefined) {
    state.holds[kept] = pace;
    save(db);
  }
  // From then on what is left lasts until the reset, so none of it is wasted.
  return { until: Math.round(state.resets - (left / pace) * hour), probe: now - last.at > stale };
}
