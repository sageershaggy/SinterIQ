import type { View } from '../../shared/project-nav';
import type { Project, User } from '../../shared/types';
import type { DB } from '../database';
import { sendEnabled, toolsEnabled } from './guard';
import { pickSkill } from './skills';
import { toolSpecs } from './tools';

type Group = 'Find out' | 'Get things done' | 'Build';

/** Plain words for every tool the chat can be given. A test keeps this list complete. */
export const toolLabels: Readonly<Record<string, readonly [Group, string]>> = {
  get_company: ['Find out', 'Explain the open company: stage, next step and what the check found'],
  ask_user: ['Find out', 'Offer choices to pick from, so you do not have to retype'],
  get_my_day: ['Find out', 'Plan your day: what to do first and what is due'],
  find_companies: [
    'Find out',
    'Search this project’s companies by name, stage, owner or calls due',
  ],
  get_pipeline: ['Find out', 'Pipeline counts by stage and stalled companies'],
  get_scorecard: ['Find out', 'This week’s scorecard'],
  get_campaign_results: ['Find out', 'Campaign and sequence results'],
  get_sequence_results: ['Find out', 'Campaign and sequence results'],
  get_revenue: ['Find out', 'Revenue won and lost by month'],
  tasks: ['Find out', 'Your tasks and a company’s tasks'],
  calls: ['Find out', 'Your Calls queue'],
  campaigns: ['Find out', 'Campaigns in this project'],
  sequences: ['Find out', 'Sequences in this project'],
  inbox: ['Find out', 'Replies waiting in the inbox'],
  team: ['Find out', 'Team workload'],
  activity: ['Find out', 'A company’s timeline'],
  propose_assignment: ['Get things done', 'Assign companies to a BDA or Sales'],
  propose_call: ['Get things done', 'Log a call'],
  propose_next_step: ['Get things done', 'Set the next step'],
  propose_stage: ['Get things done', 'Move a company to another stage'],
  propose_later: ['Get things done', 'Set a company to Later'],
  propose_handoff: ['Get things done', 'Give a company to Sales'],
  propose_reopen: ['Get things done', 'Reopen a company marked Not a fit'],
  propose_sequence: ['Get things done', 'Add a company to a sequence, pause or resume it'],
  propose_sequence_pause: ['Get things done', 'Add a company to a sequence, pause or resume it'],
  propose_sequence_resume: ['Get things done', 'Add a company to a sequence, pause or resume it'],
  propose_campaign: ['Get things done', 'Start or pause a campaign'],
  propose_email_send: ['Get things done', 'Schedule an approved email'],
  propose_fill_details: ['Get things done', 'Fill missing company details from its website'],
  propose_task_create: ['Get things done', 'Create, complete, change or delete your tasks'],
  propose_task_done: ['Get things done', 'Create, complete, change or delete your tasks'],
  propose_task_update: ['Get things done', 'Create, complete, change or delete your tasks'],
  propose_task_reopen: ['Get things done', 'Create, complete, change or delete your tasks'],
  propose_task_delete: ['Get things done', 'Create, complete, change or delete your tasks'],
  propose_company_update: ['Get things done', 'Edit company details'],
  propose_comment: ['Get things done', 'Add a team comment'],
  propose_archive: ['Get things done', 'Archive or restore a company'],
  propose_restore: ['Get things done', 'Archive or restore a company'],
  propose_sales_take: ['Get things done', 'Take a company waiting for Sales'],
  propose_sales_call: ['Get things done', 'Book a Sales call'],
  propose_sales_call_result: ['Get things done', 'Record a Sales call result'],
  propose_campaign_draft: ['Build', 'Draft a new campaign'],
  propose_sequence_draft: ['Build', 'Draft a new sequence'],
  propose_company_create: ['Build', 'Add a new company'],
  propose_find_companies: ['Build', 'Find new companies outside IMT'],
};

// Fixed whole-message forms only, so a real question ("what can I do to win this deal") still
// goes to the engine.
const ask =
  /^(?:(?:hi|hello|hey|ok|okay|so)[,!.\s]+)*(?:(?:what|which)\s+(?:all\s+|else\s+|things\s+)*(?:(?:can|could|cann)\s+(?:i|we|you)|(?:i|we|you)\s+(?:can|could|cann))\s+(?:do|ask(?:\s+you)?|use|help(?:\s+(?:me|us))?(?:\s+with)?)|what\s+(?:do|are)\s+you\s+(?:do|able\s+to\s+do|for)|how\s+(?:can|could)\s+you\s+help(?:\s+(?:me|us))?|what\s+are\s+your\s+(?:capabilities|features|skills)|help|capabilities)(?:\s+(?:here|for\s+me|with\s+you|in\s+imt|(?:on|in)\s+this\s+(?:page|screen|view)))*\s*[?.!]*$/i;

export function capabilityQuestion(text: string) {
  const request = text
    .trim()
    .replace(/^(?:please|can you tell me|tell me|show me)\s+/i, '')
    .replace(/\s+/g, ' ');
  return ask.test(request);
}

interface Feature {
  group: Group;
  text: string;
  /** Matches a starter's key. */
  key: string;
}

// Features that run without chat tools: briefs, email help, practice, coaching and answers.
function features(role: User['role'], company: boolean): Feature[] {
  const list: Feature[] = [];
  if (company) {
    list.push({ group: 'Find out', key: 'brief', text: 'Prepare me for this call: a short brief' });
    if (role !== 'sales')
      list.push({ group: 'Find out', key: 'why', text: 'Why contact this company now?' });
    list.push({
      group: 'Get things done',
      key: 'email',
      text:
        role === 'sales'
          ? 'Draft a reply or triage the latest reply (Sales sends only the prepared video reply)'
          : 'Draft a first email, a reply or a follow-up, or triage the latest reply',
    });
    if (role !== 'admin')
      list.push({ group: 'Get things done', key: 'practice', text: 'Practice a call' });
  }
  list.push({ group: 'Find out', key: 'answers', text: 'Look up an approved answer' });
  if (role === 'admin')
    list.push({ group: 'Build', key: 'coach', text: 'Improve the training rules with the coach' });
  return list;
}

/**
 * What this person can ask on this page, from the same tool list the chat would get (role, page
 * and switches). Built from code only: no AI call and the same answer every time.
 */
export function capabilityAnswer(
  ctx: { db: DB; project: Project; user: User },
  view: View,
  companyId: number | null,
): string {
  const { db, project, user } = ctx;
  const skill = pickSkill(view, companyId, user.role);
  const on = toolsEnabled(db, project.id, user.id).ok;
  const names = on
    ? toolSpecs(skill, user.role, sendEnabled(db, project.id)).map((t) => t.name)
    : [];
  const available = new Set<string>(names);
  const found: Feature[] = names.flatMap((name) => {
    const label = toolLabels[name];
    return label ? [{ group: label[0], text: label[1], key: name }] : [];
  });
  const extra = features(user.role, companyId !== null);
  for (const feature of extra) available.add(feature.key);
  const groups: Group[] = ['Find out', 'Get things done', 'Build'];
  const lines = [
    on
      ? 'Here is what I can do for you on this page. A change is prepared as a card and happens only when you press Confirm.'
      : 'Assistant tools are off for you here, so I cannot read or prepare anything. These still work:',
  ];
  for (const group of groups) {
    const items = [
      ...new Set([...found, ...extra].filter((f) => f.group === group).map((f) => f.text)),
    ];
    if (items.length) lines.push('', `**${group}**`, ...items.map((item) => '- ' + item));
  }
  const starters = (skill.starters ?? []).filter((s) => available.has(s.tool)).slice(0, 4);
  if (starters.length) lines.push('', '**Try asking**', ...starters.map((s) => '- ' + s.text));
  return lines.join('\n');
}
