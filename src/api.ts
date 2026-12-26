import { providerBusyMessage } from '../shared/provider-busy';
import type { ThemeId } from '../shared/appearance';
import type { GuideMode } from '../shared/guides';
import type { User } from '../shared/types';
import { forgetSeen, forgetSeenScope } from './lastSeen';
import {
  isViewAsAllowedWrite,
  VIEW_AS_READ_ONLY_ERROR,
  type ViewAsTarget,
} from '../shared/view-as';
let csrfToken = '';
let viewAsActive = false;
export interface Session {
  user: User | null;
  workspace_theme?: ThemeId;
  guide_mode?: GuideMode;
  csrf_token: string;
  setup_required: boolean;
  view_as?: ViewAsTarget | null;
}
let seenBy = '';
export function setSession(session: Session) {
  const viewer = [session.user?.id, session.user?.role, session.view_as?.id].join(':');
  if (viewer !== seenBy) forgetSeen();
  seenBy = viewer;
  csrfToken = session.csrf_token;
  viewAsActive = Boolean(session.view_as);
}
export function setApiViewAs(active: boolean) {
  // View as can also go straight from one person to another.
  forgetSeen();
  viewAsActive = active;
}
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
// Only a refusal clears what was seen, also in the mounted view. A lost connection, a busy
// server or a rejected action leaves the read-only preview in place.
export function discardSeenOnError(scope: string, error: unknown) {
  if (!(error instanceof ApiError) || ![401, 403, 404].includes(error.status)) return false;
  forgetSeenScope(scope);
  return true;
}

export class StreamError extends Error {
  constructor(
    message: string,
    readonly code: 'malformed' | 'incomplete' | 'network' | 'unreadable' | 'http',
    readonly status?: number,
  ) {
    super(message);
  }
}
export interface StreamEvent {
  event: string;
  data: unknown;
}
export const ASSISTANT_STREAM_EVENTS: ReadonlySet<string> = new Set([
  'ack',
  'thinking',
  'step',
  'delta',
  'delta_reset',
  'final',
  'error',
  'cancelled',
]);
export const TERMINAL_STREAM_EVENTS: ReadonlySet<string> = new Set([
  'final',
  'error',
  'cancelled',
]);
const OPTIONAL_DATA_EVENTS: ReadonlySet<string> = new Set(['ack', 'delta_reset', 'cancelled']);

export interface SseParser {
  feed: (chunk: string) => void;
  end: () => void;
  readonly hasTerminal: boolean;
}

export function createSseParser(
  onEvent: (event: StreamEvent) => void,
  options: {
    knownEvents?: ReadonlySet<string>;
    terminalEvents?: ReadonlySet<string>;
  } = {},
): SseParser {
  const known = options.knownEvents ?? ASSISTANT_STREAM_EVENTS;
  const terminalSet = options.terminalEvents ?? TERMINAL_STREAM_EVENTS;
  let buffer = '';
  let eventName: string | null = null;
  let dataLines: string[] = [];
  let hasField = false;
  let sawTerminal = false;

  function flushFrame() {
    if (!hasField) return;
    const name = eventName;
    const hadData = dataLines.length > 0;
    const raw = dataLines.join('\n');
    eventName = null;
    dataLines = [];
    hasField = false;
    if (sawTerminal) return;
    if (!name) throw new StreamError('The server returned a malformed stream frame.', 'malformed');
    if (!known.has(name)) return;
    let parsed: unknown = {};
    if (hadData) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new StreamError('The server returned a malformed stream frame.', 'malformed');
      }
    } else if (!OPTIONAL_DATA_EVENTS.has(name)) {
      throw new StreamError('The server returned a malformed stream frame.', 'malformed');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new StreamError('The server returned a malformed stream frame.', 'malformed');
    }
    const record = parsed as Record<string, unknown>;
    if (name === 'step' && (typeof record.tool !== 'string' || typeof record.state !== 'string')) {
      throw new StreamError('The server returned a malformed stream frame.', 'malformed');
    }
    if (name === 'delta' && typeof record.text !== 'string') {
      throw new StreamError('The server returned a malformed stream frame.', 'malformed');
    }
    if (name === 'thinking' && record.pass !== undefined && typeof record.pass !== 'number') {
      throw new StreamError('The server returned a malformed stream frame.', 'malformed');
    }
    if (terminalSet.has(name)) sawTerminal = true;
    onEvent({ event: name, data: parsed });
  }

  function processLine(rawLine: string) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      flushFrame();
      return;
    }
    if (line.startsWith(':')) return;
    const sep = line.indexOf(':');
    if (sep === -1)
      throw new StreamError('The server returned a malformed stream frame.', 'malformed');
    const field = line.slice(0, sep);
    const rest = line.slice(sep + 1);
    const value = rest.startsWith(' ') ? rest.slice(1) : rest;
    hasField = true;
    if (field === 'event') eventName = value;
    else if (field === 'data') dataLines.push(value);
    else if (field !== 'id' && field !== 'retry') {
      throw new StreamError('The server returned a malformed stream frame.', 'malformed');
    }
  }

  return {
    feed(chunk: string) {
      if (!chunk) return;
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        processLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    },
    end() {
      if (!sawTerminal) {
        throw new StreamError('Connection ended before the answer finished.', 'incomplete');
      }
    },
    get hasTerminal() {
      return sawTerminal;
    },
  };
}

export type StreamPostResult<T> =
  | { streamed: false; data: T }
  | { streamed: true; terminal: 'final'; data: T }
  | { streamed: true; terminal: 'cancelled'; error?: string };

export const RESTARTING_MESSAGE = 'IMT is restarting. Please wait a moment and try again.';
export const AMBIGUOUS_WRITE_MESSAGE =
  'IMT cannot tell whether this was saved or sent. Please check before trying again.';
export const OFFLINE_WRITE_MESSAGE =
  'You are offline. Nothing was sent. Connect and try again.';

export interface ActiveRequest {
  current: AbortController | null;
}

export function startRequest(slot: ActiveRequest): AbortController {
  slot.current?.abort();
  const controller = new AbortController();
  slot.current = controller;
  return controller;
}

export function endRequest(slot: ActiveRequest, controller: AbortController): boolean {
  if (slot.current !== controller) return false;
  slot.current = null;
  return true;
}

export function cancelRequest(slot: ActiveRequest): void {
  slot.current?.abort();
  slot.current = null;
}

const GET_RETRY_BASE_MS = [1000, 3000, 8000] as const;
const GATEWAY_STATUSES = new Set([502, 503, 504]);

export interface UnsafeGetRoute {
  readonly route: string;
  readonly pattern: RegExp;
  readonly when?: (search: URLSearchParams) => boolean;
}

/**
 * GET routes that change state on the server (OAuth callback state consumption, export download
 * tracking/expiry discard, audit events recorded on read, Manager NBA company/Sales-lead view
 * tracking, and public email open/click tracking). Listed in one place so GET retries skip them.
 */
export const UNSAFE_GET_ROUTES: readonly UnsafeGetRoute[] = [
  {
    route: '/integrations/upwork/callback',
    pattern: /^\/integrations\/upwork\/callback$/,
  },
  {
    route: '/workspace/exports/:id/download',
    pattern: /^\/workspace\/exports\/[^/]+\/download$/,
  },
  {
    route: '/lead-library/settings',
    pattern: /^\/lead-library\/settings$/,
  },
  {
    route: '/admin/request-history/:projectId/:traceId/operations',
    pattern: /^\/admin\/request-history\/[^/]+\/[^/]+\/operations$/,
  },
  {
    route: '/projects/:projectId/nba',
    pattern: /^\/projects\/[^/]+\/nba$/,
    when: (search) => search.get('type') !== 'page',
  },
  {
    route: '/e/o/:file',
    pattern: /^\/e\/o\/[^/]+$/,
  },
  {
    route: '/e/c/:token',
    pattern: /^\/e\/c\/[^/]+$/,
  },
];

export function isSafeGetUrl(rawUrl: string): boolean {
  const qIndex = rawUrl.indexOf('?');
  const rawPath = (qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex)).replace(/\/+$/, '') || '/';
  const pathname = rawPath.startsWith('/api/') ? rawPath.slice(4) : rawPath;
  const search = new URLSearchParams(qIndex === -1 ? '' : rawUrl.slice(qIndex + 1));
  return !UNSAFE_GET_ROUTES.some(
    (entry) => entry.pattern.test(pathname) && (!entry.when || entry.when(search)),
  );
}

function retryDelayMs(step: number): number {
  const base = GET_RETRY_BASE_MS[step];
  return Math.round(base * (0.85 + Math.random() * 0.3));
}

function makeAbortError(signal?: AbortSignal | null): unknown {
  if (signal?.reason !== undefined) return signal.reason;
  return new DOMException('The operation was aborted.', 'AbortError');
}

function isAbortError(error: unknown, signal?: AbortSignal | null): boolean {
  return Boolean(signal?.aborted) || (error as { name?: string })?.name === 'AbortError';
}

function waitForRetry(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.reject(makeAbortError(signal));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function readBody(
  response: Response,
  signal?: AbortSignal | null,
): Promise<{
  hasJson: boolean;
  isEmpty: boolean;
  isHtml: boolean;
  parsed: unknown;
  record: Record<string, unknown>;
  serverError: string;
}> {
  const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
  const headerHtml = contentType.includes('text/html');
  if (typeof response.text === 'function') {
    let raw = '';
    try {
      raw = await response.text();
    } catch (err) {
      if (isAbortError(err, signal)) throw err;
      return {
        hasJson: false,
        isEmpty: false,
        isHtml: headerHtml,
        parsed: null,
        record: {},
        serverError: '',
      };
    }
    const trimmed = raw.trim();
    const bodyHtml = /^<!doctype\s+html\b|^<html\b/i.test(trimmed);
    const isHtml = headerHtml || bodyHtml;
    if (!trimmed) {
      return {
        hasJson: false,
        isEmpty: true,
        isHtml,
        parsed: undefined,
        record: {},
        serverError: '',
      };
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const record =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      const serverError = typeof record.error === 'string' ? record.error : '';
      return { hasJson: true, isEmpty: false, isHtml: false, parsed, record, serverError };
    } catch {
      return {
        hasJson: false,
        isEmpty: false,
        isHtml,
        parsed: null,
        record: {},
        serverError: '',
      };
    }
  }
  try {
    const parsed: unknown = await response.json();
    const record =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    const serverError = typeof record.error === 'string' ? record.error : '';
    return { hasJson: true, isEmpty: false, isHtml: false, parsed, record, serverError };
  } catch (err) {
    if (isAbortError(err, signal)) throw err;
    return {
      hasJson: false,
      isEmpty: false,
      isHtml: headerHtml,
      parsed: null,
      record: {},
      serverError: '',
    };
  }
}

function notifySessionExpired(url: string) {
  forgetSeen();
  if (!url.startsWith('/auth/') && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('innovista:session-expired'));
  }
}

export interface ApiOptions extends RequestInit {
  retry?: boolean;
}

export async function api<T>(url: string, options: ApiOptions = {}): Promise<T> {
  const { retry, ...fetchOptions } = options;
  const method = (fetchOptions.method || 'GET').toUpperCase();
  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (viewAsActive && isWrite && !isViewAsAllowedWrite(method, url)) {
    throw new ApiError(VIEW_AS_READ_ONLY_ERROR, 403);
  }
  const headers = new Headers(fetchOptions.headers);
  headers.set('X-Requested-With', 'Innovista');
  if (fetchOptions.body && !(fetchOptions.body instanceof FormData))
    headers.set('Content-Type', 'application/json');
  if (csrfToken) headers.set('X-CSRF-Token', csrfToken);

  const maxRetries =
    retry !== false && method === 'GET' && isSafeGetUrl(url) ? GET_RETRY_BASE_MS.length : 0;

  for (let attempt = 0; ; attempt++) {
    if (fetchOptions.signal?.aborted) throw makeAbortError(fetchOptions.signal);
    // Read before sending: a connection lost on the way may still have delivered the request.
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    let response: Response;
    try {
      response = await fetch('/api' + url, {
        ...fetchOptions,
        headers,
        credentials: 'same-origin',
      });
    } catch (error) {
      if (isAbortError(error, fetchOptions.signal)) throw error;
      if (attempt < maxRetries) {
        await waitForRetry(retryDelayMs(attempt), fetchOptions.signal);
        continue;
      }
      if (isWrite) {
        throw new ApiError(offline ? OFFLINE_WRITE_MESSAGE : AMBIGUOUS_WRITE_MESSAGE, 503);
      }
      if (method === 'GET' && retry !== false) {
        throw new ApiError(RESTARTING_MESSAGE, 503);
      }
      throw error;
    }

    if (fetchOptions.signal?.aborted) throw makeAbortError(fetchOptions.signal);
    const body = await readBody(response, fetchOptions.signal);
    if (fetchOptions.signal?.aborted) throw makeAbortError(fetchOptions.signal);
    const isGateway = GATEWAY_STATUSES.has(response.status);
    const isRealImtJsonError = body.hasJson && Boolean(body.serverError);

    if (!response.ok) {
      if (response.status === 401) notifySessionExpired(url);
      if (isGateway && !isRealImtJsonError) {
        if (attempt < maxRetries) {
          await waitForRetry(retryDelayMs(attempt), fetchOptions.signal);
          continue;
        }
        if (!isWrite) {
          throw new ApiError(body.serverError || RESTARTING_MESSAGE, response.status);
        }
        throw new ApiError(AMBIGUOUS_WRITE_MESSAGE, response.status);
      }
      if (isWrite && body.isHtml && response.status >= 500) {
        throw new ApiError(AMBIGUOUS_WRITE_MESSAGE, response.status);
      }
      if (response.status === 429 && typeof body.record.provider_reset_at === 'number')
        throw new ApiError(providerBusyMessage(body.record.provider_reset_at), response.status);
      const fallback = body.hasJson
        ? 'The request failed. Please retry.'
        : 'The server returned an unreadable response.';
      throw new ApiError(body.serverError || fallback, response.status);
    }

    if (method === 'GET' && !body.hasJson && response.status !== 204) {
      if (attempt < maxRetries) {
        await waitForRetry(retryDelayMs(attempt), fetchOptions.signal);
        continue;
      }
      throw new ApiError(
        body.isHtml ? RESTARTING_MESSAGE : 'The server returned an unreadable response.',
        response.status,
      );
    }
    // An empty answer does not prove that anything was saved or sent.
    if (isWrite && !body.hasJson && response.status !== 204) {
      throw new ApiError(AMBIGUOUS_WRITE_MESSAGE, response.status);
    }
    if (method !== 'GET' && method !== 'HEAD' && typeof window !== 'undefined') {
      const project = /^\/projects\/(\d+)\/(?!assistant\/)/.exec(url);
      if (project)
        window.dispatchEvent(new CustomEvent('imt-project-change', { detail: Number(project[1]) }));
    }
    if (!body.hasJson) {
      return (
        response.status === 204
          ? undefined
          : { error: 'The server returned an unreadable response.' }
      ) as T;
    }
    return body.parsed as T;
  }
}

export async function streamPost<T>(
  url: string,
  body: unknown,
  {
    signal,
    onEvent,
  }: {
    signal?: AbortSignal;
    onEvent: (event: StreamEvent) => void;
  },
): Promise<StreamPostResult<T>> {
  if (viewAsActive && !isViewAsAllowedWrite('POST', url)) {
    throw new ApiError(VIEW_AS_READ_ONLY_ERROR, 403);
  }
  const headers = new Headers({
    'X-Requested-With': 'Innovista',
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  });
  if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
  const response = await fetch('/api' + url, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers,
    credentials: 'same-origin',
    signal,
  });
  if (!response.ok) {
    let parsed: unknown;
    let isJsonObject = false;
    try {
      parsed = await response.json();
      isJsonObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
    } catch {
      isJsonObject = false;
    }
    const serverMessage =
      isJsonObject && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : '';
    if (response.status >= 400 && response.status < 500 && isJsonObject) {
      if (response.status === 401) notifySessionExpired(url);
      throw new ApiError(serverMessage || 'The request failed. Please retry.', response.status);
    }
    throw new StreamError(
      serverMessage || 'The server returned an unreadable response.',
      response.status >= 500 ? 'http' : 'unreadable',
      response.status,
    );
  }
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('text/event-stream')) {
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new StreamError(
        'The server returned an unreadable response.',
        'unreadable',
        response.status,
      );
    }
    return { streamed: false, data: data as T };
  }
  type TerminalOutcome =
    | { kind: 'final'; data: T }
    | { kind: 'cancelled'; error?: string }
    | { kind: 'error'; status: number; message: string };
  const state: { terminal: TerminalOutcome | null } = { terminal: null };
  const parser = createSseParser((event) => {
    onEvent(event);
    if (event.event === 'final') {
      state.terminal = { kind: 'final', data: event.data as T };
    } else if (event.event === 'cancelled') {
      const data = event.data as { error?: unknown };
      state.terminal = {
        kind: 'cancelled',
        error: typeof data.error === 'string' ? data.error : undefined,
      };
    } else if (event.event === 'error') {
      const data = event.data as { status?: unknown; error?: unknown };
      const status = typeof data.status === 'number' ? data.status : 500;
      const message =
        typeof data.error === 'string' && data.error
          ? data.error
          : 'The request failed. Please retry.';
      if (status === 401) notifySessionExpired(url);
      state.terminal = { kind: 'error', status, message };
    }
  });
  if (!response.body) {
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new StreamError('Connection lost while waiting for an answer.', 'network');
    }
    parser.feed(text);
    parser.end();
  } else {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          const tail = decoder.decode();
          if (tail) parser.feed(tail);
          parser.end();
          break;
        }
        parser.feed(decoder.decode(value, { stream: true }));
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      if (parser.hasTerminal) {
        // Terminal event already received before connection closed.
      } else if (error instanceof StreamError || error instanceof ApiError) {
        throw error;
      } else {
        throw new StreamError('Connection lost while waiting for an answer.', 'network');
      }
    } finally {
      reader.releaseLock();
    }
  }
  const done = state.terminal;
  if (!done) {
    throw new StreamError('Connection ended before the answer finished.', 'incomplete');
  }
  if (done.kind === 'error') throw new ApiError(done.message, done.status);
  if (done.kind === 'cancelled') return { streamed: true, terminal: 'cancelled', error: done.error };
  return { streamed: true, terminal: 'final', data: done.data };
}
export const json = (body: unknown) => JSON.stringify(body);
export const date = (value: string) =>
  new Date(value).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
export const label = (value: string) =>
  value === 'NOT_A_TARGET'
    ? 'Not a fit'
    : value === 'NEEDS_REVIEW'
      ? 'Review with client'
      : value
          .toLowerCase()
          .replace(/_/g, ' ')
          .replace(/^./, (c) => c.toUpperCase());
export const safeHref = (value: string) => {
  try {
    const u = new URL(value);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password
      ? u.href
      : undefined;
  } catch {
    return undefined;
  }
};
