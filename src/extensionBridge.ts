import { chromeExtensionId, isCapturedPost, type CapturedPost } from '../shared/extension-capture';

interface BrowserRuntime {
  lastError?: object;
  sendMessage(id: string, message: { type: string }, reply: (response: unknown) => void): void;
}

function requestExtension(type: string, timeoutMs: number): Promise<unknown> {
  const runtime = (globalThis as { chrome?: { runtime?: BrowserRuntime } }).chrome?.runtime;
  if (!runtime) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs);
    try {
      runtime.sendMessage(chromeExtensionId, { type }, (response) => {
        clearTimeout(timer);
        resolve(runtime.lastError ? undefined : response);
      });
    } catch {
      clearTimeout(timer);
      resolve(undefined);
    }
  });
}

export async function pingExtension(): Promise<boolean> {
  const result = (await requestExtension('innovista-ping', 1500)) as
    | { installed?: unknown }
    | undefined;
  return result?.installed === true;
}

export async function claimCapture(): Promise<CapturedPost | null> {
  const result = (await requestExtension('innovista-capture', 6000)) as
    | { post?: unknown }
    | undefined;
  return isCapturedPost(result?.post) ? result.post : null;
}
