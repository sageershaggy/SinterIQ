import tlds from 'tlds' with { type: 'json' };
import { internalStory, type FlowScript } from '../shared/flow-kit';
import { limiting, subjects } from './flow-restrictions';

const suffixes = new Set([...tlds, 'test', 'example', 'invalid', 'localhost']);
type Screen = (
  text: string,
  redact: (original: string, offset: number, normalized: string) => string,
) => string;
export type HiddenLimit = (reason: 'restriction' | 'time') => void;

const limitWord = /^(?:only|until|before|after|between|from|to|accepted|closed|no|not|except|by)$/i;

function couldHideTime(value: string) {
  // A partial or malformed range can still contain the only usable cutoff.
  // Include clocks inside links and compact ranges missing their separator.
  return (
    /(?:^|\D)(?:(?:[01]?\d|2[0-3])[:. ]|[01]\d|2[0-3])[0-5]\d(?!\d)/.test(value) ||
    /^\d[0-5]\d[\s\p{Pd}]+\d[0-5]\d$/u.test(value) ||
    /\b(?:[01]\d|2[0-3])[0-5]\d(?:[01]\d|2[0-3])[0-5]\d\b/.test(value) ||
    /\b\d{1,2}\s*[ap]m\b/i.test(value)
  );
}

// Replacements arrive in order within each pass. Walk the words only once,
// even on pages with long directories of numbers.
function limitLookup() {
  let previous: string | undefined;
  let words: RegExpMatchArray[] = [];
  let cursor = 0;
  return (source: string, start: number, end: number) => {
    if (previous !== source) {
      previous = source;
      words = [...source.matchAll(/[\p{L}\p{N}]+/gu)];
      cursor = 0;
    }
    while (cursor < words.length && words[cursor].index! < start) cursor++;
    const left = Math.max(0, cursor - 8);
    while (cursor < words.length && words[cursor].index! < end) cursor++;
    return words.slice(left, cursor + 8).some(([word]) => limitWord.test(word));
  };
}

// Screen before splitting so a line break cannot separate parts of an address
// or number. Preserve dates and the surrounding text even when copy is barred.
export function maskDetails(text: string, screen: Screen, onHiddenLimit?: HiddenLimit) {
  const nearLimit = limitLookup();
  function redact(original: string, offset: number, source: string, normalized = original) {
    if (onHiddenLimit) {
      if (limiting(original)) onHiddenLimit('restriction');
      if (couldHideTime(normalized) && nearLimit(source, offset, offset + original.length))
        onHiddenLimit('time');
    }
    return /^[+\s()./·\p{Pd}\d]+$/u.test(normalized) ? '[phone]' : '[redacted]';
  }
  const screened = screen(text, (original, offset, normalized) =>
    redact(original, offset, text, normalized),
  );
  return screened
    .replace(
      /(?:https?:\/\/|www\.)\S+|[^\s@]{0,128}@\S*|\b([\w-]+(?:\.[\w-]+)*)\.([a-z]{2,})\b((?:[/?#]|:\d)\S*)?/giu,
      (match, host, suffix, path, offset) => {
        // .new and .no can also start sentences after a joined heading.
        // An explicit link cue, path or compound host still wins.
        if (
          suffix &&
          !path &&
          !host.includes('.') &&
          (!suffixes.has(suffix.toLowerCase()) ||
            (/^(New|No)$/.test(suffix) &&
              /^\p{Lu}/u.test(host) &&
              /^\s+(?!for\b)\p{L}/iu.test(screened.slice(offset + match.length)) &&
              /(?:^|[.!?\n])\s*$/.test(screened.slice(0, offset))))
        )
          return match;
        return redact(match, offset, screened);
      },
    )
    .replace(
      /\b(?:Dr\.|Mr\.|Mrs\.|Ms\.|Prof\.|contact|ask for|therapist) (?:\p{Lu}[\p{L}'’-]+ ){1,2}\p{Lu}[\p{L}'’-]+|\b\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+(?= (?:Head|Director) of)|(?<=Head of [\p{L} ]{1,60}, )\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+/gu,
      (match, offset, source) => redact(match, offset, source),
    )
    .replace(
      /\b(?:Clinic \d+, )?(?:\p{Lu}[\p{L}'’-]+ ){1,3}(?:Street|Tower|Mall)\b|\b(?:(?:First|Second|Ground|\d+\w*) Floor|Suite \d+|Building \d+|P\.?O\.? Box \d+)\b/gu,
      (match, offset, source) => redact(match, offset, source),
    );
}

// A verified multi-sentence quote can carry exceptions beyond its first
// sentence. Do not cut it at an internal boundary, even across line breaks.
export function screenPage(
  text: string,
  screen: Screen,
  quotes: string[] = [],
  onHiddenLimit?: HiddenLimit,
) {
  const masked = maskDetails(text, screen, onHiddenLimit)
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

// The task drives ordering only. A page with no shared words can still
// withdraw the invitation. Every unchecked page therefore blocks release.
function siteInvitation({ story_type, story, review, demo, shots, next }: FlowScript) {
  const channel = {
    1: demo.channel,
    2: 'Internal workflow',
    3: 'Website form',
    4: 'App',
    5: 'Search to website form',
    6: 'Post to direct message',
    7: 'Internal administration',
    8: 'Project board',
  }[story_type];
  return {
    task: review?.basis,
    channel,
    audience: internalStory(story_type) ? 'Owner and staff' : 'Prospective customer',
    story,
    opening: shots.s1.captions,
    day: demo.day,
    time: review?.submissionTime ?? demo.chat[0]?.time,
    staffReview: [demo.nextDay, demo.nextTime].filter(Boolean).join(' '),
    request: demo.screen ?? demo.chat,
    details: demo.rows,
    next,
  };
}

type Passage = { page: number; text: string };
const batchBytes = 9600;
const maxBatches = 6;

// Two adjacent units must fit together, even on punctuation-free pages.
// Split exceptionally long runs at words where possible, never inside a code point.
function* units(sentence: string) {
  const limit = batchBytes / 2 - 200; // Allow for two page numbers and JSON framing.
  if (Buffer.byteLength(JSON.stringify(sentence)) <= limit) {
    yield { text: sentence, separator: ' ' };
    return;
  }
  let start = 0;
  let end = 0;
  let space = 0;
  let bytes = 0;
  let separator = ' ';
  for (const char of sentence) {
    const size = Buffer.byteLength(JSON.stringify(char)) - 2;
    if (bytes + size > limit) {
      const cut = space > (start + end) / 2 ? space : end;
      yield { text: sentence.slice(start, cut), separator };
      separator = cut === space ? ' ' : '';
      start = cut === space ? cut + 1 : cut;
      bytes = Buffer.byteLength(JSON.stringify(sentence.slice(start, end))) - 2;
    }
    if (char === ' ') space = end;
    bytes += size;
    end += char.length;
  }
  if (end > start) yield { text: sentence.slice(start), separator };
}

export function siteBatches(script: FlowScript, pages: string[][]) {
  const invitation = siteInvitation(script);
  const priority = new Set(topics([invitation.task, invitation.channel].join(' ')));
  const terms = new Set(topics(strings(invitation).join(' ')));
  const ranked = pages.map((sentences, index) => {
    const words = new Set(topics(sentences.join(' ')));
    const score = [...terms].reduce(
      (score, term) => score + (words.has(term) ? (priority.has(term) ? 4 : 1) : 0),
      0,
    );
    return { page: index + 1, sentences, score };
  });
  ranked.sort((a, b) => b.score - a.score);
  const batches: Passage[][] = [];
  let batch: Passage[] = [];
  let bytes = 2;
  let previous: Passage | undefined;
  function append({ page, text }: Passage, separator = ' ') {
    const last = batch.at(-1);
    if (last?.page === page) {
      last.text += separator + text;
      bytes += Buffer.byteLength(JSON.stringify(text)) - 2 + separator.length;
    } else {
      const passage = { page, text };
      bytes += Buffer.byteLength(JSON.stringify(passage)) + Number(batch.length > 0);
      batch.push(passage);
    }
  }
  for (const { page, sentences } of ranked) {
    for (const sentence of sentences) {
      for (const { text, separator } of units(sentence)) {
        if (!text) continue;
        const current = { page, text };
        if (bytes + Buffer.byteLength(JSON.stringify(current)) + 1 > batchBytes) {
          batches.push(batch);
          if (batches.length === maxBatches) return { invitation, batches, overflow: true };
          batch = [];
          bytes = 2;
          if (previous) append(previous);
        }
        append(current, separator);
        previous = current;
      }
    }
  }
  if (batch.length) batches.push(batch);
  return { invitation, batches, overflow: false };
}
