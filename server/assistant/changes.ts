import { previewSales, applySales, type SalesCommand } from './sales-cards';
import { findDuplicate } from '../lead-import';
import { checkedUrl } from '../network';
import { leadSchema } from '../validation';
import { z } from 'zod';
import { callOutcomeLabels, datedCallOutcomes } from '../../shared/calls';
import { allowedStageMoves, stageLabels, type Stage } from '../../shared/stages';
import type { CallOutcome, Project, User } from '../../shared/types';
import { nextWorkingSlot, recipientZone, validateSendLaterTime } from '../../shared/send-later';
import { requireSendEnabled } from './guard';
import type { Compensation } from './undo';
import { campaignDraft } from '../campaigns';
import { editableTask } from '../tasks';
import { previousFields, updateCompany, type CompanyFields } from './company-update';
import { recordCall } from '../calls';
import { hash, type DB } from '../database';
import type { createFunnels } from '../funnels';
import { assertStageOpen } from '../gate';
import { allowedHandoffStages } from '../handoff';
import { getInternalLead } from '../lead-query';
import { assertCanContact, recipientKey } from '../outreach';
import { outreachAddresses, targetContactId } from '../outreach-address';
import { validateLaterDate, readWorkingHours, laterAllowedStages } from '../sales';
import { moveStage } from '../stages';
import { HttpError, calendarDay, requiredText, text } from '../validation';
import { prefill } from '../video';
import { planTraining, saveTrainingDraft, type TrainingCommand } from './coach';

type Scheduler = ReturnType<typeof import('../send-later').createSendLater>;
type Enrollment = ReturnType<ReturnType<typeof createFunnels>['install']>;
export type ChangeContext = {
  db: DB;
  project: Project;
  user: User;
  clock: () => number;
  actionId?: string;
  previewEmail?: Scheduler['previewEmail'];
  funnels?: Pick<Enrollment, 'getFunnel' | 'previewEnrollment'>;
};
export const sequenceDraftSchema = z.strictObject({
  name: requiredText(120),
  audience: text(300).optional(),
  based_on_sequence_id: z.int().positive().optional(),
  steps: z
    .array(
      z.strictObject({
        channel: z.enum(['email', 'call', 'task']),
        wait_days: z.int().min(0).max(60),
        brief: requiredText(300),
      }),
    )
    .min(1)
    .max(8),
});
type Command = (
  | ({ kind: 'sequence_draft' } & z.infer<typeof sequenceDraftSchema>)
  | { kind: 'email_send'; subject: string; body: string; send_at?: string; preview_at: number }
  | {
      kind: 'company_create';
      name: string;
      website?: string;
      country?: string;
      industry?: string;
      size?: string;
    }
  | { kind: 'comment'; text: string }
  | { kind: 'archive' | 'restore' }
  | { kind: 'task_update'; title?: string; due_at?: string; total?: number }
  | { kind: 'task_reopen' | 'task_delete' }
  | SalesCommand
  | TrainingCommand
  | { kind: 'task_create'; title: string; due_at?: string }
  | { kind: 'task_done'; task_id: number }
  | { kind: 'company_update'; fields: CompanyFields }
  | {
      kind: 'sequence_pause' | 'sequence_resume';
      sequence_id: number;
      enrollment_id?: number;
      until?: string;
    }
  | { kind: 'call'; outcome: CallOutcome; notes?: string; next_action_at?: string }
  | { kind: 'next_step'; step: string }
  | { kind: 'stage'; to: Stage; reason?: string }
  | { kind: 'later'; later_on?: string }
  | { kind: 'handoff'; note: string }
  | { kind: 'reopen' }
  | { kind: 'sequence'; sequence_id: number }
  | { kind: 'campaign_draft'; name: string; lane: string; channel?: string; brand_id?: number }
  | { kind: 'campaign'; campaign_id: number; status: 'LIVE' | 'PAUSED' }
  | {
      kind: 'draft';
      mode: 'first' | 'reply' | 'followup';
      subject: string;
      body: string;
      video?: boolean;
    }
  | { kind: 'decline' }
) & { selection?: string; reply_id?: number; category?: string };

type Row = {
  id: number;
  name: string;
  before: string;
  after: string;
  skip?: string;
  stamp?: string;
  mail?: ReturnType<Scheduler['previewEmail']> & {
    scheduled_for: number;
    zone: string;
    recipientHash: string;
  };
};
export type ChangePlan = {
  kind: Command['kind'];
  generationAttempts?: number;
  role: User['role'];
  request: Command;
  rows: Row[];
  stamp: string;
  href?: string;
  title: string;
};
// Retry bookkeeping is server-owned and separate from the proposed change.
export function matchesChangePlan(current: ChangePlan, saved: ChangePlan) {
  const { generationAttempts, replay, ...proposal } = saved as ChangePlan & { replay?: unknown };
  return JSON.stringify(current) === JSON.stringify(proposal);
}
const titles: Record<Command['kind'], string> = {
  sales_take: 'Take Sales lead',
  schedule_call: 'Book Sales call',
  reschedule_call: 'Reschedule Sales call',
  booked_result: 'Record Sales call result',
  company_create: 'Create company',
  comment: 'Add comment',
  archive: 'Archive companies',
  restore: 'Restore companies',
  task_update: 'Update tasks',
  task_reopen: 'Reopen task',
  task_delete: 'Delete task',
  task_create: 'Create task',
  task_done: 'Complete task',
  company_update: 'Update company details',
  sequence_pause: 'Pause sequence',
  sequence_resume: 'Resume sequence',
  training: 'Save training draft',
  call: 'Log call result',
  next_step: 'Set sales next step',
  stage: 'Move stage',
  later: 'Set Later date',
  handoff: 'Give to Sales',
  reopen: 'Reopen companies',
  sequence: 'Add to sequence',
  sequence_draft: 'Create sequence draft',
  campaign_draft: 'Create campaign draft',
  campaign: 'Change campaign status',
  email_send: 'Schedule email',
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
  if (r.kind === 'company_create') {
    const { kind: _, size, ...fields } = r;
    const input = leadSchema.safeParse({ ...fields, employee_count: size });
    requireState(input.success);
    if (input.data.website) checkedUrl(input.data.website);
    const duplicate = findDuplicate(db, pid, input.data);
    rows.push({
      id: 0,
      name: r.name,
      before: 'New company',
      after:
        [r.website, r.country, r.industry, size].filter(Boolean).join(' / ') || 'Add to project',
      ...(duplicate ? { skip: 'Company name or domain already exists.' } : {}),
    });
    versions.push(duplicate?.id);
    return finish();
  }
  if (kind === 'archive' || kind === 'restore') requireAccess(role !== 'sales');
  if (r.kind === 'task_update' || r.kind === 'task_reopen' || r.kind === 'task_delete') {
    requireState(
      ids.length > 0 &&
        ids.length <= 50 &&
        new Set(ids).size === ids.length &&
        (ids.length === 1 || r.kind === 'task_update'),
    );
    if (r.kind === 'task_update' && r.total)
      title += ' (first ' + ids.length + ' of ' + r.total + ' overdue)';
    for (const id of ids) {
      const task = editableTask(db, pid, id, user);
      requireAccess(task.owner_id === user.id);
      if (task.lead_id !== null)
        requireState(!getInternalLead(db, project, task.lead_id).archived_at);
      versions.push(task);
      if (r.kind === 'task_reopen') requireState(task.done_at);
      if (r.kind === 'task_update' && r.total)
        requireState(!task.done_at && task.due_at && Date.parse(task.due_at) < clock());
      const before = (task.done_at ? 'Done' : 'Open') + ' / ' + (task.due_at ?? 'No due date');
      const after =
        r.kind === 'task_update'
          ? [r.title, r.due_at].filter(Boolean).join(' / ')
          : r.kind === 'task_delete'
            ? 'Permanently deleted'
            : 'Open';
      rows.push({ id, name: task.title, before, after });
    }
    return finish();
  }
  if (r.kind === 'task_done') {
    const task = editableTask(db, pid, r.task_id, user);
    requireState(!task.done_at && ids.length === 1 && ids[0] === task.id);
    if (task.lead_id !== null)
      requireState(!getInternalLead(db, project, task.lead_id).archived_at);
    versions.push(task);
    rows.push({ id: task.id, name: task.title, before: 'Open', after: 'Done' });
    return finish();
  }
  if (r.kind === 'sequence_draft') {
    requireAccess(manager);
    const source = r.based_on_sequence_id
      ? funnels?.getFunnel(pid, r.based_on_sequence_id)
      : undefined;
    requireState(r.steps[0].channel === 'email' && r.steps.slice(1).every((s) => s.wait_days > 0));
    if (r.based_on_sequence_id) {
      requireState(
        source &&
          r.steps.length === source.steps.length &&
          r.steps.every((s, i) => s.channel === (source.steps[i].channel ?? 'email')),
      );
      title += ' · Copy of ' + source.name;
    } else {
      requireState(r.steps.every((s) => s.channel === 'email' || s.brief.length >= 3));
      title += ' · Uses AI';
    }
    versions.push(project.revision, project.active_version, source);
    rows.push({ id: 0, name: r.name, before: source?.status ?? 'New', after: 'Draft' });
    return finish();
  }
  if (r.kind === 'campaign_draft') {
    requireAccess(manager);
    const { input, brandName } = campaignDraft(db, pid, r);
    versions.push(input, brandName);
    rows.push({
      id: 0,
      name: r.name,
      before: 'New',
      after: [
        'Draft',
        input.campaign_type,
        input.lane,
        input.channel,
        brandName,
        input.service,
      ].join(' · '),
    });
    return finish();
  }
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
      (ids.length === 1 ||
        kind === 'email_send' ||
        kind === 'archive' ||
        kind === 'restore' ||
        !!r.selection ||
        kind === 'sequence' ||
        kind === 'reopen'),
  );
  if (kind === 'email_send') {
    requireSendEnabled(db, pid);
    requireAccess(role !== 'sales');
  }
  if (r.selection && ids.length > 1) {
    for (const id of ids) {
      try {
        const single = planChange(ctx, r, [id]);
        rows.push(single.rows[0]);
        versions.push(single.stamp);
      } catch (error) {
        if (!(error instanceof HttpError) || ![403, 409].includes(error.status)) throw error;
        const lead = getInternalLead(db, project, id);
        rows.push({
          id,
          name: lead.name,
          before: stageLabels[lead.stage!],
          after: '',
          skip: 'Not eligible for this change.',
        });
      }
    }
    requireState(rows.some((row) => !row.skip));
    return finish();
  }
  if (kind === 'reopen') requireAccess(manager);
  if (kind === 'sequence') requireAccess(role !== 'sales');
  const funnel = r.kind === 'sequence' ? funnels?.getFunnel(pid, r.sequence_id) : undefined;
  const pending = new Set<string>();
  if (funnel) {
    title += ' · ' + funnel.name + ' (' + funnel.status.toLowerCase() + ')';
    versions.push(funnel.updated_at, funnel.steps, project.active_version);
  }
  // Enrolling another row also touches funnel.updated_at. Compare the actual
  // sequence configuration for row checks while retaining the single-card stamp.
  const common = funnel && [
    funnel.created_at,
    funnel.steps,
    funnel.skip_weekends,
    funnel.stop_on_reply,
    funnel.track_opens,
    project.active_version,
  ];
  for (const id of ids) {
    const start = versions.length;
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
        outreachAddresses(db, lead).target?.email,
        lead.brand_id,
        lead.training_version,
        lead.qualified_revision,
      );
    if (kind === 'restore') {
      requireState(lead.archived_at);
      versions.push(lead.archived_at);
    } else if (kind !== 'sequence') requireState(!lead.archived_at);
    if (r.reply_id) {
      const msg = latestReply(db, pid, id);
      requireState(msg && msg.id === r.reply_id);
      versions.push(msg.id, msg.handled_at, msg.reply_category, msg.from_email);
    }
    switch (r.kind) {
      case 'sales_take':
      case 'schedule_call':
      case 'reschedule_call':
      case 'booked_result':
        row.after = previewSales(ctx, id, stage, r, versions);
        break;
      case 'comment':
        row.before = 'Team comment';
        row.after = r.text;
        break;
      case 'archive':
        row.after = 'Archived';
        break;
      case 'restore':
        row.before = 'Archived';
        row.after = stageLabels[stage];
        break;
      case 'task_create':
        row.before = 'New task';
        row.after = r.title;
        break;
      case 'company_update': {
        requireAccess(role !== 'sales');
        const before = previousFields(lead, r.fields);
        requireState(
          Object.entries(before).some(
            ([key, value]) => r.fields[key as keyof CompanyFields] !== value,
          ),
        );
        const describe = (values: CompanyFields) =>
          Object.entries(values)
            .map(([key, value]) => key + ': ' + (value || 'Empty'))
            .join(' \u00b7 ');
        row.before = describe(before);
        row.after = describe(r.fields);
        break;
      }
      case 'sequence_pause':
      case 'sequence_resume': {
        requireAccess(role !== 'sales');
        const sequence = funnels?.getFunnel(pid, r.sequence_id);
        requireState(sequence);
        const matches = db
          .prepare(
            `SELECT id,created_at,updated_at,paused_at,paused_until,next_step,next_send_at
          FROM funnel_enrollments WHERE project_id=? AND lead_id=? AND funnel_id=? AND status='QUEUED'
          AND (? IS NULL OR id=?) LIMIT 2`,
          )
          .all(pid, id, sequence.id, r.enrollment_id ?? null, r.enrollment_id ?? null) as {
          id: number;
          paused_at: string | null;
          paused_until: number | null;
        }[];
        requireState(matches.length === 1);
        const enrollment = matches[0];
        const paused =
          !!enrollment.paused_at &&
          (enrollment.paused_until === null || enrollment.paused_until > clock());
        requireState(r.kind === 'sequence_resume' ? paused : !paused);
        if (r.until) requireState(Date.parse(r.until + 'T09:00:00Z') > clock());
        r.enrollment_id = enrollment.id;
        versions.push(enrollment);
        title += ' \u00b7 ' + sequence.name;
        row.before = paused ? 'Paused' : 'Queued';
        row.after = paused ? 'Queued' : r.until ? 'Paused until ' + r.until : 'Paused indefinitely';
        break;
      }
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
      case 'email_send': {
        requireAccess(manager || bda);
        requireState(ctx.previewEmail);
        const { target } = outreachAddresses(db, lead);
        requireState(target);
        const recipient = recipientKey(target.email);
        requireState(!pending.has(recipient));
        pending.add(recipient);
        const zone = recipientZone(lead.country);
        const scheduled_for = nextWorkingSlot(
          Math.max(r.preview_at + 600000, r.send_at ? Date.parse(r.send_at) : 0),
          zone,
        );
        requireState(validateSendLaterTime(scheduled_for, r.preview_at, lead.country).ok);
        row.mail = {
          ...ctx.previewEmail(project, lead, user, r),
          scheduled_for,
          zone,
          recipientHash: hash(target.email),
        };
        row.after = 'Scheduled email';
        versions.push(row.mail, r.subject, r.body);
        break;
      }
      case 'draft':
        assertStageOpen(db, pid, id);
        requireAccess(manager || bda || (role === 'sales' && r.video));
        requireState(!['UNSUBSCRIBED', 'BOUNCED', 'STOPPED'].includes(lead.outreach_status ?? ''));
        // Without a default recipient the composer opens empty and says why.
        if (r.mode === 'reply' || !outreachAddresses(db, lead).target)
          assertCanContact(db, recipientKey(lead.contact_email), null, r.mode === 'reply');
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
    if (r.selection || kind === 'reopen' || kind === 'sequence') {
      const event = db
        .prepare('SELECT max(id) FROM lead_status_events WHERE project_id=? AND lead_id=?')
        .pluck()
        .get(pid, id);
      row.stamp = hash(JSON.stringify([common, versions.slice(start), event, row]));
    }
  }
  return finish();
}

export type Operations = {
  createLead: (project: Project, user: User, body: unknown) => { id?: number; duplicate?: unknown };

  updateLead: (
    project: Project,
    user: User,
    leadId: number,
    revision: number,
    body: Record<string, unknown>,
  ) => void;
  saveTraining: (
    project: Project,
    actor: string,
    body: { revision: number; rubric: unknown },
  ) => void;
} & Pick<Scheduler, 'scheduleEmail' | 'previewEmail' | 'cancelScheduled'> &
  Pick<
    Enrollment,
    | 'generateFunnelDraft'
    | 'createFunnel'
    | 'duplicateFunnel'
    | 'enrollPrimary'
    | 'pauseEnrollment'
    | 'resumeEnrollment'
  > &
  ReturnType<typeof import('../archive').installArchive> &
  ReturnType<typeof import('../crm').installCrm> &
  ReturnType<typeof import('../tasks').installTasks> &
  ReturnType<typeof import('../sales').installSales> &
  ReturnType<typeof import('../check-decision').installCheckDecision> &
  ReturnType<typeof import('../campaigns').installCampaigns> &
  ReturnType<typeof import('../deal-fields').installDealFields> &
  ReturnType<typeof import('../inbox').installInbox> &
  ReturnType<typeof import('../handoff').installHandoff>;
export function applyChange(
  ctx: ChangeContext,
  plan: ChangePlan,
  body: unknown,
  ops: Operations,
  emails?: import('../../shared/funnels').FunnelStep[],
): Compensation | void {
  const { db, project, user, funnels } = ctx;
  const ids = plan.rows.map((row) => row.id);
  const r = plan.request;
  if (ids.length > 1 && (r.selection || r.kind === 'sequence' || r.kind === 'reopen')) {
    requireState(plan.role === user.role && ids.length <= 50 && new Set(ids).size === ids.length);
    for (const row of plan.rows) {
      if (row.skip) continue;
      try {
        const fresh = planChange(ctx, r, [row.id]);
        if (row.stamp && fresh.rows[0].stamp === row.stamp && fresh.title === plan.title) continue;
      } catch (error) {
        if (
          !(error instanceof HttpError) ||
          (![404, 409].includes(error.status) && !(r.selection && error.status === 403))
        )
          throw error;
      }
      row.skip = 'Company or eligibility changed. Ask again.';
    }
    requireState(plan.rows.some((row) => !row.skip));
  } else {
    const current = planChange({ ...ctx, previewEmail: ops.previewEmail }, r, ids);
    requireState(matchesChangePlan(current, plan));
  }
  const id = ids[0];
  const data = body ?? {};
  if (!['call', 'stage', 'later', 'handoff', 'booked_result'].includes(r.kind))
    z.strictObject({}).parse(data);
  switch (r.kind) {
    case 'email_send': {
      // The scheduler scopes request IDs by lead. Two distinct cards with
      // identical copy must never share an Outbox row or its Undo.
      const request_id = ctx.actionId;
      requireState(request_id);
      const scheduled = plan.rows.map((row) => {
        const mail = row.mail;
        requireState(mail);
        const lead = getInternalLead(db, project, row.id);
        mail.scheduled_for = nextWorkingSlot(
          Math.max(mail.scheduled_for, ctx.clock() + 600000),
          mail.zone,
        );
        const { target } = outreachAddresses(db, lead);
        requireState(target && hash(target.email) === mail.recipientHash);
        const contactId = targetContactId(lead, target);
        const item = ops.scheduleEmail(
          project,
          lead,
          user,
          {
            to: target.email,
            ...(contactId === null ? {} : { contact_id: contactId }),
            subject: r.subject,
            body: r.body,
            scheduled_for: mail.scheduled_for,
            request_id,
          },
          mail.senderHash,
        );
        return { id: item.id, revision: item.revision };
      });
      return { kind: r.kind, scheduled };
    }
    case 'sequence_draft': {
      let draft;
      if (r.based_on_sequence_id) {
        requireState(funnels);
        draft = ops.duplicateFunnel(
          project,
          user,
          funnels.getFunnel(project.id, r.based_on_sequence_id),
          r.name,
          r.audience,
          r.steps.map((s) => s.wait_days),
        );
      } else {
        requireState(
          emails && emails.length === r.steps.filter((s) => s.channel === 'email').length,
        );
        let next = 0;
        const steps = r.steps.map((s) =>
          s.channel === 'email'
            ? { ...emails[next++], delay_days: s.wait_days }
            : {
                channel: s.channel,
                delay_days: s.wait_days,
                send_time: '09:30',
                title: s.brief.slice(0, 120),
                note: s.brief.length > 120 ? s.brief : '',
              },
        );
        draft = ops.createFunnel(
          project,
          user,
          { name: r.name, audience: r.audience, steps },
          true,
        );
      }
      plan.href = '#projects/' + project.id + '/funnels/' + draft.id;
      break;
    }
    case 'sales_take':
    case 'schedule_call':
    case 'reschedule_call':
    case 'booked_result':
      return applySales(ctx, ops, id, r, data);
    case 'company_create': {
      if (!plan.rows[0].skip) {
        const { kind: _, size, ...fields } = r;
        requireState(ops.createLead(project, user, { ...fields, employee_count: size }).id);
      }
      break;
    }
    case 'comment':
      ops.addComment(project.id, id, user, { body: r.text });
      break;
    case 'archive':
      for (const leadId of ids)
        ops.archiveLead(project, user, leadId, {
          reason: 'OTHER',
          note: 'Archived by request in Assistant',
        });
      break;
    case 'restore':
      for (const leadId of ids) ops.restoreLead(project, user, leadId);
      break;
    case 'task_update': {
      const previous = ids.map((id) => {
        const { title, due_at } = editableTask(db, project.id, id, user);
        ops.updateTask(project, user, id, { title: r.title, due_at: r.due_at });
        return { id, title, due_at };
      });
      return { kind: r.kind, previous };
    }
    case 'task_delete':
      ops.deleteTask(project, user, id);
      break;
    case 'task_reopen': {
      const completed = editableTask(db, project.id, id, user).done_at!;
      ops.reopenTask(project, user, id);
      return { kind: r.kind, taskId: id, completed };
    }
    case 'task_create':
      return {
        kind: r.kind,
        taskId: ops.createTask(project, user, { lead_id: id, title: r.title, due_at: r.due_at }).id,
      };
    case 'task_done':
      ops.setTaskDone(project, user, r.task_id, true);
      return { kind: r.kind, taskId: r.task_id };
    case 'company_update': {
      const lead = getInternalLead(db, project, id);
      const fields = previousFields(lead, r.fields);
      updateCompany(ctx, ops, lead, r.fields);
      return { kind: r.kind, id, fields };
    }
    case 'sequence_pause':
    case 'sequence_resume': {
      requireState(funnels && r.enrollment_id);
      const sequence = funnels.getFunnel(project.id, r.sequence_id);
      if (r.kind === 'sequence_pause')
        ops.pauseEnrollment(project, sequence, r.enrollment_id, user, { until: r.until });
      else ops.resumeEnrollment(project, sequence, r.enrollment_id, user);
      break;
    }
    case 'training':
      return saveTrainingDraft(ctx, r, ops);
    case 'campaign_draft': {
      const draft = ops.createCampaign(project, user, campaignDraft(db, project.id, r).input);
      plan.href = '#projects/' + project.id + '/campaigns/' + draft.id;
      break;
    }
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
      const moves: { id: number; from: Stage }[] = [];
      const { reason } = z.strictObject({ reason: text(200).optional() }).parse(data);
      r.reason = reason ?? r.reason;
      const eligible = plan.rows.filter((row) => !row.skip);
      for (const { id } of eligible) {
        const from = getInternalLead(db, project, id).stage!;
        if (r.to === 'NOT_A_FIT' || (r.to === 'QUALIFIED' && ['NEW', 'ASSIGNED'].includes(from))) {
          if (r.to === 'NOT_A_FIT') requiredText(200).parse(r.reason);
          ops.decideCompany(project, user, id, {
            from_stage: from,
            decision: r.to,
            reason: r.to === 'NOT_A_FIT' ? 'Other' : undefined,
            reason_text: r.reason,
          });
        } else {
          moveStage(db, {
            projectId: project.id,
            leadId: id,
            user,
            from,
            to: r.to,
            reason: r.reason,
          });
          const after = getInternalLead(db, project, id);
          if (allowedStageMoves(after, r.to, user.role).includes(from)) moves.push({ id, from });
        }
      }
      if (moves.length === eligible.length)
        return { kind: 'stage', id: moves[0].id, from: moves[0].from, to: r.to, moves };
      break;
    }
    case 'next_step': {
      const lead = getInternalLead(db, project, id);
      ops.setNextStep(project, user, id, {
        sales_next_step: r.step,
        updated_at: lead.sales_next_step_at ?? null,
      });
      if (lead.sales_next_step !== r.step)
        return { kind: r.kind, id, step: lead.sales_next_step ?? '' };
      break;
    }
    case 'later':
      r.later_on =
        z.strictObject({ later_on: calendarDay.optional() }).parse(data).later_on ?? r.later_on;
      for (const { id, skip } of plan.rows)
        if (!skip) ops.setLater(project, user, id, { later_on: r.later_on });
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
      for (const row of plan.rows)
        if (!row.skip) ops.reopenCompany(project, user, row.id, { from_stage: 'NOT_A_FIT' });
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
