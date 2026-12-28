import { decodeHTML, decodeHTMLStrict } from 'entities';
import { Parser } from 'htmlparser2';
import { collectPhoneDigits, directoryPhone, flowPhoneSpans } from './flow-numbers';
import { streetAddresses } from './flow-address';
import { contactLinks } from './visible-text';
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
  inboxPhones?: ReadonlySet<string>;
}

// The inbox has no structured phone field. Keep only digit candidates from
// this lead's messages locally, including numbers in signatures.
export function flowPrivacy(db: DB, lead: Lead): ProviderPrivacy {
  const privacy = providerPrivacy(db, lead);
  const inboxPhones = new Set<string>();
  const messages = db.prepare(
    'SELECT from_name, subject, body FROM incoming_messages WHERE project_id=? AND lead_id=?',
  );
  for (const row of messages.iterate(lead.project_id, lead.id) as Iterable<Record<string, string>>) {
    for (const field of Object.values(row))
      collectPhoneDigits(detectionText(flowLayout(field), true).text, inboxPhones, 5);
  }
  const submissions = db
    .prepare(
      "SELECT DISTINCT contact_phone FROM campaign_submissions WHERE project_id=? AND lead_id=? AND contact_phone<>'' AND erased_at IS NULL",
    )
    .pluck()
    .all(lead.project_id, lead.id) as string[];
  return {
    ...privacy,
    phones: [...privacy.phones, ...submissions],
    maskShortPhones: true,
    inboxPhones,
  };
}

// Use the parser's text offsets so comments, declarations and tags (including
// quoted '>' characters) become gaps even in a second, percent-decoded pass.
function stripMarkup(text: string, gap: (part: string, offset: number) => string, maskLinks = false) {
  if (!text.includes('<')) return text;
  const links = maskLinks ? contactLinks() : undefined;
  let result = '';
  let cursor = 0;
  let silent = false;
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        links?.open(name, attrs, result.length);
        if (name === 'script' || name === 'style') silent = true;
      },
      onclosetag(name) {
        if (links) result = links.close(name, result);
        if (name === 'script' || name === 'style') silent = false;
      },
      ontext(data) {
        if (silent) return;
        if (cursor < parser.startIndex) result += gap(text.slice(cursor, parser.startIndex), cursor);
        result += data;
        cursor = parser.endIndex + 1;
      },
    },
    { decodeEntities: false },
  );
  parser.end(text);
  if (cursor < text.length) result += gap(text.slice(cursor), cursor);
  return result;
}

// Fold layout before any Flow detector runs. Only tighten numeric separators,
// so a full stop between sentences cannot turn prose into a domain name.
const layoutSpace = /[\s\u0085]+/gu;
const formatChars = /\p{Cf}/gu;
// The final period of p.m. belongs to the clock, not the gap before a phone.
const numericGap = /(?<=\p{Nd}|(?<!\p{L})[ap]\.?m\.?(?!\.))\s*(?:[-–—./•]\s*)+(?=\p{Nd})/giu;
const tightenGap = (gap: string) => gap.replace(/\s/g, '');
// Keep one character per gap until the clause check. A phone can span
// lines, but a word on the next line does not qualify the previous one.
const foldSpace = (gap: string) =>
  /[\r\n\u0085\u2028\u2029]/u.test(gap) ? '\n' : gap.includes('\t') ? '\t' : gap.includes('\v') ? '\v' : ' ';
// Raw HTML excerpts can arrive independently of the page's evidenceText.
const markupGap = (gap: string) =>
  /<\/?(?:tr|li)\b/i.test(gap) ? '\n' : /<\/?(?:div|h[1-6]|p|br)\b/i.test(gap) ? '\t' :
    /<\/?(?:td|th)\b/i.test(gap) ? '\v' : ' ';
function flowLayout(value: string) {
  for (let pass = 0; pass < 3 && value.includes('&'); pass++) {
    const decoded = decodeHTML(value);
    if (decoded === value) break;
    value = decoded;
  }
  return stripMarkup(value.replace(formatChars, ''), markupGap, true)
    .replace(layoutSpace, foldSpace)
    .replace(numericGap, tightenGap);
}

// Unicode decimal digits occur in contiguous groups of ten, starting at zero.
function decimalDigit(char: string) {
  const code = char.codePointAt(0)!;
  if (code <= 57) return char;
  let first = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(first - 1))) first--;
  return String((code - first) % 10);
}

// NFKC covers superscripts and ordinary circled digits. The negative,
// double-circled and dingbat sets have no compatibility decomposition.
const circledDigits = new Map(
  Array.from('⓿❶❷❸❹❺❻❼❽❾🄋➀➁➂➃➄➅➆➇➈🄌➊➋➌➍➎➏➐➑➒⓿⓵⓶⓷⓸⓹⓺⓻⓼⓽', (digit, i) =>
    [digit, String(i % 10)] as const,
  ),
);
function foldUnicode(value: string) {
  return value
    .normalize('NFKC')
    .replace(/\p{Nd}/gu, decimalDigit)
    .replace(/\p{No}/gu, (digit) => circledDigits.get(digit) ?? digit);
}

// Test before NFKC, which can turn a modifier into an ordinary letter.
// Default_Ignorable_Code_Point includes all four Hangul fillers.
const proseLetter = /^(?![\p{Lm}\p{Default_Ignorable_Code_Point}])\p{L}/u;

// Decode for detection only. Each normalized code unit points back to the
// original span, including nested percent escapes and compatibility characters.
function detectionText(raw: string, numeric = false) {
  let text = raw;
  let start: number[] | undefined;
  let end: number[] | undefined;
  const transform = (
    pattern: RegExp | typeof stripMarkup,
    decode: (part: string, offset: number, source: string) => string,
  ) => {
    const starts: number[] = [],
      ends: number[] = [];
    let cursor = 0;
    const copy = (until: number) => {
      for (; cursor < until; cursor++) {
        starts.push(start?.[cursor] ?? cursor);
        ends.push(end?.[cursor] ?? cursor + 1);
      }
    };
    const replace = (part: string, offset: number) => {
      const replacement = decode(part, offset, text);
      if (replacement === part) return part;
      copy(offset);
      cursor = offset + part.length;
      for (let i = 0; i < replacement.length; i++) {
        starts.push(start?.[offset] ?? offset);
        ends.push(end?.[cursor - 1] ?? cursor);
      }
      return replacement;
    };
    const next =
      typeof pattern === 'function' ? pattern(text, replace) : text.replace(pattern, replace);
    if (next === text) return;
    copy(text.length);
    start = starts;
    end = ends;
    text = next;
  };
  const normalize = () => {
    transform(/[^\x00-\x7f]\p{M}*|[\x00-\x7f]\p{M}+/gu, (part) => {
      const folded = foldUnicode(part);
      // A symbol between digits remains a separator even when its
      // compatibility form spells letters (for example, ™ becomes TM).
      return numeric && !proseLetter.test(part) && /\p{L}/u.test(folded) ? ' ' : folded;
    });
  };
  normalize();
  for (let pass = 0; pass < 3; pass++) {
    const before = text;
    transform(/\\u0040/gi, () => '@');
    transform(
      /%(?:f[0-4](?:%[89ab][\da-f]){3}|e[\da-f](?:%[89ab][\da-f]){2}|[cd][\da-f]%[89ab][\da-f]|[\da-f]{2})/gi,
      (part, offset) => {
        // In numeric copy a percent can be a separator. Never turn 123%456
        // into 123E6. Still decode escaped digits such as %30%38%30%30.
        if (numeric && /^%\d\d$/.test(part)) {
          const left = text.slice(Math.max(0, offset - 3), offset);
          if (part === '%20' && /\d{3}$/.test(left) && /^\d{2}/.test(text.slice(offset + 3)))
            return ' ';
          if (!/^%3\d$/.test(part) || (/\d$/.test(left) && !/^%[\da-f]{2}$/i.test(left)))
            return part;
        }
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
    normalize();
  }
  if (numeric) {
    // Percent escapes and nested entities can introduce more layout.
    transform(formatChars, () => '');
    transform(stripMarkup, markupGap);
    transform(layoutSpace, foldSpace);
    transform(numericGap, tightenGap);
    return { text, start, end };
  }
  // Decode first so an escaped combining mark and its base occupy one span.
  // Leave the source (including its accent form) intact outside redactions.
  transform(/[^\x00-\x7f]\p{M}*|[\x00-\x7f]\p{M}+/gu, (part) =>
    part
      .normalize('NFC')
      .normalize('NFKD')
      .replace(/[\p{M}\p{Cf}]/gu, '')
      .replace(/[ßẞ]/gu, 'ss'),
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

export function providerScreen(
  privacy?: ProviderPrivacy,
  acceptPhone?: (number: string, preceding: string) => boolean,
) {
  const decode = (s: string) => (privacy?.maskShortPhones ? flowLayout(s) : s);
  const normalize = (s: string) => detectionText(decode(s)).text;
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
  const phoneNumber = /(?:\+\s*)?(?:\((?=\d{2,4}\)))?\p{Nd}(?:[\s()./\u00b7\p{Pd}]*\p{Nd}){6,}/gu;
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
    privacy?.maskShortPhones ? /\bmailto:[^\s<>]+/gi : /\b(?:mailto|tel):[^\s<>]+/gi,
    address,
  ];
  const phonePatterns = new Set<RegExp>();
  if (!privacy?.maskShortPhones) phonePatterns.add(phoneNumber);
  const known = new Set(privacy?.inboxPhones);
  for (const phone of privacy?.phones ?? []) {
    const number = detectionText(decode(phone || ''), privacy?.maskShortPhones);
    if (privacy?.maskShortPhones) {
      // Structured phones take precedence even for very short saved numbers.
      collectPhoneDigits(number.text, known, 1);
      continue;
    }
    const digits = number.text.replace(/\D/g, '');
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

  return (
    raw: string,
    redact: (
      original: string,
      offset: number,
      normalized: string,
      phone: boolean,
      context: { layout: string; street: boolean },
    ) => string = () => '[redacted]',
    field?: 'profile_url' | 'flow_blocks',
  ) => {
    // Flow sends decoded copy. Other projections retain exact source offsets.
    raw = decode(raw);
    const { text, start, end } = detectionText(raw);
    const formText = formValueText(raw, text, start);
    // Locate URLs before decoding so escaped spaces stay inside their URL.
    const urls = [...raw.matchAll(/\b(?:https?:\/\/|www\.|internal:)[^\s<>"]+/gi)];
    type Span = [start: number, end: number, street?: boolean];
    const spans: Span[] = [];
    if (privacy?.maskShortPhones) {
      const numbers = /[%\\&\u0080-\uffff]/.test(raw)
        ? detectionText(raw, true)
        : { text, start, end };
      // The numeric decoder retains ambiguous percent escapes. Also check
      // decoded words, so a percent-encoded space cannot hide a street.
      for (const [i, j] of streetAddresses(numbers.text))
        spans.push([numbers.start?.[i] ?? i, numbers.end?.[j - 1] ?? j, true]);
      if (raw.includes('%') && text !== numbers.text)
        for (const [i, j] of streetAddresses(text))
          spans.push([start?.[i] ?? i, end?.[j - 1] ?? j, true]);
      for (const [i, j] of flowPhoneSpans(numbers.text.replaceAll('\v', '\t'), known))
        spans.push([numbers.start?.[i] ?? i, numbers.end?.[j - 1] ?? j]);
    }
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
      const source = phonePatterns.has(pattern) ? formText : text;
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
        if (pattern === phoneNumber && acceptPhone) {
          // Carry a telephone label across a list of numbers, stopping at prose.
          if (previousEnd < 0 || i - previousEnd > 100 ||
              !phoneSeparator.test(source.slice(previousEnd, i))) {
            before = source.slice(Math.max(0, i - 100), i);
          }
          if (!acceptPhone(match[0], before)) {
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
    const merged: Span[] = [];
    for (const [i, j, street] of spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
      const prior = merged.at(-1);
      if (prior && i < prior[1]) {
        prior[1] = Math.max(prior[1], j);
        prior[2] ||= street;
      } else merged.push([i, j, street]);
    }
    let out = '',
      cursor = 0;
    for (const [i, j, street = false] of merged) {
      const original = raw.slice(i, j);
      const normalized = privacy?.maskShortPhones ? detectionText(original, true).text : original;
      const phone = !!privacy?.maskShortPhones &&
        directoryPhone(normalized, raw.slice(Math.max(0, i - 40), i));
      out += raw.slice(cursor, i) + redact(original, i, normalized, phone, { layout: raw, street });
      cursor = j;
    }
    const result = out + raw.slice(cursor);
    if (!privacy?.maskShortPhones) return result;
    const layout = foldUnicode(result).replaceAll('\v', ' ');
    return field === 'flow_blocks' ? layout : layout.replaceAll('\t', ' ');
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
