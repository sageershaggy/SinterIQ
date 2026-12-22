import { salesState, undoSales, type SalesUndo } from './sales-cards';
import type { Stage } from '../../shared/stages';
import { applyAssignment } from '../assign';
import { hash, type DB } from '../database';
import { getInternalLead } from '../lead-query';
import { setSalesOwner } from '../sales';
import { moveStage } from '../stages';
import { HttpError } from '../validation';
import type { ChangeContext, Operations } from './changes';
import { updateCompany, type CompanyFields } from './company-update';

export type Compensation =
  | { kind: 'email_send'; scheduled: { id: number; revision: number }[] }
  | { kind: 'task_update'; previous: { id: number; title: string; due_at: string | null }[] }
  | { kind: 'task_reopen'; taskId: number; completed: string }
  | SalesUndo
  | { kind: 'next_step'; id: number; step: string }
  | { kind: 'stage'; id: number; from: Stage; to: Stage; moves?: { id: number; from: Stage }[] }
  | { kind: 'task_create' | 'task_done'; taskId: number }
  | { kind: 'company_update'; id: number; fields: CompanyFields }
  | { kind: 'bda'; ids: number[]; newIds: number[] }
  | { kind: 'sales'; ids: number[]; untaken: number[] };

export type Undo = { change: Compensation; version: string; until: number };

// Hash the post-write state inside the same transaction. Stage changes, next
// steps and Sales assignments need their own versions beyond lead.revision.
function version(db: DB, pid: number, change: Compensation) {
  if (change.kind === 'email_send') {
    const state = db.prepare(
      'SELECT id,account_id,revision,status,scheduled_for,approval_hash FROM scheduled_emails WHERE project_id=? AND id=?',
    );
    return hash(JSON.stringify(change.scheduled.map((item) => state.get(pid, item.id))));
  }
  if ('taskId' in change || change.kind === 'task_update') {
    const task = db.prepare(
      `SELECT t.*, l.archived_at FROM tasks t
      LEFT JOIN leads l ON l.project_id=t.project_id AND l.id=t.lead_id
      WHERE t.project_id=? AND t.id=?`,
    );
    if (change.kind === 'task_update')
      return hash(JSON.stringify(change.previous.map(({ id }) => task.get(pid, id))));
    return hash(JSON.stringify(task.get(pid, change.taskId) ?? null));
  }
  const lookup = db.prepare(`SELECT l.id,l.created_at,l.updated_at,l.revision,l.archived_at,
      l.assigned_to,l.assigned_at,l.latest_run_id,l.status,l.sales_next_step,l.sales_next_step_at,
      l.website,l.industry,l.city,l.country,l.employee_count,l.list_data,h.owner_id,h.updated_at handoff_at,h.taken_at,h.later_on,
      (SELECT max(e.id) FROM lead_status_events e WHERE e.project_id=l.project_id AND e.lead_id=l.id) stage_event
      FROM leads l LEFT JOIN sales_handoffs h ON h.project_id=l.project_id AND h.lead_id=l.id
      WHERE l.project_id=? AND l.id=?`);
  const ids =
    change.kind === 'stage' && change.moves
      ? change.moves.map((m) => m.id)
      : 'ids' in change
        ? change.ids
        : [change.id];
  const state = ids.map((id) => lookup.get(pid, id));
  if ('owner' in change) state.push(salesState(db, pid, change.id));
  return hash(JSON.stringify(state));
}

export function rememberUndo(db: DB, pid: number, change: Compensation, now: number): Undo {
  return { change, version: version(db, pid, change), until: now + 10 * 60_000 };
}

export function canUndo(db: DB, pid: number, undo: Undo, now: number) {
  return now < undo.until && version(db, pid, undo.change) === undo.version;
}

export function undoChange(ctx: ChangeContext, ops: Operations, undo: Undo) {
  const { db, project, user, clock } = ctx;
  if (undo.change.kind === 'email_send') {
    const sent = db.prepare(
      "SELECT 1 FROM scheduled_emails WHERE project_id=? AND account_id=? AND id=? AND status='SENT'",
    );
    if (undo.change.scheduled.some((item) => sent.get(project.id, user.id, item.id)))
      throw new HttpError(409, 'This email has already been sent.');
  }
  if (!canUndo(db, project.id, undo, clock()))
    throw new HttpError(409, 'The record changed or the ten-minute Undo period ended.');
  const change = undo.change;
  switch (change.kind) {
    case 'email_send':
      for (const item of change.scheduled)
        ops.cancelScheduled(project, user, item.id, { revision: item.revision });
      break;
    case 'sales_take':
    case 'schedule_call':
    case 'reschedule_call':
      return undoSales(ctx, ops, change);
    case 'task_update':
      for (const { id, title, due_at } of change.previous)
        ops.updateTask(project, user, id, { title, due_at });
      break;
    case 'task_reopen':
      ops.setTaskDone(project, user, change.taskId, true, change.completed);
      break;
    case 'task_create':
      ops.deleteTask(project, user, change.taskId);
      break;
    case 'task_done':
      ops.setTaskDone(project, user, change.taskId, false);
      break;
    case 'company_update':
      updateCompany(ctx, ops, getInternalLead(db, project, change.id), change.fields);
      break;
    case 'next_step':
      ops.setNextStep(project, user, change.id, {
        sales_next_step: change.step,
        updated_at: getInternalLead(db, project, change.id).sales_next_step_at,
      });
      break;
    case 'stage':
      for (const move of change.moves ?? [change])
        moveStage(db, {
          projectId: project.id,
          leadId: move.id,
          user,
          from: change.to,
          to: move.from,
          reason: 'Undo',
        });
      break;
    case 'bda':
      if (user.role !== 'admin') throw new HttpError(403, 'Only a Manager can assign companies.');
      applyAssignment(db, project, change.ids, null, user, { requireAll: true });
      for (const leadId of change.newIds)
        moveStage(db, {
          projectId: project.id,
          leadId,
          user,
          from: 'ASSIGNED',
          to: 'NEW',
          reason: 'Undo assignment',
        });
      break;
    case 'sales': {
      const updated = db
        .prepare('SELECT updated_at FROM sales_handoffs WHERE project_id=? AND lead_id=?')
        .pluck();
      for (const id of change.ids)
        setSalesOwner(db, project, id, null, updated.get(project.id, id) as string, user, clock);
      // setSalesOwner records the first take. Restore the waiting clock only
      // for hand-offs whose first take was this assignment.
      const restore = db.prepare(
        'UPDATE sales_handoffs SET taken_at=NULL WHERE project_id=? AND lead_id=?',
      );
      for (const id of change.untaken) restore.run(project.id, id);
      break;
    }
  }
}
