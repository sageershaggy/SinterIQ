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
    if (response.status === 401 && !url.startsWith('/auth/'))
      window.dispatchEvent(new Event('innovista:session-expired'));
    throw new ApiError(data.error || 'The request failed. Please retry.', response.status);
  }
  if (method !== 'GET' && method !== 'HEAD' && typeof window !== 'undefined') {
    const project = /^\/projects\/(\d+)\/(?!assistant\/)/.exec(url);
    if (project)
      window.dispatchEvent(new CustomEvent('imt-project-change', { detail: Number(project[1]) }));
  }
  return data as T;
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
      ? 'Needs research'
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
