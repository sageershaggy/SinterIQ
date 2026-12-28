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
  /\b(?:call|dial|phone|telephone|tel|mobile|cell|fax|whats[\s-]?app|hotline|helpline|landline|sms|text|contact|toll[\s-]?free)(?=\b|\d)/iu;
export const directCue = new RegExp(
  phoneCue.source + String.raw`(?:\s+(?:us|me|on|at|number|no|is)){0,3}[\s(.:#=\p{Pd}]*$`,
  'iu',
);

export function flowPhoneText(text: string) {
  const barrier = (token: string) => '#'.repeat(token.length);
  return (
    text
      .replace(date, barrier)
      .replace(writtenDate, barrier)
      .replace(hours, barrier)
      .replace(/\b(?:[01]?\d|2[0-3])\.[0-5]\d\s*\p{Pd}\s*(?:[01]?\d|2[0-3])\.[0-5]\d\b/gu, barrier)
      .replace(/\b(?:24\s*\/\s*7|(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[ap]m)?)\b/gi, barrier)
      .replace(
        /(?<!\d\p{Pd})\b(?:[01]?\d|2[0-3])\s*\p{Pd}\s*(?:[01]?\d|2[0-3])(?:\s*[ap]m)?\b(?!\p{Pd}\d)/giu,
        barrier,
      )
      .replace(/\b(?:0?[1-9]|1[0-2])\s*[ap]m\b/gi, barrier)
      .replace(price, barrier)
      .replace(
        /\b(?:(?:licen[cs]e|trade|reg(?:istration)?)[.:\s#-]*(?:no\.?|number)?|no\.)[\s:#-]*\d{5,}\b/gi,
        barrier,
      )
      .replace(
        /\b(?:[\p{L}]+\d[\p{L}\d]*|\d+\p{L}+|(?:INV|REF)-\d+|[A-Z]{1,6}-(?:19|20)\d\d)\b/giu,
        (id) => (phoneCue.test(id) || /^(?:x|ext)\d/i.test(id) ? id : barrier(id)),
      )
      .replace(/\b(?:19|20)\d\d\s*\p{Pd}\s*(?:19|20)\d\d\b/gu, barrier)
      // A final group such as the 2079 in 651.2079 isn't a standalone year.
      .replace(/(?<![\d+][.\s/-])\b(?:19|20)\d\d\b(?![.\s/-]\d)/g, barrier)
  );
}
