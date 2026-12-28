export type Reserve = { weekly: number; fiveHour: number };
type Bucket = { remaining: number; resetsAt: string };
export type WindowSet = { weekly: Bucket; fiveHour?: Bucket; observedAt: string };
export type Snapshot = WindowSet & { fiveHour: Bucket };

export function usageFor(q: WindowSet | null) {
  if (!q) return null;
  const usage = (b?: Bucket) =>
    b ? { used: (1 - b.remaining) * 100, resetsAt: b.resetsAt, observedAt: q.observedAt } : null;
  return { weekly: usage(q.weekly), fiveHour: usage(q.fiveHour) };
}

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
  return geminiSnapshot(parseGroups(json, now).quota);
}

// A partial report is useful for weekly accounting, but Gemini admission has
// always required both windows. Claude can have only a weekly window.
export function geminiSnapshot(q: WindowSet | null): Snapshot | null {
  return q?.fiveHour ? { ...q, fiveHour: q.fiveHour } : null;
}

export function parseGroups(json: unknown, now = Date.now()) {
  const groups = (json as { command?: { data?: { groups?: unknown } } } | null)?.command?.data
    ?.groups;
  if (!Array.isArray(groups)) return { quota: null, claude: null };
  const windows = new Map<string, Bucket>();
  for (const group of groups) {
    if (!Array.isArray(group?.buckets)) continue;
    const label = [group.name, group.display_name, group.displayName, group.group_name, group.label, group.id]
      .filter((v) => typeof v === 'string')
      .join(' ');
    for (const b of group.buckets) {
      if (typeof b?.id !== 'string') continue;
      const id = b.id.toLowerCase().replaceAll('_', '-');
      const period = id.match(/(?:^|-)(weekly|5h)(?:-|$)/)?.[1];
      if (!period) continue;
      const family = /claude|gpt/i.test(id + ' ' + label)
        ? 'claude'
        : /gemini/i.test(id + ' ' + label)
          ? 'gemini'
          : null;
      if (!family) continue;
      const { remaining_fraction: remaining, reset_time: resetsAt } = b;
      if (
        !Number.isFinite(remaining) ||
        remaining < 0 ||
        remaining > 1 ||
        typeof resetsAt !== 'string' ||
        resetsAt.length > 64 ||
        !Number.isFinite(Date.parse(resetsAt))
      )
        continue;
      windows.set(family + '-' + period, { remaining, resetsAt });
    }
  }
  const weekly = windows.get('gemini-weekly'),
    fiveHour = windows.get('gemini-5h');
  const observedAt = new Date(now).toISOString();
  const claude = windows.get('claude-weekly');
  return {
    quota: weekly ? { weekly, fiveHour, observedAt } : null,
    claude: claude ? { weekly: claude, fiveHour: windows.get('claude-5h'), observedAt } : null,
  };
}

export function refusal(q: WindowSet, r: Reserve) {
  if (!q.weekly.remaining || q.fiveHour?.remaining === 0) return 'quota_exhausted';
  if (q.weekly.remaining <= r.weekly || (q.fiveHour?.remaining ?? 1) <= r.fiveHour)
    return 'quota_reserved';
}

/** Old, or read before a limit that has renewed since. */
export function stale(q: WindowSet) {
  const now = Date.now(),
    seen = Date.parse(q.observedAt);
  const renewed = [q.weekly, q.fiveHour].some(
    (b) => b && Date.parse(b.resetsAt) <= now && Date.parse(b.resetsAt) > seen,
  );
  return renewed || now - seen > 60_000;
}

function margin(q: WindowSet, r: Reserve) {
  return Math.min(q.weekly.remaining - r.weekly, (q.fiveHour?.remaining ?? 1) - r.fiveHour);
}

export function nearReserve(q: WindowSet, r: Reserve) {
  return margin(q, r) <= 0.05 + Number.EPSILON;
}

/**
 * How many jobs may run at once this close to the reserve. One job uses well under a tenth of a percent,
 * so ten cannot pass it. In the last two percent they go one at a time.
 */
export function jobsNear(q: WindowSet, r: Reserve) {
  const now = Date.now();
  // A limit that has renewed since the reading holds nobody back. The other one still counts.
  const left = Math.min(
    ...(['weekly', 'fiveHour'] as const).map((key) =>
      !q[key] || Date.parse(q[key].resetsAt) <= now ? Infinity : q[key].remaining - r[key],
    ),
  );
  return left > 0.05 + Number.EPSILON ? Infinity : left > 0.02 + Number.EPSILON ? 10 : 1;
}

export function needsRefresh(q: WindowSet, r: Reserve) {
  return stale(q) || nearReserve(q, r);
}

export function fallbackAllowed(q: WindowSet, r: Reserve) {
  return Date.now() - Date.parse(q.observedAt) <= 300_000 && margin(q, r) >= 0.05 - Number.EPSILON;
}
