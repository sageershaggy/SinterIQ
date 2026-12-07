export type View =
  | 'projects'
  | 'overview'
  | 'training'
  | 'leads'
  | 'signals'
  | 'review'
  | 'funnels'
  | 'activity'
  | 'settings'
  | 'mailbox'
  | 'calls';

export type NavGroupId = 'prospecting' | 'outreach' | 'knowledge';

export type ProjectChildView = Exclude<View, 'projects' | 'settings' | 'overview'>;

export interface NavChildItem {
  id: ProjectChildView;
  label: string;
  adminOnly?: boolean;
  badge?: 'review' | 'signals-new';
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
      { id: 'review', label: 'Review queue', badge: 'review' },
      { id: 'signals', label: 'Signals', badge: 'signals-new' },
    ],
  },
  {
    id: 'outreach',
    label: 'Outreach',
    items: [
      { id: 'calls', label: 'Calls' },
      { id: 'funnels', label: 'Email funnels' },
      { id: 'mailbox', label: 'Mailbox', adminOnly: true },
    ],
  },
  {
    id: 'knowledge',
    label: 'Knowledge',
    items: [
      { id: 'training', label: 'Training library' },
      { id: 'activity', label: 'Research history' },
    ],
  },
];

export const defaultNavGroupState: Record<NavGroupId, boolean> = {
  prospecting: true,
  outreach: true,
  knowledge: true,
};

export function visibleNavGroups(role: 'admin' | 'researcher'): NavGroup[] {
  return projectNavGroups.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.adminOnly || role === 'admin'),
  }));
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
  'overview',
  'leads',
  'review',
  'signals',
  'calls',
  'funnels',
  'mailbox',
  'training',
  'activity',
]);

export function switchProjectHash(
  nextProjectId: number,
  currentView: View,
  role: 'admin' | 'researcher',
): string {
  if (!projectScopedViews.has(currentView)) return `projects/${nextProjectId}/overview`;
  if (currentView === 'mailbox' && role !== 'admin') return `projects/${nextProjectId}/overview`;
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
