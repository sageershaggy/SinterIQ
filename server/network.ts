import { decodeHTML } from 'entities';
import { traceNetwork, markRedirect } from './operations';
import { profileSiteInfo } from '../shared/dna';
import { pipeline, Transform, type Readable } from 'node:stream';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { TLSSocket } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { websiteChain } from './website-issuer';
import dns from 'node:dns/promises';
import { isPublicIp, publicReaderAddress, publicUrl } from '../shared/public-url';
export { isPublicIp };
import { HttpError } from './validation';
import {
  decodedBody,
  decodeText,
  isBinaryFile,
  isDecodeError,
  isGarbled,
  unreadablePage,
} from './response-text';
import { visibleText } from './visible-text';
import { categorize, crawlLimit, pageKey, readablePath } from './crawl';
import { sitemapLocations, supplementText } from './website-fallback';
import {
  siteHealthByteLimit,
  siteHealthMeasurements,
  type SiteHealthMeasurements,
} from './site-health';

export function checkedUrl(raw: string): URL {
  const url = publicUrl(raw);
  if (!url) throw new HttpError(400, 'Only public HTTP(S) websites on standard ports are supported.');
  return url;
}
export interface NetworkResponse {
  headers?: Record<string, string | string[] | undefined>;
  text: string;
  url: string;
  status: number;
  contentType: string;
}
export function isEventStream(status: number, contentType: string) {
  return status >= 200 && status < 300 && /^text\/event-stream(?:\s*;|$)/i.test(contentType);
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
type RequestOptions = {
  signal?: AbortSignal;
  /** Consume successful event streams incrementally. Other responses still return text. */
  onEventStreamChunk?: (chunk: Buffer) => void;
  /** Synchronous authorization after DNS, immediately before opening each pinned request. */
  beforeOpen?: () => void;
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
  /** latin1 keeps every byte, for images. */
  encoding?: 'utf8' | 'latin1';
  /** False for a request carrying credentials: a redirect must never receive them. */
  followRedirects?: boolean;
  /** Only public website reads inspect HTML for a redirect. */
  websiteRedirects?: boolean;
  /** Public robots rules need the same TLS and HTTP handling as the website. */
  robots?: boolean;
  /** Also enforce the browser's narrower IPv6 range on its policy and issuer requests. */
  readerAddress?: boolean;
  /** Applied before DNS for the initial request and every redirect. */
  allowUrl?: (url: URL) => boolean | Promise<boolean>;
};

// Both buffered requests and streaming downloads use a fresh socket pinned to a checked IP.
async function openPinned(url: URL, options: RequestOptions, tls?: {
  capture?: (leaf: Buffer) => void;
  ca?: string[];
}): Promise<http.IncomingMessage> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  function withinDeadline(limit: number) {
    if (options.deadline === undefined) return limit;
    const remaining = options.deadline - Date.now();
    if (remaining <= 0) throw new UnsentTimeout('Request deadline reached.');
    return Math.min(limit, remaining);
  }
  const { signal } = options;
  signal?.throwIfAborted();
  const dnsTimeout = withinDeadline(Math.min(5000, options.timeout ?? 5000));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abortLookup: () => void;
  const records = await Promise.race([
    dns.lookup(hostname, { all: true }).catch(error => {
      if (error.code === 'ETIMEDOUT') throw new UnsentTimeout('Website DNS lookup timed out.');
      throw error;
    }),
    new Promise<never>((_, reject) => {
      abortLookup = () => reject(signal?.reason);
      signal?.addEventListener('abort', abortLookup, { once: true });
      timer = setTimeout(() => reject(new UnsentTimeout('Website DNS lookup timed out.')), dnsTimeout);
    }),
  ]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortLookup);
  });
  const allowedAddress = options.readerAddress ? publicReaderAddress : isPublicIp;
  if (!records.length || records.some((r) => !allowedAddress(r.address)))
    throw new HttpError(400, 'The website resolves to a private or reserved network.');
  const address = records.find((r) => r.family === 4) || records[0];
  options.beforeOpen?.();
  signal?.throwIfAborted();
  const timerSignal = AbortSignal.timeout(withinDeadline(options.timeout ?? 2_147_483_647));
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: options.method || 'GET',
        agent: false,
        ...(url.protocol === 'https:' && !isIP(hostname) && { servername: url.hostname }),
        ...(tls && { rejectUnauthorized: true, allowPartialTrustChain: false, ca: tls.ca }),
        headers: {
          'User-Agent': 'InnovistaResearchAI/2.0',
          'Accept-Encoding': 'identity',
          ...options.headers,
        },
        // Pin the already-validated address for this connection. TLS still verifies the original hostname.
        // Answer later, as real DNS does: an address with no route (IPv6 here) fails at once, and the
        // error would otherwise fire before the request listens for it and stop the whole server.
        lookup: ((_host: string, opts: { all?: boolean }, cb: Function) =>
          setImmediate(() =>
            opts.all ? cb(null, [address]) : cb(null, address.address, address.family),
          )) as never,
        signal: signal ? AbortSignal.any([timerSignal, signal]) : timerSignal,
      },
      resolve,
    );
    // Fail fast when the host cannot be reached at all, rather than sitting in SYN-retry until
    // the full `timeout` expires. Cleared as soon as the socket connects.
    const connectMs = options.connectTimeout ?? 10000;
    let connecting = false;
    request.on('socket', (socket) => {
      // Node destroys a rejected socket before the request error. Observe the peer
      // before that verification callback without changing the verification result.
      if (tls?.capture && socket instanceof TLSSocket)
        socket.prependOnceListener('secure', () => {
          // getPeerX509Certificate() here can leave Node's subsequent hostname
          // check with an empty certificate. Copy the DER via the legacy API.
          const leaf = socket.getPeerCertificate()?.raw;
          if (leaf) tls.capture!(leaf);
        });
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
}

async function openWebsite(url: URL, options: RequestOptions) {
  if (url.protocol !== 'https:') return openPinned(url, options);
  let leaf: Buffer | undefined;
  const deadline = Math.min(options.deadline ?? Infinity, Date.now() + (options.timeout ?? 12000));
  const bounded = { ...options, deadline };
  try {
    return await openPinned(url, bounded, { capture: cert => { leaf = cert; } });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (!leaf || (code !== 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' && code !== 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'))
      throw error;
    const ca = await websiteChain(new X509Certificate(leaf), async address => {
      // One HTTP GET, no redirects, no caller headers. publicStream validates and pins DNS.
      const { status, body } = await publicStream(address, {
        readerAddress: options.readerAddress,
        deadline: Math.min(deadline, Date.now() + 3000), signal: options.signal, maxBytes: 64 * 1024,
      });
      if (status !== 200) {
        body.destroy();
        throw error;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(chunk);
      return Buffer.concat(chunks);
    }).catch((cause: NodeJS.ErrnoException) => {
      if (cause instanceof UnsentTimeout || cause?.name === 'AbortError' || cause?.code === 'ETIMEDOUT')
        throw cause;
      return undefined;
    });
    if (!ca) throw error;
    return openPinned(url, bounded, { ca });
  }
}

export interface StreamResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Readable;
}

export function publicStream(
  raw: string,
  options: Pick<RequestOptions, 'headers' | 'signal' | 'deadline' | 'connectTimeout' | 'maxBytes' | 'readerAddress'> = {},
): Promise<StreamResponse> {
  return traceNetwork('GET', async () => {
    const max = options.maxBytes ?? 1_000_000;
    if (!Number.isSafeInteger(max) || max < 0) throw new HttpError(400, 'Invalid byte limit.');
    const response = await openPinned(checkedUrl(raw), {
      ...options, deadline: options.deadline ?? Date.now() + 120_000,
    });
    const status = response.statusCode || 502;
    if (status >= 300 && status < 400) markRedirect(status);
    let size = 0;
    const body = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > max) done(new HttpError(413, 'The remote response is too large.'));
        else done(null, chunk);
      },
    });
    // pipeline propagates errors and also closes the socket when the consumer stops early.
    pipeline(response, body, () => {});
    return { status, headers: response.headers, body };
  }, raw);
}

async function performPublicRequest(
  raw: string,
  options: RequestOptions = {},
  redirects = 0,
): Promise<NetworkResponse> {
  const url = checkedUrl(raw);
  if (options.allowUrl && !(await options.allowUrl(url))) {
    throw new HttpError(400, 'Website address is outside the allowed crawl.');
  }
  const website = (options.websiteRedirects || options.robots) && options.method !== 'POST';
  const open = website ? openWebsite : openPinned;
  const res = await open(url, { ...options, timeout: options.timeout || 12000 }).catch(error => {
    if (website && error?.code === 'CERT_HAS_EXPIRED')
      throw Object.assign(new HttpError(422, expiredWebsiteCertificate), { code: error.code });
    throw error;
  });
  const status = res.statusCode || 502;
  const type = String(res.headers['content-type'] || '');
  const consume = isEventStream(status, type) ? options.onEventStreamChunk : undefined;
  const ok = status >= 200 && status < 300;
  const chunks: Buffer[] = [];
  let size = 0;
  // Only successful website responses need a body. A large redirect or block
  // page must not hide its Location or status behind a size or decoding error.
  const skipBody = website && !ok;
  if (skipBody) res.destroy();
  try {
    for await (const chunk of skipBody ? [] : decodedBody(res)) {
      size += chunk.length;
      if (size > (options.maxBytes || 1_000_000))
        throw new HttpError(413, 'The remote response is too large.');
      if (consume) consume(chunk);
      else chunks.push(chunk);
    }
  } catch (error) {
    res.destroy();
    if (!isDecodeError(error)) throw error;
    // A redirect or an error answer is known by its status. Only a page needs its body.
    if (ok) throw new HttpError(422, unreadablePage);
    chunks.length = 0;
  }
  const bytes = Buffer.concat(chunks);
  const text = options.encoding === 'latin1' ? bytes.toString('latin1') : decodeText(bytes, type);
  if (ok && options.encoding !== 'latin1' && (isBinaryFile(bytes) || isGarbled(text)))
    throw new HttpError(422, unreadablePage);
  const response = { status, type, location: res.headers.location, text };
  const pageTarget = options.websiteRedirects && status === 200 && /text\/html|application\/xhtml\+xml/i.test(type)
    ? pageRedirect(response.text, url) : undefined;
  if (pageTarget || (response.status >= 300 && response.status < 400)) {
    markRedirect(response.status);
    if (
      options.method === 'POST' ||
      options.followRedirects === false ||
      (!pageTarget && (!response.location || (options.websiteRedirects && ![301, 302, 303, 307, 308].includes(status)))) ||
      redirects >= 3
    )
      throw new HttpError(502, 'Remote redirect refused. Use the final public URL.');
    return publicRequest(new URL(pageTarget ?? response.location!, url).href, options, redirects + 1);
  }
  return {
    text: response.text,
    url: url.href,
    status: response.status,
    contentType: response.type,
    ...(status >= 400 ? {
      headers: Object.fromEntries(Object.entries(res.headers)
        .filter(([k]) => /^(retry-after|(?:x-)?ratelimit-reset(?:-requests|-tokens)?)$/.test(k))),
    } : {}),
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
  /** Additional loads spent finding this page, including the sitemap and failed candidates. */
  fallbackAttempts?: string[];
  /** Re-extract only the same published fields when building audit proof. */
  supplemented?: boolean;
  /** Verified response media type. Missing on older cached pages. */
  contentType?: string;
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
export const websiteText = visibleText;
/** Only literal destinations. Never evaluate expressions or scripts on a content page. */
function pageRedirect(html: string, current: URL) {
  const prefix = html.slice(0, 64_000);
  if (!/refresh|location/i.test(prefix)) return;
  const head = prefix.replace(/<!--[\s\S]*?(?:-->|$)|<noscript\b[^>]*>[\s\S]*?(?:<\/noscript\s*>|$)/gi, '');
  let script: string | undefined;
  for (const [tag, body] of head.matchAll(/<script\b[^<>]*>([\s\S]*?)(?:<\/script\s*>|$)|<meta\b[^<>]{1,4096}>/gi)) {
    if (body !== undefined) {
      const literal = /^\s*(?:window\.)?location\s*(?:(?:\.href\s*)?=\s*(['"])([^'"\\\r\n]+)\1|\.(?:assign|replace)\(\s*(['"])([^'"\\\r\n]+)\3\s*\))\s*;?\s*$/.exec(body);
      if (literal && /<\/script\s*>$/i.test(tag)) script = literal[2] ?? literal[4];
      continue;
    }
    const attrs = new Map<string,string>();
    for (const attr of tag.matchAll(/\s+([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
      attrs.set(attr[1].toLowerCase(), attr[2] ?? attr[3] ?? attr[4]);
    if (attrs.get('http-equiv')?.trim().toLowerCase() !== 'refresh') continue;
    const target = /^\s*(\d+(?:\.\d+)?)\s*;\s*url\s*=\s*(.+)$/i.exec(attrs.get('content') ?? '');
    if (!target || Number(target[1]) > 10) continue;
    const address = decodeHTML(target[2].trim()).replace(/^(['"])(.*)\1$/, '$2');
    const next = URL.parse(address, current);
    if (!next || next.href.split('#')[0] === current.href.split('#')[0]) continue;
    return websiteText(html).length < 80 ? next.href : undefined;
  }
  if (script && websiteText(html).length < 80) return script;
}

export class WebsiteHttpError extends HttpError {
  constructor(readonly remoteStatus: number) {
    super(422, 'The website could not be read (HTTP ' + remoteStatus +
      '). Attach a document or paste source text instead.');
  }
}

export const expiredWebsiteCertificate =
  "The website's security certificate has expired. Check it in a browser.";
export class ShortWebsiteError extends HttpError {
  constructor(readonly fallbackAttempts: string[] = []) {
    super(
      422,
      'The website builds its pages with JavaScript and could not be read. Check it in a browser.',
    );
  }
}

interface WebsiteOptions {
  measureHealth?: boolean;
  deadline?: number;
  maxBytes?: number;
  timeout?: number;
  maxContentLength?: number;
  includeHtml?: boolean;
  /** A short contact card can have a mailto: or tel: link and almost no visible text. */
  allowShortPage?: boolean;
  onShortPage?: (text: string) => void;
  allowUrl?: (url: URL) => boolean | Promise<boolean>;
  /** Extra loads available on a landing page. Linked pages never start another crawl. */
  fallbackLimit?: number;
}

async function findReadablePage(base: URL, options: WebsiteOptions, limit: number, attempts: string[]) {
  const seen = new Set([pageKey(base.href)]);
  const deadline = options.deadline ?? Date.now() + (options.timeout ?? 12000);
  const allowed = (url: URL) => url.origin === base.origin && (options.allowUrl?.(url) ?? true);
  const candidates: URL[] = [];
  const add = (path: string) => {
    const url = URL.parse(path, base);
    if (!url || url.origin !== base.origin || url.username || url.password || !readablePath(url))
      return;
    url.hash = '';
    const key = pageKey(url.href);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(url);
  };
  const common = ['/contact', '/contact-us', '/about', '/about-us'];
  if (limit > 1) {
    const sitemap = new URL('/sitemap.xml', base);
    attempts.push(sitemap.href);
    const response = await publicRequest(sitemap.href, {
      websiteRedirects: true,
      followRedirects: false,
      allowUrl: allowed,
      deadline,
      timeout: options.timeout,
      maxBytes: Math.min(options.maxBytes ?? Infinity, 512 * 1024),
    }).catch(() => undefined);
    if (response?.status === 200) {
      const paths = sitemapLocations(response.text);
      // Prefer identified company pages, then other locations (e.g. localized paths).
      const available = Math.max(1, limit - 1 - common.length);
      for (const path of paths) {
        if (candidates.length >= available) break;
        const url = URL.parse(path, base);
        if (url && categorize(url.href) !== 'other') add(path);
      }
      for (const path of paths) {
        if (candidates.length >= available) break;
        add(path);
      }
    }
  }
  for (const path of common) add(path);
  for (const url of candidates) {
    if (attempts.length >= limit || Date.now() >= deadline) break;
    attempts.push(url.href);
    const page = await fetchWebsite(url.href, {
      ...options,
      deadline,
      fallbackLimit: 0,
      onShortPage: undefined,
      allowUrl: allowed,
    }).catch(() => undefined);
    if (page) return { ...page, fallbackAttempts: attempts };
  }
}

export async function fetchWebsite(
  raw: string,
  options: WebsiteOptions = {},
): Promise<WebsitePage> {
  const start = performance.now();
  const maxBytes =
    options.maxBytes ?? (options.measureHealth ? siteHealthByteLimit : undefined);
  const response = await publicRequest(raw, {
    websiteRedirects: true,
    deadline: options.deadline,
    allowUrl: (url) => readablePath(url) && !profileSiteInfo(url.href) && (options.allowUrl?.(url) ?? true),
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
  });
  return websitePageFromResponse(raw, response, options, performance.now() - start);
}

/** Rendered pages use the same text, short-page checks and link extraction as HTTP. */
export async function websitePageFromResponse(
  raw: string,
  response: NetworkResponse,
  options: WebsiteOptions,
  durationMs: number,
): Promise<WebsitePage> {
  if (response.status < 200 || response.status >= 300)
    throw new WebsiteHttpError(response.status);
  const contentType = response.contentType.split(';', 1)[0].trim().toLowerCase();
  if (!['text/html', 'text/plain', 'application/xhtml+xml'].includes(contentType))
    throw new HttpError(
      422,
      'This URL does not serve a readable web page. Upload documents through the source library.',
    );
  const isHtml = contentType !== 'text/plain';
  const original = isHtml ? websiteText(response.text) : response.text.trim();
  const supplemented = isHtml && original.length < 80;
  const text = supplemented ? supplementText(response.text, original) : original;
  // Markup can hide a page whose own words were lost to a wrong or missing charset.
  if (isGarbled(text)) throw new HttpError(422, unreadablePage);
  if (text.length < 80 && !options.allowShortPage) {
    options.onShortPage?.(text);
    const limit = options.fallbackLimit ?? (checkedUrl(raw).pathname === '/' ? crawlLimit : 0);
    const attempts: string[] = [];
    if (limit > 0) {
      const page = await findReadablePage(new URL(response.url), options, limit, attempts);
      if (page) return page;
    }
    throw new ShortWebsiteError(attempts);
  }
  const maxContent = options.maxContentLength ?? 30000;
  return {
    url: response.url,
    ...(supplemented ? { supplemented: true } : {}),
    contentType,
    content: text.slice(0, maxContent),
    truncated: text.length > maxContent,
    links: isHtml ? siteLinks(response.text, response.url) : [],
    site_links: isHtml ? extractSiteLinks(response.text, response.url) : [],
    contact_links: isHtml ? researchLinks(response.text, response.url, contactLinkPattern, 3) : [],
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
