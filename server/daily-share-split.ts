import { pickFewestOpen } from './assign-even';

export interface Sharer {
  id: number;
  name: string;
  /** Relative share: a percentage, or 1 each for an even split. Always above 0. */
  weight: number;
}
type Counts = ReadonlyMap<number, number>;

/**
 * Adds `n` companies to today's counts so the totals end as close to the split as possible.
 * From an empty day this is the largest-remainder result. `caps` limits each person's total.
 * Whole numbers only: comparing fractions would break ties by rounding error.
 */
function fill(people: readonly Sharer[], start: Counts, n: number, loads: Counts, caps?: Counts) {
  const counts = new Map(people.map((p) => [p.id, start.get(p.id) ?? 0]));
  const open = new Map(loads);
  const all = people.reduce((sum, p) => sum + p.weight, 0);
  const end = [...counts.values()].reduce((sum, count) => sum + count, n);
  const gap = (p: Sharer) => p.weight * end - counts.get(p.id)! * all;
  for (let i = 0; i < n; i++) {
    const free = people.filter((p) => !caps || counts.get(p.id)! < caps.get(p.id)!);
    const most = Math.max(...free.map(gap));
    const { id } = pickFewestOpen(free.filter((p) => gap(p) === most), open)!;
    counts.set(id, counts.get(id)! + 1);
    open.set(id, (open.get(id) ?? 0) + 1);
  }
  return counts;
}

/**
 * Who gets each of `n` companies, best company first. `today` is what everyone already received,
 * `remaining` how many the day may still hand out.
 */
export function splitDay(
  people: readonly Sharer[],
  today: Counts,
  n: number,
  remaining: number,
  loads: Counts,
): number[] {
  if (!people.length || n <= 0) return [];
  // Rounding a part of the day must never take a company the full day owes to someone else.
  const day = fill(people, today, Math.max(n, remaining), loads);
  const after = fill(people, today, n, loads, day);
  const due = new Map(people.map((p) => [p.id, after.get(p.id)! - (today.get(p.id) ?? 0)]));

  // Deal in proportion down the ranked list, so everyone gets a fair part of the best companies.
  const given = new Map(people.map((p) => [p.id, 0]));
  const open = new Map(loads);
  const all = people.reduce((sum, p) => sum + p.weight, 0);
  const total = people.reduce((sum, p) => sum + (today.get(p.id) ?? 0), n);
  const behind = (p: Sharer) =>
    p.weight * total - ((today.get(p.id) ?? 0) + given.get(p.id)!) * all;
  const owners: number[] = [];
  for (let place = 1; place <= n; place++) {
    const turn = (p: Sharer) => due.get(p.id)! * place - given.get(p.id)! * n;
    const free = people.filter((p) => given.get(p.id)! < due.get(p.id)!);
    const next = Math.max(...free.map(turn));
    const tied = free.filter((p) => turn(p) === next);
    const most = Math.max(...tied.map(behind));
    const { id } = pickFewestOpen(tied.filter((p) => behind(p) === most), open)!;
    given.set(id, given.get(id)! + 1);
    open.set(id, (open.get(id) ?? 0) + 1);
    owners.push(id);
  }
  return owners;
}
