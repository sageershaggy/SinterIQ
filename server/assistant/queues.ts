import type { DB } from '../database';
import { priorEmailLeadsSql } from '../first-email-guards';
import { countInboxWaiting } from '../inbox';
import { leadOrder, staleSql } from '../lead-filters';
import { listSalesLeads } from '../sales';
import {
  assignedSql,
  checkOrder,
  countBdaCallsDue,
  handOverOrder,
  handOverSql,
  noPersonSql,
  qualifiedSql,
  readyOrder,
  salesTasks,
} from '../today';
import type { Role } from '../../shared/roles';
import type { SalesLeadRow } from '../../shared/sales';
import type { Project } from '../../shared/types';

export interface QueueHead {
  count: number;
  first: { lead_id: number; name: string } | null;
}

export interface DayQueues {
  companies: number;
  inbox_waiting: number;
  bda?: {
    to_hand_over: QueueHead;
    calls_due: number;
    review_check: QueueHead;
    first_email: QueueHead;
    choose_brand: QueueHead;
    to_check: QueueHead;
  };
  sales?: {
    overdue: QueueHead & { at: string | null };
    later_today: QueueHead & { at: string | null };
    take: QueueHead;
    book: QueueHead;
    offer: QueueHead;
  };
  manager?: {
    waiting_for_sales: QueueHead;
    no_person: QueueHead;
    slowest_bda: { account_id: number; name: string; count: number; oldest: string } | null;
  };
}

function salesHead(rows: SalesLeadRow[]): QueueHead {
  const first = rows[0];
  return {
    count: rows.length,
    first: first ? { lead_id: first.lead_id, name: first.name } : null,
  };
}

function callHead(rows: SalesLeadRow[]) {
  return { ...salesHead(rows), at: rows[0]?.open_call?.scheduled_at ?? null };
}

function currentCheckSql(project: Project) {
  return project.active_version === null
    ? '0'
    : `(l.latest_run_id IS NOT NULL AND NOT ${staleSql(project)})`;
}

/** Bind the project id for the delivery history. */
export function firstEmailReadySql(project: Project) {
  return `${qualifiedSql} AND ${currentCheckSql(project)} AND l.status = 'QUALIFIED'
    AND l.id NOT IN (${priorEmailLeadsSql})`;
}

export function readDayQueues(
  db: DB,
  project: Project,
  person: { id: number; role: Role },
  window: { now: number; dayStart: string; dayEnd: string; today: string },
): DayQueues {
  const active = 'l.project_id = ? AND l.archived_at IS NULL';
  const companies = db
    .prepare(`SELECT COUNT(*) FROM leads l WHERE ${active}`)
    .pluck()
    .get(project.id) as number;
  const inbox_waiting = countInboxWaiting(db, project.id, person);
  const base = { companies, inbox_waiting };

  // Count the full queue before taking its first company.
  function head(condition: string, order: string, ...params: number[]): QueueHead {
    const row = db
      .prepare(
        `SELECT COUNT(*) OVER () AS count, l.id AS lead_id, l.name
         FROM leads l WHERE ${active} AND ${condition}
         ORDER BY ${order} LIMIT 1`,
      )
      .get(project.id, ...params) as { count: number; lead_id: number; name: string } | undefined;
    return row
      ? { count: row.count, first: { lead_id: row.lead_id, name: row.name } }
      : { count: 0, first: null };
  }

  const current = currentCheckSql(project);
  const unchecked = `${assignedSql} AND NOT ${current}`;
  if (person.role === 'researcher') {
    const mine = 'l.assigned_to = ?';
    const ready = `${mine} AND ${firstEmailReadySql(project)}`;
    return {
      ...base,
      bda: {
        to_hand_over: head(`${mine} AND ${handOverSql}`, handOverOrder, person.id),
        calls_due: countBdaCallsDue(db, project.id, person.id, window.today),
        review_check: head(`${mine} AND ${assignedSql} AND ${current}`, checkOrder, person.id),
        first_email: head(`${ready} AND l.brand_id IS NOT NULL`, readyOrder, person.id, project.id),
        choose_brand: head(`${ready} AND l.brand_id IS NULL`, readyOrder, person.id, project.id),
        to_check: head(`${mine} AND ${unchecked}`, checkOrder, person.id),
      },
    };
  }

  const { rows } = listSalesLeads(db, project.id, { clock: () => window.now });
  if (person.role === 'admin') {
    const slowest = db
      .prepare(
        `SELECT a.id AS account_id, a.name, COUNT(*) OVER (PARTITION BY a.id) AS count,
                COALESCE(NULLIF(l.assigned_at, ''), l.created_at) AS oldest
         FROM leads l
         JOIN accounts a ON a.id = l.assigned_to
         JOIN project_members m ON m.project_id = l.project_id AND m.account_id = a.id
         WHERE ${active} AND ${unchecked}
           AND a.role = 'researcher' AND a.active = 1 AND a.removed_at IS NULL
         ORDER BY julianday(oldest), a.id, l.id LIMIT 1`,
      )
      .get(project.id) as NonNullable<DayQueues['manager']>['slowest_bda'] | undefined;
    return {
      ...base,
      manager: {
        waiting_for_sales: salesHead(rows.filter((row) => row.step === 'new')),
        no_person: head(noPersonSql, leadOrder('queue')),
        slowest_bda: slowest ?? null,
      },
    };
  }

  const { new_leads, to_schedule, offers_waiting, calls } = salesTasks(rows, person.id);
  const end = Date.parse(window.dayEnd);
  const overdue = calls.filter((row) => Date.parse(row.open_call.scheduled_at) < window.now);
  const later = calls.filter((row) => {
    const time = Date.parse(row.open_call.scheduled_at);
    return time >= window.now && time < end;
  });
  return {
    ...base,
    sales: {
      overdue: callHead(overdue),
      later_today: callHead(later),
      take: salesHead(new_leads),
      book: salesHead(to_schedule),
      offer: salesHead(offers_waiting),
    },
  };
}
