// All offsets refer to the decoded, layout-normalised field.
// Between digit groups only consecutive letters or the start of a new
// sentence break a run. The final digit also bounds the gap at end of text.
// Keep parentheses around a group like "800. (5555)" inside the mask.
const run =
  /(?:\+ *)?(?:\((?=\d+\)))?\d(?:(?:(?!\p{L}\p{L}|\p{Terminal_Punctuation}\s+\p{L})\D)*\d)*(?:(?<=\(\d+)\))?/gu;
export const wholeNumber = new RegExp('^' + run.source + '$', 'u');
const digitsOnly = (value: string) => value.replace(/\D/g, '');

const register = /\b(?:(?:trade +)?licence|reg\.|cr|trn|vat)(?: +no\.?)?[ :#-]*$/i;
const amount = /^\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?$/;
const currencies = Intl.supportedValuesOf('currency').join('|');
const currencyBefore = new RegExp('(?:\\p{Sc}|\\b(?:' + currencies + ')) *$', 'u');
const currencyAfter = new RegExp('^ *(?:\\p{Sc}|(?:' + currencies + ')\\b|%)', 'u');

// Keep a recognised address in one mask, including its unit number.
const numberedAddress =
  /\b(?:Clinic\s\d+,\s(?:\p{Lu}[\p{L}'’-]+\s){1,3}(?:Street|Tower|Mall)|Suite\s\d+|Building\s\d+|P\.?O\.?\sBox\s\d+)\b/gu;
export const wholeAddress = new RegExp('^' + numberedAddress.source + '$', 'u');

// A count needs its own word in the same block. A space here is deliberate:
// tabs separate blocks and cells, newlines separate rows and list items.
// Prefer positive evidence of a quantity (plural nouns, irregular plurals
// and units of measure). An arbitrary next word can be a network name.
const countWord =
  /^(?:\p{L}{2,}s|people|children|men|women|staff|personnel|feet|sq|ft|ac|ha|km|cm|mm|m|kg|mg|g|lb|ml|l|kw|mw|kwh|mb|gb|tb|million|billion|thousand|percent)$/iu;
const nonCountWord =
  /^(?:this|thus|was|has|its|his|ours|yours|theirs|across|unless|plus|yes|always|business)$/i;
const compactHour = /(?:[01]\d|2[0-3])[0-5]\d|2400/.source;
const hoursLabel = /\bhours?:? $/i;
const hoursStart = new RegExp(String.raw`^(?:${compactHour}) to (?:${compactHour})\b`, 'i');
const hoursEnd = new RegExp(
  String.raw`\b(?:from|hours?:?) (?:${compactHour}) to (?:${compactHour})$`,
  'i',
);

function counted(number: string, after: string) {
  if (!/^[1-9]\d{0,3}$/.test(number)) return false;
  const word = /^ (\p{L}+)/u.exec(after)?.[1];
  if (!word || nonCountWord.test(word)) return false;
  return /^(?:hrs?|hours?)$/i.test(word) || countWord.test(word);
}

// Require a cue tied to this year, not an unrelated date elsewhere in the text.
const yearCue = /(?:\b(?:since|est\.|established|founded|in|copyright)[: ]+|© *)$/i;
const rangeStart = /^ to (?:19|20)\d\d\b/i;
const rangeEnd = /\bfrom (?:19|20)\d\d to $/i;

function protectedShortNumber(number: string, before: string, after: string, datedYear?: string) {
  if (/\p{L}$|\bINV-$/u.test(before) || /^\p{L}/u.test(after)) return true;
  if (
    /^(?:19|20)\d\d$/.test(number) &&
    (number === datedYear ||
      yearCue.test(before) ||
      monthName.test(before) ||
      (/\bfrom $/i.test(before) && rangeStart.test(after)) ||
      rangeEnd.test(before))
  )
    return true;
  if (compactClock.test(number) && (hoursLabel.test(before) || /^ (?:hrs?|hours?)\b/i.test(after)))
    return true;
  if (/\bfrom $/i.test(before) && hoursStart.test(number + after.slice(0, 9))) return true;
  return hoursEnd.test(before + number);
}

// A directory label can put digits on either side of the brand. Stop at
// the next word, and leave an explicit opening time outside the label.
const prefix = /(?:8000?|600|9200|1300|1800)/.source;
const join = /(?: ?\p{Pd})? ?/u.source;
const group = /(?:\(\d+\)|\d+)/.source;
const brandWord = String.raw`(?!(?<= )(?:AM|PM|HRS?|HOURS?|AND|OR|FOR|ONLY|TO|ON|AT|FROM|IN|IS|WITH|VIA|BY|THEN|IF|WHEN|WHILE|${currencies})\b)([A-Z]{2,8})`;
const notClock = /(?!\(?\d{1,2}(?::| ?[ap]\.?m\b| o['’]clock\b))/.source;
// Australian listings often repeat the whole number after the name.
// Leave those digits together for the numeric scan ("13 MAXI 13 6294").
const brand = new RegExp(
  String.raw`(?<![\p{L}\d]|\d:)(?:tel:)?(?:\+\d{3}${join})?(?:13${join}${brandWord}|` +
    String.raw`${prefix}${join}(?:${group}${join})?${brandWord}(?:${join}${notClock}${group})?)(?![\p{L}\d])`,
  'giu',
);
const wholeBrand = new RegExp('^' + brand.source + '$', 'iu');
const serviceDigits = new RegExp(`^${prefix}${join}${group}$`, 'u');

// Match at the start of a word, including inflections such as dialling
// and complaints. The same stems identify a directly addressed code.
const contact =
  /\b(?:(?:call|dial|ring|phon|tel|text|sms|whatsapp|hotline|helpline|contact|reach|care|complain|support|enquir|inquir|number)[a-z]*|mob(?:ile)?\b|customer[ -]service\w*|toll[ -]?free\b|t *:)/i;
const numbered = /\bno\. *(?=\d)/i;
const phoneLabel = new RegExp(
  String.raw`(?:${contact.source}|\bno\.)(?:[ -]cent(?:re|er)| us)?(?: on| at| to)?[.: |#(-]*$`,
  'i',
);
const messageTarget = /\b(?:sms\w*|text\w*|send\b)[^;!?.\n]*\bto[ :(-]*$/i;
const dialString = /^(?=[*#\d]*[*#])(?=[*#\d]*\d)[*#\d]+$/;
// Count digits across single separators, never across a list or table boundary.
const joinedCode = /\d(?:[ .\p{Pd}]?\d){2,}/u;
const dialCode = /\d(?:[ .\p{Pd}]?\d)*/gu;
// "ext" includes "extension". The instruction can include intervening
// words ("composez le", "call the desk on") or several destinations.
const dialInstruction = /\b(?:call|dial|compos|appel|ring|ext|poste|press|option)/i;
const directDial = new RegExp(
  dialInstruction.source + '\\p{L}*(?:[ -](?:us|nous|on|at|le|au))*[ .:|#=(\\t-]*$',
  'iu',
);
// Anchor the instruction to this destination. "Contact" or "phone" elsewhere
// in the clause should not turn every small quantity into an extension.
const addressed =
  /\b(?:contact|call|ring|phone|dial)(?:\s[\p{L}'’-]+){0,3}\s(?:on|at|via|by)[\s:#(-]+/iu;
const destinationCue = new RegExp(addressed.source + '$', 'iu');
const dialCue = new RegExp(dialInstruction.source + '|' + addressed.source + '(?=\\d)', 'iu');

function contactClause(value: string) {
  if (contact.test(value) || numbered.test(value)) return true;
  const send = value.search(/\bsend\b/i);
  return send >= 0 && /\bto\b/i.test(value.slice(send));
}

// Keep the parentheses of a standalone code in both scans. Parentheses
// embedded in a longer phone, e.g. (800) 5555, belong to the whole run.
function codeSpan(start: number, number: string) {
  const inset = /^\(\d{3,}\)$/.test(number) ? 1 : 0;
  return [start + inset, start + number.length - inset] as const;
}

const telLink = /^tel:\+?[\d(). -]+(?:;ext=\d+)?$/;
export function directoryPhone(number: string, before: string) {
  return (
    wholeBrand.test(number) ||
    telLink.test(number) ||
    dialString.test(number) ||
    (/^\d{3,4}$/.test(number) && (phoneLabel.test(before) || messageTarget.test(before)))
  );
}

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

// Keep decimals and directory labels inside a clause.
const boundary =
  /[;!?。！？\n]|(?<!\b(?:tel|mob|no|reg|ext|dr|mr|mrs|ms|prof|[ap](?=\.m\b)|[ap]\.m(?=\.\s+(?:and|or|to)\b)))\.(?=\s*(?:[\p{L}\p{Sc}]|$))/giu;
const timeWords =
  /\b(?:only|until|before|after|between|accepted|windows?|requests?|submissions?|deadlines?|days|noon|midnight|weekdays?|weekends?|mon(?:days?)?|tue(?:s|sdays?)?|wed(?:nesdays?)?|thu(?:rs?|rsdays?)?|fri(?:days?)?|sat(?:urdays?)?|sun(?:days?)?)\b/i;

function* clauses(text: string) {
  let start = 0;
  for (const { index } of text.matchAll(boundary)) {
    yield { start, text: text.slice(start, index) };
    start = index + 1;
  }
  yield { start, text: text.slice(start) };
}

// Each scan visits matches in source order. Check each original clause
// once, including instructions after a number or beyond the local lookback.
function clauseReader(text: string) {
  const context = clauses(text);
  let clause = context.next().value!;
  let instruction = contactClause(clause.text);
  let dialAt = clause.text.search(dialCue);
  let labelled = timeWords.test(clause.text);
  return (at: number) => {
    while (at > clause.start + clause.text.length) {
      clause = context.next().value!;
      instruction = contactClause(clause.text);
      dialAt = clause.text.search(dialCue);
      labelled = timeWords.test(clause.text);
    }
    return { clause, instruction, labelled, dial: dialAt >= 0 && at > clause.start + dialAt };
  };
}

// A compact group such as 555 can be part of a phone. Only a colon
// separates minutes from the hour in a clock with a meridiem.
const clock = /(?:[01]?\d|2[0-3]):[0-5]\d/.source;
const twelve = /(?:0?[1-9]|1[0-2])(?::[0-5]\d)?/.source;
const suffix = / ?[ap]\.?m\b/.source;
const dash = / ?\p{Pd} ?/u.source;
const meridiem = String.raw`(?:${twelve}(?:${suffix}\.?)?${dash})?${twelve}${suffix}`;
const explicit = `${meridiem}|${clock}(?:${dash}${clock})?|(?:0?[1-9]|1[0-2]) o['’]clock\\b`;
const dates = /\d{4}-\d\d-\d\d|\d{1,2}\/\d{1,2}\/\d{4}|\d{1,2},?[ -]\d{4}/.source;
// Refuse fragments of malformed ranges. A full stop can separate a
// complete date or clock from the next headline's count.
const bare = /\d{1,4}(?:\.\d+)?/.source;
const token = new RegExp(
  String.raw`(?:(${explicit})|(${dates})|(${bare})${dash}(${bare}))(?!\d|[/:\p{Pd}]\d)`,
  'iyu',
);
const bareHour = /^(?:[01]?\d|2[0-4])(?:\.(?:15|30|45))?$/;
const durationUnit = /^ (?:hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/i;

// An increasing duration range such as "24-48 hours" has two endpoints.
function durationRange(part: RegExpExecArray, text: string) {
  return (
    /^\d{1,2}$/.test(part[3]) &&
    /^\d{1,2}$/.test(part[4]) &&
    Number(part[3]) < Number(part[4]) &&
    durationUnit.test(text.slice(part.index + part[0].length))
  );
}

// Check whole digit groups, irrespective of the separator or surrounding words.
// A visible clock is already available to the reviewers. Remove it only from
// this check, never from the field itself or from a redacted span.
const shortNumber = /(?<!\d)\d{1,2}(?!\d)/;
const visibleClock = new RegExp(String.raw`(?<!\d)(?:${explicit})(?!\d)`, 'giu');
const numberMask = /\[(?:phone|masked-number)\]/;
const anyMask = /\[(?:phone|masked-number|redacted)\]/;

export function maskedTimeClause(screened: string) {
  if (!anyMask.test(screened)) return false;
  const context = screened.replace(visibleClock, ' ');
  let previousLine = false;
  let continuedList = false;
  for (const line of context.split('\n')) {
    if (previousLine && anyMask.test(line)) return true;
    let previousClause = false;
    for (const { text } of clauses(line)) {
      if (!text.trim()) continue;
      if (previousClause && anyMask.test(text)) return true;
      if (numberMask.test(text) && (/\d/.test(text) || timeWords.test(text))) return true;
      const lastMask = text.lastIndexOf('[redacted]');
      if (lastMask >= 0 && shortNumber.test(text.slice(0, lastMask))) return true;
      previousClause = shortNumber.test(text);
      // A comma can continue a list of hours and a day count across lines.
      if (continuedList && previousClause) return true;
      continuedList = numberMask.test(text) && text.trimEnd().endsWith(',');
    }
    previousLine = shortNumber.test(line);
  }
  return false;
}

// Try every split of the complete digits. Each endpoint can independently
// have one or two hour digits and optional minutes, including midnight.
const hourValue = /(?:(?:[01]?\d|2[0-3])(?:[0-5]\d)?|24(?:00)?)/.source;
const twoTimes = new RegExp('^' + hourValue + hourValue + '$');
// In a longer run, try every pair of endpoints at digit-group boundaries.
// A bare 050 phone prefix isn't a clock, but 0.50 and 0050 are.
const endpoint =
  /(?:(?:[1-9]|[01]\d|2[0-3])(?:\D*[0-5]\d)?|0(?:\D+[0-5]\d)?|24(?:\D*00)?)/.source;
const embeddedRange = new RegExp(String.raw`(?<!\d)${endpoint}\D+${endpoint}(?!\d)`);
const compactClock = /(?<!\d)(?:[01]\d|2[0-3])[0-5]\d(?!\d)/;
// A thousands group or the area code inside a complete international
// phone is part of one number. Never exempt a prefix, suffix or second line.
const internationalPhone = /^\+\d{3}[ \p{Pd}]\d{1,2}[ \p{Pd}]\d{3}[ \p{Pd}]\d{4}$/u;
const thousands = /^\d{1,2},\d{3}$/;
// A separate trailing hour after the brand could be a cut-off. The single
// digit before the word in "600 5 COSTA" is part of the phone.
export function trailingHour(value: string) {
  return / (?:\d{1,2}|[01]\d[0-5]\d|2[0-3][0-5]\d)$/.test(value);
}

// A telephone anchor can wrap both a number and opening hours. Once the
// link is gone the reviewer cannot recover the distinction.
export function linkHidesHours(label: string) {
  if (wholeBrand.test(label)) return trailingHour(label);
  if (internationalPhone.test(label) || /^\d+$/.test(label)) return false;
  return (
    /\d[:∶h]\d|\d ?[ap]\.?m\b/i.test(label) ||
    (/\d\D+\d/.test(label) && (shortNumber.test(label) || compactClock.test(label)))
  );
}

export function couldHideTime(value: string, address = false) {
  if (compactClock.test(value)) return true;
  if (internationalPhone.test(value)) return false;
  if (shortNumber.test(value) && !thousands.test(value)) return true;
  for (const match of value.matchAll(run)) {
    if (embeddedRange.test(match[0])) return true;
    // Do not split a recognised suite or clinic number into two hours.
    if (address) continue;
    if (twoTimes.test(digitsOnly(match[0]))) return true;
    for (const group of match[0].match(/\d+/g)!)
      if (group.length >= 5 && twoTimes.test(group)) return true;
  }
  return false;
}

export function collectPhoneDigits(text: string, phones: Set<string>, minimum: number) {
  const collect = (value: string) => {
    const digits = digitsOnly(value);
    if (digits.length >= minimum) phones.add(digits);
  };
  const rest = separateBrands(text, collect);
  for (const match of rest.matchAll(run)) collect(match[0]);
}

// Saved digits take precedence over all shape exceptions. Use the same runs
// as the general scan, including when a clock or count adjoins the number.
function* savedSpans(text: string, known: ReadonlySet<string>) {
  if (!known.size) return;
  const lengths = new Set(Array.from(known, (phone) => phone.length));
  for (const match of text.matchAll(run)) {
    const digits = digitsOnly(match[0]);
    if (known.has(digits)) {
      yield codeSpan(match.index, match[0]);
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

// A phone may be followed by a distinct opening time. Do not search
// inside it for a pair of hours (e.g. the 555 in 800 555-9:00 AM).
const followingClock = new RegExp(String.raw`(?<=\d)[^\p{L}\d]+(?=${explicit})`, 'giu');
const countBeforeClock = new RegExp(String.raw`^\d{1,2}, ?(?=${clock})`);

// The next clock can only follow a complete number or a distinct count.
function phoneEnd(text: string, at: number, stop: number, dial: boolean) {
  // Include any AM/PM just outside the run in the lookahead.
  for (const gap of text.slice(at, stop + 8).matchAll(followingClock)) {
    const end = at + gap.index;
    if (end >= stop) break;
    const number = text.slice(at, end);
    if (
      digitsOnly(number).length >= 5 ||
      countBeforeClock.test(text.slice(at, stop)) ||
      joinedCode.test(number) ||
      (dial && /^\(?\d{1,2}$/.test(number)) ||
      /[*#]/.test(text.slice(Math.max(0, at - 1), end + 1))
    )
      return /^\(\d+$/.test(number) && text[end] === ')' ? end + 1 : end;
  }
  return stop;
}

// A compact name like "13CABS" also appears in ordinary company prose.
// Look on both sides of the label, including across table cells and rows.
function vanityContext(text: string, start: number, label: string) {
  const before = text.slice(Math.max(0, start - 120), start);
  const after = text.slice(start + label.length, start + label.length + 32);
  return (
    /^tel:/i.test(label) ||
    phoneLabel.test(before) ||
    destinationCue.test(before) ||
    /\b(?:phone|telephone|booking|contact) (?:numbers?|listings?|directory|bookings?)\b[^.!?;]*$/i.test(before) ||
    (/\b(?:call|dial|ring|phone)\w*\b[^.!?;\n]*$/i.test(before) && !label.includes(' ')) ||
    /^[\s(|:/-]+(?:call|dial|ring|phone|tel)\b/i.test(after) ||
    /\d{3,}[\s\p{Pd}()|/]*(?:or )?$/iu.test(before) ||
    /^[\s\p{Pd}(|/]*(?:or )?(?:13[ -]?)?\d{4}/iu.test(after)
  );
}

// Keep offsets and prose boundaries intact. Otherwise the short groups
// could join an adjacent reference such as F24 or L24 in the numeric scan.
function separateBrands(text: string, collect: (label: string, start: number) => void) {
  const read = clauseReader(text);
  return text.replace(brand, (label, shortWord: string, longWord: string, start: number) => {
    const { clause, instruction } = read(start);
    const word = shortWord ?? longWord;
    const capitals = word === word.toUpperCase();
    if (label.includes(' ' + word) && (timeWords.test(word) || (!capitals && contact.test(word))))
      return label;
    if (shortWord) {
      // A separated four-letter code can be the entire quoted listing.
      if (/^13 (?:now|today|please)$/i.test(label)) return label;
      if (!/^13[ \p{Pd}]+[A-Z]{4}$/u.test(label) && !vanityContext(text, start, label))
        return label;
    } else if (
      !instruction &&
      !capitals &&
      !/^(?:1300|1800)\p{Pd}/u.test(label) &&
      label.endsWith(word) &&
      !(/^[A-Z]/.test(word) && clause.text.trim() === label) &&
      !vanityContext(text, start, label)
    )
      return label;
    collect(label, start);
    return 'X'.repeat(label.length);
  });
}

export function* flowPhoneSpans(text: string, known: ReadonlySet<string>) {
  for (const match of text.matchAll(numberedAddress)) {
    const digits = digitsOnly(match[0]);
    if (digits.length <= 4 && !known.has(digits))
      yield [match.index, match.index + match[0].length] as const;
  }
  // Recognise the complete dial string even if a saved number or directory
  // label will also match part of it. The screen merges overlaps.
  for (const match of text.matchAll(/[*#\d]+/g)) {
    if (dialString.test(match[0])) yield [match.index, match.index + match[0].length] as const;
  }
  const labels: [number, number][] = [];
  const read = clauseReader(text);
  text = separateBrands(text, (label, start) => labels.push([start, start + label.length]));
  yield* labels;
  yield* savedSpans(text, known);
  // A dated headline can repeat the date's year in the same clause.
  let dated: { clause: number; year: string } | undefined;
  for (const match of text.matchAll(run)) {
    let at = match.index;
    const stop = at + match[0].length;
    while (at < stop) {
      const { clause, instruction, labelled, dial } = read(at);
      // Only classify a complete run from its start. A date, clock or
      // labelled range can be followed by another range or a count.
      token.lastIndex = at;
      const part = token.exec(text);
      const before = text.slice(Math.max(0, at - 40), at);
      if (part && (part[1] || (part[2] && validDate(part[2], before)))) {
        if (part[2]) dated = { clause: clause.start, year: part[2].match(/\d{4}/)![0] };
        at += part[0].length;
      } else if (part?.[3] && !instruction && !dial && durationRange(part, text)) {
        at += part[0].length;
      } else if (
        part?.[3] &&
        ((!dial && labelled) || (hoursLabel.test(before) && !part[0].includes('.')))
      ) {
        const end = at + part[0].length;
        // Never expose a range-shaped prefix of a longer phone.
        if (
          !bareHour.test(part[3]) ||
          !bareHour.test(part[4]) ||
          (end < stop && !/[,;\n]/.test(text[end]))
        ) {
          yield [at, stop] as const;
          break;
        }
        at = end;
      } else {
        // A currency sign can begin the next sentence or table row
        // without a word to break the run, as in “Call 101. £250”.
        const boundaryAt = clause.start + clause.text.length;
        const nextPrice = boundaryAt < stop && /^ *\p{Sc}/u.test(text.slice(boundaryAt + 1));
        const destination = destinationCue.test(text.slice(Math.max(0, at - 120), at));
        let end = phoneEnd(text, at, nextPrice ? boundaryAt : stop, dial || destination);
        const number = text.slice(at, end);
        const digitCount = digitsOnly(number).length;
        const registered = /^\d+$/.test(number) && register.test(before);
        // A following unit (including % or a currency) cannot justify
        // exposing a phone-length run. Keep explicitly priced amounts.
        const money =
          amount.test(number) &&
          (currencyBefore.test(before) ||
            (digitCount < 7 && currencyAfter.test(text.slice(end, end + 20))));
        if (/\btel:$/.test(before) && telLink.test('tel:' + number)) {
          const extension = /^;ext=\d+/.exec(text.slice(end))?.[0] ?? '';
          yield [at - 4, end + extension.length] as const;
        } else if (
          (instruction && joinedCode.test(number)) ||
          (number !== '24/7' && (destination || (dial && directDial.test(before))))
        ) {
          yield codeSpan(at, number);
        } else if (!registered && !money && number !== '24/7') {
          if (digitCount > 4 || serviceDigits.test(number)) {
            yield [at, end] as const;
          } else if (!counted(number, text.slice(end))) {
            // A list index and the following row can share the same run.
            end = Math.min(end, boundaryAt + 1);
            // After a dial instruction include alternatives ("dial 1 or 2")
            // while retaining quantities and references like F24.
            for (const group of text.slice(at, end).matchAll(dialCode)) {
              if (!dial && !joinedCode.test(group[0])) continue;
              const start = at + group.index;
              const finish = start + group[0].length;
              const prefix = text.slice(Math.max(0, start - 40), start);
              const datedYear = dated?.clause === clause.start ? dated.year : undefined;
              if (!protectedShortNumber(group[0], prefix, text.slice(finish), datedYear))
                yield [start, finish] as const;
            }
          }
        }
        at = end;
      }
      // A phone following a visible clock can have its own country prefix.
      while (at < stop && !/[+\d]/.test(text[at])) at++;
    }
  }
}
