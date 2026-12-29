import fs from 'node:fs';
import path from 'node:path';
import { DNA_MAX_HTML_BYTES } from '../shared/dna';
import { checkedUrl, type fetchWebsite, websitePageFromResponse } from './network';
import { readablePath } from './crawl';

/** The browser is busy: the company goes back to the queue without using an attempt. */
export class BrowserBusy extends Error {}

async function readReply(response: Response, limit: number) {
  if (response.status === 503) {
    await response.body?.cancel();
    throw new BrowserBusy('The browser reader is busy.');
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error('Browser read refused');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((bytes += value.length) > limit) {
      await reader.cancel();
      throw Error('Browser response too large');
    }
    chunks.push(Buffer.from(value));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Like the video worker: a private file in the data folder, so a release needs no new secret.
export const pageReaderFile = 'page-reader-service.json';
function savedConfig(): { url?: string; token?: string } {
  try {
    const folder = path.resolve(process.env.INNOVISTA_DATA_DIR || 'data');
    const { url, token } = JSON.parse(fs.readFileSync(path.join(folder, pageReaderFile), 'utf8'));
    return typeof url === 'string' && typeof token === 'string' ? { url, token } : {};
  } catch {
    return {};
  }
}

// The service reads two pages at a time. Wait here for a turn instead of overfilling its queue.
export const browserSlots = { size: 2, waitMs: 90_000 };
let busy = 0;
const turns: Array<() => void> = [];
async function turn<T>(deadline: number, work: () => Promise<T>): Promise<T> {
  // Never wait past the crawl's own deadline: a late turn would fail as an ordinary error.
  const waitMs = Math.min(browserSlots.waitMs, deadline - Date.now());
  if (busy >= browserSlots.size && waitMs <= 0) throw new BrowserBusy('The browser reader is busy.');
  if (busy >= browserSlots.size)
    await new Promise<void>((resolve, reject) => {
      const go = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        turns.splice(turns.indexOf(go), 1);
        reject(new BrowserBusy('The browser reader is busy.'));
      }, waitMs);
      turns.push(go);
    });
  busy++;
  try {
    if (Date.now() >= deadline) throw new BrowserBusy('The browser reader is busy.');
    return await work();
  } finally {
    busy--;
    turns.shift()?.();
  }
}

// Only this fixed, operator-configured service receives the token. The website is data.
export function pageReader(
  policies: ReadonlyMap<string, string>,
): ((certificateOrigin?: string) => typeof fetchWebsite) | undefined {
  const saved = process.env.IMT_PAGE_READER_URL ? {} : savedConfig();
  const base = (process.env.IMT_PAGE_READER_URL || saved.url)?.trim();
  const token = (process.env.IMT_PAGE_READER_URL ? process.env.IMT_PAGE_READER_TOKEN : saved.token)?.trim();
  if (!base || !token) return;
  const endpoint = URL.parse('/read', base);
  if (
    !endpoint ||
    !['http:', 'https:'].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password
  )
    return;
  return (certificateOrigin) =>
    (raw, options = {}) => turn(options.deadline ?? Infinity, async () => {
      const start = performance.now();
      const maxBytes = Math.min(options.maxBytes ?? DNA_MAX_HTML_BYTES, DNA_MAX_HTML_BYTES);
      const deadline = Math.min(options.deadline ?? Infinity, Date.now() + 30_000);
      let url = checkedUrl(raw);
      let requestLimit = 128;
      for (let hop = 0; hop <= 3; hop++) {
        if (!readablePath(url) || (options.allowUrl && !(await options.allowUrl(url))))
          throw Error('Browser target refused');
        const robots = policies.get(url.origin);
        if (robots === undefined || requestLimit < 1) throw Error('Browser target refused');
        const ignoreCertificate = url.protocol === 'https:' && url.origin === certificateOrigin;
        const timeoutMs = deadline - Date.now();
        if (timeoutMs <= 0) throw Error('Browser deadline reached');
        const response = await fetch(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({
            url: url.href,
            maxBytes,
            timeoutMs,
            ignoreCertificate,
            robots,
            requestLimit,
          }),
        });
        // JSON can expand one byte to a six-byte escape.
        const result = await readReply(response, 6 * maxBytes + 32_768);
        if (
          typeof result?.finalUrl !== 'string' ||
          result.finalUrl.length > 4096 ||
          !Number.isInteger(result.status)
        )
          throw Error('Invalid browser reply');
        url = checkedUrl(result.finalUrl);
        // The browser stops before navigating so robots, lease and host checks precede each hop.
        if ([301, 302, 303, 307, 308].includes(result.status)) {
          if (
            !Number.isInteger(result.requests) ||
            result.requests < 1 ||
            result.requests > requestLimit
          )
            throw Error('Invalid browser request count');
          requestLimit -= result.requests;
          continue;
        }
        const contentType = result.contentType;
        const text = contentType === 'text/plain' ? result.text : result.html;
        if (
          !readablePath(url) ||
          (options.allowUrl && !(await options.allowUrl(url))) ||
          !['text/html', 'application/xhtml+xml', 'text/plain'].includes(contentType) ||
          typeof text !== 'string' ||
          Buffer.byteLength(text) > maxBytes ||
          typeof result.title !== 'string' ||
          result.title.length > 500
        )
          throw Error('Invalid browser page');
        const page = await websitePageFromResponse(
          raw,
          { url: url.href, text, status: result.status, contentType },
          { ...options, fallbackLimit: 0, onShortPage: undefined },
          performance.now() - start,
        );
        return contentType === 'text/plain' ? page : { ...page, title: page.title || result.title };
      }
      throw Error('Browser redirect limit reached');
    });
}
