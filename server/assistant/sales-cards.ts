import { z } from 'zod';
import {
  calendarDayInWorkingHours,
  scheduleAllowedStages,
  salesCallResultLabels,
  type SalesCallResult,
  type SalesCallChannel,
} from '../../shared/sales';
import type { Stage } from '../../shared/stages';
import { audit, type DB } from '../database';
import { currentStage, moveSalesStage } from '../stages';
import { readWorkingHours, validateScheduledSlot } from '../sales';
import { calendarDay, HttpError, requiredText } from '../validation';
import type { ChangeContext, Operations } from './changes';

export type SalesCommand =
  | { kind: 'sales_take' }
  | { kind: 'schedule_call'; starts_at: string }
  | { kind: 'reschedule_call'; starts_at: string; call_id: number }
  | { kind: 'booked_result'; call_id: number; result: SalesCallResult; note?: string };

type Owner = {
  owner_id: number | null;
  taken_at: string | null;
  later_on: string | null;
  updated_at: string | null;
};
type Booking = { id: number; caller_id: number; channel: SalesCallChannel; scheduled_at: string };
export type SalesUndo = {
  kind: 'sales_take' | 'schedule_call' | 'reschedule_call';
  id: number;
  owner: Owner;
  stage: Stage;
  previous?: Booking;
  callId?: number;
};

export function salesState(db: DB, pid: number, id: number) {
  const owner = db
    .prepare(
      'SELECT owner_id,taken_at,later_on,updated_at FROM sales_handoffs WHERE project_id=? AND lead_id=?',
    )
    .get(pid, id) as Owner | undefined;
  const call = db
    .prepare(
      "SELECT id,caller_id,channel,scheduled_at FROM sales_calls WHERE project_id=? AND lead_id=? AND status='SCHEDULED'",
    )
    .get(pid, id) as Booking | undefined;
  return { owner, call };
}
function check(ok: unknown): asserts ok {
  if (!ok)
    throw new HttpError(409, 'The Sales lead or booking changed. Check Sales leads and ask again.');
}

export function previewSales(
  ctx: ChangeContext,
  id: number,
  stage: Stage,
  r: SalesCommand,
  versions: unknown[],
) {
  const { db, project, user, clock } = ctx;
  const { owner, call } = salesState(db, project.id, id);
  versions.push(owner, call);
  check(user.role !== 'researcher' && owner && stage !== 'WON' && stage !== 'LOST');
  if (r.kind === 'sales_take') {
    check(user.role === 'sales' && owner.owner_id === null && !call);
    return 'Take for myself';
  }
  check(user.role === 'admin' || owner.owner_id === null || owner.owner_id === user.id);
  if (r.kind === 'booked_result') {
    check(call?.id === r.call_id && stage === 'CALL_BOOKED');
    if (r.result === 'WON' || r.result === 'LOST') {
      const deals = opportunities(db, project.id, id);
      check(
        deals.length <= 1 &&
          (!deals.length || user.role === 'admin' || deals[0].owner_id === user.id),
      );
      versions.push(deals);
    }
    return 'Call #' + call.id + ' · ' + salesCallResultLabels[r.result];
  }
  const hours = readWorkingHours(db);
  check(
    scheduleAllowedStages.has(stage) &&
      (!owner.later_on || owner.later_on <= calendarDayInWorkingHours(clock(), hours)),
  );
  check(user.role === 'sales' || owner.owner_id !== null);
  check(
    r.kind === 'schedule_call'
      ? !call
      : call?.id === r.call_id && call.caller_id === owner.owner_id,
  );
  const slot = validateScheduledSlot(r.starts_at, clock(), hours);
  check(slot !== call?.scheduled_at);
  return (
    (call ? 'Move call #' + call.id + ' from ' + call.scheduled_at + ' to ' : 'Book ') +
    (call?.channel ?? 'PHONE') +
    ' ' +
    slot +
    (owner.owner_id === null ? ' and take ownership' : '')
  );
}

function opportunities(db: DB, pid: number, id: number) {
  return db
    .prepare(
      'SELECT id,owner_id,stage,updated_at FROM opportunities WHERE project_id=? AND lead_id=? LIMIT 2',
    )
    .all(pid, id) as { owner_id: number | null; updated_at: string }[];
}

// Required result details are supplied directly by the person at Confirm.
function resultFields(result: SalesCallResult, data: unknown) {
  const money = z.string().regex(/^\d+$/).transform(Number);
  switch (result) {
    case 'WON':
      return {
        deal: z
          .strictObject({
            plan: requiredText(120),
            monthly_value: money,
            currency: requiredText(10),
            setup_fee: money.or(z.literal('')).optional(),
            minimum_term_months: money.or(z.literal('')).optional(),
          })
          .transform((v) => ({
            ...v,
            setup_fee: v.setup_fee === '' ? undefined : v.setup_fee,
            minimum_term_months: v.minimum_term_months === '' ? undefined : v.minimum_term_months,
          }))
          .parse(data),
      };
    case 'LOST':
      return { deal: z.strictObject({ lost_reason: requiredText(300) }).parse(data) };
    case 'LATER':
      return z.strictObject({ later_on: calendarDay }).parse(data);
    case 'NO_ANSWER':
      return z.strictObject({ next_slot: z.iso.datetime({ offset: true }) }).parse(data);
    case 'OFFER':
      return z.strictObject({}).parse(data);
  }
}
export function applySales(
  ctx: ChangeContext,
  ops: Operations,
  id: number,
  r: SalesCommand,
  data: unknown,
): SalesUndo | void {
  const { db, project, user } = ctx;
  const { owner, call } = salesState(db, project.id, id);
  check(owner);
  const stage = currentStage(db, project.id, id);
  if (r.kind === 'booked_result') {
    ops.recordCallResult(project, user, id, r.call_id, {
      result: r.result,
      notes: r.note,
      ...resultFields(r.result, data),
      opportunity_updated_at: opportunities(db, project.id, id)[0]?.updated_at,
    });
    return;
  }
  const undo: SalesUndo = { kind: r.kind, id, owner, stage };
  if (r.kind === 'sales_take') ops.takeLead(project, user, id);
  else {
    const out = ops.bookCall(project, user, id, {
      caller_id: owner.owner_id ?? user.id,
      scheduled_at: r.starts_at,
      channel: call?.channel ?? 'PHONE',
      replaces_call_id: call?.id,
    });
    check(out.newCallId);
    undo.callId = out.newCallId;
    undo.previous = call;
  }
  return undo;
}

export function undoSales(ctx: ChangeContext, ops: Operations, change: SalesUndo) {
  const { db, project, user, clock } = ctx;
  const { id, owner, previous, callId, stage } = change;
  const { owner: live, call } = salesState(db, project.id, id);
  check(
    live &&
      (user.role === 'admin' || (user.role === 'sales' && live.owner_id === user.id)) &&
      call?.id === callId,
  );
  const stamp = new Date(clock()).toISOString();
  if (previous) {
    ops.bookCall(project, user, id, {
      caller_id: previous.caller_id,
      scheduled_at: previous.scheduled_at,
      channel: previous.channel,
      replaces_call_id: callId,
    });
  } else if (call) {
    check(
      db
        .prepare(
          "UPDATE sales_calls SET status='CANCELLED',closed_at=? WHERE project_id=? AND lead_id=? AND id=? AND status='SCHEDULED'",
        )
        .run(stamp, project.id, id, call.id).changes,
    );
    moveSalesStage(db, {
      projectId: project.id,
      leadId: id,
      user,
      from: 'CALL_BOOKED',
      to: stage,
      reason: 'Undo booking',
      undoBooking: true,
      at: stamp,
    });
  }
  db.prepare(
    'UPDATE sales_handoffs SET owner_id=?,taken_at=?,later_on=?,updated_at=? WHERE project_id=? AND lead_id=?',
  ).run(owner.owner_id, owner.taken_at, owner.later_on, stamp, project.id, id);
  audit(db, project.id, user.name, 'sales.undone', 'Company #' + id + ' ' + change.kind);
}
