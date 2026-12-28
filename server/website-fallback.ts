import { Parser } from 'htmlparser2';
import { hiddenFromProof } from './visible-text';

type Add = (value: unknown) => void;

function businessDetails(json: string, add: Add) {
  let root: unknown;
  try {
    root = JSON.parse(json);
  } catch {
    return;
  }
  // Traverse arrays and graphs without recursion or resolving remote contexts.
  const pending = [root];
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item)) {
      for (const child of item) pending.push(child);
      continue;
    }
    const record = item as Record<string, unknown>;
    pending.push(record['@graph']);
    const type = record['@type'];
    if (
      !(Array.isArray(type) ? type : [type]).some(
        (t) =>
          typeof t === 'string' &&
          /^(?:https?:\/\/schema\.org\/)?(?:Organization|LocalBusiness)$/i.test(t),
      )
    )
      continue;
    add(record.name);
    const address = record.address;
    for (const part of Array.isArray(address) ? address : [address]) {
      if (typeof part === 'string') add(part);
      else if (part && typeof part === 'object') {
        add(part.streetAddress);
        add(part.addressLocality);
        add(part.addressRegion);
        add(part.postalCode);
        add(part.addressCountry?.name ?? part.addressCountry);
      }
    }
    // Keep telephone out of reader text altogether. The original HTML stays
    // available to contact extraction. Email follows the usual screening path.
    for (const email of Array.isArray(record.email) ? record.email : [record.email])
      if (typeof email === 'string') add(email.replace(/^mailto:/i, ''));
  }
}

/** Only for a sparse page. Do not expose arbitrary script bodies or hidden descendants. */
export function supplementText(html: string, original: string) {
  const parts = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== 'string') return;
    const text = value.replace(/\s+/g, ' ').trim();
    if (text) parts.add(text);
  };
  add(original);
  let hidden = 0;
  let noscript = 0;
  let words = '';
  let json: string | undefined;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (hidden) {
        hidden++;
        return;
      }
      if (
        name === 'script' &&
        !hiddenFromProof('div', attrs) &&
        /^application\/ld\+json(?:\s*;.*)?$/i.test(attrs.type?.trim() ?? '')
      )
        json = '';
      if (hiddenFromProof(name === 'noscript' ? 'div' : name, attrs)) {
        hidden = 1;
        return;
      }
      if (
        name === 'meta' &&
        /^(description|og:title|og:description)$/i.test((attrs.property ?? attrs.name ?? '').trim())
      )
        add(attrs.content);
      if (name === 'noscript') noscript++;
      if (noscript) words += ' ';
    },
    ontext(text) {
      if (json !== undefined) json += text;
      else if (!hidden && noscript) words += text;
    },
    onclosetag(name, implied) {
      if (hidden) {
        if (--hidden === 0 && json !== undefined) {
          if (!implied) businessDetails(json, add);
          json = undefined;
        }
        return;
      }
      if (noscript) words += ' ';
      if (name === 'noscript' && --noscript === 0) {
        add(words);
        words = '';
      }
    },
  });
  parser.end(html);
  return [...parts].join(' ');
}

/** Read locations only. No external entities, sitemap recursion or fetching here. */
export function sitemapLocations(xml: string) {
  const locations: string[] = [];
  let loc: string | undefined;
  const parser = new Parser(
    {
      onopentag(name) {
        if (name === 'loc' && locations.length < 1000) loc = '';
      },
      ontext(value) {
        if (loc !== undefined) loc = loc.length + value.length <= 2048 ? loc + value : undefined;
      },
      onclosetag(name, implied) {
        if (name === 'loc' && loc && !implied) locations.push(loc.trim());
        loc = undefined;
      },
    },
    { xmlMode: true },
  );
  parser.end(xml);
  return locations;
}
