import type { DB } from './database';
import { websiteKey } from './database';
import { quoteMatchesSource } from './dna';

const perPage = 3;
const most = 12;
/** Pages about one item, about people or other companies, or about nothing a video could use. */
const skipPage =
  /\/(?:products?|item|cart|checkout|log-?in|account|privacy|terms|cookies?|blog|news|recipes?|careers?|jobs?|tag|category|people|(?:our-)?(?:team|staff|leadership|management)|imprint|impressum|legal(?:-notice)?|disclaimer|press(?:-releases?)?|media|(?:success|customer|client)-stor(?:y|ies)|case-stud(?:y|ies)|testimonials?|reviews?|(?:our-)?(?:partners?|clients?)(?:-clients)?)(?:[/?#.]|$)/i;
/** Pages that often describe a part of the business with customers of its own. */
const firstPage = /service|wholesale|trade|business|b2b|corporate|solution|booking|order|deliver|rental/i;
/** No longer true, or someone else's words. */
const notNow = /\b(?:no longer|used to|formerly|discontinued|closed (?:down|permanently)|until (?:19|20)\d\d)\b|[\u201c\u201d"]/i;
const negative = /\b(?:no|not|never|none|cannot|stopped|unable|without|except|formerly)\b|n['\u2019]t\b/i;
/** Words in a row that make a run of text the same menu, footer or notice on two pages. */
const run = 6;

const wordsOf = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);
const runsOf = (words: string[]) =>
  words.slice(0, Math.max(0, words.length - run + 1)).map((_, i) => words.slice(i, i + run).join(' '));

const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
/** Mostly words with a capital, such as "Home Shop Offers Contact". */
const isMenu = (words: string[]) => words.filter((word) => !/^\p{Ll}/u.test(word)).length >= words.length * 0.7;
/**
 * The sentences of each page. A menu in front of one is taken off. Any other sentence that shares a run of words
 * with another page is left out whole, never cut: the shared words may be "We no longer deliver".
 */
function ownSentences(texts: string[]) {
  const pagesWith = new Map<string, number>();
  for (const text of texts) for (const key of new Set(runsOf(wordsOf(text)))) pagesWith.set(key, (pagesWith.get(key) ?? 0) + 1);
  return texts.map((text) =>
    [...segmenter.segment(text)]
      .map(({ segment }) => {
        const words = segment.trim().split(/\s+/);
        const last = runsOf(wordsOf(segment)).map((key) => pagesWith.get(key)! > 1).lastIndexOf(true);
        if (last < 0) return segment.trim();
        const menu = words.slice(0, last + run);
        // Cutting "We no longer offer" off would turn the sentence round.
        return isMenu(menu) && !negative.test(menu.join(' ')) ? segment.trim().split(/(?<=\s)(?=\S)/).slice(menu.length).join('') : '';
      })
      .filter((sentence) => sentence && sentence.length <= 320),
  );
}

/**
 * Sentences from the company's own pages, such as a wholesale or booking page, that its Company DNA answers
 * did not quote. A video about one part of the business needs them. Word for word, without contact details.
 */
export function pageFacts(
  db: DB,
  lead: { id: number; project_id: number; website: string | null },
  screen: (text: string) => string,
  known: string[],
) {
  const key = lead.website ? websiteKey(lead.website) : '';
  if (!key) return [];
  const pages = (
    db
      .prepare(
        `SELECT text,url FROM dna_sources WHERE project_id=? AND lead_id=? AND kind='website' AND superseded_at IS NULL
          ORDER BY id LIMIT 20`,
      )
      .all(lead.project_id, lead.id) as { text: string; url: string }[]
  ).filter((page) => /^https?:\/\//i.test(page.url) && websiteKey(page.url) === key);
  const own = ownSentences(pages.map((page) => page.text.slice(0, 60_000)));
  const seen = known.map((quote) => quote.toLowerCase());
  const facts: { id: string; quote: string; url: string }[] = [];
  const path = (url: string) => new URL(url).pathname;
  pages
    .map((page, i) => ({ ...page, sentences: own[i] }))
    .filter((page) => !skipPage.test(path(page.url)))
    .sort((a, b) => Number(firstPage.test(path(b.url))) - Number(firstPage.test(path(a.url))))
    .forEach((page) => {
      const url = screen(page.url.split(/[?#]/)[0]);
      if (url.includes('[redacted]') || url.includes('@')) return;
      let taken = 0;
      for (const quote of page.sentences) {
        if (facts.length >= most || taken >= perPage) return;
        if (quote.length < 50 || !/^\p{Lu}.*[.!?]$/su.test(quote) || quote.split(/\s+/).length < 8) continue;
        if (/@|\[email|https?:|www\.|&#?\w+;|\p{Sc}|\b(?:AED|USD|EUR|GBP|SAR|QAR|INR)\b|\d(?:[\s().+-]*\d){6}/iu.test(quote)) continue;
        if (notNow.test(quote) || screen(quote) !== quote) continue;
        const plain = quote.toLowerCase();
        if (seen.some((one) => one.includes(plain) || plain.includes(one)) || !quoteMatchesSource(quote, page.text)) continue;
        seen.push(plain);
        facts.push({ id: 'P' + (facts.length + 1), quote, url });
        taken++;
      }
    });
  return facts;
}
