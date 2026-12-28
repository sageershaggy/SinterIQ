// Work on decoded text before a building number can be mistaken for an
// extension. Keep sentence, list and opening-hours boundaries intact.
const street =
  /(?<![\p{L}\p{M}\d])(?:road(?! (?:freight|transport|safety|repairs?|assistance|travel)\b)|rd|street|st|avenue|ave|boulevard|blvd|lane|ln|highway|hwy|corniche|district|(?:way|drive|dr)(?=\.? *,)|rue|route de|chemin|quartier|calle|avenida|paseo|barrio|viale|corso|piazza|rua|estrada|bairro|sokak|caddesi|mahallesi|улица|проспект|шоссе|переулок|район|شارع|طريق|كورنيش|الكورنيش|حي|منطقة|सड़क|मार्ग|रोड|गली|सडक)(?![\p{L}\p{M}])|(?:straße|strasse|gasse|platz|str\.|laan|straat|\p{L}weg)(?!\p{L})|(?:大街|街道|大道|丁目|番地|通り|거리|도로)|[\p{Script=Han}]{2}(?:路|街|道|区|區)/iu;
const named =
  /(?:^|, |\d )Via (?=\p{Lu})|(?:^|[ ,])(?:[\p{Lu}\d][\p{L}\p{M}\d'’.-]* +)(?:Way|Drive|Dr|Tower|Mall|Building)(?!\. )\b/u;
const location =
  /(?<![\p{L}\p{M}])(?:head office|(?:street |postal |office |registered )?address|adresse|anschrift|direcci[oó]n|indirizzo|endere[cç]o|adres|адрес|العنوان|المقر الرئيسي|عنوان|पता|住所|地址|주소)\s*[:：]|\b(?:office|unit|building|suite|villa|plot|flat|block|check-in desk) +(?:no\.? *|#)?\d+|(?:ground|first|second|\d+(?:st|nd|rd|th)?) +floor|p\.? *o\.? *box +\d+|مبنى|مبني|عمارة|مجمع|प्लॉट/iu;
// A district can be written without a street type. Require a location
// line, not a city in running prose or a city followed by its country.
const locality =
  /^(?:(?:Al|El)[- ][\p{L}\p{M} -]+, +(?!UAE|Saudi Arabia|United Arab Emirates)\p{Lu}[\p{L}\p{M} -]+|(?:\p{Lu}[\p{L}\p{M}'’-]+ ){0,4}\p{Lu}[\p{L}\p{M}'’-]+, +(?:Dubai|Sharjah|Abu Dhabi|Jeddah|Riyadh|Dammam|Doha|Manama|Muscat)|[\p{Script=Arabic} ]+، *(?:دبي|جدة|الرياض|أبو ظبي))(?:[,،]|$)/u;
const landmark =
  /\b(?:landmark *:|opp\.? +|opposite +|next to +|industrial area +\d+\b|(?:we are|located|based) in [\p{L}’' -]{2,60}, *(?:Dubai|Sharjah|Abu Dhabi|Jeddah|Riyadh|Dammam|Doha|Manama|Muscat)\b)/iu;
const separator =
  /$|[\n\t\v;!?。！？|·]|(?<!\b(?:opp|rd|st|ave|blvd|dr|ln|hwy|no|p|o|str))\.(?= |$)| (?=(?:opening hours|hours|open|closes?|daily|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b)/giu;

export function* streetAddresses(text: string) {
  let start = 0;
  let continuation = false;
  let previous = 0;
  for (const boundary of text.matchAll(separator)) {
    const part = text.slice(start, boundary.index);
    const line = part.trim();
    if (
      line &&
      (continuation ||
        street.test(line) ||
        named.test(line) ||
        location.test(line) ||
        landmark.test(line) ||
        locality.test(line))
    ) {
      // A break can separate a house number or name from its street type.
      const prior = text.slice(previous, start).trim();
      const folded =
        /[\n\t\v]/.test(text[start - 1] ?? '') &&
        /^(?:road|rd|street|st|avenue|ave|lane|boulevard|drive|way|district)\b/i.test(line) &&
        /^(?:[\p{L}\p{M}\d’'-]+ ){0,5}[\p{L}\p{M}\d’'-]+$/u.test(prior);
      const index = folded ? previous : start + part.indexOf(line);
      yield [index, start + part.indexOf(line) + line.length] as const;
      continuation = /[:：]$/.test(line);
    } else if (line) continuation = false;
    previous = start;
    start = boundary.index + boundary[0].length;
  }
}
