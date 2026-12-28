import { checkedCandidates, companyCheckedSql, repairSql } from './company-check';
import { quickVerdictSql } from './quick-decision';
import { potentialPartnerSql } from './potential-partners';
import type { Express } from 'express';
import { z } from 'zod';
import type { DB } from './database';
import { HttpError, positiveId, requiredText, text } from './validation';
import { latestCallSql } from './calls';
import { stageSql } from './stage-sql';
import { lockedStages, normalizeStageParam, stages, type Stage } from '../shared/stages';
import { seesHiddenContacts } from './contact-privacy';
import { companyContactScreen } from './email-projection';
import {
  quickFilters,
  AI_QUALIFIED,
  AI_SAID_QUALIFIED,
  ASSIGNED_TO_ANYONE,
  ASSIGNED_TO_ME,
  CREATED_BY_CAMPAIGN,
  UNASSIGNED,
  UTC_TIME_ZONE,
  calendarDayPartsInTimeZone,
  callOutcomeStatus,
  callStatuses,
  dateAddedPresets,
  dayStartIsoInTimeZone,
  calendarDayInTimeZone,
  emailPresence,
  yesNo,
  checkFilters,
  inactiveDays,
  overdueFilters,
  emailStatuses,
  fitScoreBands,
  fitScoreValues,
  leadSortValues,
  nextStepFilters,
  parseTimeZone,
  qualificationFilters,
  researchStatuses,
  type LeadFacetOptions,
  type LeadSort,
  type LeadSummary,
  type NextStepFilter,
  type QualificationState,
} from '../shared/lead-filters';
import { nextStepBands, type Project, type TrainingSnapshot, type User } from '../shared/types';

/**
 * The filter bar's half of the lead query. app.ts spreads this into leadQuerySchema and
 * calls facetWhere from leadFilter, so the table and the CSV export share every facet and sort.
 */
type Param = string | number;

/** A query value that may arrive once (a string) or repeated (an array). */
const many = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (value) => (value === undefined ? [] : Array.isArray(value) ? value : [value]),
    z.array(item).max(200),
  );
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date.')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  }, 'That date does not exist.');

/** Validates an optional timezone query param (IANA name or UTC offset minutes in -840..840). */
export const tzSchema = z
  .union([z.string(), z.number()])
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value === '') return UTC_TIME_ZONE;
    const parsed = parseTimeZone(value);
    if (!parsed) {
      ctx.addIssue({ code: 'custom', message: 'Unknown timezone.' });
      return z.NEVER;
    }
    return parsed;
  });

const stageFilterSchema = z.string().transform((value, ctx): Stage => {
  const mapped = normalizeStageParam(value);
  if (!mapped) {
    ctx.addIssue({ code: 'custom', message: 'Unknown stage.' });
    return z.NEVER;
  }
  return mapped;
});

export const leadFacetShape = {
  qualification: many(z.enum(qualificationFilters)),
  score: many(z.enum(fitScoreValues)),
  next_step: many(z.enum(nextStepFilters)),
  call: many(z.enum(callStatuses)),
  industry: many(text(200)),
  country: many(text(120)),
  city: many(text(120)),
  assignee: many(z.string().regex(/^(none|me|any|[1-9]\d{0,9})$/, 'Unknown assignee.')),
  creator: many(z.string().regex(/^(none|me|campaign|[1-9]\d{0,9})$/, 'Unknown creator.')),
  lead_status: many(stageFilterSchema),
  contact_email: many(z.enum(emailPresence)),
  company_checked: many(z.enum(checkFilters)),
  confirmed_address: many(z.enum(yesNo)),
  company_dna: many(z.enum(yesNo)),
  channel: many(requiredText(120)),
  inactive: many(z.enum(inactiveDays)),
  pushed: many(z.literal('yes')),
  overdue: many(z.enum(overdueFilters)),
  entered_from: day.optional(),
  entered_to: day.optional(),
  email_status: many(z.enum(emailStatuses)),
  research: many(z.enum(researchStatuses)),
  service_fit: many(requiredText(80)),
  quick: many(z.enum(quickFilters)),
  added: z.enum(dateAddedPresets).optional(),
  added_from: day.optional(),
  added_to: day.optional(),
  /** Viewer timezone (IANA name or offset east of UTC in minutes), so days match the viewer. */
  tz: tzSchema,
  sort: z.enum(leadSortValues).default('updated'),
};
const facetObject = z.object(leadFacetShape);
export type LeadFacetInput = z.infer<typeof facetObject>;

/** Project numbers are inlined into derived expressions, so they must really be integers. */
function integer(value: number) {
  if (!Number.isSafeInteger(value)) throw new Error('Expected an integer.');
  return String(value);
}
// The call map is spliced into SQL as literals. It is a closed constant, but say so in code.
for (const [outcome, status] of Object.entries(callOutcomeStatus))
  if (!/^[A-Z_]+$/.test(outcome + status)) throw new Error('Unsafe call outcome ' + outcome);

function stalePredicate(activeVersionExpr: string, unpublishedExpr: string) {
  return (
    '(l.training_version IS NOT ' +
    activeVersionExpr +
    ' OR l.qualified_revision IS NOT l.revision' +
    unpublishedExpr +
    ')'
  );
}

/** A result from an older training version, an older lead revision or unpublished training. */
export function staleSql(project: Project) {
  return stalePredicate(
    integer(project.active_version ?? 0),
    project.revision !== project.trained_revision ? ' OR 1' : '',
  );
}

// Mirror fitVerdict for older checks without rewriting a run, review or stage. A person's
// review stands whatever the score.
export const fitVerdictSql = `(CASE
  WHEN l.reviewed=1 THEN l.status
  WHEN l.status='QUALIFIED' AND l.score<${nextStepBands.review} THEN 'NOT_A_TARGET'
  WHEN l.status='QUALIFIED' AND l.score<${nextStepBands.email} THEN 'NEEDS_REVIEW'
  ELSE l.status END)`;

function qualificationStateCase(staleExpr: string) {
  return (
    // Split current partners out before counting other rejections. A manual rejection
    // still takes precedence over Raw and Requalification needed.
    `(CASE WHEN ${potentialPartnerSql} THEN 'POTENTIAL_PARTNER'` +
    " WHEN l.status='DISQUALIFIED' THEN 'NOT_QUALIFIED'" +
    " WHEN l.latest_run_id IS NULL THEN 'RAW' WHEN " +
    staleExpr +
    ` THEN 'REQUALIFY' WHEN ${fitVerdictSql}='QUALIFIED' THEN 'QUALIFIED'` +
    ` WHEN ${fitVerdictSql}='NOT_A_TARGET' THEN 'NOT_QUALIFIED' ELSE 'NEEDS_REVIEW' END)`
  );
}

/**
 * Mirrors the table badge: a superseded result is "Requalification needed", whatever it said (the
 * badge still shows what it said, marked out of date).
 */
export function qualificationStateSql(project: Project) {
  return qualificationStateCase(staleSql(project));
}
/**
 * Same partition as qualificationStateSql, evaluated across projects via a joined `projects p`
 * row (for workspace-wide reports such as team activity).
 */
export const joinedStaleSql = stalePredicate('COALESCE(p.active_version, 0)', ' OR p.revision IS NOT p.trained_revision');
export const joinedQualificationStateSql = qualificationStateCase(joinedStaleSql);
/**
 * A lead's call status, from its assignment and its most recent logged call. The one place it
 * is derived: the Calls screen and anything else that shows a call status should select this.
 * An outcome this build does not know yet counts as a call that happened.
 */
export function callStatusSql() {
  const last =
    '(SELECT c.outcome FROM call_logs c WHERE c.project_id=l.project_id AND c.lead_id=l.id ORDER BY c.id DESC LIMIT 1)';
  const known = Object.entries(callOutcomeStatus)
    .map(([outcome, status]) => "WHEN '" + outcome + "' THEN '" + status + "'")
    .join(' ');
  return (
    '(CASE COALESCE(' +
    last +
    ",'') WHEN '' THEN (CASE WHEN l.assigned_to IS NULL THEN 'NONE' ELSE 'ASSIGNED' END) " +
    known +
    " ELSE 'COMPLETED' END)"
  );
}
/** Analysed by AI at least once, whatever it decided: every qualification state but RAW. */
export const analysedSql = 'l.latest_run_id IS NOT NULL';
/**
 * The AI's own verdict on the current training was Qualified. Read from the latest run itself,
 * in this project, because a reviewer's decision replaces leads.status; a superseded verdict
 * belongs to training or a record that has changed since, so it does not count.
 */
export function aiSaidQualifiedSql(project: Project) {
  return (
    '(l.latest_run_id IS NOT NULL AND NOT ' +
    staleSql(project) +
    ' AND EXISTS (SELECT 1 FROM qualification_runs q WHERE q.id=l.latest_run_id AND q.project_id=l.project_id' +
    ` AND q.lead_id=l.id AND l.score>=${nextStepBands.email} AND json_extract(q.result_json,'$.decision')='QUALIFIED'))`
  );
}
/** Stage: the one stage people see and filter on (server/stages.ts). */
export const leadStatusSql = stageSql;
/** Email status: the outreach status the mail and funnel code maintains. */
export const emailStatusSql = 'l.outreach_status';
/** Analysed by AI, or has at least one value filled in from its own website. */
export const researchedSql =
  "(l.latest_run_id IS NOT NULL OR EXISTS (SELECT 1 FROM lead_research_citations r WHERE r.project_id=l.project_id AND r.lead_id=l.id AND r.source_kind='website'))";
const countryAliases = [
  ['UAE', 'United Arab Emirates'],
  ['US', 'USA', 'United States', 'United States of America'],
  ['UK', 'United Kingdom'],
  ['KSA', 'Saudi Arabia'],
];

/** The facts a qualification leans on — the same test as the NEEDS_RESEARCH view. */
export const missingDetailsSql = "(l.website='' OR l.industry='' OR (l.city='' AND l.country=''))";
/** Primary and additional saved contact channels, scoped to the same company. */
export const hasChannelSql = `(trim(l.contact_email)<>'' OR trim(l.contact_phone)<>'' OR trim(l.company_email)<>'' OR trim(l.company_phone)<>'' OR EXISTS (
  SELECT 1 FROM lead_contacts lc WHERE lc.project_id=l.project_id AND lc.lead_id=l.id
    AND (trim(lc.email)<>'' OR trim(lc.phone)<>'')
))`;

/** The same test as the NO_WEBSITE view. */
export const noWebsiteSql = "l.website=''";
/**
 * The service ratings of a lead's current result, one row each (leads.service_fit holds only
 * GOOD and POSSIBLE). A superseded result rates nothing here, as its score belongs to no band.
 */
export function serviceFitRowsSql(project: Project) {
  return (
    "json_each(CASE WHEN json_valid(l.service_fit) AND NOT " +
    staleSql(project) +
    " THEN l.service_fit ELSE '[]' END)"
  );
}
/** The service categories of the published training, in its order: the Service fit facet's values. */
export function publishedCategories(db: DB, project: Project) {
  if (!project.active_version) return [];
  const row = db
    .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
    .get(project.id, project.active_version) as { snapshot_json: string } | undefined;
  const snapshot = row ? (JSON.parse(row.snapshot_json) as TrainingSnapshot) : undefined;
  return (snapshot?.rubric.categories ?? []).map((category) => category.name);
}
/**
 * The outreach step, as nextStepFor (shared/types.ts) derives it for a current result: a lead
 * with no run, a superseded run or no score has none, so the filter and the row always agree.
 */
export function nextStepSql(project: Project, step: NextStepFilter) {
  const band =
    step === 'CALL_READY'
      ? "l.status='QUALIFIED' AND l.score>=" + integer(nextStepBands.call)
      : step === 'SEND_EMAIL'
        ? "l.status='QUALIFIED' AND l.score>=" +
          integer(nextStepBands.email) +
          ' AND l.score<' +
          integer(nextStepBands.call)
        : "(l.status='NEEDS_REVIEW' OR (l.status='QUALIFIED' AND l.score>=" +
          integer(nextStepBands.review) +
          ' AND l.score<' +
          integer(nextStepBands.email) +
          '))';
  return (
    '(l.latest_run_id IS NOT NULL AND l.score IS NOT NULL AND NOT ' +
    staleSql(project) +
    ' AND ' +
    band +
    ')'
  );
}

/**
 * The instants that bound "date added". Presets count whole days in the viewer's time zone,
 * today included; a custom range includes both of its end dates.
 */
export function addedRange(input: LeadFacetInput, nowMs = Date.now()) {
  if (!input.added) return {};
  const { year: y, month: m, day: d } = calendarDayPartsInTimeZone(nowMs, input.tz);
  const start = (year: number, month: number, dayNum: number, offsetDays = 0) =>
    dayStartIsoInTimeZone(year, month, dayNum, input.tz, offsetDays);
  if (input.added === 'TODAY') return { from: start(y, m, d) };
  if (input.added === '7D') return { from: start(y, m, d, -6) };
  if (input.added === '30D') return { from: start(y, m, d, -29) };
  if (!input.added_from && !input.added_to)
    throw new HttpError(400, 'Choose a start or an end date for the custom range.');
  if (input.added_from && input.added_to && input.added_from > input.added_to)
    throw new HttpError(400, 'The custom date range ends before it starts.');
  const parts = (value: string) => value.split('-').map(Number);
  let from: string | undefined, to: string | undefined;
  if (input.added_from) {
    const [fy, fm, fd] = parts(input.added_from);
    from = start(fy, fm, fd);
  }
  if (input.added_to) {
    const [ty, tm, td] = parts(input.added_to);
    to = start(ty, tm, td, 1);
  }
  return { from, to };
}

// Signals accepted into a new lead record a generic channel. A signal linked
// later to an imported or manually entered company is not its acquisition source.
const acquisitionChannel = `coalesce(
  CASE WHEN l.created_via IN ('discovery','extension') AND coalesce(l.channel,'') IN ('','Online search')
    THEN (SELECT CASE s.source WHEN 'linkedin' THEN 'LinkedIn' WHEN 'upwork' THEN 'Upwork' END
      FROM signals s WHERE s.project_id=l.project_id AND s.lead_id=l.id AND s.status='ACCEPTED'
      ORDER BY s.captured_at,s.id LIMIT 1) END,
  nullif(trim(l.channel),''),trim(l.intake_channel)) COLLATE NOCASE`;

export const enteredSql =
  'COALESCE((SELECT e.created_at FROM lead_status_events e WHERE e.project_id=l.project_id AND e.lead_id=l.id ORDER BY e.id DESC LIMIT 1),l.created_at)';
const activitySources = [
  ['email_messages', 'created_at', " AND a.status='SENT'"],
  ['incoming_messages', 'received_at'],
  ['call_logs', 'created_at'],
  ['lead_comments', 'created_at'],
  ['lead_status_events', 'created_at', " AND a.cause<>'migration'"],
  ['tasks', 'done_at'],
  ['sequence_tasks', 'done_at', " AND a.status='DONE'"],
  ['sales_handoffs', 'given_at'],
];
export const lastActivitySql =
  'max(julianday(l.created_at),' +
  activitySources
    .map(
      ([table, stamp, condition]) =>
        'coalesce((SELECT max(julianday(a.' +
        stamp +
        ')) FROM ' +
        table +
        ' a WHERE a.project_id=l.project_id AND a.lead_id=l.id' +
        (condition || '') +
        '),0)',
    )
    .join(',') +
  ')';

/**
 * The facet conditions, appended to leadFilter's WHERE. Pushes its parameters onto `params` in
 * placeholder order. Facets AND together; the values inside one facet OR. `viewerId` is the
 * signed-in account, which the Assigned-to facet's "me" means.
 */
export function facetWhere(
  project: Project,
  input: LeadFacetInput,
  params: Param[],
  context: { viewerId: number; nowMs?: number; role?: User['role'] },
) {
  const nowMs = context.nowMs ?? Date.now();
  let where = '';
  const inList = (expression: string, values: readonly Param[]) => {
    params.push(...values);
    return expression + ' IN (' + values.map(() => '?').join(',') + ')';
  };
  const oneOf = (expression: string, values: readonly Param[]) =>
    ' AND ' + inList(expression, values);
  const anyOf = (parts: string[]) => (parts.length ? ' AND (' + parts.join(' OR ') + ')' : '');
  if (input.qualification.length === 1 && input.qualification[0] === 'POTENTIAL_PARTNER') {
    // Expose the partial index predicate for the count tile and the default list order.
    where += ' AND ' + potentialPartnerSql;
  } else if (input.qualification.length) {
    // "AI qualified" is every lead a run has looked at and "Qualified by AI" every lead whose
    // current run said Qualified; each ORs with any state chosen beside it.
    const states = input.qualification.filter(
      (value) => value !== AI_QUALIFIED && value !== AI_SAID_QUALIFIED,
    );
    where += anyOf([
      ...(input.qualification.includes(AI_QUALIFIED) ? [analysedSql] : []),
      ...(input.qualification.includes(AI_SAID_QUALIFIED) ? [aiSaidQualifiedSql(project)] : []),
      ...(states.length ? [inList(qualificationStateSql(project), states)] : []),
    ]);
  }
  if (input.score.length)
    where += anyOf(
      fitScoreBands
        .filter((band) => input.score.includes(band.value))
        .map((band) => {
          params.push(band.min, band.max);
          return '(l.score BETWEEN ? AND ?)';
        }),
    );
  if (input.next_step.length)
    where += anyOf(
      nextStepFilters
        .filter((step) => input.next_step.includes(step))
        .map((step) => nextStepSql(project, step)),
    );
  if (input.call.length) where += oneOf(callStatusSql(), input.call);
  // Case-insensitive, as the options are grouped; an empty value selects the blank ones.
  for (const column of ['industry', 'country', 'city'] as const)
    if (input[column].length) {
      const values = column === 'country'
        ? input.country.flatMap((value) => countryAliases.find((group) =>
            group.some((name) => name.toLowerCase() === value.toLowerCase())) ?? [value])
        : input[column];
      where += oneOf('trim(l.' + column + ') COLLATE NOCASE', [...new Set(values)]);
    }
  const sales = context.role === 'sales';
  if (input.inactive.length) {
    where += ' AND ' + lastActivitySql + '<=julianday(?)';
    params.push(new Date(nowMs - Math.min(...input.inactive.map(Number)) * 86400000).toISOString());
  }
  if (input.overdue.length) {
    if (sales) {
      where += ` AND EXISTS (SELECT 1 FROM sales_calls sc
        WHERE sc.project_id=l.project_id AND sc.lead_id=l.id AND sc.status='SCHEDULED'
          AND julianday(sc.scheduled_at)<julianday(?))`;
      params.push(new Date(nowMs).toISOString());
    } else {
      where += ` AND EXISTS (SELECT 1 FROM call_logs c
        WHERE c.project_id=l.project_id AND c.lead_id=l.id AND c.id=${latestCallSql}
          AND c.next_action_at<>'' AND c.next_action_at<?)`;
      params.push(calendarDayInTimeZone(nowMs, input.tz));
    }
  }
  if (input.channel.length) {
    const channels = [...input.channel];
    if (channels.some((value) => value.toLowerCase() === 'linkedin')) channels.push('LinkedIn ad');
    where += oneOf(acquisitionChannel, channels);
  }
  // LIMIT keeps SQLite from moving the positive checks after the more expensive
  // stage and activity checks when this facet is part of the daily share.
  for (const [values, table] of [
    [input.confirmed_address, 'confirmed_address_leads'],
    [input.company_dna, 'dna_runs'],
  ] as const) {
    if (!values.length) continue;
    if (values.includes('yes') && values.includes('no')) where += ' AND 1';
    else
      where += ` AND ${values.includes('yes') ? '' : 'NOT '}EXISTS (
        SELECT 1 FROM ${table} f WHERE f.project_id=l.project_id AND f.lead_id=l.id LIMIT 1)`;
  }
  if (input.company_checked.length) {
    const choices = input.company_checked;
    if (choices.includes('yes') && choices.includes('no')) where += ' AND 1';
    else {
      const parts: string[] = [];
      if (choices.includes('yes')) {
        params.push(project.id);
        parts.push(`(${checkedCandidates('?')} AND ${companyCheckedSql})`);
      }
      if (choices.includes('no')) parts.push(`NOT ${companyCheckedSql}`);
      if (choices.includes('repair')) {
        params.push(project.id, project.id, project.id);
        parts.push(`(l.id IN (SELECT lead_id FROM company_checks WHERE project_id=? AND (result<>'checked' OR voided_at IS NOT NULL)
          UNION SELECT lead_id FROM audit_queue WHERE project_id=? AND state IN ('held','failed') AND last_error<>''
          UNION SELECT lead_id FROM website_moves WHERE project_id=? AND kept=0) AND ${repairSql})`);
      }
      where += ' AND (' + parts.join(' OR ') + ')';
    }
  }
  // Still waiting for its check is not yet a No.
  if (input.confirmed_address.length === 1 && input.confirmed_address[0] === 'no')
    where += ` AND NOT EXISTS (
        SELECT 1 FROM confirmed_address_queue q WHERE q.project_id=l.project_id AND q.lead_id=l.id)`;
  if (input.contact_email.length) {
    const email = input.contact_email.filter((v) => v === 'missing' || v === 'present');
    where += anyOf([
      ...(email.length
        ? [
            inList(
              "CASE WHEN trim(coalesce(l.contact_email,''))='' THEN 'missing' ELSE 'present' END",
              email,
            ),
          ]
        : []),
      ...(input.contact_email.includes('find_contact') ? ["l.contact_status IN ('FINDING','NEEDS_AI')"] : []),
      ...(input.contact_email.includes('check_queue') ? [`l.contact_status NOT IN ('FINDING','NEEDS_AI') AND NOT ${potentialPartnerSql}`] : []),
      ...(input.contact_email.includes('any_channel') ? [hasChannelSql] : []),
      ...(input.contact_email.includes('no_channel') ? ['NOT ' + hasChannelSql] : []),
    ]);
  }
  if (input.assignee.length) {
    const words = [UNASSIGNED, ASSIGNED_TO_ME, ASSIGNED_TO_ANYONE];
    const ids = input.assignee.filter((value) => !words.includes(value)).map(Number);
    const parts: string[] = [];
    // View as can also send the displayed account id in place of "me".
    if (sales && (input.assignee.includes(ASSIGNED_TO_ME) || ids.includes(context.viewerId))) {
      parts.push(
        'EXISTS (SELECT 1 FROM sales_handoffs h WHERE h.project_id=l.project_id AND h.lead_id=l.id AND h.owner_id=?)',
      );
      params.push(context.viewerId);
      if (ids.includes(context.viewerId)) ids.splice(ids.indexOf(context.viewerId), 1);
    } else if (input.assignee.includes(ASSIGNED_TO_ME)) {
      if (!Number.isSafeInteger(context.viewerId)) throw new Error('No viewer for "me".');
      ids.push(context.viewerId);
    }
    if (ids.length) {
      parts.push('l.assigned_to IN (' + ids.map(() => '?').join(',') + ')');
      params.push(...ids);
    }
    if (input.assignee.includes(UNASSIGNED)) parts.push('l.assigned_to IS NULL');
    if (input.assignee.includes(ASSIGNED_TO_ANYONE)) parts.push('l.assigned_to IS NOT NULL');
    where += anyOf(parts);
  }
  if (input.creator.length) {
    const words = [UNASSIGNED, ASSIGNED_TO_ME, CREATED_BY_CAMPAIGN];
    const ids = input.creator.filter((value) => !words.includes(value)).map(Number);
    if (input.creator.includes(ASSIGNED_TO_ME)) {
      if (!Number.isSafeInteger(context.viewerId)) throw new Error('No viewer for "me".');
      ids.push(context.viewerId);
    }
    const parts: string[] = [];
    if (ids.length) {
      parts.push('l.created_by IN (' + ids.map(() => '?').join(',') + ')');
      params.push(...ids);
    }
    if (input.creator.includes(UNASSIGNED)) {
      parts.push(
        "(l.created_by IS NULL AND (l.created_via IS NULL OR l.created_via <> 'campaign'))",
      );
    }
    if (input.creator.includes(CREATED_BY_CAMPAIGN)) {
      parts.push("l.created_via = 'campaign'");
    }
    where += anyOf(parts);
  }
  if (input.pushed.length) {
    const range =
      input.entered_from || input.entered_to
        ? addedRange(
            {
              ...input,
              added: 'CUSTOM',
              added_from: input.entered_from,
              added_to: input.entered_to,
            },
            nowMs,
          )
        : {};
    where +=
      " AND EXISTS (SELECT 1 FROM deal_field_history h WHERE h.project_id=l.project_id AND h.lead_id=l.id AND h.field='expected_close_date' AND h.previous_value<>'' AND h.new_value>h.previous_value";
    if (range.from) {
      where += ' AND h.changed_at>=?';
      params.push(range.from);
    }
    if (range.to) {
      where += ' AND h.changed_at<?';
      params.push(range.to);
    }
    where += ')';
    if (input.lead_status.length) where += oneOf(leadStatusSql, input.lead_status);
  } else if (input.entered_from || input.entered_to) {
    const range = addedRange(
      { ...input, added: 'CUSTOM', added_from: input.entered_from, added_to: input.entered_to },
      nowMs,
    );
    // Count real moves even if the company later progressed. For deals the latest
    // outcome must still stand, matching revenueBetween's close date.
    where += ` AND EXISTS (SELECT 1 FROM lead_status_events e
      WHERE e.project_id=l.project_id AND e.lead_id=l.id AND e.cause<>'migration'
      AND (e.to_status NOT IN ('WON','LOST') OR e.id=(
        SELECT max(s.id) FROM lead_status_events s WHERE s.project_id=l.project_id AND s.lead_id=l.id))`;
    if (input.lead_status.length) where += oneOf('e.to_status', input.lead_status);
    if (range.from) {
      where += ' AND julianday(e.created_at)>=julianday(?)';
      params.push(range.from);
    }
    if (range.to) {
      where += ' AND julianday(e.created_at)<julianday(?)';
      params.push(range.to);
    }
    where += ')';
  } else if (input.lead_status.length) where += oneOf(leadStatusSql, input.lead_status);
  if (input.email_status.length) where += oneOf(emailStatusSql, input.email_status);
  if (input.research.length)
    where += anyOf(
      input.research.map((status) =>
        status === 'RESEARCHED'
          ? researchedSql
          : status === 'NOT_RESEARCHED'
            ? 'NOT ' + researchedSql
            : status === 'NO_WEBSITE'
              ? noWebsiteSql
              : missingDetailsSql,
      ),
    );
  if (input.quick.length) where += oneOf(quickVerdictSql(project), input.quick);
  if (input.service_fit.length)
    where +=
      ' AND EXISTS (SELECT 1 FROM ' +
      serviceFitRowsSql(project) +
      ' f WHERE ' +
      inList("json_extract(f.value,'$.category') COLLATE NOCASE", input.service_fit) +
      ')';
  const range = addedRange(input, nowMs);
  // julianday() reads both ISO timestamps and the legacy "YYYY-MM-DD HH:MM:SS" form.
  if (range.from) {
    where += ' AND julianday(l.created_at)>=julianday(?)';
    params.push(range.from);
  }
  if (range.to) {
    where += ' AND julianday(l.created_at)<julianday(?)';
    params.push(range.to);
  }
  return where;
}

const orders: Record<LeadSort, string> = {
  updated: 'l.updated_at DESC,l.id DESC',
  queue: 'l.came_to_us_at IS NULL,l.came_to_us_at ASC,l.created_at ASC,l.id ASC',
  added_desc: 'julianday(l.created_at) DESC,l.id DESC',
  added_asc: 'julianday(l.created_at) ASC,l.id ASC',
  name_asc: 'l.name COLLATE NOCASE ASC,l.id ASC',
  name_desc: 'l.name COLLATE NOCASE DESC,l.id DESC',
  // Unscored and blank-industry leads go last in both directions: they are not "lowest".
  score_desc: 'l.score IS NULL,l.score DESC,l.name COLLATE NOCASE,l.id',
  score_asc: 'l.score IS NULL,l.score ASC,l.name COLLATE NOCASE,l.id',
  industry_asc:
    "trim(l.industry)='',trim(l.industry) COLLATE NOCASE ASC,l.name COLLATE NOCASE,l.id",
  industry_desc:
    "trim(l.industry)='',trim(l.industry) COLLATE NOCASE DESC,l.name COLLATE NOCASE,l.id",
};
/** ORDER BY for the list and the export alike. Always ends on the id, so pages never overlap. */
export function leadOrder(sort: LeadSort) {
  return orders[sort];
}

/** Counts for the row above the table, over the unfiltered lead list of the project. */
export function leadSummary(
  db: DB,
  project: Project,
  scope: { where: string; params: Param[] },
): LeadSummary {
  const rows = db
    .prepare(
      'SELECT ' +
        qualificationStateSql(project) +
        ' state,COUNT(*) n FROM leads l WHERE ' +
        scope.where +
        ' GROUP BY state',
    )
    .all(...scope.params) as Array<{ state: QualificationState; n: number }>;
  const count = (state: QualificationState) => rows.find((row) => row.state === state)?.n ?? 0;
  return {
    total: rows.reduce((total, row) => total + row.n, 0),
    raw: count('RAW'),
    qualified: count('QUALIFIED'),
    needs_review: count('NEEDS_REVIEW'),
    not_qualified: count('NOT_QUALIFIED'),
    potential_partners: count('POTENTIAL_PARTNER'),
    requalify: count('REQUALIFY'),
  };
}

/**
 * GET /api/projects/:projectId/lead-facets — the values the Industry, Location and Assigned-to
 * facets offer, over the same default view the counts use.
 */
export function installLeadFilters(
  app: Express,
  options: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
    scope: (project: Project, user: User) => { where: string; params: Param[] };
  },
) {
  const { db, getProject, scope } = options;
  // Keep the common plain-text case in SQL. Encoded labels need the same
  // decoding and saved values as individual Sales responses, before grouping.
  db.function('imt_private_label', { deterministic: true }, (label, address, company_linkedin, city, country) =>
    Number(!!label && companyContactScreen({ address, company_linkedin, city, country })(label) !== label),
  );
  app.get('/api/projects/:projectId/lead-facets', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const { where, params } = scope(project, req.user);
    // Grouping loses the company id used by the Sales response screen. Omit a
    // label if any locked company copied its street or profile into that field.
    const safeLabel = (column: 'industry' | 'country' | 'city' | 'lane' | 'channel' | 'intake_channel', join = ' HAVING ') =>
      seesHiddenContacts(req) ? '' : `${join}MAX(CASE WHEN
        (trim(l.address)<>'' AND lower(trim(l.address)) NOT IN (lower(trim(l.city)),lower(trim(l.country)))
          AND instr(lower(l.${column}),lower(trim(l.address)))>0)
        OR (l.company_linkedin<>'' AND instr(lower(l.${column}),lower(l.company_linkedin))>0)
        OR (l.${column} GLOB '*[?%&]*' AND (l.address<>'' OR l.company_linkedin<>'')
          AND imt_private_label(l.${column},l.address,l.company_linkedin,l.city,l.country))
        THEN ${stageSql} IN ('${lockedStages.join("','")}') ELSE 0 END)=0`;
    const values = (column: 'industry' | 'country' | 'city') =>
      db
        .prepare(
          'SELECT MIN(trim(l.' +
            column +
            ')) value,COUNT(*) count FROM leads l WHERE ' +
            where +
            ' GROUP BY trim(l.' +
            column +
            ') COLLATE NOCASE' + safeLabel(column) + ' ORDER BY value COLLATE NOCASE LIMIT 500',
        )
        .all(...params) as Array<{ value: string; count: number }>;
    const assigned = db
      .prepare(
        "SELECT CAST(l.assigned_to AS TEXT) value,COALESCE(a.name,'Account #'||l.assigned_to) label,COUNT(*) count FROM leads l LEFT JOIN accounts a ON a.id=l.assigned_to WHERE " +
          where +
          ' AND l.assigned_to IS NOT NULL GROUP BY l.assigned_to ORDER BY label COLLATE NOCASE',
      )
      .all(...params) as LeadFacetOptions['assignee'];
    const unassigned = (
      db
        .prepare('SELECT COUNT(*) n FROM leads l WHERE ' + where + ' AND l.assigned_to IS NULL')
        .get(...params) as { n: number }
    ).n;
    const creators = db
      .prepare(
        "SELECT CAST(l.created_by AS TEXT) value,COALESCE(a.name,'Account #'||l.created_by) label,COUNT(*) count FROM leads l LEFT JOIN accounts a ON a.id=l.created_by WHERE " +
          where +
          ' AND l.created_by IS NOT NULL GROUP BY l.created_by ORDER BY label COLLATE NOCASE',
      )
      .all(...params) as LeadFacetOptions['creator'];
    const untracked = (
      db
        .prepare(
          'SELECT COUNT(*) n FROM leads l WHERE ' +
            where +
            " AND l.created_by IS NULL AND (l.created_via IS NULL OR l.created_via <> 'campaign')",
        )
        .get(...params) as { n: number }
    ).n;
    const campaignCreated = (
      db
        .prepare(
          'SELECT COUNT(*) n FROM leads l WHERE ' + where + " AND l.created_via = 'campaign'",
        )
        .get(...params) as { n: number }
    ).n;
    // Every category the training names is offered, at nought too: "no lead fits App development
    // yet" is an answer, and the facet should not appear and vanish as results come in.
    const rated = db
      .prepare(
        "SELECT json_extract(f.value,'$.category') value,COUNT(DISTINCT l.id) count FROM leads l, " +
          serviceFitRowsSql(project) +
          ' f WHERE ' +
          where +
          " GROUP BY json_extract(f.value,'$.category') COLLATE NOCASE",
      )
      .all(...params) as Array<{ value: string; count: number }>;
    const stageCounts = db
      .prepare(
        'SELECT ' +
          stageSql +
          ' value,COUNT(*) count FROM leads l WHERE ' +
          where +
          ' GROUP BY value',
      )
      .all(...params) as Array<{ value: string; count: number }>;
    const linked = (column: 'campaign_id' | 'brand_id', from: string, ...ids: number[]) =>
      db
        .prepare(
          `SELECT CAST(o.id AS TEXT) value,o.name label,coalesce(n.count,0) count FROM ${from}
           LEFT JOIN (SELECT l.${column} id,COUNT(*) count FROM leads l WHERE ${where}
             GROUP BY l.${column}) n ON n.id=o.id
           WHERE ${ids.length ? 'o.project_id=?' : 'o.archived_at IS NULL'}
           ORDER BY o.name COLLATE NOCASE,o.id LIMIT 500`,
        )
        .all(...params, ...ids) as NonNullable<LeadFacetOptions['campaign']>;
    const body: LeadFacetOptions = {
      lane: db
        .prepare(
          `SELECT MIN(trim(coalesce(l.lane,''))) value,COUNT(*) count FROM leads l WHERE ${where}
           GROUP BY trim(coalesce(l.lane,'')) COLLATE NOCASE${safeLabel('lane')} ORDER BY value COLLATE NOCASE LIMIT 500`,
        )
        .all(...params) as LeadFacetOptions['lane'],
      campaign: linked('campaign_id', 'campaigns o', project.id),
      brand: linked('brand_id', 'brands o'),
      channel: db.prepare(`SELECT ${acquisitionChannel} AS value, count(*) AS count
        FROM leads l WHERE ${where} GROUP BY value HAVING value<>''
        ${safeLabel('channel', ' AND ')}${safeLabel('intake_channel', ' AND ')} ORDER BY value LIMIT 500`)
        .all(...params) as LeadFacetOptions['channel'],
      industry: values('industry'),
      country: values('country'),
      city: values('city'),
      assignee: [{ value: UNASSIGNED, label: 'Unassigned', count: unassigned }, ...assigned],
      creator: [
        ...(untracked ? [{ value: UNASSIGNED, label: 'Before tracking', count: untracked }] : []),
        ...(campaignCreated
          ? [{ value: CREATED_BY_CAMPAIGN, label: 'Campaign form', count: campaignCreated }]
          : []),
        ...creators,
      ],
      service_fit: publishedCategories(db, project).map((value) => ({
        value,
        count:
          rated.find((row) => String(row.value).toLowerCase() === value.toLowerCase())?.count ?? 0,
      })),
      stage: stages.map((value) => ({
        value,
        count: stageCounts.find((row) => row.value === value)?.count ?? 0,
      })),
    };
    res.json(body);
  });
}
