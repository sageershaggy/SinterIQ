const minute = 60_000;
/** A check is cut off after three minutes, so this long without one finishing is never normal. */
export const stuckAfter = 15 * minute;
/** A worker is restarted at most this often. After that a person has to look. */
const restartEvery = 2 * 60 * minute;

export interface Watched {
  key: string;
  name: string;
  /** A running import has companies for it, and nothing holds it back. */
  expected: boolean;
  /** Checks it finished today. */
  finished: number;
}
type Restart = 'restarted' | 'working' | 'failed';
interface Seen { finished: number; since: number; restarted?: number; told?: boolean }

/**
 * Finds a worker that could work, but finishes nothing, and starts it again. A worker that is still on a
 * check refuses the restart, and is asked again a minute later.
 */
export function createWorkerWatch(deps: {
  look: () => Promise<Watched[]>;
  restart: (key: string) => Promise<Restart>;
  tell: (key: string, event: 'restarted' | 'still_stuck', text: string) => void;
  clock?: () => number;
}) {
  const clock = deps.clock ?? Date.now;
  const seen = new Map<string, Seen>();
  return async function tick() {
    const list = await deps.look(), now = clock();
    for (const key of seen.keys()) if (!list.some((worker) => worker.key === key)) seen.delete(key);
    for (const { key, name, expected, finished } of list) {
      const last = seen.get(key);
      if (!last || finished !== last.finished) {
        // The time of the last restart stays, so a worker that keeps getting stuck is reported.
        seen.set(key, { finished, since: now, restarted: last?.restarted });
        continue;
      }
      if (!expected) {
        last.since = now;
        continue;
      }
      if (now - last.since < stuckAfter || last.told) continue;
      const again = last.restarted !== undefined && now - last.restarted < restartEvery;
      const result = again ? 'failed' : await deps.restart(key);
      if (result === 'working') continue;
      if (result === 'restarted') {
        Object.assign(last, { since: now, restarted: now });
        deps.tell(key, 'restarted', name + ' stopped finishing companies, so IMT restarted it.');
      } else {
        last.told = true;
        deps.tell(key, 'still_stuck', name + ' is stuck. ' +
          (again ? 'IMT restarted it, but that did not help.' : 'IMT could not restart it.') + ' Please check it on the AI workers page.');
      }
    }
  };
}
