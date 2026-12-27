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

/**
 * Two readers have already read the whole site and agreed where the company is. This only checks
 * that the sentence they quote names that place and is not about where it sells. Never use it to
 * decide a country without a reader: provesCompanyLocation is for that.
 */
export function readerShowsCountry(country: string, quote: string) {
  if (provesCompanyLocation('country', country, quote)) return true;
  const [code] = countriesInQuote(country);
  if (!code || (market.test(quote) && !seat.test(quote))) return false;
  return countriesInQuote(quote.replace(/\bU\.\s?A\.\s?E\b\.?/gi, 'UAE')).has(code) || (cities[code] ?? []).some((city) => hasWholeWords(quote, city));
}

/** As landingNamesCompany, and also when only the spaces differ: "Avant Garde" and "Avantgarde". */
export function readerNamesCompany(name: string, quote: string) {
  if (landingNamesCompany(name, quote)) return true;
  const joined = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const words = name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  while (words.length > 1 && /^(?:llc|ltd|limited|inc|fze|fzc|fzco|fz|l|c|dmcc|pjsc|est|co|company)$/.test(words.at(-1)!)) words.pop();
  const wanted = words.join('');
  // An address is not the company naming itself.
  const prose = quote.replace(/\S*@\S+|(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|ae|sa|qa|kw|bh|om|me|co|io)\b/gi, ' ');
  return wanted.length >= 5 && joined(prose).includes(wanted);
}
