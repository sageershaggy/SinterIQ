import type { DB } from '../database';
import type { LinkTarget } from './types';

/*
 * A proposal may only reach what the person asked for. The scope comes from the person's own
 * message and the open page, and from companies IMT showed in earlier answers; never from text
 * inside tool results. This stops planted instructions (a website or an email saying "enrol every
 * company") from widening a change, whatever the model was persuaded to try. Every card still needs
 * the person's Confirm; this check decides which cards may be prepared at all.
 */

export interface Intent {
  /** What the person typed this time. */
  text: string;
  /** The company open on the page, if any. */
  companyId: number | null;
  /** Companies IMT linked in earlier answers of this thread (fixed before the turn starts). */
  seenIds: ReadonlySet<number>;
  /** Companies tool results returned during this turn: enough for a single-company card only. */
  foundIds?: ReadonlySet<number>;
}

// Dates, times, amounts and percentages are not company references.
function withoutOtherNumbers(text: string) {
  return text
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}(?:[T ][\d:.]+Z?)?\b/g, ' ')
    .replace(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
    .replace(/(?:[$€£₹¥]|\b(?:usd|eur|gbp|inr|aed|sar|chf|jpy|cad|aud)\b)\s*\d[\d\s,.]*/gi, ' ')
    .replace(/\d[\d,.]*\s*(?:%|percent\b)/gi, ' ');
}

// Shared by the answer lookup and the follow-up resolver, so both know the same wordings.
export const politePrefix = /^(?:(?:please|can you|could you)\s+)+/i;
export const answerLookupPattern =
  /^(?:(?:find|search(?:\s+for)?|look\s+up|get|show|quote|give|use)(?:\s+me)?\s+(?:(?:an?|the|our|my)\s+)?|what(?:'s|’s|\s+is|\s+are)\s+(?:(?:an?|the|our|my)\s+)?|(?:do we have|is there|are there)\s+(?:(?:an?|the|our|any)\s+)?)?approved answers?\b/i;

/** Company ids the person typed: "company 503", "companies 1, 2, and 3", "company #501", "id 7". */
export function typedCompanyIds(text: string): Set<number> {
  const ids = new Set<number>();
  // "task ID 7" or "sequence 4" is never a company number.
  const clean = withoutOtherNumbers(text).replace(
    /\b(?:tasks?|sequences?|campaigns?|funnels?)\s*(?:ids?|no\.?|number)?\s*#?\d+/gi,
    ' ',
  );
  const list =
    /\b(?:company|companies|lead|leads|ids?)\b\s*(?:no\.?|number)?\s*(#?\d+(?:\s*(?:,\s*(?:and|or)?|and|&|or|\/)\s*#?\d+)*)/gi;
  for (const match of clean.matchAll(list))
    for (const n of match[1].matchAll(/\d+/g)) ids.add(Number(n[0]));
  return ids;
}

// Words that show the person meant more than one company.
const bulkWords =
  /\b(all|every|each|these|those|them|both|several|selected|bulk|everyone|whole|entire|\d+\s+(?:companies|leads|of\s+them))\b/i;

export function asksForMany(text: string) {
  return bulkWords.test(text) || typedCompanyIds(text).size > 1;
}

/** The whole unassigned queue needs "all" together with the queue itself; "both" is not enough. */
export function asksForWholeQueue(text: string) {
  return (
    /\b(assign|give|share|split|distribute|divide|hand|allocate|spread)\b/i.test(text) &&
    /\b(all|every|whole|entire|everything)\b/i.test(text) &&
    /\b(unassigned|queue|nobody|no one|not assigned|unowned|new companies|without an? (?:owner|bda|sales))\b/i.test(
      text,
    )
  );
}

export function selectionIntent(text: string, assignment: boolean) {
  if (question.test(text) || typedCompanyIds(text).size) return false;
  // A plural group with an explicit constraint can omit "all". Keep the
  // stronger whole-queue and numbered-company checks for other requests.
  if (assignment && /\bassign the unassigned (?:companies|leads) (?:in|from) \S/i.test(text))
    return true;
  if (
    !assignment &&
    /\b(?:move|set|mark|put|defer)\b.*\b(?:companies|leads) (?:in|from|with) \S/i.test(text)
  )
    return true;
  if (!asksForMany(text)) return false;
  return assignment
    ? asksForWholeQueue(text)
    : /\b(move|set|mark|put|defer)\b/i.test(text) && /\b(all|every|whole|entire)\b/i.test(text);
}

// Words that point inside IMT rather than at the outside world.
const inside =
  /\b(?:in|from|on)\s+(?:my|our|the|this)\s+(?:pipeline|list|leads|queue|project|crm|imt|database|inbox|day|board)\b/i;

/**
 * An outside search for new companies (costs money). It needs a search verb and something to find
 * outside IMT: "Find new companies like this one", "Find pump manufacturers in Germany". "Find Acme
 * in my pipeline" and "Show me new companies" are not searches.
 */
export function asksForSearch(text: string) {
  if (inside.test(text)) return false;
  if (
    /\b(?:discover|prospect|source)\b|\bexternal(?:ly)?\s+search\b|\bsearch\s+(?:the\s+)?(?:web|internet|online|outside)\b/i.test(
      text,
    )
  )
    return true;
  if (!/\b(?:find|search\s+for|look\s+for|get\s+me|suggest|research)\b/i.test(text)) return false;
  return /\b(?:new|more|other|similar|lookalike)\s+(?:\w+\s+)?(?:companies|leads|prospects|businesses|firms|customers|clients)\b|\blike\s+this\b|\b(?:companies|businesses|firms|manufacturers|suppliers|distributors|dealers|makers|producers|vendors|wholesalers|retailers|exporters|importers|clinics|hospitals|schools|hotels|restaurants|agencies|factories|contractors|installers|stores|shops)\b/i.test(
    text,
  );
}

/** Website research for missing details (costs money). "Look up Acme" is not research. */
export function asksForResearch(text: string) {
  return /\b(?:fill|enrich|research)\b|\bmissing\s+(?:company\s+)?(?:details|fields|info|information|data)\b|\bfrom\s+(?:the|its|their|this)(?:\s+\w+)?\s+website\b/i.test(
    text,
  );
}

/** Null when the companies are within the person's intent, otherwise a refusal for the model. */
export function scopeRefusal(
  intent: Intent,
  ids: readonly number[],
  opts: { bulk?: boolean; wholeQueue?: boolean } = {},
): string | null {
  if (opts.wholeQueue && !asksForWholeQueue(intent.text))
    return 'Use the whole queue only when the person asked for all unassigned companies.';
  const many = !!(opts.bulk || opts.wholeQueue || ids.length > 1);
  if (many && !asksForMany(intent.text))
    return 'Change one company at a time unless the person asked for several in this message.';
  const typed = typedCompanyIds(intent.text);
  for (const id of ids) {
    // When the person typed company numbers, only those count: "reopen company 1" never reaches the
    // open company 2 or a company linked earlier.
    if (typed.size) {
      if (typed.has(id)) continue;
      return 'Use only the companies the person named in this message.';
    }
    if (id === intent.companyId || intent.seenIds.has(id)) continue;
    // A company looked up during this turn may be the one company the person described, unless
    // the person named a different one.
    // With a company open, "this company" means that one: a lookup never redirects the change.
    if (!many && !typed.size && intent.companyId === null && intent.foundIds?.has(id)) continue;
    return 'Use the open company or companies shown in this conversation.';
  }
  return null;
}

function named(text: string, noun: string) {
  const ids = new Set<number>();
  const clean = withoutOtherNumbers(text);
  for (const match of clean.matchAll(
    new RegExp(`\\b${noun}s?\\s*(?:ids?|no\\.?|number)?\\s*#?(\\d+)`, 'gi'),
  ))
    ids.add(Number(match[1]));
  return ids;
}

// Questions about a campaign or sequence are not requests to change it.
const question =
  /^\s*(?:when|what|how|why|who|which|did|does|do|is|was|has|have|can\s+you\s+tell)\b/i;

function target(text: string, noun: string, id: number, name: string | undefined) {
  const ids = named(text, noun);
  if (ids.size) return ids.has(id);
  // Without a number the person must name it.
  return !!name && name.trim().length > 1 && text.toLowerCase().includes(name.trim().toLowerCase());
}

/** A campaign card needs the person to ask for that change to that campaign. */
export function campaignRefusal(
  text: string,
  campaignId: number,
  status: 'LIVE' | 'PAUSED',
  name?: string,
) {
  const verb =
    status === 'PAUSED'
      ? /\b(pause|stop|halt|hold)\b/i
      : /\b(resume|restart|start|unpause|reactivate|go\s+live|turn\s+on)\b/i;
  if (question.test(text) || !/\bcampaigns?\b/i.test(text) || !verb.test(text))
    return 'Change a campaign only when the person asked for it in this message.';
  if (!target(text, 'campaign', campaignId, name))
    return 'Use the campaign the person named by its name or number.';
  return null;
}

/** A sequence card needs the person to ask to add companies to that sequence. */
export function sequenceRefusal(text: string, sequenceId: number, name?: string) {
  if (
    question.test(text) ||
    !/\bsequences?\b/i.test(text) ||
    !/\b(add|enrol+|put|start|sign\s+up|include)\b/i.test(text)
  )
    return 'Add companies to a sequence only when the person asked for it in this message.';
  if (!target(text, 'sequence', sequenceId, name))
    return 'Use the sequence the person named by its name or number.';
  return null;
}

// The person's message must ask for this kind of change. Without it, an instruction planted in a
// website, reply or note cannot turn a harmless question into a card.
const operations: Record<string, RegExp[]> = {
  propose_sales_take: [/\b(take|claim|pick up)\b/i, /\b(sales|lead|company|this|it)\b/i],
  propose_sales_call: [/\b(book|schedule|reschedule|move|rebook)\b/i, /\bcall\b/i],
  propose_sales_call_result: [
    /\b(call|booking)\b/i,
    /\b(log|record|mark|set|save)\b/i,
    /\b(result|outcome|offer|won|lost|later|no answer)\b/i,
  ],
  propose_company_create: [/\b(add|create|new)\b/i, /\bcompany\b/i],
  propose_comment: [/\b(comment|note)\b/i],
  propose_archive: [/\b(archive|remove from (the )?list)\b/i],
  propose_restore: [/\b(restore|unarchive|bring back)\b/i],
  propose_company_update: [
    /\b(update|set|change|correct|fix|edit|add|replace|put|clear|remove|delete|blank|empty|erase)\b/i,
    /\b(website|site|url|domain|industry|sector|city|town|country|location|size|employees?|headcount|staff|services?)\b/i,
  ],
  propose_task_update: [
    /\btasks?\b/i,
    /\b(move|edit|rename|change|update|reschedule|postpone|set)\b/i,
  ],
  propose_task_reopen: [/\btask\b/i, /\b(reopen|re-open|undo completion|mark open)\b/i],
  propose_task_delete: [/\btask\b/i, /\b(delete|remove)\b/i],
  propose_task_create: [/\b(task|tasks|to-?do|remind(er)?|follow[- ]?up)\b/i],
  propose_task_done: [
    /\b(task|tasks|to-?do)\b/i,
    /\b(done|complete[ds]?|finish(ed)?|tick(ed)?|close[ds]?|check(ed)?\s+off)\b/i,
  ],
  propose_sequence_draft: [
    /\b(sequence|funnel|step)\b/i,
    /\b(create|make|draft|build|design|prepare|write|change|edit|update|copy|duplicate|rename)\b/i,
  ],
  propose_campaign_draft: [/\bcampaign\b/i, /\b(create|make|draft|build|design|prepare|set up)\b/i],
  propose_email_send: [
    /^(?:(?:please|can you|could you|would you|go ahead and)\s+)*(?:send|schedule|queue)\b/i,
    /\b(?:e-?mails?|mail|message|it)\b/i,
  ],
  propose_sequence_pause: [/\bsequences?\b/i, /\b(pause|hold|stop|suspend)\b/i],
  propose_sequence_resume: [/\bsequences?\b/i, /\b(resume|restart|continue|unpause|reactivate)\b/i],
};

export const cardTools = ['propose_sequence_draft', 'propose_campaign_draft', 'propose_email_send'];
export function builderOrSendRequest(text: string) {
  return cardTools.some((tool) => operations[tool].every((pattern) => pattern.test(text.trim())));
}

export function callRefusal(text: string, id?: number) {
  const ids = named(text, 'call');
  return ids.size && (!id || !ids.has(id)) ? 'Use the call number the person gave.' : null;
}

export function operationRefusal(tool: string, text: string): string | null {
  if (
    tool === 'propose_email_send' &&
    /\b(?:to sales|to the sales team|campaign|sequence|whatsapp|sms)\b/i.test(text)
  )
    return 'Ask explicitly to schedule email only.';
  if (
    cardTools.includes(tool) &&
    /\b(?:do\s+not|don['\u2019]?t|never|cancel|should I|would it|could I|can I)\b/i.test(
      text,
    )
  )
    return 'Only prepare an explicitly requested change.';
  if (cardTools.includes(tool)) text = text.trim();
  const needed = operations[tool];
  if (!needed || (!question.test(text) && needed.every((pattern) => pattern.test(text))))
    return null;
  return 'Prepare this change only when the person asked for it in this message.';
}

/** A task card must use the task number the person typed. */
export function taskRefusal(text: string, taskId: number) {
  const ids = named(text, 'task');
  for (const m of withoutOtherNumbers(text).matchAll(
    /\btasks?\s*(?:ids?|numbers?)?\s*(#?\d+(?:\s*(?:,\s*(?:and\s*)?|and\s+|&)#?\s*\d+)*)/gi,
  ))
    for (const n of m[1].matchAll(/\d+/g)) ids.add(Number(n[0]));
  return ids.has(taskId) ? null : 'Use the task number the person gave in this message.';
}

/** Sequence pause and resume need the sequence's number or name in the message. */
export function namedSequenceRefusal(text: string, sequenceId: number, name?: string) {
  return target(text, 'sequence', sequenceId, name)
    ? null
    : 'Use the sequence the person named by its name or number.';
}

/** Companies linked in the last answers of this thread. */
export function threadCompanyIds(db: DB, projectId: number, threadId: string | null): Set<number> {
  const ids = new Set<number>();
  if (!threadId) return ids;
  const rows = db
    .prepare(
      `SELECT links_json FROM assistant_messages WHERE project_id=? AND thread_id=?
       ORDER BY id DESC LIMIT 12`,
    )
    .pluck()
    .all(projectId, threadId) as string[];
  for (const raw of rows) {
    try {
      for (const link of JSON.parse(raw) as LinkTarget[])
        if (typeof link.company_id === 'number') ids.add(link.company_id);
    } catch {
      // A damaged row adds nothing.
    }
  }
  return ids;
}
