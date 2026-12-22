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

/** Names what the waiting card really does, so an answer cannot ask people to confirm something else. */
export function confirmSentence(kind: Plan['kind'], campaignStatus?: string) {
  const action =
    kind === 'campaign' && campaignStatus === 'LIVE' ? 'resume this campaign' : actions[kind];
  return `Press Confirm to ${action}.`;
}
