export const addKinds = ['agy', 'codex', 'claude'] as const;
export type AddKind = (typeof addKinds)[number];
export const kindName = { agy: 'agy', codex: 'Codex', claude: 'Claude' };

/** A sign-in started from the page. Codex also shows a short code to type at OpenAI. */
export interface SignIn {
  url: string;
  attempt: string;
  user_code?: string;
}

export interface View {
  all_paused: boolean;
  waiting: number;
  /** Why a worker of this kind cannot be added now. Empty: it can. */
  add: Record<AddKind, string>;
  workers: Worker[];
  /** Workers for daily work when agy can't answer, first choice first. Empty: agy only. */
  fallbacks: { revision: number; workers: string[] };
}

export interface UsageWindow {
  /** Percent used, 0 to 100. */
  used: number;
  resetsAt: string;
  observedAt: string;
}
/** Null: the worker does not report this limit, or has not yet. */
export interface WorkerUsage {
  fiveHour: UsageWindow | null;
  weekly: UsageWindow | null;
}

export interface Worker {
  key: string;
  /** Changes when a worker is deleted and its number is used again. */
  id: string;
  name: string;
  usual_name: string;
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
  usage: WorkerUsage;
  /** Percent of the weekly limit used in an hour. Null: not known yet. */
  weekly_pace: number | null;
  /** Percent of the week each project leaves to other tools on this account. Empty: none. */
  weekly_reserved: Record<number, number>;
}

/** agy is the main worker, and the owner's computer only joins bulk imports. */
export const canFallBack = (worker: Pick<Worker, 'key' | 'kind'>) =>
  worker.key !== 'agy' && worker.kind !== 'computer';
export const addKind = (worker: Pick<Worker, 'kind'>): AddKind =>
  worker.kind === 'agy' || worker.kind === 'codex' ? worker.kind : 'claude';

/** Why IMT skips this fallback worker now. Null when it can take work. */
export function skipReason(worker: Worker | undefined, allPaused: boolean) {
  if (!worker || worker.state === 'removing') return 'No longer on this server';
  if (allPaused || worker.paused) return 'Paused';
  switch (worker.state) {
    case 'signed_out':
      return 'Signed out';
    case 'limited':
      return 'At its limit';
    case 'offline':
      return 'Offline';
    default:
      return null;
  }
}
/** Swaps a row with the one before (-1) or after it (1). */
export function moveFallback(list: string[], index: number, by: -1 | 1) {
  const next = [...list];
  if (next[index] === undefined || next[index + by] === undefined) return next;
  [next[index], next[index + by]] = [next[index + by], next[index]];
  return next;
}

function duration(ms: number) {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return (
    days
      ? [days + ' d', hours && hours + ' h']
      : [hours && hours + ' h', minutes % 60 && (minutes % 60) + ' min']
  )
    .filter(Boolean)
    .join(' ');
}

function clock(time: number, now: number, locale?: string) {
  const at = new Date(time);
  const hour = at.toLocaleTimeString(locale, {
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h12',
  });
  if (at.toDateString() === new Date(now).toDateString()) return hour + ' today';
  const day = at.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });
  return day + ', ' + hour;
}

/** One line for each limit the worker reports. `used` is null once that window has renewed. */
export function usageLines(usage: WorkerUsage, now: number, locale?: string) {
  return (['fiveHour', 'weekly'] as const).flatMap((key) => {
    const window = usage[key];
    if (!window) return [];
    const resets = Date.parse(window.resetsAt);
    const age = now - Date.parse(window.observedAt);
    const renewed = resets <= now;
    return [
      {
        name: key === 'fiveHour' ? '5-hour limit' : 'Weekly limit',
        used: renewed ? null : Math.round(window.used),
        note:
          (renewed
            ? 'Renewed, waiting for the next reading'
            : 'Renews in ' + duration(resets - now) + ', ' + clock(resets, now, locale)) +
          (age > 5 * 60_000 ? ' · Last reading ' + duration(age) + ' ago' : ''),
      },
    ];
  });
}

export function changedLimit(value: string, worker: Worker) {
  const limit = Number(value);
  return Number.isInteger(limit) && limit >= 1 && limit <= worker.max && limit !== worker.limit
    ? limit
    : null;
}

export const badWorkerName = (value: string) =>
  /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}\p{Cs}]/u.test(value) ||
  // Something must show: a lone zero-width space would leave the worker without a name.
  (!!value.trim() && !/[\p{L}\p{N}\p{P}\p{S}]/u.test(value));
export const cleanWorkerName = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ');
/** For the audit trail and wherever both help: "Claude 4 (Night shift)". */
export const bothNames = (worker: Pick<Worker, 'name' | 'usual_name'>) =>
  worker.usual_name + (worker.name === worker.usual_name ? '' : ' (' + worker.name + ')');
export function changedName(value: string, worker: Pick<Worker, 'name' | 'usual_name'>) {
  if (badWorkerName(value)) return null;
  const name = cleanWorkerName(value);
  if (name.length > 40) return null;
  const next = name === worker.usual_name ? '' : name;
  return (next || worker.usual_name) !== worker.name ? next : null;
}

/** The only pages a sign-in link may lead to. */
const signInHosts = {
  agy: ['accounts.google.com'],
  codex: ['auth.openai.com'],
  claude: ['claude.ai', 'claude.com', 'anthropic.com'],
};
export function signInLink(value: string, kind: AddKind = 'claude') {
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      signInHosts[kind].includes(url.hostname) &&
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
