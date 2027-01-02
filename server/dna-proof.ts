import type { Lead } from '../shared/types';
import { archivedEvidence } from './website-publication';
import { pagesSince } from './crawl';
import { screenMark } from './capture-rule';
import { websiteKey, type DB } from './database';
import { contactRedactListForLead, getDnaLimits, scrubContactDetails } from './dna-sources';
import { providerPrivacy, providerScreen } from './email-projection';

/** A page read longer ago than this may no longer say what it said. */
const currentPageDays = 30;

// People retain the full reading in text. Only the visible portion can be quoted.
// Older archives predate the split. Parse those per company, never at startup.
const legacyPage = `s.kind='website' AND s.content_type IS NOT 'text/plain' AND (
    s.id <= CAST((SELECT value FROM meta WHERE key='website_publication_v2') AS INTEGER)
    OR (s.content_type IS NULL AND (s.html_gz IS NOT NULL OR
      s.id <= CAST((SELECT value FROM meta WHERE key='website_publication_v1') AS INTEGER))))`;
const proofText = `CASE WHEN ${legacyPage} THEN CASE WHEN s.html_gz IS NULL THEN '' ELSE s.text END
    ELSE coalesce(s.proof_text,s.text) END AS text`;
export const proofColumns = `${proofText}, CASE WHEN ${legacyPage} THEN s.html_gz END AS legacy_html`;
export function proofSource<T extends { text: string; legacy_html: Buffer | null }>(row: T) {
  const { legacy_html, ...source } = row;
  if (legacy_html) source.text = archivedEvidence(legacy_html).slice(0, row.text.length);
  return source;
}

/**
 * Whether a stored source is a current page of this company's own website, the only thing that can
 * prove a fact about it. Lists, notes, job posts, search results and captures can only help find one.
 */
export function isCurrentOwnPage(
  source: { kind: string; url: string; fetched_at: string; accepted_for_host: string },
  website: string,
) {
  const site = websiteKey(website);
  return (
    source.kind === 'website' &&
    !!site &&
    (site === websiteKey(source.url) || site === source.accepted_for_host) &&
    source.fetched_at >= pagesSince(currentPageDays)
  );
}

export function currentOwnPages(
  db: DB,
  lead: Pick<Lead, 'project_id' | 'id' | 'website'>,
  mode?: 'flow',
) {
  // Old proof_text can predate icon markers even on post-migration pages.
  // Only Flow needs to re-read these archives. A trailing marker can extend
  // beyond the old proof length, so use the configured crawl bound.
  const max = mode === 'flow' ? getDnaLimits(db).maxSourceChars : 0;
  const columns = mode === 'flow'
    ? `${proofText}, CASE WHEN s.content_type IS NOT 'text/plain' THEN s.html_gz END AS legacy_html`
    : proofColumns;
  const rows = db
    .prepare(
      `SELECT id,kind,url,${columns},fetched_at,accepted_for_host FROM dna_sources s
       WHERE project_id=? AND lead_id=? AND superseded_at IS NULL AND kind='website'
       AND (http_status IS NULL OR http_status BETWEEN 200 AND 299)`,
    )
    .all(lead.project_id, lead.id) as {
    id: number;
    kind: string;
    url: string;
    text: string;
    legacy_html: Buffer | null;
    missingHtml?: boolean;
    fetched_at: string;
    accepted_for_host: string;
  }[];
  return new Map(
    rows.filter((row) => isCurrentOwnPage(row, lead.website)).map((row) => {
      if (mode !== 'flow') return [row.id, proofSource(row)] as const;
      const { legacy_html, ...page } = row;
      if (legacy_html && page.text) page.text = archivedEvidence(legacy_html).slice(0, max);
      return [row.id, { ...page, missingHtml: !legacy_html }] as const;
    }),
  );
}

const flat = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();

const namedEntities = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', ' '],
  ['rsquo', '’'], ['lsquo', '‘'], ['rdquo', '”'], ['ldquo', '“'], ['ndash', '–'],
  ['mdash', '—'], ['hellip', '…'],
]);
/**
 * Older readings kept HTML codes such as &#038; in the text a quote was taken from, where the page
 * now shows &. Only a quote is ever decoded, and only when it fails as written: page text is what a
 * visitor sees and stays as it is.
 */
export function decodeQuote(quote: string) {
  return quote.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] !== '#') return namedEntities.get(code.toLowerCase()) ?? whole;
    const hex = code[1] === 'x' || code[1] === 'X';
    const point = hex ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });
}


/**
 * Verifies that a quote appears (whitespace-normalised, case-insensitive) inside the exact text of
 * the cited stored source. Rejects trivial quotes under 4 characters.
 */
export function quoteMatchesSource(quote: string, sourceText: string): boolean {
  const wanted = flat(quote);
  return wanted.length >= 4 && flat(sourceText).includes(wanted);
}

export type OwnPage = ReturnType<typeof currentOwnPages> extends Map<number, infer P> ? P : never;

/**
 * Looks quotes up in the current pages of one company's own website, the cited page first. A page
 * read again has a new number, so the sentence decides. A quote that holds one of our marks was
 * taken from screened text, so it is compared with the page screened in the same way.
 * Reads every page of the company: for one company at a time, never for a list. Pass the pages, or
 * the finder itself, on to whatever else needs them in the same request.
 */
export function quoteFinder(db: DB, lead: Lead, own = currentOwnPages(db, lead)) {
  const pages = [...own.values()];
  let screened: Map<number, string> | undefined;
  const screenedText = (page: OwnPage) => {
    if (!screened) {
      const redact = contactRedactListForLead(db, lead.project_id, lead);
      const screen = providerScreen(providerPrivacy(db, lead));
      screened = new Map(pages.map((p) => [p.id, screen(scrubContactDetails(p.text, redact))]));
    }
    return screened.get(page.id)!;
  };
  const lookup = (quote: string, citedId?: number): OwnPage | undefined => {
    const marked = screenMark.test(quote);
    // A mark alone, or a few letters beside one, is no evidence.
    if (marked && flat(quote.replace(new RegExp(screenMark, 'gi'), ' ')).length < 4) return undefined;
    return [...pages]
      .sort((a, b) => Number(b.id === citedId) - Number(a.id === citedId))
      .find(
        (page) =>
          quoteMatchesSource(quote, page.text) ||
          (marked && quoteMatchesSource(quote, screenedText(page))),
      );
  };
  // A quote is tried as written first. Only when that fails is a copy with its HTML codes decoded
  // tried, under the same rules, so a mark written as codes is still a mark.
  return (quote: string, citedId?: number): OwnPage | undefined => {
    const found = lookup(quote, citedId);
    if (found) return found;
    const decoded = decodeQuote(quote);
    return decoded === quote ? undefined : lookup(decoded, citedId);
  };
}

export type FindQuote = ReturnType<typeof quoteFinder>;

/** The current page of the company's own website that holds this quote, if there is one. */
export const findQuote = (db: DB, lead: Lead, quote: string, citedId?: number) =>
  quoteFinder(db, lead)(quote, citedId);
