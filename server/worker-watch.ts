const minute = 60_000;
/** A check is cut off after three minutes, so this long without one finishing is never normal. */
export const stuckAfter = 15 * minute;
/** A worker is restarted at most this often. After that a person has to look. */
const restartEvery = 2 * 60 * minute;

export interface Watched {
  key: string;
  /** Another worker that gets the same key later has another id. */
  id: string;
  name: string;
  /** A running import has companies for it, and nothing holds it back. */
  expected: boolean;
  /** Checks it finished today. */
  finished: number;
}
type Restart = 'restarted' | 'working' | 'failed';
interface Seen { finished: number; since: number; told?: boolean }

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
  /** Kept while a worker has nothing to do, so one that keeps getting stuck is reported. */
  const restarted = new Map<string, number>();
  return async function tick() {
    const list = await deps.look(), now = clock();
    for (const id of seen.keys()) if (!list.some((worker) => worker.id === id)) seen.delete(id);
    for (const { key, id, name, expected, finished } of list) {
      const last = seen.get(id);
      if (!last || finished !== last.finished) {
        seen.set(id, { finished, since: now });
        continue;
      }
      if (!expected) {
        last.since = now;
        continue;
      }
      if (now - last.since < stuckAfter || last.told) continue;
      const again = now - (restarted.get(id) ?? -Infinity) < restartEvery;
      const result = again ? 'failed' : await deps.restart(key);
      if (result === 'working') continue;
      if (result === 'restarted') {
        last.since = now;
        restarted.set(id, now);
        deps.tell(key, 'restarted', name + ' stopped finishing companies, so IMT restarted it.');
      } else {
        last.told = true;
        deps.tell(key, 'still_stuck', name + ' is stuck. ' +
          (again ? 'IMT restarted it, but that did not help.' : 'IMT could not restart it.') + ' Please check it on the AI workers page.');
      }
    }
  };
}
