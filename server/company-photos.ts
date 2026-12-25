import zlib from 'node:zlib';
import type { DB } from './database';
import { websiteKey } from './database';
import { DNA_MAX_HTML_BYTES } from '../shared/dna';
import { attributes, tagEnd, type BrandRequest } from './company-brand';
import { rasterKind, rasterSize } from './brand-logo';

/** A picture from the company's own website, ready to be shown in its video. */
export interface CompanyPhoto {
  name: string;
  about: string;
  data: string;
}
interface Candidate {
  url: string;
  about: string;
  described: boolean;
}

const maxPhotos = 6;
const maxTries = 10;
const maxTotal = 3.5 * 1024 * 1024;
const maxTags = 300;
/** A small file can unpack to a huge picture, so the size it claims is checked before anything opens it. */
const maxSide = 6000;
const maxPixels = 24_000_000;
/** Logos, icons and other companies say nothing about the work. Portraits and reviews show private people. */
const notAScene =
  /logo|icon|favicon|sprite|avatar|badge|banner-ad|placeholder|payment|partner|client|customer|testimonial|review|award|certificat|portrait|headshot|\bteam\b|founder|\bceo\b|director|signature|flag|qr-?code|captcha|screenshot/i;

/** The pictures of one stored page, in page order. */
export function pagePhotos(html: string, pageUrl: string): Candidate[] {
  const found: Candidate[] = [];
  const site = websiteKey(pageUrl);
  const opening = /<img(?=[\s/>])/gi;
  for (let n = 0, m = opening.exec(html); m && n < maxTags; n++, m = opening.exec(html)) {
    const end = tagEnd(html, opening.lastIndex);
    if (end < 0) break;
    const a = attributes(html.slice(opening.lastIndex, end));
    opening.lastIndex = end + 1;
    const source = [a['data-src'], a['data-lazy-src'], a.src].find((x) => x && !x.startsWith('data:'));
    if (!source) continue;
    let url: URL;
    try {
      url = new URL(source, pageUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || websiteKey(url.origin) !== site) continue;
    const about = (a.alt ?? '').replace(/\s+/g, ' ').slice(0, 160);
    if (/\.(?:svg|gif|ico)(?:$|\?)/i.test(url.href) || notAScene.test(url.pathname + ' ' + about + ' ' + (a.class ?? ''))) continue;
    if ([a.width, a.height].some((x) => x && Number(x) > 0 && Number(x) < 200)) continue;
    found.push({ url: url.href, about, described: about.split(' ').length >= 3 });
  }
  return found;
}

/** WebP keeps its size in one of three places, by the kind of its first part. */
function webpSize(b: Buffer) {
  if (b.length < 30) return null;
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X' && b[20] & 2) return null; // Animated: it would run on its own clock.
  if (kind === 'VP8X') return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  if (kind === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (kind !== 'VP8L') return null;
  const bits = b.readUInt32LE(21);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

/** An animated PNG says so in a part before its first picture data, however much text comes earlier. */
function movingPng(b: Buffer) {
  for (let at = 8; at + 8 <= b.length; at += 12 + b.readUInt32BE(at)) {
    const kind = b.toString('latin1', at + 4, at + 8);
    if (kind === 'acTL') return true;
    if (kind === 'IDAT') return false;
  }
  return false;
}

/** The type of a usable photo by its first bytes, never by its name. */
function photoType(bytes: Buffer) {
  const webp = bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
  const type = webp ? 'image/webp' : rasterKind(bytes);
  if (!type || !/^image\/(?:webp|jpeg|png)$/.test(type)) return null;
  if (type === 'image/png' && movingPng(bytes)) return null;
  const size = webp ? webpSize(bytes) : rasterSize(bytes, type);
  if (!size || size.width < 420 || size.height < 280) return null;
  return Math.max(size.width, size.height) <= maxSide && size.width * size.height <= maxPixels ? type : null;
}

/**
 * Photos of the company's own work from its stored website pages. One without a description is left out: it can
 * show anything, such as a private person. A site without
 * usable pictures gives an empty list, and the video is drawn instead. Descriptions are as written on the site.
 */
export async function companyPhotos(
  db: DB,
  lead: { id: number; project_id: number; website: string },
  request: BrandRequest,
): Promise<CompanyPhoto[]> {
  const key = websiteKey(lead.website);
  if (!key) return [];
  const pages = db
    .prepare(
      `SELECT url,html_gz FROM dna_sources WHERE project_id=? AND lead_id=? AND kind='website' AND html_gz IS NOT NULL
        AND superseded_at IS NULL ORDER BY page_kind='home' DESC,id LIMIT 20`,
    )
    .all(lead.project_id, lead.id) as { url: string; html_gz: Buffer }[];
  const seen = new Map<string, Candidate>();
  for (const page of pages) {
    if (websiteKey(page.url) !== key) continue;
    try {
      const html = zlib.gunzipSync(page.html_gz, { maxOutputLength: DNA_MAX_HTML_BYTES }).toString('utf8');
      for (const photo of pagePhotos(html, page.url)) {
        const known = seen.get(photo.url);
        if (!known || (!known.described && photo.described)) seen.set(photo.url, photo);
      }
    } catch {
      /* One unreadable page does not stop the others. */
    }
  }
  const ordered = [...seen.values()].filter((photo) => photo.described).slice(0, maxTries);
  const loaded = await Promise.all(ordered.map((photo) => request(photo.url, 'image').catch(() => null)));
  const photos: CompanyPhoto[] = [];
  let total = 0;
  ordered.forEach((photo, i) => {
    const bytes = loaded[i];
    // Under 12 KB it is a thumbnail, a plain shape or a broken file.
    if (!bytes || bytes.length < 12 * 1024) return;
    const type = photoType(bytes);
    if (!type || photos.length >= maxPhotos || total + bytes.length > maxTotal) return;
    total += bytes.length;
    photos.push({
      name: 'photo' + (photos.length + 1),
      about: photo.about,
      data: `data:${type};base64,` + bytes.toString('base64'),
    });
  });
  return photos;
}
