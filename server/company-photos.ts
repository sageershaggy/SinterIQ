import zlib from 'node:zlib';
import { decodeHTML } from 'entities';
import type { DB } from './database';
import { websiteKey } from './database';
import { DNA_MAX_HTML_BYTES } from '../shared/dna';
import type { BrandRequest } from './company-brand';

/** A picture from the company's own website, ready to be shown in its video. */
export interface CompanyPhoto {
  name: string;
  about: string;
  page: string;
  data: string;
}
interface Candidate {
  url: string;
  about: string;
  page: string;
  described: boolean;
}

const maxPhotos = 6;
const maxTries = 10;
const maxTotal = 3.5 * 1024 * 1024;
/** Logos, icons and other companies say nothing about the work. Portraits and reviews show private people. */
const notAScene =
  /logo|icon|favicon|sprite|avatar|badge|banner-ad|placeholder|payment|partner|client|customer|testimonial|review|award|certificat|portrait|headshot|\bteam\b|founder|\bceo\b|director|signature|flag|qr-?code|captcha|screenshot/i;

function attributes(tag: string) {
  const attrs: Record<string, string> = {};
  for (const m of tag.slice(0, 5000).matchAll(/([^\s=>/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
    attrs[m[1]!.toLowerCase()] ??= decodeHTML(m[2] ?? m[3] ?? '').trim();
  return attrs;
}

/** The pictures of one stored page, in page order. */
export function pagePhotos(html: string, pageUrl: string): Candidate[] {
  const found: Candidate[] = [];
  const site = websiteKey(pageUrl);
  for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
    const a = attributes(tag);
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
    found.push({ url: url.href, about, page: pageUrl, described: about.split(' ').length >= 3 });
  }
  return found;
}

/** The picture type by its first bytes, never by its name. */
function pictureType(bytes: Buffer) {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))) return 'png';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/**
 * Photos of the company's own work from its stored website pages. Described pictures come first. A site without
 * usable pictures gives an empty list, and the video is drawn instead. `clean` screens each description.
 */
export async function companyPhotos(
  db: DB,
  lead: { id: number; project_id: number; website: string },
  request: BrandRequest,
  clean: (text: string) => string = (text) => text,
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
  const ordered = [...seen.values()].sort((a, b) => Number(b.described) - Number(a.described)).slice(0, maxTries);
  const loaded = await Promise.all(ordered.map((photo) => request(photo.url, 'image').catch(() => null)));
  const photos: CompanyPhoto[] = [];
  let total = 0;
  ordered.forEach((photo, i) => {
    const bytes = loaded[i];
    const type = bytes && pictureType(bytes);
    // Under 12 KB it is a thumbnail or a plain shape.
    if (!bytes || !type || bytes.length < 12 * 1024 || photos.length >= maxPhotos || total + bytes.length > maxTotal) return;
    total += bytes.length;
    photos.push({
      name: 'photo' + (photos.length + 1),
      about: photo.described ? clean(photo.about) : 'No description. Use it only as a general view.',
      page: photo.page,
      data: `data:image/${type};base64,` + bytes.toString('base64'),
    });
  });
  return photos;
}
