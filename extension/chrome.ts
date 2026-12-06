declare const __INNOVISTA_ORIGIN__: string;
declare const chrome: {
  storage: {
    local: {
      get(key: string): Promise<Record<string, unknown>>;
      set(values: Record<string, string>): Promise<void>;
      remove(key: string): Promise<void>;
    };
  };
  runtime: {
    openOptionsPage(): Promise<void>;
    onMessageExternal: {
      addListener(
        listener: (
          message: unknown,
          sender: { origin?: string },
          reply: (response: object) => void,
        ) => true | undefined,
      ): void;
    };
  };
  tabs: {
    query(query: { active: true; currentWindow: true }): Promise<{ id?: number }[]>;
  };
  scripting: {
    executeScript<T>(request: {
      target: { tabId: number };
      func: () => T;
    }): Promise<{ result?: T }[]>;
  };
};

export const browser = chrome;
export const appOrigin = __INNOVISTA_ORIGIN__;
const tokenKey = `token:${appOrigin}`;

export async function readToken() {
  const token = (await browser.storage.local.get(tokenKey))[tokenKey];
  return typeof token === 'string' ? token : '';
}

export const saveToken = (token: string) => browser.storage.local.set({ [tokenKey]: token });
export const clearToken = () => browser.storage.local.remove(tokenKey);

export function isToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]+$/.test(value);
}
