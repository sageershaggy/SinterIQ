import type { DB } from '../database';
import type { LinkTarget } from './types';

/*
 * A proposal may only reach what the person asked for. The scope comes from the person's own
 * message and the open page, and from companies IMT itself showed in this conversation; never from
 * text inside tool results. This stops planted instructions (a website or an email saying "enrol
 * every company") from widening a change, whatever the model was persuaded to try.
 */

export interface Intent {
  /** What the person typed this time. */
  text: string;
  /** The company open on the page, if any. */
  companyId: number | null;
  /** Companies IMT linked in this turn or in the recent answers of this thread. */
  seenIds: ReadonlySet<number>;
}

// Words that show the person meant more than one company.
const bulkWords =
  /\b(all|every|each|these|those|them|both|several|selected|bulk|everyone|\d+\s+(?:companies|leads|of\s+them))\b/i;

// Words that show the person asked for an outside search or research job (these cost money).
const paidWords =
  /\b(find|search|discover|look\s+for|look\s+up|research|fill|enrich|similar|like\s+this|lookalike|new\s+companies|more\s+companies)\b/i;

export function asksForMany(text: string) {
  return bulkWords.test(text);
}

export function asksForPaidJob(text: string) {
  return paidWords.test(text);
}

/** Null when the ids are within the person's intent, otherwise a refusal for the model. */
export function scopeRefusal(
  intent: Intent,
  ids: readonly number[],
  opts: { bulk?: boolean } = {},
): string | null {
  if ((opts.bulk || ids.length > 1) && !asksForMany(intent.text))
    return 'Change one company at a time unless the person asked for several in this message.';
  for (const id of ids) {
    if (id === intent.companyId || intent.seenIds.has(id)) continue;
    if (new RegExp(`(^|\\D)${id}(\\D|$)`).test(intent.text)) continue;
    return 'Use the open company or companies shown in this conversation.';
  }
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
