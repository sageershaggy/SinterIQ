// All offsets refer to the decoded, layout-normalised field.
const run = /(?:\+ *)?(?:\((?=\d{2,4}\)))?\d(?:[^\p{L}\d]{0,3}\d)*/gu;
const digitsOnly = (value: string) => value.replace(/\D/g, '');

const register = /\b(?:(?:trade +)?licence|reg\.|cr|trn|vat)(?: +no\.?)?[ :#-]*$/i;
const amount = /^\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?$/;
const currencies = Intl.supportedValuesOf('currency').join('|');
const currencyBefore = new RegExp('(?:\\p{Sc}|\\b(?:' + currencies + ')) *$', 'u');
const currencyAfter = new RegExp('^ *(?:\\p{Sc}|(?:' + currencies + ')\\b|%)', 'u');

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthName =
  /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?[ -]+$/i;

function validDate(value: string, before: string) {
  const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const iso = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value);
  const named = /^(\d{1,2}),?[ -]+(\d{4})$/.exec(value);
  if (!numeric && !iso && !named) return false;
  const name = monthName.exec(before)?.[1].slice(0, 3).toLowerCase();
  const [day, month, year] = iso
    ? iso.slice(1).reverse().map(Number)
    : numeric
      ? numeric.slice(1).map(Number)
      : [Number(named![1]), months.indexOf(name ?? '') + 1, Number(named![2])];
  if (!year || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

// Find each clear clock or range before scanning the gaps for numbers.
// A comma, a count or another range must not change its interpretation.
const clock = /(?:[01]?\d|2[0-3]):[0-5]\d/.source;
const twelve = /(?:0?[1-9]|1[0-2])(?::?[0-5]\d)?/.source;
const suffix = / ?[ap]\.?m\b/.source;
const dash = / ?\p{Pd} ?/u.source;
const meridiem = String.raw`(?:${twelve}(?:${suffix}\.?)?${dash})?${twelve}${suffix}`;
const explicit = `${meridiem}|${clock}(?:${dash}${clock})?`;
const dates = /\d{4}-\d\d-\d\d|\d{1,2}\/\d{1,2}\/\d{4}|\d{1,2},?[ -]\d{4}/.source;
// Refuse fragments of malformed ranges. A full stop can separate a
// complete date or clock from the next headline's count.
const tokens = new RegExp(
  String.raw`(?<!\d|\d[:./\p{Pd}])(?:(${explicit})|${dates})(?!\d|[/:\p{Pd}]\d)`,
  'giu',
);

// A private URL, note or number may obscure a time even if other digits
// precede or follow it. Check complete digit groups, not slices of long IDs.
const twoTimes = /^(?:[01]?\d|2[0-3])[0-5]\d(?:[01]?\d|2[0-3])[0-5]\d$/;
const compact = /^(?:[01]\d|2[0-3])[0-5]\d$/;
const shortPair = /^(?:[1-9]|[01]\d|2[0-3])[0-5]\d(?:[1-9]|[01]\d|2[0-3])[0-5]\d$/;
const visibleTime = new RegExp(String.raw`(?<!\d)(?:${explicit})(?!\d)`, 'iu');
export function couldHideTime(value: string) {
  if (visibleTime.test(value)) return true;
  for (const match of value.matchAll(run)) {
    if (twoTimes.test(digitsOnly(match[0]))) return true;
    const groups = match[0].match(/\d+/g)!;
    for (let i = 0; i < groups.length; i++) {
      if (compact.test(groups[i])) return true;
      // A count may adjoin a pair such as 800-900 or 08.00-17.00.
      // Inside a longer run, 050 in a phone is not a standalone hour.
      let digits = '';
      for (let j = i; j < groups.length && digits.length < 8; j++) {
        digits += groups[j];
        if (shortPair.test(digits)) return true;
      }
    }
  }
  return false;
}

export function inboxPhoneDigits(text: string, phones: Set<string>) {
  for (const match of text.matchAll(run)) {
    const digits = digitsOnly(match[0]);
    if (digits.length >= 5) phones.add(digits);
  }
}

// Saved digits take precedence over all shape exceptions. The general
// scanner's gap bound must never split a known phone. Stay within one field
// and never bridge words. Match even beside another number or a count.
function* savedSpans(text: string, known: ReadonlySet<string>) {
  if (!known.size) return;
  const lengths = new Set(Array.from(known, (phone) => phone.length));
  for (const match of text.matchAll(/\d(?:[^\p{L}\d]*\d)*/gu)) {
    const digits = digitsOnly(match[0]);
    if (known.has(digits)) {
      yield [match.index, match.index + match[0].length] as const;
      continue;
    }
    if (digits.length === match[0].length) continue;
    // Map offsets in the digit string back to the start and end of groups.
    const starts = new Map<number, number>();
    let end = 0;
    for (const group of match[0].matchAll(/\d+/g)) {
      starts.set(end, match.index + group.index);
      end += group[0].length;
      for (const length of lengths) {
        const at = starts.get(end - length);
        if (at !== undefined && known.has(digits.slice(end - length, end)))
          yield [at, match.index + group.index + group[0].length] as const;
      }
    }
  }
}

export function* flowPhoneSpans(text: string, known: ReadonlySet<string>) {
  yield* savedSpans(text, known);

  function* scan(start: number, stop: number) {
    for (const match of text.slice(start, stop).matchAll(run)) {
      const at = start + match.index;
      const number = match[0];
      const end = at + number.length;
      const digits = digitsOnly(number);
      if (!known.has(digits)) {
        if (digits.length < 5) continue;
        const before = text.slice(Math.max(0, at - 40), at);
        const after = text.slice(end, end + 20);
        if (
          (/^\d+$/.test(number) && register.test(before)) ||
          (amount.test(number) && (currencyBefore.test(before) || currencyAfter.test(after)))
        )
          continue;
      }
      yield [at, end] as const;
    }
  }

  let cursor = 0;
  for (const token of text.matchAll(tokens)) {
    const at = token.index;
    if (!token[1] && !validDate(token[0], text.slice(Math.max(0, at - 20), at))) continue;
    yield* scan(cursor, at);
    cursor = at + token[0].length;
  }
  yield* scan(cursor, text.length);
}
