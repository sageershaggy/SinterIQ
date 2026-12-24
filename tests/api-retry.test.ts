import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as apiModule from '../src/api';
import { api, ApiError } from '../src/api';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const NGINX_502_HTML =
  '<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>';

function installFetch(
  t: TestContext,
  handler: (call: {
    attempt: number;
    url: string;
    method: string;
    signal?: AbortSignal | null;
  }) => Response | Promise<Response>,
) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method: string; at: number }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    calls.push({ url, method, at: Date.now() });
    return handler({
      attempt: calls.length,
      url,
      method,
      signal: init?.signal,
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

async function tickUntilCalls(
  t: TestContext,
  calls: ReadonlyArray<unknown>,
  target: number,
  maxMs: number,
) {
  let elapsed = 0;
  while (calls.length < target && elapsed < maxMs) {
    t.mock.timers.tick(25);
    elapsed += 25;
    await flush();
  }
}

test('retries safe GET on network error, 502, 503 and 504 at ~1s, ~3s and ~8s with jitter, then reports IMT is restarting', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });

  for (const failure of ['network', 502, 503, 504] as const) {
    const calls = installFetch(t, () => {
      if (failure === 'network') throw new TypeError('Failed to fetch');
      return new Response(NGINX_502_HTML.replaceAll('502', String(failure)), {
        status: failure,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    });

    let settled: unknown = null;
    const pending = api('/projects/1/leads').catch((err) => {
      settled = err;
    });

    await flush();
    assert.equal(calls.length, 1, `initial attempt for ${String(failure)}`);
    assert.equal(settled, null);

    // Must not retry immediately
    t.mock.timers.tick(600);
    await flush();
    assert.equal(calls.length, 1, `must not retry too early for ${String(failure)}`);

    await tickUntilCalls(t, calls, 2, 1000);
    assert.equal(calls.length, 2, `first retry (~1s) for ${String(failure)}`);

    t.mock.timers.tick(2000);
    await flush();
    assert.equal(calls.length, 2, `must wait ~3s before second retry for ${String(failure)}`);

    await tickUntilCalls(t, calls, 3, 2000);
    assert.equal(calls.length, 3, `second retry (~3s) for ${String(failure)}`);

    t.mock.timers.tick(5500);
    await flush();
    assert.equal(calls.length, 3, `must wait ~8s before third retry for ${String(failure)}`);

    await tickUntilCalls(t, calls, 4, 4500);
    await pending;

    assert.equal(calls.length, 4, `total 4 attempts for ${String(failure)}`);
    const d1 = calls[1].at - calls[0].at;
    const d2 = calls[2].at - calls[1].at;
    const d3 = calls[3].at - calls[2].at;
    assert.ok(d1 >= 800 && d1 <= 1250, `first delay ~1s, got ${d1}`);
    assert.ok(d2 >= 2400 && d2 <= 3600, `second delay ~3s, got ${d2}`);
    assert.ok(d3 >= 6400 && d3 <= 9600, `third delay ~8s, got ${d3}`);

    const err = settled as unknown;
    assert.ok(err instanceof ApiError);
    assert.equal(err.message, 'IMT is restarting. Please wait a moment and try again.');
  }
});

test('retry delay includes randomness and recovers cleanly when a later GET attempt succeeds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const randomValues = [0, 1];
  let idx = 0;
  t.mock.method(Math, 'random', () => randomValues[idx++ % randomValues.length]);

  const seenDelays: number[] = [];
  for (let run = 0; run < 2; run++) {
    const calls = installFetch(t, ({ attempt }) => {
      if (attempt === 1) {
        return new Response(NGINX_502_HTML, {
          status: 502,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response(JSON.stringify({ items: ['Fake Valve Co'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const promise = api<{ items: string[] }>('/projects/2/leads');
    await flush();
    await tickUntilCalls(t, calls, 2, 1500);
    const result = await promise;
    assert.deepEqual(result, { items: ['Fake Valve Co'] });
    assert.equal(calls.length, 2);
    seenDelays.push(calls[1].at - calls[0].at);
  }

  assert.notEqual(seenDelays[0], seenDelays[1], 'retry backoff should include random jitter');
});

test('a real JSON error from IMT with 503 keeps its own message without retrying', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const calls = installFetch(
    t,
    () =>
      new Response(JSON.stringify({ error: 'Image rendering is unavailable on this server.' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }),
  );

  await assert.rejects(
    () => api('/projects/1/leads/3/image'),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 503);
      assert.equal(err.message, 'Image rendering is unavailable on this server.');
      return true;
    },
  );
  t.mock.timers.tick(15_000);
  await flush();
  assert.equal(calls.length, 1);
});

test('never retries POST, PUT, PATCH or DELETE and reports ambiguous save/send on 502, 503, 504 or HTML answer', async (t) => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
    for (const [status, body, contentType] of [
      [502, NGINX_502_HTML, 'text/html'],
      [503, 'Service Unavailable', 'text/plain'],
      [504, '', 'text/plain'],
      [500, '<!DOCTYPE html><html><body>Proxy Error</body></html>', 'text/html'],
      [200, '<!DOCTYPE html><html><body>Unexpected HTML</body></html>', 'text/html'],
    ] as const) {
      const calls = installFetch(
        t,
        () =>
          new Response(body, {
            status,
            headers: { 'Content-Type': contentType },
          }),
      );

      await assert.rejects(
        () =>
          api('/projects/1/leads', {
            method,
            body: method === 'DELETE' ? undefined : JSON.stringify({ name: 'Fictional Brass Ltd' }),
          }),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.match(err.message, /IMT cannot tell whether/i);
          assert.match(err.message, /saved or sent/i);
          assert.match(err.message, /check before trying again/i);
          return true;
        },
      );
      assert.equal(calls.length, 1, `${method} ${status} must never be retried`);
    }
  }

  // Real JSON errors from IMT on writes still keep their exact server message
  const jsonCalls = installFetch(
    t,
    () =>
      new Response(
        JSON.stringify({ error: 'The AI returned an unusable suggestion. Nothing was changed.' }),
        { status: 502, headers: { 'Content-Type': 'application/json' } },
      ),
  );
  await assert.rejects(
    () => api('/projects/1/leads/4/email/improve', { method: 'POST', body: '{}' }),
    {
      message: 'The AI returned an unusable suggestion. Nothing was changed.',
      status: 502,
    },
  );
  assert.equal(jsonCalls.length, 1);
});

test('never retries aborted GET and stops waiting at once on abort', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });

  // 1. Aborted during initial fetch
  const c1 = new AbortController();
  const calls1 = installFetch(t, () => {
    c1.abort();
    throw new DOMException('The operation was aborted.', 'AbortError');
  });
  await assert.rejects(() => api('/projects/1/leads', { signal: c1.signal }), {
    name: 'AbortError',
  });
  assert.equal(calls1.length, 1);

  // 2. Aborted while waiting for retry timer: rejects immediately without ticking timer
  const c2 = new AbortController();
  const calls2 = installFetch(
    t,
    () =>
      new Response(NGINX_502_HTML, {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }),
  );
  let rejectedAt: number | null = null;
  const start = Date.now();
  const pending = api('/projects/1/leads', { signal: c2.signal }).catch((err) => {
    rejectedAt = Date.now();
    throw err;
  });
  await flush();
  assert.equal(calls2.length, 1);

  c2.abort();
  await assert.rejects(() => pending, { name: 'AbortError' });
  assert.equal(rejectedAt, start, 'must stop waiting immediately on abort without advancing timers');
  t.mock.timers.tick(15_000);
  await flush();
  assert.equal(calls2.length, 1, 'must not issue a retry fetch after abort');
});

test('lists all state-changing GET routes in one place and never retries them', async (t) => {
  const exported = apiModule as Record<string, unknown>;
  assert.ok(Array.isArray(exported.UNSAFE_GET_ROUTES), 'UNSAFE_GET_ROUTES must be exported in one place');
  assert.equal(typeof exported.isSafeGetUrl, 'function', 'isSafeGetUrl must be exported');
  const isSafeGetUrl = exported.isSafeGetUrl as (url: string) => boolean;

  const unsafeUrls = [
    '/integrations/upwork/callback?code=fake-code&state=fake-state',
    '/workspace/exports/12/download',
    '/lead-library/settings',
    '/admin/request-history/1/0123456789abcdef0123456789abcdef/operations',
    '/projects/1/nba?type=company&id=5',
    '/projects/1/nba?type=sales_lead&id=5',
    '/projects/1/nba',
  ];

  for (const url of unsafeUrls) {
    assert.equal(isSafeGetUrl(url), false, `expected ${url} to be marked unsafe to retry`);
    const calls = installFetch(
      t,
      () => new Response(NGINX_502_HTML, { status: 502, headers: { 'Content-Type': 'text/html' } }),
    );
    await assert.rejects(() => api(url));
    assert.equal(calls.length, 1, `unsafe GET ${url} must not be retried`);
  }

  // Public state-changing GETs outside /api are also recognized in the list
  assert.equal(isSafeGetUrl('/e/o/0123456789abcdef.gif'), false);
  assert.equal(isSafeGetUrl('/e/c/0123456789abcdef'), false);

  // Safe GETs (including Today page NBA and daily-cap settings) remain retryable
  assert.equal(isSafeGetUrl('/projects/1/leads'), true);
  assert.equal(isSafeGetUrl('/projects/1/leads/9/research-profile'), true);
  assert.equal(isSafeGetUrl('/lead-library/settings/daily-cap'), true);
  assert.equal(isSafeGetUrl('/projects/1/nba?type=page&view=today'), true);

  // Verify every server app.get handler that writes to DB/audit/state is listed
  const listedRoutes = new Set(
    (exported.UNSAFE_GET_ROUTES as Array<{ route: string }>).map((entry) => entry.route),
  );
  const expectedRoutes = [
    '/integrations/upwork/callback',
    '/workspace/exports/:id/download',
    '/lead-library/settings',
    '/admin/request-history/:projectId/:traceId/operations',
    '/projects/:projectId/nba',
    '/e/o/:file',
    '/e/c/:token',
  ];
  for (const route of expectedRoutes) {
    assert.ok(listedRoutes.has(route), `UNSAFE_GET_ROUTES missing ${route}`);
  }
  assert.ok(fs.existsSync(path.join(repoRoot, 'server/upwork.ts')));
});

test('Finding 2: safe GET receiving 200 HTML or truncated JSON retries and rejects with ApiError instead of resolving { error }', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });

  // 1. 200 HTML on first attempt recovers on retry when JSON returns
  const recoverCalls = installFetch(t, ({ attempt }) => {
    if (attempt === 1) {
      return new Response('<!DOCTYPE html><html><body>Starting...</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    return new Response(JSON.stringify([{ id: 1, question: 'Delivery time' }]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  const recoverPromise = api<Array<{ id: number; question: string }>>(
    '/projects/1/approved-answers',
  );
  await flush();
  await tickUntilCalls(t, recoverCalls, 2, 1500);
  const recovered = await recoverPromise;
  assert.equal(recoverCalls.length, 2);
  assert.equal(Array.isArray(recovered), true);
  assert.equal(recovered[0].question, 'Delivery time');

  // 2. Persistent 200 HTML exhausts retries and rejects with RESTARTING_MESSAGE
  const htmlCalls = installFetch(
    t,
    () =>
      new Response('<!DOCTYPE html><html><body>Proxy fallback</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
  );
  let htmlErr: unknown = null;
  const htmlPending = api('/projects/1/approved-answers').catch((e) => {
    htmlErr = e;
  });
  await flush();
  await tickUntilCalls(t, htmlCalls, 4, 15_000);
  await htmlPending;
  assert.equal(htmlCalls.length, 4);
  assert.ok(htmlErr instanceof ApiError);
  assert.equal(htmlErr.message, 'IMT is restarting. Please wait a moment and try again.');

  // 3. Persistent 200 truncated JSON exhausts retries and rejects with unreadable response ApiError
  const truncCalls = installFetch(
    t,
    () =>
      new Response('{"leads":[{"id":1,"name":"Cut off', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
  let truncErr: unknown = null;
  const truncPending = api('/projects/1/leads').catch((e) => {
    truncErr = e;
  });
  await flush();
  await tickUntilCalls(t, truncCalls, 4, 15_000);
  await truncPending;
  assert.equal(truncCalls.length, 4);
  assert.ok(truncErr instanceof ApiError);
  assert.equal(truncErr.message, 'The server returned an unreadable response.');
});

test('Finding 4: aborting signal while response body stream is being read rejects with AbortError', async (t) => {
  const controller = new AbortController();
  let resolveBody!: () => void;
  installFetch(t, () => {
    const fakeResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      text: () =>
        new Promise<string>((_, reject) => {
          resolveBody = () => {
            controller.abort();
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          };
        }),
    } as unknown as Response;
    return fakeResponse;
  });

  const pending = api('/projects/1/leads', { signal: controller.signal });
  await flush();
  resolveBody();
  await assert.rejects(() => pending, { name: 'AbortError' });
});

test('Finding 5: 401 HTML on write notifies session expiry and 4xx HTML rejections do not report ambiguous save', async (t) => {
  const origWindow = globalThis.window;
  let expiredEvents = 0;
  const listeners = new Set<EventListener>();
  (globalThis as Record<string, unknown>).window = {
    addEventListener(type: string, fn: EventListener) {
      if (type === 'innovista:session-expired') listeners.add(fn);
    },
    dispatchEvent(event: Event) {
      if (event.type === 'innovista:session-expired') {
        expiredEvents++;
        for (const fn of listeners) fn(event);
      }
      return true;
    },
  };
  t.after(() => {
    if (origWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = origWindow;
  });

  // 401 HTML from auth proxy on POST
  installFetch(
    t,
    () =>
      new Response('<html><body>401 Authorization Required</body></html>', {
        status: 401,
        headers: { 'Content-Type': 'text/html' },
      }),
  );
  await assert.rejects(
    () => api('/projects/1/leads', { method: 'POST', body: '{}' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 401);
      assert.doesNotMatch(err.message, /cannot tell whether/i);
      return true;
    },
  );
  assert.equal(expiredEvents, 1, '401 HTML on write must dispatch innovista:session-expired');

  // 413 HTML from nginx on oversized POST upload
  installFetch(
    t,
    () =>
      new Response('<html><body><h1>413 Request Entity Too Large</h1></body></html>', {
        status: 413,
        headers: { 'Content-Type': 'text/html' },
      }),
  );
  await assert.rejects(
    () => api('/projects/1/sources/upload', { method: 'POST', body: '{}' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 413);
      assert.doesNotMatch(err.message, /cannot tell whether/i);
      assert.equal(err.message, 'The server returned an unreadable response.');
      return true;
    },
  );
});

test('Finding 10: real IMT JSON 502 and 504 errors on safe GET surface immediately without retrying', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });

  for (const [status, message] of [
    [502, 'AI worker returned an invalid response.'],
    [504, 'Database pool timed out waiting for a connection.'],
  ] as const) {
    const calls = installFetch(
      t,
      () =>
        new Response(JSON.stringify({ error: message }), {
          status,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        }),
    );

    await assert.rejects(
      () => api('/projects/1/leads'),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.equal(err.message, message);
        return true;
      },
    );
    t.mock.timers.tick(15_000);
    await flush();
    assert.equal(calls.length, 1, `JSON ${status} from IMT must not retry`);
  }
});

test('api.ts (a) & (b): network error or cut-off/unreadable 200 body on save/send throws ambiguous or offline ApiError', async (t) => {
  // (a1) Network error while online -> AMBIGUOUS_WRITE_MESSAGE (503), no retry
  const origNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    configurable: true,
    writable: true,
  });
  t.after(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: origNavigator,
      configurable: true,
      writable: true,
    });
  });

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
    const calls = installFetch(t, () => {
      throw new TypeError('Failed to fetch');
    });
    await assert.rejects(
      () => api('/projects/1/leads/2/email', { method, body: method === 'DELETE' ? undefined : '{}' }),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 503);
        assert.equal(
          err.message,
          'IMT cannot tell whether this was saved or sent. Please check before trying again.',
        );
        return true;
      },
    );
    assert.equal(calls.length, 1);
  }

  // (a2) Network error while navigator.onLine === false -> explicit offline message
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: false },
    configurable: true,
    writable: true,
  });
  const offlineCalls = installFetch(t, () => {
    throw new TypeError('Failed to fetch');
  });
  await assert.rejects(
    () => api('/projects/1/leads/2/email', { method: 'POST', body: '{}' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 503);
      assert.equal(err.message, 'You are offline. Nothing was sent. Connect and try again.');
      return true;
    },
  );
  assert.equal(offlineCalls.length, 1);

  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    configurable: true,
    writable: true,
  });

  // (a3) The connection drops after the request left -> nobody knows, so never "nothing was sent"
  installFetch(t, () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: false },
      configurable: true,
      writable: true,
    });
    throw new TypeError('Failed to fetch');
  });
  await assert.rejects(
    () => api('/projects/1/leads/2/email', { method: 'POST', body: '{}' }),
    /cannot tell whether this was saved or sent/,
  );
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    configurable: true,
    writable: true,
  });

  // (b1) 200 write with truncated JSON body -> AMBIGUOUS_WRITE_MESSAGE
  installFetch(
    t,
    () =>
      new Response('{"saved":true,"id":', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
  await assert.rejects(
    () => api('/projects/1/leads', { method: 'POST', body: '{}' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 200);
      assert.equal(
        err.message,
        'IMT cannot tell whether this was saved or sent. Please check before trying again.',
      );
      return true;
    },
  );

  // (b2) 200 write whose response stream cuts off mid-body -> AMBIGUOUS_WRITE_MESSAGE
  installFetch(t, () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    text: async () => {
      throw new TypeError('network error while reading body');
    },
  }) as unknown as Response);
  await assert.rejects(
    () => api('/projects/1/leads', { method: 'PUT', body: '{}' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 200);
      assert.equal(
        err.message,
        'IMT cannot tell whether this was saved or sent. Please check before trying again.',
      );
      return true;
    },
  );

  // (b3) 204 write and empty 200 non-HTML write are NOT treated as cut-off
  installFetch(t, () => new Response(null, { status: 204 }));
  assert.equal(await api('/projects/1/leads/2', { method: 'DELETE' }), undefined);

  installFetch(t, () => new Response('', { status: 200 }));
  assert.deepEqual(await api('/projects/1/assistant/actions/a1/confirm', { method: 'POST', body: '{}' }), {
    error: 'The server returned an unreadable response.',
  });
});
