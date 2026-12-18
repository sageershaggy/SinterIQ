import type { Express, Request } from 'express';
import { companyName } from './extension-status';
import type { DB } from './database';
import { HttpError, positiveId } from './validation';
import type { Project, User } from '../shared/types';

type GetProject = (db: DB, id: number, user: User) => Project;

const DEFAULT_CALL_DURATION_MS = 30 * 60_000;

/** Formats a UTC timestamp in milliseconds as RFC 5545 DATE-TIME (`YYYYMMDDTHHMMSSZ`). */
export function formatIcsUtc(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    d.getUTCFullYear() +
    pad(d.getUTCMonth() + 1) +
    pad(d.getUTCDate()) +
    'T' +
    pad(d.getUTCHours()) +
    pad(d.getUTCMinutes()) +
    pad(d.getUTCSeconds()) +
    'Z'
  );
}

/** Escapes text values per RFC 5545 section 3.3.11. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\r\n|\r|\n/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

/** Folds a single iCalendar content line at 75 octets per RFC 5545 section 3.1. */
export function foldIcsLine(line: string): string {
  const maxBytes = 75;
  if (Buffer.byteLength(line, 'utf8') <= maxBytes) return line;
  const parts: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = maxBytes;
  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (currentBytes + chBytes > limit && current.length > 0) {
      parts.push(current);
      current = ' ' + ch;
      currentBytes = 1 + chBytes;
      limit = maxBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) parts.push(current);
  return parts.join('\r\n');
}

/**
 * Resolves the stable appointment identity for a `sales_calls` row by following its explicit
 * `replaces_call_id` chain back to the original call.
 * - Moving a call links the new row via `replaces_call_id`, keeping the original UID and raising
 *   SEQUENCE by 1 on each move.
 * - A new call booked after "No answer" has `replaces_call_id = NULL`, giving it a brand-new UID
 *   with `SEQUENCE:0`.
 */
function callChainIdentity(
  db: DB,
  projectId: number,
  leadId: number,
  callId: number,
): { rootId: number; sequence: number } {
  const readParent = db.prepare(
    `SELECT replaces_call_id FROM sales_calls WHERE id = ? AND project_id = ? AND lead_id = ?`,
  );
  const visited = new Set<number>([callId]);
  let currentId = callId;
  let sequence = 0;
  for (;;) {
    const row = readParent.get(currentId, projectId, leadId) as
      | { replaces_call_id: number | null }
      | undefined;
    const prevId = row?.replaces_call_id ?? null;
    if (!prevId || visited.has(prevId)) break;
    visited.add(prevId);
    currentId = prevId;
    sequence++;
  }
  return { rootId: currentId, sequence };
}

function uidHostFor(origin: string, req: Request): string {
  try {
    if (origin) return new URL(origin).hostname || 'imt.local';
  } catch {
    // fall through
  }
  const host = (req.headers.host || '').split(':')[0].trim().toLowerCase();
  return /^[a-z0-9.-]+$/.test(host) ? host : 'imt.local';
}

function baseOriginFor(origin: string, req: Request): string {
  if (origin) return origin.replace(/\/+$/, '');
  const host = (req.headers.host || '').trim();
  return host ? `http://${host}` : '';
}

export function buildCallInviteIcs(input: {
  uid: string;
  sequence: number;
  startMs: number;
  endMs: number;
  stampMs: number;
  companyName: string;
  channel: string;
  companyLink: string;
}): string {
  const cleanCompany = input.companyName.replace(/[\r\n]+/g, ' ').trim() || 'Company';
  const channelLabel = input.channel === 'VIDEO' ? 'Video' : 'Phone';
  const summary = `Call with ${cleanCompany}`;
  const description = input.companyLink
    ? `${channelLabel} call with ${cleanCompany}.\nOpen company in IMT: ${input.companyLink}`
    : `${channelLabel} call with ${cleanCompany}.`;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//IMT//Sales Calls//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${input.uid}`,
    `SEQUENCE:${input.sequence}`,
    `DTSTAMP:${formatIcsUtc(input.stampMs)}`,
    `DTSTART:${formatIcsUtc(input.startMs)}`,
    `DTEND:${formatIcsUtc(input.endMs)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    ...(input.companyLink ? [`URL:${input.companyLink}`] : []),
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

/**
 * Installs `GET /api/projects/:projectId/sales/calls/:callId/invite.ics`.
 * Access: call/lead owner, Manager, or any Sales member on the project; refused in View as.
 */
export function installCallInvite(
  app: Express,
  options: {
    db: DB;
    getProject: GetProject;
    origin?: string;
    clock?: () => number;
  },
) {
  const { db, getProject, origin = '' } = options;
  const clock = options.clock ?? Date.now;

  app.get('/api/projects/:projectId/sales/calls/:callId/invite.ics', (req, res) => {
    if (req.viewAs) {
      throw new HttpError(403, 'Calendar invites are not available while viewing as someone else.');
    }
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (project.archived_at) {
      throw new HttpError(409, 'This project is archived. Restore it first.');
    }
    const callId = positiveId(req.params.callId);

    const row = db
      .prepare(
        `SELECT c.id, c.project_id, c.lead_id, c.scheduled_at, c.channel, c.caller_id, c.status,
                l.assigned_to AS lead_owner_id,
                h.owner_id AS sales_owner_id
         FROM sales_calls c
         JOIN leads l ON l.id = c.lead_id AND l.project_id = c.project_id
         LEFT JOIN sales_handoffs h ON h.lead_id = c.lead_id AND h.project_id = c.project_id
         WHERE c.id = ? AND c.project_id = ?`,
      )
      .get(callId, project.id) as
      | {
          id: number;
          project_id: number;
          lead_id: number;
          scheduled_at: string;
          channel: string;
          caller_id: number;
          status: string;
          lead_owner_id: number | null;
          sales_owner_id: number | null;
        }
      | undefined;

    if (!row) throw new HttpError(404, 'Call not found.');

    const isOwner =
      req.user.id === row.caller_id ||
      req.user.id === row.lead_owner_id ||
      req.user.id === row.sales_owner_id;
    const allowed = req.user.role === 'admin' || req.user.role === 'sales' || isOwner;
    if (!allowed) {
      throw new HttpError(403, 'Only the owner, Sales or a Manager can download this invite.');
    }

    if (row.status !== 'SCHEDULED') {
      throw new HttpError(409, 'Only a currently booked call has a calendar invite.');
    }

    const startMs = Date.parse(row.scheduled_at);
    if (!Number.isFinite(startMs)) {
      throw new HttpError(409, 'This call does not have a valid scheduled time.');
    }

    const { rootId, sequence } = callChainIdentity(db, project.id, row.lead_id, row.id);
    const uidHost = uidHostFor(origin, req);
    const uid = `sales-call-${project.id}-${row.lead_id}-${rootId}@${uidHost}`;
    const base = baseOriginFor(origin, req);
    const companyLink = base ? `${base}/#projects/${project.id}/leads/${row.lead_id}` : '';

    const ics = buildCallInviteIcs({
      uid,
      sequence,
      startMs,
      endMs: startMs + DEFAULT_CALL_DURATION_MS,
      stampMs: clock(),
      companyName: companyName(db, project.id, row.lead_id),
      channel: row.channel,
      companyLink,
    });

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="call-${row.id}.ics"`);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(ics);
  });
}
