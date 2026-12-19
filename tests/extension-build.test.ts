import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { captureHash, chromeExtensionId, defaultChromeExtensionId } from '../shared/extension-capture';
import { extensionIdFromKey } from '../extension/variant';

type Listener = (
  message: object,
  sender: object,
  reply: (response: Record<string, unknown>) => void,
) => true | undefined;

test('builds a generic MV3 extension and releases each capture only to its signed-in app tab', async () => {
  const output = mkdtempSync(join(tmpdir(), 'innovista-extension-'));
  try {
    const origin = 'http://localhost:3000';
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build-extension.ts', output], {
      // Explicitly the default extension, even where the build sets a variant (Dockerfile).
      env: { ...process.env, INNOVISTA_ORIGIN: origin, INNOVISTA_EXTENSION_VARIANT: '' },
    });
    const folder = join(output, 'dist-extension');
    const manifestText = readFileSync(join(folder, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestText);
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.key, readFileSync('extension/key.pub.txt', 'utf8').trim());
    const id = createHash('sha256')
      .update(Buffer.from(manifest.key, 'base64'))
      .digest('hex')
      .slice(0, 32)
      .replace(/./g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
    assert.equal(id, chromeExtensionId);
    assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage']);
    assert.deepEqual(manifest.externally_connectable.matches, [origin + '/*']);
    assert.equal(manifest.background.service_worker, 'background.js');
    assert.ok(!('host_permissions' in manifest));
    assert.ok(!('content_scripts' in manifest));
    assert.ok(!('options_ui' in manifest));
    assert.ok(!manifestText.includes('<all_urls>'));
    new Script(readFileSync(join(folder, 'popup.js'), 'utf8'));
    const zip = readFileSync(join(output, 'dist-extension.zip'));
    assert.ok(zip.length > 0);
    assert.ok(!zip.includes('ivx_'));

    const stash = new Map<string, unknown>();
    const tabId = 204;
    const opened: string[] = [];
    const listeners: Listener[] = [];
    const browser = {
      runtime: {
        id,
        getURL: (path: string) => `chrome-extension://${id}/${path}`,
        onMessage: { addListener: (listener: Listener) => listeners.push(listener) },
        onMessageExternal: { addListener: (listener: Listener) => listeners.push(listener) },
      },
      storage: {
        session: {
          get: async () => Object.fromEntries(stash),
          set: async (data: object) => {
            for (const pair of Object.entries(data)) stash.set(...pair);
          },
          remove: async (key: string | string[]) => {
            for (const name of [key].flat()) stash.delete(name);
          },
        },
      },
      tabs: {
        create: async ({ url }: { url: string }) => {
          opened.push(url);
          return { id: tabId };
        },
        update: async (_id: number, { url }: { url: string }) => {
          opened.push(url);
        },
        onRemoved: { addListener: () => undefined },
      },
    };
    new Script(readFileSync(join(folder, 'background.js'), 'utf8')).runInNewContext({
      chrome: browser,
      URL,
    });
    const [stage, external] = listeners;
    const message = (listener: Listener, request: object, sender: object) =>
      new Promise<Record<string, unknown> | undefined>((resolve) => {
        if (!listener(request, sender, resolve)) resolve(undefined);
      });
    const post = {
      url: 'https://example.com/jobs/902',
      title: 'Example role',
      text: 'Text omitted from URL',
    };
    const stageRequest = { type: 'innovista-stage', post };
    const popup = browser.runtime.getURL('popup.html');
    assert.equal(await message(stage, stageRequest, { id, url: 'https://example.com' }), undefined);
    assert.equal((await message(stage, stageRequest, { id, url: popup }))?.ok, true);
    const captureUrl = origin + '/' + captureHash;
    assert.deepEqual(opened, ['about:blank', captureUrl]);
    const assignedTab = { tab: { id: tabId }, origin, url: captureUrl, frameId: 0 };
    const capture = { type: 'innovista-capture' };
    assert.equal(
      await message(external, capture, { ...assignedTab, origin: 'https://wrong.example' }),
      undefined,
    );
    assert.equal(await message(external, capture, { ...assignedTab, frameId: 1 }), undefined);
    assert.equal(
      await message(external, capture, { ...assignedTab, url: origin + '/' }),
      undefined,
    );
    assert.equal(
      (await message(external, capture, { ...assignedTab, tab: { id: 205 } }))?.post,
      null,
    );
    assert.deepEqual((await message(external, capture, assignedTab))?.post, post);
    assert.equal((await message(external, capture, assignedTab))?.post, null);
    assert.equal(stash.size, 0);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

test('builds the production extension with its own name and its own fixed ID', () => {
  const output = mkdtempSync(join(tmpdir(), 'innovista-extension-production-'));
  try {
    const origin = 'https://imt.zengineeringapp.com';
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build-extension.ts', output], {
      env: { ...process.env, INNOVISTA_ORIGIN: origin, INNOVISTA_EXTENSION_VARIANT: 'production' },
    });
    const manifest = JSON.parse(readFileSync(join(output, 'dist-extension', 'manifest.json'), 'utf8'));
    assert.equal(manifest.name, 'IMT Production');
    assert.equal(manifest.key, readFileSync('extension/production.key.pub.txt', 'utf8').trim());
    assert.deepEqual(manifest.externally_connectable.matches, [origin + '/*']);
    const id = extensionIdFromKey(manifest.key);
    assert.match(id, /^[a-p]{32}$/);
    assert.notEqual(id, defaultChromeExtensionId);
    assert.equal(extensionIdFromKey(readFileSync('extension/key.pub.txt', 'utf8').trim()), defaultChromeExtensionId);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});
