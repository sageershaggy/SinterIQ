import { checkedUrl, publicRequest } from '../network';
import { HttpError } from '../validation';
import { matchesTerms, plainText, postDay, type Connector, type RawPost } from './types';

const MAX_RSS_POSTS = 25;
const MAX_RSS_BYTES = 2_000_000;

function isTagBoundary(ch: string | undefined): boolean {
  return ch === '>' || ch === '/' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/**
 * Linear O(N) removal of <!DOCTYPE ...> declarations without regex backtracking.
 * Custom XML entities are never expanded.
 */
function sanitizeFeedXml(xml: string): string {
  const lower = xml.toLowerCase();
  let pos = 0;
  let out = '';
  while (pos < xml.length) {
    const start = lower.indexOf('<!doctype', pos);
    if (start === -1) {
      out += xml.slice(pos);
      break;
    }
    out += xml.slice(pos, start);
    const openBracket = xml.indexOf('[', start);
    const closeGt = xml.indexOf('>', start);
    if (closeGt === -1) {
      // Unclosed DOCTYPE declaration — drop remainder safely in O(1).
      break;
    }
    if (openBracket !== -1 && openBracket < closeGt) {
      const closeSubset = xml.indexOf(']>', openBracket + 1);
      if (closeSubset === -1) break;
      pos = closeSubset + 2;
    } else {
      pos = closeGt + 1;
    }
  }
  return out;
}

/** Linear O(N) CDATA unwrapping without regex backtracking. */
function unwrapCdata(raw: string): string {
  const lower = raw.toLowerCase();
  let pos = 0;
  let out = '';
  while (pos < raw.length) {
    const start = lower.indexOf('<![cdata[', pos);
    if (start === -1) {
      out += raw.slice(pos);
      break;
    }
    out += raw.slice(pos, start);
    const end = raw.indexOf(']]>', start + 9);
    if (end === -1) {
      // Unclosed CDATA — keep rest verbatim and exit immediately.
      out += raw.slice(start + 9);
      break;
    }
    out += raw.slice(start + 9, end);
    pos = end + 3;
  }
  return out;
}

function decodeNumericEntities(raw: string): string {
  return raw
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ' ';
    });
}

/** Linear O(N) extraction of all closed <tagName>...</tagName> inner contents. */
function extractBlocks(xml: string, tagName: string): string[] {
  const lower = xml.toLowerCase();
  const openToken = '<' + tagName.toLowerCase();
  const closeToken = '</' + tagName.toLowerCase() + '>';
  const blocks: string[] = [];
  let pos = 0;

  while (pos < xml.length) {
    const start = lower.indexOf(openToken, pos);
    if (start === -1) break;
    const afterName = xml[start + openToken.length];
    if (!isTagBoundary(afterName)) {
      pos = start + openToken.length;
      continue;
    }
    const openEnd = xml.indexOf('>', start + openToken.length);
    if (openEnd === -1) break;
    if (xml[openEnd - 1] === '/') {
      pos = openEnd + 1;
      continue;
    }
    const closeIdx = lower.indexOf(closeToken, openEnd + 1);
    if (closeIdx === -1) break;
    blocks.push(xml.slice(openEnd + 1, closeIdx));
    pos = closeIdx + closeToken.length;
  }
  return blocks;
}

/** Linear O(N) extraction of the first matching closed tag inside an entry block. */
function extractTag(block: string, tagNames: string[]): string {
  const lower = block.toLowerCase();
  for (const tag of tagNames) {
    const openToken = '<' + tag.toLowerCase();
    const closeToken = '</' + tag.toLowerCase() + '>';
    let pos = 0;
    while (pos < block.length) {
      const start = lower.indexOf(openToken, pos);
      if (start === -1) break;
      const afterName = block[start + openToken.length];
      if (!isTagBoundary(afterName)) {
        pos = start + openToken.length;
        continue;
      }
      const openEnd = block.indexOf('>', start + openToken.length);
      if (openEnd === -1) break;
      if (block[openEnd - 1] === '/') {
        pos = openEnd + 1;
        continue;
      }
      const closeIdx = lower.indexOf(closeToken, openEnd + 1);
      if (closeIdx === -1) break;
      const content = unwrapCdata(block.slice(openEnd + 1, closeIdx)).trim();
      if (content) return content;
      pos = closeIdx + closeToken.length;
    }
  }
  return '';
}

/** Linear O(N) extraction of Atom <link href="..."> preferring rel="alternate". */
function extractAtomLink(block: string): string {
  const lower = block.toLowerCase();
  let pos = 0;
  let fallback = '';
  while (pos < block.length) {
    const start = lower.indexOf('<link', pos);
    if (start === -1) break;
    const afterName = block[start + 5];
    if (!isTagBoundary(afterName)) {
      pos = start + 5;
      continue;
    }
    const end = block.indexOf('>', start + 5);
    if (end === -1) break;
    const attrs = block.slice(start + 5, end);
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const href = (hrefMatch?.[1] || hrefMatch?.[2] || '').replace(/&amp;/g, '&').trim();
    if (href) {
      const relMatch = attrs.match(/\brel\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
      const rel = (relMatch?.[1] || relMatch?.[2] || 'alternate').toLowerCase();
      if (rel === 'alternate') return href;
      if (!fallback) fallback = href;
    }
    pos = end + 1;
  }
  return fallback;
}

export function parseFeedXml(xml: string, filterQuery: string): RawPost[] {
  const safeXml = sanitizeFeedXml(xml);
  const posts: RawPost[] = [];
  const seenUrls = new Set<string>();

  const pushEntry = (rawUrl: string, rawTitle: string, rawBody: string, rawDate: string) => {
    if (posts.length >= MAX_RSS_POSTS) return;
    const url = decodeNumericEntities(unwrapCdata(rawUrl)).replace(/&amp;/g, '&').trim();
    const title = plainText(decodeNumericEntities(rawTitle)).slice(0, 500);
    const body = plainText(decodeNumericEntities(rawBody)).slice(0, 12_000);
    if (!url || !title) return;
    if (seenUrls.has(url)) return;
    const searchable = [title, body].filter(Boolean).join(' ');
    if (filterQuery.trim() && !matchesTerms(filterQuery, searchable)) return;
    seenUrls.add(url);
    posts.push({
      source: 'rss',
      url,
      title,
      text: body || title,
      posted_at: postDay(rawDate),
      company_hint: '',
    });
  };

  // RSS 2.0 <item> blocks
  for (const block of extractBlocks(safeXml, 'item')) {
    if (posts.length >= MAX_RSS_POSTS) break;
    const title = extractTag(block, ['title']);
    const link = extractTag(block, ['link', 'guid']);
    const body = extractTag(block, ['content:encoded', 'description', 'summary']);
    const date = extractTag(block, ['pubDate', 'dc:date', 'date']);
    pushEntry(link, title, body, date);
  }

  // Atom <entry> blocks
  if (!posts.length) {
    for (const block of extractBlocks(safeXml, 'entry')) {
      if (posts.length >= MAX_RSS_POSTS) break;
      const title = extractTag(block, ['title']);
      const link = extractAtomLink(block) || extractTag(block, ['id']);
      const body = extractTag(block, ['content', 'summary']);
      const date = extractTag(block, ['published', 'updated']);
      pushEntry(link, title, body, date);
    }
  }

  return posts;
}

export const rss: Connector = async (query, deps) => {
  const rawUrl = (query.feed_url || '').trim();
  if (!rawUrl) throw new HttpError(400, 'RSS feed URL is missing.');
  const url = checkedUrl(rawUrl);
  if (url.protocol !== 'https:') {
    throw new HttpError(400, 'RSS feed URLs must use HTTPS.');
  }
  let xml: string;
  if (deps.fetchText) {
    xml = await deps.fetchText(url.href);
  } else {
    const response = await publicRequest(url.href, {
      maxBytes: MAX_RSS_BYTES,
      followRedirects: false,
      timeout: 12_000,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error('RSS feed request failed.');
    }
    xml = response.text;
  }
  return parseFeedXml(xml, query.query);
};
