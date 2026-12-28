// Work on decoded, digit-normalised text. Each gap is bounded independently,
// including punctuation and symbols outside the basic multilingual plane.
const run = /(?:\+[ \t]*)?(?:\((?=\d{2,4}\)))?\d(?:[^\p{L}\d\r\n\u2028\u2029]{0,3}\d)*/gu;
const digitsOnly = (value: string) => value.replace(/\D/g, '');

const register = /\b(?:(?:trade\s+)?licence|reg\.|cr|trn|vat)(?:[ \t]+no\.?)?[ \t:#-]*$/i;
const amount = /^\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?$/;
const currencies = Intl.supportedValuesOf('currency').join('|');
const currencyBefore = new RegExp('(?:\\p{Sc}|\\b(?:' + currencies + '))[ \\t]*$', 'u');
const currencyAfter = new RegExp('^[ \\t]*(?:\\p{Sc}|(?:' + currencies + ')\\b|%)', 'u');
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthName =
  /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?[ \t-]+$/i;

function date(value: string, before: string) {
  const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const named = /^(\d{1,2}),?[ \t-]+(\d{4})$/.exec(value);
  if (!numeric && !named) return false;
  const name = monthName.exec(before)?.[1].slice(0, 3).toLowerCase();
  const [day, month, year] = numeric
    ? numeric.slice(1).map(Number)
    : [Number(named![1]), months.indexOf(name ?? '') + 1, Number(named![2])];
  if (!year || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

const clock = /^(?:[01]?\d|2[0-3]):[0-5]\d$/;
const meridiem = /^[ \t]*[ap]\.?m\b/i;
function time(value: string, after: string) {
  const parts = value.split(/[ \t]*\p{Pd}[ \t]*/u);
  if (parts.length > 2) return false;
  if (meridiem.test(after))
    return parts.every((part) => /^(?:0?[1-9]|1[0-2])(?::?[0-5]\d)?$/.test(part));
  return parts.every((part) => clock.test(part));
}

// A redaction can contain a whole URL or private note. Check each run in it,
// including compact HMM + HHMM and HHMM + HMM, regardless of punctuation.
const twoTimes = /^(?:[01]?\d|2[0-3])[0-5]\d(?:[01]?\d|2[0-3])[0-5]\d$/;
export function couldHideTime(value: string) {
  for (const match of value.matchAll(run)) {
    const number = match[0];
    if (twoTimes.test(digitsOnly(number)) || time(number, value.slice(match.index + number.length)))
      return true;
  }
  return false;
}

export function inboxPhoneDigits(text: string, phones: Set<string>) {
  for (const match of text.matchAll(run)) {
    const digits = digitsOnly(match[0]);
    if (digits.length >= 5) phones.add(digits);
  }
}

export function* flowPhoneSpans(text: string, known: ReadonlySet<string>) {
  for (const match of text.matchAll(run)) {
    const at = match.index;
    const number = match[0];
    const end = at + number.length;
    const digits = digitsOnly(number);
    if (!known.has(digits)) {
      // This also leaves lone years and short references such as F24 alone.
      if (digits.length < 5) continue;
      const before = text.slice(Math.max(0, at - 40), at);
      const after = text.slice(end, end + 20);
      if (
        time(number, after) ||
        date(number, before) ||
        (/^\d+$/.test(number) && register.test(before)) ||
        (amount.test(number) && (currencyBefore.test(before) || currencyAfter.test(after)))
      )
        continue;
      // A complete parenthesised clock can follow a phone without a word
      // boundary. Never detach part of a saved number or a bare compact range.
      const tail = /[ \t]*\(([\d: \t\p{Pd}]+)$/u.exec(number);
      if (
        tail &&
        digitsOnly(number.slice(0, tail.index)).length >= 5 &&
        time(tail[1], after) &&
        !known.has(digitsOnly(tail[1]))
      ) {
        yield [at, at + tail.index] as const;
        continue;
      }
    }
    yield [at, end] as const;
  }
}
