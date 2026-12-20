export type AgyReserve = { weekly: number; fiveHour: number };
type Bucket = { remaining: number; resetsAt: string };
export type AgySnapshot = { weekly: Bucket; fiveHour: Bucket; observedAt: string };
export type AgyStatusData = {
  configured: boolean;
  auth: 'signed_in' | 'signed_out' | 'unknown';
  healthy: boolean | null;
  quota: AgySnapshot | null;
  projects: { id: number; reserve: AgyReserve }[];
};
type View = { state: 'unknown' | 'reserved' | 'exhausted' | 'low' | 'ready'; resetsAt?: string };

export function pollDelay(q: AgySnapshot | null) {
  return q && Math.min(q.weekly.remaining, q.fiveHour.remaining) <= 0.1 ? 60000 : 120000;
}

export function quotaView(q: AgySnapshot | null, r: AgyReserve, now = Date.now()): View {
  if (!q || now - Date.parse(q.observedAt) > 300000) return { state: 'unknown' };
  const windows = ['weekly', 'fiveHour'] as const;
  if (windows.some((k) => Date.parse(q[k].resetsAt) <= now)) return { state: 'unknown' };
  const blocked = windows.filter((k) => q[k].remaining <= r[k]);
  if (blocked.length) {
    // Both windows must recover before this project can run again.
    const last = blocked.reduce((a, b) =>
      Date.parse(q[a].resetsAt) > Date.parse(q[b].resetsAt) ? a : b,
    );
    return {
      state: blocked.some((k) => q[k].remaining === 0) ? 'exhausted' : 'reserved',
      resetsAt: q[last].resetsAt,
    };
  }
  return {
    state: windows.some((k) => q[k].remaining - r[k] <= 0.05 + Number.EPSILON) ? 'low' : 'ready',
  };
}
