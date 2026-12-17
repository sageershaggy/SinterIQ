import type { readRoute, View } from '../navigation';

export interface PageContext {
  view: View;
  project_id: number;
  company_id: number | null;
}

export function pageContext(
  route: ReturnType<typeof readRoute>,
  activeProjectId: number,
): PageContext | null {
  const { view, leadId } = route;
  if (view === 'projects' || view === 'settings' || view === 'welcome') return null;
  return { view, project_id: activeProjectId, company_id: leadId };
}

export function requestKey(
  c: PageContext,
  accountId: number,
  viewedId: number | null,
  threadId: string | null,
): string {
  return JSON.stringify([c.project_id, c.view, c.company_id, accountId, viewedId, threadId]);
}
