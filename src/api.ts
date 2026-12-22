import { providerBusyMessage } from '../shared/provider-busy';
import type { ThemeId } from '../shared/appearance';
import type { GuideMode } from '../shared/guides';
import type { User } from '../shared/types';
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
export function setSession(session: Session) {
  csrfToken = session.csrf_token;
  viewAsActive = Boolean(session.view_as);
}
export function setApiViewAs(active: boolean) {
  viewAsActive = active;
}
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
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

function notifySessionExpired(url: string) {
  if (!url.startsWith('/auth/') && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('innovista:session-expired'));
  }
}

export async function api<T>(url: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  if (
    viewAsActive &&
    !['GET', 'HEAD', 'OPTIONS'].includes(method) &&
    !isViewAsAllowedWrite(method, url)
  ) {
    throw new ApiError(VIEW_AS_READ_ONLY_ERROR, 403);
  }
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'Innovista');
  if (options.body && !(options.body instanceof FormData))
    headers.set('Content-Type', 'application/json');
  if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
  const response = await fetch('/api' + url, {
    ...options,
    headers,
    credentials: 'same-origin',
  });
  const data = await response
    .json()
    .catch(() => ({ error: 'The server returned an unreadable response.' }));
  if (!response.ok) {
    if (response.status === 401) notifySessionExpired(url);
    if (response.status === 429 && typeof data.provider_reset_at === 'number')
      throw new ApiError(providerBusyMessage(data.provider_reset_at), response.status);
    throw new ApiError(data.error || 'The request failed. Please retry.', response.status);
  }
  if (method !== 'GET' && method !== 'HEAD' && typeof window !== 'undefined') {
    const project = /^\/projects\/(\d+)\/(?!assistant\/)/.exec(url);
    if (project)
      window.dispatchEvent(new CustomEvent('imt-project-change', { detail: Number(project[1]) }));
  }
  return data as T;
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
