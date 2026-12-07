import { checkedUrl, publicRequest } from '../network';
import { HttpError } from '../validation';
import { matchesTerms, plainText, postDay, type Connector, type RawPost } from './types';

const MAX_RSS_POSTS = 25;
const MAX_RSS_BYTES = 2_000_000;

function unwrapCdata(raw: string): string {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1');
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

function extractTag(block: string, tagNames: string[]): string {
  for (const tag of tagNames) {
    const escaped = tag.replace(':', '\\:');
    const match = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i'));
    if (match?.[1]) return unwrapCdata(match[1]).trim();
  }
  return '';
}

function extractAtomLink(block: string): string {
  // Prefer rel="alternate" if present, otherwise any <link href="...">
  const links = [...block.matchAll(/<link\b([^>]*)\/?>/gi)];
  let fallback = '';
  for (const match of links) {
    const attrs = match[1] || '';
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const href = (hrefMatch?.[1] || hrefMatch?.[2] || '').replace(/&amp;/g, '&').trim();
    if (!href) continue;
    const relMatch = attrs.match(/\brel\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const rel = (relMatch?.[1] || relMatch?.[2] || 'alternate').toLowerCase();
    if (rel === 'alternate') return href;
    if (!fallback) fallback = href;
  }
  return fallback;
}

function sanitizeFeedXml(xml: string): string {
  // Strip DOCTYPE/ENTITY declarations defensively (we never expand custom entities).
  return xml.replace(/<!DOCTYPE[\s\S]*?(?:\]>|>)/gi, '');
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
  for (const match of safeXml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = match[1];
    const title = extractTag(block, ['title']);
    const link = extractTag(block, ['link', 'guid']);
    const body = extractTag(block, ['content:encoded', 'description', 'summary']);
    const date = extractTag(block, ['pubDate', 'dc:date', 'date']);
    pushEntry(link, title, body, date);
  }

  // Atom <entry> blocks
  if (!posts.length) {
    for (const match of safeXml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
      const block = match[1];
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
