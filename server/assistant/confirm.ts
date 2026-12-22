import type { Plan } from './actions';

const actions: Record<Plan['kind'], string> = {
  sales: 'make this assignment',
  bda: 'make this assignment',
  find_companies: 'start this search',
  fill_details: 'start this research',
  sales_take: 'take this Sales lead',
  schedule_call: 'book this Sales call',
  reschedule_call: 'reschedule this Sales call',
  booked_result: 'record this call result',
  company_create: 'add this company',
  comment: 'add this comment',
  archive: 'archive what the card lists',
  restore: 'restore what the card lists',
  company_update: 'update these company details',
  task_create: 'create this task',
  task_update: 'update this task',
  task_done: 'complete this task',
  task_reopen: 'reopen this task',
  task_delete: 'delete this task',
  training: 'save this training draft',
  call: 'log this call',
  next_step: 'set this next step',
  stage: 'make this stage change',
  later: 'set this Later date',
  handoff: 'make this Sales hand-off',
  reopen: 'reopen what the card lists',
  sequence: 'add to this sequence',
  sequence_draft: 'save this sequence draft',
  sequence_pause: 'pause this sequence',
  sequence_resume: 'resume this sequence',
  campaign: 'pause this campaign',
  campaign_draft: 'save this campaign draft',
  email_send: 'schedule this email',
  draft: 'open this draft in the composer',
  decline: 'log this as not interested',
};

type Card = {
  kind: Plan['kind'];
  request?: { kind: string; status?: string; enrollment_id?: number };
  rows?: { skip?: string }[];
};

/**
 * Names what the waiting card really does, so an answer cannot ask people to confirm something
 * else. Null when every row is skipped: the card then has nothing to confirm.
 */
export function confirmSentence({ kind, request, rows }: Card): string | null {
  const count = rows?.filter((row) => !row.skip).length ?? 1;
  if (!count) return null;
  let action = actions[kind];
  if (kind === 'campaign' && request?.status === 'LIVE') action = 'resume this campaign';
  if (kind === 'task_update' && count > 1) action = 'update these tasks';
  if (kind === 'email_send' && count > 1) action = 'schedule these emails';
  if ((kind === 'sequence_pause' || kind === 'sequence_resume') && request?.enrollment_id)
    action += ' for this company only';
  return `Press Confirm to ${action}.`;
}
