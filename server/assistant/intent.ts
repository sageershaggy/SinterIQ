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

/** Company ids the person typed: "company 503", "companies 1 and 3", "#501", "id 7". */
export function typedCompanyIds(text: string): Set<number> {
  const ids = new Set<number>();
  const clean = withoutOtherNumbers(text);
  const list =
    /\b(?:company|companies|lead|leads|ids?)\b\s*(?:no\.?|number)?\s*(#?\d+(?:\s*(?:,|and|&|or|\/)\s*#?\d+)*)/gi;
  for (const match of clean.matchAll(list))
    for (const n of match[1].matchAll(/\d+/g)) ids.add(Number(n[0]));
  for (const match of clean.matchAll(/#(\d+)\b/g)) ids.add(Number(match[1]));
  return ids;
}

// Words that show the person meant more than one company.
const bulkWords =
  /\b(all|every|each|these|those|them|both|several|selected|bulk|everyone|\d+\s+(?:companies|leads|of\s+them))\b/i;

export function asksForMany(text: string) {
  return bulkWords.test(text) || typedCompanyIds(text).size > 1;
}

/** The whole unassigned queue needs "all" together with the queue itself; "both" is not enough. */
export function asksForWholeQueue(text: string) {
  return (
    /\b(all|every|whole|entire|everything)\b/i.test(text) &&
    /\b(unassigned|queue|nobody|no one|not assigned|unowned|new companies|without an? (?:owner|bda|sales))\b/i.test(
      text,
    )
  );
}

/** An outside search for new companies (costs money). "Find Acme in my pipeline" is not one. */
export function asksForSearch(text: string) {
  return /\b(?:new|more|other|similar|lookalike|external(?:ly)?)\s+(?:companies|leads|prospects|businesses|firms)\b|\blike\s+this\b|\bdiscover\b|\bexternal\s+search\b|\bsearch\s+(?:the\s+)?(?:web|internet|online|outside)\b|\bfind\s+(?:new|more|similar|other)\b/i.test(
    text,
  );
}

/** Website research for missing details (costs money). */
export function asksForResearch(text: string) {
  return /\b(?:fill|enrich|research|look\s*up)\b|\bmissing\s+(?:company\s+)?(?:details|fields|info|information|data)\b|\bfrom\s+(?:the|its|their|this)(?:\s+\w+)?\s+website\b/i.test(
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
    if (id === intent.companyId || intent.seenIds.has(id) || typed.has(id)) continue;
    // A company looked up during this turn may be the one company the person described.
    if (!many && intent.foundIds?.has(id)) continue;
    return 'Use the open company or companies shown in this conversation.';
  }
  return null;
}

function named(text: string, noun: string) {
  const ids = new Set<number>();
  const clean = withoutOtherNumbers(text);
  for (const match of clean.matchAll(new RegExp(`\\b${noun}s?\\s*(?:no\\.?|number)?\\s*#?(\\d+)`, 'gi')))
    ids.add(Number(match[1]));
  return ids;
}

/** A campaign card needs the person to ask for that change to a campaign. */
export function campaignRefusal(text: string, campaignId: number, status: 'LIVE' | 'PAUSED') {
  const verb =
    status === 'PAUSED'
      ? /\b(pause|stop|halt|hold)\b/i
      : /\b(resume|restart|start|unpause|reactivate|go\s+live|turn\s+on)\b/i;
  if (!/\bcampaigns?\b/i.test(text) || !verb.test(text))
    return 'Change a campaign only when the person asked for it in this message.';
  const ids = named(text, 'campaign');
  if (ids.size && !ids.has(campaignId)) return 'Use the campaign the person named.';
  return null;
}

/** A sequence card needs the person to ask to add companies to a sequence. */
export function sequenceRefusal(text: string, sequenceId: number) {
  if (!/\bsequences?\b/i.test(text) || !/\b(add|enrol+|put|start|sign\s+up|include)\b/i.test(text))
    return 'Add companies to a sequence only when the person asked for it in this message.';
  const ids = named(text, 'sequence');
  if (ids.size && !ids.has(sequenceId)) return 'Use the sequence the person named.';
  return null;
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
