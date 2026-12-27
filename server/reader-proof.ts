import { countriesInQuote, hasWholeWords, provesCompanyLocation } from './country-proof.mjs';
import { cleanSearchName } from './enrich';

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
  /\b(?:projects? in|ship(?:s|ped|ping|ments?)?|deliver(?:s|ed|ing|y|ies)?|export(?:s|ed|ing)?|suppl(?:y|ies|ied|ying)|serv(?:e|es|ed|ing)|sell(?:s|ing)?|sold|markets?|clients?|customers?|distribut(?:e[sd]?|ing|ion|ors?)|dealers?|available in|destinations?|sales?(?!@|\s+(?:(?:and marketing|head)\s+)?offices?\b)|territor(?:y|ies)|target(?:s|ed|ing)?|reach(?:es|ed|ing)?)\b/i;
const denial = /\b(?:no(?!\.?\s*#?\d)|not|never|neither|nor|without|closed|closing|closures?|shut(?:s|ting|down|tered)?|ceas(?:ed|ing)|discontinued|out of business|wound down|ended operations|formerly|former|used to|relocated|moved|moving (?:away|out|from)|left|leaving|departed|exited|vacated|withdrew|withdrawn|pulled out|planned|planning|upcoming (?:branch|office|showroom|location|store)e?s?|coming (?:soon|to)|soon|will|would|might|if)\b|n['’]t\b|\?/i;
const headOffice = /\b(?:based (?:in|at)|headquartered|head ?quarters?|head office|main office|registered office|HQ)\b/i;
const premises = /\b(?:address|(?:office|suite|room|unit|shop|building|floor|plot|warehouse|p\.?\s*o\.?\s*box)\s*(?:no\.?\s*|#)?[a-z]?\d+|\d+(?:st|nd|rd|th) floor|street|road|avenue|tower|plaza|industrial area|free zone)\b/i;

// Address abbreviations neither deny a location nor start another sentence.
const addressText = (s: string) => s.replace(/\bU\.\s?A\.\s?E\b\.?/gi, 'UAE')
  .replace(/\bP\.\s*O\.\s*Box\b/gi, 'PO Box')
  .replace(/\bNo\.?\s*:?\s*(?=#?\d)/gi, '#')
  .replace(/\b(office|building|unit|plot|suite|room)\s+no\b\.?\s*:?\s*(?=(?:[a-z-]{1,5}\s+){0,2}[a-z-]{1,5}\d)/gi, '$1 #')
  .replace(/\b(st|dist|sh|rd|bldg)\.(?=[,\s])/gi, '$1')
  .replace(/\(formerly known as [^()]*\)/gi, '');

// A list can be denied before its first place or described as a sales territory
// after the last. Commas and conjunctions alone do not start a new statement.
function affirmativeOccurrence(page: string, quote: string) {
  const flat = (s: string) => addressText(s.replace(/\s+/g, ' ')).trim().toLowerCase();
  const text = flat(page);
  const wanted = flat(quote);
  if (!wanted) return false;
  // A contact/address heading can follow a navigation menu without punctuation.
  const boundary = /(?<=[.!?;|])|\b(?:but|while|whereas)\b|\bcontact(?: us)? (?=(?:our )?(?:office|address|location)\s*:)/;
  let start = 0;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
    const end = at + wanted.length;
    if (/[\p{L}\p{N}]$/u.test(text.slice(Math.max(0, at - 2), at)) && /^[\p{L}\p{N}]/u.test(wanted)) continue;
    if (/[\p{L}\p{N}]$/u.test(wanted) && /^[\p{L}\p{N}]/u.test(text.slice(end, end + 2))) continue;
    const before = text.slice(start, at).split(boundary).at(-1)!;
    const after = /[.!?;|]$/.test(wanted) ? '' : text.slice(end).split(boundary, 1)[0];
    if (!denial.test(before) && !market.test(before) && !denial.test(after) && !market.test(after))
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
  if (page !== undefined && !affirmativeOccurrence(page, quote)) return false;
  const text = addressText(quote);
  const [code] = countriesInQuote(country);
  if (!code) return !denial.test(text) && provesCompanyLocation('country', country, text);
  const mentions = (part: string, place: string) =>
    (cities[place] ?? []).some((city) => hasWholeWords(part, city));
  const namesPlace = (part: string) => countriesInQuote(part).has(code) || mentions(part, code);
  // Keep each address with its own location. A foreign HQ needs independent
  // local premises, not just a second city, a sales region or "offices in ...".
  const parts = text.split(/[|;\n]|(?<=[.!?])\s+|\b(?:but|while|whereas)\b/i)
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
  // Two readers already agreed on the country. With denials, questions and sales wording
  // removed above, a line that names the place is an address or a statement of presence.
  if (!market.test(text) && !headOffice.test(text)) return parts.some(namesPlace);
  return locations.some(part => !headOffice.test(part) && namesPlace(part) &&
    (premises.test(part) || provesCompanyLocation('country', country, part)));
}

/** Ignore spaces inside the name, but never start or finish inside another word. */
export function readerNamesCompany(name: string, quote: string) {
  const tokens = (text: string) => text.normalize('NFKD').toLowerCase()
    .replace(/[\p{M}ـ]/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
  const words = tokens(cleanSearchName(name).replace(/ذ\.?\s*م\.?\s*م\.?$/u, ''));
  while (words.length > 1 && /^(?:llc|ltd|limited|inc|fze|fzc|fzco|fz|fzllc|dmcc|pjsc|est|co|company|gmbh|ag|bv|plc|corp|corporation|wll|sarl|srl|sa|pte|pvt)$/.test(words.at(-1)!)) words.pop();
  const wanted = words.join('');
  // An address is not the company naming itself.
  const prose = quote.replace(/(?<!\S)\S*@\S+|(?:https?:\/\/|www\.)\S+|(?<![\p{L}\p{N}-])(?:[\p{L}\p{N}-]+\.)+(?:xn--[\w-]+|\p{L}{2,})(?::\d+)?(?:[/?#]\S*)?/giu, ' ');
  const page = tokens(prose);
  if (wanted.length < 2) return false;
  return page.some((word, start) => {
    let candidate = word;
    for (let i = start + 1; candidate.length < wanted.length && i < page.length; i++)
      candidate += page[i];
    return candidate === wanted;
  });
}
