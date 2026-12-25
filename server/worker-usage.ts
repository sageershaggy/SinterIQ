import type { UsageWindow, WorkerUsage } from '../shared/ai-workers';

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
export function usageOf(value: unknown): WorkerUsage {
  const { fiveHour, weekly } = (value ?? {}) as Record<string, unknown>;
  return { fiveHour: usageWindow(fiveHour), weekly: usageWindow(weekly) };
}
/** agy reports what is left. IMT shows what is used. */
export function agyUsage(value: unknown) {
  const { fiveHour, weekly, observedAt } = (value ?? {}) as Record<string, unknown>;
  const [five, week] = [fiveHour, weekly].map((window) => {
    const { remaining, resetsAt } = (window ?? {}) as Record<string, unknown>;
    return { used: typeof remaining === 'number' ? (1 - remaining) * 100 : null, resetsAt, observedAt };
  });
  return { fiveHour: five, weekly: week };
}
