/**
 * Country and city proof rules shared by research, qualification conflict handling,
 * and the read-only country report script.
 */

const wordForm = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** A sentence or an address is short. Longer text proves nothing and would be slow to read. */
const longestQuote = 1000;

/** Whole-word match ignoring case and punctuation. */
export function hasWholeWords(quote, value) {
  const needle = wordForm(value);
  return Boolean(needle) && (' ' + wordForm(quote) + ' ').includes(' ' + needle + ' ');
}

/**
 * Compound gambling/lottery handles (e.g. LUCKY4D, TOTO4D, SLOT88, DEWA88, JOKER123)
 * combine a gambling prefix with a lottery/slot numeric suffix.
 */
const compoundGamblingHandle =
  /\b(?:lucky|toto|slot|bet|hoki|raja|dewa|sultan|zeus|olympus|naga|cuan|gacor|maxwin|jackpot|judi|togel|mega|joker|indo|asia|boss|royal|vip)[-_]?(?:4d|77|777|88|888|99|999|123|138|168|188|288|303|368|388|5000)\b/i;

/** Any other "NAME4D" lottery site, only together with a second sign: "Cinema4D" is software. */
const lotteryHandle = /\b(?!CINEMA|STUDIO|ULTRA|SONO|BABY|MOTION)[A-Z]{4,}4D\b/;
const lotteryCompany =
  /\bindonesia\s+20\d\d\b|\bsitus\b|\bbandar\b|4d\.(?:id|com|net|org|vip|asia)\b/i;

const undergroundGamblingSignals = [
  /\bgacor\b/i,
  /\bmaxwin\b/i,
  /\btogel\b|\btotomacau\b/i,
  /\b(?:per)?judi(?:an)?\b|\btaruhan\b/i,
  /\bsbobet\b|\b918kiss\b|\bidnpoker\b|\bidnslot\b/i,
  /\blink\s+alternatif\b/i,
  /\bsitus\s+(?:slot|(?:per)?judi(?:an)?|togel|bola|gacor)\b/i,
  /\bbandar\s+(?:togel|judi|slot|bola|online)\b/i,
  /\bdaftar\s+(?:slot|akun|togel|judi|vip)\b|\blogin\s+(?:slot|alternatif|togel|judi|vip)\b/i,
  /\bdeposit\s+(?:pulsa|dana|qris|ovo|gopay|receh|tanpa\s+potongan)\b|\btanpa\s+potongan\b/i,
  /\brtp\s+(?:live|tinggi|slot)\b|\bbocoran\s+(?:rtp|slot)\b|\banti\s+rungkad\b|\bpola\s+gacor\b|\bscatter\s+hitam\b/i,
];

const onlineGamblingVenue =
  /(?<!\b(?:time|booking|delivery|appointment|meeting|interview|consultation|schedule|calendar|parking|landing|service)\s)\bslots?\s+online\b|\bonline\s+(?:slots?|gambling|betting|sportsbook|lottery|casinos?|poker)\b|\bsportsbook\s+betting\b|\bbookmakers?\b|\breal\s+money\s+(?:slots?|casino|poker|games?|betting)\b/i;

const gamblingPromoHook =
  /\bfree\s+spins?\b|\b(?:welcome|sign[-\s]?up|no[-\s]?deposit|deposit|match|reload|cashback|casino|betting|sportsbook)\s+bonus(?:es)?\b|\bwin\s+real\s+money\b|\binstant\s+(?:withdrawals?|payouts?)\b|\bbetting\s+odds\b|\bjackpot\s+(?:slots?|bonus|prizes?|winners?|maxwin)\b|\bwagering\s+requirements?\b/i;

const defacementSignals = [
  /\b(?:hacked|defaced|pwned|rooted)\s+by\b/i,
  /\b(?:greetz|shoutz|cyber\s*(?:team|army|crew|deface)|[a-z0-9_]*(?:deface|xploit|haxor)[a-z0-9_]*)\b|\b(?:hacked|defaced)\s+by\s+\S+(?:\s+\S+){0,2}\s+(?:crew|team)\b/i,
];

const blackhatSpamSignals = [
  /\b(?:viagra|cialis|levitra|kamagra)\b/i,
  /\bwithout\s+(?:a\s+)?prescription\b|\bno\s+prescription\b|\bcheap\s+pills?\b/i,
  /\bpayday\s+loans?\s+(?:online|instant|no\s+credit\s+check)\b/i,
  /\b(?:cracked|mod(?:ded)?)\s+apk\b/i,
  /\bunlimited\s+(?:money|coins|gems)\b/i,
];

/**
 * Detects hacked / SEO-injected gambling or defacement text using multiple independent signs.
 * A single ordinary word or a legitimate hotel, resort or casino business is never flagged.
 */
export function isGamblingOrHackedText(text) {
  const sample = String(text ?? '');
  if (!sample.trim()) return false;
  let signs = 0;

  if (compoundGamblingHandle.test(sample)) signs += 2;
  else if (lotteryHandle.test(sample) && lotteryCompany.test(sample)) signs += 2;
  for (const pattern of undergroundGamblingSignals) {
    if (pattern.test(sample)) signs += 1;
    if (signs >= 2) return true;
  }
  if (onlineGamblingVenue.test(sample)) signs += 1;
  if (gamblingPromoHook.test(sample)) signs += 1;
  if (signs >= 2) return true;

  let deface = 0;
  for (const pattern of defacementSignals) if (pattern.test(sample)) deface += 1;
  if (deface >= 2) return true;

  let blackhat = 0;
  for (const pattern of blackhatSpamSignals) if (pattern.test(sample)) blackhat += 1;
  if (blackhat >= 2) return true;

  return signs >= 2;
}

/**
 * Sovereign country names and common aliases mapped to canonical ISO 3166-1 alpha-2 codes.
 * Sorted longest-first at module load so multi-word names consume their tokens before substrings.
 */
const ISO_CODES = [
  'AF',
  'AL',
  'DZ',
  'AD',
  'AO',
  'AG',
  'AR',
  'AM',
  'AU',
  'AT',
  'AZ',
  'BS',
  'BH',
  'BD',
  'BB',
  'BY',
  'BE',
  'BZ',
  'BJ',
  'BT',
  'BO',
  'BA',
  'BW',
  'BR',
  'BN',
  'BG',
  'BF',
  'BI',
  'CV',
  'KH',
  'CM',
  'CA',
  'CF',
  'TD',
  'CL',
  'CN',
  'CO',
  'KM',
  'CG',
  'CD',
  'CR',
  'CI',
  'HR',
  'CU',
  'CY',
  'CZ',
  'DK',
  'DJ',
  'DM',
  'DO',
  'EC',
  'EG',
  'SV',
  'GQ',
  'ER',
  'EE',
  'SZ',
  'ET',
  'FJ',
  'FI',
  'FR',
  'GA',
  'GM',
  'GE',
  'DE',
  'GH',
  'GR',
  'GD',
  'GT',
  'GN',
  'GW',
  'GY',
  'HT',
  'HN',
  'HK',
  'HU',
  'IS',
  'IN',
  'ID',
  'IR',
  'IQ',
  'IE',
  'IL',
  'IT',
  'JM',
  'JP',
  'JO',
  'KZ',
  'KE',
  'KI',
  'KP',
  'KR',
  'KW',
  'KG',
  'LA',
  'LV',
  'LB',
  'LS',
  'LR',
  'LY',
  'LI',
  'LT',
  'LU',
  'MO',
  'MG',
  'MW',
  'MY',
  'MV',
  'ML',
  'MT',
  'MH',
  'MR',
  'MU',
  'MX',
  'FM',
  'MD',
  'MC',
  'MN',
  'ME',
  'MA',
  'MZ',
  'MM',
  'NA',
  'NR',
  'NP',
  'NL',
  'NZ',
  'NI',
  'NE',
  'NG',
  'MK',
  'NO',
  'OM',
  'PK',
  'PW',
  'PA',
  'PG',
  'PY',
  'PE',
  'PH',
  'PL',
  'PT',
  'QA',
  'RO',
  'RU',
  'RW',
  'KN',
  'LC',
  'VC',
  'WS',
  'SM',
  'ST',
  'SA',
  'SN',
  'RS',
  'SC',
  'SL',
  'SG',
  'SK',
  'SI',
  'SB',
  'SO',
  'ZA',
  'SS',
  'ES',
  'LK',
  'SD',
  'SR',
  'SE',
  'CH',
  'SY',
  'TW',
  'TJ',
  'TZ',
  'TH',
  'TL',
  'TG',
  'TO',
  'TT',
  'TN',
  'TR',
  'TM',
  'TV',
  'UG',
  'UA',
  'AE',
  'GB',
  'US',
  'UY',
  'UZ',
  'VU',
  'VA',
  'VE',
  'VN',
  'YE',
  'ZM',
  'ZW',
  'XK',
  'PS',
];

const EXTRA_COUNTRY_ALIASES = [
  ['united states of america', 'US'],
  ['united states', 'US'],
  ['united kingdom', 'GB'],
  ['great britain', 'GB'],
  ['northern ireland', 'GB'],
  ['england', 'GB'],
  ['scotland', 'GB'],
  ['wales', 'GB'],
  ['united arab emirates', 'AE'],
  ['czech republic', 'CZ'],
  ['czechia', 'CZ'],
  ['south korea', 'KR'],
  ['republic of korea', 'KR'],
  ['north korea', 'KP'],
  ['the netherlands', 'NL'],
  ['netherlands', 'NL'],
  ['nederland', 'NL'],
  ['holland', 'NL'],
  ['deutschland', 'DE'],
  ['osterreich', 'AT'],
  ['oesterreich', 'AT'],
  ['österreich', 'AT'],
  ['schweiz', 'CH'],
  ['suisse', 'CH'],
  ['svizzera', 'CH'],
  ['espana', 'ES'],
  ['españa', 'ES'],
  ['italia', 'IT'],
  ['turkiye', 'TR'],
  ['türkiye', 'TR'],
  ['turkey', 'TR'],
  ['brasil', 'BR'],
  ['ivory coast', 'CI'],
  ['cote d ivoire', 'CI'],
  ['vatican city', 'VA'],
  ['russian federation', 'RU'],
  ['russia', 'RU'],
  ['vietnam', 'VN'],
  ['viet nam', 'VN'],
  ['laos', 'LA'],
  ['syria', 'SY'],
  ['iran', 'IR'],
  ['bolivia', 'BO'],
  ['venezuela', 'VE'],
  ['tanzania', 'TZ'],
  ['moldova', 'MD'],
  ['brunei', 'BN'],
  ['cape verde', 'CV'],
  ['eswatini', 'SZ'],
  ['swaziland', 'SZ'],
  ['burma', 'MM'],
  ['palestine', 'PS'],
  ['kosovo', 'XK'],
  ['macau', 'MO'],
  ['macao', 'MO'],
];

const countryPhrases = (() => {
  const map = new Map();
  const display = new Intl.DisplayNames(['en'], { type: 'region' });
  for (const code of ISO_CODES) {
    const label = wordForm(display.of(code) ?? '');
    if (label && label.length >= 4) map.set(label, code);
  }
  for (const [alias, code] of EXTRA_COUNTRY_ALIASES) {
    map.set(wordForm(alias), code);
  }
  return [...map.entries()].sort((a, b) => b[0].length - a[0].length);
})();

const acronymMap = new Map([
  ['USA', 'US'],
  ['U.S.A.', 'US'],
  ['U.S.', 'US'],
  ['UAE', 'AE'],
  ['U.A.E.', 'AE'],
  ['UK', 'GB'],
  ['U.K.', 'GB'],
  ['KSA', 'SA'],
]);

/** Non-country regional names that contain a country word (e.g. New Mexico, New South Wales). */
const nonCountryCompounds =
  /\b(?:new\s+mexico|new\s+england|new\s+south\s+wales|new\s+jersey|new\s+caledonia|new\s+britain|new\s+ireland|new\s+guinea|british\s+columbia|american\s+samoa|british\s+virgin\s+islands|u\.?\s*s\.?\s+virgin\s+islands)\b/gi;

const streetSuffixAfterName =
  'street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|way|court|ct|place|pl|square|sq|parkway|pkwy|highway|hwy|terrace|close|crescent|strasse|straße|str|weg|platz|allee|rue|via|calle|rua';

function canonicalCountryCode(value) {
  const trimmed = String(value ?? '').trim();
  const upper = trimmed.toUpperCase();
  if (acronymMap.has(upper)) return acronymMap.get(upper);
  if (/^[A-Z]{2}$/.test(upper) && ISO_CODES.includes(upper)) return upper;
  const normalized = wordForm(trimmed);
  for (const [phrase, code] of countryPhrases) {
    if (phrase === normalized) return code;
  }
  return normalized ? 'custom:' + normalized : '';
}

/** "USA" and "United States" are one country, so they are never a disagreement. */
export function sameCountry(a, b) {
  const code = canonicalCountryCode(a);
  return Boolean(code) && code === canonicalCountryCode(b);
}

/** Returns the set of distinct canonical country codes mentioned in a quote. */
export function countriesInQuote(quote) {
  const withoutLinks = String(quote ?? '')
    .slice(0, longestQuote)
    .replace(/[^\s@<>()"']{1,80}@[^\s@<>()"']{1,80}/g, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ');

  const found = new Set();
  for (const match of withoutLinks.matchAll(
    /\b(?:U\.S\.A\.|U\.S\.|USA|U\.A\.E\.|UAE|U\.K\.|UK|KSA)\b/g,
  )) {
    const code = acronymMap.get(match[0]);
    if (code) found.add(code);
  }

  let working = ' ' + wordForm(withoutLinks.replace(nonCountryCompounds, ' ')) + ' ';
  for (const [phrase, code] of countryPhrases) {
    const needle = ' ' + phrase + ' ';
    if (!working.includes(needle)) continue;
    // Ignore a country word when used as a street name (e.g. "42 Holland Street").
    const streetPattern = new RegExp(
      `\\b${phrase.replace(/\s+/g, '\\s+')}\\s+(?:${streetSuffixAfterName})\\b`,
      'gi',
    );
    const stripped = ' ' + wordForm(working.replace(streetPattern, ' ')) + ' ';
    if (stripped.includes(needle)) {
      found.add(code);
      working = stripped.split(needle).join(' ');
    } else {
      working = stripped;
    }
  }

  // "Atlanta, Georgia, United States" names the US state of Georgia, not the country Georgia.
  if (found.has('GE') && found.has('US')) found.delete('GE');
  return found;
}

const disqualifyingLocationContext = [
  // Copyright lines
  /(?:©|\(c\)|\bcopyright\b|\ball\s+rights\s+reserved\b)/i,
  // Negated or former headquarters
  /\b(?:not|never|no\s+longer|formerly|previously)\s+(?:headquartered|based|registered|located|incorporated)\b|\bformer\s+(?:headquarters|head\s+office|registered\s+office|main\s+office)\b/i,
  // Customers, clients, testimonials, case studies
  /\b(?:customers?|clients?|testimonials?|case\s+stud(?:y|ies)|for\s+a\s+client|trusted\s+by)\b/i,
  // Projects, installations, contracts
  /\b(?:projects?|project\s+sites?|installations?|commissioned|contract\s+in|turnkey|deployment\s+in)\b/i,
  // Distributors, dealers, agents, partners, resellers
  /\b(?:distributors?|dealers?|dealerships?|resellers?|sales\s+agents?|local\s+agents?|stockists?|channel\s+partners?|local\s+partners?|regional\s+partners?|our\s+partners?|partners?\s+in)\b/i,
  // Branches, regional/sales/local offices, subsidiaries, warehouses, showrooms
  /\b(?:branch(?:es)?|regional\s+offices?|local\s+offices?|sales\s+offices?|satellite\s+offices?|field\s+offices?|liaison\s+offices?|representative\s+offices?|subsidiar(?:y|ies)|warehouses?|depots?|showrooms?)\b/i,
  // Multi-office sentences ("headquartered in X with offices in Y")
  /\b(?:with|and|other|additional)\s+offices?\s+in\b|\boffices?\s+in\s+[^.;]+?\s+and\s+/i,
  // Shipping, delivery, export destinations, markets served
  /\b(?:ship(?:s|ped|ping)?\s+(?:to|from|worldwide|across|within)|deliver(?:s|ed|ing|y)?\s+(?:to|across|within)|export(?:s|ed|ing)?\s+to|import(?:s|ed|ing)?\s+from|shipping\s+(?:address|destination|to)|markets?\s+served|available\s+in)\b/i,
  // Phone, calling or country codes
  /\b(?:country|dial(?:ling)?|calling|phone)\s+codes?\b/i,
  // Language or country/region selector
  /\b(?:languages?\s*:|bahasa\s+\w+|choose\s+(?:your\s+)?(?:country|region|language|location)|select\s+(?:your\s+)?(?:country|region|language|location)|switch\s+(?:language|region|country)|country\s*(?:\/|or)\s*region)\b/i,
  // News items, press releases, trade fairs, events
  /\b(?:press\s+releases?|news\s*:|news\s+item|blog\s+post|announces?\b|announced\b|exhibits?\s+(?:in|at)|exhibiting\s+(?:in|at)|trade\s+(?:fair|show)|conference\s+in|expo\b)\b/i,
  /^\s*(?:\d{1,2}\s+[A-Za-z]{3,9}\s+20\d{2}|[A-Za-z]{3,9}\s+\d{1,2},\s*20\d{2}|20\d{2}-\d{2}-\d{2})\s*[:–—-]/,
];

const headOfficePhrase =
  /\b(?:headquartered\s+(?:in|at)|headquarters|head\s+office|main\s+office|principal\s+office|central\s+office|corporate\s+office|registered\s+(?:office|address|seat)|(?:registered|incorporated|domiciled)\s+in|hauptsitz|firmensitz|geschäftssitz|sitz\s+der\s+gesellschaft|siège\s+social|sede\s+(?:central|legale|social)|hoofdkantoor)\b|(?:^|[\s,;])(?<!-)based\s+(?:in|at)\b/i;

/** A head office that belongs to someone else, a part of the company, or only one region. */
const otherSubject =
  /\b(?:engineers?|teams?|developers?|designers?|staff|colleagues?|employees|experts?|technicians|consultants|suppliers?|manufacturers?|vendors?|brands?|companies|businesses|firms|startups?|organi[sz]ations|producers?|factor(?:y|ies)|makers?|parent|mother|sister|holding|owners?|shareholders?|investors?|founders?|ceo|director|manager|he|she|they|who|worked|works|members?|students?|users?|competitors?|artists?|authors?|shops?|stores?|boutiques?|showrooms?|divisions?|departments?|laborator(?:y|ies)|labs?|warehouses?|plants?)\b[^.;:]{0,60}$/i;
const otherCompany = /\b(?:for|with|by|from|at|of)\s+(?:a|an|another)\s+[^.;:]{0,40}$/i;
const regionalOffice =
  /\b(?:europe(?:an)?|asian?|asia[-\s]?pacific|apac|emea|mena|gcc|gulf|latam|regional|region|middle\s+east(?:ern)?|(?:north|south|latin|central)\s+america[n]?|african?|global\s+sales|sales|us|usa|uk|uae|local|country)\s*$/i;

/** The value has to follow the head-office words in the same sentence, with the company as subject. */
function statesHeadOffice(text, target) {
  for (const match of text.matchAll(new RegExp(headOfficePhrase.source, 'gi'))) {
    const before =
      text
        .slice(0, match.index)
        .split(/[.!?]\s+/)
        .at(-1) ?? '';
    if (otherSubject.test(before) || otherCompany.test(before) || regionalOffice.test(before))
      continue;
    // Only the rest of this sentence, before it turns to another place.
    const after = text
      .slice(match.index + match[0].length)
      .split(/[.!?]\s+(?=[A-Z][a-z]+\s+[a-z])|\b(?:while|whereas|but|although)\b/)[0];
    const at = wordForm(after).indexOf(wordForm(target));
    if (at < 0 || otherSubject.test(wordForm(after).slice(0, at).slice(-60))) continue;
    if (hasWholeWords(after, target)) return true;
  }
  return false;
}

/** An address of a shop, an event, a property or a factory is not the company's own office. */
const otherPremises =
  /\b(?:stores?|shops?|outlets?|boutiques?|congress|conference|exhibition|venue|booth|events?|teams?|divisions?|departments?|lab(?:orator(?:y|ies)|s)?|(?:european|asian|african|american|asia|emea|mena|apac|gcc|sales)\s+office|join\s+us|for\s+sale|to\s+let|for\s+rent|propert(?:y|ies)|villas?|apartments?|bedrooms?|hotels\s+in|factor(?:y|ies)|plant|production\s+site|site\s+address|pick[-\s]?up|collection\s+point|returns?\s+to|suppliers?|vendors?)\b/i;

const numberedOffice =
  /\b(?:office|floor|level|flat|room|villa|suite|unit)\s*(?:no\.?\s*|#)?[a-z]?\d{1,5}\b/i;
const ordinalFloor = /\b(?:\d{1,3}(?:st|nd|rd|th)\s+floor|\d{1,3}\/f)\b/i;
const namedPremises =
  /\b(?:street|road|avenue|tower|building|plaza|centre|center|boulevard|lane|highway|business\s+bay|free\s+zone)\b/i;

const poBoxAddress =
  /\b(?:p\.?\s*o\.?\s*box|post\s+office\s+box|postfach|boîte\s+postale|apartado)\s*#?\s*\d{1,7}(?:\s+\d{2,4})*\b/i;

const unitOrParkPremises =
  /\b(?:(?:unit|suite|plot|building|bldg\.?|block)\s*(?:no\.?\s*|#)?[a-z0-9-]{1,8}|[\p{L}\p{N}'’-]+\s+(?:industrial\s+(?:estate|park|area|zone)|business\s+park|science\s+park|technology\s+park))\b/iu;

const numberFirstStreet =
  /\b\d{1,6}[a-z]?\s+(?:[nNsSeEwW]\.?\s+)?[\p{L}\p{N}.'’-]{2,35}(?:\s+[\p{L}\p{N}.'’-]{2,35}){0,3}\s+(?:street|st\.?|avenue|ave\.?|road|rd\.?|boulevard|blvd\.?|lane|ln\.?|drive|dr\.?|way|court|ct\.?|place|pl\.?|square|sq\.?|parkway|pkwy\.?|highway|hwy\.?|terrace|close|crescent)\b/iu;

const streetFirstNumber =
  /\b[\p{L}]{2,}(?:straße|strasse|str\.|weg|platz|allee|gasse|ring|damm|ufer|straat|laan)\s*\d{1,5}[a-z]?\b|\b(?:rue|avenue|boulevard|chemin|allée|via|viale|piazza|corso|calle|avenida|paseo|rua|ulica|ul\.|jalan|jl\.)\s+[\p{L}\p{N}.'’ -]{2,40}?\b(?:no\.?\s*)?\d{1,5}[a-z]?\b|\b\d{1,5}[,\s]+(?:rue|avenue|boulevard|chemin|allée|via|viale|calle|avenida|rua)\s+[\p{L}'’ -]{2,40}\b/iu;

const postalCode =
  /\b(?:[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}|[A-Z]\d[A-Z]\s*\d[A-Z]\d|\d{5}(?:-\d{4})?|\d{6}|\d{4}\s*[A-Z]{2}|\d{2}-\d{3}|\d{3}-\d{4}|(?:CH|AT|A|BE|B|DK|NO|LU|NL)-\d{4})\b/i;

function hasPostalAddress(cleanedQuote) {
  if (poBoxAddress.test(cleanedQuote)) return true;
  const hasPostcode = postalCode.test(cleanedQuote);
  if (hasPostcode && unitOrParkPremises.test(cleanedQuote)) return true;
  if (
    (numberedOffice.test(cleanedQuote) || ordinalFloor.test(cleanedQuote)) &&
    namedPremises.test(cleanedQuote) &&
    /,/.test(cleanedQuote)
  )
    return true;
  const hasStreet = numberFirstStreet.test(cleanedQuote) || streetFirstNumber.test(cleanedQuote);
  if (!hasStreet) return false;
  if (hasPostcode) return true;
  // Numbered street followed by comma-separated locality (e.g. countries without postcodes, or European 4-digit postcode + city)
  return /,/.test(cleanedQuote);
}

/**
 * True only when `quote` proves that `value` is THIS company's own head office or registered
 * postal address in a single country, rather than a customer, project, distributor, branch,
 * shipping destination, phone code, language choice, news item, copyright line, bare country
 * mention, multi-country list, or gambling/hacked text.
 */
export function provesCompanyLocation(field, value, quote) {
  if (field !== 'country' && field !== 'city') return false;
  const text = String(quote ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const target = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target || text.length < 12 || text.length > longestQuote) return false;
  if (isGamblingOrHackedText(text)) return false;
  if (!hasWholeWords(text, target)) return false;

  const countries = countriesInQuote(text);
  if (field === 'country') {
    // "Florida" or "Stores in the UK" is not a country, so it never replaces one.
    const expected = canonicalCountryCode(target);
    if (!expected || expected.startsWith('custom:')) return false;
    countries.add(expected);
  }
  if (countries.size > 1) return false;

  for (const disqualifier of disqualifyingLocationContext) {
    if (disqualifier.test(text)) return false;
  }

  const cleaned = text
    .replace(/[^\s@<>()"']{1,80}@[^\s@<>()"']{1,80}/g, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(
      /\b(?:tel(?:ephone)?|phone|fax|mob(?:ile)?|whatsapp|call|hotline|support\s+line)\b[:.\s]*[+0-9()\s./-]{6,}/gi,
      ' ',
    )
    .replace(/(?<!\w)\+\d[\d\s().-]{6,}/g, ' ');

  if (headOfficePhrase.test(cleaned)) return statesHeadOffice(cleaned, target);
  return !otherPremises.test(cleaned) && hasPostalAddress(cleaned);
}
