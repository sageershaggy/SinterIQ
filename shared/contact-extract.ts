/**
 * Pure, offline contact extractor for scraped company HTML pages.
 *
 * Extracts emails, phone numbers, LinkedIn URLs and key people from raw HTML without making
 * network requests, invoking AI, or using third-party HTML parsers. All scanning is linear-time
 * to stay fast on multi-megabyte crawls and never throws on malformed markup.
 */

import {
  checkEmail,
  checkPhone,
  emailDomain,
  maxEmailLength,
  maxPhoneLength,
  siteDomain,
} from './contact-check';

export interface ExtractPage {
  url: string;
  html: string;
}

export interface FoundValue {
  value: string;
  page: string;
  how: string;
}

export interface FoundPerson {
  name: string;
  title: string;
  page: string;
}

export interface ExtractResult {
  emails: FoundValue[];
  phones: FoundValue[];
  linkedin: FoundValue[];
  people: FoundPerson[];
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  commat: '@',
  period: '.',
  colon: ':',
  semi: ';',
  plus: '+',
  hyphen: '-',
  dash: '-',
  ndash: '-',
  mdash: '-',
  lpar: '(',
  rpar: ')',
  lsqb: '[',
  rsqb: ']',
  lcub: '{',
  rcub: '}',
  sol: '/',
  lowbar: '_',
  num: '#',
  percnt: '%',
  copy: '©',
  reg: '®',
  trade: '™',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  bull: '•',
  middot: '·',
};

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'dd',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'label',
  'li',
  'main',
  'nav',
  'ol',
  'option',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

const SECTION_BOUNDARY_CLOSE_TAGS = new Set([
  'article',
  'aside',
  'footer',
  'form',
  'header',
  'li',
  'main',
  'nav',
  'ol',
  'section',
  'table',
  'tr',
  'ul',
]);

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/** Extra placeholders & asset suffixes beyond shared/contact-check.ts. */
const EXTRA_PLACEHOLDER_LOCAL =
  /^(?:you|yourname|your\.name|first\.last|firstname\.lastname|placeholder|nobody|username|someone)$/i;
const EXTRA_PLACEHOLDER_DOMAIN =
  /(?:^|\.)(?:example\.(?:com|org|net)|example|invalid|test|localhost|wixpress\.com|sentry\.io|sentry-next\.wixpress\.com|sentry\.wixpress\.com)$/i;
const ASSET_EXTENSION =
  /\.(?:png|jpe?g|gif|svg|webp|ico|avif|bmp|tiff?|woff2?|ttf|eot|mp4|mp3|zip|map|css|js|pdf|docx?)$/i;
const LOW_PRIORITY_LOCAL =
  /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce|unsubscribe|abuse|webmaster|privacy|gdpr|dpo|legal|compliance)$/i;

/** Country name / ISO code -> international calling code (used only as a ranking/dedup hint). */
const COUNTRY_CALLING_CODES: Record<string, string> = {
  ae: '971',
  uae: '971',
  'united arab emirates': '971',
  au: '61',
  australia: '61',
  at: '43',
  austria: '43',
  be: '32',
  belgium: '32',
  br: '55',
  brazil: '55',
  ca: '1',
  canada: '1',
  ch: '41',
  switzerland: '41',
  cn: '86',
  china: '86',
  de: '49',
  germany: '49',
  dk: '45',
  denmark: '45',
  es: '34',
  spain: '34',
  fi: '358',
  finland: '358',
  fr: '33',
  france: '33',
  gb: '44',
  uk: '44',
  'united kingdom': '44',
  'great britain': '44',
  england: '44',
  scotland: '44',
  wales: '44',
  hk: '852',
  'hong kong': '852',
  ie: '353',
  ireland: '353',
  il: '972',
  israel: '972',
  in: '91',
  india: '91',
  it: '39',
  italy: '39',
  jp: '81',
  japan: '81',
  kr: '82',
  'south korea': '82',
  mx: '52',
  mexico: '52',
  my: '60',
  malaysia: '60',
  nl: '31',
  netherlands: '31',
  no: '47',
  norway: '47',
  nz: '64',
  'new zealand': '64',
  pl: '48',
  poland: '48',
  pt: '351',
  portugal: '351',
  qa: '974',
  qatar: '974',
  sa: '966',
  'saudi arabia': '966',
  se: '46',
  sweden: '46',
  sg: '65',
  singapore: '65',
  tr: '90',
  turkey: '90',
  us: '1',
  usa: '1',
  'united states': '1',
  'united states of america': '1',
  za: '27',
  'south africa': '27',
};

const PEOPLE_PATH_RE = /(?:team|about|leadership|management|founder|people|contact)/i;

const NON_NAME_WORDS = new Set([
  'about',
  'account',
  'address',
  'all',
  'bio',
  'biography',
  'blog',
  'board',
  'call',
  'careers',
  'ceo',
  'cfo',
  'chief',
  'click',
  'cmo',
  'co',
  'committee',
  'company',
  'connect',
  'consulting',
  'contact',
  'coo',
  'cookie',
  'cookies',
  'copyright',
  'corp',
  'council',
  'cto',
  'department',
  'director',
  'directors',
  'division',
  'email',
  'enterprises',
  'executive',
  'executives',
  'faq',
  'follow',
  'founder',
  'founders',
  'general',
  'get',
  'global',
  'group',
  'head',
  'headquarters',
  'help',
  'here',
  'holdings',
  'home',
  'inc',
  'industries',
  'international',
  'jobs',
  'join',
  'leadership',
  'learn',
  'limited',
  'linkedin',
  'llc',
  'login',
  'ltd',
  'management',
  'manager',
  'managers',
  'managing',
  'marketing',
  'meet',
  'message',
  'more',
  'news',
  'office',
  'offices',
  'our',
  'owner',
  'partner',
  'partners',
  'people',
  'phone',
  'plc',
  'policy',
  'president',
  'press',
  'pricing',
  'privacy',
  'products',
  'profile',
  'read',
  'reserved',
  'rights',
  'sales',
  'send',
  'senior',
  'service',
  'services',
  'sign',
  'solutions',
  'staff',
  'support',
  'systems',
  'team',
  'technologies',
  'terms',
  'the',
  'touch',
  'twitter',
  'view',
  'your',
]);

const NAME_PARTICLES = new Set(['al', 'bin', 'da', 'de', 'del', 'della', 'di', 'la', 'le', 'van', 'von']);

const TITLE_PROSE_WORDS =
  /\b(?:is|are|was|were|has|have|had|will|would|can|could|should|our|your|my|his|her|their|we|he|she|they|this|that|these|those|contact|reach|call|email|speak|talk|meet|join|click|read|learn|please|today|here|there|with|from|into|about|over|under|years|experience|leads|leading|works|working|joined|founded)\b/i;

const TITLE_MATCH_RE =
  /\b(?:CEO|CTO|CFO|COO|CMO|Co-?founder|Founder|Managing Director|General Manager|Marketing Manager|Sales Manager|Head of [A-Za-z][A-Za-z0-9&/-]*(?: [A-Za-z][A-Za-z0-9&/-]*){0,3}|Director|Owner|President|Partner|Manager)\b/i;

const LINKEDIN_BAD_SLUGS = new Set([
  'company',
  'feed',
  'home',
  'in',
  'login',
  'mycompany',
  'share',
  'sharing',
  'signup',
]);

function urlPath(raw: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '/';
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      return new URL(trimmed).pathname || '/';
    }
    if (trimmed.startsWith('/')) {
      return new URL(trimmed, 'https://placeholder.invalid').pathname || '/';
    }
    const beforeSlash = trimmed.split('/')[0] ?? '';
    if (beforeSlash.includes('.') && !beforeSlash.includes(' ')) {
      return new URL('https://' + trimmed).pathname || '/';
    }
    return new URL('/' + trimmed, 'https://placeholder.invalid').pathname || '/';
  } catch {
    const clean = trimmed.split(/[?#]/)[0] || '/';
    return clean.startsWith('/') ? clean : '/' + clean;
  }
}

export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,15}));/g, (full, dec, hex, name) => {
    if (dec) {
      const code = Number.parseInt(dec, 10);
      if (code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
      return full;
    }
    if (hex) {
      const code = Number.parseInt(hex, 16);
      if (code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
      return full;
    }
    const mapped = NAMED_ENTITIES[String(name).toLowerCase()];
    return mapped ?? full;
  });
}

function safeDecodeURIComponent(value: string): string {
  if (!value.includes('%')) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Linear-time removal of HTML comments, <script> blocks and <style> blocks.
 * Replaces removed regions with a space so neighbouring tokens never glue together.
 */
function stripIgnoredBlocks(page: string): string {
  // The one letter that grows in lower case, which would shift every position after it.
  const html = page.replace(/\u0130/g, 'I');
  const lower = html.toLowerCase();
  const len = html.length;
  const out: string[] = [];
  let cursor = 0;
  let search = 0;

  while (search < len) {
    const lt = lower.indexOf('<', search);
    if (lt === -1) break;

    if (lower.startsWith('<!--', lt)) {
      out.push(html.slice(cursor, lt), ' ');
      const end = lower.indexOf('-->', lt + 4);
      if (end === -1) {
        cursor = len;
        break;
      }
      cursor = end + 3;
      search = cursor;
      continue;
    }

    let tag: 'script' | 'style' | null = null;
    if (lower.startsWith('<script', lt)) {
      const ch = lower[lt + 7];
      if (ch === '>' || ch === '/' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        tag = 'script';
      }
    } else if (lower.startsWith('<style', lt)) {
      const ch = lower[lt + 6];
      if (ch === '>' || ch === '/' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        tag = 'style';
      }
    }

    if (tag) {
      out.push(html.slice(cursor, lt), ' ');
      const openEnd = lower.indexOf('>', lt + tag.length + 1);
      if (openEnd === -1) {
        cursor = len;
        break;
      }
      if (html[openEnd - 1] === '/') {
        cursor = openEnd + 1;
        search = cursor;
        continue;
      }
      const closeMarker = '</' + tag;
      let closePos = lower.indexOf(closeMarker, openEnd + 1);
      while (closePos !== -1) {
        const after = lower[closePos + closeMarker.length];
        if (
          after === '>' ||
          after === ' ' ||
          after === '\t' ||
          after === '\n' ||
          after === '\r'
        ) {
          break;
        }
        closePos = lower.indexOf(closeMarker, closePos + closeMarker.length);
      }
      if (closePos === -1) {
        cursor = len;
        break;
      }
      const closeEnd = lower.indexOf('>', closePos + closeMarker.length);
      if (closeEnd === -1) {
        cursor = len;
        break;
      }
      cursor = closeEnd + 1;
      search = cursor;
      continue;
    }

    search = lt + 1;
  }

  if (cursor < len) out.push(html.slice(cursor));
  return out.join('');
}

/**
 * Strip HTML tags to plain text in linear time using `<[^<>]*>`, preserving block boundaries
 * as newlines and decoding HTML entities.
 */
function htmlToText(cleanHtml: string): string {
  const tag = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)(?:[^a-zA-Z0-9:<>-][^<>]*)?>/g;
  const replaced = cleanHtml.replace(tag, (_m, name) => {
    const lower = String(name).toLowerCase();
    if (lower === 'wbr') return '';
    return BLOCK_TAGS.has(lower) ? '\n' : ' ';
  });
  return decodeHtmlEntities(replaced);
}

/** Extract all href attribute values from cleaned HTML. */
function extractHrefs(cleanHtml: string): string[] {
  const hrefs: string[] = [];
  const re = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleanHtml)) !== null) {
    const raw = match[1] ?? match[2] ?? match[3] ?? '';
    if (raw) hrefs.push(decodeHtmlEntities(raw).trim());
  }
  return hrefs;
}

// ---------------------------------------------------------------------------
// Emails
// ---------------------------------------------------------------------------

interface EmailCandidate {
  value: string;
  page: string;
  how: 'mailto link' | 'text' | 'hidden as [at]';
  ownDomain: boolean;
  lowPriority: boolean;
  order: number;
}

const EMAIL_HOW_RANK: Record<EmailCandidate['how'], number> = {
  'mailto link': 0,
  text: 1,
  'hidden as [at]': 2,
};

function isEmailLocalChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 46 || // .
    code === 33 || // !
    code === 35 || // #
    code === 36 || // $
    code === 37 || // %
    code === 38 || // &
    code === 39 || // '
    code === 42 || // *
    code === 43 || // +
    code === 45 || // -
    code === 47 || // /
    code === 61 || // =
    code === 63 || // ?
    code === 94 || // ^
    code === 95 || // _
    code === 96 || // `
    code === 123 || // {
    code === 124 || // |
    code === 125 || // }
    code === 126 // ~
  );
}

function isDomainChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 45 || // -
    code === 46 // .
  );
}

function validateAndNormaliseEmail(
  raw: string,
  companyWebsite: string,
  companyHost: string,
): { email: string; ownDomain: boolean; lowPriority: boolean } | null {
  const candidate = raw.trim();
  if (candidate.length > maxEmailLength + 4) return null; // allow enclosing punctuation
  const cleaned = candidate
    .replace(/^[<("']+|[>)"'.,;:]+$/g, '')
    .toLowerCase();
  if (!cleaned) return null;
  if (ASSET_EXTENSION.test(cleaned)) return null;

  const checked = checkEmail(cleaned, companyWebsite);
  if (!checked.ok) return null;

  const atIdx = cleaned.indexOf('@');
  if (atIdx <= 0) return null;
  const local = cleaned.slice(0, atIdx);
  const domain = emailDomain(cleaned);
  if (!domain) return null;
  if (EXTRA_PLACEHOLDER_LOCAL.test(local)) return null;
  if (EXTRA_PLACEHOLDER_DOMAIN.test(domain)) return null;

  const ownDomain =
    Boolean(checked.ownDomain) ||
    Boolean(companyHost && (domain === companyHost || domain.endsWith('.' + companyHost)));

  return {
    email: cleaned,
    ownDomain,
    lowPriority: LOW_PRIORITY_LOCAL.test(local),
  };
}

function decodeDots(window: string) {
  return window
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?[\[({<] ?dot ?[\])}>] ?| dot /gi, '.');
}

function extractEmailsFromPage(
  hrefs: string[],
  text: string,
  page: string,
  companyWebsite: string,
  companyHost: string,
  out: Map<string, EmailCandidate>,
  nextOrder: () => number,
) {
  function record(raw: string, how: EmailCandidate['how']) {
    const valid = validateAndNormaliseEmail(raw, companyWebsite, companyHost);
    if (!valid) return;
    const existing = out.get(valid.email);
    if (!existing) {
      out.set(valid.email, {
        value: valid.email,
        page,
        how,
        ownDomain: valid.ownDomain,
        lowPriority: valid.lowPriority,
        order: nextOrder(),
      });
    } else if (EMAIL_HOW_RANK[how] < EMAIL_HOW_RANK[existing.how]) {
      existing.how = how;
      existing.page = page;
    }
  }

  // 1. mailto: links
  for (const href of hrefs) {
    if (!/^mailto:/i.test(href)) continue;
    const body = href.slice(7).split(/[?#]/)[0] ?? '';
    const decoded = safeDecodeURIComponent(body);
    for (const part of decoded.split(/[,;]/)) {
      if (part.trim()) record(part, 'mailto link');
    }
  }

  // 2. Plain text addresses (anchor on '@' with indexOf for guaranteed O(N) speed)
  let atPos = text.indexOf('@');
  while (atPos !== -1) {
    let start = atPos;
    const minStart = Math.max(0, atPos - 64);
    while (start > minStart && isEmailLocalChar(text.charCodeAt(start - 1))) {
      start--;
    }
    let end = atPos + 1;
    const maxEnd = Math.min(text.length, atPos + maxEmailLength);
    while (end < maxEnd && isDomainChar(text.charCodeAt(end))) {
      end++;
    }
    // Reject a token that extends past either limit instead of recording a fragment.
    if (
      start < atPos &&
      end > atPos + 1 &&
      !isEmailLocalChar(text.charCodeAt(start - 1)) &&
      !isDomainChar(text.charCodeAt(end))
    ) {
      let local = text.slice(start, atPos);
      let domain = text.slice(atPos + 1, end);
      while (local.startsWith('.') || local.startsWith('-')) local = local.slice(1);
      while (domain.endsWith('.') || domain.endsWith('-')) domain = domain.slice(0, -1);
      if (local && domain && domain.includes('.')) {
        record(local + '@' + domain, 'text');
      }
    }
    atPos = text.indexOf('@', atPos + 1);
  }

  // 3. Obfuscated addresses: [at]/(at)/{at}/<at> or bare " at " with spelled-out " dot "
  // Only try a bare "at" at the start of a whitespace run.
  const atTokenRe = /[\[\(\{<][ \t]*at[ \t]*[\]\)\}>]|(?<![ \t])[ \t]+at[ \t]+/gi;
  let match: RegExpExecArray | null;
  while ((match = atTokenRe.exec(text)) !== null) {
    const token = match[0];
    const isBracketed = !/^[ \t]/.test(token);
    const leftWindow = text.slice(Math.max(0, match.index - 80), match.index);
    const rightStart = match.index + token.length;
    const rightWindow = text.slice(rightStart, Math.min(text.length, rightStart + 140));

    // Decode only these small windows, then validate the address once in checkEmail.
    const left = decodeDots(leftWindow);
    const local = /(?:^|[^a-z0-9._%+-])([a-z0-9][a-z0-9._%+-]{0,63}) ?$/i.exec(left)?.[1];
    if (!local) continue;
    const right = rightWindow.replace(/^[ \t]+/, '');
    const domain = /^[a-z0-9-]+(?:\.[a-z0-9-]+){1,4}/i.exec(decodeDots(right))?.[0];
    if (!domain) continue;
    // In prose like "visit us at acme.com" the domain was already literal.
    if (!isBracketed && right.startsWith(domain)) continue;
    record(local + '@' + domain, 'hidden as [at]');
  }
}

// ---------------------------------------------------------------------------
// Phones
// ---------------------------------------------------------------------------

interface PhoneCandidate {
  value: string;
  page: string;
  how: 'tel link' | 'text';
  international: boolean;
  matchesCountry: boolean;
  order: number;
}

const PHONE_CUE_RE =
  /(?:\b(?:phone|telephone|tel|call|calling|mobile|mob|cell|whatsapp|contact|office|hotline|switchboard|direct\s*(?:line|dial|tel|phone|number))\b|(?:^|[\s|,•·/-])(?:T|M|P)\s*[:.])/gi;

const PHONE_REJECT_BEFORE_RE =
  /\b(?:vat|gst|trn|tin|ein|abn|acn|iban|bic|swift|sort\s*code|account\s*(?:no|num|number)|reg(?:istration)?(?:\s*(?:no|num|number))?|registered(?:\s*(?:no|num|number|in))?|company\s*(?:no|num|number|reg|id)|co\.?\s*no\.?|cr(?:\s*(?:no|num|number))?|commercial\s*reg(?:istration)?|tax\s*(?:id|no|num|number)|licen[cs]e\s*(?:no|num|number)|duns|d-u-n-s|siret|siren|hrb|hra|kvk|uid|cif|nif|fax|post\s*code|postcode|postal\s*code|zip(?:\s*code)?|eircode|pin\s*code|plz|order\s*(?:no|num|number|#)|invoice\s*(?:no|num|number|#)|ref(?:erence)?\s*(?:no|num|number|#)|sku|serial|model\s*(?:no|num|number|#)|part\s*(?:no|num|number|#)|item\s*(?:no|num|number|#)|price|cost|total|usd|gbp|eur|aed|sar|cad|aud|chf|inr)\b/gi;

const PHONE_REJECT_AFTER_RE =
  /^[ \t]*(?:\(?\s*(?:vat|gst|trn|reg|fax|usd|gbp|eur|aed|sar|cad|aud|chf|kg|mm|cm|km|px|mb|gb)\b|%)/i;

const CURRENCY_PREFIX_RE = /(?:[£$€¥₹]|(?:USD|GBP|EUR|AED|SAR|CAD|AUD|CHF|INR))[ \t]*$/i;

const US_STATE_PREFIX_RE =
  /(?:,|\s)(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)[ \t]+$/;

const callingCodes = [...new Set(Object.values(COUNTRY_CALLING_CODES))];

export function internationalPrefix(digits: string) {
  return callingCodes.find((code) => digits.startsWith(code));
}

export function countryCallingCode(country: string): string {
  const key = (country ?? '').trim().toLowerCase().replace(/\./g, '');
  return COUNTRY_CALLING_CODES[key] ?? '';
}

function hasBalancedParens(value: string): boolean {
  let depth = 0;
  let pairs = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '(') {
      depth++;
      pairs++;
      if (depth > 1 || pairs > 2) return false;
    } else if (ch === ')') {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function looksLikeDateOrYearRange(raw: string): boolean {
  const trimmed = raw.trim();
  // Year range: 1998-2024, 2020 - 2026
  const yr = /^(19|20)\d{2}[ \t]*-[ \t]*(19|20)\d{2}$/.exec(trimmed);
  if (yr) return true;

  // ISO date: YYYY-MM-DD or YYYY.MM.DD
  const ymd = /^((?:19|20)\d{2})[-.](0?[1-9]|1[0-2])[-.](0?[1-9]|[12]\d|3[01])$/.exec(trimmed);
  if (ymd) return true;

  // DMY / MDY: DD-MM-YYYY, DD.MM.YYYY, MM-DD-YYYY
  const dmy = /^(\d{1,2})[-.](\d{1,2})[-.]((?:19|20)\d{2})$/.exec(trimmed);
  if (dmy) {
    const a = Number(dmy[1]);
    const b = Number(dmy[2]);
    if ((a >= 1 && a <= 31 && b >= 1 && b <= 12) || (a >= 1 && a <= 12 && b >= 1 && b <= 31)) {
      return true;
    }
  }

  // Compact YYYYMMDD
  if (/^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(trimmed)) {
    return true;
  }

  return false;
}

function looksLikePriceOrDecimal(raw: string): boolean {
  // Single dot with 2 fractional digits (e.g. 12345.99)
  return /^\d{5,}\.\d{2}$/.test(raw.trim());
}

function lastMatchEnd(re: RegExp, text: string): number {
  re.lastIndex = 0;
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  return last;
}

function firstMatchIndex(re: RegExp, text: string): number {
  re.lastIndex = 0;
  const m = re.exec(text);
  return m ? m.index : -1;
}

function phoneDedupKey(cleaned: string, hintCode: string): string {
  // Collapse trunk '(0)' after international prefix, e.g. +44 (0) 20 7946 0123 -> +44 20 7946 0123
  const noTrunkZero = cleaned.replace(/^(\+\d{1,3}|00\d{1,3})[ \t]*\(0\)/, '$1');
  let digits = noTrunkZero.replace(/\D/g, '');
  if (digits.startsWith('00') && digits.length >= 9) {
    digits = digits.slice(2);
  }
  if (hintCode && !cleaned.startsWith('+') && !cleaned.startsWith('00')) {
    if (digits.startsWith('0') && digits.length >= 8 && digits.length <= 12) {
      return hintCode + digits.slice(1);
    }
    if (hintCode === '1' && digits.length === 10 && !digits.startsWith('0') && !digits.startsWith('1')) {
      return '1' + digits;
    }
  }
  return digits;
}

function cleanPhoneDisplay(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^[.\-]+|[.\-]+$/g, '')
    .trim();
}

function extractPhonesFromPage(
  hrefs: string[],
  text: string,
  page: string,
  hintCode: string,
  out: Map<string, PhoneCandidate>,
  nextOrder: () => number,
) {
  function record(raw: string, how: 'tel link' | 'text') {
    if (raw.length > maxPhoneLength) return;
    const cleaned = cleanPhoneDisplay(raw);
    if (!cleaned) return;
    if (!/^[+\d\s().-]+$/.test(cleaned)) return;
    if (!hasBalancedParens(cleaned)) return;
    if (looksLikeDateOrYearRange(cleaned)) return;
    if (looksLikePriceOrDecimal(cleaned)) return;

    const digits = cleaned.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return;
    if (/^0+$/.test(digits)) return;
    if (!checkPhone(cleaned).ok) return;

    const international = cleaned.startsWith('+') || cleaned.startsWith('00');
    const canonicalDigits = phoneDedupKey(cleaned, hintCode);
    const matchesCountry = Boolean(
      hintCode && international && canonicalDigits.startsWith(hintCode),
    );

    const existing = out.get(canonicalDigits);
    if (!existing) {
      out.set(canonicalDigits, {
        value: cleaned,
        page,
        how,
        international,
        matchesCountry,
        order: nextOrder(),
      });
    } else {
      const betterHow = how === 'tel link' && existing.how !== 'tel link';
      const sameHowBetterFormat =
        how === existing.how && international && !existing.international;
      if (betterHow) {
        existing.how = how;
        existing.page = page;
        if (international || !existing.international) {
          existing.value = cleaned;
          existing.international = international;
          existing.matchesCountry = matchesCountry;
        }
      } else if (sameHowBetterFormat) {
        existing.value = cleaned;
        existing.international = international;
        existing.matchesCountry = matchesCountry;
      }
    }
  }

  // 1. tel: links
  for (const href of hrefs) {
    if (!/^tel:/i.test(href)) continue;
    const body = href.slice(4).split(/[;?#]/)[0] ?? '';
    const decoded = safeDecodeURIComponent(body);
    record(decoded, 'tel link');
  }

  // 2. Numbers in text within ~40 chars of phone cue words
  const candidateRe =
    /(?<![A-Za-z0-9])(?:\+[ \t]?)?(?:\(\d{1,5}\)|\d)(?:[0-9().-]| (?! )){5,24}\d(?![A-Za-z0-9])/g;
  let match: RegExpExecArray | null;
  while ((match = candidateRe.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    const end = start + raw.length;

    const before = text.slice(Math.max(0, start - 45), start);
    const rawAfter = text.slice(end, Math.min(text.length, end + 40));
    const afterNl = rawAfter.indexOf('\n');
    const after = afterNl === -1 ? rawAfter : rawAfter.slice(0, afterNl);

    // Reject prices/currency immediately before or after
    if (CURRENCY_PREFIX_RE.test(before)) continue;
    if (PHONE_REJECT_AFTER_RE.test(after)) continue;

    // Reject US ZIP+4 (e.g. 94105-1234) unless international or leading 0
    if (/^[1-9]\d{4}-\d{4}$/.test(raw.trim())) {
      if (
        US_STATE_PREFIX_RE.test(before) ||
        /\b(?:zip|postal|postcode|address|street|st\.?|ave\.?|road|rd\.?|blvd|suite|box)\b/i.test(
          before,
        )
      ) {
        continue;
      }
      // Even without explicit state/address words, 5-4 without +/0 is almost always ZIP+4
      continue;
    }

    // Check cue proximity and reject labels (VAT, GST, TRN, reg, company no, CR, postcode, fax)
    const beforeCuePos = lastMatchEnd(PHONE_CUE_RE, before);
    const beforeRejectPos = lastMatchEnd(PHONE_REJECT_BEFORE_RE, before);
    const afterCuePos = firstMatchIndex(PHONE_CUE_RE, after);

    // If a reject label (like VAT/GST/TRN/Company No/Postcode) appears closer before the number
    // than any phone cue word, reject it!
    if (beforeRejectPos !== -1 && beforeRejectPos > beforeCuePos) {
      continue;
    }

    // Require a phone cue within ~45 chars before or ~40 chars after
    if (beforeCuePos === -1 && afterCuePos === -1) {
      continue;
    }

    // If the only cue is AFTER the number, make sure no reject label preceded it
    if (beforeCuePos === -1 && beforeRejectPos !== -1) {
      continue;
    }

    record(raw, 'text');
  }
}

// ---------------------------------------------------------------------------
// LinkedIn
// ---------------------------------------------------------------------------

interface LinkedInCandidate {
  value: string;
  page: string;
  how: 'link' | 'text';
  kind: 'company' | 'in';
  order: number;
}

function normaliseLinkedIn(raw: string): { url: string; kind: 'company' | 'in' } | null {
  if (raw.length > 2048) return null;
  let end = raw.length;
  while (end && /[\s.,;:)>\]"']/.test(raw[end - 1])) end--;
  const cleaned = raw.slice(0, end).trimStart();
  const m =
    /^(?:https?:\/\/|\/\/)?(?:[a-z0-9-]+\.)?linkedin\.com\/(company|in)\/([^/?#\s"'<>]+)/i.exec(
      cleaned,
    );
  if (!m) return null;
  const kind = m[1].toLowerCase() as 'company' | 'in';
  const slug = m[2].replace(/\/+$/, '');
  if (!slug || LINKEDIN_BAD_SLUGS.has(slug.toLowerCase())) return null;
  return {
    url: `https://www.linkedin.com/${kind}/${slug}`,
    kind,
  };
}

function extractLinkedInFromPage(
  hrefs: string[],
  text: string,
  page: string,
  out: Map<string, LinkedInCandidate>,
  nextOrder: () => number,
) {
  function record(raw: string, how: 'link' | 'text') {
    const norm = normaliseLinkedIn(raw);
    if (!norm) return;
    const key = norm.url.toLowerCase();
    const existing = out.get(key);
    if (!existing) {
      out.set(key, {
        value: norm.url,
        page,
        how,
        kind: norm.kind,
        order: nextOrder(),
      });
    } else if (how === 'link' && existing.how !== 'link') {
      existing.how = how;
      existing.page = page;
    }
  }

  for (const href of hrefs) {
    if (href.toLowerCase().includes('linkedin.com/')) {
      record(href, 'link');
    }
  }

  if (text.toLowerCase().includes('linkedin.com/')) {
    const textRe =
      /(?<![a-z0-9-])(?:https?:\/\/)?(?:[a-z0-9-]+\.)?linkedin\.com\/(?:company|in)\/[^\s"'<>?#]+/gi;
    let match: RegExpExecArray | null;
    while ((match = textRe.exec(text)) !== null) {
      record(match[0], 'text');
    }
  }
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

interface HtmlChunk {
  text: string;
  start: number;
  end: number;
  closeTags: number;
  openTags: number;
  crossedSection: boolean;
}

function isCapitalisedNameWord(word: string, isMiddle: boolean): boolean {
  if (!word) return false;
  if (isMiddle && NAME_PARTICLES.has(word.toLowerCase())) return true;
  // Single middle initial like "J." or "J"
  if (isMiddle && /^[A-Z\u00C0-\u00DE]\.?$/.test(word)) return true;
  // Capitalised word with at least one lowercase letter (supports hyphens & apostrophes like O'Brien, Jean-Luc, McDonald)
  if (!/^[A-Z\u00C0-\u00D6\u00D8-\u00DE]/.test(word)) return false;
  if (!/[a-z\u00DF-\u00F6\u00F8-\u00FF]/.test(word)) return false;
  return /^[A-Z\u00C0-\u00D6\u00D8-\u00DE][A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF'’-]{1,28}$/.test(
    word,
  );
}

function isValidPersonName(raw: string): boolean {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned || cleaned.length > 60) return false;
  if (/[0-9@:/|&?!()[\]{}.,;]/.test(cleaned.replace(/\b[A-Z]\./g, ''))) return false;
  if (TITLE_MATCH_RE.test(cleaned)) return false;

  const words = cleaned.split(' ');
  if (words.length < 2 || words.length > 4) return false;

  let capitalisedCount = 0;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const isMiddle = i > 0 && i < words.length - 1;
    if (!isCapitalisedNameWord(word, isMiddle)) return false;
    const bare = word.replace(/\.$/, '').toLowerCase();
    if (NON_NAME_WORDS.has(bare)) return false;
    if (/^[A-Z\u00C0-\u00D6\u00D8-\u00DE]/.test(word)) capitalisedCount++;
  }
  return capitalisedCount >= 2;
}

function stripSurroundingSeparators(raw: string): string {
  return raw
    .trim()
    .replace(/^[,|:/•·—–\-\s]+|[,|:/•·—–\-\s]+$/g, '')
    .replace(/\s+/g, ' ');
}

function isValidTitle(raw: string): boolean {
  if (raw.length > 160) return false;
  const cleaned = stripSurroundingSeparators(raw);
  if (!cleaned || cleaned.length > 80) return false;
  const words = cleaned.split(' ');
  if (words.length > 10) return false;
  if (/[.!?]/.test(cleaned.replace(/\b(?:Co|Sr|Jr|St|Dr)\./gi, ''))) return false;
  if (TITLE_PROSE_WORDS.test(cleaned)) return false;
  return TITLE_MATCH_RE.test(cleaned);
}

function isPunctuationBridge(text: string): boolean {
  return /^[,|:/•·—–-]+$/.test(text.trim());
}

/**
 * Tokenise cleaned HTML linearly into non-empty text chunks, recording the tag distance
 * between consecutive chunks so we only pair names and titles in the same small HTML block.
 */
function tokeniseHtmlChunks(cleanHtml: string): HtmlChunk[] {
  const chunks: HtmlChunk[] = [];
  const len = cleanHtml.length;
  let pos = 0;
  let closeTags = 0;
  let openTags = 0;
  let crossedSection = false;

  while (pos < len) {
    const lt = cleanHtml.indexOf('<', pos);
    const textEnd = lt === -1 ? len : lt;

    if (textEnd > pos) {
      const decoded = decodeHtmlEntities(cleanHtml.slice(pos, textEnd))
        .replace(/\s+/g, ' ')
        .trim();
      if (decoded) {
        if (isPunctuationBridge(decoded)) {
          // Punctuation bridge like "—" or "|" between inline tags does not break adjacency
        } else {
          chunks.push({
            text: decoded,
            start: pos,
            end: textEnd,
            closeTags,
            openTags,
            crossedSection,
          });
          closeTags = 0;
          openTags = 0;
          crossedSection = false;
        }
      }
    }

    if (lt === -1) break;
    const nextChar = cleanHtml[lt + 1];
    if (!nextChar || !/[a-zA-Z/!?]/.test(nextChar)) {
      pos = lt + 1;
      continue;
    }
    const gt = cleanHtml.indexOf('>', lt + 1);
    if (gt === -1) break;

    const rawTag = cleanHtml.slice(lt + 1, gt).trim();
    if (rawTag && !rawTag.startsWith('!') && !rawTag.startsWith('?')) {
      const closing = rawTag.startsWith('/');
      const selfClosing = rawTag.endsWith('/');
      const nameMatch = /^\/?\s*([a-zA-Z][a-zA-Z0-9:-]*)/.exec(rawTag);
      const tagName = nameMatch ? nameMatch[1].toLowerCase() : '';

      if (tagName === 'hr') {
        crossedSection = true;
      } else if (tagName && !VOID_TAGS.has(tagName) && !selfClosing) {
        if (closing) {
          closeTags++;
          if (SECTION_BOUNDARY_CLOSE_TAGS.has(tagName)) {
            crossedSection = true;
          }
        } else {
          openTags++;
        }
      }
    }

    pos = gt + 1;
  }

  return chunks;
}

function tryPairWithinSingleText(text: string): { name: string; title: string } | null {
  const parts = text
    .split(/\s*(?:,|—|–|\||:|•|·|\/| - )\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2 || parts.length > 3) return null;

  const first = parts[0];
  const rest = parts.slice(1).join(', ');
  if (isValidPersonName(first) && isValidTitle(rest)) {
    return { name: first, title: rest };
  }
  const last = parts[parts.length - 1];
  const init = parts.slice(0, -1).join(', ');
  if (isValidTitle(init) && isValidPersonName(last)) {
    return { name: last, title: init };
  }
  return null;
}

function extractPeopleFromPage(
  cleanHtml: string,
  page: string,
  seen: Set<string>,
  people: FoundPerson[],
) {
  if (people.length >= 10) return;
  if (!PEOPLE_PATH_RE.test(page)) return;

  const chunks = tokeniseHtmlChunks(cleanHtml);
  const consumed = new Uint8Array(chunks.length);

  function addPerson(name: string, title: string) {
    if (people.length >= 10) return;
    const cleanName = stripSurroundingSeparators(name);
    const cleanTitle = stripSurroundingSeparators(title);
    const key = cleanName.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    people.push({ name: cleanName, title: cleanTitle, page });
  }

  for (let i = 0; i < chunks.length && people.length < 10; i++) {
    if (consumed[i]) continue;
    const current = chunks[i];

    // 1. Same element: e.g. "Jane Smith, Managing Director" or "CEO: Jane Smith"
    const inlinePair = tryPairWithinSingleText(current.text);
    if (inlinePair) {
      consumed[i] = 1;
      addPerson(inlinePair.name, inlinePair.title);
      continue;
    }

    // 2. Adjacent elements in the same small HTML block
    if (i + 1 >= chunks.length || consumed[i + 1]) continue;
    const next = chunks[i + 1];
    if (next.crossedSection) continue;
    if (next.start - current.end > 300) continue;
    if (next.closeTags > 2 || next.openTags > 2) continue;

    if (isValidPersonName(current.text) && isValidTitle(next.text)) {
      consumed[i] = 1;
      consumed[i + 1] = 1;
      addPerson(current.text, next.text);
    } else if (isValidTitle(current.text) && isValidPersonName(next.text)) {
      consumed[i] = 1;
      consumed[i + 1] = 1;
      addPerson(next.text, current.text);
    }
  }
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export function extractContacts(
  pages: ExtractPage[],
  company: { website: string; country: string },
): ExtractResult {
  const empty: ExtractResult = { emails: [], phones: [], linkedin: [], people: [] };
  if (!Array.isArray(pages) || pages.length === 0) return empty;

  try {
    const website = typeof company?.website === 'string' ? company.website : '';
    const country = typeof company?.country === 'string' ? company.country : '';
    const companyHost = siteDomain(website);
    const hintCode = countryCallingCode(country);

    const emailMap = new Map<string, EmailCandidate>();
    const phoneMap = new Map<string, PhoneCandidate>();
    const linkedinMap = new Map<string, LinkedInCandidate>();
    const peopleSeen = new Set<string>();
    const people: FoundPerson[] = [];

    let seq = 0;
    const nextOrder = () => seq++;

    for (const entry of pages) {
      if (!entry || typeof entry.html !== 'string' || !entry.html) continue;
      const page = urlPath(entry.url);
      const cleanHtml = stripIgnoredBlocks(entry.html);
      if (!cleanHtml.trim()) continue;

      const hrefs = extractHrefs(cleanHtml);
      const text = htmlToText(cleanHtml);

      extractEmailsFromPage(hrefs, text, page, website, companyHost, emailMap, nextOrder);
      extractPhonesFromPage(hrefs, text, page, hintCode, phoneMap, nextOrder);
      extractLinkedInFromPage(hrefs, text, page, linkedinMap, nextOrder);
      extractPeopleFromPage(cleanHtml, page, peopleSeen, people);
    }

    const emails: FoundValue[] = Array.from(emailMap.values())
      .sort((a, b) => {
        if (a.ownDomain !== b.ownDomain) return a.ownDomain ? -1 : 1;
        if (a.lowPriority !== b.lowPriority) return a.lowPriority ? 1 : -1;
        if (EMAIL_HOW_RANK[a.how] !== EMAIL_HOW_RANK[b.how]) {
          return EMAIL_HOW_RANK[a.how] - EMAIL_HOW_RANK[b.how];
        }
        return a.order - b.order;
      })
      .map(({ value, page, how }) => ({ value, page, how }));

    const phones: FoundValue[] = Array.from(phoneMap.values())
      .sort((a, b) => {
        if (a.how !== b.how) return a.how === 'tel link' ? -1 : 1;
        if (a.matchesCountry !== b.matchesCountry) return a.matchesCountry ? -1 : 1;
        if (a.international !== b.international) return a.international ? -1 : 1;
        return a.order - b.order;
      })
      .map(({ value, page, how }) => ({ value, page, how }));

    const linkedin: FoundValue[] = Array.from(linkedinMap.values())
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'company' ? -1 : 1;
        if (a.how !== b.how) return a.how === 'link' ? -1 : 1;
        return a.order - b.order;
      })
      .map(({ value, page, how }) => ({ value, page, how }));

    return { emails, phones, linkedin, people };
  } catch {
    return empty;
  }
}

/** The page without what a visitor never sees. One pass, whatever the page holds. */
export function withoutComments(html: string) {
  const out: string[] = [];
  let from = 0;
  for (let at = html.indexOf('<!--'); at >= 0; at = html.indexOf('<!--', from)) {
    out.push(html.slice(from, at));
    const end = html.indexOf('-->', at + 4);
    if (end < 0) return out.join(' ');
    from = end + 3;
  }
  return out.join(' ') + html.slice(from);
}
