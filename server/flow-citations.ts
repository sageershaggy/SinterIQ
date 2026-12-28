import type { FlowScript } from '../shared/flow-kit';
import { subjects } from './flow-restrictions';

// Screen before splitting so a line break cannot separate parts of an address
// or number. Preserve dates and the surrounding text even when copy is barred.
function maskDetails(text: string, screen: (text: string) => string) {
  return screen(text)
    .replace(/(?:https?:\/\/|www\.)\S+|\b[\w-]+\.[a-z]{2,}\b\S*|[^\s@]{0,128}@\S*/giu, '[redacted]')
    .replace(/(?:\+\s*)?\p{Nd}(?:[\s.()/+·\p{Pd}]*\p{Nd}){6,}/gu, (number) =>
      /^\d{4}-\d\d-\d\d$/.test(number) ? number : '[redacted]',
    )
    .replace(
      /\b(?:Dr\.|Mr\.|Mrs\.|Ms\.|Prof\.|contact|ask for|therapist) (?:\p{Lu}[\p{L}'’-]+ ){1,2}\p{Lu}[\p{L}'’-]+|\b\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+(?= (?:Head|Director) of)|(?<=Head of [\p{L} ]{1,60}, )\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+/gu,
      '[redacted]',
    )
    .replace(
      /\b(?:Clinic \d+, )?(?:\p{Lu}[\p{L}'’-]+ ){1,3}(?:Street|Tower|Mall)\b|\b(?:(?:First|Second|Ground|\d+\w*) Floor|Suite \d+|Building \d+|P\.?O\.? Box \d+)\b/gu,
      '[redacted]',
    );
}

// A verified multi-sentence quote can carry exceptions beyond its first
// sentence. Do not cut it at an internal boundary, even across line breaks.
export function screenPage(text: string, screen: (text: string) => string, quotes: string[] = []) {
  const masked = maskDetails(text, screen)
    .trim()
    .replace(/\s+/g, (space) => (/[\r\n]/.test(space) ? '\n' : ' '));
  const flat = masked.replaceAll('\n', ' ').toLowerCase();
  const spans = quotes.flatMap((quote) => {
    const wanted = maskDetails(quote, screen).trim().replace(/\s+/g, ' ').toLowerCase();
    const start = flat.indexOf(wanted);
    return start < 0 ? [] : [{ start, end: start + wanted.length }];
  });
  const passages = [];
  let start = 0;
  for (const { index } of masked.matchAll(/(?<=[.!?]) |\n/g)) {
    if (spans.some((span) => span.start < index && index < span.end)) continue;
    passages.push(masked.slice(start, index));
    start = index + 1;
  }
  passages.push(masked.slice(start));
  return passages;
}

export function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.values(value).flatMap(strings);
}

const topics = (text: string) =>
  subjects(
    text
      .normalize('NFKC')
      .replace(/\b(mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?\b/gi, '$1'),
  );

// Only the finished invitation determines relevance. Keep adjacent context
// on the same page even when it omits the subject ("Except on Fridays.").
// The page ordinal is local to this review. Never expose URLs or database IDs.
export function checkerCitations(script: FlowScript, pages: string[][]) {
  const { demo, review, shots, story_type } = script;
  const request = [
    review?.basis,
    script.story,
    script.next,
    ...shots.s1.captions,
    ...shots.s3.captions,
    ...shots.s4.captions,
    ...strings(demo),
    story_type === 3 ? 'web form' : story_type === 4 ? 'app' : '',
  ].join(' ');
  const invited = new Set(topics(request));
  const citations: { page: number; quote: string }[] = [];
  let bytes = 2;
  for (const [index, sentences] of pages.entries()) {
    // Local generic drafts have no remaining invitation and are never dispatched.
    const matches = sentences.map(
      (s) => (review?.draftOnly && !review.basis) || topics(s).some((term) => invited.has(term)),
    );
    const included = (i: number) => matches[i - 1] || matches[i] || matches[i + 1];
    for (let i = 0; i < sentences.length; i++) {
      if (!included(i)) continue;
      const start = i;
      while (i + 1 < sentences.length && included(i + 1)) i++;
      const citation = { page: index + 1, quote: sentences.slice(start, i + 1).join(' ') };
      bytes += Buffer.byteLength(JSON.stringify(citation)) + Number(citations.length > 0);
      if (bytes > 4000) return null;
      citations.push(citation);
    }
  }
  return citations;
}
