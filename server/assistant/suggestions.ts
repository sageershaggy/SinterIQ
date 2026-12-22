import type { FilterPage, Suggestion, SuggestionFilter, Suggestions } from '../../shared/assistant';
import {
  ASSIGNED_TO_ANYONE,
  ASSIGNED_TO_ME,
  UNASSIGNED,
  calendarDayInTimeZone,
  emptyFacets,
  facetParams,
  parseTimeZone,
  type LeadFacets,
} from '../../shared/lead-filters';
import type { Project, User } from '../../shared/types';
import { countCallbacks } from '../calls';
import type { DB } from '../database';
import { countFocusedFunnels } from '../funnels';
import { countFocusedReplies } from '../inbox';
import { leadFilter, leadQuerySchema } from '../lead-query';
import { countBoardCards } from '../pipeline-board';
import { scheduledCallCounts } from '../sales';
import { signalCounts } from '../signals';
import { countFocusedTasks } from '../tasks';
import { recordRules } from '../nba/candidates';
import { savedWorkspaceZone } from '../workspace-profile-schema';
import { modelName } from './projections';

type Viewer = Pick<User, 'id' | 'role'>;

// Insertion order is priority. Only navigation and explicit, fixed chat prompts
// leave this module. Neither the queues nor their contents are chat inputs.
export function readSuggestions(
  db: DB,
  project: Project,
  viewer: Viewer,
  viewing: boolean,
  view: string,
  companyId: number | undefined,
  now: number,
  zone?: string,
): Suggestions {
  const pid = project.id;
  const base = '#projects/' + pid;
  const items: Suggestion[] = [];
  const admin = viewer.role === 'admin';
  const sales = viewer.role === 'sales';
  const tz = parseTimeZone(zone || savedWorkspaceZone(db)) ?? parseTimeZone('UTC')!;
  function link(
    id: string,
    title: string,
    reason: string,
    path: string,
    count?: number,
    truncated = false,
  ) {
    if (count === 0 || items.length >= 5) return;
    items.push({
      id,
      title,
      reason,
      kind: 'link',
      uses_ai: false,
      href: base + '/' + path,
      ...(count !== undefined && { count }),
      ...(truncated && { truncated }),
    });
  }
  function list<V extends FilterPage>(
    page: V,
    focus: SuggestionFilter<V>,
    title: string,
    reason: string,
    count: number,
    extra = '',
  ) {
    const truncated = (page === 'tasks' || page === 'calls') && count > 500;
    link(
      focus,
      title,
      reason,
      page + '?focus=' + focus + extra,
      truncated ? 500 : count,
      truncated,
    );
  }
  function tasks(focus: SuggestionFilter<'tasks'>, lead?: number) {
    const overdue = focus === 'overdue';
    list(
      'tasks',
      focus,
      overdue ? 'Overdue tasks' : 'Due later today',
      lead ? 'Open tasks for this company.' : 'Open tasks assigned to you.',
      countFocusedTasks(db, pid, viewer.id, now, focus, tz.raw, lead),
      '&tz=' + encodeURIComponent(tz.raw) + (lead ? '&lead_id=' + lead : ''),
    );
  }
  if (companyId !== undefined) {
    return recordSuggestions(companyId);
  }

  function replies(focus: SuggestionFilter<'inbox'>, reason: string) {
    list(
      'inbox',
      focus,
      focus === 'unowned' ? 'Replies without an owner' : 'Waiting replies',
      reason,
      countFocusedReplies(db, viewer, pid, focus, now),
    );
  }
  if ((view === 'leads' || view === 'review') && !sales) {
    const mine = admin ? [] : [ASSIGNED_TO_ME];
    function companies(id: string, title: string, reason: string, filters: Partial<LeadFacets>) {
      if (items.length >= 5) return;
      const facets = { ...emptyFacets, assignee: mine, ...filters };
      const { where, params } = leadFilter(
        project,
        leadQuerySchema.parse({ assignee: mine, ...filters }),
        viewer.id,
        true,
        { role: viewer.role, nowMs: now },
      );
      const n = db
        .prepare('SELECT count(*) FROM leads l WHERE ' + where)
        .pluck()
        .get(...params) as number;
      link(id, title, reason, 'leads?' + new URLSearchParams(facetParams(facets)), n);
    }
    const stages: LeadFacets['lead_status'] = ['NEW', 'ASSIGNED'];
    companies('review', 'Needs review', 'A current check needs a decision.', {
      qualification: ['NEEDS_REVIEW'],
      lead_status: stages,
    });
    if (admin)
      companies('unassigned', 'Assign companies', 'Nobody owns these companies.', {
        assignee: [UNASSIGNED],
        lead_status: stages,
      });
    companies('unchecked', 'Never checked', 'No check has run yet.', {
      qualification: ['RAW'],
      lead_status: stages,
    });
    companies('stale', 'Outdated checks', 'Training or company details changed.', {
      qualification: ['REQUALIFY'],
      lead_status: [...stages, 'QUALIFIED'],
    });
    companies(
      'first_contact',
      'Ready for first contact',
      'Assigned and qualified with no outreach yet.',
      {
        lead_status: ['QUALIFIED'],
        focus: 'first_contact',
        email_status: ['NOT_CONTACTED'],
        assignee: admin ? [ASSIGNED_TO_ANYONE] : mine,
        call: ['ASSIGNED'],
        contact_email: ['any_channel'],
      },
    );
    companies('contacts', 'Decision-makers needed', 'Qualified without an email or phone.', {
      lead_status: ['QUALIFIED'],
      contact_email: ['no_channel'],
    });
  } else if (view === 'pipeline') {
    const board = (focus: SuggestionFilter<'pipeline'>, title: string, reason: string) =>
      list('pipeline', focus, title, reason, countBoardCards(db, pid, focus, now));
    board('past_close', 'Past the close date', 'The expected date has passed on open deals.');
    board('idle', 'Stalled deals', 'No activity for at least 14 days.');
    board('proposals', 'Proposals awaiting reply', 'No reply since the proposal stage began.');
    board('no_step', 'Missing next steps', 'Open deals without a next step.');
  } else if (view === 'signals' && !sales) {
    const counts = signalCounts(db, project);
    list('signals', 'new_signals', 'New signals', 'These signals still need triage.', counts.total);
    list(
      'signals',
      'new_companies',
      'New companies',
      'Named signals without a matching company.',
      counts.unmatched,
    );
  } else if (view === 'inbox' && !sales) {
    replies('late', 'More than four working hours have passed.');
    if (admin) replies('unowned', 'The company has no assigned owner.');
  } else if (view === 'campaigns' && !sales) {
    replies('campaign_replies', 'Companies in campaigns are waiting.');
    if (admin)
      list(
        'campaigns',
        'draft_campaigns',
        'Draft campaigns',
        'These campaigns have not launched.',
        db
          .prepare("SELECT count(*) FROM campaigns WHERE project_id=? AND status='DRAFT'")
          .pluck()
          .get(pid) as number,
      );
  } else if (view === 'funnels' && !sales) {
    replies('sequence_replies', 'Recipients replied after enrollment.');
    const sequences = (focus: SuggestionFilter<'funnels'>, title: string, reason: string) =>
      list('funnels', focus, title, reason, countFocusedFunnels(db, pid, focus, now));
    sequences('bounced', 'Sequences with bounces', 'An enrolled address bounced.');
    sequences('paused', 'Sequences on hold', 'At least one enrollment is paused.');
    if (admin)
      sequences('draft_sequences', 'Draft sequences', 'These sequences have not launched.');
  } else if (view === 'tasks') {
    tasks('overdue');
    tasks('due_today');
  } else if (view === 'calls') {
    if (admin || sales) {
      const calls = scheduledCallCounts(db, pid, now, admin ? undefined : viewer.id);
      for (const focus of ['outcomes', 'booked_today'] as const) {
        const overdue = focus === 'outcomes';
        list(
          'sales',
          focus,
          overdue ? 'Missing call outcomes' : 'Booked calls today',
          overdue ? 'The scheduled time has passed.' : 'These calls are coming up.',
          calls[focus],
          '&tab=call&who=all',
        );
      }
    }
    if (!sales) {
      const day = calendarDayInTimeZone(now, tz);
      for (const focus of ['callbacks_late', 'callbacks_today'] as const)
        list(
          'calls',
          focus,
          focus === 'callbacks_late' ? 'Overdue callbacks' : 'Callbacks today',
          'The latest call has a follow-up date.',
          countCallbacks(db, pid, viewer, focus, day),
          '&day=' + day,
        );
    }
  }
  return { scope: 'page', title: 'Suggested here', items };

  function recordSuggestions(companyId: number): Suggestions {
    // The record rules live in server/nba/candidates.ts. Only the rules this panel always
    // showed (legacy) reach it, in rule order, so its output is unchanged.
    const { lead, rules } = recordRules(db, project, viewer, companyId, now, zone);
    for (const rule of rules) {
      if (!rule.legacy) continue;
      if (rule.action.kind === 'ask') {
        if (!viewing && items.length < 5)
          items.push({
            id: rule.id,
            title: rule.action.prompt,
            reason: rule.reason,
            kind: 'ask',
            uses_ai: true,
            prompt: rule.action.prompt,
          });
        continue;
      }
      if (items.length >= 5) continue;
      items.push({
        id: rule.id,
        title: viewing && rule.viewTitle ? rule.viewTitle : rule.title,
        reason: rule.reason,
        kind: 'link',
        uses_ai: false,
        href: rule.action.href,
        ...(rule.count !== undefined && { count: rule.count }),
        ...(rule.truncated && { truncated: rule.truncated }),
      });
    }
    return { scope: 'record', title: 'For ' + modelName(db, lead), items };
  }
}
