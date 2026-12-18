import { z } from 'zod';
import { callOutcomeLabels, datedCallOutcomes } from '../../shared/calls';
import { allowedStageMoves, stageLabels, type Stage } from '../../shared/stages';
import type { CallOutcome, Project, User } from '../../shared/types';
import { recordCall } from '../calls';
import { hash, type DB } from '../database';
import type { createFunnels } from '../funnels';
import { assertStageOpen } from '../gate';
import { allowedHandoffStages } from '../handoff';
import { getInternalLead } from '../lead-query';
import { assertCanContact, recipientKey } from '../outreach';
import { validateLaterDate, readWorkingHours, laterAllowedStages } from '../sales';
import { moveStage } from '../stages';
import { HttpError, calendarDay, requiredText, text } from '../validation';
import { prefill } from '../video';
import { planTraining, saveTrainingDraft, type TrainingCommand } from './coach';

type Enrollment = ReturnType<ReturnType<typeof createFunnels>['install']>;
export type ChangeContext = {
  db: DB;
  project: Project;
  user: User;
  clock: () => number;
  funnels?: Pick<Enrollment, 'getFunnel' | 'previewEnrollment'>;
};
type Command = (
  | TrainingCommand
  | { kind: 'call'; outcome: CallOutcome; notes?: string; next_action_at?: string }
  | { kind: 'next_step'; step: string }
  | { kind: 'stage'; to: Stage; reason?: string }
  | { kind: 'later'; later_on?: string }
  | { kind: 'handoff'; note: string }
  | { kind: 'reopen' }
  | { kind: 'sequence'; sequence_id: number }
  | { kind: 'campaign'; campaign_id: number; status: 'LIVE' | 'PAUSED' }
  | {
      kind: 'draft';
      mode: 'first' | 'reply' | 'followup';
      subject: string;
      body: string;
      video?: boolean;
    }
  | { kind: 'decline' }
) & { reply_id?: number; category?: string };

type Row = { id: number; name: string; before: string; after: string; skip?: string };
export type ChangePlan = {
  kind: Command['kind'];
  role: User['role'];
  request: Command;
  rows: Row[];
  stamp: string;
  title: string;
};
const titles: Record<Command['kind'], string> = {
  training: 'Save training draft',
  call: 'Log call result',
  next_step: 'Set sales next step',
  stage: 'Move stage',
  later: 'Set Later date',
  handoff: 'Give to Sales',
  reopen: 'Reopen companies',
  sequence: 'Add to sequence',
  campaign: 'Change campaign status',
  draft: 'Open draft in composer',
  decline: 'Log not interested',
};
function requireAccess(ok: unknown): asserts ok {
  if (!ok) throw new HttpError(403, 'You cannot make this change.');
}
function requireState(ok: unknown): asserts ok {
  if (!ok) throw new HttpError(409, 'This change is unavailable. Check the record and ask again.');
}
export function latestReply(db: DB, projectId: number, id: number) {
  return db
    .prepare(
      `SELECT id,body,from_name,from_email,reply_category,handled_at FROM incoming_messages
 WHERE project_id=? AND lead_id=? AND notice NOT LIKE '%Delivery failure report%' ORDER BY received_at DESC,id DESC LIMIT 1`,
    )
    .get(projectId, id) as
    | {
        id: number;
        body: string;
        from_name: string;
        from_email: string;
        reply_category: string;
        handled_at: string | null;
      }
    | undefined;
}

export function planChange(ctx: ChangeContext, r: Command, ids: number[]): ChangePlan {
  if (r.kind === 'training') return planTraining(ctx, r);
  const { db, user, project, clock, funnels } = ctx;
  const pid = project.id;
  const { role } = user;
  const manager = role === 'admin';
  const kind = r.kind;
  let title = titles[kind];
  const rows: Row[] = [];
  // Compare versions without keeping private source records in assistant storage.
  const versions: unknown[] = [];
  const finish = () => ({
    kind,
    request: r,
    rows,
    role,
    title,
    stamp: hash(JSON.stringify(versions)),
  });
  if (r.kind === 'campaign') {
    requireAccess(manager);
    const c = db
      .prepare(
        'SELECT name,status,revision,created_at,updated_at FROM campaigns WHERE project_id=? AND id=?',
      )
      .get(pid, r.campaign_id) as { name: string; status: string } | undefined;
    requireState(c && (c.status === 'LIVE' || c.status === 'PAUSED') && c.status !== r.status);
    versions.push(c);
    rows.push({
      id: r.campaign_id,
      name: c.name,
      before: c.status === 'LIVE' ? 'Live' : 'Paused',
      after: r.status === 'LIVE' ? 'Live' : 'Paused',
    });
    return finish();
  }
  requireState(
    ids.length >= 1 &&
      ids.length <= 50 &&
      new Set(ids).size === ids.length &&
      (ids.length === 1 || kind === 'sequence' || kind === 'reopen'),
  );
  if (kind === 'reopen') requireAccess(manager);
  if (kind === 'sequence') requireAccess(role !== 'sales');
  const funnel = r.kind === 'sequence' ? funnels?.getFunnel(pid, r.sequence_id) : undefined;
  const pending = new Set<string>();
  if (funnel) {
    title += ' · ' + funnel.name + ' (' + funnel.status.toLowerCase() + ')';
    versions.push(funnel.updated_at, funnel.steps, project.active_version);
  }
  for (const id of ids) {
    const lead = getInternalLead(db, project, id);
    const stage = lead.stage!;
    const h = db
      .prepare(
        'SELECT owner_id,later_on,updated_at FROM sales_handoffs WHERE project_id=? AND lead_id=?',
      )
      .get(pid, id) as { owner_id: number | null; later_on: string | null } | undefined;
    const bda = role === 'researcher' && lead.assigned_to === user.id;
    const sales = role === 'sales' && h?.owner_id === user.id;
    const row: Row = { id, name: lead.name, before: stageLabels[stage], after: '' };
    rows.push(row);
    versions.push(
      lead.created_at,
      lead.revision,
      lead.assigned_to,
      lead.latest_run_id,
      lead.updated_at,
      stage,
      h,
    );
    if (kind === 'later')
      versions.push(
        db
          .prepare(
            "SELECT id,scheduled_at FROM sales_calls WHERE project_id=? AND lead_id=? AND status='SCHEDULED'",
          )
          .get(pid, id),
      );
    if (kind === 'sequence')
      versions.push(
        lead.contact_email,
        lead.brand_id,
        lead.training_version,
        lead.qualified_revision,
      );
    if (kind !== 'sequence') requireState(!lead.archived_at);
    if (r.reply_id) {
      const msg = latestReply(db, pid, id);
      requireState(msg && msg.id === r.reply_id);
      versions.push(msg.id, msg.handled_at, msg.reply_category, msg.from_email);
    }
    switch (r.kind) {
      case 'call': {
        requireAccess(manager || bda || sales);
        assertStageOpen(db, pid, id);
        requireState(!r.next_action_at || datedCallOutcomes.includes(r.outcome));
        const last = db
          .prepare(
            'SELECT id,outcome FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
          )
          .get(pid, id) as { outcome: CallOutcome } | undefined;
        versions.push(last);
        row.before = last ? callOutcomeLabels[last.outcome] : 'No calls';
        row.after =
          callOutcomeLabels[r.outcome] + (stage === 'QUALIFIED' ? ' (moves to Contacted)' : '');
        break;
      }
      case 'next_step':
        requireAccess(manager || bda || role === 'sales');
        versions.push(lead.sales_next_step_at);
        row.before = lead.sales_next_step || 'No next step';
        row.after = r.step;
        break;
      case 'stage':
        requireState(
          stage !== 'NOT_A_FIT' &&
            stage !== r.to &&
            allowedStageMoves(lead, stage, role).includes(r.to),
        );
        if (r.to === 'NOT_A_FIT' || (r.to === 'QUALIFIED' && ['NEW', 'ASSIGNED'].includes(stage))) {
          requireAccess(manager || bda);
          requireState(
            ['NEW', 'ASSIGNED', 'QUALIFIED'].includes(stage) &&
              !(r.to === 'QUALIFIED' && stage === 'NEW' && !manager),
          );
        }
        row.after = stageLabels[r.to];
        break;
      case 'later':
        requireAccess(manager || sales);
        requireState(h && laterAllowedStages.has(stage));
        if (r.later_on) validateLaterDate(r.later_on, clock(), readWorkingHours(db));
        row.before += h.later_on ? ' (previous date ' + h.later_on + ')' : '';
        row.after = 'Later (cancels any booked call)';
        break;
      case 'handoff':
        requireAccess(manager || bda);
        requireState(!h && allowedHandoffStages.has(stage));
        row.after = 'Sales queue · Interested · Stops sequences';
        break;
      case 'reopen':
        requireState(stage === 'NOT_A_FIT');
        row.after = lead.assigned_to ? 'Assigned' : 'New';
        break;
      case 'sequence':
        requireState(funnel && funnels);
        row.before = 'Outside sequence';
        row.after = funnel.name;
        if (!manager && !bda) row.skip = 'Another owner or unassigned';
        else
          try {
            if (!funnels.previewEnrollment(project, funnel, id, user, pending))
              row.skip = 'Already enrolled';
          } catch (error) {
            if (!(error instanceof HttpError)) throw error;
            row.skip = error.message;
          }
        break;
      case 'draft':
        assertStageOpen(db, pid, id);
        requireAccess(manager || bda || (role === 'sales' && r.video));
        requireState(!['UNSUBSCRIBED', 'BOUNCED', 'STOPPED'].includes(lead.outreach_status ?? ''));
        assertCanContact(db, recipientKey(lead.contact_email));
        if (r.mode === 'reply') {
          const msg = latestReply(db, pid, id);
          requireState(
            msg &&
              msg.id === r.reply_id &&
              recipientKey(msg.from_email) === recipientKey(lead.contact_email),
          );
        }
        if (r.video) versions.push(prefill(db, lead, user));
        versions.push(lead.contact_email, lead.brand_id);
        row.before = 'No email sent by chat';
        row.after = r.video ? 'Prepared video reply' : r.subject;
        break;
      case 'decline':
        requireAccess(manager || bda);
        requireState(r.reply_id);
        row.before = latestReply(db, pid, id)?.reply_category || 'Unclassified';
        row.after = 'Not interested · Mark handled';
    }
  }
  return finish();
}

export type Operations = {
  saveTraining: (
    project: Project,
    actor: string,
    body: { revision: number; rubric: unknown },
  ) => void;
} & Pick<Enrollment, 'enrollPrimary'> &
  ReturnType<typeof import('../sales').installSales> &
  ReturnType<typeof import('../check-decision').installCheckDecision> &
  ReturnType<typeof import('../campaigns').installCampaigns> &
  ReturnType<typeof import('../deal-fields').installDealFields> &
  ReturnType<typeof import('../inbox').installInbox> &
  ReturnType<typeof import('../handoff').installHandoff>;
export function applyChange(ctx: ChangeContext, plan: ChangePlan, body: unknown, ops: Operations) {
  const { db, project, user, funnels } = ctx;
  const ids = plan.rows.map((row) => row.id);
  const r = plan.request;
  const current = planChange(ctx, r, ids);
  requireState(JSON.stringify(current) === JSON.stringify(plan));
  const id = ids[0];
  const data = body ?? {};
  if (!['call', 'stage', 'later', 'handoff'].includes(r.kind)) z.strictObject({}).parse(data);
  switch (r.kind) {
    case 'training':
      return saveTrainingDraft(ctx, r, ops);
    case 'campaign':
      ops.setCampaignStatus(project, user, r.campaign_id, { status: r.status });
      break;
    case 'call': {
      const fields = z
        .strictObject({
          notes: text(4000).optional(),
          next_action_at: calendarDay.or(z.literal('')).optional(),
        })
        .parse(data);
      Object.assign(r, fields);
      if (!r.next_action_at) delete r.next_action_at;
      recordCall(
        db,
        project,
        plan.rows[0],
        { outcome: r.outcome, notes: r.notes ?? '', next_action_at: r.next_action_at ?? null },
        user.name,
        user.id,
      );
      break;
    }
    case 'stage': {
      const from = getInternalLead(db, project, id).stage!;
      const { reason } = z.strictObject({ reason: text(200).optional() }).parse(data);
      r.reason = reason ?? r.reason;
      if (r.to === 'NOT_A_FIT' || (r.to === 'QUALIFIED' && ['NEW', 'ASSIGNED'].includes(from))) {
        if (r.to === 'NOT_A_FIT') requiredText(200).parse(r.reason);
        ops.decideCompany(project, user, id, {
          from_stage: from,
          decision: r.to,
          reason: r.to === 'NOT_A_FIT' ? 'Other' : undefined,
          reason_text: r.reason,
        });
      } else
        moveStage(db, {
          projectId: project.id,
          leadId: id,
          user,
          from,
          to: r.to,
          reason: r.reason,
        });
      break;
    }
    case 'next_step':
      ops.setNextStep(project, user, id, {
        sales_next_step: r.step,
        updated_at: getInternalLead(db, project, id).sales_next_step_at ?? null,
      });
      break;
    case 'later':
      r.later_on =
        z.strictObject({ later_on: calendarDay.optional() }).parse(data).later_on ?? r.later_on;
      ops.setLater(project, user, id, { later_on: r.later_on });
      break;
    case 'handoff':
      r.note = z.strictObject({ note: requiredText(4000).optional() }).parse(data).note ?? r.note;
      ops.giveToSales(project, user, id, {
        note: r.note,
        from_stage: getInternalLead(db, project, id).stage,
        from: r.reply_id ? { reply: r.reply_id } : null,
        to: null,
      });
      break;
    case 'reopen':
      for (const company of ids)
        ops.reopenCompany(project, user, company, { from_stage: 'NOT_A_FIT' });
      break;
    case 'sequence': {
      const eligible = plan.rows.filter((row) => !row.skip).map((row) => row.id);
      requireState(funnels && eligible.length);
      const result = ops.enrollPrimary(
        project,
        funnels.getFunnel(project.id, r.sequence_id),
        eligible,
        user,
      );
      requireState(result.enrolled === eligible.length);
      break;
    }
    case 'decline':
      ops.classifyIncoming(project, user, id, r.reply_id!, { reply_category: 'NOT_INTERESTED' });
      break;
    case 'draft':
      break; // Opens the existing composer only.
  }
}
