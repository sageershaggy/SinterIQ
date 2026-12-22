export type Caller = 'production' | 'sandbox';

// A slot covers the status check, lease, run and cleanup. Waiting requests hold
// only an operation and reserve. Production takes priority over sandbox, and in each a
// person's check goes before a bulk job's. FIFO within each tier.
export class Queue {
  private waiting = [0, 1, 2, 3].map(() => new Set<() => void>());
  /** Slots in use. */
  active = 0;
  /** No slot is granted while the bridge waits for running jobs to end. */
  paused = false;
  readonly slots: number;
  /** Slots that may be granted now, at most `slots`. */
  private limit: number;

  constructor(slots = 1) {
    this.slots = slots;
    this.limit = slots;
  }

  get busy() {
    return this.active > 0;
  }
  get queued() {
    return this.waiting.reduce((n, tier) => n + tier.size, 0);
  }

  acquire(caller: Caller, signal: AbortSignal, bulk = false, waited = 0): Promise<boolean> {
    if (!this.paused && this.active < this.limit) {
      this.active++;
      return Promise.resolve(true);
    }
    if (this.queued >= 64) return Promise.resolve(false);
    const queue = this.waiting[(caller === 'production' ? 0 : 2) + (bulk ? 1 : 0)];
    return new Promise((resolve) => {
      const finish = (granted: boolean) => {
        clearTimeout(timer);
        queue.delete(grant);
        signal.removeEventListener('abort', cancel);
        resolve(granted);
      };
      const grant = () => finish(true);
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, (caller === 'production' ? 120_000 : 30_000) - waited);
      queue.add(grant);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  release() {
    this.active--;
    this.grant();
  }

  limitTo(limit: number) {
    this.limit = limit;
    this.grant();
  }
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
    this.grant();
  }

  private grant() {
    while (!this.paused && this.active < this.limit) {
      const next = this.waiting
        .find((tier) => tier.size)
        ?.values()
        .next().value;
      if (!next) return;
      this.active++;
      next();
    }
  }
}
