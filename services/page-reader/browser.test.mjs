import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { render } from './browser.mjs';
import { parseRobotsTxt } from '../../shared/robots.ts';

// A numeric public target exercises the guard without sending a DNS or HTTP request.
const url = 'https://93.184.216.34/';
const job = {
  url,
  maxBytes: 512,
  timeoutMs: 1000,
  ignoreCertificate: false,
  robots: '',
  requestLimit: 128,
};

function fakeBrowser(navigate, { type = 'text/html', text = 'Rendered', title = 'Title' } = {}) {
  const contexts = [];
  const commands = [];
  let serialized = false;
  const element = {
    nodeType: 1,
    localName: 'p',
    attributes: [],
    textContent: text,
    get outerHTML() {
      serialized = true;
      return '<p>' + text.replaceAll('&', '&amp;') + '</p>';
    },
  };
  const document = {
    documentElement: element,
    title,
    querySelector: () => element,
    createTreeWalker(root) {
      const nodes = [{ nodeType: 3, length: text.length }];
      return { currentNode: root, nextNode: () => nodes.pop() };
    },
  };
  return {
    contexts,
    commands,
    get serialized() {
      return serialized;
    },
    async newContext(options) {
      let id = 0;
      const cdp = Object.assign(new EventEmitter(), {
        async send(method, params) {
          commands.push({ method, params });
          if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
          if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
          if (method === 'Runtime.callFunctionOn') {
            assert.equal(params.executionContextId, 1);
            const value = runInNewContext('(' + params.functionDeclaration + ')(...args)', {
              document,
              TextEncoder,
              HTMLTemplateElement: class {},
              args: params.arguments.map((a) => a.value),
            });
            return { result: { value: JSON.parse(JSON.stringify(value)) } };
          }
        },
        async pause(target, resourceType, response = {}) {
          const requestId = String(++id);
          cdp.emit('Fetch.requestPaused', {
            requestId,
            resourceType,
            request: { method: 'GET', url: target },
            ...response,
          });
          await new Promise((resolve) => setImmediate(resolve));
          const method = commands.find((c) => c.params?.requestId === requestId)?.method;
          return method === 'Fetch.continueRequest' || method === 'Fetch.continueResponse';
        },
      });
      let intercept;
      const page = Object.assign(new EventEmitter(), {
        mainFrame: () => page,
        route: async (_, handler) => {
          intercept = handler;
        },
        async goto() {
          const request = async (type, target) => {
            let allowed;
            await intercept({
              request: () => ({
                method: () => 'GET',
                resourceType: () => type,
                frame: () => page,
                isNavigationRequest: () => type === 'document',
                url: () => target,
              }),
              abort: async () => {
                allowed = false;
              },
              continue: async () => {
                allowed = true;
              },
            });
            return allowed && cdp.pause(target, type === 'document' ? 'Document' : type);
          };
          assert.equal(await request('document', url), true);
          assert.equal(
            await cdp.pause(url, 'Document', {
              responseStatusCode: 200,
              responseHeaders: [
                { name: 'Content-Type', value: type },
                { name: 'Content-Security-Policy', value: "script-src 'self'" },
              ],
            }),
            true,
          );
          await navigate(request, cdp);
          return { status: () => 200, ok: () => true };
        },
        waitForLoadState: async () => {},
        url: () => url,
      });
      const context = Object.assign(new EventEmitter(), {
        options,
        closes: 0,
        newPage: async () => page,
        newCDPSession: async () => cdp,
        route: async () => {},
        routeWebSocket: async () => {},
        addInitScript: async () => {},
        close: async () => {
          context.closes++;
        },
      });
      contexts.push(context);
      return context;
    },
  };
}

test('each request uses and closes a separate context with guarded subresources', async () => {
  const browser = fakeBrowser(async (request) => {
    for (const type of ['image', 'media', 'font']) assert.equal(await request(type, url), false);
    assert.equal(await request('script', 'http://127.0.0.1/'), false);
    assert.equal(await request('fetch', 'http://[fd00::1]/'), false);
    assert.equal(await request('script', url + 'app.js'), true);
  });
  for (const ignoreCertificate of [false, true]) {
    const result = await render(
      browser,
      { ...job, ignoreCertificate },
      new AbortController().signal,
    );
    assert.deepEqual(result, {
      finalUrl: url,
      status: 200,
      contentType: 'text/html',
      html: '<p>Rendered</p>',
      title: 'Title',
    });
    const context = browser.contexts.at(-1);
    assert.equal(context.closes, 1);
    assert.equal(context.options.ignoreHTTPSErrors, false);
    assert.equal(context.options.serviceWorkers, 'block');
    assert.equal(context.options.acceptDownloads, false);
  }
  assert.equal(browser.contexts.length, 2);
});

test('the document receives the worker ban alongside its existing CSP before scripts run', async () => {
  const browser = fakeBrowser(async () => {
    const response = browser.commands.find((c) => c.method === 'Fetch.continueResponse');
    assert.equal(response.params.responseCode, 200);
    assert.deepEqual(response.params.responseHeaders, [
      { name: 'Content-Type', value: 'text/html' },
      { name: 'Content-Security-Policy', value: "script-src 'self'" },
      { name: 'Content-Security-Policy', value: "worker-src 'none'" },
    ]);
  });
  await render(browser, job, new AbortController().signal);
});

test('document redirects stop before the next hop and byte overruns stop the context', async () => {
  const browser = fakeBrowser(async (_, cdp) => {
    cdp.emit('Fetch.requestPaused', {
      resourceType: 'Document',
      responseStatusCode: 301,
      request: { url },
      responseHeaders: [{ name: 'Location', value: '/about' }],
    });
  });
  const response = await render(browser, job, new AbortController().signal);
  assert.deepEqual(response, {
    finalUrl: url + 'about',
    status: 301,
    html: '',
    title: '',
    requests: 1,
  });
  assert.equal(browser.contexts[0].closes, 1);

  const large = fakeBrowser(async (_, cdp) => {
    cdp.emit('Network.responseReceived', { type: 'Document', requestId: 'main' });
    cdp.emit('Network.dataReceived', { requestId: 'main', dataLength: job.maxBytes + 1 });
  });
  await assert.rejects(render(large, job, new AbortController().signal), /size/);
  assert.equal(large.contexts[0].closes, 1);
  const expanded = fakeBrowser(async () => {});
  await assert.rejects(
    render(expanded, { ...job, maxBytes: 1 }, new AbortController().signal),
    /size/,
  );
  assert.equal(expanded.contexts[0].closes, 1);
});

test('robots apply to direct fetches and every redirected fetch before the request', async () => {
  const robots =
    'User-agent: InnovistaResearchAI\nDisallow: /catalog-data/\nAllow: /catalog-data/open';
  const browser = fakeBrowser(async (request, cdp) => {
    assert.equal(await request('fetch', url + 'catalog-data/private'), false);
    assert.equal(await request('fetch', url + 'catalog-data/open'), true);
    assert.equal(await request('fetch', url + 'start'), true);
    assert.equal(
      await cdp.pause(url + 'start', 'Fetch', {
        responseStatusCode: 302,
        responseHeaders: [{ name: 'Location', value: '/catalog-data/private' }],
      }),
      false,
    );
    assert.equal(
      await cdp.pause(url + 'start', 'Fetch', {
        responseStatusCode: 302,
        responseHeaders: [{ name: 'Location', value: '/catalog-data/open' }],
      }),
      true,
    );
    // Check the actual redirected URL independently, even without a Playwright callback.
    assert.equal(
      await cdp.pause(url + 'catalog-data/private', 'Fetch', { redirectedRequestId: 'start' }),
      false,
    );
    assert.equal(
      await cdp.pause('https://8.8.8.8/data', 'Fetch', { redirectedRequestId: 'start' }),
      false,
    );
    assert.equal(await request('script', 'https://8.8.8.8/app.js'), false);
  });
  await render(browser, { ...job, robots }, new AbortController().signal);
  const patterns = browser.commands.find((c) => c.method === 'Fetch.enable').params.patterns;
  assert.deepEqual(
    patterns.map((p) => p.requestStage),
    ['Request', 'Response'],
  );
});

test('robots compare UTF-8 and unreserved escapes before direct and redirected fetches', async () => {
  const robots = 'User-agent: *\nDisallow: /händler/\nAllow: /h%C3%A4ndler/open/*$';
  const browser = fakeBrowser(async (request, cdp) => {
    const path = '/h%c3%a4ndl%65r/private';
    assert.equal(await request('fetch', url + path.slice(1)), false);
    assert.equal(await request('fetch', url + 'händler/open/ok'), true);
    assert.equal(await request('fetch', url + 'start'), true);
    assert.equal(
      await cdp.pause(url + 'start', 'Fetch', {
        responseStatusCode: 302,
        responseHeaders: [{ name: 'Location', value: path }],
      }),
      false,
    );
    assert.equal(
      await cdp.pause(url + path.slice(1), 'Fetch', { redirectedRequestId: 'start' }),
      false,
    );
  });
  await render(browser, { ...job, robots }, new AbortController().signal);
  const allowed = parseRobotsTxt('User-agent: *\nDisallow: /%7e*/%2F%2A%24$');
  assert.equal(allowed(url + '~abc/%2f%2a%24'), false);
  for (const path of ['~abc//%2A%24', '~abc/%2Fx%24', '~abc/%2F%2A%24extra'])
    assert.equal(allowed(url + path), true);
});

test('the 128 requests include the document and each redirect hop', async () => {
  const browser = fakeBrowser(async (request, cdp) => {
    for (let i = 1; i < 127; i++) assert.equal(await request('fetch', url + i), true);
    assert.equal(await cdp.pause(url + 'last', 'Fetch', { redirectedRequestId: '127' }), true);
    assert.equal(await cdp.pause(url + 'extra', 'Fetch', { redirectedRequestId: '128' }), false);
    assert.equal(await request('fetch', url + 'over'), false);
  });
  await render(browser, job, new AbortController().signal);
});

test('only certificate errors for the failing origin can be continued', async () => {
  const browser = fakeBrowser(async (_, cdp) => {
    for (const requestURL of [url + 'script', 'https://8.8.8.8/app.js', 'http://93.184.216.34/'])
      cdp.emit('Security.certificateError', { eventId: 1, requestURL });
  });
  await render(browser, { ...job, ignoreCertificate: true }, new AbortController().signal);
  assert.equal(browser.contexts[0].options.ignoreHTTPSErrors, false);
  assert.deepEqual(
    browser.commands
      .filter((c) => c.method === 'Security.handleCertificateError')
      .map((c) => c.params.action),
    ['continue', 'cancel', 'cancel'],
  );
});

test('renderer bounds expanded DOM, encoded bytes and title before transfer', async () => {
  const browser = fakeBrowser(
    async (_, cdp) => {
      cdp.emit('Network.responseReceived', { type: 'Document', requestId: 'main' });
      cdp.emit('Network.dataReceived', { requestId: 'main', dataLength: 20 });
    },
    { text: 'x'.repeat(1000000) },
  );
  await assert.rejects(render(browser, job, new AbortController().signal), /size/);
  assert.equal(browser.serialized, false);
  const unicode = fakeBrowser(async () => {}, { text: '界'.repeat(256) });
  await assert.rejects(render(unicode, job, new AbortController().signal), /size/);
  const titled = fakeBrowser(async () => {}, { title: 'a'.repeat(2000) });
  const result = await render(titled, { ...job, maxBytes: 4096 }, new AbortController().signal);
  assert.equal(result.title.length, 500);
});

test('plain text at the limit is literal and never serialized as HTML', async () => {
  const text = '<&>'.repeat(150);
  const browser = fakeBrowser(async () => {}, { type: 'text/plain; charset=utf-8', text });
  const result = await render(
    browser,
    { ...job, maxBytes: text.length },
    new AbortController().signal,
  );
  assert.deepEqual(result, {
    status: 200,
    finalUrl: url,
    title: '',
    contentType: 'text/plain',
    text,
  });
  assert.equal(browser.serialized, false);
});
