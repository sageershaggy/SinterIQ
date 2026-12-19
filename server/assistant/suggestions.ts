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
import { calendarDayInWorkingHours } from '../../shared/sales';
import type { Project, User } from '../../shared/types';
import { countCallbacks } from '../calls';
import { readContactRhythm } from '../contact-rhythm';
import type { DB } from '../database';
import { isFirstEmail } from '../first-email-guards';
import { countFocusedFunnels } from '../funnels';
import { countFocusedReplies, WAITING_SQL } from '../inbox';
import { hasChannelSql } from '../lead-filters';
import { getInternalLead, leadFilter, leadQuerySchema } from '../lead-query';
import { listOpportunities } from '../opportunities';
import { countBoardCards } from '../pipeline-board';
import { listSalesLeads, readWorkingHours, salesCallFocus } from '../sales';
import { signalCounts } from '../signals';
import { countFocusedTasks } from '../tasks';
import { HttpError } from '../validation';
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
  function link(id: string, title: string, reason: string, path: string, count?: number) {
    if (count === 0 || items.length >= 5) return;
    items.push({
      id,
      title,
      reason,
      kind: 'link',
      uses_ai: false,
      href: base + '/' + path,
      ...(count !== undefined && { count }),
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
    link(focus, title, reason, page + '?focus=' + focus + extra, count);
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
      const { rows, today, working_hours } = listSalesLeads(db, pid, { clock: () => now });
      const calls = rows.map((row) =>
        salesCallFocus(row, working_hours, today, now, admin ? undefined : viewer.id),
      );
      for (const focus of ['outcomes', 'booked_today'] as const) {
        const overdue = focus === 'outcomes';
        list(
          'sales',
          focus,
          overdue ? 'Missing call outcomes' : 'Booked calls today',
          overdue ? 'The scheduled time has passed.' : 'These calls are coming up.',
          calls.filter((value) => value === focus).length,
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
    const lead = getInternalLead(db, project, companyId);
    if (lead.archived_at) throw new HttpError(404, 'Company not found.');
    const stage = lead.stage;
    const mine = admin || (!sales && lead.assigned_to === viewer.id);
    const record = 'leads/' + companyId + '/';
    function open(
      id: string,
      title: string,
      reason: string,
      tab: keyof typeof recordLabels = 'profile/details',
    ) {
      link(id, viewing ? recordLabels[tab] : title, reason, record + tab);
    }
    function ask(id: string, prompt: string, reason: string) {
      if (!viewing && items.length < 5)
        items.push({ id, title: prompt, reason, kind: 'ask', uses_ai: true, prompt });
    }
    const handoff = db
      .prepare('SELECT owner_id,later_on FROM sales_handoffs WHERE project_id=? AND lead_id=?')
      .get(pid, companyId) as { owner_id: number | null; later_on: string | null } | undefined;
    const canManage =
      admin || (sales && !!handoff && (!handoff.owner_id || handoff.owner_id === viewer.id));
    const today = calendarDayInWorkingHours(now, readWorkingHours(db));
    const call = db
      .prepare(
        "SELECT scheduled_at,caller_id FROM sales_calls WHERE project_id=? AND lead_id=? AND status='SCHEDULED'",
      )
      .get(pid, companyId) as { scheduled_at: string; caller_id: number } | undefined;
    if (
      call &&
      canManage &&
      Date.parse(call.scheduled_at) < now &&
      (admin || (sales && call.caller_id === viewer.id))
    )
      open(
        'outcome',
        'Log the call outcome',
        'The booked time has passed without a result.',
        'profile/sales',
      );
    if (
      stage === 'REPLIED' &&
      db
        .prepare(
          `SELECT 1 FROM incoming_messages i WHERE i.project_id=? AND i.lead_id=? AND ${WAITING_SQL}`,
        )
        .get(pid, companyId)
    )
      open('thread', 'Open the thread', 'An incoming reply is still waiting.', 'outreach/email');
    tasks('overdue', companyId);
    if (stage === 'LATER' && handoff?.later_on && handoff.later_on <= today && canManage)
      open('revisit', 'Revisit this company', 'The revisit date has arrived.', 'profile/sales');
    if (stage === 'REPLIED' && handoff && canManage && !call)
      open('book', 'Book a call', 'Sales has the hand-off and no call is booked.', 'profile/sales');
    if (stage === 'CALL_BOOKED' || call)
      ask('prepare', 'Prepare for this call', 'Review the company facts and call history.');
    if (stage === 'PROPOSAL') {
      const deals = listOpportunities(db, pid, companyId).filter((d) => d.stage === 'OPEN');
      const editable = deals.filter((d) => admin || (sales && d.owner_id === viewer.id));
      if (
        editable.some((d) => !d.expected_close_date || d.expected_close_date < today) ||
        (!deals.length && handoff && canManage)
      )
        open(
          'close_date',
          'Set a close date',
          'A proposal has a missing or past close date.',
          'profile/deals',
        );
      if (
        editable.some((d) => !d.sales_next_step?.trim()) ||
        ((mine || canManage) && !lead.sales_next_step?.trim() && !deals.length)
      )
        open('next_step', 'Set the next step', 'The proposal has no next step.', 'profile/deals');
    }
    if (stage === 'WON' || stage === 'LOST') {
      const deals = listOpportunities(db, pid, companyId);
      const closed = deals.filter((d) => d.stage === stage);
      const recorded = closed.length
        ? closed.every((d) => d.reason_code || d.lost_reason)
        : db
            .prepare(
              "SELECT 1 FROM deals WHERE project_id=? AND lead_id=? AND outcome=? AND (coalesce(reason_code,'')<>'' OR coalesce(lost_reason,'')<>'')",
            )
            .get(pid, companyId, stage);
      const reason = db
        .prepare(
          'SELECT reason FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
        )
        .pluck()
        .get(pid, companyId);
      if (!recorded && !reason && (mine || canManage)) {
        // Only a single deal linked to the original Sales form can be edited after closing.
        const editable =
          canManage &&
          handoff &&
          deals.length === 1 &&
          closed[0]?.legacy_deal_id &&
          (admin || closed[0].owner_id === viewer.id);
        open(
          'reason',
          editable ? 'Record the deal reason' : 'Record why in a comment',
          'The outcome has no recorded reason.',
          editable ? 'profile/sales' : 'activity/comments',
        );
      }
    }
    if (!sales && (stage === 'NEW' || stage === 'ASSIGNED' || stage === 'QUALIFIED')) {
      if (!lead.assigned_to && stage === 'NEW')
        open(
          'assign',
          admin ? 'Assign this company' : 'Take this company',
          'Nobody owns this company.',
          'profile/check',
        );
      if (
        (mine || !lead.assigned_to) &&
        stage !== 'QUALIFIED' &&
        (!lead.latest_run_id || lead.stale)
      )
        open(
          'check',
          lead.latest_run_id ? 'Run a new check' : 'Run a check',
          lead.latest_run_id ? 'The last check is out of date.' : 'There is no check yet.',
          'profile/check',
        );
      if (stage === 'QUALIFIED') {
        if (
          !db
            .prepare(`SELECT ${hasChannelSql} FROM leads l WHERE project_id=? AND id=?`)
            .pluck()
            .get(pid, companyId)
        )
          open(
            'contact',
            'Find a decision-maker',
            'No business contact is saved.',
            'profile/contacts',
          );
        else if (
          mine &&
          lead.contact_email &&
          lead.outreach_status === 'NOT_CONTACTED' &&
          isFirstEmail(db, pid, companyId)
        )
          open(
            'draft',
            'Draft the first email',
            'A contact is available and outreach has not started.',
            'outreach/email',
          );
      }
      const missing = (['website', 'industry', 'country'] as const).filter((k) => !lead[k]?.trim());
      if (missing.length)
        open('details', 'Fill in company details', 'Missing ' + missing.join(', ') + '.');
      ask('why', 'Why contact this company now?', 'Review the check and recent activity.');
    }
    if (
      stage === 'CONTACTED' &&
      mine &&
      !['STOPPED', 'BOUNCED', 'UNSUBSCRIBED', 'REPLIED', 'INTERESTED', 'CONVERTED'].includes(
        lead.outreach_status ?? '',
      )
    ) {
      const touches = db
        .prepare(
          `SELECT count(*) n,max(at) last FROM (
       SELECT created_at at FROM email_messages WHERE project_id=? AND lead_id=? AND status='SENT'
       UNION ALL SELECT created_at FROM call_logs WHERE project_id=? AND lead_id=?)`,
        )
        .get(pid, companyId, pid, companyId) as { n: number; last: string | null };
      const next = readContactRhythm(db).steps[Math.max(1, touches.n)];
      const last = touches.last ?? lead.updated_at;
      if (
        next &&
        now - Date.parse(last) >= next.delay_days * 86400000 &&
        !db
          .prepare(
            `SELECT 1 FROM incoming_messages WHERE project_id=? AND lead_id=? AND reply_category<>'OUT_OF_OFFICE' AND notice NOT LIKE '%Delivery failure report%'`,
          )
          .get(pid, companyId)
      )
        open(
          'follow_up',
          next.channel === 'call' ? 'Make and log a follow-up call' : 'Follow up by email',
          'The contact rhythm is due and no reply has arrived.',
          next.channel === 'call' ? 'outreach/calls' : 'outreach/email',
        );
    }
    return { scope: 'record', title: 'For ' + modelName(db, lead), items };
  }
}

const recordLabels = {
  'profile/check': 'View check',
  'profile/sales': 'View Sales details',
  'profile/contacts': 'View contacts',
  'profile/deals': 'View deal',
  'profile/details': 'View company details',
  'outreach/email': 'View email',
  'outreach/calls': 'View calls',
  'activity/comments': 'View comments',
};
