/**
 * The last answer of a list, shown at once on the way back while a fresh one loads.
 * It lives in this tab's memory only and is forgotten on sign-out or a change of View as,
 * so nobody sees what another person was allowed to see. Never decide or save from it.
 */
const kept = new Map<string, { at: number; value: unknown }>();
const keepMs = 10 * 60_000;
const keepCount = 30;

export function lastSeen<T>(key: string): T | undefined {
  const entry = kept.get(key);
  if (!entry) return;
  if (Date.now() - entry.at < keepMs) return entry.value as T;
  kept.delete(key);
}

export function rememberSeen(key: string, value: unknown) {
  kept.delete(key);
  kept.set(key, { at: Date.now(), value });
  if (kept.size > keepCount) kept.delete(kept.keys().next().value!);
}

export function forgetSeen() {
  kept.clear();
}
