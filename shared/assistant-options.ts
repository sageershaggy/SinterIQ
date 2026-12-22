export type OptionGroup = 'Find out' | 'Get things done' | 'Build';

/**
 * One line of "What can I do?". `needs` lists the chat tools or features behind it: the line shows
 * when all are available. A click either asks a complete question or puts a sentence in the message
 * box to finish. `{company}` becomes the open company, or the one the person picks.
 */
export interface AssistantOption {
  group: OptionGroup;
  text: string;
  needs: readonly string[];
  ask?: string;
  fill?: string;
}

const option = (
  group: OptionGroup,
  text: string,
  needs: string | readonly string[],
  click: { ask: string } | { fill: string },
): AssistantOption => ({
  group,
  text,
  needs: typeof needs === 'string' ? [needs] : needs,
  ...click,
});

// The first lines of each group show at once and the rest open with "Show all", so the most used
// come first.
export const assistantOptions: readonly AssistantOption[] = [
  option('Find out', 'Plan your day: what to do first and what is due', 'get_my_day', {
    ask: 'What should I do first today?',
  }),
  option('Find out', 'Prepare for a call: a short brief', 'brief', {
    ask: 'Prepare me for this call',
  }),
  option('Find out', 'Why contact this company now?', 'why', {
    ask: 'Why contact this company now?',
  }),
  option(
    'Find out',
    'Explain a company: stage, next step and what the check found',
    'get_company',
    {
      ask: 'Explain {company}: its stage, its next step and what the check found.',
    },
  ),
  option('Find out', 'Search this project’s companies', 'find_companies', {
    fill: 'Show companies in this project that ',
  }),
  option('Find out', 'Pipeline counts by stage and stalled companies', 'get_pipeline', {
    ask: 'How many companies are at each stage, and which are stalled?',
  }),
  option('Find out', 'This week’s scorecard', 'get_scorecard', {
    ask: 'How is this week’s scorecard?',
  }),
  option('Find out', 'Your open tasks', 'tasks', { ask: 'Show my open tasks.' }),
  option('Find out', 'Your Calls queue', 'calls', { ask: 'Show my Calls queue.' }),
  option('Find out', 'Replies waiting in the inbox', 'inbox', {
    ask: 'Which replies are waiting in the inbox?',
  }),
  option('Find out', 'Campaign results', 'get_campaign_results', {
    ask: 'Show campaign results.',
  }),
  option('Find out', 'Sequence results', 'get_sequence_results', {
    ask: 'Show sequence results.',
  }),
  option('Find out', 'Revenue won and lost by month', 'get_revenue', {
    ask: 'Show the revenue won and lost by month.',
  }),
  option('Find out', 'Team workload', 'team', { ask: 'Show the team’s workload.' }),
  option('Find out', 'A company’s timeline', 'activity', {
    ask: 'Show the recent activity of {company}.',
  }),
  option('Find out', 'A company’s tasks', 'tasks', { ask: 'Show the tasks of {company}.' }),
  option('Find out', 'Campaigns in this project', 'campaigns', {
    ask: 'Show the campaigns in this project.',
  }),
  option('Find out', 'Sequences in this project', 'sequences', {
    ask: 'Show the sequences in this project.',
  }),
  option('Find out', 'Look up an approved answer', 'answers', {
    fill: 'Find an approved answer about ',
  }),

  option('Get things done', 'Take a company waiting for Sales', 'propose_sales_take', {
    ask: 'Take the Sales lead for {company}.',
  }),
  option('Get things done', 'Assign a company to a BDA', 'propose_assignment', {
    fill: 'Assign {company} to BDA ',
  }),
  option('Get things done', 'Log a call', 'propose_call', {
    fill: 'Log a call for {company}. Result: ',
  }),
  option('Get things done', 'Set the next step', 'propose_next_step', {
    fill: 'Set the sales next step for {company} to ',
  }),
  option('Get things done', 'Move a company to another stage', 'propose_stage', {
    fill: 'Move {company} to ',
  }),
  option('Get things done', 'Give a company to Sales', 'propose_handoff', {
    fill: 'Give {company} to Sales with this note: ',
  }),
  option('Get things done', 'Create a task', 'propose_task_create', {
    fill: 'Create a task for {company} to ',
  }),
  option('Get things done', 'Draft a first email', 'email', { ask: 'Draft a first email' }),
  option('Get things done', 'Draft a follow-up after a call', 'email', {
    ask: 'Draft a follow-up after a call',
  }),
  option('Get things done', 'Draft a reply', 'reply', { ask: 'Draft a reply' }),
  option('Get things done', 'Triage the latest reply', 'reply', {
    ask: 'Triage the latest reply',
  }),
  option('Get things done', 'Practice a call', 'practice', { ask: 'Practice a call' }),
  option('Get things done', 'Book a Sales call', 'propose_sales_call', {
    fill: 'Book a Sales call for {company} on ',
  }),
  option(
    'Get things done',
    'Record a Sales call result',
    ['propose_sales_call_result', 'get_company'],
    {
      fill: 'Record the result of the booked Sales call for {company} as ',
    },
  ),
  option('Get things done', 'Set a company to Later', 'propose_later', {
    fill: 'Set {company} to Later on ',
  }),
  option('Get things done', 'Reopen a company marked Not a fit', 'propose_reopen', {
    ask: 'Reopen {company}.',
  }),
  option(
    'Get things done',
    'Fill missing company details from its website',
    'propose_fill_details',
    {
      ask: 'Fill in the missing details of {company} from its website.',
    },
  ),
  option('Get things done', 'Edit company details', 'propose_company_update', {
    fill: 'Change the details of {company}: ',
  }),
  option('Get things done', 'Add a team comment', 'propose_comment', {
    fill: 'Add a comment on {company}: ',
  }),
  option(
    'Get things done',
    'Share all unassigned companies between the BDAs',
    'propose_assignment',
    { ask: 'Share all unassigned companies between the BDAs.' },
  ),
  option('Get things done', 'Give a waiting company to someone in Sales', 'propose_assignment', {
    ask: 'Give {company} to whoever is free in Sales.',
  }),
  // These list the tasks first: a card needs a task the person picked or its number.
  option('Get things done', 'Complete a task', 'propose_task_done', {
    ask: 'Show my open tasks. I want to complete one.',
  }),
  option('Get things done', 'Change a task', 'propose_task_update', {
    ask: 'Show my open tasks. I want to change one.',
  }),
  option('Get things done', 'Reopen a task', 'propose_task_reopen', {
    ask: 'Show my completed tasks. I want to reopen one.',
  }),
  option('Get things done', 'Delete a task', 'propose_task_delete', {
    ask: 'Show my open tasks. I want to delete one.',
  }),
  option('Get things done', 'Add a company to a sequence', 'propose_sequence', {
    fill: 'Add {company} to sequence ',
  }),
  option('Get things done', 'Pause a company’s sequence', 'propose_sequence_pause', {
    fill: 'For {company}, pause sequence ',
  }),
  option('Get things done', 'Resume a company’s sequence', 'propose_sequence_resume', {
    fill: 'For {company}, resume sequence ',
  }),
  option('Get things done', 'Start a campaign', 'propose_campaign', { fill: 'Start campaign ' }),
  option('Get things done', 'Pause a campaign', 'propose_campaign', { fill: 'Pause campaign ' }),
  option('Get things done', 'Schedule an approved email', 'propose_email_send', {
    fill: 'Send this email to {company}. Subject: ',
  }),
  option('Get things done', 'Archive a company', 'propose_archive', { ask: 'Archive {company}.' }),
  option('Get things done', 'Restore an archived company', 'propose_restore', {
    fill: 'Restore archived company ',
  }),

  option('Build', 'Add a new company', 'propose_company_create', {
    fill: 'Add a new company named ',
  }),
  option('Build', 'Find new companies outside IMT', 'propose_find_companies', {
    fill: 'Find new companies outside IMT: ',
  }),
  option('Build', 'Draft a new campaign', 'propose_campaign_draft', {
    fill: 'Create a campaign called ',
  }),
  option('Build', 'Draft a new sequence', 'propose_sequence_draft', {
    fill: 'Make a sequence for ',
  }),
  option('Build', 'Review the training rules with the coach', 'coach', {
    ask: 'Review my training rules',
  }),
];

/** Works without its own line: chat offers choices by itself. */
export const unlistedTools: ReadonlySet<string> = new Set(['ask_user']);

const byText = new Map(assistantOptions.map((item) => [item.text, item]));
export const assistantOption = (text: string) => byText.get(text);

/** The sentence with its company: by number, or the open one when it is asked at once. */
export function optionText(template: string, companyId?: number | null) {
  return template.replace('{company}', companyId ? `company ${companyId}` : 'this company');
}
