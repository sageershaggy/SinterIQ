export interface View {
  all_paused: boolean;
  waiting: number;
  max_containers: 4;
  can_add: boolean;
  add_note: string;
  workers: Worker[];
}

export interface Worker {
  key: string;
  /** Changes when a worker is deleted and its number is used again. */
  id: string;
  name: string;
  kind: 'agy' | 'codex' | 'computer' | 'container';
  state:
    | 'working'
    | 'ready'
    | 'paused'
    | 'finishing'
    | 'signed_out'
    | 'limited'
    | 'offline'
    | 'removing';
  /** Paused by itself. While all workers are paused, only `state` says so. */
  paused: boolean;
  active: number;
  limit: number;
  max: number;
  done_today: number;
  failed_today: number;
  sign_in_ends: string | null;
  can_sign_in: boolean;
  can_delete: boolean;
}

export function changedLimit(value: string, worker: Worker) {
  const limit = Number(value);
  return Number.isInteger(limit) && limit >= 1 && limit <= worker.max && limit !== worker.limit
    ? limit
    : null;
}

export function signInLink(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      ['claude.ai', 'claude.com', 'anthropic.com'].includes(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password
    )
      return url.href;
  } catch {
    // A malformed link must never reach the browser.
  }
  return null;
}

export function signInWarning(ends: string, now = Date.now()) {
  const remaining = Date.parse(ends) - now;
  if (remaining <= 0) return 'Expired';
  if (remaining <= 7 * 86_400_000) return 'Ends soon';
  return null;
}
