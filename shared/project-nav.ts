import type { Role } from './roles';

export type View =
  | 'projects'
  | 'today'
  | 'overview'
  | 'training'
  | 'answers'
  | 'leads'
  | 'lead-library'
  | 'campaigns'
  | 'signals'
  | 'pipeline'
  | 'review'
  | 'funnels'
  | 'activity'
  | 'welcome'
  | 'settings'
  | 'inbox'
  | 'mailbox'
  | 'calls'
  | 'tasks'
  | 'sales'
  | 'inquiries'
  | 'duplicates'
  | 'assign-rules'
  | 'website-forms'
  | 'check-outcomes';

export type NavGroupId = 'workspace' | 'project' | 'more';

export type ProjectChildView = Exclude<View, 'projects' | 'settings' | 'welcome' | 'today'>;

export type NavBadge = 'inbox-waiting' | 'calls-due' | 'sales-new' | 'review';

export interface NavChildItem {
  id: View;
  label: string;
  adminOnly?: boolean;
  roles?: readonly Role[];
  badge?: NavBadge;
}

export interface NavGroup {
  id: NavGroupId;
  label: string;
  items: NavChildItem[];
}

export const pageTitles: Record<View, string> = {
  today: 'Today',
  projects: 'Projects',
  settings: 'Settings',
  welcome: 'Setup checklist',
  leads: 'Companies',
  'lead-library': 'Lead Library',
  campaigns: 'Campaigns',
  signals: 'Signals',
  pipeline: 'Pipeline',
  funnels: 'Sequences',
  inbox: 'Inbox',
  calls: 'Calls',
  tasks: 'My tasks',
  sales: 'Sales leads',
  training: 'Training',
  answers: 'Approved answers',
  overview: 'Overview',
  review: 'Review queue',
  mailbox: 'Mailbox',
  activity: 'Research log',
  inquiries: 'Inquiries',
  duplicates: 'Duplicates',
  'assign-rules': 'Assignment rules',
  'website-forms': 'Website forms',
  'check-outcomes': 'Do our checks find good customers?',
};

export function pageTitleFor(view: View): string {
  return `IMT — ${pageTitles[view]}`;
}

const workspaceNavItems: readonly NavChildItem[] = [
  { id: 'today', label: 'Today' },
  { id: 'projects', label: 'Projects' },
  { id: 'settings', label: 'Settings' },
];

const projectNavItemsByRole: Record<Role, readonly NavChildItem[]> = {
  admin: [
    { id: 'leads', label: 'Companies' },
    { id: 'lead-library', label: 'Lead Library', roles: ['admin', 'researcher'] },
    { id: 'campaigns', label: 'Campaigns' },
    { id: 'signals', label: 'Signals', roles: ['admin', 'researcher'] },
    { id: 'pipeline', label: 'Pipeline' },
    { id: 'tasks', label: 'My tasks' },
    { id: 'funnels', label: 'Sequences', roles: ['admin', 'researcher'] },
    { id: 'inbox', label: 'Inbox', badge: 'inbox-waiting', roles: ['admin', 'researcher'] },
    { id: 'calls', label: 'Calls', badge: 'calls-due' },
    { id: 'sales', label: 'Sales leads', badge: 'sales-new', roles: ['admin', 'sales'] },
    { id: 'training', label: 'Training', roles: ['admin', 'researcher'] },
  ],
  researcher: [
    { id: 'leads', label: 'Companies' },
    { id: 'lead-library', label: 'Lead Library', roles: ['admin', 'researcher'] },
    { id: 'campaigns', label: 'Campaigns' },
    { id: 'signals', label: 'Signals', roles: ['admin', 'researcher'] },
    { id: 'pipeline', label: 'Pipeline' },
    { id: 'tasks', label: 'My tasks' },
    { id: 'funnels', label: 'Sequences', roles: ['admin', 'researcher'] },
    { id: 'inbox', label: 'Inbox', badge: 'inbox-waiting', roles: ['admin', 'researcher'] },
    { id: 'calls', label: 'Calls', badge: 'calls-due' },
    { id: 'training', label: 'Training', roles: ['admin', 'researcher'] },
  ],
  sales: [
    { id: 'sales', label: 'Sales leads', badge: 'sales-new', roles: ['admin', 'sales'] },
    { id: 'calls', label: 'Calls', badge: 'calls-due' },
    { id: 'leads', label: 'Companies' },
    { id: 'pipeline', label: 'Pipeline' },
    { id: 'tasks', label: 'My tasks' },
  ],
};

const moreNavItemsByRole: Record<Role, readonly NavChildItem[]> = {
  admin: [
    { id: 'overview', label: 'Overview' },
    { id: 'review', label: 'Review queue', badge: 'review', roles: ['admin', 'researcher'] },
    { id: 'mailbox', label: 'Mailbox', adminOnly: true, roles: ['admin'] },
    { id: 'activity', label: 'Research log', roles: ['admin', 'researcher'] },
    { id: 'inquiries', label: 'Inquiries', roles: ['admin', 'researcher'] },
    { id: 'duplicates', label: 'Duplicates', roles: ['admin', 'researcher'] },
    { id: 'assign-rules', label: 'Assignment rules', adminOnly: true, roles: ['admin'] },
    { id: 'website-forms', label: 'Website forms', adminOnly: true, roles: ['admin'] },
    {
      id: 'check-outcomes',
      label: 'Do our checks find good customers?',
      adminOnly: true,
      roles: ['admin'],
    },
    { id: 'answers', label: 'Approved answers' },
  ],
  researcher: [
    { id: 'overview', label: 'Overview' },
    { id: 'review', label: 'Review queue', badge: 'review', roles: ['admin', 'researcher'] },
    { id: 'activity', label: 'Research log', roles: ['admin', 'researcher'] },
    { id: 'inquiries', label: 'Inquiries', roles: ['admin', 'researcher'] },
    { id: 'duplicates', label: 'Duplicates', roles: ['admin', 'researcher'] },
    { id: 'answers', label: 'Approved answers' },
  ],
  sales: [
    { id: 'overview', label: 'Overview' },
    { id: 'campaigns', label: 'Campaigns' },
    { id: 'answers', label: 'Approved answers' },
  ],
};

/** Full Manager navigation definition (immutable base reference). */
export const projectNavGroups: readonly NavGroup[] = [
  { id: 'workspace', label: 'Workspace', items: [...workspaceNavItems] },
  { id: 'project', label: 'Project', items: [...projectNavItemsByRole.admin] },
  { id: 'more', label: 'More', items: [...moreNavItemsByRole.admin] },
];

export const defaultNavGroupState: Record<NavGroupId, boolean> = {
  workspace: true,
  project: true,
  more: false,
};

function isAllowedForRole(item: NavChildItem, role: Role): boolean {
  return (!item.adminOnly || role === 'admin') && (!item.roles || item.roles.includes(role));
}

export function visibleNavGroups(role: Role): NavGroup[] {
  const groups: NavGroup[] = [
    {
      id: 'workspace',
      label: 'Workspace',
      items: workspaceNavItems.filter((item) => isAllowedForRole(item, role)).map((item) => ({ ...item })),
    },
    {
      id: 'project',
      label: 'Project',
      items: projectNavItemsByRole[role]
        .filter((item) => isAllowedForRole(item, role))
        .map((item) => ({ ...item })),
    },
    {
      id: 'more',
      label: 'More',
      items: moreNavItemsByRole[role]
        .filter((item) => isAllowedForRole(item, role))
        .map((item) => ({ ...item })),
    },
  ];
  return groups.filter((group) => group.items.length > 0);
}

export function firstProjectView(role: Role): View {
  return projectNavItemsByRole[role][0]?.id ?? 'leads';
}

export function isProjectViewVisible(view: View, role: Role): boolean {
  return visibleNavGroups(role).some((group) => group.items.some((item) => item.id === view));
}

export function groupForView(view: View, role: Role = 'admin'): NavGroupId | null {
  for (const group of visibleNavGroups(role)) {
    if (group.items.some((item) => item.id === view)) return group.id;
  }
  return null;
}

export function ensureGroupExpanded(
  expanded: Record<NavGroupId, boolean>,
  view: View,
  role: Role = 'admin',
): Record<NavGroupId, boolean> {
  const groupId = groupForView(view, role);
  if (!groupId || expanded[groupId]) return expanded;
  return { ...expanded, [groupId]: true };
}

export function filterNavItems(
  role: Role,
  query: string,
): Array<NavChildItem & { group: NavGroupId; groupLabel: string }> {
  const needle = query.trim().toLowerCase();
  const out: Array<NavChildItem & { group: NavGroupId; groupLabel: string }> = [];
  for (const group of visibleNavGroups(role)) {
    for (const item of group.items) {
      if (
        !needle ||
        item.label.toLowerCase().includes(needle) ||
        item.id.toLowerCase().includes(needle) ||
        group.label.toLowerCase().includes(needle)
      ) {
        out.push({ ...item, group: group.id, groupLabel: group.label });
      }
    }
  }
  return out;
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
  'lead-library',
  'campaigns',
  'signals',
  'pipeline',
  'review',
  'calls',
  'tasks',
  'sales',
  'funnels',
  'inbox',
  'mailbox',
  'training',
  'answers',
  'activity',
  'inquiries',
  'duplicates',
  'assign-rules',
  'website-forms',
  'check-outcomes',
]);

export function switchProjectHash(
  nextProjectId: number,
  currentView: View,
  role: Role,
): string {
  const fallback = firstProjectView(role);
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

/**
 * Home start route after sign-in: every role opens on Today with their stored project
 * (when still accessible) or the first accessible project.
 */
export function startRouteFor(
  _role: Role,
  storedProjectId: number | null,
  projects: ReadonlyArray<{ id: number }>,
): { view: View; projectId: number | null; hash: string } {
  const projectId =
    resolveSelectedProjectId(null, storedProjectId, projects) ?? projects[0]?.id ?? null;
  if (projectId !== null) {
    return { view: 'today', projectId, hash: `projects/${projectId}/today` };
  }
  return { view: 'today', projectId: null, hash: 'today' };
}

export function selectedProjectStorageKey(userId: number): string {
  return `innovista_selected_project:${userId}`;
}
