import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { unzipSync } from 'fflate';
import {
  captureHash,
  chromeExtensionId,
  defaultChromeExtensionId,
} from '../shared/extension-capture';
import { extensionIdFromKey } from '../extension/variant';

type Listener = (
  message: object,
  sender: object,
  reply: (response: Record<string, unknown>) => void,
) => true | undefined;

function checkPackage(output: string) {
  const folder = join(output, 'dist-extension');
  const zip = readFileSync(join(output, 'dist-extension.zip'));
  assert.ok(!zip.includes('ivx_'));
  const files = unzipSync(zip);
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString());
  assert.equal(manifest.version, '2.0.2');
  assert.equal(manifest.action.default_popup, 'popup.html');
  const html = Buffer.from(files['popup.html']).toString();
  for (const label of ['Company DNA', 'Buying signal', 'Company lead', 'Contact']) {
    assert.ok(html.includes(label));
    assert.ok(manifest.description.toLowerCase().includes(label.toLowerCase()));
  }
  assert.match(html, /id="company" aria-live="polite"/);
  assert.match(html, /src="icon-64.png"/);
  assert.match(html, /src="popup.js"/);
  const sizes = [16, 32, 48, 64, 128];
  const names = sizes.map((size) => `icon-${size}.png`);
  assert.deepEqual(
    Object.keys(files).sort(),
    ['manifest.json', 'popup.html', 'background.js', 'popup.js', ...names].sort(),
  );
  for (const [name, content] of Object.entries(files)) {
    assert.deepEqual(Buffer.from(content), readFileSync(join(folder, name)));
  }
  for (const size of sizes) {
    const png = Buffer.from(files[manifest.icons[size]]);
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
  return { manifest, html };
}

// Run the packaged popup with only the Chrome capabilities it should need.
async function checkPopup(folder: string, html: string, origin: string, paired: boolean) {
  class Element {
    textContent = '';
    href = '';
    disabled = false;
    children: Element[] = [];
    classes = new Set<string>();
    classList = {
      add: (name: string) => this.classes.add(name),
      remove: (name: string) => this.classes.delete(name),
    };
    append(...nodes: Element[]) {
      this.children.push(...nodes);
    }
    addEventListener(event: string, handler: () => Promise<void>) {
      assert.equal(event, 'click');
      click = handler;
    }
  }
  let click!: () => Promise<void>;
  const nodes = new Map(
    Array.from(html.matchAll(/id="([^"]+)"/g), ([, id]) => [id, new Element()] as const),
  );
  const tab = { id: 12, title: '  Example <job>  ', url: 'https://example.com/jobs#private' };
  const messages: object[] = [];
  const row = {
    link: origin + '/#projects/1/leads/9',
    company: 'Fourbridge',
    project: 'Example',
    stage: 'Qualified',
    owner: 'Lee',
    days: 1,
    next_step: 'Choose brand',
  };
  let reads = 0;
  const script = new Script(readFileSync(join(folder, 'popup.js'), 'utf8'));
  script.runInNewContext({
    URL,
    location: { href: tab.url },
    document: {
      querySelector: (selector: string) => nodes.get(selector.slice(1)),
      getElementById: (id: string) => nodes.get(id),
      createElement: () => new Element(),
      title: 't'.repeat(501),
      body: { innerText: 'x'.repeat(20_001) },
    },
    chrome: {
      tabs: { query: async () => [tab] },
      scripting: {
        executeScript: async ({
          target,
          func,
        }: {
          target: { tabId: number };
          func: () => object;
        }) => {
          reads++;
          assert.equal(target.tabId, tab.id);
          return [{ result: func() }];
        },
      },
      runtime: {
        sendMessage: async (message: { type: string }) => {
          messages.push({ ...message });
          if (message.type !== 'imt-status') return { ok: true };
          return paired
            ? { rows: [{ ...row, link: 'https://other.example/' }, row] }
            : { pair: true };
        },
      },
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(nodes.get('title')?.textContent, 'Example <job>');
  assert.equal(nodes.get('domain')?.textContent, 'example.com');
  const panel = nodes.get('company')!;
  assert.equal(panel.children.length, 1);
  if (paired) {
    const [link, details, next] = panel.children[0].children;
    assert.equal(link.href, row.link);
    assert.equal(link.textContent, 'Fourbridge · Example');
    assert.equal(details.textContent, 'In IMT: Qualified · Owner Lee · 1 day ago');
    assert.equal(next.textContent, row.next_step);
  } else {
    assert.equal(panel.children[0].href, origin + '/#settings?section=website-status');
  }
  assert.deepEqual(messages, [{ type: 'imt-status' }]);
  assert.equal(reads, 0);
  const url = tab.url;
  tab.url = 'http://127.0.0.1/';
  await click();
  assert.equal(reads, 0);
  assert.ok(nodes.get('status')?.classes.has('error'));
  tab.url = url;
  await click();
  assert.equal(reads, 1);
  assert.equal(messages.length, 2);
  assert.deepEqual(structuredClone(messages[1]), {
    type: 'innovista-stage',
    post: { url: 'https://example.com/jobs', title: 't'.repeat(500), text: 'x'.repeat(20_000) },
  });
  assert.match(nodes.get('status')!.textContent, /Review/);
  assert.equal(nodes.get('send')?.disabled, false);
}

test('builds a generic MV3 extension and releases each capture only to its signed-in app tab', async () => {
  const output = mkdtempSync(join(tmpdir(), 'innovista-extension-'));
  try {
    const origin = 'http://localhost:3000';
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build-extension.ts', output], {
      // Explicitly the default extension, even where the build sets a variant (Dockerfile).
      env: { ...process.env, INNOVISTA_ORIGIN: origin, INNOVISTA_EXTENSION_VARIANT: '' },
    });
    const folder = join(output, 'dist-extension');
    const { manifest, html } = checkPackage(output);
    assert.equal(manifest.name, 'Send to IMT');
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
    assert.ok(!JSON.stringify(manifest).includes('<all_urls>'));
    await checkPopup(folder, html, origin, false);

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

test('builds the production extension with its own name and its own fixed ID', async () => {
  const output = mkdtempSync(join(tmpdir(), 'innovista-extension-production-'));
  try {
    const origin = 'https://imt.zengineeringapp.com';
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build-extension.ts', output], {
      env: { ...process.env, INNOVISTA_ORIGIN: origin, INNOVISTA_EXTENSION_VARIANT: 'production' },
    });
    const { manifest, html } = checkPackage(output);
    await checkPopup(join(output, 'dist-extension'), html, origin, true);
    assert.equal(manifest.name, 'IMT Production');
    assert.match(manifest.description, /IMT Production/);
    assert.equal(manifest.key, readFileSync('extension/production.key.pub.txt', 'utf8').trim());
    assert.deepEqual(manifest.externally_connectable.matches, [origin + '/*']);
    const id = extensionIdFromKey(manifest.key);
    assert.match(id, /^[a-p]{32}$/);
    assert.notEqual(id, defaultChromeExtensionId);
    assert.equal(
      extensionIdFromKey(readFileSync('extension/key.pub.txt', 'utf8').trim()),
      defaultChromeExtensionId,
    );
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});
