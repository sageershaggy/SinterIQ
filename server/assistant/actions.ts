import { salesResponse } from '../contact-responses';
import { failureCode } from './audit';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { calendarDayInWorkingHours } from '../../shared/sales';
import { outreachAddresses } from '../outreach-address';
import type { Lead, Project, User } from '../../shared/types';
import { applyAssignment, applyShares } from '../assign';
import { listBdaPeople, openCheckCounts } from '../assign-even';
import { hash, type DB } from '../database';
import { leadOrder } from '../lead-filters';
import {
  listSalesLeads,
  listSalesPeople,
  readWorkingHours,
  salesNewSql,
  setSalesOwner,
} from '../sales';
import { stageOpen } from '../gate';
import { currentStage } from '../stages';
import { stageSql } from '../stage-sql';
import { potentialPartnerSql } from '../potential-partners';
import { noPersonSql } from '../today';
import { HttpError } from '../validation';

import { applyChange, type ChangeContext, type ChangePlan } from './changes';
import { companyCard, type CompanyPlan } from './company-actions';
import { canUndo, rememberUndo, undoChange, type Compensation, type Undo } from './undo';
import { requireSendEnabled, toolsEnabled } from './guard';

export type Plan = (AssignPlan | ChangePlan | CompanyPlan) & {
  undo?: Undo;
  replay?: import('./followups').Template;
};
type Kind = 'sales' | 'bda';
type StoredKind = Exclude<Plan['kind'], 'task_create'> | 'task';
type Person = { account_id: number; name: string; open_count: number };
type Company = { lead_id: number; lead_created_at: string; expected: string };

export type AssignPlan = {
  selection?: string;
  kind: Kind;
  steps: (Company & { account_id: number; skip?: string })[];
  left_out: number;
};

export type Action = {
  failure_code?: string;
  expires_at?: number;
  retry_thread_id?: string;
  retry_source_id?: number;
  /** Older plans have no replay template. Locate the request in its private thread for editing. */
  original?: { thread: string; before: number };
  selection?: string;
  id: string;
  kind: Plan['kind'];
  undo_until?: number;
  company?: ReturnType<typeof companyCard>;
  change?: Pick<ChangePlan, 'title' | 'request' | 'href'> & {
    rows: (Omit<ChangePlan['rows'][number], 'mail' | 'stamp'> & {
      mail?: Omit<
        NonNullable<ChangePlan['rows'][number]['mail']>,
        'recipientHash' | 'senderHash'
      > & { to?: string };
    })[];
  };
  status: Saved['status'] | 'expired';
  groups: (Person & { companies: { id: number; name: string; skip?: string }[] })[];
  choices: Person[];
  left_out: number;
};

const limit = 50;
export function bulkError(count: number) {
  return `This would change ${count} companies; the limit is ${limit}.`;
}
const selectionError = 'Choose between 1 and 50 different companies.';

function validSelection(ids: number[]) {
  return ids.length > 0 && ids.length <= limit && new Set(ids).size === ids.length;
}

export function eligiblePeople(db: DB, projectId: number, kind: Kind): Person[] {
  let people: Person[];
  if (kind === 'sales') {
    people = listSalesPeople(db, projectId).map(({ id, name, open_count }) => ({
      account_id: id,
      name,
      open_count,
    }));
  } else {
    const counts = openCheckCounts(db, projectId);
    people = listBdaPeople(db, projectId).map(({ id, name }) => ({
      account_id: id,
      name,
      open_count: counts.get(id) ?? 0,
    }));
  }
  return people.sort(
    (a, b) =>
      a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.account_id - b.account_id,
  );
}

// A released company may still be Assigned. Only a named request can pick it up.
function companyLookup(db: DB, projectId: number, kind: Kind, clock: () => number) {
  const eligible =
    kind === 'sales'
      ? `h.lead_id IS NOT NULL AND ${salesNewSql}`
      : `l.archived_at IS NULL AND l.assigned_to IS NULL AND (${stageSql}) IN ('NEW','ASSIGNED')`;
  const lookup = db.prepare(`
    SELECT l.id,l.created_at,l.revision,l.updated_at,l.assigned_to,${stageSql} stage,
      (SELECT max(e.id) FROM lead_status_events e
       WHERE e.project_id=l.project_id AND e.lead_id=l.id) stage_event,
      h.id handoff_id,h.owner_id,h.updated_at handoff_at,h.taken_at
    FROM leads l LEFT JOIN sales_handoffs h ON h.project_id=l.project_id AND h.lead_id=l.id
    WHERE l.project_id=? AND l.id=? AND NOT ${potentialPartnerSql} AND ${eligible}`);
  const params = kind === 'sales' ? [calendarDayInWorkingHours(clock(), readWorkingHours(db))] : [];
  return (id: number) => {
    const row = lookup.get(projectId, id, ...params) as
      | { created_at: string; stage: string; handoff_at: string | null; taken_at: string | null }
      | undefined;
    if (!row) return;
    const company: Company = {
      lead_id: id,
      lead_created_at: row.created_at,
      expected: hash(JSON.stringify(row)),
    };
    return { company, stage: row.stage, handoffAt: row.handoff_at, takenAt: row.taken_at };
  };
}

function queue(db: DB, projectId: number, kind: Kind, clock: () => number) {
  if (kind === 'sales') {
    const { rows } = listSalesLeads(db, projectId, { clock });
    const partner = db.prepare(
      `SELECT 1 FROM leads l WHERE l.project_id=? AND l.id=? AND ${potentialPartnerSql}`,
    );
    const waiting = rows.filter(
      (row) => row.step === 'new' && !partner.get(projectId, row.lead_id),
    );
    return { ids: waiting.slice(0, limit).map((row) => row.lead_id), total: waiting.length };
  }
  const rows = db
    .prepare(
      `SELECT l.id, COUNT(*) OVER () AS total FROM leads l
    WHERE l.project_id=? AND l.archived_at IS NULL AND ${noPersonSql}
    ORDER BY ${leadOrder('queue')} LIMIT ?`,
    )
    .all(projectId, limit) as { id: number; total: number }[];
  return { ids: rows.map((row) => row.id), total: rows[0]?.total ?? 0 };
}

export function proposeAssign(
  db: DB,
  project: Project,
  input: { kind: Kind; company_ids?: number[]; all_unassigned?: boolean; person?: string },
  clock: () => number,
): AssignPlan | { error: string } {
  const { kind, company_ids, all_unassigned, person } = input;
  if (company_ids !== undefined && all_unassigned)
    return { error: 'Choose specific companies or the whole queue.' };
  const { ids, total } = all_unassigned
    ? queue(db, project.id, kind, clock)
    : { ids: company_ids ?? [], total: company_ids?.length ?? 0 };
  if (total > limit) return { error: bulkError(total) };
  if (all_unassigned && !total) return { error: 'No company is waiting to be assigned.' };
  if (!validSelection(ids)) return { error: selectionError };

  let people = eligiblePeople(db, project.id, kind);
  if (!people.length) return { error: 'No eligible person works on this project.' };
  if (person !== undefined) {
    // A full name wins. Otherwise every typed word must be a word of one person's name.
    const words = person.toLowerCase().split(/\s+/).filter(Boolean);
    const named = people.map((p) => ({
      p,
      parts: p.name.toLowerCase().split(/\s+/).filter(Boolean),
    }));
    const full = named.filter(({ parts }) => parts.join(' ') === words.join(' '));
    const partial = named.filter(
      ({ parts }) => words.length && words.every((w) => parts.includes(w)),
    );
    people = (full.length ? full : partial).map(({ p }) => p);
    if (people.length !== 1)
      return { error: 'Choose a name that matches exactly one eligible person.' };
  }

  const lookup = companyLookup(db, project.id, kind, clock);
  const steps: AssignPlan['steps'] = [];
  for (const id of ids) {
    const current = lookup(id);
    if (!current) return { error: 'A company cannot be assigned. Check the list and try again.' };
    // The pool is in name and ID order, so the first minimum wins a tie.
    const best = people.reduce((a, b) => (b.open_count < a.open_count ? b : a));
    steps.push({ ...current.company, account_id: best.account_id });
    best.open_count++;
  }
  return { kind, steps, left_out: total - ids.length };
}

export function saveAction(
  db: DB,
  ids: { projectId: number; threadId: string; messageId: number; accountId: number },
  plan: Plan,
  clock: () => number,
): string {
  if ('steps' in plan && !validSelection(plan.steps.map((step) => step.lead_id)))
    throw new HttpError(400, selectionError);
  const now = clock();
  const actionId = randomUUID();
  const result = db
    .prepare(
      `INSERT INTO assistant_actions
      (id,project_id,thread_id,message_id,account_id,kind,plan_json,status,expires_at,created_at)
    SELECT ?,m.project_id,m.thread_id,m.id,t.account_id,?,?,'waiting',?,?
    FROM assistant_messages m JOIN assistant_threads t ON t.project_id=m.project_id AND t.id=m.thread_id
    WHERE m.project_id=? AND m.thread_id=? AND m.id=? AND m.author='assistant'
      AND t.account_id=? AND t.role=?`,
    )
    .run(
      actionId,
      // The existing schema and audit vocabulary use 'task' for task creation.
      plan.kind === 'task_create' ? 'task' : plan.kind,
      JSON.stringify(plan),
      now + 15 * 60_000,
      new Date(now).toISOString(),
      ids.projectId,
      ids.threadId,
      ids.messageId,
      ids.accountId,
      'role' in plan ? plan.role : 'admin',
    );
  if (!result.changes) throw new HttpError(404, 'Answer not found.');
  return actionId;
}

export type Saved = {
  id: string;
  status: 'waiting' | 'processing' | 'failed' | 'cancelled' | 'done' | 'undone';
  expires_at: number;
  plan_json: string;
};

export function statusOf(row: Pick<Saved, 'status' | 'expires_at'>, now: number): Action['status'] {
  return (row.status === 'waiting' || row.status === 'processing') && now >= row.expires_at
    ? 'expired'
    : row.status;
}

// Resolve display names only for the screen. The plan stores IDs and versions.
function card(
  db: DB,
  projectId: number,
  user: User,
  row: Saved & { thread_id: string; message_id: number },
  now: number,
  people: Person[],
): Action {
  const plan = JSON.parse(row.plan_json) as Plan;
  const recovery = plan.replay
    ? {
        expires_at: row.expires_at,
        retry_thread_id: plan.replay.thread,
        retry_source_id: plan.replay.source,
        ...(row.status === 'failed' && {
          failure_code:
            'failureCode' in plan && typeof plan.failureCode === 'string'
              ? plan.failureCode
              : 'company' in plan && plan.failure
                ? failureCode(plan.failure.status, plan.failure.message)
                : 'provider_error',
        }),
      }
    : {
        expires_at: row.expires_at,
        original: { thread: row.thread_id, before: row.message_id },
      };
  if ('company' in plan)
    return {
      ...recovery,
      id: row.id,
      kind: plan.kind,
      status: statusOf(row, now),
      groups: [],
      choices: [],
      left_out: 0,
      company: companyCard(db, projectId, user, plan, now),
    };
  const undo_until =
    row.status === 'done' &&
    plan.undo &&
    canUndo(db, projectId, plan.undo, now) &&
    toolsEnabled(db, projectId, user.id).ok
      ? plan.undo.until
      : undefined;
  if ('request' in plan) {
    const { kind, title, rows, request } = plan;
    // Resolve recipients for this private card only. Never persist a contact
    // address in the plan or reveal one after erasure or a stage lock.
    const lookup = kind === 'email_send'
      ? db.prepare('SELECT * FROM leads WHERE project_id=? AND id=? AND archived_at IS NULL')
      : null;
    const visibleRows: NonNullable<Action['change']>['rows'] = rows.map(
      ({ stamp, mail, ...item }) => {
        if (user.role === 'sales') {
          // Saved previews also appear in threads, replayed turns and streamed replies.
          // An existing task row carries the task id, other company changes carry the lead id.
          const leadId = ['task_done', 'task_update', 'task_reopen', 'task_delete'].includes(kind)
            ? db.prepare('SELECT lead_id FROM tasks WHERE project_id=? AND id=?').pluck()
                .get(projectId, item.id) as number | undefined
            : item.id;
          return salesResponse(db, projectId, item, leadId, true);
        }
        if (!mail || !lookup) return item;
        const { recipientHash, senderHash, ...visible } = mail;
        const lead = lookup.get(projectId, item.id) as Lead | undefined;
        const to = lead && stageOpen(currentStage(db, projectId, item.id))
          ? outreachAddresses(db, lead).target?.email
          : undefined;
        const open = to && hash(to) === recipientHash;
        return { ...item, mail: { ...visible, to: open ? to : undefined } };
      },
    );
    // A bulk card has one shared message, so every recipient must still be open.
    if (request.kind === 'email_send' && visibleRows.some((row) => !row.mail?.to)) {
      request.subject = '';
      request.body = '';
    }
    return {
      ...recovery,
      id: row.id,
      kind,
      status: statusOf(row, now),
      groups: [],
      choices: [],
      left_out: 0,
      undo_until,
      selection: request.selection,
      change: { href: plan.href, title, rows: visibleRows, request },
    };
  }
  const { kind, steps, left_out } = plan;
  const status = statusOf(row, now);
  const shown = people.map((p) => {
    const same = people.some((q) => q !== p && q.name.toLowerCase() === p.name.toLowerCase());
    return same ? { ...p, name: `${p.name} #${p.account_id}` } : p;
  });
  const groups = new Map<number, Action['groups'][number]>();
  const company = db
    .prepare('SELECT name FROM leads WHERE project_id=? AND id=? AND created_at=?')
    .pluck();
  for (const { account_id, lead_id, lead_created_at, skip } of steps) {
    let group = groups.get(account_id);
    if (!group) {
      const person = shown.find((p) => p.account_id === account_id) ?? {
        account_id,
        name: 'Unavailable person',
        open_count: 0,
      };
      group = { ...person, companies: [] };
      groups.set(account_id, group);
    }
    const name = company.get(projectId, lead_id, lead_created_at);
    group.companies.push({
      id: lead_id,
      name: typeof name === 'string' ? name : 'Unavailable company',
      skip,
    });
  }
  const choices = status === 'waiting' && steps.length === 1 ? shown : [];
  return {
    ...recovery,
    id: row.id,
    kind,
    status,
    undo_until,
    selection: plan.selection,
    groups: [...groups.values()],
    choices,
    left_out,
  };
}

export function threadActions(
  db: DB,
  projectId: number,
  user: User,
  threadId: string,
  messageIds: number[],
  now: number,
) {
  const actions = new Map<number, Action>();
  if (!messageIds.length) return actions;
  const rows = db
    .prepare(
      `SELECT id,thread_id,message_id,kind,status,expires_at,plan_json FROM assistant_actions
    WHERE project_id=? AND account_id=? AND thread_id=? AND message_id IN (${messageIds.map(() => '?').join(',')})`,
    )
    .all(projectId, user.id, threadId, ...messageIds) as (Saved & {
    thread_id: string;
    kind: StoredKind;
    message_id: number;
  })[];
  const pool = new Map<Kind, Person[]>();
  for (const row of rows) {
    if (row.kind !== 'sales' && row.kind !== 'bda') {
      actions.set(row.message_id, card(db, projectId, user, row, now, []));
      continue;
    }
    const people = pool.get(row.kind) ?? eligiblePeople(db, projectId, row.kind);
    pool.set(row.kind, people);
    actions.set(row.message_id, card(db, projectId, user, row, now, people));
  }
  return actions;
}

export function listActions(db: DB, projectId: number, user: User, now: number, before?: number) {
  const rows = db
    .prepare(
      `SELECT a.id,a.thread_id,a.message_id,a.kind,a.status,a.expires_at,a.plan_json
 FROM assistant_actions a JOIN assistant_threads t
 ON t.project_id=a.project_id AND t.id=a.thread_id AND t.account_id=a.account_id
 WHERE a.project_id=? AND a.account_id=? AND t.role=? AND (? IS NULL OR a.message_id<?)
 ORDER BY a.message_id DESC LIMIT 26`,
    )
    .all(projectId, user.id, user.role, before ?? null, before ?? null) as (Saved & {
    thread_id: string;
    message_id: number;
    kind: StoredKind;
  })[];
  const pool = new Map<Kind, Person[]>();
  const actions = rows.slice(0, 25).map((row) => {
    const { kind } = row;
    if (kind !== 'sales' && kind !== 'bda') return card(db, projectId, user, row, now, []);
    if (!pool.has(kind)) pool.set(kind, eligiblePeople(db, projectId, kind));
    return card(db, projectId, user, row, now, pool.get(kind)!);
  });
  return { actions, next_before: rows.length > 25 ? rows[24].message_id : null };
}

export function savedAction(db: DB, projectId: number, user: User, id: string) {
  const row = db
    .prepare(
      `SELECT a.id,a.thread_id,a.message_id,a.kind,a.status,a.expires_at,a.plan_json
    FROM assistant_actions a JOIN assistant_threads t
      ON t.project_id=a.project_id AND t.id=a.thread_id AND t.account_id=a.account_id
    WHERE a.project_id=? AND a.account_id=? AND t.role=? AND a.id=?`,
    )
    .get(projectId, user.id, user.role, id) as
      | (Saved & { thread_id: string; message_id: number; kind: StoredKind })
      | undefined;
  if (!row) throw new HttpError(user.role === 'admin' ? 404 : 403, 'Change unavailable.');
  return row;
}
export function readAction(db: DB, projectId: number, user: User, id: string, now: number): Action {
  const row = savedAction(db, projectId, user, id);
  return card(
    db,
    projectId,
    user,
    row,
    now,
    row.kind === 'sales' || row.kind === 'bda' ? eligiblePeople(db, projectId, row.kind) : [],
  );
}
const confirmBody = z.strictObject({ account_id: z.int().positive().optional() });

function confirm(
  db: DB,
  project: Project,
  user: User,
  plan: AssignPlan,
  body: unknown,
  clock: () => number,
): Compensation {
  const { account_id } = confirmBody.parse(body === undefined ? {} : body);
  const { kind, steps: proposed } = plan;
  const eligible = new Set(eligiblePeople(db, project.id, kind).map((p) => p.account_id));
  if (account_id !== undefined) {
    if (proposed.length !== 1)
      throw new HttpError(400, 'Cancel and ask again to change a group assignment.');
    if (!eligible.has(account_id))
      throw new HttpError(400, 'Choose an eligible person on this project.');
    proposed[0].account_id = account_id;
  }
  const lookup = companyLookup(db, project.id, kind, clock);
  const steps = proposed.flatMap((step) => {
    const current = lookup(step.lead_id);
    if (!current || current.company.lead_created_at !== step.lead_created_at)
      step.skip = 'Company unavailable or already assigned.';
    else if (current.company.expected !== step.expected)
      step.skip = 'Company or hand-off changed. Ask again.';
    else if (!eligible.has(step.account_id))
      step.skip = 'The chosen person can no longer take this work.';
    else return [{ ...step, ...current }];
    return [];
  });
  if (!steps.length)
    throw new HttpError(
      409,
      proposed.length === 1 ? proposed[0].skip! : 'No assignments are still available. Ask again.',
    );

  const ids = steps.map((step) => step.lead_id);
  if (kind === 'sales') {
    const untaken = steps.filter((step) => step.takenAt === null).map((step) => step.lead_id);
    for (const step of steps)
      setSalesOwner(db, project, step.lead_id, step.account_id, step.handoffAt, user, clock);
    return { kind, ids, untaken };
  }
  const newIds = steps.filter((step) => step.stage === 'NEW').map((step) => step.lead_id);
  if (steps.every((step) => step.account_id === steps[0].account_id)) {
    applyAssignment(db, project, ids, steps[0].account_id, user, { requireAll: true });
  } else {
    applyShares(
      db,
      project,
      steps.map((step) => ({ leadId: step.lead_id, accountId: step.account_id })),
      user,
    );
  }
  return { kind, ids, newIds };
}

/** Called only inside the route's immediate transaction, after liveAccess. */
export function settleAction(
  db: DB,
  project: Project,
  user: User,
  id: string,
  verb: 'confirm' | 'cancel' | 'undo',
  body: unknown,
  clock: () => number,
  ops: import('./changes').Operations,
  funnels?: ChangeContext['funnels'],
  emails?: import('../../shared/funnels').FunnelStep[],
): Action {
  const row = savedAction(db, project.id, user, id);
  const now = clock();
  const status = statusOf(row, now);
  if (status === 'expired') throw new HttpError(409, 'This change expired. Ask again.');
  if (status === 'cancelled') throw new HttpError(409, 'This change was cancelled.');
  if (row.kind === 'email_send' && verb === 'confirm') requireSendEnabled(db, project.id);
  if (row.kind === 'draft' && status === 'done' && verb === 'confirm') {
    if (now >= row.expires_at) throw new HttpError(409, 'This draft expired. Ask again.');
    applyChange(
      { db, project, user, clock: () => now, funnels },
      JSON.parse(row.plan_json),
      body,
      ops,
    );
  }
  if (verb === 'undo') {
    z.strictObject({}).parse(body ?? {});
    const plan = JSON.parse(row.plan_json) as Plan;
    if (status !== 'done' || !plan.undo || plan.undo.change.kind !== plan.kind)
      throw new HttpError(409, 'This change cannot be undone.');
    undoChange({ db, project, user, clock: () => now }, ops, plan.undo);
    row.status = 'undone';
    delete plan.undo;
    row.plan_json = JSON.stringify(plan);
    db.prepare(
      `UPDATE assistant_actions SET status='undone',plan_json=?
      WHERE project_id=? AND account_id=? AND id=?`,
    ).run(row.plan_json, project.id, user.id, id);
  } else if (
    status === 'waiting' ||
    ((status === 'processing' ||
      (status === 'failed' && JSON.parse(row.plan_json).failureCode === 'stale')) &&
      verb === 'cancel')
  ) {
    if (verb === 'confirm') {
      const plan = JSON.parse(row.plan_json) as Plan;
      if ('company' in plan) return card(db, project.id, user, row, now, []);
      let change: Compensation | void;
      if ('request' in plan)
        change = applyChange(
          { db, project, user, clock: () => now, funnels, actionId: id },
          plan,
          body,
          ops,
          emails,
        );
      else {
        if (user.role !== 'admin') throw new HttpError(403, 'Only a Manager can assign companies.');
        change = confirm(db, project, user, plan, body, () => now);
      }
      if (change) plan.undo = rememberUndo(db, project.id, change, now);
      row.plan_json = JSON.stringify(plan);
      row.status = 'done';
    } else {
      row.status = 'cancelled';
    }
    db.prepare(
      `UPDATE assistant_actions SET status=?,plan_json=?,settled_at=?
      WHERE project_id=? AND account_id=? AND id=?`,
    ).run(row.status, row.plan_json, new Date(now).toISOString(), project.id, user.id, id);
  }
  return card(
    db,
    project.id,
    user,
    row,
    now,
    row.kind === 'sales' || row.kind === 'bda' ? eligiblePeople(db, project.id, row.kind) : [],
  );
}
