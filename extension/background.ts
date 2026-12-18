import { captureHash, isCapturedPost, type CapturedPost } from '../shared/extension-capture';
import { appOrigin, browser } from './chrome';

const target = appOrigin + '/' + captureHash;
const ttl = 15 * 60_000;
const stage = browser.storage.session;
const keyForTab = (tabId: number) => 'capture:' + tabId;
const claiming = new Set<number>();
const statusKey = 'company-status';
const action = (
  browser as typeof browser & {
    action: { setBadgeText(value: { tabId: number; text: string }): Promise<void> };
  }
).action;

async function pair(code: string) {
  const response = await fetch(appOrigin + '/extension/pair', {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!response.ok) return false;
  const { token } = await response.json();
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return false;
  await stage.set({ [statusKey]: token });
  return true;
}

// activeTab only grants access after the toolbar action. Never transmit the
// path, search string or page contents for a status lookup.
async function lookup() {
  const [tab] = (await browser.tabs.query({ active: true, currentWindow: true })) as {
    id?: number;
    url?: string;
  }[];
  const tabId = tab?.id;
  if (tabId === undefined || !tab.url) return {};
  await action.setBadgeText({ tabId, text: '' });
  const url = new URL(tab.url);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.')) return {};
  const token = (await stage.get(statusKey))[statusKey];
  if (!token) return { pair: true };
  const response = await fetch(appOrigin + '/extension/status', {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ website: 'https://' + url.hostname }),
  });
  if (response.status === 401) {
    await stage.remove(statusKey);
    return { pair: true };
  }
  if (!response.ok)
    return { error: response.status === 429 ? 'Try again in a minute.' : 'Status unavailable.' };
  const { rows } = await response.json();
  if (rows.length) await action.setBadgeText({ tabId, text: '•' });
  return { rows };
}

const tabs = browser.tabs as typeof browser.tabs & {
  onUpdated?: { addListener(cb: (id: number, change: { status?: string }) => void): void };
};
tabs.onUpdated?.addListener((tabId, change) => {
  if (change.status === 'loading')
    void action.setBadgeText({ tabId, text: '' }).catch(() => undefined);
});

interface PendingCapture {
  post: CapturedPost;
  until: number;
}

async function openCapture(post: CapturedPost) {
  const existing = await stage.get();
  const expired = Object.entries(existing)
    .filter(
      ([key, value]) =>
        key.startsWith('capture:') && !((value as PendingCapture).until > Date.now()),
    )
    .map(([key]) => key);
  if (expired.length) await stage.remove(expired);

  const { id } = await browser.tabs.create({ url: 'about:blank', active: false });
  if (id === undefined) throw new Error('Could not open a capture tab.');
  const key = keyForTab(id);
  try {
    await stage.set({ [key]: { post, until: Date.now() + ttl } satisfies PendingCapture });
    await browser.tabs.update(id, { url: target, active: true });
  } catch (error) {
    await Promise.allSettled([stage.remove(key), browser.tabs.remove(id)]);
    throw error;
  }
}

async function claim(tabId: number) {
  if (claiming.has(tabId)) return null;
  claiming.add(tabId);
  const key = keyForTab(tabId);
  try {
    const pending = (await stage.get(key))[key] as PendingCapture | undefined;
    if (!pending) return null;
    await stage.remove(key);
    return pending.until > Date.now() && isCapturedPost(pending.post) ? pending.post : null;
  } finally {
    claiming.delete(tabId);
  }
}

browser.tabs.onRemoved.addListener((tabId) => {
  void stage.remove(keyForTab(tabId)).catch(() => undefined);
});

browser.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== browser.runtime.id || sender.url !== browser.runtime.getURL('popup.html'))
    return;
  if (!message || typeof message !== 'object') return;
  const { type, post } = message as { type?: unknown; post?: unknown };
  if (type === 'imt-status') {
    void lookup().then(reply, () => reply({ error: 'Status unavailable.' }));
    return true;
  }
  if (type !== 'innovista-stage' || !isCapturedPost(post)) return;
  void openCapture(post).then(
    () => reply({ ok: true }),
    () => reply({ ok: false }),
  );
  return true;
});

browser.runtime.onMessageExternal.addListener((message, sender, reply) => {
  if (sender.origin !== appOrigin || sender.frameId !== 0) return;
  if (!message || typeof message !== 'object') return;
  const { type } = message as { type?: unknown };
  if (type === 'imt-pair') {
    const { code } = message as { code?: unknown };
    if (typeof code !== 'string' || !/^[a-f0-9]{64}$/.test(code)) return;
    void pair(code).then(
      (ok) => reply({ ok }),
      () => reply({ ok: false }),
    );
    return true;
  }
  if (type === 'innovista-ping') {
    reply({ installed: true });
    return;
  }
  const tabId = sender.tab?.id;
  if (type !== 'innovista-capture' || sender.url !== target || tabId === undefined) return;
  void claim(tabId).then(
    (post) => reply({ post }),
    () => reply({ post: null }),
  );
  return true;
});
