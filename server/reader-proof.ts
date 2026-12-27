import { countriesInQuote, hasWholeWords, provesCompanyLocation } from './country-proof.mjs';
import { landingNamesCompany } from './website-decision';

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
  /\b(?:ship(?:s|ped|ping)?|deliver(?:s|ed|ing|y|ies)?|export(?:s|ed|ing)?|suppl(?:y|ies|ied|ying))\b[^.]{0,60}\b(?:to|across|within|throughout)\b|\b(?:clients?|customers?|distributors?|dealers?)\s+(?:in|across)\b/i;
const seat = /\b(?:based|headquartered|head ?quarters?|head office|main office|registered (?:office|in)|address)\b/i;
const headOffice = /\b(?:based (?:in|at)|headquartered|head ?quarters?|head office|main office|registered office|HQ)\b/i;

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
  // Two office addresses are fine. A stated head office elsewhere is not.
  const office = headOffice.exec(text);
  if (office) {
    const location = text.slice(office.index + office[0].length)
      .split(/[|;\n]|[.!?]\s+|\b(?:with|and|but|while|branch|offices?)\b/i)[0].split(market)[0];
    const [place] = countriesInQuote(location);
    if (place ? place !== code : Object.keys(cities).some(other => other !== code && mentions(location, other)))
      return false;
  }
  if (provesCompanyLocation('country', country, quote)) return true;
  const namesPlace = (part: string) => countriesInQuote(part).has(code) || mentions(part, code);
  if (!market.test(text)) return namesPlace(text);
  return text.split(/[|;\n]|[.!?]\s+|\b(?:and|but|while|whereas)\b/i).some(part => {
    const location = part.split(market)[0];
    return seat.test(location) && namesPlace(location);
  });
}

/** As landingNamesCompany, and also when only the spaces differ: "Avant Garde" and "Avantgarde". */
export function readerNamesCompany(name: string, quote: string) {
  if (landingNamesCompany(name, quote)) return true;
  const joined = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const words = name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  while (words.length > 1 && /^(?:llc|ltd|limited|inc|fze|fzc|fzco|fz|l|c|dmcc|pjsc|est|co|company)$/.test(words.at(-1)!)) words.pop();
  const wanted = words.join('');
  // An address is not the company naming itself.
  const prose = quote.replace(/\S*@\S+|(?:https?:\/\/|www\.)\S+|(?<![\p{L}\p{N}-])(?:[\p{L}\p{N}-]+\.)+(?:xn--[\w-]+|\p{L}{2,})(?::\d+)?(?:[/?#]\S*)?/giu, ' ');
  return wanted.length >= 5 && joined(prose).includes(wanted);
}
