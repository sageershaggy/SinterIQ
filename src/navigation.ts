import { suggestionFilters, type FilterPage } from '../shared/assistant';
import { facetParams, type LeadFacets } from '../shared/lead-filters';
import {
  leadTabs,
  legacyTabs,
  resolveSectionForTab,
  resolveTab,
  type LeadSection,
  type LeadTab,
} from '../shared/lead-tabs';
import type { View } from '../shared/project-nav';
export type { View } from '../shared/project-nav';
export { leadTabs, legacyTabs, resolveTab, type LeadSection, type LeadTab };

const views: View[] = [
  'projects',
  'today',
  'overview',
  'training',
  'answers',
  'leads',
  'lead-library',
  'campaigns',
  'signals',
  'pipeline',
  'review',
  'funnels',
  'activity',
  'settings',
  // A mailbox belongs to a project, so it is only ever reachable under one.
  'inbox',
  'mailbox',
  'calls',
  'tasks',
  'sales',
  'inquiries',
  'duplicates',
  'assign-rules',
  'website-forms',
  'check-outcomes',
  'daily-list',
];

export function readRoute(hash = window.location.hash): {
  view: View;
  projectId: number | null;
  leadId: number | null;
  draftId?: number;
  tab: LeadTab;
  section?: LeadSection;
  query: string;
} {
  const [pathPart, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const parts = pathPart.split('/');
  if (parts[0] !== 'projects' || !/^[1-9]\d*$/.test(parts[1] || '')) {
    const view: View =
      parts[0] === 'welcome'
        ? 'welcome'
        : parts[0] === 'settings'
          ? 'settings'
          : parts[0] === 'projects'
            ? 'projects'
            : 'today';
    return {
      view,
      projectId: null,
      leadId: null,
      tab: 'profile',
      query,
    };
  }
  const view = views.includes(parts[2] as View) ? (parts[2] as View) : 'today';
  const leadId =
    (view === 'leads' || view === 'review') && /^[1-9]\d*$/.test(parts[3] || '')
      ? Number(parts[3])
      : null;
  const resolved = leadId !== null ? resolveTab(parts[4]) : { tab: 'profile' as LeadTab };
  const querySection = query ? (new URLSearchParams(query).get('section') ?? undefined) : undefined;
  const section =
    leadId !== null
      ? (resolved.section ??
        resolveSectionForTab(resolved.tab, parts[5]) ??
        resolveSectionForTab(resolved.tab, querySection))
      : undefined;
  return {
    view,
    projectId: Number(parts[1]),
    ...((view === 'funnels' || view === 'campaigns') && /^[1-9]\d*$/.test(parts[3] ?? '')
      ? { draftId: Number(parts[3]) }
      : {}),
    leadId,
    tab: resolved.tab,
    ...(section ? { section } : {}),
    query,
  };
}

export function leadLink(
  projectId: number,
  leadId: number,
  tab: LeadTab = 'profile',
  queue = false,
  section?: LeadSection,
) {
  const base = `#projects/${projectId}/${queue ? 'review' : 'leads'}/${leadId}/${tab}`;
  return section ? `${base}/${section}` : base;
}

export function leadsFilterLink(projectId: number, facets: LeadFacets, tz?: string | number) {
  const query = new URLSearchParams(facetParams(facets, tz)).toString();
  return `#projects/${projectId}/leads` + (query ? '?' + query : '');
}

export function focusedList(view: View, query: string) {
  const labels: Record<string, string> | undefined = suggestionFilters[view as FilterPage];
  const params = new URLSearchParams(query);
  const focus = params.get('focus');
  if (!focus || !labels || !Object.hasOwn(labels, focus)) return null;
  const filters = new URLSearchParams({ focus });
  const keys = view === 'tasks' ? ['lead_id', 'tz'] : view === 'calls' ? ['day'] : [];
  for (const key of keys) {
    const value = params.get(key);
    if (value) filters.set(key, value);
  }
  return { label: labels[focus], query: filters.toString() };
}
