import type { Role } from './roles';

export type View =
  | 'projects'
  | 'today'
  | 'overview'
  | 'training'
  | 'leads'
  | 'campaigns'
  | 'signals'
  | 'review'
  | 'funnels'
  | 'activity'
  | 'settings'
  | 'inbox'
  | 'mailbox'
  | 'calls'
  | 'sales';

export type NavGroupId = 'prospecting' | 'outreach' | 'knowledge';

export type ProjectChildView = Exclude<View, 'projects' | 'settings' | 'overview' | 'today'>;

export interface NavChildItem {
  id: ProjectChildView;
  label: string;
  adminOnly?: boolean;
  roles?: readonly Role[];
  badge?: 'review' | 'signals-new' | 'sales-new';
}

export interface NavGroup {
  id: NavGroupId;
  label: string;
  items: NavChildItem[];
}

export const projectNavGroups: readonly NavGroup[] = [
  {
    id: 'prospecting',
    label: 'Prospecting',
    items: [
      { id: 'leads', label: 'Lead research' },
      { id: 'campaigns', label: 'Campaigns' },
      { id: 'review', label: 'Review queue', badge: 'review', roles: ['admin', 'researcher'] },
      { id: 'signals', label: 'Signals', badge: 'signals-new', roles: ['admin', 'researcher'] },
    ],
  },
  {
    id: 'outreach',
    label: 'Outreach',
    items: [
      { id: 'calls', label: 'Calls' },
      { id: 'sales', label: 'Sales leads', badge: 'sales-new', roles: ['admin', 'sales'] },
      { id: 'funnels', label: 'Email funnels', roles: ['admin', 'researcher'] },
      { id: 'inbox', label: 'Inbox', roles: ['admin', 'researcher'] },
      { id: 'mailbox', label: 'Mailbox', adminOnly: true, roles: ['admin'] },
    ],
  },
  {
    id: 'knowledge',
    label: 'Knowledge',
    items: [
      { id: 'training', label: 'Training library', roles: ['admin', 'researcher'] },
      { id: 'activity', label: 'Research history', roles: ['admin', 'researcher'] },
    ],
  },
];

export const defaultNavGroupState: Record<NavGroupId, boolean> = {
  prospecting: true,
  outreach: true,
  knowledge: true,
};

export function visibleNavGroups(role: Role): NavGroup[] {
  return projectNavGroups
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) => (!item.adminOnly || role === 'admin') && (!item.roles || item.roles.includes(role)),
      ),
    }))
    .filter((group) => group.items.length > 0);
}

export function isProjectViewVisible(view: View, role: Role): boolean {
  if (view === 'projects' || view === 'settings' || view === 'overview' || view === 'today') {
    return true;
  }
  return visibleNavGroups(role).some((group) => group.items.some((item) => item.id === view));
}

export function groupForView(view: View): NavGroupId | null {
  for (const group of projectNavGroups) {
    if (group.items.some((item) => item.id === view)) return group.id;
  }
  return null;
}

export function ensureGroupExpanded(
  expanded: Record<NavGroupId, boolean>,
  view: View,
): Record<NavGroupId, boolean> {
  const groupId = groupForView(view);
  if (!groupId || expanded[groupId]) return expanded;
  return { ...expanded, [groupId]: true };
}

export function filterProjects<T extends { name: string }>(
  projects: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...projects];
  return projects.filter((project) => project.name.toLowerCase().includes(needle));
}

export function nextMenuIndex(
  current: number,
  length: number,
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
): number {
  if (length <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowDown') {
    if (current < 0 || current >= length - 1) return 0;
    return current + 1;
  }
  if (current <= 0 || current >= length) return length - 1;
  return current - 1;
}

const projectScopedViews = new Set<View>([
  'today',
  'overview',
  'leads',
  'campaigns',
  'review',
  'signals',
  'calls',
  'sales',
  'funnels',
  'inbox',
  'mailbox',
  'training',
  'activity',
]);

export function switchProjectHash(
  nextProjectId: number,
  currentView: View,
  role: Role,
): string {
  const fallback = role === 'sales' ? 'leads' : 'overview';
  if (!projectScopedViews.has(currentView)) return `projects/${nextProjectId}/${fallback}`;
  if (!isProjectViewVisible(currentView, role)) return `projects/${nextProjectId}/${fallback}`;
  return `projects/${nextProjectId}/${currentView}`;
}

export function resolveSelectedProjectId(
  routeProjectId: number | null,
  storedProjectId: number | null,
  projects: ReadonlyArray<{ id: number }>,
): number | null {
  const validIds = new Set(projects.map((p) => p.id));
  if (routeProjectId !== null && validIds.has(routeProjectId)) return routeProjectId;
  if (storedProjectId !== null && validIds.has(storedProjectId)) return storedProjectId;
  return null;
}

export function selectedProjectStorageKey(userId: number): string {
  return `innovista_selected_project:${userId}`;
}
