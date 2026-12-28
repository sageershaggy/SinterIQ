import { useEffect, useState } from 'react';
import {
  ASSIGNED_TO_ANYONE,
  ASSIGNED_TO_ME,
  CREATED_BY_CAMPAIGN,
  UNASSIGNED,
  callStatusHints,
  callStatusLabels,
  callStatuses,
  dateAddedLabels,
  emailStatusLabels,
  emailStatuses,
  fitScoreBands,
  leadStatusLabels,
  leadStatuses,
  nextStepFilters,
  nextStepHints,
  nextStepLabels,
  qualificationFilters,
  qualificationHints,
  qualificationLabels,
  quickFilterLabels,
  quickFilters,
  researchStatusHints,
  researchStatusLabels,
  researchStatuses,
  type LeadFacetOptions,
  type ListFacet,
} from '../shared/lead-filters';
import {
  NOT_SET,
  type CompanyFilter,
  type CompanyFilterCondition,
  type CompanyFilterField,
  type CompanyFilterListField,
} from '../shared/company-filter';
import { quickVerdictHints } from '../shared/quick-decision';
import { api, date, label } from './api';

/** The words for every company filter value, shared by the filter bar, its chips and the builder. */

export const noOptions: LeadFacetOptions = {
  industry: [],
  country: [],
  city: [],
  assignee: [],
  creator: [],
  service_fit: [],
  stage: [],
};

/** Values for the Industry, Location, Assigned-to and Service fit facets. Refetched on reload. */
export function useLeadFacetOptions(base: string, version: number) {
  const [rawOptions, setOptions] = useState<LeadFacetOptions>(noOptions);
  const [loadedBase, setLoadedBase] = useState('');
  useEffect(() => {
    let cancelled = false;
    api<LeadFacetOptions>(base + '/lead-facets')
      .then((data) => {
        if (!cancelled) {
          setOptions(data);
          setLoadedBase(base);
        }
      })
      // The bar still works without them: the fixed facets need no options.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [base, version]);
  return loadedBase === base ? rawOptions : noOptions;
}

export type Option = { value: string; label: string; hint?: string; count?: number };
export const blankLabel = 'Not set';
export const assigneeWords: Option[] = [
  { value: ASSIGNED_TO_ME, label: 'Me', hint: 'Companies assigned to you for calling' },
  { value: ASSIGNED_TO_ANYONE, label: 'Anyone (assigned)', hint: 'Assigned to any person' },
];
// Next step and research status are no longer offered in the bar, but a list can still carry
// them (the server accepts them), so their chips keep their proper names.
const yesNo: Option[] = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
];
export const fixed = {
  company_checked: [...yesNo, { value: 'repair', label: 'Needs repair' }],
  confirmed_address: yesNo,
  company_dna: yesNo,
  qualification: qualificationFilters.map((value) => ({
    value,
    label: qualificationLabels[value],
    hint: qualificationHints[value],
  })),
  score: fitScoreBands.map((band) => ({ value: band.value, label: band.label })),
  next_step: nextStepFilters.map((value) => ({
    value,
    label: nextStepLabels[value],
    hint: nextStepHints[value],
  })),
  call: callStatuses.map((value) => ({
    value,
    label: callStatusLabels[value],
    hint: callStatusHints[value],
  })),
  lead_status: leadStatuses.map((value) => ({ value, label: leadStatusLabels[value] })),
  contact_email: [
    { value: 'find_contact', label: 'Find contact' },
    { value: 'check_queue', label: 'Outside Find contact' },
    { value: 'present', label: 'Primary email present' },
    { value: 'missing', label: 'No primary email' },
    { value: 'any_channel', label: 'Has an email or phone' },
    { value: 'no_channel', label: 'No email or phone' },
  ],
  inactive: ['7', '14', '30'].map((value) => ({ value, label: value + ' days' })),
  pushed: [{ value: 'yes', label: 'Pushed' }],
  overdue: [{ value: 'calls', label: 'Overdue' }],
  email_status: emailStatuses.map((value) => ({ value, label: emailStatusLabels[value] })),
  research: researchStatuses.map((value) => ({
    value,
    label: researchStatusLabels[value],
    hint: researchStatusHints[value],
  })),
  quick: quickFilters.map((value) => ({
    value,
    label: quickFilterLabels[value],
    hint: value === 'NONE' ? undefined : quickVerdictHints[value],
  })),
};
export const facetTitles: Record<ListFacet, string> = {
  qualification: 'AI qualification',
  score: 'Fit score',
  next_step: 'Next step',
  call: 'Call status',
  industry: 'Industry',
  country: 'Country',
  city: 'City',
  assignee: 'Assigned to',
  creator: 'Added by',
  lead_status: 'Stage',
  contact_email: 'Contact details',
  company_checked: 'Company checked',
  confirmed_address: 'Confirmed address',
  company_dna: 'Company DNA',
  channel: 'Channel',
  inactive: 'No activity for',
  pushed: 'Close date',
  overdue: 'Calls',
  email_status: 'Email status',
  research: 'Research status',
  service_fit: 'Service fit',
  quick: 'Fast decision (Jev)',
};
export function valueLabel(facet: ListFacet, value: string, options: LeadFacetOptions) {
  if (facet === 'assignee')
    return (
      assigneeWords.find((option) => option.value === value)?.label ||
      options.assignee.find((option) => option.value === value)?.label ||
      (value === UNASSIGNED ? 'Unassigned' : 'Account #' + value)
    );
  if (facet === 'creator')
    return (
      (value === ASSIGNED_TO_ME
        ? 'Me'
        : value === UNASSIGNED
          ? 'Before tracking'
          : value === CREATED_BY_CAMPAIGN
            ? 'Campaign form'
            : undefined) ||
      options.creator.find((option) => option.value === value)?.label ||
      'Account #' + value
    );
  if (facet === 'industry' || facet === 'country' || facet === 'city') return value || blankLabel;
  if (facet === 'service_fit' || facet === 'channel') return value;
  return (fixed[facet] as Option[]).find((option) => option.value === value)?.label || label(value);
}
const shortDate = (value: string) => date(value + 'T12:00:00');
export function rangeLabel(from: string, to: string) {
  // Both ends are included, so say so when only one of them is set.
  if (from && to) return from === to ? shortDate(from) : shortDate(from) + ' – ' + shortDate(to);
  if (from) return 'on or after ' + shortDate(from);
  if (to) return 'on or before ' + shortDate(to);
  return 'Custom range (pick a date)';
}

export const conditionTitles: Record<CompanyFilterField, string> = {
  ...facetTitles,
  fit_score: 'Score',
  score: 'Score range',
  lane: 'Lane',
  campaign: 'Campaign',
  brand: 'Brand',
  came_to_us: 'Source',
  added: 'Added',
  entered: 'Entered stage',
  pushed: 'Close date pushed',
};
const sources: Option[] = [
  { value: 'yes', label: 'They came to us' },
  { value: 'no', label: 'Found by us' },
];
const named = (options: LeadFacetOptions, field: 'campaign' | 'brand') => options[field] ?? [];

/** The values a condition offers. Text fields also take a value that is not in the list yet. */
export function conditionChoices(
  field: CompanyFilterListField,
  options: LeadFacetOptions,
  stored: boolean,
): Option[] {
  if (field === 'came_to_us') return sources;
  if (field === 'campaign' || field === 'brand')
    return [{ value: NOT_SET, label: blankLabel }, ...named(options, field)];
  if (field === 'assignee')
    return [
      ...assigneeWords,
      ...(options.assignee.some((option) => option.value === UNASSIGNED)
        ? []
        : [{ value: UNASSIGNED, label: 'Unassigned' }]),
      ...options.assignee,
    ];
  if (field === 'creator')
    return [
      ...(stored ? [] : [{ value: ASSIGNED_TO_ME, label: 'Me' }]),
      { value: CREATED_BY_CAMPAIGN, label: 'Campaign form' },
      ...options.creator.filter((option) => option.value !== CREATED_BY_CAMPAIGN),
    ];
  if (field in fixed) return fixed[field as keyof typeof fixed];
  return (options[field as 'industry'] ?? []).map((option) => ({
    ...option,
    label: option.value || blankLabel,
  }));
}

export function conditionValueLabel(
  field: CompanyFilterListField,
  value: string,
  options: LeadFacetOptions,
) {
  if (field === 'came_to_us') return sources.find((item) => item.value === value)?.label ?? value;
  if (field === 'lane') return value || blankLabel;
  if (field === 'campaign' || field === 'brand')
    return value === NOT_SET
      ? blankLabel
      : (named(options, field).find((item) => item.value === value)?.label ??
          `${conditionTitles[field]} #${value}`);
  return valueLabel(field, value, options);
}

export function describeCondition(condition: CompanyFilterCondition, options: LeadFacetOptions) {
  const title = conditionTitles[condition.field];
  if (condition.field === 'fit_score') {
    if (condition.op === 'between') return `${title} is ${condition.min} to ${condition.max}`;
    return `${title} is ${condition.value} or ${condition.op === 'at_least' ? 'more' : 'less'}`;
  }
  if (condition.op === 'within')
    return `${title} ${dateAddedLabels[condition.preset].toLowerCase()}`;
  if (condition.op === 'dates') {
    const names = condition.stages?.map((stage) => valueLabel('lead_status', stage, options));
    return [
      title + (names ? ' ' + names.join(' or ') : ''),
      ...(condition.from || condition.to
        ? [rangeLabel(condition.from ?? '', condition.to ?? '')]
        : []),
    ].join(' ');
  }
  const values = condition.values
    .map((value) => conditionValueLabel(condition.field as CompanyFilterListField, value, options))
    .join(' or ');
  if (condition.field === 'inactive') return `${title} ${values}`;
  return `${title} is ${condition.op === 'is_not' ? 'not ' : ''}${values}`;
}

/** "Country is UAE or India, and Score is 60 or more", one line per group. */
export function describeGroups(filter: CompanyFilter, options: LeadFacetOptions) {
  return filter.groups.map((group) =>
    group.conditions
      .map((condition) => describeCondition(condition, options))
      .join(group.match === 'all' ? ', and ' : ', or '),
  );
}

/** The whole filter in one sentence, for a rule's row. */
export function describeCompanyFilter(filter: CompanyFilter, options: LeadFacetOptions) {
  const groups = describeGroups(filter, options);
  return groups.length === 1
    ? groups[0]
    : groups.map((group) => `(${group})`).join(filter.match === 'all' ? ' and ' : ' or ');
}
