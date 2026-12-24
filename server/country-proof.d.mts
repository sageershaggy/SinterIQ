export function hasWholeWords(quote: string, value: string): boolean;
export function isGamblingOrHackedText(text: string): boolean;
export function sameCountry(a: string, b: string): boolean;
export function countriesInQuote(quote: string): Set<string>;
export function provesCompanyLocation(
  field: 'country' | 'city',
  value: string,
  quote: string,
): boolean;
