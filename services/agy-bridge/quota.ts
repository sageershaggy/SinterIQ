export type Reserve = { weekly: number; fiveHour: number };
type Bucket = { remaining: number; resetsAt: string };
export type Snapshot = { weekly: Bucket; fiveHour: Bucket; observedAt: string };

export function reserveFor(request: unknown, floor: number): Reserve {
  if (request === undefined) request = { weekly: 0.2, fiveHour: 0.15 };
  function threshold(value: unknown) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 0.9)
      throw Error('Invalid reserve');
    return Math.max(value, floor);
  }
  const r = request as Reserve;
  return { weekly: threshold(r.weekly), fiveHour: threshold(r.fiveHour) };
}

export function parseUsage(json: unknown, now = Date.now()): Snapshot | null {
  const groups = (json as { command?: { data?: { groups?: unknown } } } | null)?.command?.data
    ?.groups;
  if (!Array.isArray(groups)) return null;
  const windows = new Map<string, Bucket>();
  for (const group of groups) {
    if (!Array.isArray(group?.buckets)) continue;
    for (const b of group.buckets) {
      if (b?.id !== 'gemini-weekly' && b?.id !== 'gemini-5h') continue;
      const { remaining_fraction: remaining, reset_time: resetsAt } = b;
      if (
        !Number.isFinite(remaining) ||
        remaining < 0 ||
        remaining > 1 ||
        typeof resetsAt !== 'string' ||
        resetsAt.length > 64 ||
        !Number.isFinite(Date.parse(resetsAt))
      )
        return null;
      windows.set(b.id, { remaining, resetsAt });
    }
  }
  const weekly = windows.get('gemini-weekly'),
    fiveHour = windows.get('gemini-5h');
  if (!weekly || !fiveHour) return null;
  return { weekly, fiveHour, observedAt: new Date(now).toISOString() };
}

export function refusal(q: Snapshot, r: Reserve) {
  if (!q.weekly.remaining || !q.fiveHour.remaining) return 'quota_exhausted';
  if (q.weekly.remaining <= r.weekly || q.fiveHour.remaining <= r.fiveHour) return 'quota_reserved';
}

/** Old, or read before a limit that has renewed since. */
export function stale(q: Snapshot) {
  const now = Date.now(), seen = Date.parse(q.observedAt);
  const renewed = [q.weekly, q.fiveHour].some((b) => Date.parse(b.resetsAt) <= now && Date.parse(b.resetsAt) > seen);
  return renewed || now - seen > 60_000;
}

function margin(q: Snapshot, r: Reserve) {
  return Math.min(q.weekly.remaining - r.weekly, q.fiveHour.remaining - r.fiveHour);
}

export function nearReserve(q: Snapshot, r: Reserve) {
  return margin(q, r) <= 0.05 + Number.EPSILON;
}

/**
 * How many jobs may run at once this close to the reserve. One job uses well under a tenth of a percent,
 * so ten cannot pass it. In the last two percent they go one at a time.
 */
export function jobsNear(q: Snapshot, r: Reserve) {
  const now = Date.now();
  // A limit that has renewed since the reading holds nobody back. The other one still counts.
  const left = Math.min(
    ...(['weekly', 'fiveHour'] as const).map((key) =>
      Date.parse(q[key].resetsAt) <= now ? Infinity : q[key].remaining - r[key],
    ),
  );
  return left > 0.05 + Number.EPSILON ? Infinity : left > 0.02 + Number.EPSILON ? 10 : 1;
}

export function needsRefresh(q: Snapshot, r: Reserve) {
  return stale(q) || nearReserve(q, r);
}

export function fallbackAllowed(q: Snapshot, r: Reserve) {
  return Date.now() - Date.parse(q.observedAt) <= 300_000 && margin(q, r) >= 0.05 - Number.EPSILON;
}
