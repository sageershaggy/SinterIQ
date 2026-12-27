import { listDueTasks } from './tasks';
import { countInboxWaiting } from './inbox';
import type { Express } from 'express';
import { latestCallSql } from './calls';
import type { DB } from './database';
import { savedWorkspaceZone } from './workspace-profile-schema';
import { leadOrder, tzSchema } from './lead-filters';
import { listSalesLeads } from './sales';
import { stageSql } from './stage-sql';
import { potentialPartnerSql } from './potential-partners';
import { teamActivity } from './team-activity';
import { HttpError, positiveId } from './validation';
import {
  UTC_TIME_ZONE,
  calendarDayInTimeZone,
  dayStartIsoInTimeZone,
} from '../shared/lead-filters';
import type { Role } from '../shared/roles';
import type { SalesCall, SalesLeadRow } from '../shared/sales';
import { defaultStage, normalizeStageParam, stages, type Stage } from '../shared/stages';
import type { TeamActivityRow } from '../shared/team-activity';
import {
  todayTaskActionLabel,
  type BdaToday,
  type ManagerToday,
  type SalesToday,
  type TodayBrand,
  type TodayData,
  type TodayNoPersonRow,
  type TodayPerson,
  type TodayTaskRow,
} from '../shared/today';
import type { Lead, Project, User } from '../shared/types';

type GetProject = (db: DB, id: number, user: User) => Project;

const INTERESTED_TARGET_KEY = 'today_interested_target';
const DEFAULT_INTERESTED_TARGET = 3;

// Today shows up to 50 rows. The assistant uses the same conditions over the full queues.
export const noPersonSql = `l.assigned_to IS NULL AND (${stageSql}) = 'NEW' AND NOT ${potentialPartnerSql}`;
export const handOverSql = `(${stageSql}) IN ('REPLIED', 'AUDIT_SENT') AND NOT ${potentialPartnerSql}
  AND NOT EXISTS (
    SELECT 1 FROM sales_handoffs h WHERE h.project_id = l.project_id AND h.lead_id = l.id
  )`;
export const handOverOrder = 'julianday(l.updated_at) DESC, l.id DESC';
export const assignedSql = `(${stageSql}) = 'ASSIGNED' AND l.contact_status NOT IN ('FINDING','NEEDS_AI') AND NOT ${potentialPartnerSql}`;
export const checkOrder = `l.came_to_us_at IS NULL, l.came_to_us_at ASC,
  (l.assigned_at IS NULL), julianday(l.assigned_at) ASC, l.id ASC`;
export const qualifiedSql = `(${stageSql}) = 'QUALIFIED' AND NOT ${potentialPartnerSql}`;
export const readyOrder = '(l.score IS NULL), l.score DESC, l.id ASC';

export function countBdaCallsDue(db: DB, projectId: number, accountId: number, today: string) {
  return db
    .prepare(
      `SELECT COUNT(*) FROM leads l
       JOIN call_logs c ON c.id = ${latestCallSql}
       WHERE l.project_id = ? AND l.archived_at IS NULL AND l.assigned_to = ?
         AND c.next_action_at IS NOT NULL AND c.next_action_at <= ?`,
    )
    .pluck()
    .get(projectId, accountId, today) as number;
}

export function salesTasks(rows: SalesLeadRow[], accountId: number) {
  return {
    new_leads: rows.filter((row) => row.step === 'new'),
    to_schedule: rows.filter((row) => row.step === 'schedule' && row.owner?.id === accountId),
    offers_waiting: rows.filter((row) => row.step === 'offer' && row.owner?.id === accountId),
    calls: rows
      .filter(
        (row): row is SalesLeadRow & { open_call: SalesCall } =>
          row.open_call?.status === 'SCHEDULED' && row.open_call.caller_id === accountId,
      )
      .sort((a, b) => a.open_call.scheduled_at.localeCompare(b.open_call.scheduled_at)),
  };
}

export function readInterestedTarget(db: DB): number {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(INTERESTED_TARGET_KEY) as { value: string } | undefined;
  if (!row) return DEFAULT_INTERESTED_TARGET;
  const n = Number(row.value);
  return Number.isInteger(n) && n >= 1 && n <= 100 ? n : DEFAULT_INTERESTED_TARGET;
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

function readBrandMap(db: DB): Map<number, TodayBrand> {
  const rows = db
    .prepare('SELECT id, name, colour FROM brands')
    .all() as Array<{ id: number; name: string; colour: string }>;
  return new Map(rows.map((row) => [row.id, { id: row.id, name: row.name, colour: row.colour }]));
}

function isCurrentCheck(
  row: {
    latest_run_id: number | null;
    training_version: number | null;
    qualified_revision: number | null;
    revision: number;
  },
  project: Project,
): boolean {
  if (row.latest_run_id === null) return false;
  return (
    project.active_version !== null &&
    row.training_version === project.active_version &&
    row.qualified_revision === row.revision &&
    project.revision === project.trained_revision
  );
}

function countInterestedInWindow(
  db: DB,
  projectId: number,
  fromIso: string,
  toExclusiveIso: string,
): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM sales_handoffs h
       JOIN leads l ON l.id = h.lead_id AND l.project_id = h.project_id
       WHERE h.project_id = ?
         AND l.archived_at IS NULL
         AND julianday(h.given_at) >= julianday(?)
         AND julianday(h.given_at) < julianday(?)`,
    )
    .get(projectId, fromIso, toExclusiveIso) as { n: number };
  return row.n;
}

interface RawLeadTaskRow {
  lead_id: number;
  name: string;
  stage: string;
  assigned_to: number | null;
  latest_run_id: number | null;
  training_version: number | null;
  qualified_revision: number | null;
  revision: number;
  score: number | null;
  brand_id: number | null;
  created_via: Lead['created_via'];
  industry: string;
  city: string;
  country: string;
  created_at: string;
  has_handoff: number;
}

function toTaskRow(
  raw: RawLeadTaskRow,
  project: Project,
  brandMap: Map<number, TodayBrand>,
): TodayTaskRow {
  const stage: Stage = normalizeStageParam(raw.stage) ?? defaultStage;
  const has_check = isCurrentCheck(raw, project);
  const has_handoff = Boolean(raw.has_handoff);
  const brand = raw.brand_id !== null ? (brandMap.get(raw.brand_id) ?? null) : null;
  return {
    lead_id: raw.lead_id,
    name: raw.name,
    stage,
    assigned_to: raw.assigned_to,
    has_check,
    score: raw.score ?? null,
    brand_id: raw.brand_id ?? null,
    brand,
    has_handoff,
    created_via: raw.created_via ?? null,
    industry: raw.industry,
    city: raw.city,
    country: raw.country,
    next_action_label: todayTaskActionLabel({
      stage,
      has_check,
      brand_id: raw.brand_id ?? null,
      has_handoff,
    }),
  };
}

/**
 * Compute Today data for a project and viewer (`GET /api/projects/:projectId/today?tz=&person=`).
 *
 * Read-only. A person sees their own day; only an administrator may pass another person's id,
 * and only for an active account that reaches this project. All per-person daily counts come
 * from `teamActivity` for one day in the viewer's time zone so Today and Team activity agree.
 */
export function readToday(
  db: DB,
  project: Project,
  viewer: User,
  options: { person?: string; tz?: string },
  clock: () => number = Date.now,
): TodayData {
  const rawPerson = typeof options.person === 'string' ? options.person.trim() : '';
  let target: TodayPerson = {
    id: viewer.id,
    name: viewer.name,
    role: viewer.role,
  };

  if (rawPerson) {
    if (!/^[1-9]\d*$/.test(rawPerson)) {
      if (viewer.role !== 'admin') {
        throw new HttpError(403, 'You can only see your own day.');
      }
      throw new HttpError(400, 'That person does not work in this project.');
    }
    const personId = Number(rawPerson);
    if (personId !== viewer.id) {
      if (viewer.role !== 'admin') {
        throw new HttpError(403, 'You can only see your own day.');
      }
      const account = db
        .prepare('SELECT id, name, role, active, removed_at FROM accounts WHERE id = ?')
        .get(personId) as
        | { id: number; name: string; role: Role; active: number; removed_at: string | null }
        | undefined;
      if (
        !account ||
        !account.active ||
        account.removed_at !== null ||
        !accountCanReachProject(db, account, project.id)
      ) {
        throw new HttpError(400, 'That person does not work in this project.');
      }
      target = { id: account.id, name: account.name, role: account.role };
    }
  }

  const tzParsed = tzSchema.safeParse(
    typeof options.tz === 'string' ? options.tz : savedWorkspaceZone(db),
  );
  const tz = tzParsed.success ? tzParsed.data : UTC_TIME_ZONE;
  const nowMs = clock();
  const today = calendarDayInTimeZone(nowMs, tz, 0);
  const [y, m, d] = today.split('-').map(Number);
  const dayStartIso = dayStartIsoInTimeZone(y, m, d, tz, 0);
  const dayEndIso = dayStartIsoInTimeZone(y, m, d, tz, 1);
  // The same access check and local day as the rest of this person's Today response.
  let totalDue = 0;
  const due = listDueTasks(db, project.id, target.id, nowMs, count => { totalDue = count; }, dayEndIso);
  const priorities = {
    due_tasks: {total: totalDue, rows: due.slice(0, 5)},
    replies_waiting: countInboxWaiting(db, project.id, target),
    unassigned_count: (db.prepare(
      'SELECT COUNT(*) AS n FROM leads WHERE project_id=? AND assigned_to IS NULL AND archived_at IS NULL',
    ).get(project.id) as {n:number}).n,
  };
  const monthStartIso = dayStartIsoInTimeZone(y, m, 1, tz, 0);
  const nextMonthY = m === 12 ? y + 1 : y;
  const nextMonthM = m === 12 ? 1 : m + 1;
  const monthEndIso = dayStartIsoInTimeZone(nextMonthY, nextMonthM, 1, tz, 0);

  // One call to teamActivity for today in this project, indexed by account_id.
  const activityRows = teamActivity(
    db,
    { from: today, to: today, tz: tz.raw, project_id: String(project.id) },
    nowMs,
  );
  const activityById = new Map<number, TeamActivityRow>(
    activityRows.map((row) => [row.account_id, row]),
  );

  const checkCounts = new Map<number, number>();
  if (target.role !== 'sales') {
    const counts = db.prepare(`SELECT l.assigned_to,COUNT(*) AS total FROM leads l
      WHERE l.project_id=? AND l.archived_at IS NULL AND l.assigned_to IS NOT NULL
        AND ${assignedSql} GROUP BY l.assigned_to`).all(project.id) as {assigned_to:number;total:number}[];
    for (const row of counts) checkCounts.set(row.assigned_to, row.total);
  }

  if (target.role === 'admin') {
    const strip = Object.fromEntries(stages.map((s) => [s, 0])) as Record<Stage, number>;
    const stripRows = db
      .prepare(
        `SELECT stage, COUNT(*) AS n
         FROM (
           SELECT (${stageSql}) AS stage
           FROM leads l
           WHERE l.project_id = ? AND l.archived_at IS NULL
         )
         GROUP BY stage`,
      )
      .all(project.id) as Array<{ stage: string; n: number }>;
    for (const row of stripRows) {
      const mapped = normalizeStageParam(row.stage) ?? defaultStage;
      strip[mapped] = (strip[mapped] ?? 0) + row.n;
    }

    const brandMap = readBrandMap(db);
    const noPersonTotal = (
      db
        .prepare(
          `SELECT COUNT(*) AS n
           FROM leads l
           WHERE l.project_id = ?
             AND l.archived_at IS NULL
             AND ${noPersonSql}`,
        )
        .get(project.id) as { n: number }
    ).n;
    const noPersonRaw = db
      .prepare(
        `SELECT
           l.id AS lead_id,
           l.name,
           (${stageSql}) AS stage,
           l.assigned_to,
           l.latest_run_id,
           l.training_version,
           l.qualified_revision,
           l.revision,
           l.score,
           l.brand_id,
           l.created_via,
           l.industry,
           l.city,
           l.country,
           l.created_at,
           0 AS has_handoff
         FROM leads l
         WHERE l.project_id = ?
           AND l.archived_at IS NULL
           AND ${noPersonSql}
         ORDER BY ${leadOrder('queue')}
         LIMIT 50`,
      )
      .all(project.id) as RawLeadTaskRow[];
    const noPersonRows: TodayNoPersonRow[] = noPersonRaw.map((raw) => ({
      lead_id: raw.lead_id,
      name: raw.name,
      stage: normalizeStageParam(raw.stage) ?? defaultStage,
      created_via: raw.created_via ?? null,
      industry: raw.industry,
      city: raw.city,
      country: raw.country,
      score: raw.score ?? null,
      has_check: isCurrentCheck(raw, project),
      brand: raw.brand_id !== null ? (brandMap.get(raw.brand_id) ?? null) : null,
      created_at: raw.created_at,
    }));

    const interested_today = countInterestedInWindow(db, project.id, dayStartIso, dayEndIso);
    const interested_month = countInterestedInWindow(
      db,
      project.id,
      monthStartIso,
      monthEndIso,
    );
    const interested_target = readInterestedTarget(db);

    const bdaMembers = db
      .prepare(
        `SELECT a.id, a.name
         FROM accounts a
         JOIN project_members m ON m.account_id = a.id AND m.project_id = ?
         WHERE a.role = 'researcher' AND a.active = 1 AND a.removed_at IS NULL
         ORDER BY a.name COLLATE NOCASE, a.id`,
      )
      .all(project.id) as Array<{ id: number; name: string }>;
    const bda = bdaMembers.map((member) => {
      const act = activityById.get(member.id);
      return {
        account_id: member.id,
        name: member.name,
        emails: act?.emails_sent ?? 0,
        calls: act?.calls ?? 0,
        checked: act?.checked ?? 0,
        to_check: checkCounts.get(member.id) ?? 0,
        given_to_sales: act?.given_to_sales ?? 0,
      };
    });

    const salesMembers = db
      .prepare(
        `SELECT a.id, a.name
         FROM accounts a
         JOIN project_members m ON m.account_id = a.id AND m.project_id = ?
         WHERE a.role = 'sales' AND a.active = 1 AND a.removed_at IS NULL
         ORDER BY a.name COLLATE NOCASE, a.id`,
      )
      .all(project.id) as Array<{ id: number; name: string }>;
    const salesList = listSalesLeads(db, project.id, { filterOwnerId: null, clock });

    const wonByOwner = new Map<number, number>();
    const wonRows = db
      .prepare(
        `SELECT d.owner_id AS account_id, COUNT(*) AS n
         FROM opportunities d
         JOIN leads l ON l.id = d.lead_id AND l.project_id = d.project_id
         WHERE d.project_id = ?
           AND d.stage = 'WON'
           AND l.archived_at IS NULL
           AND d.owner_id IS NOT NULL
           AND julianday(d.closed_at) >= julianday(?)
           AND julianday(d.closed_at) < julianday(?)
         GROUP BY d.owner_id`,
      )
      .all(project.id, monthStartIso, monthEndIso) as Array<{ account_id: number; n: number }>;
    for (const row of wonRows) wonByOwner.set(row.account_id, row.n);

    const sales = salesMembers.map((member) => {
      const act = activityById.get(member.id);
      let to_schedule = 0;
      let booked = 0;
      let offers = 0;
      for (const row of salesList.rows) {
        if (row.owner?.id !== member.id) continue;
        if (row.step === 'schedule') to_schedule++;
        else if (row.step === 'call') booked++;
        else if (row.step === 'offer') offers++;
      }
      return {
        account_id: member.id,
        name: member.name,
        calls_made: act?.calls ?? 0,
        to_schedule,
        booked,
        offers,
        won: wonByOwner.get(member.id) ?? 0,
      };
    });

    const body: ManagerToday = {
      kind: 'manager',
      project_id: project.id,
      today,
      tz: tz.raw,
      person: target,
      ...priorities,
      strip,
      no_person: { total: noPersonTotal, rows: noPersonRows },
      interested_today,
      interested_month,
      interested_target,
      bda,
      sales,
      sales_waiting: salesList.counts.new,
    };
    return body;
  }

  if (target.role === 'researcher') {
    const act = activityById.get(target.id);
    const calls_due = countBdaCallsDue(db, project.id, target.id, today);

    const brandMap = readBrandMap(db);
    const taskSelect = `SELECT
      l.id AS lead_id,
      l.name,
      (${stageSql}) AS stage,
      l.assigned_to,
      l.latest_run_id,
      l.training_version,
      l.qualified_revision,
      l.revision,
      l.score,
      l.brand_id,
      l.created_via,
      l.industry,
      l.city,
      l.country,
      l.created_at,
      EXISTS (
        SELECT 1 FROM sales_handoffs h
        WHERE h.project_id = l.project_id AND h.lead_id = l.id
      ) AS has_handoff
    FROM leads l`;

    const giveTotal = (
      db
        .prepare(
          `SELECT COUNT(*) AS n
           FROM leads l
           WHERE l.project_id = ?
             AND l.archived_at IS NULL
             AND l.assigned_to = ?
             AND ${handOverSql}`,
        )
        .get(project.id, target.id) as { n: number }
    ).n;
    const giveRaw = db
      .prepare(
        `${taskSelect}
         WHERE l.project_id = ?
           AND l.archived_at IS NULL
           AND l.assigned_to = ?
           AND ${handOverSql}
         ORDER BY ${handOverOrder}
         LIMIT 50`,
      )
      .all(project.id, target.id) as RawLeadTaskRow[];

    const waiting_check = checkCounts.get(target.id) ?? 0;
    const checkRaw = db
      .prepare(
        `${taskSelect}
         WHERE l.project_id = ?
           AND l.archived_at IS NULL
           AND l.assigned_to = ?
           AND ${assignedSql}
         ORDER BY ${checkOrder}
         LIMIT 50`,
      )
      .all(project.id, target.id) as RawLeadTaskRow[];

    const ready_first_email = act?.owned_by_status.QUALIFIED ?? 0;
    const readyRaw = db
      .prepare(
        `${taskSelect}
         WHERE l.project_id = ?
           AND l.archived_at IS NULL
           AND l.assigned_to = ?
           AND ${qualifiedSql}
         ORDER BY ${readyOrder}
         LIMIT 50`,
      )
      .all(project.id, target.id) as RawLeadTaskRow[];

    const interested_today = countInterestedInWindow(db, project.id, dayStartIso, dayEndIso);
    const interested_month = countInterestedInWindow(
      db,
      project.id,
      monthStartIso,
      monthEndIso,
    );
    const interested_target = readInterestedTarget(db);

    const body: BdaToday = {
      kind: 'bda',
      project_id: project.id,
      today,
      tz: tz.raw,
      person: target,
      ...priorities,
      emails_today: act?.emails_sent ?? 0,
      calls_today: act?.calls ?? 0,
      calls_due,
      checked_today: act?.checked ?? 0,
      waiting_check,
      ready_first_email,
      interested_today,
      interested_month,
      interested_target,
      tasks: {
        give_to_sales: {
          total: giveTotal,
          rows: giveRaw.map((row) => toTaskRow(row, project, brandMap)),
        },
        check: {
          total: waiting_check,
          rows: checkRaw.map((row) => toTaskRow(row, project, brandMap)),
        },
        ready: {
          total: ready_first_email,
          rows: readyRaw.map((row) => toTaskRow(row, project, brandMap)),
        },
      },
    };
    return body;
  }

  // Sales role: reuse 1.9's listSalesLeads so step rules never diverge.
  const act = activityById.get(target.id);
  const salesList = listSalesLeads(db, project.id, { filterOwnerId: null, clock });
  const dayStartMs = Date.parse(dayStartIso);
  const dayEndMs = Date.parse(dayEndIso);

  const { new_leads, to_schedule, offers_waiting, calls } = salesTasks(salesList.rows, target.id);
  const calls_today = calls.filter((row) => {
    const ms = Date.parse(row.open_call.scheduled_at);
    return Number.isFinite(ms) && ms >= dayStartMs && ms < dayEndMs;
  });

  const body: SalesToday = {
    kind: 'sales',
    ...priorities,
    project_id: project.id,
    today,
    tz: tz.raw,
    person: target,
    new_leads_count: new_leads.length,
    to_schedule_count: to_schedule.length,
    calls_due_today_count: calls_today.length,
    calls_made_today: act?.calls ?? 0,
    offers_waiting_count: offers_waiting.length,
    new_leads,
    calls_today,
    to_schedule,
    offers_waiting,
    sales_today_day: salesList.today,
    working_hours: salesList.working_hours,
    currencies: salesList.currencies,
    sales_people: salesList.sales_people,
  };
  return body;
}

export function installToday(
  app: Express,
  db: DB,
  getProject: GetProject,
  clock: () => number = Date.now,
) {
  app.get('/api/projects/:projectId/today', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const body = readToday(
      db,
      project,
      req.user,
      {
        person: typeof req.query.person === 'string' ? req.query.person : undefined,
        tz: typeof req.query.tz === 'string' ? req.query.tz : undefined,
      },
      clock,
    );
    res.json(body);
  });
}
