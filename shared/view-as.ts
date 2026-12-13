import { roleLabels, type Role } from './roles';

/** Server 403 and client pre-flight refusal message while View as is active. */
export const VIEW_AS_READ_ONLY_ERROR = 'Read-only while viewing as someone else.';

/** Tooltip shown on disabled write buttons while viewing as someone else. */
export const VIEW_AS_READ_ONLY_TIP = 'Read-only while viewing as someone else';

/** Active View as target returned by `/api/auth/me` and `POST /api/admin/view-as`. */
export interface ViewAsTarget {
  id: number;
  name: string;
  role: Role;
  project_ids: number[];
}

/** Label used in `audit_events` detail lines: `Shahmin (BDA)`. */
export function viewAsAuditLabel(target: { name: string; role: Role }): string {
  return `${target.name} (${roleLabels[target.role]})`;
}

/** Top banner copy while viewing as another person. */
export function viewAsBarText(target: { name: string; role: Role }): string {
  return `Viewing as ${target.name}, ${roleLabels[target.role]}. Read-only.`;
}

/** Toast copy when starting or switching View as. */
export function viewAsStartToast(target: { name: string; role: Role }): string {
  return `You see IMT as ${target.name}, ${roleLabels[target.role]}`;
}

/** Toast copy when returning to the Manager's own view. */
export function viewAsEndToast(user: { name: string; role: Role }): string {
  return `Back to your view (${user.name}, ${roleLabels[user.role]})`;
}

/**
 * The only non-GET `/api` paths permitted while the Manager's session is in View as mode:
 * signing out, ending View as, and switching View as directly to another person.
 */
export function isViewAsAllowedWrite(method: string, path: string): boolean {
  const m = method.toUpperCase();
  const cleanPath = path.split('?')[0].replace(/\/+$/, '');
  if (m === 'POST' && cleanPath === '/auth/logout') return true;
  if ((m === 'DELETE' || m === 'POST') && cleanPath === '/admin/view-as') return true;
  return false;
}
