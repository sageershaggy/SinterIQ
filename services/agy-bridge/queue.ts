import { readFileSync } from 'node:fs';

export type Caller = 'production' | 'sandbox';

const mb = 1024 * 1024;
/** Left for IMT and everything else on the server. */
const keepFree = 1536;
/** Left inside this container, for the bridge itself and runs that grow larger than most. */
const keepInside = 512;
type ReadText = (file: string) => string;

/** Megabytes new runs may use: what the server can spare, or what this container has left when that is less. */
export function freeMemory(read: ReadText = (file) => readFileSync(file, 'utf8')) {
  const from = (measure: () => number) => {
    try {
      const value = measure();
      return Number.isFinite(value) ? value : Infinity;
    } catch {
      return Infinity;
    }
  };
  const server = from(
    () => Number(/^MemAvailable:\s+(\d+)/m.exec(read('/proc/meminfo'))?.[1]) / 1024 - keepFree,
  );
  const inside = from(() => {
    const folder = '/sys/fs/cgroup/';
    // File cache the kernel can drop at once is not really in use. Without a limit this says "max".
    const cache = Number(/^inactive_file (\d+)/m.exec(read(folder + 'memory.stat'))?.[1] ?? 0);
    const used = Number(read(folder + 'memory.current')) - cache;
    return (Number(read(folder + 'memory.max')) - used) / mb - keepInside;
  });
  return Math.min(server, inside);
}
/** How long a run takes to grow to its full size. */
const growMs = 20_000;
/** These run whatever the memory says, so work never stands still. */
const always = 4;

/** A gate serializes one group of requests without reducing the bridge's slot count. */
export interface Gate {
  busy: boolean;
}

interface Waiting {
  most: () => number;
  gate?: Gate;
  start: () => void;
}

// A slot covers the status check, lease, run and cleanup. Waiting requests hold
// only an operation and reserve. Production takes priority over sandbox, and in each a
// person's check goes before a bulk job's. FIFO within each tier.
export class Queue {
  // For each kind of request, those that gave a slot back come before those still waiting.
  private waiting = [0, 1, 2, 3, 4, 5, 6, 7].map(() => new Set<Waiting>());
  /** Slots in use. */
  active = 0;
  /** No slot is granted while the bridge waits for running jobs to end. */
  paused = false;
  readonly slots: number;

  private free: () => number;
  private runMemory: number;
  /** When the latest runs started. Their memory does not show yet. */
  private started: number[] = [];

  /** `runMemory`: the megabytes one run grows to. */
  constructor(slots = 1, free: () => number = () => Infinity, runMemory = 170) {
    this.runMemory = runMemory;
    this.slots = slots;
    this.free = free;
  }

  private open(most: number, gate?: Gate) {
    if (gate?.busy || this.paused || this.active >= Math.min(this.slots, most)) return false;
    if (this.active < always) return true;
    const since = Date.now() - growMs;
    this.started = this.started.filter((at) => at > since);
    return this.free() >= (this.started.length + 1) * this.runMemory;
  }
  private start(gate?: Gate) {
    // Claim both before resolving the promise or granting the next waiter.
    if (gate) gate.busy = true;
    this.active++;
    this.started.push(Date.now());
    // By then its memory shows, and another run may fit.
    if (this.slots > always) setTimeout(() => this.grant(), growMs + 100).unref();
  }

  get busy() {
    return this.active > 0;
  }
  get queued() {
    return this.waiting.reduce((n, tier) => n + tier.size, 0);
  }

  /**
   * `waited`: the time already spent, for a request that had a slot and gave it back.
   * `most`: the slots that may be in use, this one included, for this request to start.
   */
  acquire(
    caller: Caller, signal: AbortSignal, bulk = false, waited?: number, most: () => number = () => Infinity,
    gate?: Gate,
  ): Promise<boolean> {
    // Those already in line go first, in case something changed since they were last looked at.
    this.grant();
    if (this.open(most(), gate)) {
      this.start(gate);
      return Promise.resolve(true);
    }
    if (waited === undefined && this.queued >= 64) return Promise.resolve(false);
    const queue =
      this.waiting[
        (caller === 'production' ? 0 : 4) + (bulk ? 2 : 0) + (waited === undefined ? 1 : 0)
      ];
    return new Promise((resolve) => {
      const finish = (granted: boolean) => {
        clearTimeout(timer);
        queue.delete(grant);
        signal.removeEventListener('abort', cancel);
        resolve(granted);
      };
      const grant = { most, gate, start: () => finish(true) };
      const cancel = () => finish(false);
      const timer = setTimeout(
        cancel,
        (caller === 'production' ? 120_000 : 30_000) - (waited ?? 0),
      );
      queue.add(grant);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  release(gate?: Gate) {
    if (gate) gate.busy = false;
    this.active--;
    this.grant();
  }

  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
    this.grant();
  }

  /** Looks at the line again. Also for when the quota changed. */
  grant() {
    // The first in line whose own limit allows it. One that has to wait does not hold up the others.
    for (;;) {
      const next = this.waiting.flatMap((tier) => [...tier]).find(({ most, gate }) => this.open(most(), gate));
      if (!next) return;
      this.start(next.gate);
      next.start();
    }
  }
}
