import type { TodayPerson } from './today';

export type Suggestion = {
  id: string;
  title: string;
  reason: string;
  count?: number;
  truncated?: boolean;
} & (
  { kind: 'link'; href: string; uses_ai: false } | { kind: 'ask'; prompt: string; uses_ai: true }
);

export interface Suggestions {
  scope: 'page' | 'record';
  title: string;
  items: Suggestion[];
}

// These queues need more than the standard Companies facets. Only known filters
// for the current page can be restored from a shared hash link.
const pipelineFocus = {
  past_close: 'Past close date',
  idle: 'Inactive for 14 days',
  no_step: 'No next step',
  proposals: 'Proposals awaiting reply',
} as const;
export const suggestionFilters = {
  pipeline: pipelineFocus,
  leads: { ...pipelineFocus, first_contact: 'No previous email delivery' },
  signals: { new_signals: 'New signals', new_companies: 'New signals without a matching company' },
  campaigns: { draft_campaigns: 'Draft campaigns' },
  funnels: {
    draft_sequences: 'Draft sequences',
    paused: 'Sequences with paused enrollments',
    bounced: 'Sequences with bounces',
  },
  inbox: {
    late: 'Waiting over four working hours',
    unowned: 'Waiting without an owner',
    campaign_replies: 'Waiting campaign replies',
    sequence_replies: 'Waiting sequence replies',
  },
  calls: { callbacks_late: 'Overdue callbacks', callbacks_today: 'Callbacks today' },
  sales: { outcomes: 'Calls awaiting an outcome', booked_today: 'Upcoming calls today' },
  tasks: { overdue: 'My overdue tasks', due_today: 'My remaining tasks today' },
} as const;
export type FilterPage = keyof typeof suggestionFilters;
export type SuggestionFilter<V extends FilterPage> = keyof (typeof suggestionFilters)[V] & string;

export function suggestionFilter<V extends FilterPage>(view: V, value: unknown) {
  return typeof value === 'string' && Object.hasOwn(suggestionFilters[view], value)
    ? (value as SuggestionFilter<V>)
    : undefined;
}

export interface DayItem {
  id: string;
  title: string;
  reason: string;
  count: number;
  href: string;
  action: string;
}

export interface DayBrief {
  person: TodayPerson;
  today: string;
  top: DayItem[];
  more: DayItem[];
  empty: string | null;
}

export const closedCompanyRun =
  'This run is closed. Ask for a new estimate and confirm before trying again.';
