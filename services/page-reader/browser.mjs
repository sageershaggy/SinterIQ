import { addressGuard, targetUrl } from './guard.mjs';
import { openProxy } from './proxy.mjs';
import { parseRobotsTxt } from '../../shared/robots.ts';

const resources = new Set(['document', 'stylesheet', 'script', 'xhr', 'fetch']);
const navigation = new Set([301, 302, 303, 307, 308]);

// Executed in an isolated renderer world so page scripts cannot replace the size checks.
// Reject oversized text and attributes before even constructing the serialized HTML.
function snapshot(maxBytes, plain) {
  let remaining = maxBytes;
  const roots = [plain ? document.querySelector('pre') : document.documentElement];
  if (!roots[0]) return null;
  while (roots.length) {
    const walker = document.createTreeWalker(roots.pop());
    for (let node = walker.currentNode; node; node = walker.nextNode()) {
      if (node.nodeType === 1 && !plain) {
        remaining -= node.localName.length + 2;
        for (const attr of node.attributes) remaining -= attr.name.length + attr.value.length + 4;
        if (node instanceof HTMLTemplateElement) roots.push(node.content);
      } else if (node.nodeType !== 1) {
        remaining -= node.length ?? 0;
      }
      if (remaining < 0) return null;
    }
  }
  const body = plain
    ? document.querySelector('pre').textContent
    : document.documentElement.outerHTML;
  if (body.length > maxBytes || new TextEncoder().encode(body).length > maxBytes) return null;
  return plain ? { text: body, title: '' } : { html: body, title: document.title.slice(0, 500) };
}

async function readDocument(cdp, maxBytes, contentType) {
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id,
  });
  const { result } = await cdp.send('Runtime.callFunctionOn', {
    executionContextId,
    functionDeclaration: snapshot.toString(),
    arguments: [{ value: maxBytes }, { value: contentType === 'text/plain' }],
    returnByValue: true,
  });
  if (!result.value) throw Error('size');
  return result.value;
}

export async function render(browser, job, signal) {
  const stop = new AbortController();
  const active = AbortSignal.any([stop.signal, signal]);
  const origin = new URL(job.url).origin;
  const allowed = parseRobotsTxt(job.robots);
  const resolve = addressGuard();
  // No policy is available for third-party origins. A document redirect needs a new job.
  const guard = (raw) => {
    if (targetUrl(raw)?.origin !== origin) throw Error('origin');
    return resolve(raw);
  };
  const authorize = (raw) => {
    if (!allowed(raw)) throw Error('robots');
    return guard(raw);
  };
  const tooLarge = () => stop.abort(Error('size'));
  let context, closing, redirect, contentType;
  let requests = 0;
  function closeContext() {
    if (context) closing ??= context.close().catch(() => {});
    return closing;
  }
  function next(raw, status) {
    const url = targetUrl(raw);
    if (url) redirect = { status, finalUrl: url.href, title: '', html: '', requests };
    stop.abort(Error('navigation'));
  }
  try {
    const proxy = await openProxy(guard, active, tooLarge);
    context = await browser.newContext({
      proxy: { server: proxy, bypass: '<-loopback>' },
      ignoreHTTPSErrors: false,
      acceptDownloads: false,
      serviceWorkers: 'block',
    });
    active.addEventListener('abort', closeContext, { once: true });
    active.throwIfAborted();
    // Deny popup requests including their first navigation.
    await context.route('**/*', (route) => route.abort());
    await context.routeWebSocket('**/*', (socket) => socket.close());
    // Workers run outside the page's request interception, so no page may start one.
    // Console output is never read; drop it before Playwright buffers it.
    await context.addInitScript(() => {
      for (const name of ['Worker', 'SharedWorker'])
        Object.defineProperty(globalThis, name, { value: undefined, configurable: false });
      for (const name of Object.keys(console)) console[name] = () => {};
    });
    const page = await context.newPage();
    context.on('page', (popup) => void popup.close().catch(() => {}));
    page.on('download', (download) => void download.cancel().catch(() => {}));
    let started = false;
    await page.route('**/*', async (route) => {
      const request = route.request();
      try {
        if (
          request.method() !== 'GET' ||
          !resources.has(request.resourceType()) ||
          request.frame() !== page.mainFrame()
        )
          throw Error('resource');
        if (request.isNavigationRequest()) {
          if (started) return next(request.url(), 302);
          started = true;
        }
        await authorize(request.url());
        active.throwIfAborted();
        await route.continue();
      } catch {
        await route.abort().catch(() => {});
      }
    });

    const cdp = await context.newCDPSession(page);
    const networkError = () => stop.abort(Error('network'));
    if (job.ignoreCertificate) {
      cdp.on('Security.certificateError', ({ eventId, requestURL }) => {
        const action = targetUrl(requestURL)?.origin === origin ? 'continue' : 'cancel';
        void cdp.send('Security.handleCertificateError', { eventId, action }).catch(networkError);
      });
      await cdp.send('Security.enable');
      await cdp.send('Security.setOverrideCertificateErrors', { override: true });
    }

    // Playwright routes only the initial URL. Chromium pauses every actual request here,
    // including each redirected subresource, before it goes on the wire.
    async function intercept(event) {
      const { requestId, responseStatusCode: status, responseHeaders = [] } = event;
      const deny = () =>
        cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      if (event.responseErrorReason) return deny();
      if (status === undefined) {
        if (++requests > job.requestLimit || event.request.method !== 'GET') return deny();
        try {
          await authorize(event.request.url);
          active.throwIfAborted();
        } catch {
          return deny();
        }
        return cdp.send('Fetch.continueRequest', { requestId, interceptResponse: true });
      }
      const header = (name) =>
        responseHeaders.find((h) => h.name.toLowerCase() === name)?.value ?? '';
      const type = header('content-type').split(';')[0].trim().toLowerCase();
      const document = event.resourceType === 'Document';
      if (navigation.has(status)) {
        const location = header('location');
        const target = location && URL.parse(location, event.request.url)?.href;
        if (document) return next(target, status);
        // Refuse the redirect at the headers too. Count the actual hop at Request stage.
        if (
          requests >= job.requestLimit ||
          targetUrl(target)?.origin !== origin ||
          !allowed(target)
        )
          return deny();
      }
      const refuse =
        /^\s*attachment/i.test(header('content-disposition')) ||
        /^(image|audio|video|font)\//.test(type) ||
        (document &&
          (!['text/html', 'application/xhtml+xml', 'text/plain'].includes(type) ||
            Number(header('content-length')) > job.maxBytes));
      if (refuse) return deny();
      if (document) {
        contentType = type;
        // Shared workers have their own network target outside the page's Fetch session.
        // Enforce this before any script runs, alongside the site's own policies.
        return cdp.send('Fetch.continueResponse', {
          requestId,
          responseCode: status,
          // HTTP/2 has no reason phrase, and Chromium refuses an empty one.
          ...(event.responseStatusText ? { responsePhrase: event.responseStatusText } : {}),
          responseHeaders: [
            ...responseHeaders,
            { name: 'Content-Security-Policy', value: "worker-src 'none'" },
          ],
        });
      }
      return cdp.send('Fetch.continueRequest', { requestId });
    }
    cdp.on('Fetch.requestPaused', (event) => void intercept(event).catch(networkError));
    await cdp.send('Fetch.enable', {
      patterns: [{ requestStage: 'Request' }, { requestStage: 'Response' }],
    });
    let main,
      total = 0,
      size = 0;
    cdp.on('Network.responseReceived', (event) => {
      if (event.type === 'Document') main = event.requestId;
    });
    cdp.on('Network.dataReceived', ({ requestId, dataLength }) => {
      total += dataLength;
      if (requestId === main) size += dataLength;
      if (total > 12 * 1024 * 1024 || size > job.maxBytes) tooLarge();
    });
    await cdp.send('Network.enable');
    const response = await page.goto(job.url, {
      waitUntil: 'domcontentloaded',
      timeout: job.timeoutMs,
    });
    active.throwIfAborted();
    if (!response?.ok() || !contentType || !requests) throw Error('http');
    // Let deferred scripts populate the page. A continuously polling site may never go idle.
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
    const finalUrl = targetUrl(page.url());
    if (finalUrl?.origin !== origin || !allowed(finalUrl.href)) throw Error('address');
    const body = await readDocument(cdp, job.maxBytes, contentType);
    active.throwIfAborted();
    return { finalUrl: finalUrl.href, status: response.status(), contentType, ...body };
  } catch (error) {
    if (redirect && !signal.aborted) return redirect;
    throw error;
  } finally {
    stop.abort();
    await closeContext();
  }
}
