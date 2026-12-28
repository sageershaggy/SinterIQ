import { siteDomain } from '../shared/contact-check';
import { companyDomain } from './company-domain';
import { countriesInQuote, hasWholeWords, provesCompanyLocation } from './country-proof.mjs';
import { cleanSearchName } from './enrich';
import { quoteMatchesSource } from './dna-proof';

// A literal match alone can be a menu item, a sales territory or part of a longer name.
export function readerProvesField(
  company: { name: string; country: string },
  field: 'website' | 'country',
  quote: string,
  page: string,
  otherName?: string,
) {
  if (!quoteMatchesSource(quote, page)) return false;
  if (field === 'country') return readerShowsCountry(company.country, quote, page);
  const names = (name: string) => readerNamesCompany(name, quote) && readerNamesCompany(name, page);
  return names(company.name) || (!!otherName && names(otherName));
}

// Addresses in these countries often stop at the city or emirate, and in Dubai at a district only it has.
const cities: Record<string, string[]> = {
  AE: ['Dubai', 'Abu Dhabi', 'Sharjah', 'Ajman', 'Ras Al Khaimah', 'Fujairah', 'Umm Al Quwain', 'Al Ain', 'Jebel Ali', 'Jebal Ali', 'JAFZA', 'Mussafah', 'Musaffah', 'Al Quoz', 'Deira', 'Business Bay', 'Jumeirah', 'Sheikh Zayed Road', 'Shaikh Zayed Road', 'دبي', 'أبوظبي', 'أبو ظبي', 'الشارقة', 'عجمان', 'الإمارات'],
  SA: ['Riyadh', 'Jeddah', 'Dammam', 'Al Khobar', 'Khobar', 'Jubail', 'Makkah', 'Mecca', 'Madinah', 'الرياض', 'جدة', 'السعودية'],
  QA: ['Doha', 'Lusail', 'الدوحة', 'قطر'],
  KW: ['Kuwait City', 'Shuwaikh', 'Salmiya', 'الكويت'],
  BH: ['Manama', 'Muharraq', 'المنامة', 'البحرين'],
  OM: ['Muscat', 'Sohar', 'Salalah', 'مسقط', 'عمان'],
};
const market =
  /\b(?:projects? in|buy(?:s|ing)?|bought|(?<!pre-)purchas(?:e[sd]?|ing)|orders?|partners? in|resellers?|ship(?:s|ped|ping|ments?)?|deliver(?:s|ed|ing|y|ies)?|export(?:s|ed|ing)?|suppl(?:y|ies|ied|ying)|serv(?:e|es|ed|ing)|sell(?:s|ing)?|sold|markets?|clients?|customers?|distribut(?:e[sd]?|ing|ion|ors?)|dealers?|available in|destinations?|sales?(?!@|\s+(?:(?:and marketing|head)\s+)?offices?\b)|territor(?:y|ies)|target(?:s|ed|ing)?|reach(?:es|ed|ing)?)\b/i;
const denial = /\b(?:no(?!\.?\s*#?\d)|not|never|none|zero|0(?= (?:[a-z-]+ ){0,2}(?:offices?|branch(?:es)?|locations?|presence|operations?))|lack(?:s|ed|ing)?|absen(?:t|ce)|outside|except|excluding|neither|nor|without|closed|closing|closures?|shut(?:s|ting|down|tered)?|ceas(?:ed|ing)|discontinued|out of business|wound down|ended operations|formerly|former|used to|relocated|moved|moving (?:away|out|from)|left|leaving|departed|exited|vacated|withdrew|withdrawn|pulled out|planned|planning|upcoming (?:branch|office|showroom|location|store)e?s?|coming (?:soon|to)|soon|will|would|might|if)\b|n['’]t\b|\?/i;
const headOffice = /\b(?:based (?:in|at)|headquartered|head ?quarters?|head office|main office|registered office|HQ)\b/i;
const premises = /\b(?:address|(?:office|suite|room|unit|shop|building|floor|plot|warehouse|p\.?\s*o\.?\s*box)\s*(?:no\.?\s*|#)?[a-z]?\d+|\d+(?:st|nd|rd|th) floor|street|road|avenue|tower|plaza|industrial area|free zone)\b/i;

// Address abbreviations neither deny a location nor start another sentence.
const addressText = (s: string) => s.replace(/\bU\.\s?A\.\s?E\b\.?/gi, 'UAE')
  .replace(/\bP\.\s*O\.\s*Box\b/gi, 'PO Box')
  .replace(/\bNo\.?\s*:?\s*(?=#?\d)/gi, '#')
  .replace(/\b(office|building|unit|plot|suite|room)\s+no\b\.?\s*:?\s*(?=(?:[a-z-]{1,5}\s+){0,2}[a-z-]{1,5}\d)/gi, '$1 #')
  .replace(/\b(st|dist|sh|rd|bldg|co)\.(?=[,\s])/gi, '$1')
  .replace(/\(formerly known as [^()]*\)/gi, '');

// A compact address can omit a verb. In prose, require evidence of premises,
// an operating base, registration or the business itself being in that place.
const prose = /\b(?:we|our|they|their|you|your|has|have|had|is|are|was|were|be|can|could|in|to|from|where|across|within|throughout)\b/i;
const presence = /\b(?:located|situated|based|base|headquarter\w*|registered|incorporated|licensed|domiciled|establish\w*|founded|formed|opened|inaugurated|operat\w*|production|presence|sits|in the heart of|next to|since \d{4})\b/i;
const site = /\b(?:locations?|premises|offices?|branch(?:es)?|buildings?|facilit(?:y|ies)|factor(?:y|ies)|plants?|mills?|farms?|industrial city|rd|maps?|warehouses?|work(?:shops?|spaces?)|shops?|showrooms?|stores?|stations?|campus|hotels?|cent(?:er|re)s?|clinics?|schools?|institutes?|teams?|residen(?:t|ce))\b/i;
const locative = /\b(?:in|at|across|within|from|near|on|inside|here|over|of|between|by|behind)\b/i;
const compactAddress = /[\d,،–—:-]|\p{Script=Arabic}|\b(?:hospital|towers?|bldg|area|licen[sc]e|company|coastline|l\.?l\.?c|fze|po box|district|building|street|road)\b/iu;
const localBusiness = /\b(?:(?:business(?: units)?|compan(?:y|ies)|firm|group|provider|manufacturer|banking|education|league|brokerage|organisations?|students?) (?:in|across)|is a (?:\w+ ){0,4}company|welcome to|call|whatsapp|suppliers? of|at [a-z]+ in)\b/i;
function affirmative(part: string) {
  if (premises.test(part) || presence.test(part) || localBusiness.test(part)) return true;
  if (site.test(part) && (locative.test(part) || compactAddress.test(part) ||
    /\bour (?:offices?|workspaces?|locations?|branch(?:es)?)\b/i.test(part))) return true;
  if (prose.test(part)) return false;
  return compactAddress.test(part) || /\b(?:offices?|branch(?:es)?)\b/i.test(part) ||
    part.trim().split(/\s+/, 4).length <= 3;
}

// Contact headings and labelled channels survive HTML flattening. Keep them
// separate from a preceding menu and from the address between them.
const boundary = /(?<=[!?;|])|(?<=\.)(?=\s|$)|\b(?:but|while|whereas|and (?=we |our |they ))\b|\bcontact us\b|\bcontact (?=(?:our )?(?:office|address|location)\s*:)|\b(?:tel(?:ephone)?|fax|phone|mobile|e-?mail|sales|support)\s*:\s*(?=[+\d(]|\S+@)/i;

// A list can be denied before its first place or described as a sales territory
// after the last. Commas and conjunctions alone do not start a new statement.
function affirmativeOccurrence(country: string, page: string, quote: string) {
  const flat = (s: string) => addressText(s.replace(/\s+/g, ' ')).trim().toLowerCase();
  const text = flat(page);
  const wanted = flat(quote);
  if (!wanted) return false;
  let start = 0;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
    const end = at + wanted.length;
    if (/[\p{L}\p{N}]$/u.test(text.slice(Math.max(0, at - 2), at)) && /^[\p{L}\p{N}]/u.test(wanted)) continue;
    if (/[\p{L}\p{N}]$/u.test(wanted) && /^[\p{L}\p{N}]/u.test(text.slice(end, end + 2))) continue;
    const clauseBefore = text.slice(start, at).split(boundary).at(-1)!;
    const clauseAfter = /[.!?;|]$/.test(wanted) ? '' : text.slice(end).split(boundary, 1)[0];
    // Contact pages run many addresses and headings together without full stops, so a whole
    // clause can hold other countries and words like "Clients". For a street or building
    // address only the words right next to it can deny it; prose keeps its whole clause.
    const addressLine = premises.test(quote);
    const before = addressLine ? clauseBefore.slice(-60) : clauseBefore;
    const after = addressLine ? clauseAfter.slice(0, 40) : clauseAfter;
    if (!denial.test(before) && !market.test(before) && !denial.test(after) && !market.test(after)
      && (addressLine || (!before.trim() && !after.trim()) || showsLocation(country, before + addressText(quote) + after)))
      return true;
    // Skip repeated mentions in this same rejected clause, however long its list.
    start = end + after.length;
    at = start - wanted.length;
  }
  return false;
}

/**
 * Two readers have already read the whole site and agreed where the company is. This only checks
 * that the sentence they quote names that place and is not about where it sells. Never use it to
 * decide a country without a reader: provesCompanyLocation is for that.
 */
export function readerShowsCountry(country: string, quote: string, page?: string) {
  return showsLocation(country, addressText(quote)) &&
    (page === undefined || affirmativeOccurrence(country, page, quote));
}

function showsLocation(country: string, text: string) {
  const [code] = countriesInQuote(country);
  if (!code) return !denial.test(text) && provesCompanyLocation('country', country, text);
  const mentions = (part: string, place: string) =>
    (cities[place] ?? []).some((city) => hasWholeWords(part, city));
  const namesPlace = (part: string) => countriesInQuote(part).has(code) || mentions(part, code);
  // Keep each address with its own location. A foreign HQ needs independent
  // local premises, not just a second city, a sales region or "offices in ...".
  const parts = text.split(boundary)
    .filter(part => !denial.test(part));
  const locations = parts.flatMap(part => part.split(market)[0].split(/\b(?:with|and|branch)\b/i));
  const localOffice = locations.some(part => {
    const office = headOffice.exec(part);
    if (!office) return false;
    const location = part.slice(office.index + office[0].length);
    const countries = countriesInQuote(location);
    return countries.size ? countries.size === 1 && countries.has(code) : mentions(location, code);
  });
  if (localOffice) return true;
  if (!headOffice.test(text)) return parts.some(part => {
    const [local, sales] = part.split(market, 2);
    if (sales !== undefined && !(premises.test(local) || (presence.test(local) && /[,;:]/.test(local)))) return false;
    return affirmative(local) && namesPlace(local);
  });
  return locations.some(part => !headOffice.test(part) && namesPlace(part) &&
    (premises.test(part) || provesCompanyLocation('country', country, part)));
}

const tokens = (text: string) => text.normalize('NFKD').toLowerCase()
  .replace(/[\p{M}ـ]/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];

function companyWords(name: string) {
  const words = tokens(cleanSearchName(name).replace(/ذ\.?\s*م\.?\s*م\.?$/u, ''));
  while (words.length > 1 && /^(?:llc|ltd|limited|inc|fze|fzc|fzco|fz|fzllc|dmcc|pjsc|est|co|company|gmbh|ag|bv|plc|corp|corporation|wll|sarl|srl|sa|pte|pvt)$/.test(words.at(-1)!)) words.pop();
  return words;
}

// An address is not the company naming itself.
const withoutAddresses = (text: string) =>
  text.replace(/(?<!\S)\S*@\S+|(?:https?:\/\/|www\.)\S+|(?<![\p{L}\p{N}-])(?:[\p{L}\p{N}-]+\.)+(?:xn--[\w-]+|\p{L}{2,})(?::\d+)?(?:[/?#]\S*)?/giu, ' ');

/** Ignore spaces inside the name, but never start or finish inside another word. */
export function readerNamesCompany(name: string, quote: string) {
  const wanted = companyWords(name).join('');
  const page = tokens(withoutAddresses(quote));
  if (wanted.length < 2) return false;
  return page.some((word, start) => {
    let candidate = word;
    for (let i = start + 1; candidate.length < wanted.length && i < page.length; i++)
      candidate += page[i];
    return candidate === wanted;
  });
}

const generic = new Set([
  'global', 'general', 'trading', 'international', 'al', 'the', 'united', 'gulf', 'emirates',
  'dubai', 'group', 'company', 'technology', 'services', 'solutions',
]);

// Require a business describing itself. A different second word (even lowercased)
// or a quote cut off just before that word cannot turn a longer name into proof.
const businessSubject =
  /(?:^|[,;:!?|.])\s*([\p{L}\p{N}][\p{L}\p{N}\p{Pd}\s&'’]*?)\s+(?:is|are|was|has|have|makes|provides|offers|delivers|helps|serves|speciali[sz]es|manufactures|operates|builds)\b/giu;

function tradeNameWords(saved: string) {
  const name = saved
    .replace(/\(\s*(?:branch|member\s+of\s+[^()]+)\s*\)/gi, ' ')
    .replace(/,\s*(?:uae|dubai)\s*$/i, '');
  // FZ-LLC can be attached directly to a trade name. Keep the wider legal
  // ending rules local to the audit, including when they follow ".com".
  const words = companyWords(cleanSearchName(name).replace(/(?:\.com|fz[\s-]*llc\.?)\s*$/i, ''));
  while (words.length > 1 && /^(?:psc|establishment)$/.test(words.at(-1)!)) words.pop();
  return words;
}

/** Only for two independent "own" verdicts. Return the alias for the normal save-time check. */
export function readerTradeName(saved: string, website: string, quote: string, page: string) {
  if (!quoteMatchesSource(quote, page)) return;
  const words = tradeNameWords(saved);
  const first = words[0];
  const full = words.join('');
  if (!first || full.length < 2) return;
  const prose = withoutAddresses(quote);
  // A cropped quote must not borrow a whole word from elsewhere on the page.
  if (!hasWholeWords(withoutAddresses(page), prose)) return;
  const proof = (name: string, why: string) =>
    name.length <= 300 && readerNamesCompany(name, quote) && readerNamesCompany(name, page)
      ? { name, why }
      : undefined;

  // When the page supplies an expansion, check its initials against the saved acronym.
  for (const match of prose.matchAll(/\(([\p{L}.\s]+)\)/gu)) {
    if (tokens(match[1]).join('') !== full) continue;
    const expansion = tokens(prose.slice(0, match.index)).slice(-full.length);
    if (expansion.map((word) => word[0]).join('') !== full) return;
    return proof(match[1], 'The quoted business name spells out the saved acronym.');
  }
  const exact = proof(words.join(' '), 'The quoted name matches after removing company qualifiers.');
  if (exact) return exact;

  if (generic.has(first)) return;
  const distinctive = /^\p{L}{4,}$/u.test(first) || (/\p{L}/u.test(first) && /\p{N}/u.test(first));
  const host = siteDomain(website).replace(/\.$/, '');
  const label = host.includes('.') ? companyDomain(host).split('.')[0] : '';
  for (const match of prose.matchAll(businessSubject)) {
    const subject = tokens(match[1]);
    // Without an explicit "(DMS)", require the entire subject to be a proper name.
    if (words.length === 1 && subject.length >= 3 &&
      match[1].split(/[\s&-]+/).every((word) => /^\p{Lu}/u.test(word)) &&
      subject.map((word) => word[0]).join('') === full)
      return proof(match[1], 'The initials of the quoted business name match the saved acronym.');

    // ConnecME can join two saved words, but DesignDubai cannot stand for Design Connexion.
    if (!distinctive || !label.startsWith(first)) continue;
    const compact = subject.join('');
    let prefix = first;
    for (let i = 1; prefix.length < compact.length && i < words.length; i++) prefix += words[i];
    if (prefix === compact)
      return proof(match[1], 'The quoted trade name matches the start of the saved name and website domain.');
  }
}
