import type { WebsitePage } from './network';

export const siteHealthByteLimit = 3_000_000;

export interface SiteHealthMeasurements {
  viewport: boolean;
  socialLink: boolean;
  bytes: number;
  durationMs: number;
  copyrightYear?: number;
}

const socialDomains = [
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'tiktok.com',
  'twitter.com',
  'x.com',
  'youtube.com',
];

export function siteHealthMeasurements(
  html: string,
  url: string,
  bytes: number,
  durationMs: number,
  readableText?: string,
): SiteHealthMeasurements {
  const markup = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const viewport = /<meta\b[^<>]*\sname\s*=\s*(?:"viewport"|'viewport'|viewport(?=[\s/>]))/i.test(
    markup,
  );
  let socialLink = false;
  for (const match of markup.matchAll(
    /<a\b[^<>]*\shref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi,
  )) {
    try {
      const link = new URL(match[1] ?? match[2] ?? match[3], url);
      socialLink =
        ['http:', 'https:'].includes(link.protocol) &&
        link.pathname !== '/' &&
        socialDomains.some(
          (domain) => link.hostname === domain || link.hostname.endsWith('.' + domain),
        );
      if (socialLink) break;
    } catch {
      // A malformed destination provides no signal.
    }
  }
  const copyrightYear = readableText === undefined ? undefined : newestCopyright(readableText);
  return { viewport, socialLink, bytes, durationMs, copyrightYear };
}

function newestCopyright(text: string) {
  let latest = 0;
  for (const match of text.matchAll(
    /(?:©|&copy;|&#169;|&#x0*a9;|\(c\)|\bcopyright\b)\s*(\d{4})(?:\s*[–—-]\s*(\d{4}))?/gi,
  ))
    latest = Math.max(latest, Number(match[1]), Number(match[2] ?? 0));
  return latest;
}

type FindingId =
  'no_website' | 'no_https' | 'no_viewport' | 'old_copyright' | 'heavy_page' | 'slow' | 'no_social';

export function siteHealth(page: WebsitePage | null, now = new Date()) {
  const findings: Array<{ id: FindingId; text: string }> = [];
  if (!page) {
    findings.push({ id: 'no_website', text: 'No public website was verified for this lead.' });
    return { findings };
  }
  const add = (id: FindingId, text: string) => findings.push({ id, text });
  if (new URL(page.url).protocol !== 'https:')
    add('no_https', 'The home page was served over HTTP.');
  if (page.health?.viewport === false)
    add('no_viewport', 'The home page does not declare a mobile viewport.');
  const newest = page.health?.copyrightYear ?? newestCopyright(page.content);
  if (newest && now.getUTCFullYear() - newest >= 3)
    add('old_copyright', 'The newest copyright year on the home page is ' + newest + '.');
  if (page.health && page.health.bytes > siteHealthByteLimit)
    add('heavy_page', 'The home page response exceeded 3 MB.');
  if (page.health && page.health.durationMs > 4000)
    add('slow', 'The home page took more than 4 seconds to fetch.');
  if (page.health?.socialLink === false)
    add('no_social', 'No links to common social platforms were found on the home page.');
  return { findings };
}
