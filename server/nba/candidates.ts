import { needsAssignment } from '../../shared/flow';
import { calendarDayInTimeZone, parseTimeZone } from '../../shared/lead-filters';
import {
  urgencyRank,
  type NbaCandidate,
  type NbaFacts,
  type NbaRecord,
  type NbaUrgency,
} from '../../shared/nba';
import { calendarDayInWorkingHours } from '../../shared/sales';
import type { Lead, Project, User } from '../../shared/types';
import { countCallbacks } from '../calls';
import { notForSales } from '../contact-owner';
import { readContactPlan } from '../contact-rhythm';
import type { DB } from '../database';
import { isFirstEmail } from '../first-email-guards';
import { assertCanContact, assertOutreachAllowed, recipientKey } from '../outreach';
import { outreachAddresses } from '../outreach-address';

// The same suppression and three-email checks a send runs: no outreach for a recipient who
// opted out, bounced or has reached the limit (or whose address is not valid).
function canEmail(db: DB, projectId: number, lead: Lead, enrollmentId?: number | null) {
  try {
    assertOutreachAllowed(db, projectId, lead.id);
    const address = enrollmentId
      ? db
          .prepare('SELECT recipient FROM funnel_enrollments WHERE project_id=? AND lead_id=? AND id=?')
          .pluck()
          .get(projectId, lead.id, enrollmentId)
      : // Without a default recipient the composer still opens, and says why To is empty.
        outreachAddresses(db, lead).usable.find((item) => !notForSales.test(item.email))?.email;
    if (typeof address !== 'string') return false;
    assertCanContact(db, recipientKey(address));
    return true;
  } catch {
    return false;
  }
}
import { countFocusedReplies, WAITING_SQL } from '../inbox';
import { hasChannelSql, lastActivitySql } from '../lead-filters';
import { getInternalLead } from '../lead-query';
import { listOpportunities } from '../opportunities';
import { readWorkingHours, scheduledCallCounts } from '../sales';
import { countFocusedTasks } from '../tasks';
import { HttpError } from '../validation';
import { savedWorkspaceZone } from '../workspace-profile-schema';

export type Viewer = Pick<User, 'id' | 'role'>;

/** A check this old is offered again even when training and details did not change. */
export const CHECK_AGE_DAYS = 30;
/** A proposal without activity for this long needs a next step. */
export const PROPOSAL_IDLE_DAYS = 14;
const DAY = 86400000;

export const recordLabels = {
  'profile/check': 'View check',
  'profile/sales': 'View Sales details',
  'profile/contacts': 'View contacts',
  'profile/deals': 'View deal',
  'profile/details': 'View company details',
  'outreach/email': 'View email',
  'outreach/sequences': 'View sequences',
  'outreach/calls': 'View calls',
  'activity/comments': 'View comments',
};
type Tab = keyof typeof recordLabels;

/**
 * One rule result in rule order. `legacy` rules are the ones the "Suggested here" panel
 * (readSuggestions) always showed; NBA-only rules never reach that panel, so its output
 * stays the same.
 */
export interface RuleItem extends NbaCandidate {
  legacy: boolean;
  /** Title shown in View as (read-only display of the same page). */
  viewTitle?: string;
  count?: number;
  truncated?: boolean;
}

/**
 * The record rules for one company, in rule (priority) order. Only navigation and fixed
 * chat prompts leave this module; facts are ids, counts, days, enums and booleans only,
 * never contact values, task titles, notes or deal amounts.
 */
export function recordRules(
  db: DB,
  project: Project,
  viewer: Viewer,
  companyId: number,
  now: number,
  zone?: string,
): { lead: Lead; rules: RuleItem[] } {
  const pid = project.id;
  const base = '#projects/' + pid;
  const admin = viewer.role === 'admin';
  const sales = viewer.role === 'sales';
  const tz = parseTimeZone(zone || savedWorkspaceZone(db)) ?? parseTimeZone('UTC')!;
  const lead = getInternalLead(db, project, companyId);
  if (lead.archived_at) throw new HttpError(404, 'Company not found.');
  const rules: RuleItem[] = [];
  const stage = lead.stage;
  const mine = admin || (!sales && lead.assigned_to === viewer.id);
  const record = 'leads/' + companyId + '/';
  const owner: NbaFacts['owner'] = !lead.assigned_to
    ? 'none'
    : lead.assigned_to === viewer.id
      ? 'me'
      : 'other';

  function push(
    id: string,
    title: string,
    reason: string,
    urgency: NbaUrgency,
    facts: NbaFacts,
    tab: Tab,
    legacy = true,
  ) {
    rules.push({
      id,
      title,
      reason,
      urgency,
      facts,
      legacy,
      viewTitle: recordLabels[tab],
      action: { kind: 'link', href: base + '/' + record + tab },
      uses_ai: false,
    });
  }
  function ask(id: string, prompt: string, reason: string, urgency: NbaUrgency, facts: NbaFacts) {
    rules.push({
      id,
      title: prompt,
      reason,
      urgency,
      facts,
      legacy: true,
      action: { kind: 'ask', prompt },
      uses_ai: true,
    });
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
  const callDue = !!call && Date.parse(call.scheduled_at) < now;
  if (callDue && canManage && (admin || (sales && call.caller_id === viewer.id)))
    push(
      'outcome',
      'Log the call outcome',
      'The booked time has passed without a result.',
      'overdue',
      { stage, call_due: true },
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
    push(
      'thread',
      'Open the thread',
      'An incoming reply is still waiting.',
      'due',
      { stage, replies_waiting: true },
      'outreach/email',
    );
  const overdue = countFocusedTasks(db, pid, viewer.id, now, 'overdue', tz.raw, companyId);
  if (overdue) {
    const truncated = overdue > 500;
    rules.push({
      id: 'overdue',
      title: 'Overdue tasks',
      reason: 'Open tasks for this company.',
      urgency: 'overdue',
      facts: { overdue_tasks: truncated ? 500 : overdue },
      legacy: true,
      action: {
        kind: 'link',
        href:
          base + '/tasks?focus=overdue&tz=' + encodeURIComponent(tz.raw) + '&lead_id=' + companyId,
      },
      uses_ai: false,
      count: truncated ? 500 : overdue,
      ...(truncated && { truncated }),
    });
  }
  const laterDue = stage === 'LATER' && !!handoff?.later_on && handoff.later_on <= today;
  if (laterDue && canManage)
    push(
      'revisit',
      'Revisit this company',
      'The revisit date has arrived.',
      'due',
      { stage, later_due: true },
      'profile/sales',
    );
  if (stage === 'REPLIED' && handoff && canManage && !call)
    push(
      'book',
      'Book a call',
      'Sales has the hand-off and no call is booked.',
      'due',
      { stage },
      'profile/sales',
    );
  if (stage === 'CALL_BOOKED' || call)
    ask('prepare', 'Prepare for this call', 'Review the company facts and call history.', 'due', {
      stage,
      call_due: callDue,
    });
  if (stage === 'PROPOSAL') {
    const deals = listOpportunities(db, pid, companyId).filter((d) => d.stage === 'OPEN');
    const editable = deals.filter((d) => admin || (sales && d.owner_id === viewer.id));
    const pastClose = editable.some(
      (d) => !!d.expected_close_date && d.expected_close_date < today,
    );
    if (
      editable.some((d) => !d.expected_close_date || d.expected_close_date < today) ||
      (!deals.length && handoff && canManage)
    )
      push(
        'close_date',
        'Set a close date',
        'A proposal has a missing or past close date.',
        pastClose ? 'overdue' : 'due',
        { deal_stage: stage },
        'profile/deals',
      );
    const idle = proposalIdleDays(db, pid, companyId, now);
    const stepFacts: NbaFacts = { deal_stage: stage, deal_next_step_days: idle };
    if (
      editable.some((d) => !d.sales_next_step?.trim()) ||
      ((mine || canManage) && !lead.sales_next_step?.trim() && !deals.length)
    )
      push(
        'next_step',
        'Set the next step',
        'The proposal has no next step.',
        'blocked',
        stepFacts,
        'profile/deals',
      );
    else if (idle >= PROPOSAL_IDLE_DAYS && (mine || canManage || editable.length > 0))
      push(
        'next_step',
        'Set the next step',
        'No activity on this proposal for ' + idle + ' days.',
        'due',
        stepFacts,
        'profile/deals',
        false,
      );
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
      push(
        'reason',
        editable ? 'Record the deal reason' : 'Record why in a comment',
        'The outcome has no recorded reason.',
        'blocked',
        { deal_stage: stage },
        editable ? 'profile/sales' : 'activity/comments',
      );
    }
  }
  if (!sales && (stage === 'NEW' || stage === 'ASSIGNED' || stage === 'QUALIFIED')) {
    if (needsAssignment(stage, lead.assigned_to))
      push(
        'assign',
        admin ? 'Assign this company' : 'Take this company',
        'Nobody owns this company.',
        'blocked',
        { stage, owner },
        'profile/check',
      );
    else if (mine && stage !== 'QUALIFIED') {
      if (!lead.latest_run_id || lead.stale)
        push(
          'check',
          lead.latest_run_id ? 'Run a new check' : 'Run a check',
          lead.latest_run_id ? 'The last check is out of date.' : 'There is no check yet.',
          'blocked',
          lead.latest_run_id
            ? withAge({ stage, check_missing: true }, checkAgeDays(db, pid, companyId, now))
            : { stage, check_missing: true },
          'profile/check',
        );
      else {
        const age = checkAgeDays(db, pid, companyId, now);
        if (age !== null && age >= CHECK_AGE_DAYS)
          push(
            'check',
            'Re-run the check',
            'The last check is ' + age + ' days old.',
            'blocked',
            { stage, check_age_days: age },
            'profile/check',
            false,
          );
      }
    }
    if (stage === 'QUALIFIED') {
      if (
        !db
          .prepare(`SELECT ${hasChannelSql} FROM leads l WHERE project_id=? AND id=?`)
          .pluck()
          .get(pid, companyId)
      )
        push(
          'contact',
          'Find a decision-maker',
          'No business contact is saved.',
          'blocked',
          { stage, contact_found: false },
          'profile/contacts',
        );
      else if (
        mine &&
        lead.outreach_status === 'NOT_CONTACTED' &&
        isFirstEmail(db, pid, companyId) &&
        canEmail(db, pid, lead)
      ) {
        const inSequence = !!db
          .prepare(
            "SELECT 1 FROM funnel_enrollments WHERE project_id=? AND lead_id=? AND status IN ('QUEUED','SENDING')",
          )
          .get(pid, companyId);
        const facts: NbaFacts = {
          stage,
          contact_found: true,
          outreach_status: lead.outreach_status,
          in_sequence: inSequence,
        };
        push(
          'draft',
          'Draft the first email',
          'A contact is available and outreach has not started.',
          'opportunity',
          facts,
          'outreach/email',
        );
        if (!inSequence)
          push(
            'sequence',
            'Add to a sequence',
            'A contact is available and the company is in no sequence.',
            'opportunity',
            facts,
            'outreach/sequences',
            false,
          );
      }
    }
    const missing = (['website', 'industry', 'country'] as const).filter((k) => !lead[k]?.trim());
    if (missing.length)
      push(
        'details',
        'Fill in company details',
        'Missing ' + missing.join(', ') + '.',
        'opportunity',
        { missing_fields: missing.join(',') },
        'profile/details',
      );
    ask(
      'why',
      'Why contact this company now?',
      'Review the check and recent activity.',
      'opportunity',
      {
        stage,
        last_touch_days: lastTouchDays(db, pid, companyId, now),
      },
    );
  }
  if (stage === 'CONTACTED' && mine) {
    const { due, plan } = readContactPlan(db, pid, lead, now);
    if (due === 'call' || (due === 'email' && canEmail(db, pid, lead, plan.enrollment_id)))
      push(
        'follow_up',
        due === 'call' ? 'Make and log a follow-up call' : 'Follow up by email',
        'The contact plan is due and no reply has arrived.',
        'due',
        {
          stage,
          outreach_status: lead.outreach_status,
          last_touch_days: lastTouchDays(db, pid, companyId, now),
        },
        due === 'call' ? 'outreach/calls' : 'outreach/email',
      );
  }
  return { lead, rules };
}

function withAge(facts: NbaFacts, age: number | null): NbaFacts {
  return age === null ? facts : { ...facts, check_age_days: age };
}

function checkAgeDays(db: DB, pid: number, companyId: number, now: number): number | null {
  const at = db
    .prepare(
      'SELECT r.created_at FROM leads l JOIN qualification_runs r ON r.id=l.latest_run_id WHERE l.project_id=? AND l.id=?',
    )
    .pluck()
    .get(pid, companyId) as string | undefined;
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? Math.max(0, Math.floor((now - ms) / DAY)) : null;
}

function lastTouchDays(db: DB, pid: number, companyId: number, now: number): number {
  const jd = db
    .prepare(`SELECT ${lastActivitySql} FROM leads l WHERE l.project_id=? AND l.id=?`)
    .pluck()
    .get(pid, companyId) as number;
  return daysSinceJulian(jd, now);
}

// Same measure as the Pipeline "Stalled deals" queue: last activity or open deal update.
function proposalIdleDays(db: DB, pid: number, companyId: number, now: number): number {
  const jd = db
    .prepare(
      `SELECT max(${lastActivitySql},coalesce((SELECT max(julianday(h.updated_at)) FROM opportunities h
        WHERE h.project_id=l.project_id AND h.lead_id=l.id AND h.stage='OPEN'),0))
       FROM leads l WHERE l.project_id=? AND l.id=?`,
    )
    .pluck()
    .get(pid, companyId) as number;
  return daysSinceJulian(jd, now);
}

function daysSinceJulian(jd: number, now: number) {
  if (!jd) return 0;
  const ms = (jd - 2440587.5) * DAY;
  return Math.max(0, Math.floor((now - ms) / DAY + 1e-9));
}

/** Today's rule candidates: the person's own due work, read on view. */
function todayRules(
  db: DB,
  project: Project,
  viewer: Viewer,
  now: number,
  zone?: string,
): RuleItem[] {
  const pid = project.id;
  const base = '#projects/' + pid + '/';
  const admin = viewer.role === 'admin';
  const sales = viewer.role === 'sales';
  const tz = parseTimeZone(zone || savedWorkspaceZone(db)) ?? parseTimeZone('UTC')!;
  const rules: RuleItem[] = [];
  function add(
    id: string,
    title: string,
    reason: string,
    urgency: NbaUrgency,
    facts: NbaFacts,
    path: string,
    count: number,
  ) {
    if (!count) return;
    rules.push({
      id,
      title,
      reason,
      urgency,
      facts,
      legacy: false,
      action: { kind: 'link', href: base + path },
      uses_ai: false,
      count,
    });
  }
  const taskZone = '&tz=' + encodeURIComponent(tz.raw);
  const overdue = Math.min(500, countFocusedTasks(db, pid, viewer.id, now, 'overdue', tz.raw));
  add(
    'overdue',
    'Reschedule or complete overdue tasks',
    'Open tasks assigned to you are past their due time.',
    'overdue',
    { overdue_tasks: overdue },
    'tasks?focus=overdue' + taskZone,
    overdue,
  );
  if (admin || sales) {
    const calls = scheduledCallCounts(db, pid, now, admin ? undefined : viewer.id);
    add(
      'outcomes',
      'Log missing call outcomes',
      'The scheduled time has passed.',
      'overdue',
      { call_due: calls.outcomes },
      'sales?focus=outcomes&tab=call&who=all',
      calls.outcomes,
    );
  }
  if (!sales) {
    const dayKey = calendarDayInTimeZone(now, tz);
    const late = countCallbacks(db, pid, viewer, 'callbacks_late', dayKey);
    add(
      'callbacks_late',
      'Make overdue callbacks',
      'The latest call has a follow-up date that has passed.',
      'overdue',
      { call_due: late },
      'calls?focus=callbacks_late&day=' + dayKey,
      late,
    );
  }
  const dueToday = Math.min(500, countFocusedTasks(db, pid, viewer.id, now, 'due_today', tz.raw));
  add(
    'due_today',
    'Finish tasks due today',
    'Open tasks assigned to you are due later today.',
    'due',
    { overdue_tasks: 0 },
    'tasks?focus=due_today' + taskZone,
    dueToday,
  );
  if (admin || sales) {
    const calls = scheduledCallCounts(db, pid, now, admin ? undefined : viewer.id);
    add(
      'booked_today',
      'Prepare for today’s calls',
      'These calls are coming up today.',
      'due',
      { call_due: calls.booked_today },
      'sales?focus=booked_today&tab=call&who=all',
      calls.booked_today,
    );
  }
  if (!sales) {
    const late = countFocusedReplies(db, viewer, pid, 'late', now);
    add(
      'replies',
      'Answer waiting replies',
      'More than four working hours have passed.',
      'due',
      { replies_waiting: late },
      'inbox?focus=late',
      late,
    );
    const dayKey = calendarDayInTimeZone(now, tz);
    const today = countCallbacks(db, pid, viewer, 'callbacks_today', dayKey);
    add(
      'callbacks_today',
      'Make today’s callbacks',
      'The latest call has a follow-up date today.',
      'due',
      { call_due: today },
      'calls?focus=callbacks_today&day=' + dayKey,
      today,
    );
  }
  return rules;
}

/** Strip the rule bookkeeping before candidates leave the server module. */
function candidate(rule: RuleItem): NbaCandidate {
  const { id, title, reason, urgency, facts, action, uses_ai } = rule;
  return { id, title, reason, urgency, facts, action, uses_ai };
}

/** Rule candidates in rule order (no urgency sort), for storage keys and the ranker. */
export function ruleCandidates(
  db: DB,
  project: Project,
  viewer: Viewer,
  record: NbaRecord,
  now: number,
  zone?: string,
): NbaCandidate[] {
  if (record.type === 'page') return todayRules(db, project, viewer, now, zone).map(candidate);
  if (record.type === 'sales_lead' && !hasHandoff(db, project.id, record.id))
    throw new HttpError(404, 'Sales lead not found.');
  return recordRules(db, project, viewer, record.id, now, zone).rules.map(candidate);
}

export function hasHandoff(db: DB, projectId: number, leadId: number) {
  return !!db
    .prepare('SELECT 1 FROM sales_handoffs WHERE project_id=? AND lead_id=?')
    .get(projectId, leadId);
}

/** Candidates ordered by urgency (overdue > due > blocked > opportunity), then rule order. */
export function candidatesFor(
  db: DB,
  project: Project,
  viewer: Viewer,
  record: NbaRecord,
  now: number,
  zone?: string,
): NbaCandidate[] {
  return sortByUrgency(ruleCandidates(db, project, viewer, record, now, zone));
}

export function sortByUrgency<T extends { urgency: NbaUrgency }>(list: T[]): T[] {
  return list
    .map((item, index) => ({ item, index }))
    .sort((a, b) => urgencyRank[a.item.urgency] - urgencyRank[b.item.urgency] || a.index - b.index)
    .map(({ item }) => item);
}
