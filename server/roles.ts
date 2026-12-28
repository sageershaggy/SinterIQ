import type { NextFunction, Request, Response } from 'express';
import { HttpError } from './validation';

const id = '[1-9]\\d*';
const threadPath = /^\/assistant\/threads\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

/**
 * Project routes (relative to /api/projects/:projectId) that a Sales account may call.
 * Everything else under /api/projects/:projectId answers 403 before the project is read.
 * Later tasks (1.8-1.10) add their Sales routes here, each with tests.
 */
export const salesAllowlist: ReadonlyArray<{
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  pattern: RegExp;
}> = [
  { method: 'GET', path: '/leads/:leadId/audit', pattern: new RegExp(`^/leads/${id}/audit$`, 'i') },
  {
    method: 'POST',
    path: '/leads/:leadId/audit',
    pattern: new RegExp(`^/leads/${id}/audit$`, 'i'),
  },
  { method: 'GET', path: '/leads/:leadId/image', pattern: new RegExp(`^/leads/${id}/image$`, 'i') },
  { method: 'GET', path: '', pattern: /^$/i },
  { method: 'GET', path: '/ai', pattern: /^\/ai$/i },
  { method: 'GET', path: '/signatures', pattern: /^\/signatures$/i },
  { method: 'GET', path: '/logo', pattern: /^\/logo$/i },
  { method: 'GET', path: '/approved-answers', pattern: /^\/approved-answers$/i },
  { method: 'GET', path: '/leads', pattern: /^\/leads$/i },
  { method: 'GET', path: '/leads/check-duplicate', pattern: /^\/leads\/check-duplicate$/i },
  { method: 'POST', path: '/leads', pattern: /^\/leads$/i },
  { method: 'GET', path: '/pipeline-summary', pattern: new RegExp(`^/pipeline-summary$`, 'i') },
  { method: 'GET', path: '/saved-views', pattern: new RegExp(`^/saved-views$`, 'i') },
  { method: 'POST', path: '/saved-views', pattern: new RegExp(`^/saved-views$`, 'i') },
  {
    method: 'PATCH',
    path: '/saved-views/:viewId',
    pattern: new RegExp(`^/saved-views/${id}$`, 'i'),
  },
  {
    method: 'DELETE',
    path: '/saved-views/:viewId',
    pattern: new RegExp(`^/saved-views/${id}$`, 'i'),
  },
  {
    method: 'PUT',
    path: '/saved-views/:viewId/pin',
    pattern: new RegExp(`^/saved-views/${id}/pin$`, 'i'),
  },
  { method: 'GET', path: '/pipeline-board', pattern: /^\/pipeline-board$/i },
  { method: 'GET', path: '/lead-facets', pattern: /^\/lead-facets$/i },
  { method: 'GET', path: '/leads/:leadId', pattern: new RegExp(`^/leads/${id}$`, 'i') },
  { method: 'GET', path: '/leads/:leadId/flow-kit', pattern: new RegExp(`^/leads/${id}/flow-kit$`, 'i') },
  { method: 'POST', path: '/leads/:leadId/flow-kit', pattern: new RegExp(`^/leads/${id}/flow-kit$`, 'i') },
  { method: 'POST', path: '/leads/:leadId/flow-kit/upload', pattern: new RegExp(`^/leads/${id}/flow-kit/upload$`, 'i') },
  { method: 'POST', path: '/leads/:leadId/flow-kit/assemble', pattern: new RegExp(`^/leads/${id}/flow-kit/assemble$`, 'i') },
  { method: 'GET', path: '/leads/:leadId/flow-kit/file', pattern: new RegExp(`^/leads/${id}/flow-kit/file$`, 'i') },
  { method: 'PUT', path: '/leads/:leadId/flow-kit/share', pattern: new RegExp(`^/leads/${id}/flow-kit/share$`, 'i') },
  { method: 'GET', path: '/leads/:leadId/intro-videos', pattern: new RegExp(`^/leads/${id}/intro-videos$`, 'i') },
  { method: 'POST', path: '/leads/:leadId/intro-videos', pattern: new RegExp(`^/leads/${id}/intro-videos$`, 'i') },
  { method: 'PUT', path: '/leads/:leadId/intro-videos/:id/script', pattern: new RegExp(`^/leads/${id}/intro-videos/${id}/script$`, 'i') },
  { method: 'POST', path: '/leads/:leadId/intro-videos/:id/approve', pattern: new RegExp(`^/leads/${id}/intro-videos/${id}/approve$`, 'i') },
  { method: 'POST', path: '/leads/:leadId/intro-videos/:id/retry', pattern: new RegExp(`^/leads/${id}/intro-videos/${id}/retry$`, 'i') },
  { method: 'DELETE', path: '/leads/:leadId/intro-videos/:id', pattern: new RegExp(`^/leads/${id}/intro-videos/${id}$`, 'i') },
  { method: 'GET', path: '/leads/:leadId/intro-videos/:id/file', pattern: new RegExp(`^/leads/${id}/intro-videos/${id}/file$`, 'i') },
  { method: 'PUT', path: '/leads/:leadId/intro-videos/:id/share', pattern: new RegExp(`^/leads/${id}/intro-videos/${id}/share$`, 'i') },
  { method: 'POST', path: '/leads/:leadId/intro-videos/:id/use', pattern: new RegExp(`^/leads/${id}/intro-videos/${id}/use$`, 'i') },
  { method: 'GET', path: '/leads/:leadId/video', pattern: new RegExp(`^/leads/${id}/video$`, 'i') },
  {
    method: 'GET',
    path: '/leads/:leadId/video/prefill',
    pattern: new RegExp(`^/leads/${id}/video/prefill$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/video/script',
    pattern: new RegExp(`^/leads/${id}/video/script$`, 'i'),
  },
  {
    method: 'PUT',
    path: '/leads/:leadId/video/script',
    pattern: new RegExp(`^/leads/${id}/video/script$`, 'i'),
  },
  {
    method: 'PUT',
    path: '/leads/:leadId/video/link',
    pattern: new RegExp(`^/leads/${id}/video/link$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/email',
    pattern: new RegExp(`^/leads/${id}/email$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/intake',
    pattern: new RegExp(`^/leads/${id}/intake$`, 'i'),
  },
  { method: 'GET', path: '/leads/:leadId/crm', pattern: new RegExp(`^/leads/${id}/crm$`, 'i') },
  {
    method: 'PUT',
    path: '/leads/:leadId/pipeline-status',
    pattern: new RegExp(`^/leads/${id}/pipeline-status$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/comments',
    pattern: new RegExp(`^/leads/${id}/comments$`, 'i'),
  },
  {
    method: 'PUT',
    path: '/leads/:leadId/comments/:commentId',
    pattern: new RegExp(`^/leads/${id}/comments/${id}$`, 'i'),
  },
  {
    method: 'DELETE',
    path: '/leads/:leadId/comments/:commentId',
    pattern: new RegExp(`^/leads/${id}/comments/${id}$`, 'i'),
  },
  { method: 'GET', path: '/calls', pattern: /^\/calls$/i },
  {
    method: 'POST',
    path: '/leads/:leadId/calls',
    pattern: new RegExp(`^/leads/${id}/calls$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/call-status',
    pattern: new RegExp(`^/leads/${id}/call-status$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/contacts',
    pattern: new RegExp(`^/leads/${id}/contacts$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/research-profile',
    pattern: new RegExp(`^/leads/${id}/research-profile$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/dna',
    pattern: new RegExp(`^/leads/${id}/dna$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/dna/logo',
    pattern: new RegExp(`^/leads/${id}/dna/logo$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/dna/sources',
    pattern: new RegExp(`^/leads/${id}/dna/sources$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/dna/changes',
    pattern: new RegExp(`^/leads/${id}/dna/changes$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/dna/progress',
    pattern: new RegExp(`^/leads/${id}/dna/progress$`, 'i'),
  },
  { method: 'GET', path: '/changes', pattern: /^\/changes$/i },
  {
    method: 'GET',
    path: '/leads/:leadId/incoming',
    pattern: new RegExp(`^/leads/${id}/incoming$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/handoff',
    pattern: new RegExp(`^/leads/${id}/handoff$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/brand-suggestion',
    pattern: new RegExp(`^/leads/${id}/brand-suggestion$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/contact-plan',
    pattern: new RegExp(`^/leads/${id}/contact-plan$`, 'i'),
  },
  { method: 'GET', path: '/sales', pattern: /^\/sales$/i },
  {
    method: 'GET',
    path: '/leads/:leadId/sales',
    pattern: new RegExp(`^/leads/${id}/sales$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/sales/take',
    pattern: new RegExp(`^/leads/${id}/sales/take$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/sales/calls',
    pattern: new RegExp(`^/leads/${id}/sales/calls$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/sales/calls/:callId/result',
    pattern: new RegExp(`^/leads/${id}/sales/calls/${id}/result$`, 'i'),
  },
  {
    method: 'GET',
    path: '/sales/calls/:callId/invite.ics',
    pattern: new RegExp(`^/sales/calls/${id}/invite\\.ics$`, 'i'),
  },
  {
    method: 'PUT',
    path: '/leads/:leadId/sales/deal',
    pattern: new RegExp(`^/leads/${id}/sales/deal$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/sales/later',
    pattern: new RegExp(`^/leads/${id}/sales/later$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/ai-cost',
    pattern: new RegExp(`^/leads/${id}/ai-cost$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/whatsapp',
    pattern: new RegExp(`^/leads/${id}/whatsapp$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/whatsapp/opt-in',
    pattern: new RegExp(`^/leads/${id}/whatsapp/opt-in$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/whatsapp/opt-out',
    pattern: new RegExp(`^/leads/${id}/whatsapp/opt-out$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/whatsapp/draft',
    pattern: new RegExp(`^/leads/${id}/whatsapp/draft$`, 'i'),
  },
  {
    method: 'POST',
    path: '/leads/:leadId/whatsapp/link',
    pattern: new RegExp(`^/leads/${id}/whatsapp/link$`, 'i'),
  },
  { method: 'GET', path: '/assignees', pattern: /^\/assignees$/i },
  { method: 'GET', path: '/campaigns', pattern: /^\/campaigns$/i },
  {
    method: 'GET',
    path: '/campaigns/:id',
    pattern: new RegExp(`^/campaigns/${id}$`, 'i'),
  },
  {
    method: 'GET',
    path: '/campaigns/:id/members',
    pattern: new RegExp(`^/campaigns/${id}/members$`, 'i'),
  },
  {
    method: 'GET',
    path: '/campaigns/:id/payback',
    pattern: new RegExp(`^/campaigns/${id}/payback$`, 'i'),
  },
  {
    method: 'GET',
    path: '/campaigns/:id/leads',
    pattern: new RegExp(`^/campaigns/${id}/leads$`, 'i'),
  },
  {
    method: 'GET',
    path: '/campaigns/:id/form-stats',
    pattern: new RegExp(`^/campaigns/${id}/form-stats$`, 'i'),
  },
  {
    method: 'GET',
    path: '/leads/:leadId/campaigns',
    pattern: new RegExp(`^/leads/${id}/campaigns$`, 'i'),
  },
  { method: 'GET', path: '/templates', pattern: /^\/templates$/i },
  {
    method: 'GET',
    path: '/templates/:id',
    pattern: new RegExp(`^/templates/${id}$`, 'i'),
  },
  {
    method: 'GET',
    path: '/templates/:id/revisions',
    pattern: new RegExp(`^/templates/${id}/revisions$`, 'i'),
  },
  {
    method: 'GET',
    path: '/templates/:id/preview',
    pattern: new RegExp(`^/templates/${id}/preview$`, 'i'),
  },
  { method: 'GET', path: '/snippets', pattern: /^\/snippets$/i },
  { method: 'GET', path: '/today', pattern: /^\/today$/i },
  { method: 'GET', path: '/assistant/actions', pattern: /^\/assistant\/actions$/i },
  { method: 'GET', path: '/assistant/actions/:id', pattern: /^\/assistant\/actions\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i },
  { method: 'POST', path: '/assistant/actions/:id/confirm', pattern: /^\/assistant\/actions\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/confirm$/i },
  { method: 'POST', path: '/assistant/actions/:id/undo', pattern: /^\/assistant\/actions\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/undo$/i },
  { method: 'POST', path: '/assistant/actions/:id/cancel', pattern: /^\/assistant\/actions\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/cancel$/i },
  { method: 'GET', path: '/assistant/brief', pattern: /^\/assistant\/brief$/i },
  { method: 'GET', path: '/assistant/suggestions', pattern: /^\/assistant\/suggestions$/i },
  { method: 'GET', path: '/nba', pattern: /^\/nba$/i },
  { method: 'POST', path: '/nba/dismiss', pattern: /^\/nba\/dismiss$/i },
  { method: 'GET', path: '/assistant/status', pattern: /^\/assistant\/status$/i },
  { method: 'GET', path: '/assistant/threads', pattern: /^\/assistant\/threads$/i },
  { method: 'GET', path: '/assistant/threads/:id', pattern: threadPath },
  { method: 'DELETE', path: '/assistant/threads/:id', pattern: threadPath },
  {
    method: 'DELETE',
    path: '/assistant/threads/:id/state',
    pattern: new RegExp(threadPath.source.slice(0, -1) + '/state$', 'i'),
  },
  { method: 'GET', path: '/assistant/turns/:clientTurnId', pattern: /^\/assistant\/turns\/[A-Za-z0-9-]{8,64}$/ },
  { method: 'POST', path: '/assistant/messages', pattern: /^\/assistant\/messages$/i },
  {
    method: 'POST',
    path: '/assistant/messages/:messageId/feedback',
    pattern: new RegExp(`^/assistant/messages/${id}/feedback$`, 'i'),
  },
  { method: 'GET', path: '/scorecard', pattern: /^\/scorecard$/i },
  {
    method: 'GET',
    path: '/scorecard/revenue-targets',
    pattern: /^\/scorecard\/revenue-targets$/i,
  },
  { method: 'GET', path: '/revenue/deals', pattern: /^\/revenue\/deals$/i },
  { method: 'GET', path: '/sales/reasons-summary', pattern: /^\/sales\/reasons-summary$/i },
  {
    method: 'GET',
    path: '/leads/:leadId/deal-fields',
    pattern: new RegExp(`^/leads/${id}/deal-fields$`, 'i'),
  },
  {
    method: 'PATCH',
    path: '/leads/:leadId/deal-fields',
    pattern: new RegExp(`^/leads/${id}/deal-fields$`, 'i'),
  },
  {
    method: 'PATCH',
    path: '/leads/:leadId/sales-next-step',
    pattern: new RegExp(`^/leads/${id}/sales-next-step$`, 'i'),
  },
  { method: 'GET', path: '/my-tasks', pattern: /^\/my-tasks$/i },
  // Read-only. A Sales person sees only the companies the daily share handed to them.
  { method: 'GET', path: '/daily-list', pattern: /^\/daily-list$/i },
  {
    method: 'GET',
    path: '/leads/:leadId/tasks',
    pattern: new RegExp(`^/leads/${id}/tasks$`, 'i'),
  },
  { method: 'POST', path: '/my-tasks', pattern: /^\/my-tasks$/i },
  { method: 'PATCH', path: '/my-tasks/:taskId', pattern: new RegExp(`^/my-tasks/${id}$`, 'i') },
  {
    method: 'POST',
    path: '/my-tasks/:taskId/complete',
    pattern: new RegExp(`^/my-tasks/${id}/complete$`, 'i'),
  },
  {
    method: 'POST',
    path: '/my-tasks/:taskId/reopen',
    pattern: new RegExp(`^/my-tasks/${id}/reopen$`, 'i'),
  },
  { method: 'DELETE', path: '/my-tasks/:taskId', pattern: new RegExp(`^/my-tasks/${id}$`, 'i') },
];

/**
 * Deny-by-default guard for Sales on `/api/projects/:projectId`.
 * Mounted after session auth and before every project route so disallowed paths answer 403
 * without reading the project (preventing membership probing).
 */
export function salesGuard(req: Request, _res: Response, next: NextFunction) {
  if (req.user?.role !== 'sales') return next();
  const rel = req.path.replace(/\/+$/, '');
  const method = req.method.toUpperCase();
  const allowed = salesAllowlist.some(
    (entry) => entry.method === method && entry.pattern.test(rel),
  );
  if (!allowed || (/\/email$/i.test(rel) && !Number.isSafeInteger(req.body?.video_id)))
    throw new HttpError(403, 'Sales cannot do this.');
  next();
}

/**
 * Guard for routes that only Sales and Manager (`admin`) may call.
 * Checks only `req.user.role` and refuses BDA (`researcher`) with 403 before reading the project.
 */
export function salesOrAdmin(req: Request, _res: Response, next: NextFunction) {
  if (req.user?.role !== 'sales' && req.user?.role !== 'admin') {
    throw new HttpError(403, 'Sales or Manager access required.');
  }
  next();
}
