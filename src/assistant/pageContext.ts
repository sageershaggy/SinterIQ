import { readRoute, type View } from '../navigation';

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

export function chatDestination(hash: string, current: PageContext): PageContext | null {
  const route = readRoute(hash);
  if (route.projectId !== current.project_id || route.leadId === current.company_id) return null;
  return pageContext(route, current.project_id);
}

export function consumeChatLink(
  link: { current: PageContext | null } | undefined,
  next: PageContext,
) {
  const target = link?.current;
  if (link) link.current = null;
  return (
    target?.project_id === next.project_id &&
    target.view === next.view &&
    target.company_id === next.company_id
  );
}

type Kept = { author?: string; action?: { status: string } | null };

// Opening a record keeps the conversation when the person followed a chat link
// or a card in it still waits for a decision.
export function keepsConversation(messages: readonly Kept[], fromChat: boolean): boolean {
  return (
    fromChat ||
    messages.some((m) => m.action?.status === 'waiting' || m.action?.status === 'processing')
  );
}

export function requestKey(
  c: PageContext,
  accountId: number,
  viewedId: number | null,
  threadId: string | null,
): string {
  return JSON.stringify([c.project_id, c.view, c.company_id, accountId, viewedId, threadId]);
}
