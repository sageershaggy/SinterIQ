declare const __INNOVISTA_ORIGIN__: string;

interface MessageSender {
  id?: string;
  origin?: string;
  url?: string;
  frameId?: number;
  tab?: { id?: number };
}

type Listener = (
  message: unknown,
  sender: MessageSender,
  reply: (response: object) => void,
) => true | undefined;

declare const chrome: {
  storage: {
    session: {
      get(key?: string): Promise<Record<string, unknown>>;
      set(values: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
  };
  runtime: {
    id: string;
    getURL(path: string): string;
    sendMessage(message: object): Promise<{ ok: boolean }>;
    onMessage: { addListener(listener: Listener): void };
    onMessageExternal: { addListener(listener: Listener): void };
  };
  tabs: {
    query(query: {
      active: true;
      currentWindow: true;
    }): Promise<{ id?: number; title?: string; url?: string }[]>;
    create(options: { url: string; active: boolean }): Promise<{ id?: number }>;
    update(tabId: number, options: { url: string; active: boolean }): Promise<unknown>;
    remove(tabId: number): Promise<void>;
    onRemoved: { addListener(listener: (tabId: number) => void): void };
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
