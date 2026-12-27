import type { Express } from 'express';
import { z } from 'zod';
import { audit, now, type DB } from './database';
import { assertStageOpen, stageOpen } from './gate';
import { seesHiddenContacts } from './contact-privacy';
import { advanceStage } from './stages';
import { stageSql } from './stage-sql';
import { notifyLead } from './workspace';
import { HttpError, calendarDay, positiveId, text } from './validation';
import {
  UTC_TIME_ZONE,
  dayStartIsoInTimeZone,
  parseTimeZone,
} from '../shared/lead-filters';
import { calendarDayInWorkingHours, type WorkingHours } from '../shared/sales';
import { defaultStage, normalizeStageParam, type Stage } from '../shared/stages';
import {
  callOutcomeLabels,
  callOutcomes,
  callStage,
  datedCallOutcomes,
  nextCallAction,
  type CallQueue,
  type CallQueueRow,
  type WarmEmailLead,
} from '../shared/calls';
import type { CallOutcome, Project, User } from '../shared/types';

type GetProject = (db: DB, id: number, user: User) => Project;

/**
 * The newest call entry of a lead aliased `l`, for joins and filters. The lead list's "Call
 * status" filter can use it: `LEFT JOIN call_logs c ON c.id=` + latestCallSql, then c.outcome
 * against shared/calls.ts (callOutcomeStage, callStage).
 */
export const latestCallSql =
  '(SELECT MAX(x.id) FROM call_logs x WHERE x.lead_id=l.id AND x.project_id=l.project_id)';

/** Read-only count of calls due today (or overdue) for the project sidebar badge. */
export function countCallsDueToday(
  db: DB,
  projectId: number,
  user: User,
  hours: WorkingHours,
  clock: () => number = Date.now,
): number {
  const nowMs = clock();
  const today = calendarDayInWorkingHours(nowMs, hours);
  if (user.role === 'sales') {
    const tz = parseTimeZone(hours.time_zone) ?? UTC_TIME_ZONE;
    const [y, m, d] = today.split('-').map(Number);
    const dayEndIso = dayStartIsoInTimeZone(y, m, d, tz, 1);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM sales_calls sc
         JOIN leads l ON l.id = sc.lead_id AND l.project_id = sc.project_id
         WHERE sc.project_id = ?
           AND l.archived_at IS NULL
           AND sc.status = 'SCHEDULED'
           AND sc.caller_id = ?
           AND julianday(sc.scheduled_at) < julianday(?)`,
      )
      .get(projectId, user.id, dayEndIso) as { n: number };
    return row.n;
  }
  if (user.role === 'admin') {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM leads l
         JOIN call_logs c ON c.id = ${latestCallSql}
         WHERE l.project_id = ?
           AND l.archived_at IS NULL
           AND l.assigned_to IS NOT NULL
           AND c.next_action_at IS NOT NULL
           AND c.next_action_at <= ?`,
      )
      .get(projectId, today) as { n: number };
    return row.n;
  }
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM leads l
       JOIN call_logs c ON c.id = ${latestCallSql}
       WHERE l.project_id = ?
         AND l.archived_at IS NULL
         AND l.assigned_to = ?
         AND c.next_action_at IS NOT NULL
         AND c.next_action_at <= ?`,
    )
    .get(projectId, user.id, today) as { n: number };
  return row.n;
}

/** Decisive call outcomes that automatically stop active queued/blocked email sequences. */
export const decisiveCallOutcomes: ReadonlySet<CallOutcome> = new Set([
  'INTERESTED',
  'MEETING_BOOKED',
  'NOT_INTERESTED',
]);

/**
 * The one place a call is written. Append-only, and deliberately blind to the qualification:
 * it never reads or writes status, score, confidence, the decision, the review or the lead
 * revision, so logging a call cannot make a result stale or change what it says.
 */
export function recordCall(
  db: DB,
  project: Project,
  lead: { id: number; name: string },
  input: { outcome: CallOutcome; notes: string; next_action_at: string | null },
  actor: string,
  actorId?: number | null,
) {
  if (input.next_action_at && !datedCallOutcomes.includes(input.outcome))
    throw new HttpError(400, 'Only a call back or a follow-up carries a next-action date.');
  const id = db.transaction(() => {
    assertStageOpen(db, project.id, lead.id);
    const stamp = now();
    const inserted = Number(
      db
        .prepare(
          'INSERT INTO call_logs (project_id,lead_id,outcome,notes,next_action_at,created_by_id,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
        )
        .run(
          project.id,
          lead.id,
          input.outcome,
          input.notes,
          input.next_action_at,
          actorId ?? null,
          actor,
          stamp,
        ).lastInsertRowid,
    );
    db.prepare('UPDATE leads SET updated_at=? WHERE id=? AND project_id=?').run(
      stamp,
      lead.id,
      project.id,
    );
    advanceStage(db, { projectId: project.id, leadId: lead.id, to: 'CONTACTED' });
    if (decisiveCallOutcomes.has(input.outcome)) {
      const stopReason =
        'Stopped automatically after call outcome: ' + callOutcomeLabels[input.outcome] + '.';
      db.prepare(
        `UPDATE funnel_enrollments
         SET status='STOPPED', stop_cause='CALL_OUTCOME', reason=?, updated_at=?
         WHERE project_id=? AND lead_id=? AND status IN ('QUEUED','BLOCKED')`,
      ).run(stopReason, stamp, project.id, lead.id);
    }
    db.prepare(
      `UPDATE sequence_tasks SET status='DONE', done_at=?, call_log_id=?
       WHERE project_id=? AND lead_id=? AND status='OPEN'`,
    ).run(stamp, inserted, project.id, lead.id);
    audit(
      db,
      project.id,
      actor,
      'lead.call_logged',
      lead.name +
        ': ' +
        callOutcomeLabels[input.outcome] +
        (input.next_action_at ? ' (next action ' + input.next_action_at + ')' : ''),
    );
    return inserted;
  })();
  notifyLead(db, project.id, lead.id, 'call', 'Call recorded for ' + lead.name);
  return id;
}

function callbacks(focus: 'callbacks_late' | 'callbacks_today') {
  const comparison = focus === 'callbacks_late' ? '<' : '=';
  return ` AND l.archived_at IS NULL AND c.next_action_at ${comparison} ?
    AND (${stageSql}) NOT IN ('NEW','ASSIGNED','NOT_A_FIT','WON','LOST','LATER')`;
}

export function countCallbacks(
  db: DB,
  projectId: number,
  user: Pick<User, 'role' | 'id'>,
  focus: 'callbacks_late' | 'callbacks_today',
  day: string,
) {
  return db
    .prepare(
      `SELECT count(*) FROM leads l JOIN call_logs c ON c.project_id=l.project_id AND c.lead_id=l.id AND c.id=${latestCallSql}
    WHERE l.project_id=? AND l.assigned_to IS NOT NULL AND (? OR l.assigned_to=?) ${callbacks(focus)}`,
    )
    .pluck()
    .get(projectId, Number(user.role === 'admin'), user.id, day) as number;
}

const queueColumns = `l.id lead_id,l.name,l.contact_name,l.contact_role,l.contact_phone,l.contact_email,
  l.city,l.country,l.assigned_to,a.name assigned_to_name,l.assigned_at,
  (${stageSql}) stage,
  c.id last_call_id,c.outcome call_status,c.created_at last_call_at,c.created_by last_call_by,
  COALESCE(c.notes,'') last_call_notes,c.next_action_at,
  (SELECT COUNT(*) FROM call_logs n WHERE n.lead_id=l.id AND n.project_id=l.project_id) call_count,
  sc.id open_call_id,sc.scheduled_at open_call_at,sc.channel open_call_channel,sc.caller_id open_call_caller_id,
  sh.owner_id sales_owner_id
  FROM leads l LEFT JOIN accounts a ON a.id=l.assigned_to
  LEFT JOIN call_logs c ON c.id=${latestCallSql}
  LEFT JOIN sales_calls sc ON sc.project_id=l.project_id AND sc.lead_id=l.id AND sc.status='SCHEDULED'
  LEFT JOIN sales_handoffs sh ON sh.project_id=l.project_id AND sh.lead_id=l.id`;

type RawCallQueueRow = Omit<
  CallQueueRow,
  | 'call_stage'
  | 'next_action'
  | 'stage'
  | 'locked'
  | 'has_contact_email'
  | 'has_contact_phone'
  | 'open_call'
> & {
  stage: string;
  open_call_id: number | null;
  open_call_at: string | null;
  open_call_channel: string | null;
  open_call_caller_id: number | null;
  sales_owner_id: number | null;
};

function toRow(raw: RawCallQueueRow, viewer: Pick<User, 'role'>): CallQueueRow {
  const { open_call_id, open_call_at, open_call_channel, open_call_caller_id, sales_owner_id, ...row } =
    raw;
  const stage: Stage = normalizeStageParam(row.stage) ?? defaultStage;
  const locked = !stageOpen(stage);
  const hide = locked && !seesHiddenContacts({ user: viewer });
  const has_contact_email = Boolean(row.contact_email?.trim());
  const has_contact_phone = Boolean(row.contact_phone?.trim());
  return {
    ...row,
    stage,
    contact_phone: hide ? '' : row.contact_phone,
    contact_email: hide ? '' : row.contact_email,
    locked,
    has_contact_email,
    has_contact_phone,
    call_stage: callStage(row.call_status),
    next_action: nextCallAction(row.call_status),
    open_call: open_call_id
      ? {
          id: open_call_id,
          scheduled_at: open_call_at ?? '',
          channel: open_call_channel === 'VIDEO' ? 'VIDEO' : 'PHONE',
          caller_id: open_call_caller_id ?? 0,
        }
      : null,
    sales_owner_id: sales_owner_id ?? null,
  };
}

/** A manual status from the Calls page. Notes are optional here: the status is the record. */
const statusSchema = z
  .object({
    outcome: z.enum(callOutcomes),
    notes: text(4000).default(''),
    next_action_at: calendarDay.nullable().default(null),
  })
  .strict();

const queueQuery = z.object({
  focus: z.enum(['callbacks_late', 'callbacks_today']).optional(),
  day: calendarDay.optional(),
  assignee: z.union([z.enum(['me', 'all']), z.coerce.number().int().positive()]).optional(),
});

/**
 * The same default queue and contact gate for the page and Assistant.
 */
export function visibleCalls(
  db: DB,
  project: Project,
  viewer: Pick<User, 'role' | 'id'>,
  input: unknown,
): CallQueue {
  const query = queueQuery.parse(input);
  // Researchers start from their own calls; administrators from the whole team.
  const assignee = query.assignee ?? (viewer.role === 'admin' ? 'all' : 'me');
  const params: (number | string)[] = [project.id];
  let where = 'l.project_id=? AND l.assigned_to IS NOT NULL';
  if (assignee !== 'all') {
    where += ' AND l.assigned_to=?';
    params.push(assignee === 'me' ? viewer.id : assignee);
  }
  if (query.focus && query.day) {
    where += callbacks(query.focus);
    params.push(query.day);
  }
  // Dated next actions first (soonest first), then leads nobody has called, then the rest by
  // how long ago they were last called; a lead that said no goes to the bottom.
  const rows = db
    .prepare(
      'SELECT ' +
        queueColumns +
        ' WHERE ' +
        where +
        ` ORDER BY (c.next_action_at IS NULL), c.next_action_at,
        (c.outcome IS 'NOT_INTERESTED'), (c.id IS NOT NULL), c.created_at,
        l.name COLLATE NOCASE LIMIT 501`,
    )
    .all(...params) as RawCallQueueRow[];
  const people = db
    .prepare(
      `SELECT DISTINCT a.id,a.name FROM accounts a
      LEFT JOIN project_members m ON m.account_id=a.id AND m.project_id=?
      WHERE a.active=1 AND (a.role='admin' OR m.project_id IS NOT NULL) ORDER BY a.name`,
    )
    .all(project.id) as CallQueue['people'];
  return {
    rows: rows.slice(0, 500).map((row) => toRow(row, viewer)),
    people,
    assignee,
    truncated: rows.length > 500,
  };
}

/**
 * The Calls page. Every lead with a calling assignment in the project, with where its calling
 * stands. Reaching it needs project access like every project route (404 otherwise); it lists
 * only leads of that project, so it shows a member nothing the lead list does not already.
 */
export function installCalls(app: Express, db: DB, getProject: GetProject) {
  function queueRow(projectId: number, leadId: number, viewer: Pick<User, 'role'>) {
    const row = db
      .prepare('SELECT ' + queueColumns + ' WHERE l.project_id=? AND l.id=?')
      .get(projectId, leadId) as RawCallQueueRow | undefined;
    if (!row) throw new HttpError(404, 'Lead not found in this project.');
    return toRow(row, viewer);
  }
  app.get('/api/projects/:projectId/calls', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(visibleCalls(db, project, req.viewAs ?? req.user, req.query));
  });
  /**
   * Warm unassigned email leads: non-archived, non-assigned leads that clicked a link or
   * opened emails 2+ times without replying, or finished a sequence without replying. Surfaces email intent on Calls.
   */
  app.get('/api/projects/:projectId/calls/warm-leads', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const rows = db
      .prepare(
        `SELECT
          l.id AS lead_id,
          l.name,
          l.city,
          l.country,
          l.contact_name,
          l.contact_phone,
          CASE WHEN l.contact_phone = '' THEN COALESCE(
            (SELECT lc.phone FROM lead_contacts lc
             WHERE lc.project_id=l.project_id AND lc.lead_id=l.id AND lc.phone != ''
             ORDER BY lc.id ASC LIMIT 1),
            ''
          ) ELSE '' END AS researched_phone,
          COALESCE(
            (SELECT SUM(o.open_count) FROM funnel_message_opens o
             WHERE o.project_id=l.project_id AND o.lead_id=l.id),
            0
          ) AS open_count,
          (SELECT COUNT(*) FROM email_link_clicks k
           WHERE k.project_id=l.project_id AND k.lead_id=l.id AND k.automatic=0) AS click_count,
          l.score,
          (${stageSql}) AS stage
        FROM leads l
        WHERE l.project_id = ?
          AND l.archived_at IS NULL
          AND l.assigned_to IS NULL
          AND l.outreach_status NOT IN ('REPLIED','INTERESTED','CONVERTED','UNSUBSCRIBED','BOUNCED')
          AND (
            COALESCE(
              (SELECT SUM(o.open_count) FROM funnel_message_opens o
               WHERE o.project_id=l.project_id AND o.lead_id=l.id),
              0
            ) >= 2
            OR EXISTS(
              SELECT 1 FROM email_link_clicks k
              WHERE k.project_id=l.project_id AND k.lead_id=l.id AND k.automatic=0
            )
            OR EXISTS(
              SELECT 1 FROM funnel_enrollments fe
              WHERE fe.project_id=l.project_id AND fe.lead_id=l.id AND fe.status='COMPLETED'
            )
          )
        ORDER BY click_count DESC, open_count DESC, COALESCE(l.score, -1) DESC, l.id DESC
        LIMIT 25`,
      )
      .all(project.id) as Array<Omit<WarmEmailLead, 'reason' | 'stage' | 'locked'> & { stage: string }>;
    const leads: WarmEmailLead[] = rows.map((row) => {
      const stage: Stage = normalizeStageParam(row.stage) ?? defaultStage;
      const locked = !stageOpen(stage);
      const hide = locked && !seesHiddenContacts(req);
      return {
        ...row,
        stage,
        contact_phone: hide ? '' : row.contact_phone,
        researched_phone: hide ? '' : row.researched_phone,
        locked,
        reason:
          row.click_count > 0
            ? 'Clicked a link without replying'
            : row.open_count >= 2
              ? `Opened ${row.open_count}× without replying`
              : 'Email sequence completed',
      };
    });
    res.json({ leads });
  });
  /** A manual call status. Saved as an ordinary call-log entry, so it is in the lead's history. */
  app.post('/api/projects/:projectId/leads/:leadId/call-status', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = db
      .prepare('SELECT id,name FROM leads WHERE id=? AND project_id=?')
      .get(positiveId(req.params.leadId), project.id) as { id: number; name: string } | undefined;
    if (!lead) throw new HttpError(404, 'Lead not found in this project.');
    const input = statusSchema.parse(req.body);
    recordCall(db, project, lead, input, req.user.name, req.user.id);
    res.status(201).json(queueRow(project.id, lead.id, req.viewAs ?? req.user));
  });
}
