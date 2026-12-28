import { z } from 'zod';
import {
  callStatuses,
  emailPresence,
  yesNo,
  checkFilters,
  emailStatuses,
  fitScoreValues,
  inactiveDays,
  nextStepFilters,
  overdueFilters,
  qualificationFilters,
  quickFilters,
  researchStatuses,
} from './lead-filters';
import { stages } from './stages';

/**
 * The one AND/OR company filter: the Companies page, its saved views, assignment rules and the
 * daily share all store and check this shape. server/company-filter.ts turns it into SQL.
 */
export const companyFilterLimits = {
  groups: 5,
  conditions: 8,
  values: 20,
  /** Percent-encoded, because the list and its CSV carry the filter in their address. */
  encoded: 6000,
} as const;

/** Conditions that hold a set of values; any one of them is enough. */
export const companyFilterListFields = [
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
  'overdue',
  'email_status',
  'research',
  'service_fit',
  'quick',
  'lane',
  'campaign',
  'brand',
  'came_to_us',
] as const;
export type CompanyFilterListField = (typeof companyFilterListFields)[number];
export const companyFilterDateFields = ['added', 'entered', 'pushed'] as const;
export type CompanyFilterDateField = (typeof companyFilterDateFields)[number];
export type CompanyFilterField = CompanyFilterListField | CompanyFilterDateField | 'fit_score';
export const companyFilterFields: readonly CompanyFilterField[] = [
  'fit_score',
  ...companyFilterListFields,
  ...companyFilterDateFields,
];
/** Yes-or-no facts and "for at least N days", where "is not" would only confuse. */
export const fieldsWithoutNot: readonly CompanyFilterField[] = [
  'inactive', 'overdue', 'came_to_us', 'company_checked', 'confirmed_address', 'company_dna',
];
/** Campaign and brand accept this for companies that have none. */
export const NOT_SET = 'none';
export const addedPresets = ['TODAY', '7D', '30D'] as const;

export type CompanyFilterCondition =
  | { field: CompanyFilterListField; op: 'is' | 'is_not'; values: string[] }
  | { field: 'fit_score'; op: 'at_least' | 'at_most'; value: number }
  | { field: 'fit_score'; op: 'between'; min: number; max: number }
  | { field: 'added'; op: 'within'; preset: (typeof addedPresets)[number] }
  | {
      field: CompanyFilterDateField;
      op: 'dates';
      /** Inclusive days. "pushed" may leave both out: pushed at any time. */
      from?: string;
      to?: string;
      /** Only for "entered": the stages entered. None means any stage. */
      stages?: string[];
    };
export type CompanyFilterMatch = 'any' | 'all';
export interface CompanyFilterGroup {
  match: CompanyFilterMatch;
  conditions: CompanyFilterCondition[];
}
export interface CompanyFilter {
  match: CompanyFilterMatch;
  groups: CompanyFilterGroup[];
}

const words = (max: number) => z.string().trim().max(max);
const id = '[1-9]\\d{0,9}';
const listValues: Record<CompanyFilterListField, z.ZodType<string>> = {
  qualification: z.enum(qualificationFilters),
  score: z.enum(fitScoreValues),
  next_step: z.enum(nextStepFilters),
  call: z.enum(callStatuses),
  industry: words(200),
  country: words(120),
  city: words(120),
  assignee: z.string().regex(new RegExp(`^(none|me|any|${id})$`), 'Unknown person.'),
  creator: z.string().regex(new RegExp(`^(none|me|campaign|${id})$`), 'Unknown person.'),
  lead_status: z.enum(stages),
  contact_email: z.enum(emailPresence),
  company_checked: z.enum(checkFilters),
  confirmed_address: z.enum(yesNo),
  company_dna: z.enum(yesNo),
  channel: words(120).min(1),
  inactive: z.enum(inactiveDays),
  overdue: z.enum(overdueFilters),
  email_status: z.enum(emailStatuses),
  research: z.enum(researchStatuses),
  service_fit: words(80).min(1),
  quick: z.enum(quickFilters),
  lane: words(40),
  campaign: z.string().regex(new RegExp(`^(${NOT_SET}|${id})$`), 'Unknown campaign.'),
  brand: z.string().regex(new RegExp(`^(${NOT_SET}|${id})$`), 'Unknown brand.'),
  came_to_us: z.enum(['yes', 'no']),
};

const day = z.iso.date('Choose a real date.');
const score = z.number().int().min(0).max(100);
const match = z.enum(['any', 'all']);
const listCondition = z
  .strictObject({
    field: z.enum(companyFilterListFields),
    op: z.enum(['is', 'is_not']),
    values: z.array(z.string()).min(1).max(companyFilterLimits.values),
  })
  .transform((condition, ctx) => {
    if (condition.op === 'is_not' && fieldsWithoutNot.includes(condition.field))
      ctx.addIssue({ code: 'custom', message: 'This condition cannot use "is not".' });
    const values: string[] = [];
    for (const [index, raw] of condition.values.entries()) {
      const parsed = listValues[condition.field].safeParse(raw);
      if (parsed.success) values.push(parsed.data);
      else
        ctx.addIssue({
          code: 'custom',
          path: ['values', index],
          message: 'Choose a value from the list.',
        });
    }
    return { ...condition, values: [...new Set(values)] };
  });
const scoreCondition = z.union([
  z.strictObject({
    field: z.literal('fit_score'),
    op: z.enum(['at_least', 'at_most']),
    value: score,
  }),
  z
    .strictObject({ field: z.literal('fit_score'), op: z.literal('between'), min: score, max: score })
    .refine((c) => c.min <= c.max, 'The lower score must come first.'),
]);
const dateCondition = z.union([
  z.strictObject({
    field: z.literal('added'),
    op: z.literal('within'),
    preset: z.enum(addedPresets),
  }),
  z
    .strictObject({
      field: z.enum(companyFilterDateFields),
      op: z.literal('dates'),
      from: day.optional(),
      to: day.optional(),
      stages: z.array(z.enum(stages)).min(1).max(stages.length).optional(),
    })
    .refine((c) => c.field === 'pushed' || c.from || c.to, 'Choose a start or an end date.')
    .refine((c) => !c.from || !c.to || c.from <= c.to, 'Choose an end date after the start date.')
    .refine((c) => c.field === 'entered' || !c.stages, 'Stages only go with "Entered stage".'),
]);

export const companyFilterSchema: z.ZodType<CompanyFilter, unknown> = z
  .strictObject({
    match,
    groups: z
      .array(
        z.strictObject({
          match,
          conditions: z
            .array(z.union([listCondition, scoreCondition, dateCondition]))
            .min(1)
            .max(companyFilterLimits.conditions),
        }),
      )
      .min(1)
      .max(companyFilterLimits.groups),
  })
  .refine(
    (filter) => encodeURIComponent(JSON.stringify(filter)).length <= companyFilterLimits.encoded,
    'This filter is too long. Use fewer groups or values.',
  );

/**
 * A filter IMT runs by itself has no viewer, so "me" means nobody, and it only ever looks at
 * companies without an owner, so an owner condition would silently match nothing.
 */
export const storedCompanyFilterSchema: z.ZodType<CompanyFilter, unknown> =
  companyFilterSchema.superRefine((filter, ctx) => {
    for (const { conditions } of filter.groups)
      for (const condition of conditions) {
        if (condition.field === 'assignee')
          ctx.addIssue({
            code: 'custom',
            message: 'These companies have no owner yet. Remove the "Assigned to" condition.',
          });
        if (condition.field === 'creator' && condition.values.includes('me'))
          ctx.addIssue({ code: 'custom', message: 'Choose a named person instead of "Me".' });
      }
  });

function checked(schema: z.ZodType<CompanyFilter, unknown>, raw: unknown, ctx: z.RefinementCtx) {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  ctx.addIssue({ code: 'custom', message: filterProblem(parsed.error) });
  return z.NEVER;
}

/** The filter as one query value, the way the list, its CSV and saved views carry it. */
export const companyFilterParam = z.string().transform((value, ctx) => {
  if (!value) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'This filter cannot be read.' });
    return z.NEVER;
  }
  return checked(companyFilterSchema, raw, ctx);
});

/** The filter in a request body for an assignment rule or the daily share. */
export const storedFilterInput = z
  .unknown()
  .transform((raw, ctx) =>
    raw === null || raw === undefined ? null : checked(storedCompanyFilterSchema, raw, ctx),
  );

/** The deepest message is the useful one: unions wrap it in "Invalid input". */
export function filterProblem(error: z.ZodError) {
  const own = (issues: readonly z.core.$ZodIssue[]): string | undefined => {
    for (const issue of issues) {
      if (issue.code === 'custom') return issue.message;
      if (issue.code === 'invalid_union')
        for (const branch of issue.errors) {
          const found = own(branch);
          if (found) return found;
        }
    }
  };
  return own(error.issues) ?? 'Check the filter conditions.';
}

export function readCompanyFilter(value: string | undefined): CompanyFilter | null {
  return value ? (companyFilterParam.safeParse(value).data ?? null) : null;
}

/** One condition while a person is still filling it in. */
export interface ConditionDraft {
  field: CompanyFilterField;
  op: string;
  values: string[];
  /** Score or date bounds, as typed. */
  from: string;
  to: string;
}
export interface CompanyFilterDraft {
  match: CompanyFilterMatch;
  groups: Array<{ match: CompanyFilterMatch; conditions: ConditionDraft[] }>;
}
export const emptyFilterDraft: CompanyFilterDraft = { match: 'any', groups: [] };

const dateField = (field: CompanyFilterField): field is CompanyFilterDateField =>
  (companyFilterDateFields as readonly string[]).includes(field);
export function newCondition(field: CompanyFilterField): ConditionDraft {
  const op = field === 'fit_score' ? 'at_least' : dateField(field) ? 'dates' : 'is';
  return { field, op, values: [], from: '', to: '' };
}

export function draftFromFilter(filter: CompanyFilter | null | undefined): CompanyFilterDraft {
  if (!filter) return emptyFilterDraft;
  return {
    match: filter.match,
    groups: filter.groups.map((group) => ({
      match: group.match,
      conditions: group.conditions.map((c): ConditionDraft => {
        const draft = { ...newCondition(c.field), op: c.op };
        if ('values' in c) return { ...draft, values: [...c.values] };
        if ('value' in c) return { ...draft, from: String(c.value) };
        if (c.op === 'between') return { ...draft, from: String(c.min), to: String(c.max) };
        if (c.op === 'within') return { ...draft, op: c.preset };
        return { ...draft, values: [...(c.stages ?? [])], from: c.from ?? '', to: c.to ?? '' };
      }),
    })),
  };
}

/**
 * A finished filter, or what is still missing. An unfinished condition is never dropped: leaving
 * it out would quietly widen the list.
 */
export function filterFromDraft(
  draft: CompanyFilterDraft,
  stored = false,
): { filter: CompanyFilter | null; error: string } {
  if (!draft.groups.length) return { filter: null, error: '' };
  const number = (value: string) => (value.trim() ? Number(value) : NaN);
  const groups = draft.groups.map((group) => ({
    match: group.match,
    conditions: group.conditions.map(({ field, op, values, from, to }) => {
      if (op === 'between') return { field, op, min: number(from), max: number(to) };
      if (field === 'fit_score') return { field, op, value: number(from) };
      if (op === 'dates')
        return {
          field,
          op,
          ...(from && { from }),
          ...(to && { to }),
          ...(field === 'entered' && values.length && { stages: values }),
        };
      if (dateField(field)) return { field, op: 'within', preset: op };
      return { field, op, values };
    }),
  }));
  for (const [index, group] of draft.groups.entries()) {
    const unfinished = group.conditions.some(
      (c) =>
        (c.field === 'fit_score' && (!c.from.trim() || (c.op === 'between' && !c.to.trim()))) ||
        (c.op === 'dates' && c.field !== 'pushed' && !c.from && !c.to) ||
        (c.op.startsWith('is') && !c.values.length),
    );
    if (unfinished || !group.conditions.length)
      return {
        filter: null,
        error: `Finish or remove the empty condition in group ${index + 1}.`,
      };
  }
  const scores = draft.groups.flatMap((group) =>
    group.conditions
      .filter((c) => c.field === 'fit_score')
      .flatMap((c) => (c.op === 'between' ? [c.from, c.to] : [c.from])),
  );
  if (scores.some((value) => !score.safeParse(number(value)).success))
    return { filter: null, error: 'Use whole scores from 0 to 100.' };
  const parsed = (stored ? storedCompanyFilterSchema : companyFilterSchema).safeParse({
    match: draft.match,
    groups,
  });
  return parsed.success
    ? { filter: parsed.data, error: '' }
    : { filter: null, error: filterProblem(parsed.error) };
}
