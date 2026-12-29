import { salesResponse } from './contact-responses';
import { suggestionFilter, type SuggestionFilter } from '../shared/assistant';
import type { Express } from 'express';
import { z } from 'zod';
import { audit, type DB } from './database';
import { tzSchema } from './lead-filters';
import { readWorkingHours } from './sales';
import { calendarDay, HttpError, positiveId } from './validation';
import { savedWorkspaceZone } from './workspace-profile-schema';
import {
  calendarDayInTimeZone,
  calendarDayPartsInTimeZone,
  dayStartIsoInTimeZone,
  parseTimeZone,
  type ParsedTimeZone,
} from '../shared/lead-filters';
import type { Role } from '../shared/roles';
import { formatSlotInZone } from '../shared/sales';
import {
  taskFilters,
  type DueTaskSummary,
  type TaskCounts,
  type TaskFilter,
  type TaskItem,
  type TaskListResponse,
} from '../shared/tasks';
import type { Project, User } from '../shared/types';

type GetProject = (db: DB, id: number, user: User) => Project;

const ISO_DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseDueAt(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!ISO_DATE_TIME_RE.test(trimmed)) {
    throw new HttpError(400, 'Enter a valid date and time (ISO format).');
  }
  calendarDay.parse(trimmed.slice(0, 10));
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw new HttpError(400, 'Enter a valid date and time.');
  }
  return new Date(ms).toISOString();
}

export function formatTaskDueInZone(dueIso: string | null, tz: ParsedTimeZone): string {
  if (!dueIso) return 'No date';
  if (tz.kind === 'iana') {
    return formatSlotInZone(dueIso, tz.zone);
  }
  const ms = Date.parse(dueIso);
  if (!Number.isFinite(ms)) return dueIso;
  const shifted = new Date(ms + tz.minutes * 60_000);
  const day = shifted.getUTCDate();
  const mon = SHORT_MONTHS[shifted.getUTCMonth()] ?? '';
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${day} ${mon} ${hh}:${mm}`;
}

const createTaskSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Write a task title.')
      .max(160, 'Keep the task title to 160 characters or fewer.'),
    lead_id: z.number().int().positive().nullable().optional(),
    due_at: z.string().nullable().optional(),
    owner_id: z.number().int().positive().optional(),
  })
  .strict();

const editTaskSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Write a task title.')
      .max(160, 'Keep the task title to 160 characters or fewer.')
      .optional(),
    lead_id: z.number().int().positive().nullable().optional(),
    due_at: z.string().nullable().optional(),
    owner_id: z.number().int().positive().optional(),
  })
  .strict();

interface RawTaskRow {
  id: number;
  project_id: number;
  lead_id: number | null;
  lead_name: string | null;
  owner_id: number;
  owner_name: string | null;
  owner_removed_at: string | null;
  title: string;
  due_at: string | null;
  done_at: string | null;
  created_by_id: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

const TASK_SELECT = `
  SELECT t.id, t.project_id, t.lead_id, l.name AS lead_name,
         t.owner_id, a.name AS owner_name, a.removed_at AS owner_removed_at,
         t.title, t.due_at, t.done_at,
         t.created_by_id, t.created_by, t.created_at, t.updated_at
  FROM tasks t
  LEFT JOIN leads l ON l.id = t.lead_id AND l.project_id = t.project_id
  LEFT JOIN accounts a ON a.id = t.owner_id
`;

function serializeTask(row: RawTaskRow, tz: ParsedTimeZone): TaskItem {
  const ownerRemoved = row.owner_removed_at !== null;
  return {
    id: row.id,
    project_id: row.project_id,
    lead_id: row.lead_id ?? null,
    lead_name: row.lead_name ?? null,
    owner_id: row.owner_id,
    owner_name: row.owner_name ?? '',
    owner_removed: ownerRemoved,
    owner_label: ownerRemoved ? 'Owner removed' : (row.owner_name ?? ''),
    title: row.title,
    due_at: row.due_at ?? null,
    due_label: formatTaskDueInZone(row.due_at ?? null, tz),
    done_at: row.done_at ?? null,
    created_by_id: row.created_by_id,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function readTask(db: DB, projectId: number, taskId: number, tz: ParsedTimeZone): TaskItem | null {
  const row = db
    .prepare(`${TASK_SELECT} WHERE t.project_id = ? AND t.id = ?`)
    .get(projectId, taskId) as RawTaskRow | undefined;
  return row ? serializeTask(row, tz) : null;
}

function accountCanReachProject(
  db: DB,
  account: { id: number; role: Role },
  projectId: number,
): boolean {
  if (account.role === 'admin') return true;
  return Boolean(
    db
      .prepare('SELECT 1 FROM project_members WHERE project_id = ? AND account_id = ?')
      .get(projectId, account.id),
  );
}

export function isValidTaskOwner(db: DB, projectId: number, ownerId: number) {
  const account = db
    .prepare('SELECT id, role, active, removed_at FROM accounts WHERE id = ?')
    .get(ownerId) as
    | { id: number; role: Role; active: number; removed_at: string | null }
    | undefined;
  return Boolean(
    account &&
    account.active &&
    account.removed_at === null &&
    accountCanReachProject(db, account, projectId),
  );
}

function assertValidOwner(db: DB, projectId: number, ownerId: number) {
  if (!isValidTaskOwner(db, projectId, ownerId)) {
    throw new HttpError(400, 'Choose an active person on this project.');
  }
}

function assertLeadInProject(db: DB, projectId: number, leadId: number): { id: number; name: string } {
  const lead = db
    .prepare('SELECT id, name FROM leads WHERE id = ? AND project_id = ?')
    .get(leadId, projectId) as { id: number; name: string } | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');
  return lead;
}

function resolveTaskTimeZone(db: DB, rawTz: string | undefined): ParsedTimeZone {
  if (rawTz === undefined || rawTz === '') {
    const defaultTzName = savedWorkspaceZone(db) ?? readWorkingHours(db).time_zone;
    return parseTimeZone(defaultTzName) ?? parseTimeZone('UTC')!;
  }
  const parsed = tzSchema.safeParse(rawTz);
  if (!parsed.success) throw new HttpError(400, 'Unknown timezone.');
  return parsed.data;
}

/** End of the workspace calendar day, including days with a clock change. */
export function taskDayEnd(db: DB, atMs: number, daysAhead: number) {
  const tz = resolveTaskTimeZone(db, undefined);
  const { year, month, day } = calendarDayPartsInTimeZone(atMs, tz, daysAhead);
  return new Date(Date.parse(dayStartIsoInTimeZone(year, month, day, tz, 1)) - 1000).toISOString();
}

/**
 * Small exported source for the Start my day brief (owned by W1-C):
 * returns open tasks owned by `accountId` in `projectId` that are overdue or due later today
 * (excluding tasks linked to archived leads), overdue first then due today (oldest due first).
 * The assistant masks titles before use in the panel and sends only the count to the AI.
 */
export function listDueTasks(
  db: DB,
  projectId: number,
  accountId: number,
  now: number | string | Date = Date.now(),
  reportTotal?: (count: number) => void,
  dayEndIso?: string,
): DueTaskSummary[] {
  const nowMs =
    typeof now === 'number'
      ? now
      : now instanceof Date
        ? now.getTime()
        : Date.parse(now);
  const refMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  let cutoffIso: string;
  if (dayEndIso && Number.isFinite(Date.parse(dayEndIso))) {
    cutoffIso = new Date(Date.parse(dayEndIso)).toISOString();
  } else {
    const tz = resolveTaskTimeZone(db, undefined);
    const todayYmd = calendarDayInTimeZone(refMs, tz, 0);
    const [y, m, d] = todayYmd.split('-').map(Number);
    cutoffIso = dayStartIsoInTimeZone(y, m, d, tz, 1);
  }

  const rows = db
    .prepare(
      `SELECT COUNT(*) OVER () AS total, t.id, t.lead_id, l.name AS lead_name, t.title, t.due_at
       FROM tasks t
       LEFT JOIN leads l ON l.id = t.lead_id AND l.project_id = t.project_id
       WHERE t.project_id = ?
         AND t.owner_id = ?
         AND t.done_at IS NULL
         AND t.due_at IS NOT NULL
         AND julianday(t.due_at) < julianday(?)
         AND (t.lead_id IS NULL OR l.archived_at IS NULL)
       ORDER BY julianday(t.due_at) ASC, t.id ASC
       LIMIT 50`,
    )
    .all(projectId, accountId, cutoffIso) as Array<{
    total: number;
    id: number;
    lead_id: number | null;
    lead_name: string | null;
    title: string;
    due_at: string;
  }>;

  reportTotal?.(rows[0]?.total ?? 0);
  return rows.map((row) => ({
    id: row.id,
    lead_id: row.lead_id ?? null,
    lead_name: row.lead_name ?? null,
    title: row.title,
    due_at: row.due_at,
    overdue: Date.parse(row.due_at) <= refMs,
  }));
}

function taskFocus(focus: SuggestionFilter<'tasks'>, now: number, end: string, lead?: number) {
  const params: (number | string)[] = [new Date(now).toISOString()];
  let sql = ' AND t.done_at IS NULL AND l.archived_at IS NULL AND julianday(t.due_at)';
  if (focus === 'overdue') sql += '<julianday(?)';
  else {
    sql += '>=julianday(?) AND julianday(t.due_at)<julianday(?)';
    params.push(end);
  }
  if (lead) {
    sql += ' AND t.lead_id=?';
    params.push(lead);
  }
  return { sql, params };
}

export function countFocusedTasks(
  db: DB,
  projectId: number,
  owner: number,
  now: number,
  focus: SuggestionFilter<'tasks'>,
  zone?: string,
  lead?: number,
) {
  const tz = resolveTaskTimeZone(db, zone);
  const [y, m, d] = calendarDayInTimeZone(now, tz).split('-').map(Number);
  const { sql, params } = taskFocus(focus, now, dayStartIsoInTimeZone(y, m, d, tz, 1), lead);
  return db
    .prepare(
      `SELECT count(*) FROM tasks t LEFT JOIN leads l ON l.project_id=t.project_id AND l.id=t.lead_id
    WHERE t.project_id=? AND t.owner_id=? ${sql}`,
    )
    .pluck()
    .get(projectId, owner, ...params) as number;
}

/** Open tasks that are overdue or due today: the same tasks Start my day counts. */
export function countDueTasks(
  db: DB,
  projectId: number,
  owner: number,
  now: number,
  zone?: string,
) {
  return (
    countFocusedTasks(db, projectId, owner, now, 'overdue', zone) +
    countFocusedTasks(db, projectId, owner, now, 'due_today', zone)
  );
}

export function visibleTasks(
  db: DB,
  project: Project,
  user: User,
  query: Record<string, unknown>,
  clock: () => number,
  viewAs?: Pick<User, 'id'> | null,
  // The task list page shows at most 500 rows. The assistant counts every task.
  limit: number | null = 500,
): TaskListResponse {
  const rawFilter = typeof query.filter === 'string' ? query.filter.trim() : 'all';
  if (!(taskFilters as readonly string[]).includes(rawFilter)) {
    throw new HttpError(400, 'filter must be one of all, open, overdue, today, upcoming, or done.');
  }
  const filter = rawFilter as TaskFilter;

  const rawTz = typeof query.tz === 'string' ? query.tz : undefined;
  const tz = resolveTaskTimeZone(db, rawTz);
  const tzName = tz.kind === 'iana' ? tz.zone : tz.raw;

  const rawOwnerParam = typeof query.owner_id === 'string' ? query.owner_id.trim() : '';
  let whereOwnerSql = 't.owner_id = ?';
  let whereParams: unknown[] = [project.id, user.id];

  if (rawOwnerParam === 'removed') {
    if (user.role !== 'admin') {
      throw new HttpError(403, 'You can only view your own tasks.');
    }
    whereOwnerSql = 't.done_at IS NULL AND a.removed_at IS NOT NULL';
    whereParams = [project.id];
  } else if (rawOwnerParam) {
    const requestedId = positiveId(rawOwnerParam);
    if (requestedId !== user.id) {
      if (user.role !== 'admin') {
        throw new HttpError(403, 'You can only view your own tasks.');
      }
      const targetAccount = db
        .prepare('SELECT id, role, active, removed_at FROM accounts WHERE id = ?')
        .get(requestedId) as
        | { id: number; role: Role; active: number; removed_at: string | null }
        | undefined;
      if (
        !targetAccount ||
        (targetAccount.removed_at === null &&
          (!targetAccount.active || !accountCanReachProject(db, targetAccount, project.id)))
      ) {
        throw new HttpError(400, 'Choose an active person on this project.');
      }
    }
    whereOwnerSql = 't.owner_id = ?';
    whereParams = [project.id, requestedId];
  } else if (user.role === 'admin') {
    // Manager sees their own tasks plus open tasks left behind by removed members ("Owner removed").
    whereOwnerSql = '(t.owner_id = ? OR (t.done_at IS NULL AND a.removed_at IS NOT NULL))';
    whereParams = [project.id, user.id];
  }

  const nowMs = clock();
  const { dayStartIso, dayEndIso } = taskDay(nowMs, tz);
  const focus = suggestionFilter('tasks', query.focus);
  if (focus) {
    const extra = taskFocus(
      focus,
      nowMs,
      dayEndIso,
      query.lead_id === undefined ? undefined : positiveId(query.lead_id),
    );
    whereOwnerSql = 't.owner_id=?' + extra.sql;
    whereParams = [project.id, (viewAs ?? user).id, ...extra.params];
  }
  const rows = db
    .prepare(
      `${TASK_SELECT}
       WHERE t.project_id = ? AND ${whereOwnerSql}
       ORDER BY
         CASE WHEN t.done_at IS NULL THEN 0 ELSE 1 END ASC,
         CASE WHEN t.done_at IS NULL AND t.due_at IS NULL THEN 1 ELSE 0 END ASC,
         CASE WHEN t.done_at IS NULL THEN julianday(t.due_at) ELSE -julianday(t.done_at) END ASC,
         t.id ASC
       ${limit === null ? '' : 'LIMIT ' + Math.max(1, Math.floor(limit))}`,
    )
    .all(...whereParams) as RawTaskRow[];

  const allTasks = rows.map((row) => serializeTask(row, tz));
  return summarizeTasks(allTasks, filter, tzName, nowMs, dayStartIso, dayEndIso);
}

function taskDay(nowMs: number, tz: ParsedTimeZone) {
  const todayYmd = calendarDayInTimeZone(nowMs, tz, 0);
  const [y, m, d] = todayYmd.split('-').map(Number);
  const dayStartIso = dayStartIsoInTimeZone(y, m, d, tz, 0);
  const dayEndIso = dayStartIsoInTimeZone(y, m, d, tz, 1);
  return { dayStartIso, dayEndIso };
}

function summarizeTasks(
  allTasks: TaskItem[],
  filter: TaskFilter,
  tz: string,
  nowRefMs: number,
  dayStartIso: string,
  dayEndIso: string,
): TaskListResponse {
  const dayStartMs = Date.parse(dayStartIso);
  const dayEndMs = Date.parse(dayEndIso);

  const isOverdue = (t: TaskItem) =>
    t.done_at === null && t.due_at !== null && Date.parse(t.due_at) < nowRefMs;
  const isToday = (t: TaskItem) => {
    if (t.done_at !== null || t.due_at === null) return false;
    const ms = Date.parse(t.due_at);
    return ms >= dayStartMs && ms < dayEndMs;
  };
  const isUpcoming = (t: TaskItem) =>
    t.done_at === null && t.due_at !== null && Date.parse(t.due_at) >= dayEndMs;
  const isNoDate = (t: TaskItem) => t.done_at === null && t.due_at === null;
  const isDone = (t: TaskItem) => t.done_at !== null;
  const isOpen = (t: TaskItem) => t.done_at === null;

  const counts: TaskCounts = {
    overdue: allTasks.filter(isOverdue).length,
    today: allTasks.filter(isToday).length,
    upcoming: allTasks.filter(isUpcoming).length,
    no_date: allTasks.filter(isNoDate).length,
    done: allTasks.filter(isDone).length,
    open: allTasks.filter(isOpen).length,
  };

  let filtered: TaskItem[];
  if (filter === 'overdue') filtered = allTasks.filter(isOverdue);
  else if (filter === 'today') filtered = allTasks.filter(isToday);
  else if (filter === 'upcoming') filtered = allTasks.filter(isUpcoming);
  else if (filter === 'done') {
    filtered = allTasks
      .filter(isDone)
      .sort((a, b) => (b.done_at ?? '').localeCompare(a.done_at ?? '') || b.id - a.id);
  } else if (filter === 'open') filtered = allTasks.filter(isOpen);
  else filtered = allTasks;

  return { tasks: filtered, counts, filter, tz };
}

export function companyTasks(
  db: DB,
  project: Project,
  leadId: number,
  rawTz: string | undefined,
  limit: number | null = 200,
) {
  assertLeadInProject(db, project.id, leadId);
  const tz = resolveTaskTimeZone(db, rawTz);

  const rows = db
    .prepare(
      `${TASK_SELECT}
       WHERE t.project_id = ? AND t.lead_id = ?
       ORDER BY
         CASE WHEN t.done_at IS NULL THEN 0 ELSE 1 END ASC,
         CASE WHEN t.done_at IS NULL AND t.due_at IS NULL THEN 1 ELSE 0 END ASC,
         CASE WHEN t.done_at IS NULL THEN julianday(t.due_at) ELSE -julianday(t.done_at) END ASC,
         t.id ASC
       ${limit === null ? '' : 'LIMIT ' + Math.max(1, Math.floor(limit))}`,
    )
    .all(project.id, leadId) as RawTaskRow[];

  return rows.map((row) => serializeTask(row, tz));
}

export function companyTaskSummary(
  db: DB,
  project: Project,
  leadId: number,
  zone: string,
  now: number,
) {
  // Counts cover every task of the company, not the first page.
  const tasks = companyTasks(db, project, leadId, zone, null);
  const { dayStartIso, dayEndIso } = taskDay(now, resolveTaskTimeZone(db, zone));
  return summarizeTasks(tasks, 'all', zone, now, dayStartIso, dayEndIso);
}

export function editableTask(db: DB, projectId: number, taskId: number, user: User, tz = resolveTaskTimeZone(db, undefined)) {
  const task = readTask(db, projectId, taskId, tz);
  if (!task) throw new HttpError(404, 'Task not found.');
  if (user.role !== 'admin' && task.owner_id !== user.id)
    throw new HttpError(403, 'Only the task owner or a Manager can change this task.');
  return task;
}

export function installTasks(
  app: Express,
  db: DB,
  getProject: GetProject,
  clock: () => number = Date.now,
) {
  const nowIso = () => new Date(clock()).toISOString();

  // 1. GET /api/projects/:projectId/my-tasks (list mine; filters: overdue, today, upcoming, done, open, all)
  // For Managers, default listing also surfaces open tasks whose owner was removed ("Owner removed");
  // Manager can also filter by owner_id=removed or a specific account id.
  app.get('/api/projects/:projectId/my-tasks', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    // The top bar needs only the number, not the tasks.
    if (req.query.count === 'due') {
      const viewer = req.viewAs ?? req.user;
      const zone = typeof req.query.tz === 'string' ? req.query.tz : undefined;
      // View as shows what that person would see, so a project they cannot open counts nothing.
      const due = accountCanReachProject(db, viewer, project.id)
        ? countDueTasks(db, project.id, viewer.id, clock(), zone)
        : 0;
      res.json({ due });
      return;
    }
    res.json(visibleTasks(db, project, req.user, req.query, clock, req.viewAs));
  });

  // 2. GET /api/projects/:projectId/leads/:leadId/tasks (list for a company; visible to everyone in project)
  app.get('/api/projects/:projectId/leads/:leadId/tasks', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const rawTz = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    res.json(companyTasks(db, project, leadId, rawTz));
  });

  // 3. POST /api/projects/:projectId/my-tasks (create)
  app.post('/api/projects/:projectId/my-tasks', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.status(201).json(createTask(project, req.user, req.body));
  });

  function createTask(project: Project, user: User, body: unknown) {
    const input = createTaskSchema.parse(body ?? {});
    const dueAt = parseDueAt(input.due_at) ?? null;
    const tz = resolveTaskTimeZone(db, undefined);

    let ownerId = user.id;
    if (input.owner_id !== undefined && input.owner_id !== user.id) {
      if (user.role !== 'admin') {
        throw new HttpError(403, 'Only a Manager can assign tasks to someone else.');
      }
      assertValidOwner(db, project.id, input.owner_id);
      ownerId = input.owner_id;
    }

    return db.transaction(() => {
      let leadName: string | null = null;
      const leadId = input.lead_id ?? null;
      if (leadId !== null) {
        leadName = assertLeadInProject(db, project.id, leadId).name;
      }

      const stamp = nowIso();
      const id = Number(
        db
          .prepare(
            `INSERT INTO tasks
              (project_id, lead_id, owner_id, title, due_at, done_at, created_by_id, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
          )
          .run(project.id, leadId, ownerId, input.title, dueAt, user.id, user.name, stamp, stamp)
          .lastInsertRowid,
      );

      audit(
        db,
        project.id,
        user.name,
        'task.created',
        leadName ? `Task #${id} on ${leadName}` : `Task #${id}`,
      );
      return readTask(db, project.id, id, tz)!;
    })();
  }

  // 4. PATCH /api/projects/:projectId/my-tasks/:taskId (edit)
  app.patch('/api/projects/:projectId/my-tasks/:taskId', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const taskId = positiveId(req.params.taskId);
    res.json(updateTask(project, req.user, taskId, req.body));
  });
  function updateTask(project: Project, user: User, taskId: number, body: unknown) {
    const input = editTaskSchema.parse(body ?? {});
    const parsedDue = parseDueAt(input.due_at);
    const tz = resolveTaskTimeZone(db, undefined);

    const updated = db.transaction(() => {
      const existing = editableTask(db, project.id, taskId, user, tz);

      let nextOwnerId = existing.owner_id;
      if (input.owner_id !== undefined && input.owner_id !== existing.owner_id) {
        if (user.role !== 'admin') {
          throw new HttpError(403, 'Only a Manager can reassign tasks.');
        }
        assertValidOwner(db, project.id, input.owner_id);
        nextOwnerId = input.owner_id;
      }

      let nextLeadId = existing.lead_id;
      if (input.lead_id !== undefined) {
        if (input.lead_id !== null) {
          assertLeadInProject(db, project.id, input.lead_id);
        }
        nextLeadId = input.lead_id;
      }

      // Moving the task must not reveal its hidden title on an open company or a personal list.
      if (user.role === 'sales' && existing.lead_id && nextLeadId !== existing.lead_id &&
          input.title === undefined &&
          salesResponse(db, project.id, existing.title, existing.lead_id) !== existing.title)
        throw new HttpError(409, 'Enter a new title before moving a task with hidden contact details.');
      const nextTitle = input.title !== undefined ? input.title : existing.title;
      const nextDueAt = parsedDue !== undefined ? parsedDue : existing.due_at;
      const stamp = nowIso();

      db.prepare(
        `UPDATE tasks
           SET email_activity = CASE WHEN lead_id IS ? THEN email_activity END,
               title = ?, lead_id = ?, owner_id = ?, due_at = ?, updated_at = ?
           WHERE id = ? AND project_id = ?`,
      ).run(nextLeadId, nextTitle, nextLeadId, nextOwnerId, nextDueAt, stamp, existing.id, project.id);

      audit(db, project.id, user.name, 'task.updated', `Task #${existing.id}`);
      return readTask(db, project.id, existing.id, tz)!;
    })();

    return updated;
  }
  // 5. POST /api/projects/:projectId/my-tasks/:taskId/complete
  app.post('/api/projects/:projectId/my-tasks/:taskId/complete', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const taskId = positiveId(req.params.taskId);
    res.json(setTaskDone(project, req.user, taskId, true));
  });

  // 6. POST /api/projects/:projectId/my-tasks/:taskId/reopen
  app.post('/api/projects/:projectId/my-tasks/:taskId/reopen', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const taskId = positiveId(req.params.taskId);
    res.json(reopenTask(project, req.user, taskId));
  });

  function reopenTask(project: Project, user: User, taskId: number) {
    return setTaskDone(project, user, taskId, false);
  }
  function setTaskDone(
    project: Project,
    user: User,
    taskId: number,
    done: boolean,
    completedAt?: string,
  ) {
    const tz = resolveTaskTimeZone(db, undefined);
    return db.transaction(() => {
      const existing = editableTask(db, project.id, taskId, user, tz);
      if ((existing.done_at !== null) !== done) {
        if (
          !done &&
          db
            .prepare(
              `
          SELECT 1 FROM tasks t JOIN tasks other
            ON other.project_id=t.project_id AND other.lead_id=t.lead_id
            AND other.email_activity IS NOT NULL AND other.done_at IS NULL
          WHERE t.project_id=? AND t.id=? AND t.email_activity IS NOT NULL`,
            )
            .get(project.id, taskId)
        )
          throw new HttpError(
            409,
            'This company already has an open email follow-up task.',
          );
        const stamp = nowIso();
        db.prepare(
          'UPDATE tasks SET done_at = ?, updated_at = ? WHERE id = ? AND project_id = ?',
        ).run(done ? (completedAt ?? stamp) : null, stamp, existing.id, project.id);
        audit(
          db,
          project.id,
          user.name,
          done ? 'task.completed' : 'task.reopened',
          `Task #${existing.id}`,
        );
      }
      return readTask(db, project.id, existing.id, tz)!;
    })();
  }

  // 7. DELETE /api/projects/:projectId/my-tasks/:taskId
  app.delete('/api/projects/:projectId/my-tasks/:taskId', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const taskId = positiveId(req.params.taskId);
    deleteTask(project, req.user, taskId);
    res.json({ deleted: true, id: taskId });
  });

  function deleteTask(project: Project, user: User, taskId: number) {
    const tz = resolveTaskTimeZone(db, undefined);

    db.transaction(() => {
      const existing = editableTask(db, project.id, taskId, user, tz);

      db.prepare('DELETE FROM tasks WHERE id = ? AND project_id = ?').run(existing.id, project.id);
      audit(db, project.id, user.name, 'task.deleted', `Task #${existing.id}`);
    })();
  }

  return { createTask, updateTask, reopenTask, setTaskDone, deleteTask };

}
