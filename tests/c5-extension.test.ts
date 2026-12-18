import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Script } from 'node:vm';
import { chromeExtensionId as id } from '../shared/extension-capture';
import { pairExtension } from '../src/extensionBridge';

type Handler = (
  message: object,
  sender: object,
  respond: (data: object) => void,
) => true | undefined;
test('compiled MV3 background restricts pairing, sends just the hostname and clears the dot on navigation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'imt-c5-browser-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = 'https://workspace.example.com';
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build-extension.ts', dir], {
    env: { ...process.env, INNOVISTA_ORIGIN: origin },
  });
  const script = new Script(readFileSync(join(dir, 'dist-extension', 'background.js'), 'utf8'));
  const handlers: Handler[] = [];
  const store: Record<string, unknown> = {};
  const dots: string[] = [];
  const sent: { url: string; options: RequestInit }[] = [];
  let update!: (tab: number, change: object) => void;
  const listener = { addListener: (fn: Handler) => handlers.push(fn) };
  const getURL = (path: string) => 'chrome-extension://' + id + '/' + path;
  const chrome = {
    runtime: { id, getURL, onMessage: listener, onMessageExternal: listener },
    storage: {
      session: {
        get: async () => store,
        set: async (data: object) => Object.assign(store, data),
        remove: async (key: string) => delete store[key],
      },
    },
    tabs: {
      onRemoved: { addListener: () => {} },
      onUpdated: { addListener: (fn: typeof update) => (update = fn) },
      query: async () => [
        { id: 14, url: 'https://www.helios.example.com/private?email=secret#path' },
      ],
    },
    action: { setBadgeText: async ({ text }: { text: string }) => dots.push(text) },
  };
  script.runInNewContext({
    chrome,
    URL,
    fetch: async (url: string, options: RequestInit) => {
      sent.push({ url, options });
      return {
        ok: true,
        json: async () =>
          url.endsWith('/pair') ? { token: 'b'.repeat(64) } : { rows: [{ stage: 'Qualified' }] },
      };
    },
  });
  const [popup, external] = handlers;
  const invoke = (fn: Handler, msg: object, sender: object) =>
    new Promise<object | undefined>((resolve) => {
      if (!fn(msg, sender, resolve)) resolve(undefined);
    });
  const pair = { type: 'imt-pair', code: 'a'.repeat(64) };
  const lookup = { type: 'imt-status' };
  await invoke(external, pair, { origin, frameId: 1 });
  await invoke(external, pair, { origin: 'https://untrusted.example.com', frameId: 0 });
  await invoke(popup, lookup, { id, url: getURL('other.html') });
  assert.equal(sent.length, 0);
  await invoke(external, pair, { origin, frameId: 0 });
  const result = await invoke(popup, lookup, { id, url: getURL('popup.html') });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].url, origin + '/extension/pair');
  assert.equal(sent[1].url, origin + '/extension/status');
  assert.equal(sent[1].options.credentials, 'omit');
  assert.equal(sent[1].options.redirect, 'error');
  assert.deepEqual(JSON.parse(String(sent[1].options.body)), {
    website: 'https://www.helios.example.com',
  });
  assert.equal(
    (sent[1].options.headers as Record<string, string>).Authorization,
    'Bearer ' + 'b'.repeat(64),
  );
  assert.doesNotMatch(JSON.stringify(result), /bbbb/);
  assert.equal(dots.at(-1), '•');
  update(14, { status: 'loading' });
  assert.equal(dots.at(-1), '');
});

test('pairExtension uses callback-based chrome.runtime.sendMessage with runtime.lastError and timeout handling', async (t) => {
  const g = globalThis as { chrome?: unknown };
  const hadChrome = 'chrome' in g;
  const previousChrome = g.chrome;
  t.after(() => {
    if (hadChrome) g.chrome = previousChrome;
    else delete g.chrome;
  });

  const code = 'a'.repeat(64);
  const calls: { extensionId: string; message: unknown }[] = [];

  // 1. Callback-only Chrome web-page sendMessage returns undefined synchronously and invokes callback
  const runtime: {
    lastError?: { message: string };
    sendMessage: (
      extensionId: string,
      message: unknown,
      cb?: (response: unknown) => void,
    ) => undefined;
  } = {
    sendMessage(extensionId, message, cb) {
      calls.push({ extensionId, message });
      if (cb) queueMicrotask(() => cb({ ok: true }));
      return undefined;
    },
  };
  g.chrome = { runtime };
  assert.equal(await pairExtension(code, 200), true);
  assert.deepEqual(calls, [{ extensionId: id, message: { type: 'imt-pair', code } }]);

  // 2. Callback returning ok: false resolves false
  runtime.sendMessage = (_extensionId, _message, cb) => {
    if (cb) queueMicrotask(() => cb({ ok: false }));
    return undefined;
  };
  assert.equal(await pairExtension(code, 200), false);

  // 3. runtime.lastError set when callback runs resolves false
  runtime.sendMessage = (_extensionId, _message, cb) => {
    if (cb) {
      queueMicrotask(() => {
        runtime.lastError = { message: 'Could not establish connection.' };
        cb({ ok: true });
        delete runtime.lastError;
      });
    }
    return undefined;
  };
  assert.equal(await pairExtension(code, 200), false);

  // 4. Unanswered sendMessage resolves false after timeout
  runtime.sendMessage = () => undefined;
  assert.equal(await pairExtension(code, 25), false);

  // 5. Synchronous throw resolves false
  runtime.sendMessage = () => {
    throw new Error('Extension context invalidated');
  };
  assert.equal(await pairExtension(code, 200), false);

  // 6. Missing chrome.runtime resolves false
  delete g.chrome;
  assert.equal(await pairExtension(code, 200), false);
});
