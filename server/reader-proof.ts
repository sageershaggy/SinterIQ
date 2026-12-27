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
  /\b(?:ship(?:s|ped|ping)?|deliver(?:s|ed|ing|y|ies)?|export(?:s|ed|ing)?|suppl(?:y|ies|ied|ying)|serv(?:e|es|ed|ing)|sell(?:s|ing)?|sold|markets?|clients?|customers?|distributors?|dealers?|available in)\b/i;
const headOffice = /\b(?:based (?:in|at)|headquartered|head ?quarters?|head office|main office|registered office|HQ)\b/i;
const premises = /\b(?:address|(?:office|suite|room|unit|shop|building|floor|plot|warehouse|p\.?\s*o\.?\s*box)\s*(?:no\.?\s*|#)?[a-z]?\d+|\d+(?:st|nd|rd|th) floor|street|road|avenue|tower|plaza|industrial area|free zone)\b/i;

/**
 * Two readers have already read the whole site and agreed where the company is. This only checks
 * that the sentence they quote names that place and is not about where it sells. Never use it to
 * decide a country without a reader: provesCompanyLocation is for that.
 */
export function readerShowsCountry(country: string, quote: string) {
  const [code] = countriesInQuote(country);
  if (!code) return provesCompanyLocation('country', country, quote);
  const text = quote.replace(/\bU\.\s?A\.\s?E\b\.?/gi, 'UAE');
  const mentions = (part: string, place: string) =>
    (cities[place] ?? []).some((city) => hasWholeWords(part, city));
  const namesPlace = (part: string) => countriesInQuote(part).has(code) || mentions(part, code);
  // Keep each address with its own location. A foreign HQ needs independent
  // local premises, not just a second city, a sales region or "offices in ...".
  const parts = text.split(/[|;\n]|[.!?]\s+|\b(?:with|and|but|while|whereas|branch)\b/i);
  const locations = parts.map(part => part.split(market)[0]);
  const localOffice = locations.some(part => {
    const office = headOffice.exec(part);
    if (!office) return false;
    const location = part.slice(office.index + office[0].length);
    const countries = countriesInQuote(location);
    return countries.size ? countries.size === 1 && countries.has(code) : mentions(location, code);
  });
  if (localOffice) return true;
  if (!market.test(text) && !headOffice.test(text)) return namesPlace(text);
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
