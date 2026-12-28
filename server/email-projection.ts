import { decodeHTMLStrict } from 'entities';
import { webUrl } from './validation';
import { contactNames, namesPerson } from './person-record';
import type { DB } from './database';
import type { Lead } from '../shared/types';
import type { BrandVoiceKit } from '../shared/brand-voice';

export function providerKit(kit: BrandVoiceKit) {
  return {
    tone_rules: kit.tone_rules,
    proof_points: kit.proof_points.map(({ claim }) => ({ claim })),
    banned_phrases: kit.banned_phrases,
  };
}

export function providerPrivacy(db: DB, lead: Lead) {
  const names = contactNames(db, lead);
  if (namesPerson(lead, names)) names.push(lead.name);
  const phones = db
    .prepare('SELECT phone FROM lead_contacts WHERE project_id=? AND lead_id=?')
    .pluck()
    .all(lead.project_id, lead.id) as string[];
  const senders = db
    .prepare(
      "SELECT DISTINCT from_name FROM incoming_messages WHERE project_id=? AND lead_id=? AND from_name<>''",
    )
    .pluck()
    .all(lead.project_id, lead.id) as string[];
  return {
    names: [...names, ...senders],
    phones: [lead.contact_phone, lead.company_phone, ...phones],
    literals: [lead.company_linkedin, lead.address],
    notes: lead.notes || '',
  };
}

export interface ProviderPrivacy {
  names: string[];
  phones: string[];
  notes: string;
  literals?: string[];
  maskShortPhones?: boolean;
}

// Unicode decimal digits occur in contiguous groups of ten, starting at zero.
function decimalDigit(char: string) {
  const code = char.codePointAt(0)!;
  if (code <= 57) return char;
  let first = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(first - 1))) first--;
  return String((code - first) % 10);
}

// Decode for detection only. Each normalized code unit points back to the
// original span, including nested percent escapes and compatibility characters.
function detectionText(raw: string) {
  let text = raw;
  let start: number[] | undefined;
  let end: number[] | undefined;
  const transform = (pattern: RegExp, decode: (part: string) => string) => {
    const starts: number[] = [],
      ends: number[] = [];
    let cursor = 0;
    const copy = (until: number) => {
      for (; cursor < until; cursor++) {
        starts.push(start?.[cursor] ?? cursor);
        ends.push(end?.[cursor] ?? cursor + 1);
      }
    };
    const next = text.replace(pattern, (part: string, offset: number) => {
      const replacement = decode(part);
      if (replacement === part) return part;
      copy(offset);
      cursor = offset + part.length;
      for (let i = 0; i < replacement.length; i++) {
        starts.push(start?.[offset] ?? offset);
        ends.push(end?.[cursor - 1] ?? cursor);
      }
      return replacement;
    });
    if (next === text) return;
    copy(text.length);
    start = starts;
    end = ends;
    text = next;
  };
  for (let pass = 0; pass < 3; pass++) {
    const before = text;
    transform(/\\u0040/gi, () => '@');
    transform(/[\uff01-\uff5e]/gu, (c) => c.normalize('NFKC'));
    transform(
      /%(?:f[0-4](?:%[89ab][\da-f]){3}|e[\da-f](?:%[89ab][\da-f]){2}|[cd][\da-f]%[89ab][\da-f]|[\da-f]{2})/gi,
      (part) => {
        try {
          return decodeURIComponent(part);
        } catch {
          return part;
        }
      },
    );
    transform(/&(?:[a-z][a-z0-9]{1,31}|#(?:x[\da-f]{1,8}|\d{1,8}));/gi, (entity) => {
      const decoded = decodeHTMLStrict(entity);
      return decoded === entity ? decodeHTMLStrict(entity.toLowerCase()) : decoded;
    });
    if (before === text) break;
  }
  // Decode first so an escaped combining mark and its base occupy one span.
  // Leave the source (including its accent form) intact outside redactions.
  transform(/[^\x00-\x7f]\p{M}*|[\x00-\x7f]\p{M}+/gu, (part) =>
    part
      .normalize('NFC')
      .normalize('NFKD')
      .replace(/[\p{M}\p{Cf}]/gu, '')
      .replace(/[ßẞ]/gu, 'ss')
      .replace(/\p{Nd}/gu, decimalDigit),
  );
  return { text, start, end };
}

// Form spaces affect phone and saved literal matching. Keep one code unit per separator so
// matches use the same raw offsets as the other detectors. An escaped space
// belongs to the value, whereas a literal space ends the URL in running text.
function formValueText(raw: string, text: string, start?: number[]) {
  if (!text.includes('+')) return text;
  let inQuery = false;
  let valueStart = -1;
  return text.replace(/[?&#=+\s<>"]/g, (char, i: number) => {
    const original = raw[start?.[i] ?? i];
    // A question mark inside a value and escaped delimiters are data.
    if ((!inQuery && (char === '?' || char === '&')) || (char === '&' && original === '&')) {
      inQuery = true;
      valueStart = -1;
    } else if (/[#\s<>"]/.test(original)) {
      inQuery = false;
      valueStart = -1;
    } else if (inQuery && char === '=' && valueStart < 0) {
      valueStart = i + 1;
    } else if (char === '+' && valueStart >= 0 && i > valueStart) {
      // Preserve the initial + of an international number.
      return ' ';
    }
    return char;
  });
}

// Only continue a labelled list across separators or a short line description.
// In particular, a product label or another query parameter ends the list.
const phoneSeparator = /^\s*(?:\((?:office|main|mobile|work|home|direct|cell|fax)\)\s*)?(?:[,;|](?:\s*(?:or|and|&))?|or|and|&)\s*$/i;
const phoneExtension = /^\s*[,;]?\s*\(?\s*(?:ext(?:ension)?\.?|x)\s*[:.#=]?\s*\d{1,6}\b\)?/i;
const phoneCue = /\b(?:call|dial|phone|telephone|tel|mobile|cell|fax|whats[\s-]?app|hotline|helpline|landline|sms|text|contact|toll[\s-]?free)(?=\b|\d)/iu;
const directCue = new RegExp(
  phoneCue.source + String.raw`(?:\s+(?:us|me|on|at|number|no|is)){0,3}[\s(.:#=\p{Pd}]*$`,
  'iu',
);
const nearbyCue = new RegExp(phoneCue.source + '.{0,40}$', 'isu');

// Keep adjacent dates, opening times and case IDs out of a digit run. Use
// equal-length barriers so matches still map back to the original text.
function flowPhoneText(text: string) {
  const barrier = (token: string) => '#'.repeat(token.length);
  return text
    .replace(/\b\d{4}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])\b/g, barrier)
    .replace(/\b(?:0?[1-9]|[12]\d|3[01])[-/.](?:0?[1-9]|1[0-2])[-/.](?:19|20)\d\d\b/g, barrier)
    .replace(/\b(?:19|20)\d\d\s*\p{Pd}\s*(?:19|20)\d\d\b/gu, barrier)
    .replace(/\b(?:[01]?\d|2[0-3])\.[0-5]\d\s*\p{Pd}\s*(?:[01]?\d|2[0-3])\.[0-5]\d\b/gu, barrier)
    .replace(/\b(?:24\s*\/\s*7|(?:[01]?\d|2[0-3]):[0-5]\d|\d{1,2}\s*[ap]m)\b/gi, barrier)
    .replace(/\b[a-z]{1,4}(?:\d{1,6}|-(?:19|20)\d\d)\b/gi, (id) =>
      phoneCue.test(id) || /^(?:x|ext)\d/i.test(id) ? id : barrier(id),
    );
}

export function providerScreen(
  privacy?: ProviderPrivacy,
  acceptPhone?: (number: string, preceding: string) => boolean,
) {
  const normalize = (s: string) => detectionText(s).text;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = new Set<string>();
  const full = new Set<string>();
  for (const name of privacy?.names ?? []) {
    const words = normalize(name || '').match(/[\p{L}\p{N}]+/gu) ?? [];
    for (const word of words) if (word.length >= 2) parts.add(escape(word));
    const addFull = (tokens: string[]) => {
      if (tokens.length < 2) return;
      // Short initials need actual separators, or "I. N." would mask "in".
      const short = tokens.join('').length < 4;
      const separator = '[\\s._+’\\x27\\p{Pd}]' + (short ? '+' : '*');
      const pattern = tokens.map(escape).join(separator);
      full.add(short ? '(?<!\\p{L})' + pattern + '(?!\\p{L})' : pattern);
    };
    addFull(words);
    const honorific = /^(?:mr|ms|mrs|miss|dr|prof|professor|sir|herr|frau)$/i;
    for (let i = 0; honorific.test(words[i] ?? ''); i++) addFull(words.slice(i + 1));
  }
  const namePattern = parts.size
    ? new RegExp('(?<!\\p{L})(?:' + [...parts].join('|') + ')(?!\\p{L})', 'giu')
    : null;
  const fullNamePattern = full.size ? new RegExp([...full].join('|'), 'giu') : null;
  const phoneNumber = privacy?.maskShortPhones
    ? /(?:\+\s*)?(?:\((?=\d{2,4}\)))?\d(?:[\s()./+·\p{Pd}]*\d){2,}/gu
    : /(?:\+\s*)?(?:\((?=\d{2,4}\)))?\p{Nd}(?:[\s()./\u00b7\p{Pd}]*\p{Nd}){6,}/gu;
  // Horizontal spaces only around dots so sentence periods and line breaks are never swallowed.
  const h = '[ \\t\\u00a0]';
  const address = new RegExp(
    '(?:' +
      `(?<![\\p{L}\\p{N},]${h}*)(?<![\\p{L}\\p{N}_+-])` +
      `(?:[\\p{Ll}\\p{N}][^\\s<>@,;()/?=&:.]{0,127}(?:${h}*\\.${h}*[\\p{L}\\p{N}_+-]+)+` +
      `|\\p{Lu}(?:${h}*\\.${h}*[\\p{L}\\p{N}_+-]+)+` +
      `|\\p{Lu}[\\p{L}\\p{N}_+-]{1,127}(?:${h}*\\.${h}*\\p{Lu}[\\p{L}\\p{N}_+-]*)+)` +
      `|[^\\s<>@,;()/?=&:.]{1,128}(?:(?:\\.|${h}+\\.${h}*)[\\p{L}\\p{N}_+-]+)*` +
    ')' +
    `${h}*(?:\\r?\\n${h}*)?@${h}*(?:\\r?\\n${h}*)?` +
    '[\\p{L}\\p{N}_-]+' +
    `(?:(?:\\.|${h}+\\.${h}*|\\.${h}+(?=[a-z]{2,24}(?![\\p{L}\\p{N}_:-])))[\\p{L}\\p{N}_-]+)*`,
    'gu',
  );
  const linkedIn = /(?<![\w.-])(?:https?:\/\/)?(?:[\w-]+\.)*linkedin\.com\/(?:company|in|pub|profile\/view)\b[^\s<>"')]+/gi;
  const patterns = [
    linkedIn,
    privacy?.maskShortPhones ? /(?:\bmailto:|(?<=\btel:))[^\s<>]+/gi : /\b(?:mailto|tel):[^\s<>]+/gi,
    address,
  ];
  const phonePatterns = new Set([phoneNumber]);
  for (const phone of privacy?.phones ?? []) {
    const digits = normalize(phone || '').replace(/\D/g, '');
    if (digits.length >= 5)
      phonePatterns.add(new RegExp(digits.split('').join('[\\s()./\\u00b7\\p{Pd}]*'), 'gu'));
  }
  const formLiterals: RegExp[] = [];
  for (const value of [privacy?.notes, ...(privacy?.literals ?? [])]) {
    const literal = normalize(value || '').trim();
    if (!literal) continue;
    const words = literal.split(/\s+/);
    const pattern = new RegExp(words.map(escape).join('\\s+'), 'giu');
    patterns.push(pattern);
    if (words.length > 1) formLiterals.push(pattern);
  }
  if (namePattern) patterns.push(namePattern);
  if (fullNamePattern) patterns.push(fullNamePattern);
  patterns.push(...phonePatterns);

  return (raw: string, redact: (original: string) => string = () => '[redacted]', field?: 'profile_url') => {
    const { text, start, end } = detectionText(raw);
    const formText = formValueText(raw, text, start);
    const phoneText = privacy?.maskShortPhones ? flowPhoneText(formText) : formText;
    // Locate URLs before decoding so escaped spaces stay inside their URL.
    const urls = [...raw.matchAll(/\b(?:https?:\/\/|www\.|internal:)[^\s<>"]+/gi)];
    const spans: [number, number][] = [];
    // Also check the regular text below. A literal + can be significant in a saved value.
    if (formText !== text) {
      for (const pattern of formLiterals) {
        for (const match of formText.matchAll(pattern)) {
          const i = match.index;
          const j = i + match[0].length;
          spans.push([start?.[i] ?? i, end?.[j - 1] ?? j]);
        }
      }
    }
    // Only a whole personal profile in a contact export gets the exception.
    const slug = field === 'profile_url'
      ? /^https?:\/\/(?:[\w-]+\.)*linkedin\.com\/in\/([\p{L}\p{N}_.-]+)\/?$/iu.exec(text.trim())?.[1]
      : undefined;
    const identifierStart = slug && /\p{L}/u.test(slug) ? text.lastIndexOf(slug) : Infinity;
    for (const pattern of patterns) {
      if (pattern === linkedIn && slug) continue;
      if (pattern === address && !text.includes('@')) continue;
      const source =
        pattern === phoneNumber ? phoneText : phonePatterns.has(pattern) ? formText : text;
      let previousEnd = -1;
      let before = '';
      for (const match of source.matchAll(pattern)) {
        const i = match.index;
        let originalStart = start?.[i] ?? i;
        if (pattern === namePattern || pattern === fullNamePattern) {
          const url = urls.find(
            (u) => originalStart >= u.index && originalStart < u.index + u[0].length,
          );
          if (url) {
            if (/^internal:/i.test(url[0])) continue;
            if (pattern === namePattern) {
              const prefix = normalize(url[0].slice(0, originalStart - url.index));
              // A surname alone may be the company domain. Always mask full names.
              if (!/[/?#]/.test(prefix.replace(/^https?:\/\//i, ''))) continue;
              const after = end?.[i + match[0].length - 1] ?? i + match[0].length;
              if (
                /[?&]$/.test(prefix) &&
                raw[after] === '=' &&
                /^(?:lang|date|time|type|ref|utm_source|utm_campaign)$/i.test(match[0])
              ) continue;
            }
          }
        }
        if (pattern === phoneNumber && /^\d{4}-\d\d-\d\d$/.test(match[0])) continue;
        // A run of digits in a named slug can be a profile ID. Saved phone
        // patterns still apply, as do generic checks on phone-only slugs.
        if (pattern === phoneNumber && i >= identifierStart && /^\d+$/.test(match[0])) continue;
        // A labelled room or desk number can run into the phone after form
        // decoding. Keep the label only when a full number follows it.
        if (pattern === phoneNumber && source[i - 1] === '#' &&
            /\b(?:desk|room|suite|unit)\s*#$/i.test(source.slice(Math.max(0, i - 24), i))) {
          const prefix = /^\d{1,4}\s+(?=(?:\D*\d){7})/.exec(match[0]);
          if (prefix) {
            const phoneStart = i + prefix[0].length;
            originalStart = start?.[phoneStart] ?? phoneStart;
          }
        }
        let j = i + match[0].replace(/[.,;:!?]+$/, '').length;
        if (pattern === phoneNumber && (acceptPhone || privacy?.maskShortPhones)) {
          // Carry a telephone label across a list of numbers, stopping at prose.
          if (previousEnd < 0 || i - previousEnd > 100 ||
              !phoneSeparator.test(source.slice(previousEnd, i))) {
            before = source.slice(Math.max(0, i - 100), i);
          }
          if (privacy?.maskShortPhones && !match[0].startsWith('+')) {
            const digits = match[0].replace(/\D/g, '').length;
            // Extensions and very short codes need a direct label. For local
            // numbers allow a department, punctuation or an alternative first.
            if (digits < 5 && (/^(?:19|20)\d\d$/.test(match[0]) || !directCue.test(before)))
              continue;
            if (digits >= 5 && digits < 7 && !nearbyCue.test(before)) continue;
          }
          if (acceptPhone && !acceptPhone(match[0], before)) {
            previousEnd = -1;
            continue;
          }
          // Include the extension in this redaction so the next separator follows it.
          const extension = phoneExtension.exec(source.slice(j, j + 40));
          if (extension) j += extension[0].length;
          previousEnd = j;
        }
        spans.push([originalStart, end?.[j - 1] ?? j]);
      }
    }
    const merged: [number, number][] = [];
    for (const [i, j] of spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
      const prior = merged.at(-1);
      if (prior && i < prior[1]) prior[1] = Math.max(prior[1], j);
      else merged.push([i, j]);
    }
    let out = '',
      cursor = 0;
    for (const [i, j] of merged) {
      out += raw.slice(cursor, i) + redact(raw.slice(i, j));
      cursor = j;
    }
    return out + raw.slice(cursor);
  };
}

// These are server-defined identifiers and validated enums in the projections.
const identifiers = new Set([
  'key',
  'question_key',
  'angle',
  'reply_category',
  'greeting_style',
  'fit_band',
  'source',
]);
export function screenDraftInput<T extends object>(input: T, privacy?: ProviderPrivacy): T {
  const screen = providerScreen(privacy);
  return JSON.parse(
    JSON.stringify(input, function (key, value) {
      if (typeof value !== 'string') return value;
      // Only the top-level, server-supplied workspace link is trusted.
      if (this === input && key === 'booking_link' && webUrl.safeParse(value).success) return value;
      if (identifiers.has(key) && /^[a-z][a-z0-9_-]*$/i.test(value)) return value;
      if (Array.isArray(this) && this === (input as { merge_fields?: unknown }).merge_fields)
        return value;
      return screen(value);
    }),
  );
}

// Preserve timestamps and generated ids even when their digits resemble a phone.
const notText = /^(?:\d{4}-\d\d-\d\d(?:[T ][\d:.]+(?:Z|[+-]\d\d:?\d\d)?)?|[\da-f-]{32,})$/i;
const generic = providerScreen();

/** Screen copied company details in free text without hiding a city-only location. */
export function companyContactScreen(
  { address, company_linkedin, city, country }: Pick<Lead, 'address' | 'company_linkedin' | 'city' | 'country'>,
  phones: string[] = [],
) {
  if (!address && !company_linkedin && !phones.length) return generic;
  const places = [city, country].map((s) => s.trim().toLowerCase());
  const literals = [address, company_linkedin].filter(
    (s) => s && !places.includes(s.trim().toLowerCase()),
  );
  return providerScreen({ names: [], notes: '', literals, phones });
}

export function screenContactText(value: unknown, screen = generic) {
  return typeof value === 'string' && !notText.test(value) ? screen(value) : value;
}

export function exportProfile(value: string, screen = generic) {
  // Export the personal page without tracking or contact-bearing query/fragment data.
  // The screen still checks the decoded path for embedded contacts.
  const page = value.split(/[?#]/, 1)[0];
  return screen(/^https?:\/\/(?:[\w-]+\.)*linkedin\.com\/in\//i.test(page) ? page : value, undefined, 'profile_url');
}
