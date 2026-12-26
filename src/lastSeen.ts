import type { Project } from '../shared/types';

export function projectScope(project: Pick<Project, 'id' | 'created_at'>, view: string) {
  return `project:${project.id}:${project.created_at}:${view}:`;
}

const channels = ['company_email', 'company_phone', 'contact_email', 'contact_phone', 'from_email', 'to_email'] as const;

// Only a fresh response can confirm that contact channels are still visible.
export function withoutChannels<T extends Partial<Record<typeof channels[number], string>>>(row: T): T {
  const copy = { ...row };
  for (const field of channels) {
    if (field in copy) copy[field] = '';
  }
  return copy;
}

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

export function forgetSeenScope(prefix: string) {
  for (const key of kept.keys()) {
    if (key.startsWith(prefix)) kept.delete(key);
  }
}

export function forgetProjectSeen(id: number) {
  forgetSeenScope(`project:${id}:`);
}

export function forgetSeen() {
  kept.clear();
}
