import { rm } from 'node:fs/promises';

// Jobs are serialized. Wait for a pending expiry before looking for a reusable voice.
export function voiceCache(folder) {
  let timer, clearing, current;
  async function use(key) {
    clearTimeout(timer);
    await clearing;
    if (current && key !== current) await clear();
    current = key;
  }
  async function clear() {
    clearTimeout(timer);
    clearing = rm(folder, { recursive: true, force: true, maxRetries: 3 });
    try {
      await clearing;
      current = undefined;
    } finally {
      clearing = undefined;
    }
  }
  function idle() {
    if (!current) return;
    clearTimeout(timer);
    timer = setTimeout(() => clear().catch(idle), 15 * 60_000);
    timer.unref();
  }
  return { use, clear, idle };
}
