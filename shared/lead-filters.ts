import { suggestionFilter, type SuggestionFilter } from './assistant';
/**
 * The lead-list facets and sort orders: one vocabulary for the server's query schema, the
 * filter bar, the active-filter chips and the export link, so the list and the CSV export
 * can never be asked different questions.
 *
 * Every facet is multi-select on the server and ORs within itself (the filter bar offers one
 * value per facet); different facets AND together, and all of them AND with the page's view
 * (the Review queue, or all leads) and with the search box.
 */
import { quickVerdictLabels, quickVerdicts } from './quick-decision';
import { nextStepBands, type CallOutcome } from './types';
import { callOutcomeStage, type CallStage } from './calls';
import {
  normalizeStageParam,
  stageLabels,
  stages,
  type Stage,
} from './stages';

/**
 * Where a lead stands in qualification. A partition: every lead is in exactly one state, and it
 * is the same state the table's badge shows (a superseded result counts as "Requalification
 * needed" whatever its old decision was; its badge keeps that decision, marked "out of date").
 */
export const qualificationStates = [
  'RAW',
  'QUALIFIED',
  'NEEDS_REVIEW',
  'NOT_QUALIFIED',
  'POTENTIAL_PARTNER',
  'REQUALIFY',
] as const;
export type QualificationState = (typeof qualificationStates)[number];
/**
 * "AI qualified" is not a state of its own: it is every lead an AI run has looked at, whatever
 * it decided — everything but Raw leads. The facet offers it beside the states and ORs it with
 * any of them; the counts and the table's badge only ever use the partition above.
 */
export const AI_QUALIFIED = 'AI_QUALIFIED';
/**
 * "Qualified by AI" is the AI's own verdict rather than the lead's status: the leads whose latest
 * run on the current training said Qualified, whatever a reviewer decided since. Offered and ORed
 * like "AI qualified", and outside the partition too, so no count card stands for it.
 */
export const AI_SAID_QUALIFIED = 'AI_SAID_QUALIFIED';
export type QualificationFilter =
  QualificationState | typeof AI_QUALIFIED | typeof AI_SAID_QUALIFIED;
/** The AI qualification facet's values, in the order the filter bar lists them. */
export const qualificationFilters = [
  'RAW',
  AI_QUALIFIED,
  AI_SAID_QUALIFIED,
  'QUALIFIED',
  'NEEDS_REVIEW',
  'NOT_QUALIFIED',
  'POTENTIAL_PARTNER',
  'REQUALIFY',
] as const satisfies readonly QualificationFilter[];
export const qualificationLabels: Record<QualificationFilter, string> = {
  RAW: 'Raw leads',
  AI_QUALIFIED: 'AI qualified',
  AI_SAID_QUALIFIED: 'Qualified by AI',
  QUALIFIED: 'Qualified',
  NEEDS_REVIEW: 'Review with client',
  NOT_QUALIFIED: 'Not qualified',
  POTENTIAL_PARTNER: 'Potential partners',
  REQUALIFY: 'Requalification needed',
};
export const qualificationHints: Record<QualificationFilter, string> = {
  RAW: 'No AI research run yet',
  AI_QUALIFIED: 'Analysed by AI, whatever the result',
  AI_SAID_QUALIFIED:
    'The AI’s own verdict on the current training was Qualified, whatever a reviewer decided since',
  QUALIFIED: 'Qualified on the current training',
  NEEDS_REVIEW: 'Partial fit, missing evidence or an unmet required criterion',
  NOT_QUALIFIED: 'Not a target on the current training',
  POTENTIAL_PARTNER: 'Ruled out only because they sell similar services',
  REQUALIFY: 'Training or the lead changed since the last run',
};

/** The owner's fit-score ranges. A lead with no score is in none of them. */
export const fitScoreBands = [
  { value: '80_100', label: '80–100', min: 80, max: 100 },
  { value: '60_79', label: '60–79', min: 60, max: 79 },
  { value: '50_59', label: '50–59', min: 50, max: 59 },
  { value: 'BELOW_50', label: 'Below 50', min: 0, max: 49 },
] as const;
export type FitScoreBand = (typeof fitScoreBands)[number]['value'];
export const fitScoreValues = fitScoreBands.map((band) => band.value) as [
  FitScoreBand,
  ...FitScoreBand[],
];

/**
 * The outreach step a current result points to: the same rule as nextStepFor in
 * shared/types.ts, so a row's own next step and this filter always agree. A superseded or
 * unanalysed lead has no step. Its bands are not the fit-score ranges above (email starts at
 * 70), which is why this is a facet of its own.
 */
export const nextStepFilters = ['CALL_READY', 'SEND_EMAIL', 'REVIEW_WITH_CLIENT'] as const;
export type NextStepFilter = (typeof nextStepFilters)[number];
export const nextStepLabels: Record<NextStepFilter, string> = {
  CALL_READY: 'Call ready (' + nextStepBands.call + '–100)',
  SEND_EMAIL: 'Send an email (' + nextStepBands.email + '–' + (nextStepBands.call - 1) + ')',
  REVIEW_WITH_CLIENT:
    'Review with client (' + nextStepBands.review + '–' + (nextStepBands.email - 1) + ')',
};
export const nextStepHints: Record<NextStepFilter, string> = {
  CALL_READY: 'Qualified on the current training and scoring ' + nextStepBands.call + ' or more',
  SEND_EMAIL:
    'Qualified on the current training and scoring ' +
    nextStepBands.email +
    '–' +
    (nextStepBands.call - 1),
  REVIEW_WITH_CLIENT:
    'Needs review, or qualified and scoring ' +
    nextStepBands.review +
    '–' +
    (nextStepBands.email - 1),
};

/**
 * A lead's calling state, derived from its assignment and its most recent logged call only.
 * Also a partition: exactly one per lead.
 */
export const callStatuses = ['ASSIGNED', 'PENDING', 'COMPLETED', 'FOLLOW_UP', 'NONE'] as const;
export type CallStatus = (typeof callStatuses)[number];
export const callStatusLabels: Record<CallStatus, string> = {
  ASSIGNED: 'Call assigned',
  PENDING: 'Call pending',
  COMPLETED: 'Call completed',
  FOLLOW_UP: 'Call follow-up required',
  NONE: 'No call yet',
};
export const callStatusHints: Record<CallStatus, string> = {
  ASSIGNED: 'Assigned for calling, no call logged yet',
  PENDING: 'Called, but nobody answered yet',
  COMPLETED: 'The last call reached an outcome',
  FOLLOW_UP: 'The last call needs another: call back, follow-up or wrong contact',
  NONE: 'Not assigned and never called',
};
/**
 * Which call status the most recent logged outcome puts a lead in. Read from the mapping the
 * Calls page uses (callOutcomeStage in shared/calls.ts), so the two screens always agree.
 */
const stageStatus: Record<
  Exclude<CallStage, 'NO_CALL_YET'>,
  Exclude<CallStatus, 'ASSIGNED' | 'NONE'>
> = {
  PENDING: 'PENDING',
  FOLLOW_UP_REQUIRED: 'FOLLOW_UP',
  COMPLETED: 'COMPLETED',
};
export const callOutcomeStatus = Object.fromEntries(
  Object.entries(callOutcomeStage).map(([outcome, stage]) => [outcome, stageStatus[stage]]),
) as Record<CallOutcome, Exclude<CallStatus, 'ASSIGNED' | 'NONE'>>;

/** Stage: the one stage people see and filter on (shared/stages.ts). */
export const leadStatuses = stages;
export type LeadStatusValue = Stage;
export const leadStatusLabels = stageLabels;

/** Stored contact information is independent of outreach status. */
export const emailPresence = ['present', 'missing', 'any_channel', 'no_channel', 'find_contact', 'check_queue'] as const;
export const yesNo = ['yes', 'no'] as const;
export const checkFilters = [...yesNo, 'repair'] as const;
export const inactiveDays = ['7', '14', '30'] as const;
export const overdueFilters = ['calls'] as const;
/** Email status: the outreach status the mail and funnel code maintains. */
export const emailStatuses = [
  'NOT_CONTACTED',
  'CONTACTED',
  'REPLIED',
  'INTERESTED',
  'CONVERTED',
  'STOPPED',
  'UNSUBSCRIBED',
] as const;
export type EmailStatusValue = (typeof emailStatuses)[number];
export const emailStatusLabels: Record<EmailStatusValue, string> = {
  NOT_CONTACTED: 'Not contacted',
  CONTACTED: 'Contacted',
  REPLIED: 'Replied',
  INTERESTED: 'Interested',
  CONVERTED: 'Converted',
  STOPPED: 'Stopped',
  UNSUBSCRIBED: 'Unsubscribed',
};

/**
 * Not a partition: a researched lead can still be missing details, and a lead with no website
 * is also missing details.
 */
export const researchStatuses = [
  'RESEARCHED',
  'NOT_RESEARCHED',
  'MISSING_DETAILS',
  'NO_WEBSITE',
] as const;
export type ResearchStatus = (typeof researchStatuses)[number];
export const researchStatusLabels: Record<ResearchStatus, string> = {
  RESEARCHED: 'Researched',
  NOT_RESEARCHED: 'Not researched',
  MISSING_DETAILS: 'Missing details',
  NO_WEBSITE: 'No website yet',
};
export const researchStatusHints: Record<ResearchStatus, string> = {
  RESEARCHED: 'Analysed by AI or filled in from its website',
  NOT_RESEARCHED: 'No AI analysis and no website research yet',
  MISSING_DETAILS: 'Website, industry or location still blank',
  NO_WEBSITE: 'The website field is still blank',
};

export const dateAddedPresets = ['TODAY', '7D', '30D', 'CUSTOM'] as const;
export type DateAdded = (typeof dateAddedPresets)[number];
export const dateAddedLabels: Record<DateAdded, string> = {
  TODAY: 'Today',
  '7D': 'Last 7 days',
  '30D': 'Last 30 days',
  CUSTOM: 'Custom range',
};

export const leadSorts = [
  { value: 'updated', label: 'Recently updated' },
  { value: 'queue', label: 'Waiting longest first (they came to us first)' },
  { value: 'added_desc', label: 'Date added — newest first' },
  { value: 'added_asc', label: 'Date added — oldest first' },
  { value: 'name_asc', label: 'Company name — A to Z' },
  { value: 'name_desc', label: 'Company name — Z to A' },
  { value: 'score_desc', label: 'Fit score — highest first' },
  { value: 'score_asc', label: 'Fit score — lowest first' },
  { value: 'industry_asc', label: 'Industry — A to Z' },
  { value: 'industry_desc', label: 'Industry — Z to A' },
] as const;
export type LeadSort = (typeof leadSorts)[number]['value'];
export const leadSortValues = leadSorts.map((sort) => sort.value) as [LeadSort, ...LeadSort[]];

/**
 * The Assigned-to facet's words: nobody, the signed-in account, or anybody at all. Any other
 * value is an account id.
 */
export const UNASSIGNED = 'none';
export const ASSIGNED_TO_ME = 'me';
export const ASSIGNED_TO_ANYONE = 'any';
export const CREATED_BY_CAMPAIGN = 'campaign';

/** The facet half of a lead query, as the browser holds it. */
export interface LeadFacets {
  focus?: SuggestionFilter<'leads'>;
  library_job?: string;
  /** The AND/OR groups as JSON (shared/company-filter.ts). Read by the server and the builder. */
  match?: string;
  qualification: QualificationFilter[];
  score: FitScoreBand[];
  next_step: NextStepFilter[];
  call: CallStatus[];
  /** Exact values, compared case-insensitively. An empty string selects the blank ones. */
  industry: string[];
  country: string[];
  city: string[];
  /** Account ids as strings, UNASSIGNED, ASSIGNED_TO_ME or ASSIGNED_TO_ANYONE. */
  assignee: string[];
  /** Account ids as strings, 'me' or 'none' (before tracking). */
  creator: string[];
  lead_status: LeadStatusValue[];
  contact_email: (typeof emailPresence)[number][];
  company_checked: (typeof checkFilters)[number][];
  confirmed_address: (typeof yesNo)[number][];
  company_dna: (typeof yesNo)[number][];
  channel: string[];
  inactive: (typeof inactiveDays)[number][];
  pushed: 'yes'[];
  overdue: (typeof overdueFilters)[number][];
  entered_from: string;
  entered_to: string;
  email_status: EmailStatusValue[];
  research: ResearchStatus[];
  /**
   * Service category names from the published training, compared case-insensitively: leads whose
   * current result rates the category GOOD or POSSIBLE.
   */
  service_fit: string[];
  /** The current fast decision (Jev), or NONE for leads without one. */
  quick: QuickFilter[];
  added: DateAdded | '';
  /** YYYY-MM-DD, inclusive, in the viewer's time zone. Used when added is CUSTOM. */
  added_from: string;
  added_to: string;
  /** Optional validated timezone (IANA name or UTC offset minutes) carried across URLs. */
  tz: string;
  sort: LeadSort;
}
export const emptyFacets: LeadFacets = {
  qualification: [],
  score: [],
  next_step: [],
  call: [],
  industry: [],
  country: [],
  city: [],
  assignee: [],
  creator: [],
  lead_status: [],
  contact_email: [],
  company_checked: [],
  confirmed_address: [],
  company_dna: [],
  channel: [],
  inactive: [],
  pushed: [],
  overdue: [],
  entered_from: '',
  entered_to: '',
  email_status: [],
  research: [],
  service_fit: [],
  quick: [],
  added: '',
  added_from: '',
  added_to: '',
  tz: '',
  sort: 'updated',
};
export const listFacets = [
  'qualification',
  'score',
  'next_step',
  'call',
  'industry',
  'country',
  'city',
  'assignee',
  'creator',
  'lead_status',
  'contact_email',
  'company_checked',
  'confirmed_address',
  'company_dna',
  'channel',
  'inactive',
  'pushed',
  'overdue',
  'email_status',
  'research',
  'service_fit',
  'quick',
] as const;
export type ListFacet = (typeof listFacets)[number];

/** The Fast decision filter: Jev's current verdict, or none for leads not decided on this version. */
export const quickFilters = [...quickVerdicts, 'NONE'] as const;
export type QuickFilter = (typeof quickFilters)[number];
export const quickFilterLabels: Record<QuickFilter, string> = {
  ...quickVerdictLabels,
  NONE: 'No fast decision yet',
};

/** How many filters are active, the sort order not counted. */
export function activeFacetCount(facets: LeadFacets) {
  return (
    listFacets.reduce((total, key) => total + facets[key].length, 0) +
    (facets.focus ? 1 : 0) +
    (facets.library_job ? 1 : 0) +
    (facets.match ? 1 : 0) +
    (facets.added ? 1 : 0) +
    (facets.entered_from || facets.entered_to ? 1 : 0)
  );
}

export type ParsedTimeZone =
  | { kind: 'offset'; minutes: number; raw: string }
  | { kind: 'iana'; zone: string; raw: string };

export const UTC_TIME_ZONE: ParsedTimeZone = { kind: 'iana', zone: 'UTC', raw: 'UTC' };

const tzOffsetPattern = /^-?\d+$/;
const ianaNamePattern = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/**
 * Validates a timezone query value: either an integer UTC offset in minutes (-840..840, east
 * positive) or a valid IANA timezone name (e.g. "Asia/Kolkata", "UTC"). Returns null if invalid.
 */
export function parseTimeZone(value: unknown): ParsedTimeZone | null {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < -840 || value > 840) return null;
    return { kind: 'offset', minutes: value, raw: String(value) };
  }
  if (typeof value !== 'string') return null;
  if (!value || value.trim() !== value || value.length > 100) return null;
  if (tzOffsetPattern.test(value)) {
    const minutes = Number(value);
    if (!Number.isSafeInteger(minutes) || minutes < -840 || minutes > 840) return null;
    return { kind: 'offset', minutes, raw: String(minutes) };
  }
  if (!ianaNamePattern.test(value)) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return { kind: 'iana', zone: value, raw: value };
  } catch {
    return null;
  }
}

function tzWallClockParts(utcMs: number, zone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(utcMs));
  const num = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: num('year'),
    month: num('month'),
    day: num('day'),
    hour: num('hour') % 24,
    minute: num('minute'),
    second: num('second'),
  };
}

function ianaOffsetMs(utcMs: number, zone: string): number {
  const wholeSecondsMs = Math.floor(utcMs / 1000) * 1000;
  const p = tzWallClockParts(wholeSecondsMs, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - wholeSecondsMs;
}

/** Calendar day (year, 1-based month, day) of `nowMs` in `tz`, shifted by `offsetDays`. */
export function calendarDayPartsInTimeZone(
  nowMs: number,
  tz: ParsedTimeZone,
  offsetDays = 0,
): { year: number; month: number; day: number } {
  let y: number;
  let m: number;
  let d: number;
  if (tz.kind === 'offset') {
    const local = new Date(nowMs + tz.minutes * 60_000);
    y = local.getUTCFullYear();
    m = local.getUTCMonth() + 1;
    d = local.getUTCDate();
  } else {
    const p = tzWallClockParts(nowMs, tz.zone);
    y = p.year;
    m = p.month;
    d = p.day;
  }
  const shifted = new Date(Date.UTC(y, m - 1, d + offsetDays));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/** Formats a calendar day in `tz` as YYYY-MM-DD, optionally shifted by `offsetDays`. */
export function calendarDayInTimeZone(
  nowMs: number,
  tz: ParsedTimeZone,
  offsetDays = 0,
): string {
  const { year, month, day } = calendarDayPartsInTimeZone(nowMs, tz, offsetDays);
  return (
    String(year).padStart(4, '0') +
    '-' +
    String(month).padStart(2, '0') +
    '-' +
    String(day).padStart(2, '0')
  );
}

/** UTC ISO timestamp for 00:00:00 on `(year, 1-based month, day)` in `tz`, shifted by `offsetDays`. */
export function dayStartIsoInTimeZone(
  year: number,
  month: number,
  day: number,
  tz: ParsedTimeZone,
  offsetDays = 0,
): string {
  const targetUtcMs = Date.UTC(year, month - 1, day + offsetDays);
  if (tz.kind === 'offset') {
    return new Date(targetUtcMs - tz.minutes * 60_000).toISOString();
  }
  const t1 = targetUtcMs - ianaOffsetMs(targetUtcMs, tz.zone);
  const t2 = targetUtcMs - ianaOffsetMs(t1, tz.zone);
  return new Date(t2).toISOString();
}

/**
 * Query-string pairs for the list and the export. Repeated keys carry the multi-select values.
 * `tz` is an IANA timezone name or UTC offset in minutes east of UTC.
 */
export function facetParams(
  facets: LeadFacets,
  tz: string | number = facets.tz || -new Date().getTimezoneOffset(),
): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  if (facets.focus) pairs.push(['focus', facets.focus]);
  if (facets.library_job) pairs.push(['library_job', facets.library_job]);
  if (facets.match) pairs.push(['match', facets.match]);
  for (const key of listFacets) for (const value of facets[key]) pairs.push([key, value]);
  if (facets.entered_from) pairs.push(['entered_from', facets.entered_from]);
  if (facets.entered_to) pairs.push(['entered_to', facets.entered_to]);
  // A custom range with no date picked yet does not filter anything yet.
  const pending = facets.added === 'CUSTOM' && !facets.added_from && !facets.added_to;
  if (facets.added && !pending) {
    pairs.push(['added', facets.added]);
    if (facets.added === 'CUSTOM') {
      if (facets.added_from) pairs.push(['added_from', facets.added_from]);
      if (facets.added_to) pairs.push(['added_to', facets.added_to]);
    }
    pairs.push(['tz', String(tz)]);
  } else if (facets.entered_from || facets.entered_to || facets.overdue.length || facets.match) {
    pairs.push(['tz', String(tz)]);
  } else if (facets.tz) {
    pairs.push(['tz', facets.tz]);
  }
  if (facets.sort !== emptyFacets.sort) pairs.push(['sort', facets.sort]);
  return pairs;
}

const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const assigneePattern = /^(none|me|any|[1-9]\d{0,9})$/;
const creatorPattern = /^(none|me|campaign|[1-9]\d{0,9})$/;

function pickKnown<T extends string>(params: URLSearchParams, key: string, allowed: readonly T[]): T[] {
  const valid = new Set<string>(allowed);
  const out: T[] = [];
  for (const value of params.getAll(key)) {
    if (valid.has(value) && !out.includes(value as T)) out.push(value as T);
  }
  return out;
}

function pickMatching(params: URLSearchParams, key: string, pattern: RegExp): string[] {
  const out: string[] = [];
  for (const value of params.getAll(key)) {
    if (pattern.test(value) && !out.includes(value)) out.push(value);
  }
  return out;
}

function pickUnique(params: URLSearchParams, key: string): string[] {
  const out: string[] = [];
  for (const value of params.getAll(key)) {
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/** Inverse of facetParams: reads URL query parameters back into validated LeadFacets. */
export function parseFacetParams(query: string): LeadFacets {
  const params = new URLSearchParams(query.replace(/^\?/, ''));
  const rawAdded = params.get('added') ?? '';
  const added = (dateAddedPresets as readonly string[]).includes(rawAdded)
    ? (rawAdded as DateAdded)
    : '';
  const rawFrom = params.get('added_from') ?? '';
  const rawTo = params.get('added_to') ?? '';
  const rawTz = params.get('tz') ?? '';
  const tz = parseTimeZone(rawTz)?.raw ?? '';
  const rawSort = params.get('sort') ?? '';
  const sort = (leadSortValues as readonly string[]).includes(rawSort)
    ? (rawSort as LeadSort)
    : emptyFacets.sort;
  const focus = suggestionFilter('leads', params.get('focus'));
  const rawLibraryJob = params.get('library_job') ?? '';
  const match = params.get('match') ?? '';
  const library_job = /^[1-9]\d{0,9}$/.test(rawLibraryJob) ? rawLibraryJob : undefined;
  return {
    ...(focus && { focus }),
    ...(library_job && { library_job }),
    ...(match && { match }),
    qualification: pickKnown(params, 'qualification', qualificationFilters),
    score: pickKnown(params, 'score', fitScoreValues),
    next_step: pickKnown(params, 'next_step', nextStepFilters),
    call: pickKnown(params, 'call', callStatuses),
    industry: pickUnique(params, 'industry'),
    country: pickUnique(params, 'country'),
    city: pickUnique(params, 'city'),
    assignee: pickMatching(params, 'assignee', assigneePattern),
    creator: pickMatching(params, 'creator', creatorPattern),
    lead_status: (() => {
      const out: Stage[] = [];
      for (const raw of params.getAll('lead_status')) {
        const mapped = normalizeStageParam(raw);
        if (mapped && !out.includes(mapped)) out.push(mapped);
      }
      return out;
    })(),
    contact_email: pickKnown(params, 'contact_email', emailPresence),
    company_checked: pickKnown(params, 'company_checked', checkFilters),
    confirmed_address: pickKnown(params, 'confirmed_address', yesNo),
    company_dna: pickKnown(params, 'company_dna', yesNo),
    channel: pickUnique(params, 'channel'),
    inactive: pickKnown(params, 'inactive', inactiveDays),
    pushed: pickKnown(params, 'pushed', ['yes']),
    overdue: pickKnown(params, 'overdue', overdueFilters),
    entered_from: pickMatching(params, 'entered_from', isoDay)[0] ?? '',
    entered_to: pickMatching(params, 'entered_to', isoDay)[0] ?? '',
    email_status: pickKnown(params, 'email_status', emailStatuses),
    research: pickKnown(params, 'research', researchStatuses),
    service_fit: pickUnique(params, 'service_fit'),
    quick: pickKnown(params, 'quick', quickFilters),
    added,
    added_from: added === 'CUSTOM' && isoDay.test(rawFrom) ? rawFrom : '',
    added_to: added === 'CUSTOM' && isoDay.test(rawTo) ? rawTo : '',
    tz,
    sort,
  };
}

/** Project-wide counts for the row above the table. Totals of the unfiltered lead list. */
export interface LeadSummary {
  total: number;
  raw: number;
  qualified: number;
  needs_review: number;
  not_qualified: number;
  potential_partners: number;
  requalify: number;
}

/**
 * Values offered by the Industry, Location, Assigned-to and Service fit facets, with how many
 * leads hold each. Service fit lists the published training's categories in its order, at nought
 * too, counting leads whose current result rates the category GOOD or POSSIBLE.
 */
export interface LeadFacetOptions {
  channel?: Array<{ value: string; count: number }>;
  industry: Array<{ value: string; count: number }>;
  country: Array<{ value: string; count: number }>;
  city: Array<{ value: string; count: number }>;
  assignee: Array<{ value: string; label: string; count: number }>;
  creator: Array<{ value: string; label: string; count: number }>;
  service_fit: Array<{ value: string; count: number }>;
  /** For the AND/OR builder. */
  lane?: Array<{ value: string; count: number }>;
  campaign?: Array<{ value: string; label: string; count: number }>;
  brand?: Array<{ value: string; label: string; count: number }>;
  stage: Array<{ value: Stage; count: number }>;
}
