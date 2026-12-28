// Decide about complete runs on the decoded source. Never exempt a price,
// year or clock embedded in a longer number.
const run = /(?:\+\s*)?(?:\((?=\d{2,4}\)))?\d(?:(?:[\s()./+·\p{Pd}]*|:|,(?=\d{3}\b))\d)*/gu;
const phoneCue =
  /\b(?:(?:calls?|ring|dial|phone|telephone|tel|ph|mobile|mob|cell|fax|whats[\s-]?app|hotline|helpline|landline|sms|text|contact|toll[\s-]?free)(?=\b|\d)|[tmp]\s*:)/iu;
const hoursWord =
  /\b(?:opens?|opening|hours?|timings?|daily|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/i;
const clock = '(?:[01]?\\d|2[0-3])(?:[:.]?[0-5]\\d)?';
const clockRange = new RegExp('^' + clock + '(?:\\s*\\p{Pd}\\s*' + clock + ')?$', 'u');
const hourSuffix = /^\s*(?:[ap]\.?m|h|hrs?|hours?)\b/i;
const fromTime = new RegExp('\\bfrom\\s+' + clock + '\\s+to\\s*$', 'i');
const toTime = new RegExp('^\\s+to\\s+' + clock + '\\b', 'i');
const register =
  /\b(?:(?:trade\s+)?licen[cs]e|reg(?:istration)?|cr|trn|vat)[.:\s#-]*(?:no\.?|number)?[\s:#-]*$/i;
const amount = /^\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?$/;
const currency =
  '(?:\\p{Sc}|(?:' + Intl.supportedValuesOf('currency').join('|') + '|[Rr]s\\.?|[Dd]hs?))';
const currencyBefore = new RegExp('(?<!\\p{L})' + currency + '\\s*$', 'u');
const currencyAfter = new RegExp('^\\s*(?:' + currency + '(?!\\p{L})|%|per\\s*cent\\b)', 'u');
const monthName =
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?[\s-]+$/i;

function date(value: string, before: string) {
  const named = /^(\d{1,2})[\s-]+(?:19|20)\d\d$/.exec(value);
  if (named && monthName.test(before)) return +named[1] >= 1 && +named[1] <= 31;
  const parts = /^(\d{1,2}|(?:19|20)\d\d)([./-])(\d{1,2})\2(\d{1,2}|(?:19|20)\d\d)$/.exec(value);
  if (!parts) return false;
  const [, a, , b, c] = parts;
  const ymd = a.length === 4;
  if (ymd ? c.length > 2 : c.length < 2) return false;
  const year = ymd ? +a : c.length === 2 ? 2000 + +c : +c;
  const valid = (day: number, month: number) =>
    month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
  return ymd ? valid(+c, +b) : valid(+a, +b) || valid(+b, +a);
}

// Keep abbreviations such as "Tel. No." inside the clause. Walk forward
// once even on pages containing long directories.
function clauseLookup(text: string) {
  const breaks = text.matchAll(/[,;|!?\r\n]|(?<!\b(?:tel|ph|mob|no|reg|lic|rs))\.(?=\s|$)/gi);
  const cues = (clause: string) => ({
    phone: phoneCue.test(clause),
    hours: hoursWord.test(clause),
  });
  let end = breaks.next().value?.index ?? text.length;
  let clause = cues(text.slice(0, end));
  return (index: number) => {
    while (index > end) {
      const start = end + 1;
      end = breaks.next().value?.index ?? text.length;
      clause = cues(text.slice(start, end));
    }
    return clause;
  };
}

export function inboxPhoneDigits(text: string, phones: Set<string>) {
  const add = (value: string) => {
    const digits = value.replace(/\D/g, '');
    if (digits.length >= 5) phones.add(digits);
  };
  for (const match of text.matchAll(run)) {
    add(match[0]);
    for (const { number } of entries(text, match[0], match.index)) add(number);
  }
}

// A full number may adjoin a separate sentence or parenthesised hours.
// A country prefix alone must never be detached from its number.
function* entries(text: string, value: string, index: number, known?: ReadonlySet<string>) {
  if (known?.has(value.replace(/\D/g, ''))) {
    yield { at: index, number: value, adjoining: false };
    return;
  }
  let start = 0;
  let adjoining = false;
  // In flattened pages a dated heading may immediately precede a count,
  // e.g. "September 24, 2025 6 Insights ...".
  const year = /^(?:19|20)\d\d\s+/.exec(value);
  if (
    year &&
    monthName.test(text.slice(Math.max(0, index - 24), index).replace(/\d{1,2},\s*$/, ''))
  ) {
    yield { at: index, number: value.slice(0, 4), adjoining };
    start = year[0].length;
  }
  for (const gap of value.matchAll(/\.\s+|\s+\(?/g)) {
    if (gap.index <= start) continue;
    const tail = value.slice(gap.index + gap[0].length);
    if (gap[0].startsWith('.')) {
      if (!/^(?:\D*\d){5}/.test(tail)) continue;
    } else {
      if (!clockRange.test(tail)) continue;
      const explicit = tail.includes(':') || hourSuffix.test(text.slice(index + value.length));
      if (!explicit && !(gap[0].endsWith('(') && /\p{Pd}/u.test(tail))) continue;
    }
    const prior = value.slice(start, gap.index);
    if (!/^(?:\D*\d){5}/.test(prior) && !(/^(19|20)\d\d$/.test(prior) && date(tail, ''))) continue;
    yield { at: index + start, number: prior, adjoining };
    start = gap.index + gap[0].length;
    adjoining = !gap[0].startsWith('.');
  }
  yield { at: index + start, number: value.slice(start), adjoining };
}

function nonPhone(
  number: string,
  before: string,
  after: string,
  { hours, labelled, adjoining }: { hours: boolean; labelled: boolean; adjoining: boolean },
) {
  if (number.startsWith('+')) return false;
  if (number === '24/7') return true;
  const digits = number.replace(/\D/g, '').length;
  if (clockRange.test(number)) {
    if (number.includes(':')) return true;
    if (
      !/\p{Pd}/u.test(number) &&
      (fromTime.test(before) || (/\bfrom\s*$/i.test(before) && toTime.test(after)))
    )
      return true;
    if ((!labelled || adjoining) && (hours || hourSuffix.test(after))) return true;
    if (adjoining && digits < 5) return true;
  }
  if (labelled) return digits < 3;
  // A comma ends a run. We read grouped amounts together only to compare
  // against known phones first (including e.g. 12,345 for saved 12345).
  if (digits < 5 || /^\d{1,3}(?:,\d{3})+$/.test(number)) return true;
  return (
    date(number, before) ||
    (/^\d+$/.test(number) && register.test(before)) ||
    (amount.test(number) && (currencyBefore.test(before) || currencyAfter.test(after)))
  );
}

export function* flowPhoneSpans(text: string, known: ReadonlySet<string>) {
  const clauseAt = clauseLookup(text);
  let labelledEnd = -1;
  for (const match of text.matchAll(run)) {
    for (const { at, number, adjoining } of entries(text, match[0], match.index, known)) {
      const digits = number.replace(/\D/g, '');
      const end = at + number.length;
      if (end <= labelledEnd) continue;
      const before = text.slice(Math.max(0, at - 80), at);
      const after = text.slice(end, end + 40);
      const clause = clauseAt(at);
      const alternative =
        labelledEnd >= 0 &&
        /^(?:\)\s*)?(?:[,;|]\s*)?(?:or|and|&)?\s*\(?$/i.test(text.slice(labelledEnd, at).trim());
      const context = { hours: clause.hours, labelled: clause.phone || alternative, adjoining };
      if (!known.has(digits) && nonPhone(number, before, after, context)) continue;
      const extension = /^\s*[,;]?\s*\(?\s*(?:ext(?:ension)?\.?|x)\s*[:.#=]?\s*\d{1,6}\b\)?/i.exec(
        after,
      );
      labelledEnd = end + (extension?.[0].length ?? 0);
      yield [at, labelledEnd] as const;
    }
  }
}
