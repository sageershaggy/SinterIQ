import { traceNetwork, markRedirect } from './operations';
import { profileSiteInfo } from '../shared/dna';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { HttpError } from './validation';
import { categorize, readablePath } from './crawl';
import {
  siteHealthByteLimit,
  siteHealthMeasurements,
  type SiteHealthMeasurements,
} from './site-health';

export function isPublicIp(address: string): boolean {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}
export function checkedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, 'Enter a valid public website URL.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    (url.port && !['80', '443'].includes(url.port)) ||
    host === 'localhost' ||
    /\.(localhost|local|internal|test|invalid)$/i.test(host) ||
    (net.isIP(host) && !isPublicIp(host))
  ) {
    throw new HttpError(400, 'Only public HTTP(S) websites on standard ports are supported.');
  }
  return url;
}
export interface NetworkResponse {
  text: string;
  url: string;
  status: number;
  contentType: string;
}
/** A timeout known to have happened before the HTTP request could be sent. */
export class UnsentTimeout extends HttpError {
  constructor(message: string) {
    super(504, message);
  }
}
export async function publicRequest(
  ...args: Parameters<typeof performPublicRequest>
): Promise<NetworkResponse> {
  return traceNetwork(args[1]?.method ?? 'GET', () => performPublicRequest(...args), args[0]);
}
async function performPublicRequest(
  raw: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    timeout?: number;
    /** Absolute time in milliseconds, shared by DNS, the exchange and any redirects. */
    deadline?: number;
    /**
     * Separate, much shorter deadline for establishing the TCP connection. `timeout` covers the
     * whole exchange, which a model answer legitimately needs 90s of; reaching the host does not.
     * Without this, a destination with no route holds the connection in SYN-retry for the entire
     * `timeout` — and because callers hold a concurrency slot meanwhile, one unreachable provider
     * stalls unrelated work. Reaching a host either happens quickly or is not going to.
     */
    connectTimeout?: number;
    maxBytes?: number;
    /** False for a request carrying credentials: a redirect must never receive them. */
    followRedirects?: boolean;
    /** Applied before DNS for the initial request and every redirect. */
    allowUrl?: (url: URL) => boolean | Promise<boolean>;
  } = {},
  redirects = 0,
): Promise<NetworkResponse> {
  const url = checkedUrl(raw);
  if (options.allowUrl && !(await options.allowUrl(url))) {
    throw new HttpError(400, 'Website address is outside the allowed crawl.');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  function withinDeadline(limit: number) {
    if (options.deadline === undefined) return limit;
    const remaining = options.deadline - Date.now();
    if (remaining <= 0) throw new UnsentTimeout('Request deadline reached.');
    return Math.min(limit, remaining);
  }
  const dnsTimeout = withinDeadline(5000);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const records = await Promise.race([
    dns.lookup(hostname, { all: true }).catch(error => {
      if (error.code === 'ETIMEDOUT') throw new UnsentTimeout('Website DNS lookup timed out.');
      throw error;
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new UnsentTimeout('Website DNS lookup timed out.')), dnsTimeout);
    }),
  ]).finally(() => clearTimeout(timer));
  if (!records.length || records.some((r) => !isPublicIp(r.address)))
    throw new HttpError(400, 'The website resolves to a private or reserved network.');
  const address = records.find((r) => r.family === 4) || records[0];
  const response = await new Promise<{
    status: number;
    type: string;
    location?: string;
    text: string;
  }>((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: options.method || 'GET',
        agent: false,
        headers: {
          'User-Agent': 'InnovistaResearchAI/2.0',
          'Accept-Encoding': 'identity',
          ...options.headers,
        },
        // Pin the already-validated address for this connection. TLS still verifies the original hostname.
        lookup: ((_host: string, opts: { all?: boolean }, cb: Function) =>
          opts.all ? cb(null, [address]) : cb(null, address.address, address.family)) as never,
        signal: AbortSignal.timeout(withinDeadline(options.timeout || 12000)),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let aborted = false;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > (options.maxBytes || 1_000_000)) {
            aborted = true;
            const tooLarge = new HttpError(413, 'The remote response is too large.');
            reject(tooLarge);
            res.destroy();
            request.destroy(tooLarge);
          } else chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          if (aborted) return;
          resolve({
            status: res.statusCode || 502,
            type: String(res.headers['content-type'] || ''),
            location: res.headers.location,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    // Fail fast when the host cannot be reached at all, rather than sitting in SYN-retry until
    // the full `timeout` expires. Cleared as soon as the socket connects.
    const connectMs = options.connectTimeout ?? 10000;
    let connecting = false;
    request.on('socket', (socket) => {
      if (!socket.connecting) return;
      connecting = true;
      const deadline = setTimeout(() => {
        request.destroy(
          new UnsentTimeout(
            'Could not reach ' + url.hostname + ' (no response within ' + Math.round(connectMs / 1000) +
              's of connecting). Check the provider URL and this server\'s outbound network.',
          ),
        );
      }, connectMs);
      const clear = () => clearTimeout(deadline);
      socket.once('connect', () => {
        connecting = false;
        clear();
      });
      socket.once('close', clear);
      socket.once('error', clear);
    });
    request.on('error', (error: NodeJS.ErrnoException) => {
      // The socket or overall deadline can expire before our connection timer.
      if (connecting && (error.code === 'ETIMEDOUT' || error.name === 'AbortError'))
        reject(new UnsentTimeout('Connection timed out.'));
      else reject(error);
    });
    request.end(options.body);
  });
  if (response.status >= 300 && response.status < 400) {
    markRedirect(response.status);
    if (
      options.method === 'POST' ||
      options.followRedirects === false ||
      !response.location ||
      redirects >= 3
    )
      throw new HttpError(502, 'Remote redirect refused. Use the final public URL.');
    return publicRequest(new URL(response.location, url).href, options, redirects + 1);
  }
  return {
    text: response.text,
    url: url.href,
    status: response.status,
    contentType: response.type,
  };
}
const productLinks =
  /about|company|product|application|engineering|unternehmen|ueber|produkte|anwendung/i;
/** Where a company's own site names its people: contact, team, imprint and about pages. */
const contactLinkPattern =
  /contact|kontakt|team|people|staff|leadership|management|imprint|impressum|about|ueber-uns|uber-uns|who-we-are/i;
export function researchLinks(
  html: string,
  base: string,
  pattern: RegExp = productLinks,
  limit = 2,
): string[] {
  const links = new Set<string>();
  const origin = new URL(base);
  for (const match of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const url = new URL(match[1].replace(/&amp;/g, '&'), origin);
      url.hash = '';
      if (url.origin === origin.origin && pattern.test(url.pathname) && url.href !== origin.href)
        links.add(url.href);
    } catch {
      /* Ignore malformed links in untrusted HTML. */
    }
  }
  return [...links].slice(0, limit);
}
/**
 * Same-site links a crawl may choose from (server/crawl.ts): every link to a page of a known
 * kind — about, services, products, industries, careers, news, case studies, contact — in the
 * order the page carries them. The crawl, not this list, decides which are read.
 */
export function siteLinks(html: string, base: string, limit = 40): string[] {
  const links = new Set<string>();
  const origin = new URL(base);
  for (const match of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    if (links.size >= limit) break;
    try {
      const url = new URL(match[1].replace(/&amp;/g, '&'), origin);
      url.hash = '';
      if (url.origin === origin.origin && url.href !== origin.href && categorize(url.href) !== 'other')
        links.add(url.href);
    } catch {
      /* Ignore malformed links in untrusted HTML. */
    }
  }
  return [...links];
}
export interface SiteLink {
  url: string;
  text: string;
}

/** Keep labels for discovery, independently of the category and contact plans. */
export function extractSiteLinks(html: string, base: string): SiteLink[] {
  const origin = new URL(base);
  origin.hash = '';
  const links = new Map<string, SiteLink>();
  const visible = html.replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  for (const match of visible.matchAll(/<a\s+([^<>]*)>([^]*?)(?=<\/a\s*>|<a\s|$)/gi)) {
    const href = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[1]);
    if (!href) continue;
    try {
      const url = new URL((href[1] ?? href[2] ?? href[3]).replace(/&amp;/g, '&'), origin);
      url.hash = '';
      if (url.origin !== origin.origin || url.href === origin.href || url.href.length > 2048) continue;
      checkedUrl(url.href);
      if (!links.get(url.href)?.text) {
        const text = websiteText(match[2].replace(/\p{Cc}/gu, ' ')).slice(0, 80);
        links.set(url.href, { url: url.href, text });
      }
      if (links.size === 150) break;
    } catch {
      // Ignore malformed or non-public addresses.
    }
  }
  return [...links.values()];
}

export interface WebsitePage {
  url: string;
  content: string;
  truncated: boolean;
  /** Same-site links to pages of a known kind (siteLinks), for the crawl to choose from. */
  links?: string[];
  site_links?: SiteLink[];
  /** Same-site contact, team, imprint and about pages, for finding the company's people. */
  contact_links?: string[];
  health?: SiteHealthMeasurements;
  /** Raw HTML when requested by callers that store it (e.g. Company DNA). */
  html?: string;
  /** Clean text title extracted from <title> when available. */
  title?: string;
  /** HTTP status code of the final response. */
  status?: number;
}
export function extractHtmlTitle(html: string): string {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match) return '';
  return match[1]
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}
export function websiteText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}
export async function fetchWebsite(
  raw: string,
  options: {
    measureHealth?: boolean;
    deadline?: number;
    maxBytes?: number;
    timeout?: number;
    maxContentLength?: number;
    includeHtml?: boolean;
    allowUrl?: (url: URL) => boolean | Promise<boolean>;
  } = {},
): Promise<WebsitePage> {
  const start = performance.now();
  const maxBytes =
    options.maxBytes ?? (options.measureHealth ? siteHealthByteLimit : undefined);
  const response = await publicRequest(raw, {
    deadline: options.deadline,
    allowUrl: (url) => readablePath(url) && !profileSiteInfo(url.href) && (options.allowUrl?.(url) ?? true),
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
  });
  const durationMs = performance.now() - start;
  if (response.status < 200 || response.status >= 300)
    throw new HttpError(
      422,
      'The website could not be read (HTTP ' +
        response.status +
        '). Attach a document or paste source text instead.',
    );
  if (!/text\/(html|plain)|application\/xhtml\+xml/i.test(response.contentType))
    throw new HttpError(
      422,
      'This URL does not serve a readable web page. Upload documents through the source library.',
    );
  const text = websiteText(response.text);
  if (text.length < 80)
    throw new HttpError(
      422,
      'The page has too little readable text. Paste its content or upload a document.',
    );
  const maxContent = options.maxContentLength ?? 30000;
  const isHtml = /(?:text\/html|application\/xhtml\+xml)/i.test(response.contentType);
  return {
    url: response.url,
    content: text.slice(0, maxContent),
    truncated: text.length > maxContent,
    links: siteLinks(response.text, response.url),
    site_links: isHtml ? extractSiteLinks(response.text, response.url) : [],
    contact_links: researchLinks(response.text, response.url, contactLinkPattern, 3),
    status: response.status,
    ...(isHtml ? { title: extractHtmlTitle(response.text) } : {}),
    ...(options.includeHtml && isHtml ? { html: response.text } : {}),
    ...(isHtml
      ? {
          health: siteHealthMeasurements(
            response.text,
            response.url,
            Buffer.byteLength(response.text),
            durationMs,
            text,
          ),
        }
      : {}),
  };
}
