// Next best action: shared types for the rule candidates, the saved ranking and the API.

/** Browser event fired after an Ask IMT card is confirmed or undone; the Next box re-reads. */
export const NBA_REFRESH_EVENT = 'imt-nba-refresh';

export type NbaRecord =
  { type: 'company' | 'sales_lead'; id: number } | { type: 'page'; view: 'today' };

export const factKeys = [
  'stage',
  'owner',
  'check_age_days',
  'check_missing',
  'missing_fields',
  'contact_found',
  'outreach_status',
  'in_sequence',
  'last_touch_days',
  'replies_waiting',
  'overdue_tasks',
  'call_due',
  'later_due',
  'deal_next_step_days',
  'deal_stage',
] as const;
export type FactKey = (typeof factKeys)[number];
export type FactValue = string | number | boolean;
export type NbaFacts = Partial<Record<FactKey, FactValue>>;

export const urgencies = ['overdue', 'due', 'blocked', 'opportunity'] as const;
export type NbaUrgency = (typeof urgencies)[number];
/** Deadlines first: overdue > due > blocked > opportunity. */
export const urgencyRank: Record<NbaUrgency, number> = {
  overdue: 0,
  due: 1,
  blocked: 2,
  opportunity: 3,
};

export type NbaAction = { kind: 'link'; href: string } | { kind: 'ask'; prompt: string };

export interface NbaCandidate {
  /** Stable rule id, unique within one record (e.g. 'check', 'draft', 'next_step'). */
  id: string;
  title: string;
  /** Fixed rule text; the shown reason is rebuilt from facts on read. */
  reason: string;
  urgency: NbaUrgency;
  facts: NbaFacts;
  action: NbaAction;
  uses_ai: boolean;
}

export interface NbaItem extends NbaCandidate {
  /** Server-written from the verified facts the ranking relied on (or the rule text). */
  why: string;
}

export interface NbaReading {
  next: NbaItem | null;
  also: NbaItem[];
  source: 'ai' | 'rules';
  ranked_at: string | null;
}

const factLabels: Record<FactKey, (value: FactValue) => string | null> = {
  stage: (v) => 'Stage is ' + String(v).toLowerCase().replace(/_/g, ' '),
  owner: (v) => (v === 'none' ? 'Nobody owns it' : v === 'me' ? 'You own it' : null),
  check_age_days: (v) => 'Check is ' + v + ' day' + (v === 1 ? '' : 's') + ' old',
  check_missing: (v) => (v ? 'No current check' : null),
  missing_fields: (v) => (v ? 'Missing ' + String(v).replace(/,/g, ', ') : null),
  contact_found: (v) => (v ? 'A contact is saved' : 'No contact is saved'),
  outreach_status: (v) =>
    v === 'NOT_CONTACTED' ? 'Not contacted yet' : 'Outreach ' + String(v).toLowerCase(),
  in_sequence: (v) => (v ? 'In a sequence' : 'Not in a sequence'),
  last_touch_days: (v) => 'Last touch ' + v + ' day' + (v === 1 ? '' : 's') + ' ago',
  replies_waiting: (v) =>
    typeof v === 'number'
      ? v + ' repl' + (v === 1 ? 'y' : 'ies') + ' waiting'
      : v
        ? 'A reply is waiting'
        : null,
  overdue_tasks: (v) => v + ' overdue task' + (v === 1 ? '' : 's'),
  call_due: (v) =>
    typeof v === 'number'
      ? v + ' call' + (v === 1 ? '' : 's') + ' due'
      : v
        ? 'The call time has passed'
        : null,
  later_due: (v) => (v ? 'The revisit date has arrived' : null),
  deal_next_step_days: (v) => 'No activity for ' + v + ' day' + (v === 1 ? '' : 's'),
  deal_stage: (v) => 'Deal is ' + String(v).toLowerCase().replace(/_/g, ' '),
};

/** Reason text built only from verified facts; falls back to the rule's own reason. */
export function reasonFrom(candidate: NbaCandidate, keys?: readonly FactKey[]): string {
  const parts: string[] = [];
  for (const key of keys ?? []) {
    const value = candidate.facts[key];
    if (value === undefined) continue;
    const text = factLabels[key](value);
    if (text && !parts.includes(text)) parts.push(text);
    if (parts.length >= 3) break;
  }
  return parts.length ? parts.join('. ') + '.' : candidate.reason;
}
