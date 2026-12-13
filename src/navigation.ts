import { facetParams, type LeadFacets } from '../shared/lead-filters';
import type { View } from '../shared/project-nav';
export type { View } from '../shared/project-nav';

export const leadTabs = [
  'overview',
  'reasoning',
  'evidence',
  'history',
  'feedback',
  'calls',
  'email',
  'campaigns',
  'comments',
] as const;
export type LeadTab = (typeof leadTabs)[number];
const views: View[] = [
  'projects',
  'today',
  'overview',
  'training',
  'leads',
  'campaigns',
  'signals',
  'review',
  'funnels',
  'activity',
  'settings',
  // A mailbox belongs to a project, so it is only ever reachable under one.
  'inbox',
  'mailbox',
  'calls',
  'sales',
];
export function readRoute(hash = window.location.hash): {
  view: View;
  projectId: number | null;
  leadId: number | null;
  tab: LeadTab;
  query: string;
} {
  const [pathPart, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const parts = pathPart.split('/');
  if (parts[0] !== 'projects' || !/^[1-9]\d*$/.test(parts[1] || ''))
    return {
      view: parts[0] === 'settings' ? 'settings' : 'projects',
      projectId: null,
      leadId: null,
      tab: 'overview',
      query,
    };
  const view = views.includes(parts[2] as View) ? (parts[2] as View) : 'today';
  return {
    view,
    projectId: Number(parts[1]),
    leadId:
      (view === 'leads' || view === 'review') && /^[1-9]\d*$/.test(parts[3] || '')
        ? Number(parts[3])
        : null,
    tab: leadTabs.includes(parts[4] as LeadTab) ? (parts[4] as LeadTab) : 'overview',
    query,
  };
}
export function leadLink(
  projectId: number,
  leadId: number,
  tab: LeadTab = 'overview',
  queue = false,
) {
  return `#projects/${projectId}/${queue ? 'review' : 'leads'}/${leadId}/${tab}`;
}
export function leadsFilterLink(projectId: number, facets: LeadFacets, tz?: string | number) {
  const query = new URLSearchParams(facetParams(facets, tz)).toString();
  return `#projects/${projectId}/leads` + (query ? '?' + query : '');
}
