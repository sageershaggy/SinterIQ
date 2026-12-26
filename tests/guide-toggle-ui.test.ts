import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as RealReact from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { GuideMode } from '../shared/guides';
import type { Lead, Project, User } from '../shared/types';
import { VIEW_AS_READ_ONLY_TIP, type ViewAsTarget } from '../shared/view-as';

type ReactElementLike = {
  type: unknown;
  props: Record<string, unknown>;
  key?: string | number | null;
};

interface VirtualNode {
  tag: string;
  props: Record<string, unknown>;
  children: VirtualChild[];
}

type VirtualChild = VirtualNode | string;

interface HookRuntime {
  useState<T>(init: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void];
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  useLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  useRef<T>(init: T): { current: T };
  useCallback<T extends (...args: never[]) => unknown>(fn: T, deps: readonly unknown[]): T;
  useMemo<T>(factory: () => T, deps: readonly unknown[]): T;
  useId(): string;
  useContext<T>(context: RealReact.Context<T>): T;
}

interface TestBridge {
  RealReact: typeof RealReact;
  contextDefaults: WeakMap<object, unknown>;
  providerContexts: WeakMap<object, object>;
  host: HookRuntime | null;
  capturedMainElement: unknown;
  renderApp: (props: Record<string, unknown>) => RealReact.ReactNode;
}

const BRIDGE_KEY = '__imtGuideToggleUiTestBridge__';
const bridge: TestBridge = {
  RealReact,
  contextDefaults: new WeakMap(),
  providerContexts: new WeakMap(),
  host: null,
  capturedMainElement: null,
  renderApp: () => null,
};
(globalThis as Record<string, unknown>)[BRIDGE_KEY] = bridge;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDirPath = path.resolve(repoRoot, 'src').replace(/\\/g, '/').toLowerCase() + '/';
const mainFilePath = path.resolve(repoRoot, 'src/main.tsx').replace(/\\/g, '/').toLowerCase();

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const parentPath = context.parentURL?.startsWith('file://')
      ? fileURLToPath(context.parentURL).replace(/\\/g, '/').toLowerCase()
      : '';
    if (specifier === 'react' && parentPath.startsWith(srcDirPath)) {
      return { url: 'guide-test:react', shortCircuit: true };
    }
    if (specifier === 'react-dom/client' && parentPath === mainFilePath) {
      return { url: 'guide-test:react-dom-client', shortCircuit: true };
    }
    if (specifier === './App' && parentPath === mainFilePath) {
      return { url: 'guide-test:stub-app', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', source: '', shortCircuit: true };
    }
    if (url === 'guide-test:react') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const B = globalThis['${BRIDGE_KEY}'];
const R = B.RealReact;
export const Fragment = R.Fragment;
export const StrictMode = R.StrictMode;
export const Suspense = R.Suspense;
export const Component = R.Component;
export const PureComponent = R.PureComponent;
export const Children = R.Children;
export const createElement = R.createElement;
export const cloneElement = R.cloneElement;
export const isValidElement = R.isValidElement;
export const createRef = R.createRef;
export const forwardRef = R.forwardRef;
export const memo = R.memo;
export const lazy = R.lazy;
export const startTransition = R.startTransition;
export const createContext = (defaultValue) => {
  const ctx = R.createContext(defaultValue);
  B.contextDefaults.set(ctx, defaultValue);
  if (ctx.Provider && ctx.Provider !== ctx) B.providerContexts.set(ctx.Provider, ctx);
  return ctx;
};
export const useContext = (ctx) => (B.host ? B.host.useContext(ctx) : R.useContext(ctx));
export const useState = (init) => (B.host ? B.host.useState(init) : R.useState(init));
export const useEffect = (fn, deps) => (B.host ? B.host.useEffect(fn, deps) : R.useEffect(fn, deps));
export const useLayoutEffect = (fn, deps) => (B.host ? B.host.useLayoutEffect(fn, deps) : R.useLayoutEffect(fn, deps));
export const useRef = (init) => (B.host ? B.host.useRef(init) : R.useRef(init));
export const useCallback = (fn, deps) => (B.host ? B.host.useCallback(fn, deps) : R.useCallback(fn, deps));
export const useMemo = (fn, deps) => (B.host ? B.host.useMemo(fn, deps) : R.useMemo(fn, deps));
export const useId = () => (B.host ? B.host.useId() : R.useId());
export const useReducer = R.useReducer;
export const useTransition = R.useTransition;
export const useDeferredValue = R.useDeferredValue;
export const useSyncExternalStore = R.useSyncExternalStore;
export default {
  ...R,
  createContext,
  useContext,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
  useId,
};
`,
      };
    }
    if (url === 'guide-test:react-dom-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const B = globalThis['${BRIDGE_KEY}'];
export function createRoot() {
  return {
    render(element) {
      B.capturedMainElement = element;
    },
  };
}
`,
      };
    }
    if (url === 'guide-test:stub-app') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const B = globalThis['${BRIDGE_KEY}'];
export default function StubApp(props) {
  return B.renderApp(props);
}
`,
      };
    }
    return nextLoad(url, context);
  },
});

const { GuideContext, useGuides } = await import('../src/GuideContext');
const { ViewAsContext } = await import('../src/viewAsContext');
type ViewAsContextValue = import('../src/viewAsContext').ViewAsContextValue;
const { AccountMenu } = await import('../src/AccountMenu');
const { EmailComposer } = await import('../src/EmailComposer');
const { ContactUnlock } = await import('../src/GuidedDecision');
const { PageHelp } = await import('../src/ui/PageHelp');
const { default: Settings } = await import('../src/Settings');
const { default: App } = await import('../src/App');
const { setSession } = await import('../src/api');

// Load src/main.tsx with a temporary minimal document so createRoot(document.getElementById('root')!) captures Root.
const originalDocument = globalThis.document;
(globalThis as Record<string, unknown>).document = {
  getElementById: () => ({}),
  documentElement: { setAttribute() {} },
  querySelector: () => null,
};
try {
  await import('../src/main');
} finally {
  if (originalDocument === undefined) delete (globalThis as Record<string, unknown>).document;
  else (globalThis as Record<string, unknown>).document = originalDocument;
}
hooks.deregister();

const h = RealReact.createElement;
const noop = () => {};

function isElement(value: unknown): value is ReactElementLike {
  return Boolean(value && typeof value === 'object' && 'type' in value && 'props' in value);
}

function unwrapCapturedRoot(node: unknown): RealReact.ComponentType {
  assert.ok(isElement(node), 'Expected src/main.tsx to pass a React element to createRoot().render');
  let current: unknown = node;
  for (let depth = 0; depth < 6 && isElement(current); depth++) {
    if (typeof current.type === 'function' && current.type.name === 'Root') {
      return current.type as RealReact.ComponentType;
    }
    current = current.props.children;
  }
  assert.fail('Could not locate Root component inside src/main.tsx createRoot().render() tree');
}

const MainRoot = unwrapCapturedRoot(bridge.capturedMainElement);

interface ComponentInstance {
  type: unknown;
  hooks: unknown[];
  hookIndex: number;
  classInstance?: RealReact.Component<Record<string, unknown>, Record<string, unknown>>;
  pendingEffects: Array<{ slot: number; effect: () => void | (() => void); deps?: readonly unknown[] }>;
}

interface EffectRecord {
  deps?: readonly unknown[];
  cleanup?: () => void;
}

function depsEqual(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
  if (!prev || !next || prev.length !== next.length) return false;
  return prev.every((value, idx) => Object.is(value, next[idx]));
}

/**
 * Minimal synchronous React component tree host for exercising real hooks (`useState`,
 * `useEffect`, `useContext`, `useRef`, `useCallback`, `useMemo`, `useId`) in Node tests
 * without modifying app source code or launching a browser.
 */
function mountTree(
  renderRoot: () => RealReact.ReactNode,
  options?: { stopAt?: (fn: Function) => boolean },
) {
  const instances = new Map<string, ComponentInstance>();
  let activePaths = new Set<string>();
  let currentInstance: ComponentInstance | null = null;
  let idCounter = 0;
  let tree: VirtualChild[] = [];
  let mounted = true;
  let rendering = false;
  let dirty = false;
  const seenFunctions: Function[] = [];
  const contextStack = new Map<object, unknown[]>();

  function getContextValue<T>(ctx: RealReact.Context<T>): T {
    const stack = contextStack.get(ctx);
    if (stack && stack.length > 0) return stack[stack.length - 1] as T;
    return bridge.contextDefaults.get(ctx) as T;
  }

  function scheduleRender() {
    if (!mounted) return;
    if (rendering) {
      dirty = true;
      return;
    }
    render();
  }

  const runtime: HookRuntime = {
    useState<T>(init: T | (() => T)) {
      const inst = currentInstance!;
      const idx = inst.hookIndex++;
      if (!(idx in inst.hooks)) {
        const initial = typeof init === 'function' ? (init as () => T)() : init;
        const setter = (next: T | ((prev: T) => T)) => {
          const prev = (inst.hooks[idx] as [T, typeof setter])[0];
          const value = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
          if (!Object.is(prev, value)) {
            (inst.hooks[idx] as [T, typeof setter])[0] = value;
            scheduleRender();
          }
        };
        inst.hooks[idx] = [initial, setter];
      }
      return inst.hooks[idx] as [T, (next: T | ((prev: T) => T)) => void];
    },
    useEffect(effect, deps) {
      const inst = currentInstance!;
      const idx = inst.hookIndex++;
      const prev = inst.hooks[idx] as EffectRecord | undefined;
      if (!prev || !depsEqual(prev.deps, deps)) {
        inst.pendingEffects.push({ slot: idx, effect, deps });
      }
    },
    useLayoutEffect(effect, deps) {
      runtime.useEffect(effect, deps);
    },
    useRef<T>(init: T) {
      const inst = currentInstance!;
      const idx = inst.hookIndex++;
      if (!(idx in inst.hooks)) inst.hooks[idx] = { current: init };
      return inst.hooks[idx] as { current: T };
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps: readonly unknown[]) {
      return runtime.useMemo(() => fn, deps);
    },
    useMemo<T>(factory: () => T, deps: readonly unknown[]) {
      const inst = currentInstance!;
      const idx = inst.hookIndex++;
      const prev = inst.hooks[idx] as { deps: readonly unknown[]; value: T } | undefined;
      if (!prev || !depsEqual(prev.deps, deps)) {
        const value = factory();
        inst.hooks[idx] = { deps, value };
        return value;
      }
      return prev.value;
    },
    useId() {
      const inst = currentInstance!;
      const idx = inst.hookIndex++;
      if (!(idx in inst.hooks)) inst.hooks[idx] = `:r${++idCounter}:`;
      return inst.hooks[idx] as string;
    },
    useContext<T>(ctx: RealReact.Context<T>) {
      return getContextValue(ctx);
    },
  };

  function cleanupInstance(inst: ComponentInstance) {
    for (const slot of inst.hooks) {
      if (slot && typeof slot === 'object' && 'cleanup' in slot) {
        const cleanup = (slot as EffectRecord).cleanup;
        if (typeof cleanup === 'function') cleanup();
      }
    }
  }

  function resolveNode(node: unknown, pathKey: string): VirtualChild[] {
    if (node === null || node === undefined || typeof node === 'boolean') return [];
    if (typeof node === 'string' || typeof node === 'number') return [String(node)];
    if (Array.isArray(node)) {
      const out: VirtualChild[] = [];
      node.forEach((child, i) => {
        const childKey = isElement(child) && child.key != null ? `k:${child.key}` : String(i);
        out.push(...resolveNode(child, `${pathKey}.${childKey}`));
      });
      return out;
    }
    if (!isElement(node)) return [];

    const { type, props } = node;
    if (type === RealReact.Fragment || type === RealReact.StrictMode) {
      return resolveNode(props.children, `${pathKey}.f`);
    }

    // Context provider (<Ctx.Provider value={...}> or React 19 <Ctx value={...}>).
    const providedContext =
      type && typeof type === 'object'
        ? bridge.providerContexts.get(type) ?? (bridge.contextDefaults.has(type) ? type : undefined)
        : undefined;
    if (providedContext) {
      let stack = contextStack.get(providedContext);
      if (!stack) {
        stack = [];
        contextStack.set(providedContext, stack);
      }
      stack.push(props.value);
      try {
        return resolveNode(props.children, `${pathKey}.ctx`);
      } finally {
        stack.pop();
      }
    }

    if (typeof type === 'string') {
      return [
        {
          tag: type,
          props,
          children: resolveNode(props.children, `${pathKey}.${type}`),
        },
      ];
    }

    // forwardRef (used by lucide-react icons)
    if (type && typeof type === 'object' && 'render' in type && typeof (type as { render: unknown }).render === 'function') {
      const fn = (type as { render: (p: Record<string, unknown>, r: unknown) => unknown }).render;
      return resolveNode(fn(props, props.ref ?? null), `${pathKey}.ref`);
    }

    if (typeof type === 'function') {
      seenFunctions.push(type);
      if (options?.stopAt?.(type)) return [];

      activePaths.add(pathKey);
      let inst = instances.get(pathKey);
      if (!inst || inst.type !== type) {
        if (inst) cleanupInstance(inst);
        inst = { type, hooks: [], hookIndex: 0, pendingEffects: [] };
        instances.set(pathKey, inst);
      }
      inst.hookIndex = 0;

      // Class component (e.g. ErrorBoundary)
      if ((type as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent) {
        if (!inst.classInstance) {
          const Ctor = type as new (p: Record<string, unknown>) => RealReact.Component<
            Record<string, unknown>,
            Record<string, unknown>
          >;
          inst.classInstance = new Ctor(props);
        }
        (inst.classInstance as { props: Record<string, unknown> }).props = props;
        return resolveNode(inst.classInstance.render(), `${pathKey}.c`);
      }

      const prevInstance = currentInstance;
      currentInstance = inst;
      try {
        const rendered = (type as (p: Record<string, unknown>) => unknown)(props);
        return resolveNode(rendered, `${pathKey}.fn`);
      } finally {
        currentInstance = prevInstance;
      }
    }

    return [];
  }

  function render() {
    let passes = 0;
    do {
      dirty = false;
      rendering = true;
      activePaths = new Set();
      seenFunctions.length = 0;
      const prevHost = bridge.host;
      bridge.host = runtime;
      try {
        tree = resolveNode(renderRoot(), '0');
      } finally {
        bridge.host = prevHost;
        rendering = false;
      }

      // Clean up unmounted component instances.
      for (const [key, inst] of [...instances.entries()]) {
        if (!activePaths.has(key)) {
          cleanupInstance(inst);
          instances.delete(key);
        }
      }

      // Batch state updates until all effects have registered their dependencies.
      rendering = true;
      const toRun: Array<{ inst: ComponentInstance; item: ComponentInstance['pendingEffects'][number] }> = [];
      for (const inst of instances.values()) {
        if (inst.pendingEffects.length > 0) {
          for (const item of inst.pendingEffects) toRun.push({ inst, item });
          inst.pendingEffects = [];
        }
      }
      for (const { inst, item } of toRun) {
        const prev = inst.hooks[item.slot] as EffectRecord | undefined;
        if (prev?.cleanup) prev.cleanup();
        const cleanup = item.effect();
        inst.hooks[item.slot] = {
          deps: item.deps,
          cleanup: typeof cleanup === 'function' ? cleanup : undefined,
        } satisfies EffectRecord;
      }
      rendering = false;
      passes++;
    } while (dirty && passes < 20);
  }

  render();

  return {
    getTree: () => tree,
    getSeenFunctions: () => [...seenFunctions],
    rerender: () => render(),
    unmount() {
      mounted = false;
      for (const inst of instances.values()) cleanupInstance(inst);
      instances.clear();
    },
  };
}

function walkNodes(nodes: VirtualChild[], visit: (node: VirtualNode) => void) {
  for (const child of nodes) {
    if (typeof child === 'string') continue;
    visit(child);
    walkNodes(child.children, visit);
  }
}

function findAll(nodes: VirtualChild[], predicate: (node: VirtualNode) => boolean): VirtualNode[] {
  const matches: VirtualNode[] = [];
  walkNodes(nodes, (node) => {
    if (predicate(node)) matches.push(node);
  });
  return matches;
}

function textContent(nodes: VirtualChild | VirtualChild[]): string {
  const list = Array.isArray(nodes) ? nodes : [nodes];
  return list
    .map((child) => (typeof child === 'string' ? child : textContent(child.children)))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function flushAsync() {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function installBrowserStubs(t: TestContext) {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origLocation = globalThis.location;
  const listeners = new Map<string, Set<EventListener>>();
  const addListener = (type: string, fn: EventListener) => {
    let set = listeners.get(type);
    if (!set) {
      set = new Set();
      listeners.set(type, set);
    }
    set.add(fn);
  };
  const removeListener = (type: string, fn: EventListener) => {
    listeners.get(type)?.delete(fn);
  };
  const loc = { origin: 'https://innovista-research-ai.zengineeringapp.com', hash: '', pathname: '/' };
  (globalThis as Record<string, unknown>).location = loc;
  (globalThis as Record<string, unknown>).window = {
    location: loc,
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener: addListener,
    removeEventListener: removeListener,
    scrollTo: noop,
    dispatchEvent(event: Event) {
      for (const listener of [...(listeners.get(event.type) ?? [])]) listener(event);
      return true;
    },
  };
  (globalThis as Record<string, unknown>).document = {
    activeElement: null,
    documentElement: { setAttribute() {} },
    querySelector: () => null,
    getElementById: () => null,
    addEventListener: addListener,
    removeEventListener: removeListener,
  };
  t.after(() => {
    if (origWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = origWindow;
    if (origDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = origDocument;
    if (origLocation === undefined) delete (globalThis as Record<string, unknown>).location;
    else (globalThis as Record<string, unknown>).location = origLocation;
    setSession({ user: null, csrf_token: '', setup_required: false, view_as: null });
  });
}

function mockFetch(
  t: TestContext,
  handler: (req: {
    url: string;
    method: string;
    body?: unknown;
    headers: Headers;
  }) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>,
) {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown; headers: Headers }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const entry = { url, method, body, headers };
    calls.push(entry);
    const reply = await handler(entry);
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  return calls;
}

const adminUser: User = { id: 1, name: 'Alex Manager', username: 'alex', role: 'admin' };
const bdaUser: User = { id: 2, name: 'Bea BDA', username: 'bea', role: 'researcher' };
const salesUser: User = { id: 3, name: 'Sam Sales', username: 'sam', role: 'sales' };
const bdaViewAs: ViewAsTarget = { id: 2, name: 'Bea BDA', role: 'researcher', project_ids: [1] };
const salesViewAs: ViewAsTarget = { id: 3, name: 'Sam Sales', role: 'sales', project_ids: [1] };
const sampleProjects: Project[] = [];

function viewAsValue(overrides: Partial<ViewAsContextValue> = {}): ViewAsContextValue {
  const realUser = overrides.realUser ?? adminUser;
  const viewAs = overrides.viewAs ?? null;
  const effectiveUser =
    overrides.effectiveUser ??
    (viewAs ? { id: viewAs.id, username: '', name: viewAs.name, role: viewAs.role } : realUser);
  return {
    realUser,
    viewAs,
    readOnly: overrides.readOnly ?? Boolean(viewAs),
    effectiveUser,
    readOnlyTip: overrides.readOnlyTip ?? VIEW_AS_READ_ONLY_TIP,
    people: overrides.people ?? [],
    switching: false,
    startViewAs: async () => {},
    endViewAs: async () => {},
  };
}

/** Extracts the real GuideBookSettings component mounted by Settings for a Manager. */
function extractGuideBookSettings(t: TestContext): RealReact.ComponentType<{ notify: (m: string) => void }> {
  installBrowserStubs(t);
  let captured: RealReact.ComponentType<{ notify: (m: string) => void }> | undefined;
  const mounted = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue({ realUser: adminUser, viewAs: null, readOnly: false }) },
        h(
          GuideContext.Provider,
          { value: { mode: 'off', setEnabled: noop } },
          h(Settings, {
            user: adminUser,
            query: 'section=guide-book',
            projects: sampleProjects,
            notify: noop,
            onCreateProject: noop,
          }),
        ),
      ),
    {
      stopAt: (fn) => {
        if (fn === Settings) return false;
        if (fn.name === 'GuideBookSettings') {
          captured = fn as RealReact.ComponentType<{ notify: (m: string) => void }>;
        }
        return true;
      },
    },
  );
  mounted.unmount();
  assert.ok(captured, 'Settings must mount GuideBookSettings for a Manager');
  return captured;
}

test('1. Settings shows GuideBookSettings only to Managers and hides it from BDA, Sales, and View as', (t) => {
  installBrowserStubs(t);
  const renderSettings = (user: User, viewAsCtx: ViewAsContextValue, mode: GuideMode = 'off') =>
    renderToStaticMarkup(
      h(
        ViewAsContext.Provider,
        { value: viewAsCtx },
        h(
          GuideContext.Provider,
          { value: { mode, setEnabled: noop } },
          h(Settings, {
            user,
            query: 'section=guide-book',
            projects: sampleProjects,
            notify: noop,
            onCreateProject: noop,
          }),
        ),
      ),
    );

  // Manager in their own view sees the Team guide book card.
  const managerHtml = renderSettings(adminUser, viewAsValue({ realUser: adminUser }));
  assert.match(managerHtml, /id="guide-book-heading"/);
  assert.match(managerHtml, /Team guide book/);
  assert.match(managerHtml, /data-page-help="settings:guide-book"/);
  assert.doesNotMatch(managerHtml, /All guides stay available on the sandbox/);

  // On the sandbox, Manager also sees the sandbox note inside GuideBookSettings.
  const sandboxManagerHtml = renderSettings(
    adminUser,
    viewAsValue({ realUser: adminUser }),
    'sandbox',
  );
  assert.match(
    sandboxManagerHtml,
    /All guides stay available on the sandbox even when this switch is off\./,
  );

  // BDA and Sales never see the GuideBookSettings card.
  for (const member of [bdaUser, salesUser]) {
    const html = renderSettings(member, viewAsValue({ realUser: member }), 'reader');
    assert.doesNotMatch(html, /guide-book-heading|Team guide book|settings:guide-book/);
  }

  // Manager in View as (BDA or Sales): App passes user={effectiveUser}, hiding the card.
  for (const target of [bdaViewAs, salesViewAs]) {
    const ctx = viewAsValue({ realUser: adminUser, viewAs: target, readOnly: true });
    const html = renderSettings(ctx.effectiveUser, ctx, 'reader');
    assert.doesNotMatch(html, /guide-book-heading|Team guide book|settings:guide-book/);
  }

  // Verify App.tsx wires Settings with user={effectiveUser} so View as cannot pass the admin role.
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.tsx'), 'utf8');
  assert.match(
    appSource,
    /<Settings[\s\S]*?user=\{effectiveUser\}/,
    'App.tsx must pass effectiveUser to Settings so View as hides admin cards',
  );
});

test('Account menu skips the initial focus tip but supports keyboard and pointer tips', (t) => {
  installBrowserStubs(t);
  const mounted = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() },
      h(AccountMenu, { user: adminUser, active: false, onSettings: noop, onLogout: noop })),
  );
  t.after(mounted.unmount);
  const first = () => findAll(mounted.getTree(), (n) => n.props.role === 'menuitem')[0];
  const tip = () => findAll(mounted.getTree(), (n) => n.props.role === 'tooltip').map(textContent);
  let visible = true;
  let focused = false;
  const target = {
    dataset: {},
    matches: (selector: string) => visible && selector === ':focus-visible',
    focus() {
      focused = true;
      (first().props.onFocus as Function)({ currentTarget: target });
    },
  };
  const root = findAll(mounted.getTree(), (n) => n.props.className === 'account-menu')[0];
  (root.props.ref as { current: unknown }).current = { querySelectorAll: () => [target] };
  const trigger = findAll([root], (n) => n.props['aria-haspopup'] === 'menu')[0];
  (trigger.props.onClick as Function)();
  assert.ok(focused);
  assert.deepEqual(tip(), []);
  visible = false;
  target.focus();
  assert.deepEqual(tip(), []);
  visible = true;
  target.focus();
  assert.deepEqual(tip(), ['Return to your own workspace view.']);
  (first().props.onPointerLeave as Function)({ pointerType: 'mouse' });
  assert.deepEqual(tip(), []);
  (first().props.onPointerEnter as Function)({ pointerType: 'mouse' });
  assert.equal(tip().length, 1);
  window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.deepEqual(tip(), []);
  assert.equal(first(), undefined);
});

test('current Qualified check offers the existing decision only to a Manager or assigned BDA', async (t) => {
  installBrowserStubs(t);
  const calls = mockFetch(t, () => ({ status: 200, body: { stage: 'QUALIFIED' } }));
  const lead = {
    name: 'Acme', stage: 'ASSIGNED', assigned_to: bdaUser.id, contact_locked: true,
    latest_run_id: 4, runs: [{ id: 4, result: { decision: 'QUALIFIED', score: 85 } }],
  } as Lead;
  let updated: Lead | undefined;
  const props = {
    lead, user: bdaUser, base: '/projects/1/leads/2', readOnly: false, notify: noop,
    onQualified: (value: Lead) => { updated = value; },
  };
  const render = (patch: Partial<Lead>, user = bdaUser, readOnly = false) =>
    renderToStaticMarkup(h(ContactUnlock, { ...props, lead: { ...lead, ...patch }, user, readOnly }));
  assert.match(render({}, bdaUser), /Check says Qualified. Mark qualified to unlock contacts./);
  assert.match(render({ stage: 'NEW', assigned_to: null }, adminUser), /company.decision_qualify/);
  assert.match(render({ contact_locked: false }, adminUser), /<button/, 'a Manager sees the contacts and still decides');
  for (const html of [render({}, salesUser), render({ assigned_to: 3 }), render({ stage: 'NEW' }), render({}, adminUser, true)]) {
    assert.doesNotMatch(html, /<button/);
  }
  for (const patch of [{ stale: true }, { latest_run_id: 5 }, { stage: 'QUALIFIED' as const }]) {
    assert.equal(render(patch), '');
  }
  const mounted = mountTree(() => h(ContactUnlock, props));
  t.after(mounted.unmount);
  const button = findAll(mounted.getTree(), (n) => n.tag === 'button' && textContent(n) === 'Mark qualified')[0];
  await (button.props.onClick as Function)();
  assert.equal(calls[0].url, '/api/projects/1/leads/2/check-decision');
  assert.deepEqual(calls[0].body, { decision: 'QUALIFIED', from_stage: 'ASSIGNED', run_id: 4, reason_text: '' });
  assert.equal(updated?.stage, 'QUALIFIED');
});

test('composer explains disabled sends, fills To from unlocked contacts and distinguishes scheduling', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const saved = { to: '', subject: 'Hello', html: '<p>Hi</p>', preview_text: '' };
  let mailbox = true;
  mockFetch(t, ({ url, method }) => {
    if (url.endsWith('/contacts')) return { status: 200, body: [
      { id: 1, name: 'Alex', email: 'alex@example.com' },
      { id: 2, name: 'No address', email: '' },
      { id: 3, name: 'Hidden', email: 'hidden@example.com', locked: true },
    ] };
    if (url.endsWith('/email/preview')) return { status: 200, body: { html: saved.html, reviewed: 'current' } };
    if (method === 'PUT') return { status: 200, body: { revision: 2, ai_unapproved: true } };
    if (url.endsWith('/email/draft')) return { status: 200, body: {
      saved: { revision: 1, document: saved }, files: [], campaigns: [], ai_unapproved: true,
      mailbox: mailbox ? { from_email: 'sender@example.com', brand_name: 'Acme' } : null,
      mailbox_brand: 'Acme', mailbox_error: 'There is no mailbox for Acme yet.',
    } };
    return { status: 200, body: {} };
  });
  const mount = () => mountTree(() => h(ViewAsContext.Provider, { value: viewAsValue() },
    h(EmailComposer, {
      lead: { id: 2, stage: 'QUALIFIED', contact_email: '' } as Lead,
      base: '/projects/1/leads/2', onSent: noop, onCampaign: noop,
    })), { stopAt: (fn) => ['RichEmailEditor', 'CompanyImage'].includes(fn.name) });
  let mounted = mount();
  t.after(() => mounted.unmount());
  await flushAsync();
  const nodes = (tag: string) => findAll(mounted.getTree(), (n) => n.tag === tag);
  const button = (name: string) => nodes('button').find((n) => textContent(n) === name)!;
  const reason = () =>
    findAll(
      mounted.getTree(),
      (n) => String(n.props.className || '').includes('inline-notice') && n.props.role === 'status',
    )[0];
  assert.equal(button('Send email').props.disabled, true);
  assert.match(textContent(reason()!), /recipient email/);
  const picker = nodes('select').find((n) => textContent(n).includes('Choose a contact'))!;
  assert.equal(textContent(picker), 'Choose a contact Alex · alex@example.com');
  (picker.props.onChange as Function)({ target: { value: '1' } });
  assert.equal(nodes('input').find((n) => n.props.type === 'email')?.props.value, 'alex@example.com');
  assert.doesNotMatch(textContent(mounted.getTree()), /Choose a contact/);
  t.mock.timers.tick(450);
  await flushAsync();
  assert.equal(button('Send email').props.disabled, false);
  assert.equal(button('Send later').props.disabled, true);
  assert.match(textContent(reason()!), /approve this AI draft/);
  mounted.unmount();
  mailbox = false;
  saved.to = 'alex@example.com';
  mounted = mount();
  await flushAsync();
  assert.equal(button('Send email').props.disabled, true);
  assert.match(textContent(reason()!), /Manager.*mailbox for Acme/);
});

test('a new email with no default recipient leaves To empty and says why', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mockFetch(t, ({ url }) => {
    if (url.endsWith('/contacts')) return { status: 200, body: [] };
    if (url.endsWith('/email/preview')) return { status: 200, body: { html: '<p>Hi</p>' } };
    if (url.endsWith('/email/draft')) return { status: 200, body: {
      to: '', to_note: 'No recipient was chosen: unconfirmed.', subject: 'Hello', body: 'Hi',
      saved: { revision: 0, document: null }, files: [], campaigns: [], bounces: [], next_addresses: [],
      suggested: { funnel_id: null, reason: '' },
      mailbox: { from_email: 'sender@example.com', brand_name: 'Acme' },
    } };
    return { status: 200, body: { templates: [], merge_fields: [] } };
  });
  const mounted = mountTree(() => h(ViewAsContext.Provider, { value: viewAsValue() },
    h(EmailComposer, {
      lead: { id: 2, stage: 'QUALIFIED', contact_email: 'clerk@pumps.example' } as Lead,
      base: '/projects/1/leads/2', onSent: noop, onCampaign: noop,
    })), { stopAt: (fn) => ['RichEmailEditor', 'CompanyImage'].includes(fn.name) });
  t.after(() => mounted.unmount());
  await flushAsync();
  assert.match(textContent(mounted.getTree()), /No recipient was chosen: unconfirmed\./);
  assert.doesNotMatch(textContent(mounted.getTree()), /clerk@/);
  for (const input of findAll(mounted.getTree(), (n) => n.tag === 'input' && n.props.type === 'email'))
    assert.equal(input.props.value, '');
});

test('choosing another address after a bounce fills in To and sends nothing', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  const saved = { to: 'gone@pumps.example', subject: 'Hello', html: '<p>Hi</p>', preview_text: '' };
  const option = (email: string, contact_id: number | null) => ({
    email, contact_id, name: email.split('@')[0], source_label: 'Typed by a person',
  });
  mockFetch(t, ({ url, method }) => {
    calls.push(method + ' ' + url);
    if (url.endsWith('/contacts')) return { status: 200, body: [
      { id: 7, name: 'Buyer', email: 'buyer@pumps.example' },
    ] };
    if (url.endsWith('/email/preview')) return { status: 200, body: { html: saved.html, reviewed: 'current' } };
    if (method === 'PUT') return { status: 200, body: { revision: 2 } };
    if (url.endsWith('/email/draft')) return { status: 200, body: {
      saved: { revision: 1, document: saved }, files: [], campaigns: [],
      mailbox: { from_email: 'sender@example.com', brand_name: 'Acme' },
      bounced: null,
      bounces: [{ recipient: 'gone@pumps.example', source: 'SMTP', created_at: '2026-12-23T10:00:00Z' }],
      next_addresses: [option('buyer@pumps.example', 7), option('info@pumps.example', null)],
    } };
    return { status: 200, body: {} };
  });
  const mounted = mountTree(() => h(ViewAsContext.Provider, { value: viewAsValue() },
    h(EmailComposer, {
      lead: { id: 2, stage: 'QUALIFIED', contact_email: 'gone@pumps.example' } as Lead,
      base: '/projects/1/leads/2', onSent: noop, onCampaign: noop,
    })), { stopAt: (fn) => ['RichEmailEditor', 'CompanyImage'].includes(fn.name) });
  t.after(() => mounted.unmount());
  await flushAsync();
  const nodes = (tag: string) => findAll(mounted.getTree(), (n) => n.tag === tag);
  const to = () => nodes('input').find((n) => n.props.type === 'email')?.props.value;
  const use = (email: string) =>
    nodes('button').find((n) => n.props['aria-label'] === 'Use this address: ' + email)!;
  assert.match(textContent(mounted.getTree()), /gone@pumps\.example bounced/);
  (use('info@pumps.example').props.onClick as Function)();
  assert.equal(to(), 'info@pumps.example');
  assert.doesNotMatch(textContent(mounted.getTree()), /bounced on/);

  // Typing the bounced address again brings the choice back; a contact is selected as a person.
  (nodes('input').find((n) => n.props.type === 'email')!.props.onChange as Function)({
    target: { value: 'gone@pumps.example' },
  });
  (use('buyer@pumps.example').props.onClick as Function)();
  assert.equal(to(), 'buyer@pumps.example');
  assert.match(textContent(mounted.getTree()), /1 ?\/3/);
  t.mock.timers.tick(1000);
  await flushAsync();
  assert.ok(!calls.some((call) => /POST .*\/(email|email\/schedule|enrollments)$/.test(call)), calls.join());
});

test('2. AccountMenu renders Testing guides on sandbox, Guide book in reader mode, and no guide link when off', (t) => {
  installBrowserStubs(t);

  for (const variant of ['header', 'sidebar'] as const) {
    for (const [mode, expectedLabel] of [
      ['off', null],
      ['reader', 'Guide book'],
      ['sandbox', 'Testing guides'],
    ] as const) {
      const mounted = mountTree(() =>
        h(
          ViewAsContext.Provider,
          { value: viewAsValue({ realUser: adminUser }) },
          h(
            GuideContext.Provider,
            { value: { mode, setEnabled: noop } },
            h(AccountMenu, {
              user: adminUser,
              active: false,
              variant,
              onSettings: noop,
              onLogout: noop,
            }),
          ),
        ),
      );
      try {
        // Closed initially: menu is not rendered.
        assert.equal(findAll(mounted.getTree(), (n) => n.props.role === 'menu').length, 0);

        // Click trigger button to open the menu.
        const trigger = findAll(
          mounted.getTree(),
          (n) => n.tag === 'button' && n.props['aria-haspopup'] === 'menu',
        )[0];
        assert.ok(trigger, `${variant}/${mode}: missing account menu trigger`);
        (trigger.props.onClick as () => void)();

        const menu = findAll(mounted.getTree(), (n) => n.props.role === 'menu')[0];
        assert.ok(menu, `${variant}/${mode}: menu should open after clicking trigger`);

        const guideLinks = findAll([menu], (n) => n.tag === 'a' && n.props.href === '/api/guides');
        const menuText = textContent(menu);

        if (expectedLabel === null) {
          assert.equal(guideLinks.length, 0, `${variant}/off: must not render /api/guides link`);
          assert.doesNotMatch(menuText, /Guide book|Testing guides/);
        } else {
          assert.equal(guideLinks.length, 1, `${variant}/${mode}: expected one /api/guides link`);
          const link = guideLinks[0];
          assert.equal(link.props.role, 'menuitem');
          assert.equal(link.props.target, '_blank');
          assert.equal(link.props.rel, 'noopener noreferrer');
          assert.equal(link.props['data-readonly-allow'], '1');
          assert.equal(textContent(link), expectedLabel);
          const forbidden = mode === 'sandbox' ? 'Guide book' : 'Testing guides';
          assert.ok(!menuText.includes(forbidden), `${variant}/${mode}: unexpected "${forbidden}"`);

          // Clicking the guide link closes the menu.
          (link.props.onClick as () => void)();
          assert.equal(findAll(mounted.getTree(), (n) => n.props.role === 'menu').length, 0);
        }
      } finally {
        mounted.unmount();
      }
    }
  }

  // View as preserves AccountMenu guide links with data-readonly-allow="1".
  const viewAsMounted = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue({ realUser: adminUser, viewAs: salesViewAs, readOnly: true }) },
      h(
        GuideContext.Provider,
        { value: { mode: 'reader', setEnabled: noop } },
        h(AccountMenu, {
          user: salesUser,
          active: false,
          onSettings: noop,
          onLogout: noop,
        }),
      ),
    ),
  );
  try {
    const trigger = findAll(
      viewAsMounted.getTree(),
      (n) => n.tag === 'button' && n.props['aria-haspopup'] === 'menu',
    )[0];
    (trigger.props.onClick as () => void)();
    const link = findAll(viewAsMounted.getTree(), (n) => n.tag === 'a' && n.props.href === '/api/guides')[0];
    assert.ok(link, 'View as in reader mode must still show Guide book link');
    assert.equal(textContent(link), 'Guide book');
    assert.equal(link.props['data-readonly-allow'], '1');
  } finally {
    viewAsMounted.unmount();
  }
});

test('3. PageHelp shows the Team Guide Book link in reader and sandbox modes (including View as) and hides it when off', () => {
  for (const mode of ['off', 'reader', 'sandbox'] as const) {
    const html = renderToStaticMarkup(
      h(
        ViewAsContext.Provider,
        { value: viewAsValue({ realUser: adminUser, viewAs: salesViewAs, readOnly: true }) },
        h(
          GuideContext.Provider,
          { value: { mode, setEnabled: noop } },
          h(PageHelp, { id: 'settings:guide-book', defaultOpen: true }),
        ),
      ),
    );
    if (mode === 'off') {
      assert.doesNotMatch(html, /Team Guide Book|\/api\/guides|ui-page-help-guide/);
    } else {
      assert.match(html, /class="ui-page-help-guide"/);
      assert.ok(
        html.includes('href="/api/guides/book#8-admin-settings-integrations-and-one-time-upgrade-step"'),
      );
      assert.match(html, /target="_blank" rel="noopener noreferrer"/);
      assert.match(html, /data-readonly-allow="1"/);
      assert.match(html, /Team Guide Book: Core workspace settings/);
    }
  }
});

test('4. sandbox guard in Root.setEnabled prevents GuideBookSettings load/toggle from hiding Testing guides or PageHelp links', async (t) => {
  const GuideBookSettings = extractGuideBookSettings(t);
  installBrowserStubs(t);

  let serverEnabled = false;
  const notifications: string[] = [];
  const calls = mockFetch(t, ({ url, method, body }) => {
    if (url === '/api/auth/me' && method === 'GET') {
      return {
        status: 200,
        body: {
          user: adminUser,
          guide_mode: 'sandbox',
          csrf_token: 'sandbox-csrf',
          setup_required: false,
          view_as: null,
        },
      };
    }
    if (url === '/api/settings/guide-book' && method === 'GET') {
      return { status: 200, body: { enabled: serverEnabled } };
    }
    if (url === '/api/settings/guide-book' && method === 'PUT') {
      serverEnabled = Boolean((body as { enabled: boolean }).enabled);
      return { status: 200, body: { enabled: serverEnabled } };
    }
    return { status: 404, body: { error: 'Not found' } };
  });

  let latestMode: GuideMode | null = null;
  function ModeProbe() {
    latestMode = useGuides().mode;
    return null;
  }

  bridge.renderApp = () =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue({ realUser: adminUser }) },
      h(
        RealReact.Fragment,
        null,
        h(ModeProbe),
        h(GuideBookSettings, { notify: (msg) => notifications.push(msg) }),
        h(AccountMenu, { user: adminUser, active: false, onSettings: noop, onLogout: noop }),
        h(PageHelp, { id: 'today', defaultOpen: true }),
      ),
    );

  const mounted = mountTree(() => h(MainRoot));
  t.after(() => {
    mounted.unmount();
    bridge.renderApp = () => null;
  });

  await flushAsync();

  // Initial load fetched /api/auth/me (guide_mode: 'sandbox') and /api/settings/guide-book ({ enabled: false }),
  // which called setEnabled(false). Root.setEnabled MUST keep mode === 'sandbox'.
  assert.ok(calls.some((c) => c.url === '/api/auth/me' && c.method === 'GET'));
  assert.ok(calls.some((c) => c.url === '/api/settings/guide-book' && c.method === 'GET'));
  assert.equal(latestMode, 'sandbox', 'Loading GuideBookSettings ({ enabled: false }) must not clear sandbox mode');

  const getSwitch = () =>
    findAll(mounted.getTree(), (n) => n.tag === 'input' && n.props.role === 'switch')[0];
  const openMenuAndGetGuideLink = () => {
    if (findAll(mounted.getTree(), (n) => n.props.role === 'menu').length === 0) {
      const trigger = findAll(
        mounted.getTree(),
        (n) => n.tag === 'button' && n.props['aria-haspopup'] === 'menu',
      )[0];
      assert.ok(trigger);
      (trigger.props.onClick as () => void)();
    }
    return findAll(mounted.getTree(), (n) => n.tag === 'a' && n.props.href === '/api/guides')[0];
  };

  assert.equal(getSwitch()?.props.checked, false);
  assert.match(
    textContent(mounted.getTree()),
    /All guides stay available on the sandbox even when this switch is off\./,
  );

  // AccountMenu STILL shows "Testing guides" and PageHelp STILL shows the guide book link.
  const sandboxLink = openMenuAndGetGuideLink();
  assert.ok(sandboxLink, 'AccountMenu must keep Testing guides visible on sandbox after card loads');
  assert.equal(textContent(sandboxLink), 'Testing guides');
  assert.ok(
    findAll(mounted.getTree(), (n) => n.tag === 'a' && n.props.className === 'ui-page-help-guide')
      .length === 1,
    'PageHelp must keep guide book link visible on sandbox',
  );

  // Switching the setting on then back off on the sandbox still preserves mode === 'sandbox' and "Testing guides".
  (getSwitch().props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: true },
  });
  await flushAsync();
  assert.equal(getSwitch()?.props.checked, true);
  assert.equal(latestMode, 'sandbox');
  assert.equal(textContent(openMenuAndGetGuideLink()), 'Testing guides');

  (getSwitch().props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: false },
  });
  await flushAsync();
  assert.equal(getSwitch()?.props.checked, false);
  assert.equal(latestMode, 'sandbox');
  assert.equal(textContent(openMenuAndGetGuideLink()), 'Testing guides');
  assert.deepEqual(notifications, [
    'Team guide book setting saved.',
    'Team guide book setting saved.',
  ]);
});

test('5. non-sandbox toggle in GuideBookSettings updates Root GuideContext, AccountMenu, and PageHelp live, and handles readOnly/errors', async (t) => {
  const GuideBookSettings = extractGuideBookSettings(t);
  installBrowserStubs(t);

  let serverEnabled = false;
  let failNextPut = false;
  const notifications: string[] = [];
  const calls = mockFetch(t, ({ url, method, body }) => {
    if (url === '/api/auth/me' && method === 'GET') {
      return {
        status: 200,
        body: {
          user: adminUser,
          guide_mode: 'off',
          csrf_token: 'prod-csrf',
          setup_required: false,
          view_as: null,
        },
      };
    }
    if (url === '/api/settings/guide-book' && method === 'GET') {
      return { status: 200, body: { enabled: serverEnabled } };
    }
    if (url === '/api/settings/guide-book' && method === 'PUT') {
      if (failNextPut) {
        failNextPut = false;
        return { status: 500, body: { error: 'Could not save guide book setting.' } };
      }
      serverEnabled = Boolean((body as { enabled: boolean }).enabled);
      return { status: 200, body: { enabled: serverEnabled } };
    }
    return { status: 404, body: { error: 'Not found' } };
  });

  let latestMode: GuideMode | null = null;
  function ModeProbe() {
    latestMode = useGuides().mode;
    return null;
  }

  bridge.renderApp = () =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue({ realUser: adminUser }) },
      h(
        RealReact.Fragment,
        null,
        h(ModeProbe),
        h(GuideBookSettings, { notify: (msg) => notifications.push(msg) }),
        h(AccountMenu, { user: adminUser, active: false, onSettings: noop, onLogout: noop }),
        h(PageHelp, { id: 'today', defaultOpen: true }),
      ),
    );

  const mounted = mountTree(() => h(MainRoot));
  t.after(() => {
    mounted.unmount();
    bridge.renderApp = () => null;
  });

  await flushAsync();

  const getSwitch = () =>
    findAll(mounted.getTree(), (n) => n.tag === 'input' && n.props.role === 'switch')[0];
  const openMenu = () => {
    if (findAll(mounted.getTree(), (n) => n.props.role === 'menu').length === 0) {
      const trigger = findAll(
        mounted.getTree(),
        (n) => n.tag === 'button' && n.props['aria-haspopup'] === 'menu',
      )[0];
      assert.ok(trigger);
      (trigger.props.onClick as () => void)();
    }
  };
  const guideMenuLinks = () =>
    findAll(mounted.getTree(), (n) => n.tag === 'a' && n.props.href === '/api/guides');
  const pageHelpGuideLinks = () =>
    findAll(mounted.getTree(), (n) => n.tag === 'a' && n.props.className === 'ui-page-help-guide');

  // Off initially: no AccountMenu item, no PageHelp guide link, no sandbox note.
  openMenu();
  assert.equal(latestMode, 'off');
  assert.equal(getSwitch()?.props.checked, false);
  assert.equal(guideMenuLinks().length, 0);
  assert.equal(pageHelpGuideLinks().length, 0);
  assert.doesNotMatch(textContent(mounted.getTree()), /All guides stay available on the sandbox/);

  // Toggle ON -> PUT /api/settings/guide-book with CSRF -> mode becomes 'reader', menu shows 'Guide book', PageHelp shows link.
  (getSwitch().props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: true },
  });
  await flushAsync();

  const putOn = calls.find((c) => c.url === '/api/settings/guide-book' && c.method === 'PUT');
  assert.ok(putOn);
  assert.deepEqual(putOn.body, { enabled: true });
  assert.equal(putOn.headers.get('X-Requested-With'), 'Innovista');
  assert.equal(putOn.headers.get('X-CSRF-Token'), 'prod-csrf');

  assert.equal(latestMode, 'reader');
  assert.equal(getSwitch()?.props.checked, true);
  assert.equal(guideMenuLinks().length, 1);
  assert.equal(textContent(guideMenuLinks()[0]), 'Guide book');
  assert.equal(pageHelpGuideLinks().length, 1);
  assert.deepEqual(notifications, ['Team guide book setting saved.']);

  // A failed PUT surfaces the error alert without flipping mode or switch state.
  failNextPut = true;
  (getSwitch().props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: false },
  });
  await flushAsync();
  assert.equal(latestMode, 'reader');
  assert.equal(getSwitch()?.props.checked, true);
  assert.match(textContent(mounted.getTree()), /Could not save guide book setting\./);

  // Toggle OFF -> mode returns to 'off', AccountMenu item and PageHelp guide link disappear immediately.
  (getSwitch().props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: false },
  });
  await flushAsync();
  assert.equal(latestMode, 'off');
  assert.equal(getSwitch()?.props.checked, false);
  assert.equal(guideMenuLinks().length, 0);
  assert.equal(pageHelpGuideLinks().length, 0);

  // Defense-in-depth: if GuideBookSettings is rendered while ViewAsContext.readOnly is true, the switch is disabled with the read-only tip.
  const roMounted = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue({ realUser: adminUser, viewAs: bdaViewAs, readOnly: true }) },
      h(
        GuideContext.Provider,
        { value: { mode: 'reader', setEnabled: noop } },
        h(GuideBookSettings, { notify: noop }),
      ),
    ),
  );
  t.after(() => roMounted.unmount());
  await flushAsync();
  const roSwitch = findAll(roMounted.getTree(), (n) => n.tag === 'input' && n.props.role === 'switch')[0];
  const roLabel = findAll(roMounted.getTree(), (n) => n.tag === 'label')[0];
  assert.ok(roSwitch);
  assert.equal(roSwitch.props.disabled, true);
  assert.equal(roLabel?.props.title, VIEW_AS_READ_ONLY_TIP);
});

test('6. window focus refreshes guide links in an existing session and preserves sandbox mode', async (t) => {
  const GuideBookSettings = extractGuideBookSettings(t);
  let user = bdaUser;
  let mode: GuideMode = 'off';
  const calls = mockFetch(t, ({ url }) => {
    if (url === '/api/auth/me') {
      return { status: 200, body: { user, guide_mode: mode, csrf_token: 'csrf', setup_required: false } };
    }
    if (url === '/api/settings/guide-book') return { status: 200, body: { enabled: false } };
    if (url.startsWith('/api/projects')) return { status: 200, body: [] };
    return { status: 404, body: {} };
  });

  function GuideProbe() {
    const { mode } = useGuides();
    return h(
      'div',
      { 'data-mode': mode },
      h(PageHelp, { id: 'today', defaultOpen: true }),
      user === adminUser && h(GuideBookSettings, { notify: noop }),
    );
  }
  // Run App's real focus listener while skipping unrelated workspace components.
  bridge.renderApp = (props) =>
    h(RealReact.Fragment, null, h(App, props as RealReact.ComponentProps<typeof App>), h(GuideProbe));
  t.after(() => { bridge.renderApp = () => null; });

  const components = new Set<Function>([MainRoot, App, GuideProbe, PageHelp, GuideBookSettings]);
  const sessionReads = () => calls.filter(({ url }) => url === '/api/auth/me').length;
  for (const [account, initial] of [[bdaUser, 'off'], [salesUser, 'sandbox'], [adminUser, 'off']] as const) {
    user = account;
    mode = initial;
    const mounted = mountTree(() => h(MainRoot), {
      stopAt: (fn) => fn.name !== 'StubApp' && !components.has(fn),
    });
    await flushAsync();
    const check = (expected: GuideMode) => {
      assert.equal(findAll(mounted.getTree(), (n) => 'data-mode' in n.props)[0]?.props['data-mode'], expected);
      const links = findAll(mounted.getTree(), (n) => n.props.className === 'ui-page-help-guide');
      assert.equal(links.length > 0, expected !== 'off');
      if (user === adminUser) {
        const toggle = findAll(mounted.getTree(), (n) => n.props.role === 'switch')[0];
        assert.equal(toggle?.props.checked, expected === 'reader');
      }
    };
    check(initial);
    for (const next of ['reader', 'off'] as const) {
      mode = next;
      const before = sessionReads();
      window.dispatchEvent(new Event('focus'));
      await flushAsync();
      assert.equal(sessionReads(), before + 1);
      check(initial === 'sandbox' ? 'sandbox' : next);
    }
    mounted.unmount();
  }
  assert.equal(calls.filter(({ url }) => url === '/api/settings/guide-book').length, 1);
});

test('7. stale focus /api/auth/me response does not override a newer GuideBookSettings save', async (t) => {
  const GuideBookSettings = extractGuideBookSettings(t);
  let serverEnabled = false;
  let failNextPut = false;
  let deferNextAuthMe = false;
  let deferredAuthMe: Array<(reply: { status: number; body: unknown }) => void> = [];

  mockFetch(t, ({ url, method, body }) => {
    if (url === '/api/auth/me' && method === 'GET') {
      if (deferNextAuthMe) {
        deferNextAuthMe = false;
        return new Promise((resolve) => {
          deferredAuthMe.push(resolve);
        });
      }
      return {
        status: 200,
        body: {
          user: adminUser,
          guide_mode: serverEnabled ? 'reader' : 'off',
          csrf_token: 'race-csrf',
          setup_required: false,
          view_as: null,
        },
      };
    }
    if (url === '/api/settings/guide-book' && method === 'GET') {
      return { status: 200, body: { enabled: serverEnabled } };
    }
    if (url === '/api/settings/guide-book' && method === 'PUT') {
      if (failNextPut) {
        failNextPut = false;
        return { status: 500, body: { error: 'Save failed.' } };
      }
      serverEnabled = Boolean((body as { enabled: boolean }).enabled);
      return { status: 200, body: { enabled: serverEnabled } };
    }
    if (url.startsWith('/api/projects')) return { status: 200, body: [] };
    return { status: 404, body: {} };
  });

  function GuideProbe() {
    const { mode } = useGuides();
    return h(
      'div',
      { 'data-mode': mode },
      h(GuideBookSettings, { notify: noop }),
      h(AccountMenu, { user: adminUser, active: false, onSettings: noop, onLogout: noop }),
      h(PageHelp, { id: 'today', defaultOpen: true }),
    );
  }

  bridge.renderApp = (props) =>
    h(
      RealReact.Fragment,
      null,
      h(App, props as RealReact.ComponentProps<typeof App>),
      h(ViewAsContext.Provider, { value: viewAsValue({ realUser: adminUser }) }, h(GuideProbe)),
    );
  t.after(() => {
    bridge.renderApp = () => null;
  });

  const components = new Set<Function>([
    MainRoot,
    App,
    GuideProbe,
    GuideBookSettings,
    AccountMenu,
    PageHelp,
  ]);
  const mounted = mountTree(() => h(MainRoot), {
    stopAt: (fn) => fn.name !== 'StubApp' && fn.name !== 'TipButton' && !components.has(fn),
  });
  t.after(() => mounted.unmount());
  await flushAsync();

  const getProbe = () => {
    const probe = findAll(mounted.getTree(), (n) => 'data-mode' in n.props)[0];
    assert.ok(probe, 'GuideProbe must render');
    return probe;
  };
  const getMode = () => getProbe().props['data-mode'];
  const getSwitch = () =>
    findAll([getProbe()], (n) => n.tag === 'input' && n.props.role === 'switch')[0];
  const openMenu = () => {
    const probe = getProbe();
    if (findAll([probe], (n) => n.props.role === 'menu').length === 0) {
      const trigger = findAll(
        [probe],
        (n) => n.tag === 'button' && n.props['aria-haspopup'] === 'menu',
      )[0];
      assert.ok(trigger);
      (trigger.props.onClick as () => void)();
    }
  };
  const assertVisibleState = (expected: 'off' | 'reader') => {
    openMenu();
    const probe = getProbe();
    assert.equal(getMode(), expected);
    assert.equal(getSwitch()?.props.checked, expected === 'reader');
    const menuLinks = findAll([probe], (n) => n.tag === 'a' && n.props.href === '/api/guides');
    const helpLinks = findAll(
      [probe],
      (n) => n.tag === 'a' && n.props.className === 'ui-page-help-guide',
    );
    assert.equal(menuLinks.length, expected === 'reader' ? 1 : 0);
    assert.equal(helpLinks.length, expected === 'reader' ? 1 : 0);
  };

  assertVisibleState('off');

  // 1. Focus starts /api/auth/me while guides are off; before it resolves, Manager enables guides.
  deferNextAuthMe = true;
  window.dispatchEvent(new Event('focus'));
  await flushAsync();
  assert.equal(deferredAuthMe.length, 1, 'focus refresh /api/auth/me should be in flight');

  (getSwitch().props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: true },
  });
  await flushAsync();
  assertVisibleState('reader');

  // Stale focus response arrives with guide_mode: 'off' — must NOT revert the saved 'reader' mode.
  const resolveStaleOff = deferredAuthMe.shift()!;
  resolveStaleOff({
    status: 200,
    body: {
      user: adminUser,
      guide_mode: 'off',
      csrf_token: 'race-csrf',
      setup_required: false,
      view_as: null,
    },
  });
  await flushAsync();
  assertVisibleState('reader');

  // 2. Reverse race: focus starts while guides are on; Manager disables guides before it arrives.
  deferNextAuthMe = true;
  window.dispatchEvent(new Event('focus'));
  await flushAsync();
  assert.equal(deferredAuthMe.length, 1);

  (getSwitch().props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: false },
  });
  await flushAsync();
  assertVisibleState('off');

  const resolveStaleOn = deferredAuthMe.shift()!;
  resolveStaleOn({
    status: 200,
    body: {
      user: adminUser,
      guide_mode: 'reader',
      csrf_token: 'race-csrf',
      setup_required: false,
      view_as: null,
    },
  });
  await flushAsync();
  assertVisibleState('off');

  // 3. A subsequent focus refresh requested AFTER the save still applies server changes.
  serverEnabled = true;
  window.dispatchEvent(new Event('focus'));
  await flushAsync();
  assertVisibleState('reader');

  // 4. A failed Settings save must NOT invalidate an in-flight focus refresh.
  deferNextAuthMe = true;
  window.dispatchEvent(new Event('focus'));
  await flushAsync();
  assert.equal(deferredAuthMe.length, 1);

  failNextPut = true;
  (getSwitch().props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: false },
  });
  await flushAsync();
  assertVisibleState('reader');

  const resolveFreshOff = deferredAuthMe.shift()!;
  resolveFreshOff({
    status: 200,
    body: {
      user: adminUser,
      guide_mode: 'off',
      csrf_token: 'race-csrf',
      setup_required: false,
      view_as: null,
    },
  });
  await flushAsync();
  assertVisibleState('off');
});
