export type Caller = 'production' | 'sandbox';

// A slot covers the status check, lease, run and cleanup. Waiting requests hold
// only an operation and reserve. Production takes priority, FIFO within each tier.
export class Queue {
  private waiting = { production: new Set<() => void>(), sandbox: new Set<() => void>() };
  busy = false;

  get queued() {
    return this.waiting.production.size + this.waiting.sandbox.size;
  }

  acquire(caller: Caller, signal: AbortSignal): Promise<boolean> {
    if (!this.busy) {
      this.busy = true;
      return Promise.resolve(true);
    }
    if (this.queued >= 64) return Promise.resolve(false);
    const queue = this.waiting[caller];
    return new Promise((resolve) => {
      const finish = (granted: boolean) => {
        clearTimeout(timer);
        queue.delete(grant);
        signal.removeEventListener('abort', cancel);
        resolve(granted);
      };
      const grant = () => finish(true);
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, caller === 'production' ? 120_000 : 30_000);
      queue.add(grant);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  release() {
    const next =
      this.waiting.production.values().next().value ?? this.waiting.sandbox.values().next().value;
    if (next) next();
    else this.busy = false;
  }
}
