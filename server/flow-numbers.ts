// Work on the provider's decoded text. Every barrier has the original length
// so a later phone match can still be mapped to the exact source characters.
const day = '(?:0?[1-9]|[12]\\d|3[01])';
const month = '(?:0?[1-9]|1[0-2])';
const year = '(?:19|20)\\d\\d';
const date = new RegExp(
  String.raw`\b(?:${year}[-./]${month}[-./]${day}|(?:${day}[-./]${month}|${month}[-./]${day})[-./](?:${year}|\d\d))\b`,
  'g',
);
const monthName =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
const ordinal = day + '(?:st|nd|rd|th)?';
const writtenDate = new RegExp(
  String.raw`\b(?:${monthName}[\s-]+${ordinal}|${ordinal}[\s-]+(?:of\s+)?${monthName})(?:,?[\s-]+${year})?\b`,
  'gi',
);
const compact = '(?:[01]\\d|2[0-3])[0-5]\\d';
const hours = new RegExp(String.raw`\b${compact}\s*\p{Pd}\s*${compact}\b`, 'gu');
const amount = String.raw`\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?`;
const codes = Intl.supportedValuesOf('currency').join('|');
const currency = String.raw`(?:\p{Sc}|\b(?:${codes}|[Rr]s\.?|[Dd]hs?)(?!\p{L}))`;
const price = new RegExp(
  String.raw`${currency}\s*${amount}\b|\b${amount}\s*(?:${currency}|%|per\s*cent\b)`,
  'gu',
);

// Keep the existing safeguards for glued labels (Tel800555) and for
// explicitly labelled short codes. Ordinary digit runs never need a label.
const phoneCue =
  /\b(?:(?:calls?|ring|dial|phone|telephone|tel|ph|mobile|mob|cell|fax|whats[\s-]?app|hotline|helpline|landline|sms|text|contact|toll[\s-]?free)(?=\b|\d)(?:\.?\s*no\b\.?)?|[tmp]\s*:)/iu;
export const directCue = new RegExp(
  phoneCue.source + String.raw`(?:\s+(?:us|me|on|at|number|no|is)){0,3}[\s(.:#=\p{Pd}]*$`,
  'iu',
);

// Look in both directions on the decoded source, before any exception can
// hide the label. Count number groups too, so a country prefix or an
// alternative in a short list cannot hide a clock-shaped phone number.
const gap = String.raw`[^\p{L}\d]*(?:[\p{L}\d]+[^\p{L}\d]+){0,4}`;
const leftCue = new RegExp(phoneCue.source + gap + '$', 'iu');
const rightCue = new RegExp('^' + gap + phoneCue.source, 'iu');
function phoneLabelAfter(text: string, end: number) {
  const after = text.slice(end, end + 160);
  return !/^\)?[.!?]\s/.test(after) && rightCue.test(after);
}

export function nearPhoneLabel(text: string, start: number, end: number) {
  // Don't let a directory entry bleed into the next sentence. Keep dots
  // in abbreviations such as "Tel. No." and "Reg. No." intact.
  const before = text
    .slice(Math.max(0, start - 160), start)
    .split(/(?<=\d)[.!?]\s+/)
    .at(-1)!;
  return leftCue.test(before) || phoneLabelAfter(text, end);
}

export function flowPhoneText(text: string) {
  const protect = (token: string) => '#'.repeat(token.length);
  const barrier = (token: string, offset: number) =>
    nearPhoneLabel(text, offset, offset + token.length) ? token : protect(token);
  // Keep adjoining hours separate from a complete phone. A country prefix
  // alone is not a complete phone, and "or" introduces a second number.
  const clock = (token: string, offset: number) => {
    const before = text.slice(Math.max(0, offset - 80), offset);
    if (
      /(?:\d[.\s\p{Pd}]*){4}\d\s*\(?\s*$/u.test(before) &&
      !phoneLabelAfter(text, offset + token.length)
    )
      return protect(token);
    return barrier(token, offset);
  };
  return (
    text
      .replace(date, barrier)
      .replace(writtenDate, barrier)
      .replace(hours, clock)
      .replace(/\b(?:[01]?\d|2[0-3])\.[0-5]\d\s*\p{Pd}\s*(?:[01]?\d|2[0-3])\.[0-5]\d\b/gu, clock)
      .replace(/\b(?:24\s*\/\s*7|(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[ap]m)?)\b/gi, protect)
      .replace(
        /(?<!\d[.\p{Pd}])\b(?:[01]?\d|2[0-3])\s*\p{Pd}\s*(?:[01]?\d|2[0-3])(?:\s*[ap]m)?\b(?![.\p{Pd}]\d)/giu,
        clock,
      )
      .replace(/\b(?:0?[1-9]|1[0-2])\s*[ap]m\b/gi, protect)
      .replace(price, barrier)
      .replace(
        /\b(?:licen[cs]e|trade|reg(?:istration)?|cr|trn)[.:\s#-]*(?:no\.?|number)?[\s:#-]*\d{5,}\b/gi,
        barrier,
      )
      .replace(
        /\b(?:[\p{L}]+\d[\p{L}\d]*|\d+\p{L}+|(?:INV|REF)-\d+|[A-Z]{1,6}-(?:19|20)\d\d)\b/giu,
        (id, offset) => (phoneCue.test(id) || /^(?:x|ext)\d/i.test(id) ? id : barrier(id, offset)),
      )
      .replace(/\b(?:19|20)\d\d\s*\p{Pd}\s*(?:19|20)\d\d\b/gu, barrier)
      // A final group such as the 2079 in 651.2079 isn't a standalone year.
      .replace(/(?<![\d+][.\s/-])\b(?:19|20)\d\d\b(?![.\s/-]\d)/g, barrier)
  );
}
