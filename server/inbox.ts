import { suggestionFilter, type SuggestionFilter } from '../shared/assistant';
import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { audit, type DB } from './database';
import { applyReplyUnsubscribe, removeAutoSuppression } from './outreach';
import { readWorkingHours } from './sales';
import { readSendingPolicy } from './sending-policy';
import { stageSql } from './stage-sql';
import { HttpError, positiveId } from './validation';
import { fourWorkingHoursAgo, label as waitLabel, workingMinutesBetween } from './working-time';
import {
  inboxFilters,
  type InboxFilter,
  type InboxItem,
  type InboxResponse,
} from '../shared/inbox';
import { replyCategories, type IncomingMessage, type ReplyCategory } from '../shared/mailbox';
import { defaultStage, normalizeStageParam, type Stage } from '../shared/stages';
import type { Project, User } from '../shared/types';

type GetProject = (db: DB, id: number, user: User) => Project;

const PAGE_SIZE = 30;
const DELIVERY_REPORT_RE = /delivery failure report/i;
export const WAITING_SQL =
  "i.handled_at IS NULL AND i.reply_category<>'OUT_OF_OFFICE' AND i.notice NOT LIKE '%Delivery failure report%'";

/** Read-only count of waiting replies for the project sidebar badge. Sales always receives 0. */
export function countInboxWaiting(
  db: DB,
  projectId: number,
  user: Pick<User, 'id' | 'role'>,
): number {
  if (user.role === 'sales') return 0;
  const isAdmin = user.role === 'admin' ? 1 : 0;
  const me = user.id;
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM incoming_messages i
       JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
       WHERE i.project_id=? AND (?=1 OR l.assigned_to=?)
         AND ${WAITING_SQL}`,
    )
    .get(projectId, isAdmin, me) as { n: number };
  return row.n;
}

function inboxScope(
  db: DB,
  user: Pick<User, 'id' | 'role'>,
  projectId: number,
  focus: SuggestionFilter<'inbox'> | undefined,
  now: number,
) {
  const params: (number | string)[] = [projectId, Number(user.role === 'admin'), user.id];
  let sql = `FROM incoming_messages i
      JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
      LEFT JOIN accounts a ON a.id=l.assigned_to
      WHERE i.project_id=? AND (?=1 OR l.assigned_to=?)`;
  if (focus) sql += ` AND l.archived_at IS NULL AND ${WAITING_SQL}`;
  if (focus === 'late') {
    const hours = readWorkingHours(db);
    const zone = db.prepare("SELECT 1 FROM settings WHERE key='sales_working_hours'").get()
      ? hours.time_zone
      : readSendingPolicy(db).timezone;
    sql += ' AND julianday(i.received_at)<julianday(?)';
    params.push(fourWorkingHoursAgo({ ...hours, time_zone: zone }, now));
  }
  if (focus === 'unowned') sql += ' AND l.assigned_to IS NULL';
  if (focus === 'campaign_replies')
    sql += ` AND (l.campaign_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM campaign_members m WHERE m.project_id=l.project_id AND m.lead_id=l.id))`;
  if (focus === 'sequence_replies')
    sql += ` AND EXISTS (
    SELECT 1 FROM funnel_enrollments e WHERE e.project_id=l.project_id AND e.lead_id=l.id
      AND e.recipient=lower(trim(i.from_email)) AND i.received_at>=e.created_at)`;
  return { sql, params };
}

export function countFocusedReplies(
  db: DB,
  user: Pick<User, 'id' | 'role'>,
  projectId: number,
  focus: SuggestionFilter<'inbox'>,
  now: number,
) {
  const { sql, params } = inboxScope(db, user, projectId, focus, now);
  return db
    .prepare('SELECT count(*) ' + sql)
    .pluck()
    .get(...params) as number;
}

const categorySchema = z
  .object({
    reply_category: z.enum(replyCategories),
  })
  .strict();

const incomingSelect = `i.id,i.project_id,i.lead_id,l.name AS company,i.from_email,i.from_name,
  i.to_email,i.subject,i.body,i.received_at,i.read_at,i.attachment_count,i.notice,
  i.reply_category,i.reply_category_by,i.reply_summary,i.ooo_return_date,i.handled_at,
  EXISTS(SELECT 1 FROM email_suppressions s WHERE s.recipient=lower(trim(i.from_email)) AND s.source='auto_reply') AS auto_suppressed`;

/**
 * Strips any HTML tags (including script/style blocks and truncated trailing tags) so the inbox
 * list always emits plain-text snippets and never carries raw markup or `<img>` tags.
 */
function plainSnippet(body: string): string {
  return body
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/<[a-z!/][^>]*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export function inboxPage(
  db: DB,
  user: User,
  projectId: number,
  query: Record<string, unknown>,
  clock: () => number,
  viewAs?: Pick<User, 'id' | 'role'> | null,
) {
  if (user.role === 'sales') throw new HttpError(403, 'Sales cannot do this.');
  const filter: InboxFilter = z.enum(inboxFilters).parse(query.filter || 'waiting');
  const page = z.coerce
    .number()
    .int()
    .min(1)
    .max(100000)
    .parse(query.page || 1);
  const offset = (page - 1) * PAGE_SIZE;
  const focus = suggestionFilter('inbox', query.focus);
  const { sql: scopeFrom, params } = inboxScope(
    db,
    viewAs ?? user,
    projectId,
    focus,
    clock(),
  );

  const waitingCount = (
    db
      .prepare(`SELECT COUNT(*) AS n ${scopeFrom} AND ${WAITING_SQL}`)
      .get(...params) as { n: number }
  ).n;
  const interestedCount = (
    db
      .prepare(`SELECT COUNT(*) AS n ${scopeFrom} AND i.reply_category='INTERESTED'`)
      .get(...params) as { n: number }
  ).n;
  const allCount = (
    db.prepare(`SELECT COUNT(*) AS n ${scopeFrom}`).get(...params) as { n: number }
  ).n;

  const filterClause =
    filter === 'waiting'
      ? ` AND ${WAITING_SQL}`
      : filter === 'interested'
        ? " AND i.reply_category='INTERESTED'"
        : '';

  // Keep the list, ordering and pagination identical without reading mail content for summaries.
  const pageSql = `${scopeFrom}${filterClause}
    ORDER BY (${WAITING_SQL}) DESC, CASE WHEN ${WAITING_SQL} THEN i.received_at END ASC, i.id DESC
    LIMIT ? OFFSET ?`;
  const args = [...params, PAGE_SIZE, offset];
  const counts = { waiting: waitingCount, interested: interestedCount, all: allCount };
  return {
    page,
    counts,
    total: counts[filter],
    companies: () =>
      db.prepare(`SELECT i.lead_id, l.created_at ${pageSql}`).all(...args) as Array<{
        lead_id: number;
        created_at: string;
      }>,
    messages: () =>
      db.prepare(`SELECT i.id, i.lead_id, l.name AS company, i.from_name, i.from_email, i.subject,
                substr(i.body, 1, 1000) AS raw_snippet, i.received_at, i.reply_category,
                i.ooo_return_date, i.handled_at, i.notice, l.assigned_to, a.name AS owner_name,
                EXISTS(SELECT 1 FROM sales_handoffs h WHERE h.project_id=i.project_id AND h.lead_id=i.lead_id) AS handed_off,
                (${stageSql}) AS stage,
                EXISTS(SELECT 1 FROM email_suppressions s WHERE s.recipient=lower(trim(i.from_email)) AND s.source='auto_reply') AS auto_suppressed
         ${pageSql}`).all(...args) as RawInboxRow[],
  };
}

interface RawInboxRow {
  id: number;
  lead_id: number;
  company: string;
  from_name: string;
  from_email: string;
  subject: string;
  raw_snippet: string;
  received_at: string;
  reply_category: string;
  ooo_return_date: string | null;
  handled_at: string | null;
  notice: string;
  assigned_to: number | null;
  owner_name: string | null;
  handed_off: number;
  stage: string | null;
  auto_suppressed: number;
}

/**
 * Owner-scoped Inbox for matched email replies (IMT v2 task 2.8):
 * - `GET /api/projects/:projectId/inbox?filter=waiting|interested|all&page=` (Manager and BDA; Sales 403)
 * - `PATCH /api/projects/:projectId/leads/:leadId/incoming/:messageId` (owning BDA or Manager)
 * - `POST /api/projects/:projectId/inbox/:messageId/handled` (owning BDA or Manager)
 */
export function installInbox(
  app: Express,
  options: {
    db: DB;
    getProject: GetProject;
    clock?: () => number;
  },
) {
  const { db, getProject } = options;
  const clock = options.clock ?? Date.now;

  app.get('/api/projects/:projectId/inbox', (req, res) => {
    if (req.user.role === 'sales') throw new HttpError(403, 'Sales cannot do this.');
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const { page, counts, total, messages } = inboxPage(
      db, req.user, project.id, req.query, clock, req.viewAs,
    );
    const rows = messages();

    const policy = readSendingPolicy(db);
    const workingHours = readWorkingHours(db);
    const hasSalesHours = Boolean(
      db.prepare("SELECT 1 FROM settings WHERE key='sales_working_hours'").get(),
    );
    const tz = hasSalesHours ? workingHours.time_zone : policy.timezone;
    const window = {
      start: workingHours.start,
      end: workingHours.end,
      days: workingHours.days,
    };
    const nowMs = clock();

    const items: InboxItem[] = rows.map((row) => {
      const category = (row.reply_category || '') as ReplyCategory | '';
      const deliveryReport = DELIVERY_REPORT_RE.test(row.notice);
      const waiting =
        row.handled_at === null && category !== 'OUT_OF_OFFICE' && !deliveryReport;
      const stage: Stage = normalizeStageParam(row.stage ?? '') ?? defaultStage;

      let waitingMinutes = 0;
      let labelText: string;
      let late = false;

      if (waiting) {
        waitingMinutes = workingMinutesBetween(Date.parse(row.received_at), nowMs, tz, window);
        labelText = waitLabel(waitingMinutes);
        late = waitingMinutes >= policy.reply_warn_minutes;
      } else if (row.handled_at !== null) {
        labelText =
          category === 'NOT_NOW' || category === 'NOT_INTERESTED' || category === 'UNSUBSCRIBE'
            ? 'Archived'
            : 'Replied';
      } else if (category === 'OUT_OF_OFFICE') {
        labelText = 'Snoozed';
      } else {
        labelText = 'Bounced';
      }

      return {
        id: row.id,
        lead_id: row.lead_id,
        company: row.company,
        from_name: row.from_name,
        from_email: row.from_email,
        subject: row.subject,
        snippet: plainSnippet(row.raw_snippet || ''),
        received_at: row.received_at,
        reply_category: category,
        ooo_return_date: row.ooo_return_date,
        handled_at: row.handled_at,
        assigned_to: row.assigned_to,
        owner_name: row.owner_name,
        handed_off: Boolean(row.handed_off),
        stage,
        waiting,
        waiting_minutes: waitingMinutes,
        wait_label: labelText,
        late,
        is_delivery_report: deliveryReport,
        auto_suppressed: Boolean(row.auto_suppressed),
      };
    });

    const payload: InboxResponse = {
      items,
      counts,
      target: {
        minutes: policy.reply_target_minutes,
        warn_minutes: policy.reply_warn_minutes,
      },
      page,
      total,
    };
    res.json(payload);
  });

  app.patch('/api/projects/:projectId/leads/:leadId/incoming/:messageId', (req, res) => {
    if (req.user.role === 'sales') throw new HttpError(403, 'Sales cannot do this.');
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const messageId = positiveId(req.params.messageId);
    const updated = classifyIncoming(project, req.user, leadId, messageId, req.body);
    res.json(updated);
  });

  function classifyIncoming(project: Project, user: User, leadId: number, messageId: number, body: unknown) {
    if (user.role === 'sales') throw new HttpError(403, 'You cannot make this change.');
    const input = categorySchema.parse(body);

    const lead = db
      .prepare('SELECT id, name, assigned_to, contact_email, archived_at FROM leads WHERE project_id=? AND id=?')
      .get(project.id, leadId) as
      | { id: number; name: string; assigned_to: number | null; contact_email: string; archived_at: string | null }
      | undefined;
    if (!lead) throw new HttpError(404, 'Lead not found in this project.');

    const msg = db
      .prepare(
        'SELECT id, from_email, notice FROM incoming_messages WHERE id=? AND project_id=? AND lead_id=?',
      )
      .get(messageId, project.id, lead.id) as
      | { id: number; from_email: string; notice: string }
      | undefined;
    if (!msg) throw new HttpError(404, 'Incoming reply not found for this lead.');

    if (user.role !== 'admin' && lead.assigned_to !== user.id) {
      throw new HttpError(
        403,
        'Only the person who has this company, or a Manager, can classify its replies.',
      );
    }

    if (DELIVERY_REPORT_RE.test(msg.notice)) {
      throw new HttpError(409, 'Delivery failure reports cannot be classified.');
    }

    if (lead.archived_at && input.reply_category !== 'UNSUBSCRIBE') {
      throw new HttpError(409, 'This company is archived.');
    }

    const updated = db.transaction(() => {
      const stamp = new Date(clock()).toISOString();
      const marksHandled =
        input.reply_category === 'NOT_NOW' ||
        input.reply_category === 'NOT_INTERESTED' ||
        input.reply_category === 'UNSUBSCRIBE';

      if (marksHandled) {
        db.prepare(
          `UPDATE incoming_messages
           SET reply_category=?, reply_category_by=?, handled_at=COALESCE(handled_at,?)
           WHERE id=? AND project_id=? AND lead_id=?`,
        ).run(input.reply_category, user.id, stamp, msg.id, project.id, lead.id);
      } else {
        db.prepare(
          `UPDATE incoming_messages
           SET reply_category=?, reply_category_by=?
           WHERE id=? AND project_id=? AND lead_id=?`,
        ).run(input.reply_category, user.id, msg.id, project.id, lead.id);
      }

      if (input.reply_category === 'UNSUBSCRIBE') {
        applyReplyUnsubscribe(db, {
          projectId: project.id,
          leadId: lead.id,
          fromEmail: msg.from_email,
          notes: 'Unsubscribe request recorded from a reply.',
          reason: 'Unsubscribe recorded by the team.',
          actor: user.name,
          source: 'person',
          incomingMessageId: msg.id,
          notifyKind: 'outcome',
          notifyTitle: 'A response was recorded: unsubscribed',
        });
      }

      // Audit category only; never record reply text or personal details.
      audit(
        db,
        project.id,
        user.name,
        'mailbox.reply_classified',
        `Lead #${lead.id}, message #${msg.id}: ${input.reply_category}`,
      );

      return db
        .prepare(
          `SELECT ${incomingSelect} FROM incoming_messages i
           JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
           WHERE i.id=? AND i.project_id=? AND i.lead_id=?`,
        )
        .get(msg.id, project.id, lead.id) as IncomingMessage;
    })();
    return updated;
  }

  app.post('/api/projects/:projectId/inbox/:messageId/handled', (req, res) => {
    if (req.user.role === 'sales') throw new HttpError(403, 'Sales cannot do this.');
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const messageId = positiveId(req.params.messageId);

    const row = db
      .prepare(
        `SELECT i.id, i.lead_id, i.handled_at, l.assigned_to, l.archived_at
         FROM incoming_messages i
         JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
         WHERE i.id=? AND i.project_id=?`,
      )
      .get(messageId, project.id) as
      | {
          id: number;
          lead_id: number;
          handled_at: string | null;
          assigned_to: number | null;
          archived_at: string | null;
        }
      | undefined;
    if (!row) throw new HttpError(404, 'Reply not found in this project.');

    if (req.user.role !== 'admin' && row.assigned_to !== req.user.id) {
      throw new HttpError(
        403,
        'Only the person who has this company, or a Manager, can mark this reply handled.',
      );
    }

    if (row.archived_at) {
      throw new HttpError(409, 'This company is archived.');
    }

    const handledAt = row.handled_at ?? new Date(clock()).toISOString();
    db.transaction(() => {
      db.prepare(
        'UPDATE incoming_messages SET handled_at=COALESCE(handled_at,?) WHERE id=? AND project_id=?',
      ).run(handledAt, row.id, project.id);
      audit(
        db,
        project.id,
        req.user.name,
        'mailbox.reply_handled',
        `Lead #${row.lead_id}, message #${row.id}`,
      );
    })();

    res.json({ ok: true, id: row.id, handled_at: handledAt });
  });

  /**
   * Manager-only correction for an automatic unsubscribe block (`source='auto_reply'` only).
   * Audited, never restarts stopped sequences, and prevents re-scans of old messages from re-blocking.
   */
  app.post(
    '/api/projects/:projectId/leads/:leadId/incoming/:messageId/remove-block',
    adminOnly,
    (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const leadId = positiveId(req.params.leadId);
      const messageId = positiveId(req.params.messageId);
      const msg = db
        .prepare(
          `SELECT i.id, i.from_email, l.archived_at
           FROM incoming_messages i
           JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
           WHERE i.id=? AND i.project_id=? AND i.lead_id=?`,
        )
        .get(messageId, project.id, leadId) as
        | { id: number; from_email: string; archived_at: string | null }
        | undefined;
      if (!msg) throw new HttpError(404, 'Incoming reply not found for this lead.');
      if (msg.archived_at) throw new HttpError(409, 'This company is archived.');
      const result = removeAutoSuppression(db, {
        rawRecipient: msg.from_email,
        projectId: project.id,
        leadId,
        messageId: msg.id,
        actor: req.user.name,
        actorId: req.user.id,
      });
      res.json(result);
    },
  );
  return { classifyIncoming };
}
