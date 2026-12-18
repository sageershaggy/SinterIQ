import { chromeExtensionId, isCapturedPost, type CapturedPost } from '../shared/extension-capture';

interface BrowserRuntime {
  lastError?: object;
  sendMessage(
    id: string,
    message: { type: string; [key: string]: unknown },
    reply: (response: unknown) => void,
  ): void;
}

function requestExtension(
  message: { type: string; [key: string]: unknown },
  timeoutMs: number,
): Promise<unknown> {
  const runtime = (globalThis as { chrome?: { runtime?: BrowserRuntime } }).chrome?.runtime;
  if (!runtime) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => done(undefined), timeoutMs);
    try {
      runtime.sendMessage(chromeExtensionId, message, (response) => {
        done(runtime.lastError ? undefined : response);
      });
    } catch {
      done(undefined);
    }
  });
}

export async function pingExtension(): Promise<boolean> {
  const result = (await requestExtension({ type: 'innovista-ping' }, 1500)) as
    | { installed?: unknown }
    | undefined;
  return result?.installed === true;
}

export async function claimCapture(): Promise<CapturedPost | null> {
  const result = (await requestExtension({ type: 'innovista-capture' }, 6000)) as
    | { post?: unknown }
    | undefined;
  return isCapturedPost(result?.post) ? result.post : null;
}

export async function pairExtension(code: string, timeoutMs = 8000): Promise<boolean> {
  const result = (await requestExtension({ type: 'imt-pair', code }, timeoutMs)) as
    | { ok?: unknown }
    | undefined;
  return result?.ok === true;
}
