// All offsets refer to the decoded, layout-normalised field.
// Between digit groups only consecutive letters or the start of a new
// sentence break a run. The final digit also bounds the gap at end of text.
// Keep parentheses around a group like "800. (5555)" inside the mask.
const run =
  /(?:\+ *)?(?:\((?=\d+\)))?\d(?:(?:(?!\p{L}\p{L}|\p{Terminal_Punctuation}\s+\p{L})\D)*\d)*(?:(?<=\(\d+)\))?/gu;
export const wholeNumber = new RegExp('^' + run.source + '$', 'u');
const digitsOnly = (value: string) => value.replace(/\D/g, '');

const register = /\b(?:(?:trade +)?licence|reg\.|cr|trn|vat)(?: +no\.?)?[ :#-]*$/i;
const price = /^\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?/;
const amount = new RegExp(price.source + '$');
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

function counted(number: string, after: string, directory: boolean) {
  if (!/^[1-9]\d{0,3}$/.test(number)) return false;
  if (/^ (?:business|working) (?:hours?|days?)\b/i.test(after)) return true;
  if (
    number === '1' &&
    /^ (?:room|day|minute|second|seat|guest|person|year|week|month|visit)\b/i.test(after)
  )
    return true;
  const word = /^ (\p{L}+)/u.exec(after)?.[1];
  if (!word || nonCountWord.test(word)) return false;
  // In a flattened directory the next label can itself be plural.
  if (directory && /^ [\p{L}\p{M}]+ *[:|] *(?:\d|\[phone\])/u.test(after)) return false;
  if (directory && department.test(word) && /^ \p{L}+ \d/u.test(after)) return false;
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
const notUnit = String.raw`(?!(?<= )(?:AM|PM|HRS?|HOURS?|AND|OR|FOR|ONLY|TO|ON|AT|FROM|IN|IS|WITH|VIA|BY|THEN|IF|WHEN|WHILE|${currencies})\b)`;
const brandWord = notUnit + '([A-Z]{2,})';
const notClock = /(?!\(?\d{1,2}(?::| ?[ap]\.?m\b| o['’]clock\b))/.source;
const pairedDigits = /\d{2,4}[\s.\p{Pd}]+\d{2,4}/u.source;
// Australian listings often repeat the whole number after the name.
// Leave those digits together for the numeric scan ("13 MAXI 13 6294").
const brand = new RegExp(
  String.raw`(?<![\p{L}\d]|\d:)(?:tel:)?(?:\+\d{3}${join})?(?:13${join}${brandWord}|` +
    String.raw`${prefix}${join}(?:${group}${join})?${brandWord}(?:${join}${notClock}(?!${pairedDigits})${group})?)(?![\p{L}\d])`,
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

// A quoted row may have lost both its heading and the cell separators.
const department =
  /\b(?:reception|house[ -]?keeping|concierge|room[ -]service|front[ -](?:desk|office)|security|maintenance|spa|restaurant|duty[ -]manager|guest[ -](?:services?|relations)|operator|switchboard|reservations?|laundry|porter|bell[ -]desk|bar|in[ -]room dining|emergency|help[ -]?desk|engineering|transport|valet)\b/i;
const directoryHeading = /\b(?:who to call|useful numbers|directory|extensions|dial)\b/i;

// A row can contain several sentences. Carry the heading through column
// headers and numbered rows, stopping at the next unrelated text block.
function directoryReader(text: string) {
  const rows = text.matchAll(/[^\n]+/g);
  let end = 0;
  let heading = -1;
  let label = -1;
  return (at: number) => {
    while (at >= end) {
      const { index, 0: row } = rows.next().value!;
      end = index + row.length;
      const title = row.search(directoryHeading);
      if (title >= 0) heading = index + title;
      else if (!/\d|\b(?:department|service|number|ext)\b/i.test(row)) heading = -1;
      const start = row.search(department);
      label = start < 0 ? -1 : index + start;
    }
    return (heading >= 0 && at > heading) || (label >= 0 && at > label);
  };
}

function contactClause(value: string) {
  if (contact.test(value) || numbered.test(value)) return true;
  const send = value.search(/\bsend\b/i);
  return send >= 0 && /\bto\b/i.test(value.slice(send));
}

// Keep the parentheses of a standalone code in both scans. Parentheses
// embedded in a longer phone, e.g. (800) 5555, belong to the whole run.
function codeSpan(start: number, number: string) {
  const inset = /^\(\d+\)$/.test(number) ? 1 : 0;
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
  /[;!?。！？\n]|(?<!\b(?:ph|tel|mob|no|reg|extn?|dr|mr|mrs|ms|prof|[ap](?=\.m\b)|[ap]\.m(?=\.\s+(?:and|or|to)\b)))\.(?=\s*(?:[\p{L}\p{Sc}]|$))/giu;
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

// A linked or saved number may already be a mask when we see its neighbours.
// Read the whole clause before deciding which residual tokens can be shown.
export const phoneCue =
  /(?<!\p{L})(?:ph|t[eé]l(?:[eé]ph?one|efon)?|phones?|mob(?:ile)?|cell(?:phone)?|call(?:ing)?|fax|whats ?app|hotline|helpline|landline|dial(?:ling|ing)?|ring|appel\p{L}*|compos\p{L}*|poste|هاتف|جوال|واتساب|कॉल)(?!\p{L})/iu;
// The label can be in any script and on either side of the number. Some
// directory labels would otherwise pass the English plural count heuristic.
const shortLabel = /(?:[\p{L}\p{M}]|\[redacted\])(?: *[:|\p{Pd}()[\]] *| +)$/u;
const followingLabel = /^(?: *[:|\p{Pd}()[\]] *| +)([\p{L}\p{M}]+|\[redacted\])/u;
const countNoun =
  /^(?:seats|guests|visits|students|employees|agents|clients|customers|parcels|products|events|insights|countries|communities|sites|locations|branches|offices|units|items|orders|projects|steps|business|months|mins|secs|lbs|kgs|meters|metres|miles)$/i;
const extensionPrefix =
  /(?<![\p{L}\d])(?:x|ext(?:n|ension)?|poste)\.?[ \t]*[:#=]?[ \t]*|(?<![\d*])# */iu;
const extensionEnd = new RegExp('(?:' + extensionPrefix.source + ')$', 'iu');
export const extensionLabel = new RegExp('^(?:' + extensionPrefix.source + ')\\p{Nd}+$', 'iu');
const extensionNumber = new RegExp(
  '(?:' + extensionPrefix.source + ')(\\d+)(?![\\d\\p{L}])',
  'giu',
);
const role =
  /\b(?:sales|support|services?|parts|repairs?|billing|accounts?|accounting|finance|payments?|orders?|dispatch|shipping|office|admin(?:istration)?|marketing|operations|management|manager|director|president|owner|assistant|agent|technician|specialist|coordinator|supervisor|estimates?|scheduling|hr|it|ceo|cfo|coo|cto|vp|enquiries|inquiries|desk|team|staff|dept|department|phone|tel|call)/i;
const extensionRole = new RegExp(
  '(?:' + department.source + '|' + role.source + ')' + /[\s:|,.(\p{Pd}]*$/u.source,
  'iu',
);
const dimensions = /^\d{1,4} *[x×] *\d{1,4} *(?:mm|cm|m|km|ft|in)\b/i;
const ordinal = /\b(?:step|series) *[:#]? *$/i;
const quantityUnit = /^ (?:rooms?|days?|weeks?|years?|hours?|hrs?|minutes?|seconds?)\b/i;
const vanityWord = String.raw`(?:\p{L}{3,}[\p{L}\d]*|[ \p{Pd}]${notUnit}\p{Lu}{3,}(?!\p{L}))`;
const vanityEnd = new RegExp('^' + vanityWord, 'u');
const wrappedPhone = /(?:\( *\[phone\] *\)|\[ *\[phone\] *\]|\[phone\])/.source;
const adjacentPhones = new RegExp(wrappedPhone + '(?:[ \\t]*,?[ \\t]*' + wrappedPhone + ')+', 'g');
// Only bridge a line break for a vanity number immediately touching a
// linked mask. Keep the original lines for the hidden-time check.
const vanityToken = String.raw`\d{1,4}` + vanityWord;
const vanityLast = new RegExp(String.raw`(?<![\p{L}\d])${vanityToken}[,|: ]*$`, 'u');
const vanityFirst = new RegExp('^' + vanityToken, 'u');
const linkedLast = new RegExp(wrappedPhone + '[,|: ]*$');
const linkedFirst = new RegExp('^' + wrappedPhone);

function proseBrand(before: string, after: string) {
  return (
    /^ (?:is|was|has|offers|provides|delivers|operates|serves|runs|sells|works)\b/i.test(after) ||
    /\b(?:with|by|from|at|about|of|for) $/i.test(before)
  );
}

// A minute, day or decimal part cannot be a second destination. Skip the
// entire expression, retaining evidence for a repeated year in this clause.
function visibleNumber(text: string, index: number, before: string) {
  const size = dimensions.exec(text.slice(index));
  if (size) return { length: size[0].length };
  token.lastIndex = index;
  const part = token.exec(text);
  if (
    part &&
    (part[1] ||
      (part[2] && validDate(part[2], before)) ||
      (part[3] &&
        (durationRange(part, text) || (bareHour.test(part[3]) && bareHour.test(part[4])))))
  ) {
    return { length: part[0].length, year: part[2]?.match(/\d{4}/)?.[0] };
  }
  const rest = text.slice(index);
  const time = /^(?:(?:[01]?\d|2[0-3])[h∶][0-5]\d|24\/7)\b/i.exec(rest);
  if (time) return { length: time[0].length };
  const amount = price.exec(rest)![0];
  const after = rest.slice(amount.length);
  // SOS is also a currency code. A bare short number beside SOS needs
  // separate price evidence to override the emergency label.
  if (
    /^\d{1,4}$/.test(amount) &&
    (/\bSOS $/.test(before) || /^ SOS\b/.test(after)) &&
    !/\b(?:price|cost|fee|total|pay)[: ]+(?:SOS )?$/i.test(before)
  )
    return;
  if (currencyBefore.test(before) || currencyAfter.test(after)) return { length: amount.length };
}

function directoryCount(value: string, before: string, after: string, label?: string) {
  if (!counted(value, after, true)) return false;
  // An English plural ending alone cannot distinguish "18 Pompiers" or
  // "17 SOS" from a count. Require a unit, count noun or quantity cue.
  return (
    !label ||
    !/s$/i.test(label) ||
    quantityUnit.test(after) ||
    countNoun.test(label) ||
    /\b(?:all|over|about|nearly|more than|up to) $/i.test(before)
  );
}

function screenClause(text: string, nearby: boolean, hidden: (number: string) => void) {
  const firstMask = text.indexOf('[phone]');
  const anotherMask = firstMask !== text.lastIndexOf('[phone]');
  let datedYear: string | undefined;
  let result = '';
  let cursor = 0;
  let skip = 0;
  for (const { index, 0: value } of text.matchAll(/\[phone\]|\d+/g)) {
    if (index < skip) continue;
    const before = text.slice(Math.max(0, index - 64), index);
    const end = index + value.length;
    const after = text.slice(end);
    const masked = value === '[phone]';
    // Keep a standalone "Ext." label. Strip the x or # even if the
    // extension was the only saved number and is already a mask.
    const prefix = masked && extensionEnd.exec(before);
    const extension = prefix && (anotherMask || cursor > 0 || /^[x#]/i.test(prefix[0])) && prefix;
    // In flattened rows an uppercase word can introduce the next entry.
    const nextLabel =
      /^ BMW X\d\b/i.test(after) ||
      (/: *$/.test(before) && /^ [\p{L}\p{M}]+ *:/u.test(after)) ||
      (shortLabel.test(before) && /^ [\p{L}\p{M}]+ \d/u.test(after));
    const vanity = !nextLabel && vanityEnd.exec(after);
    if (!masked) {
      const visible = visibleNumber(text, index, before);
      if (visible) {
        datedYear = visible.year ?? datedYear;
        skip = index + visible.length;
        continue;
      }
      const sharedUnit = /^ (?:and|or) (\d{1,4}) /i.exec(after);
      const following = followingLabel.exec(after)?.[1];
      if (
        ordinal.test(before) ||
        register.test(before) ||
        (sharedUnit && counted(sharedUnit[1], after.slice(sharedUnit[0].length - 1), true)) ||
        (directoryCount(value, before, after, following) &&
          (quantityUnit.test(after) || (!nextLabel && !(nearby && vanity)))) ||
        (Number(value) <= 31 && monthName.test((/^ ([a-z]+)\b/i.exec(after)?.[1] ?? '') + ' '))
      )
        continue;
      // An ordinal within a street address is not a labelled destination.
      if (!nearby && /\b(?:st|street|road), .* area $/i.test(before)) continue;
      if (vanity && firstMask < 0 && proseBrand(before, after.slice(vanity[0].length))) continue;
      if (!nearby) {
        if (value.length > 4) continue;
        if (!shortLabel.test(before)) {
          // A decimal tail, a hyphenated measure, or the count in a
          // dated article title is not the start of a directory row.
          if (
            !following ||
            /\d[.,]$/.test(before) ||
            /^-(?:wheel|day|hour|year|seat)s?\b/i.test(after)
          )
            continue;
          if (/^(?: \p{Lu}\p{L}+){1,3} \p{Lu}\p{L}+s [A-Z][a-z]+ \d{1,2}, \d{4}\b/u.test(after))
            continue;
        }
      }
      if (
        protectedShortNumber(value, before, after, datedYear) &&
        !(nearby && vanity && /^\p{L}/u.test(after))
      )
        continue;
    }
    const start = extension ? index - extension[0].length : index;
    if (start < cursor) continue;
    if (!masked) hidden(value);
    result += text.slice(cursor, start) + '[phone]';
    cursor = skip = end + (nearby && vanity ? vanity[0].length : 0);
  }
  return result + text.slice(cursor);
}

export function maskPhoneNeighbours(text: string, hidden: (number: string) => void) {
  let result = '';
  let cursor = 0;
  let underPhone = false;
  for (const clause of clauses(text)) {
    const end = clause.start + clause.text.length;
    // A list can use local department names or just x1, x2 below a main
    // number. Stop carrying the context at prose or a sentence boundary.
    let row = clause.text;
    if (underPhone || row.includes('[phone]'))
      row = row.replace(/(?<![\p{L}\d])x *(\d)(?![\p{L}\d])/giu, (token, digit, at) => {
        const before = row.slice(Math.max(0, at - 12), at);
        if (/\b(?:BMW|model) $/i.test(before) || /\b\d+ $/.test(before)) return token;
        hidden(digit);
        return '[phone]';
      });
    const nearby =
      row.includes('[phone]') ||
      phoneCue.test(clause.text) ||
      contactClause(clause.text) ||
      (text[end] === '\n' &&
        vanityLast.test(clause.text) &&
        linkedFirst.test(text.slice(end + 1))) ||
      (text[clause.start - 1] === '\n' &&
        vanityFirst.test(clause.text) &&
        linkedLast.test(text.slice(Math.max(0, clause.start - 32), clause.start - 1)));
    let screened = screenClause(row, nearby, hidden);
    // A new short directory mask supplies context on both sides too.
    if (!nearby && screened !== row) screened = screenClause(screened, true, hidden);
    underPhone = text[end] === '\n' && screened.includes('[phone]');
    result +=
      text.slice(cursor, clause.start) +
      screened.replace(adjacentPhones, '[phone]').replace(/\[phone\] +\)/g, '[phone])');
    cursor = end;
  }
  return result;
}

// Check whole digit groups, irrespective of the separator or surrounding words.
// A visible clock is already available to the reviewers. Remove it only from
// this check, never from the field itself or from a redacted span.
const shortNumber = /(?<!\d)\d{1,2}(?!\d)/;
const visibleClock = new RegExp(String.raw`(?<!\d)(?:${explicit})(?!\d)`, 'giu');
const numberMask = /\[(?:phone|masked-number)\]/;
const anyMask = /\[(?:phone|masked-number|redacted|name)\]/;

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
      const lastMask = Math.max(text.lastIndexOf('[redacted]'), text.lastIndexOf('[name]'));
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
const endpoint = /(?:(?:[1-9]|[01]\d|2[0-3])(?:\D*[0-5]\d)?|0(?:\D+[0-5]\d)?|24(?:\D*00)?)/.source;
const embeddedRange = new RegExp(String.raw`(?<!\d)${endpoint}\D+${endpoint}(?!\d)`);
const compactClock = /(?<!\d)(?:[01]\d|2[0-3])[0-5]\d(?!\d)/;
// A thousands group or the area code inside a complete international
// phone is part of one number. Never exempt a prefix, suffix or second line.
const internationalPhone = /^\+\d{3}[ \p{Pd}]\d{1,2}[ \p{Pd}]\d{3}[ \p{Pd}]\d{4}$/u;
const localPhone = /^0\d[ \p{Pd}]\d{3}[ \p{Pd}]\d{4}$/u;
const thousands = /^\d{1,2},\d{3}$/;

// These are still masked, even if saved as phone digits. The surrounding
// text establishes a count, edition or year rather than a hidden clock.
export function maskedStatistic(value: string, layout: string, offset: number, length: number) {
  const before = layout.slice(Math.max(0, offset - 48), offset);
  const after = layout.slice(offset + length, offset + length + 64);
  return (
    (/^\d{3,5}:\d{4}$/.test(value) && /\bISO $/i.test(before)) ||
    (/^\d{1,3}(?:,\d{3})?$/.test(value) &&
      /^\+? (?:students|campuses|clients|customers|employees|towers|(?:telecom )?sites|countries)\b/i.test(
        after,
      ) &&
      (!value.includes(',') ||
        after.startsWith('+') ||
        /^(?: students| clients) across /i.test(after)) &&
      !phoneCue.test(before.split(/[.!?;\n\t]/).at(-1)!)) ||
    (/^(?:19|20)\d\d$/.test(value) &&
      (/©\s*$/.test(before) || /^[\t\n](?:in [\p{L} -]+ )?since\b/iu.test(after)))
  );
}

// A directory scan can also mask the second half of a count, a school
// grade range or a numbered outline. Keep them private without treating
// the numbers as contact-card boundaries or deadlines.
export function maskStatistics(text: string) {
  const outline = /(?:^|[\n\t])01\s+\p{Lu}/u.test(text) && /[\n\t]02\s+\p{Lu}/u.test(text);
  return text
    .replace(/\b(grades?) \d{1,2} (?:to|through) \d{1,2}\b/gi, '$1 [count]')
    .replace(/\b\d{1,3},\[count\]/g, '[count]')
    .replace(
      /(\[count\] (?:students|clients|employees) across )\d+(?= (?:campuses|sites|offices|countries)\b)/gi,
      '$1[count]',
    )
    .replace(/(?:^|(?<=[\n\t]))0\d(?=\s+\p{Lu})/gu, (value) => (outline ? '[count]' : value))
    .replace(/\b\d+(?=\s+physical (?:workshops?|offices?|locations?)\b)/gi, '[count]');
}

// A separate trailing hour after the brand could be a cut-off. The single
// digit before the word in "600 5 COSTA" is part of the phone.
export function trailingHour(value: string) {
  return / (?:\d{1,2}|[01]\d[0-5]\d|2[0-3][0-5]\d)$/.test(value);
}

// A telephone anchor can wrap both a number and opening hours. Once the
// link is gone the reviewer cannot recover the distinction.
export function linkHidesHours(label: string) {
  if (wholeBrand.test(label)) return trailingHour(label);
  if (internationalPhone.test(label) || localPhone.test(label) || /^\d+$/.test(label)) return false;
  return (
    /\d[:∶h]\d|\d ?[ap]\.?m\b/i.test(label) ||
    (/\d\D+\d/.test(label) && (shortNumber.test(label) || compactClock.test(label)))
  );
}

export function couldHideTime(value: string, address = false) {
  if (localPhone.test(value)) return false;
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
const digitsBefore = new RegExp(
  String.raw`(?:\d{3,}|${pairedDigits})[\s\p{Pd}()|/:,;•]*(?:or )?$`,
  'iu',
);
const digitsAfter = new RegExp(
  String.raw`^[\s\p{Pd}(|/:,;•]*(?:or )?(?:\d{4}|${pairedDigits})`,
  'iu',
);
function vanityContext(text: string, start: number, label: string) {
  const before = text.slice(Math.max(0, start - 120), start);
  const after = text.slice(start + label.length, start + label.length + 32);
  const quantity = /^(\d+)( \p{L}+)$/u.exec(label);
  return (
    /^tel:/i.test(label) ||
    phoneLabel.test(before) ||
    (directoryHeading.test(before) && !(quantity && counted(quantity[1], quantity[2], true))) ||
    destinationCue.test(before) ||
    /\b(?:phone|telephone|booking|contact) (?:numbers?|listings?|directory|bookings?)\b[^.!?;]*$/i.test(
      before,
    ) ||
    /\b(?:call|dial|ring|phone|telephone|hotline|helpline)\w*\b[^.!?;\n]*$/i.test(before) ||
    /^[\s(|:/-]+(?:call|dial|ring|phone|telephone|tel|contact|hotline|helpline|number)\b/i.test(
      after,
    ) ||
    digitsBefore.test(before) ||
    digitsAfter.test(after)
  );
}

// Keep offsets and prose boundaries intact. Otherwise the short groups
// could join an adjacent reference such as F24 or L24 in the numeric scan.
function separateBrands(
  text: string,
  collect: (label: string, start: number) => void,
  known?: ReadonlySet<string>,
) {
  const read = clauseReader(text);
  return text.replace(brand, (label, shortWord: string, longWord: string, start: number) => {
    const { clause, instruction } = read(start);
    const word = shortWord ?? longWord;
    const capitals = word === word.toUpperCase();
    const context = vanityContext(text, start, label);
    // In "800 55 customers" the two groups already form the number.
    if (!capitals && /^\d+ \d+ /.test(label) && countWord.test(word)) return label;
    if (
      label.includes(' ' + word) &&
      (timeWords.test(word) ||
        durationUnit.test(' ' + word) ||
        (!capitals && contact.test(word) && !(context && label.endsWith(word))))
    )
      return label;
    // A brand can be the subject or object of a sentence. Keep its prefix
    // out of the numeric scan unless it is itself a saved phone number.
    const end = start + label.length;
    if (
      !context &&
      known &&
      /^(?:1300|1800|800|13)(?!\d)/.test(label) &&
      label.endsWith(word) &&
      !known.has(digitsOnly(label)) &&
      proseBrand(text.slice(Math.max(0, start - 8), start), text.slice(end, end + 16))
    )
      return 'X'.repeat(label.length);
    if (shortWord) {
      // A separated four-letter code can be the entire quoted listing.
      if (/^13 (?:now|today|please)$/i.test(label)) return label;
      if (!/^13[ \p{Pd}]+[A-Z]{4}$/u.test(label) && !context) return label;
    } else if (
      !instruction &&
      !capitals &&
      !/^(?:1300|1800)\p{Pd}/u.test(label) &&
      label.endsWith(word) &&
      !(/^[A-Z]/.test(word) && clause.text.trim() === label) &&
      !context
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
  // A staff row or an excerpt may have no phone heading at all. Mask the
  // digits first, leaving the marker for mask merging. A lone x2 needs
  // either a role here or a neighbouring phone mask in the second pass.
  for (const match of text.matchAll(extensionNumber)) {
    // Preserve a standalone uppercase model code (X1234) and dimensions.
    if (/^X\d{4}$/.test(text.trim())) continue;
    const before = text.slice(Math.max(0, match.index - 64), match.index);
    if (
      match[1].length === 1 &&
      !/^ext/i.test(match[0]) &&
      !(/^x/i.test(match[0]) && extensionRole.test(before))
    )
      continue;
    const width = /\d{1,4} *$/.exec(before);
    if (width && dimensions.test(text.slice(match.index - width[0].length))) continue;
    const end = match.index + match[0].length;
    yield [end - match[1].length, end] as const;
  }
  const labels: [number, number][] = [];
  const read = clauseReader(text);
  const inDirectory = directoryReader(text);
  text = separateBrands(text, (label, start) => labels.push([start, start + label.length]), known);
  yield* labels;
  yield* savedSpans(text, known);
  // A dated headline can repeat the date's year in the same clause.
  let dated: { clause: number; year: string } | undefined;
  for (const match of text.matchAll(run)) {
    let at = match.index;
    const stop = at + match[0].length;
    while (at < stop) {
      const { clause, instruction, labelled, dial } = read(at);
      const directory = inDirectory(at);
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
        let end = phoneEnd(
          text,
          at,
          nextPrice ? boundaryAt : stop,
          dial || destination || directory,
        );
        // A flattened description cell can start with availability, e.g.
        // "Reception 0 24 hours". Leave the duration for the next pass.
        if (directory) {
          const extension = /^\d{1,4}(?=[ \t|]+\d{1,2} (?:hours?|days?|minutes?)\b)/i.exec(
            text.slice(at, end + 12),
          );
          if (extension) end = at + extension[0].length;
        }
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
          } else if (!counted(number, text.slice(end), directory)) {
            // A list index and the following row can share the same run.
            end = Math.min(end, boundaryAt + 1);
            // After a dial instruction include alternatives ("dial 1 or 2")
            // while retaining quantities and references like F24.
            for (const group of text.slice(at, end).matchAll(dialCode)) {
              if (!dial && !directory && !joinedCode.test(group[0])) continue;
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
