import { captureHash, isCapturedPost, type CapturedPost } from '../shared/extension-capture';
import { appOrigin, browser } from './chrome';

const target = appOrigin + '/' + captureHash;
const ttl = 15 * 60_000;
const stage = browser.storage.session;
const keyForTab = (tabId: number) => 'capture:' + tabId;
const claiming = new Set<number>();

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
