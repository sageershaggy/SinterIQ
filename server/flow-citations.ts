import tlds from 'tlds' with { type: 'json' };
import { internalStory, type FlowScript } from '../shared/flow-kit';
import {
  couldHideTime,
  maskedTimeClause,
  maskPhoneNeighbours,
  trailingHour,
  wholeAddress,
  wholeNumber,
} from './flow-numbers';
import { limiting, subjects } from './flow-restrictions';

const suffixes = new Set([...tlds, 'test', 'example', 'invalid', 'localhost']);
type Screen = (
  text: string,
  redact: (original: string, offset: number, normalized: string, phone: boolean) => string,
) => string;
export type HiddenLimit = (reason: 'restriction' | 'time') => void;

// Screen each complete source before extracting facts or building batches.
export function maskDetails(text: string, screen: Screen, onHiddenLimit?: HiddenLimit) {
  function redact(original: string, normalized = original, address = false) {
    if (onHiddenLimit) {
      if (limiting(original)) onHiddenLimit('restriction');
      if (couldHideTime(normalized, address)) onHiddenLimit('time');
    }
    // Retain the presence of digits in a masked link or private note
    // until the whole clause has been checked. Never expose the marker.
    if (/\p{Nd}/u.test(normalized))
      return !/\p{L}/u.test(normalized) || wholeNumber.test(normalized)
        ? '[phone]'
        : '[masked-number]';
    return '[redacted]';
  }
  const screened = screen(text, (original, _offset, normalized, phone) => {
    if (!phone) return redact(original, normalized, wholeAddress.test(normalized));
    if (trailingHour(normalized)) onHiddenLimit?.('time');
    if (limiting(original)) onHiddenLimit?.('restriction');
    return '[phone]';
  }).replaceAll('[hidden phone]', () => {
    onHiddenLimit?.('restriction');
    return '[phone]';
  });
  if (onHiddenLimit && maskedTimeClause(screened)) onHiddenLimit('time');
  const withoutLinks = screened.replace(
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
      return redact(match);
    },
  );
  // Keep line boundaries until the preceding context of every mask has
  // been checked. Names and addresses may span a folded line break.
  const masked = withoutLinks
    .replace(
      /\b(?:Dr\.|Mr\.|Mrs\.|Ms\.|Prof\.|contact|ask\sfor|therapist)\s(?:\p{Lu}[\p{L}'’-]+\s){1,2}\p{Lu}[\p{L}'’-]+|\b\p{Lu}\p{Ll}+\s\p{Lu}\p{Ll}+(?=\s(?:Head|Director)\sof)|(?<=Head\sof\s[\p{L}\s]{1,60},\s)\p{Lu}\p{Ll}+\s\p{Lu}\p{Ll}+/gu,
      (match) => redact(match),
    )
    .replace(
      /\b(?:Clinic\s\d+,\s)?(?:\p{Lu}[\p{L}'’-]+\s){1,3}(?:Street|Tower|Mall)\b|\b(?:(?:First|Second|Ground|\d+\w*)\sFloor|Suite\s\d+|Building\s\d+|P\.?O\.?\sBox\s\d+)\b/gu,
      (match) => redact(match, match, true),
    );
  if (onHiddenLimit && masked !== screened && maskedTimeClause(masked)) onHiddenLimit('time');
  const numbers = maskPhoneNeighbours(masked, (number) => {
    if (onHiddenLimit && couldHideTime(number)) onHiddenLimit('time');
  });
  // A telephone link or a previous extraction can leave only a phone mask.
  // Check the directory row after all number forms have been resolved.
  const final = numbers
    .split('\n')
    .map((row, i, rows) => {
      // A folded card can put "Name, Role" on a separate line. A bare
      // neighbouring mask alone could also be an unrelated year or count.
      if (!row.includes('[phone]')) {
        const next = rows[i + 1] ?? '';
        const extension = /^\(? *ext(?:n|ension)?\.? *:? *\[phone\]/i.test(next);
        const adjacent =
          /^\(? *(?:(?:tel|phone|mobile)\.? *:? *)?\[phone\]/i.test(next) ||
          /\[phone\]\)?$/.test(rows[i - 1] ?? '');
        if (!extension && !(adjacent && /[,|–—-] +\p{Lu}/u.test(row))) return row;
      }
      return row.replace(staffName, (name) =>
        directoryLabel.test(name) || serviceLabel.test(name) ? name : redact(name),
      );
    })
    .join('\n');
  if (onHiddenLimit && final !== masked && maskedTimeClause(final)) onHiddenLimit('time');
  return final
    .replaceAll('\n', ' ')
    .replace(/(\[phone\])(\p{Pd})(?=\d{1,2}(?::\d{2}| ?[ap]\.?m\b))/giu, '$1 $2 ')
    .replaceAll('[masked-number]', '[redacted]');
}

// Only initials can carry a period through a name. Otherwise "Monday. Call"
// or "PM. Reception" would consume the boundary of a deadline.
const staffName =
  /(?<![\p{L}\p{M}])\p{Lu}(?:\.|[\p{L}\p{M}'’-]*),? +(?:\p{Lu}(?:\.|[\p{L}\p{M}'’-]*) +){0,3}(?:de |da |del |van |von |al )?\p{Lu}[\p{L}\p{M}'’-]+/gu;
const directoryLabel =
  /^(?:Parts Sales|Customer Service|Front Desk|Guest Services?|Duty Manager|(?:Sales|Lumberyard) Manager|Tech(?:nical)? Support|After Hours|Call Cent(?:re|er)|Maxi Taxi|(?:Contact|Phone|Call|Ring|Dial|AM|PM) Reception|Police Secours(?: Pour)?|SAMU Aide|Pompiers En)$/i;
const serviceLabel =
  /^(?:(?:Phone|(?:Trade )?Licence|CR) No|WhatsApp TRN|Send HELP|(?:\p{L}+ )?Customer Care Number|Complain Number|(?:Balance|Plan Validity|Offers) Check Code|Check \p{L}+ Unlimited Packs|IVR \p{L}+|\p{L}+ UK)$/iu;

// Keep the exact layout already screened. A verified multi-sentence quote
// can carry exceptions beyond its first sentence.
export function screenPage(screenedPage: string, screenedQuotes: string[] = []) {
  const masked = screenedPage.trim();
  const flat = masked.toLowerCase();
  const spans = screenedQuotes.flatMap((quote) => {
    const wanted = quote.trim().toLowerCase();
    const start = flat.indexOf(wanted);
    return start < 0 ? [] : [{ start, end: start + wanted.length }];
  });
  const passages = [];
  let start = 0;
  for (const { index } of masked.matchAll(/(?<=[.!?]) /g)) {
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
