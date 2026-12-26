import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as RealReact from 'react';
import { actionHelp } from '../shared/action-help';
import type { Lead, Project } from '../shared/types';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';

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
}

const BRIDGE_KEY = '__imtSafeSendingUiTestBridge__';
const bridge: TestBridge = {
  RealReact,
  contextDefaults: new WeakMap(),
  providerContexts: new WeakMap(),
  host: null,
};
(globalThis as Record<string, unknown>)[BRIDGE_KEY] = bridge;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDirPath = path.resolve(repoRoot, 'src').replace(/\\/g, '/').toLowerCase() + '/';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const parentPath = context.parentURL?.startsWith('file://')
      ? fileURLToPath(context.parentURL).replace(/\\/g, '/').toLowerCase()
      : '';
    if (specifier === 'react' && parentPath.startsWith(srcDirPath)) {
      return { url: 'safe-sending-test:react', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', source: '', shortCircuit: true };
    }
    if (url === 'safe-sending-test:react') {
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
    return nextLoad(url, context);
  },
});

const { ViewAsContext } = await import('../src/viewAsContext');
type ViewAsContextValue = import('../src/viewAsContext').ViewAsContextValue;
const { EmailComposer } = await import('../src/EmailComposer');
const { BulkEmailDrafts } = await import('../src/BulkEmailDrafts');
const { setSession } = await import('../src/api');
hooks.deregister();

const h = RealReact.createElement;
const noop = () => {};

function isElement(value: unknown): value is ReactElementLike {
  return Boolean(value && typeof value === 'object' && 'type' in value && 'props' in value);
}

interface ComponentInstance {
  type: unknown;
  hooks: unknown[];
  hookIndex: number;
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
      if (props.ref) {
        const fakeEl = {
          open: false,
          offsetWidth: 160,
          offsetHeight: 36,
          style: {},
          dataset: {},
          showModal() {
            this.open = true;
          },
          close() {
            this.open = false;
          },
          focus: noop,
          querySelector: () => null,
          querySelectorAll: () => [],
          scrollIntoView: noop,
          contains: () => false,
          closest: () => null,
          matches: () => false,
          getBoundingClientRect: () => ({
            top: 20,
            left: 20,
            right: 120,
            bottom: 52,
            width: 100,
            height: 32,
          }),
        };
        if (typeof props.ref === 'function') (props.ref as (el: unknown) => void)(fakeEl);
        else if (typeof props.ref === 'object') (props.ref as { current: unknown }).current = fakeEl;
      }
      return [
        {
          tag: type,
          props,
          children: resolveNode(props.children, `${pathKey}.${type}`),
        },
      ];
    }

    if (
      type &&
      typeof type === 'object' &&
      'render' in type &&
      typeof (type as { render: unknown }).render === 'function'
    ) {
      const fn = (type as { render: (p: Record<string, unknown>, r: unknown) => unknown }).render;
      return resolveNode(fn(props, props.ref ?? null), `${pathKey}.ref`);
    }

    if (typeof type === 'function') {
      if (options?.stopAt?.(type)) return [];
      activePaths.add(pathKey);
      let inst = instances.get(pathKey);
      if (!inst || inst.type !== type) {
        if (inst) cleanupInstance(inst);
        inst = { type, hooks: [], hookIndex: 0, pendingEffects: [] };
        instances.set(pathKey, inst);
      }
      inst.hookIndex = 0;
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
      const prevHost = bridge.host;
      bridge.host = runtime;
      try {
        tree = resolveNode(renderRoot(), '0');
      } finally {
        bridge.host = prevHost;
        rendering = false;
      }
      for (const [key, inst] of [...instances.entries()]) {
        if (!activePaths.has(key)) {
          cleanupInstance(inst);
          instances.delete(key);
        }
      }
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
  const origHTMLElement = globalThis.HTMLElement;
  (globalThis as Record<string, unknown>).HTMLElement = class FakeHTMLElement {};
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
  const loc = { origin: 'https://safe-sending.example.com', hash: '', pathname: '/' };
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
    documentElement: { setAttribute() {}, clientWidth: 1200 },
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
    if (origHTMLElement === undefined) delete (globalThis as Record<string, unknown>).HTMLElement;
    else (globalThis as Record<string, unknown>).HTMLElement = origHTMLElement;
    setSession({ user: null, csrf_token: '', setup_required: false, view_as: null });
  });
}

function mockFetch(
  t: TestContext,
  handler: (req: {
    url: string;
    method: string;
    body?: unknown;
  }) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>,
) {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    const reply = await handler({ url, method, body });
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

const viewAsValue = (): ViewAsContextValue => ({
  realUser: { id: 1, name: 'Alex Manager', username: 'alex', role: 'admin' },
  viewAs: null,
  readOnly: false,
  effectiveUser: { id: 1, name: 'Alex Manager', username: 'alex', role: 'admin' },
  readOnlyTip: VIEW_AS_READ_ONLY_TIP,
  people: [],
  switching: false,
  startViewAs: async () => {},
  endViewAs: async () => {},
});

test('Point 3 & 4 UI: EmailComposer shows "Cannot send yet: <reason>" notice with fix link/button, distinguishes Send vs Send later, names recipient, syncs InfoTip, removes fine-print line, and splits Must fix vs Good to know', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const saved = {
    to: 'clara@kestrelvalves.example',
    contacts: [
      { id: 11, email: 'clara@kestrelvalves.example' },
      { id: 12, email: 'lukas@kestrelvalves.example' },
    ],
    subject: 'Very long merged subject for Solstice Industrial Controls GmbH across Europe',
    html: '<p>Hello {{contact_first_name|there}}, your role is {{contact_role}}.</p>',
    preview_text: '',
  };
  let secondMissing = ['contact_role'];
  let aiUnapproved = true;

  mockFetch(t, ({ url, method }) => {
    if (url.endsWith('/contacts'))
      return {
        status: 200,
        body: [
          { id: 11, name: 'Clara Becker', role: 'Director', email: 'clara@kestrelvalves.example' },
          { id: 12, name: 'Lukas Meyer', role: '', email: 'lukas@kestrelvalves.example' },
        ],
      };
    if (url.includes('/contacts/11/campaigns') || url.includes('/contacts/12/campaigns'))
      return { status: 200, body: { contact: { id: 11, name: 'Clara', email: 'clara@kestrelvalves.example' }, campaigns: [] } };
    if (url.endsWith('/email/preview'))
      return {
        status: 200,
        body: { reviewed: 'current',
          html: '<p>Hello Clara, your role is Director.</p>',
          subject: saved.subject,
          preview_line: '',
          first_email: true,
          word_count: 7,
          missing_merge_fields: [],
          recipient_values: { contact_name: 'Clara Becker', contact_email: 'clara@kestrelvalves.example' },
          warnings: [
            'Placeholder left in the message: [industry]',
            'The subject is 76 characters (aim for 70 or fewer). You can still send.',
          ],
          guard_problems: [],
          recipient_details: 'hash-1',
          other_previews: [
            {
              html: '<p>Hello Lukas, your role is {{contact_role}}.</p>',
              subject: saved.subject,
              preview_line: '',
              first_email: true,
              word_count: 7,
              missing_merge_fields: secondMissing,
              recipient_values: { contact_name: 'Lukas Meyer', contact_email: 'lukas@kestrelvalves.example' },
              warnings: [],
              guard_problems: [],
            },
          ],
        },
      };
    if (method === 'PUT') return { status: 200, body: { revision: 2, updated_at: '2026-12-24T10:00:00Z', ai_unapproved: aiUnapproved } };
    if (url.endsWith('/email/draft'))
      return {
        status: 200,
        body: {
          saved: { revision: 1, document: saved, updated_at: '2026-12-24T10:00:00Z' },
          files: [],
          campaigns: [],
          ai_unapproved: aiUnapproved,
          mailbox: { mailbox_id: 1, from_email: 'outreach@valves.example', from_name: 'Team', brand_name: 'Kestrel' },
        },
      };
    return { status: 200, body: { templates: [], starters: [], merge_fields: [] } };
  });

  const mounted = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(EmailComposer, {
          lead: { id: 5, name: 'Kestrel Valve Works', stage: 'QUALIFIED', contact_email: 'clara@kestrelvalves.example' } as Lead,
          base: '/projects/1/leads/5',
          onSent: noop,
          onCampaign: noop,
        }),
      ),
    { stopAt: (fn) => ['RichEmailEditor', 'CompanyImage'].includes(fn.name) },
  );
  t.after(() => mounted.unmount());
  await flushAsync();
  t.mock.timers.tick(500);
  await flushAsync();

  // 1. Old small grey fine-print status line is removed
  const oldFinePrint = findAll(
    mounted.getTree(),
    (n) => n.tag === 'p' && String(n.props.className || '').includes('fine-print') && n.props.role === 'status',
  );
  assert.equal(oldFinePrint.length, 0, 'Old small grey fine-print status line must be removed');

  // 2. Notice above buttons shows "Cannot send yet: <reason>" naming the one failing recipient (Lukas / lukas@kestrelvalves.example) and offers a fix link/button
  const notices = () =>
    findAll(mounted.getTree(), (n) =>
      String(n.props.className || '').includes('inline-notice') && textContent(n).includes('Cannot send yet:'),
    );
  assert.ok(notices().length >= 1, 'Expected inline-notice with "Cannot send yet:"');
  const firstNoticeText = textContent(notices()[0]);
  assert.match(firstNoticeText, /Cannot send yet:/);
  assert.match(firstNoticeText, /Lukas Meyer|lukas@kestrelvalves\.example/);
  assert.match(firstNoticeText, /\{\{contact_role\}\}/);
  // Has a button or link inside the notice to go fix it
  const fixLinksOrButtons = findAll([notices()[0]], (n) => n.tag === 'a' || n.tag === 'button');
  assert.ok(fixLinksOrButtons.length >= 1, 'Expected a fix link or button inside the lock notice');

  // 3. Point 4: "Before you send" separates "Must fix" from "Good to know" (with "You can still send")
  const checksBoxes = findAll(mounted.getTree(), (n) =>
    String(n.props.className || '').includes('checks-box'),
  );
  assert.ok(checksBoxes.length >= 1, 'Expected Before you send checks-box');
  const checksText = textContent(checksBoxes);
  assert.match(checksText, /Must fix/);
  assert.match(checksText, /Good to know/);
  assert.match(checksText, /You can still send/);

  // 4. Now test single-recipient AI unapproved draft: Send email is unlocked (normal InfoTip), Send later is locked (InfoTip gives lock reason)
  mounted.unmount();
  secondMissing = [];
  const singleSaved = {
    to: 'clara@kestrelvalves.example',
    subject: 'Short valve note',
    html: '<p>Hello Clara, quick question about {{city}} in {{country}} and {{industry}}.</p>',
    preview_text: '',
  };
  mockFetch(t, ({ url, method }) => {
    if (url.endsWith('/contacts')) return { status: 200, body: [] };
    if (url.endsWith('/email/preview'))
      return {
        status: 200,
        body: { reviewed: 'current',
          html: '<p>Hello Clara, quick question about Munich in Germany and Valves.</p>',
          subject: singleSaved.subject,
          preview_line: '',
          first_email: true,
          word_count: 10,
          missing_merge_fields: [],
          warnings: [],
          guard_problems: [],
          recipient_details: 'hash-single',
        },
      };
    if (method === 'PUT') return { status: 200, body: { revision: 2, updated_at: '2026-12-24T10:00:00Z', ai_unapproved: true } };
    if (url.endsWith('/email/draft'))
      return {
        status: 200,
        body: {
          saved: { revision: 1, document: singleSaved, updated_at: '2026-12-24T10:00:00Z' },
          files: [],
          campaigns: [],
          ai_unapproved: true,
          mailbox: { mailbox_id: 1, from_email: 'outreach@valves.example', from_name: 'Team', brand_name: 'Kestrel' },
        },
      };
    return { status: 200, body: { templates: [], starters: [], merge_fields: [] } };
  });

  const mountedSingle = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(EmailComposer, {
          lead: { id: 5, name: 'Kestrel Valve Works', stage: 'QUALIFIED', contact_email: 'clara@kestrelvalves.example' } as Lead,
          base: '/projects/1/leads/5',
          onSent: noop,
          onCampaign: noop,
        }),
      ),
    { stopAt: (fn) => ['RichEmailEditor', 'CompanyImage'].includes(fn.name) },
  );
  t.after(() => mountedSingle.unmount());
  await flushAsync();
  t.mock.timers.tick(500);
  await flushAsync();

  const btn = (label: string) =>
    findAll(mountedSingle.getTree(), (n) => n.tag === 'button' && textContent(n) === label)[0]!;
  // Point 5: city, country and industry alone do NOT lock Send email!
  assert.equal(btn('Send email').props.disabled, false, 'city, country and industry must not force Fix and humanize');
  assert.equal(btn('Send later').props.disabled, true);

  // Open InfoTip of unlocked Send email -> gives normal actionHelp['company.email_send']
  const sendInfoBtn = findAll(
    mountedSingle.getTree(),
    (n) => n.tag === 'button' && n.props['data-action-help'] === 'company.email_send',
  )[0]!;
  (sendInfoBtn.props.onClick as Function)({ stopPropagation: noop });
  let tooltips = findAll(mountedSingle.getTree(), (n) => n.props.role === 'tooltip');
  assert.equal(textContent(tooltips[0]), actionHelp['company.email_send']);
  (sendInfoBtn.props.onClick as Function)({ stopPropagation: noop });

  // Open InfoTip of locked Send later -> gives the same lock reason as the notice!
  const laterInfoBtn = findAll(
    mountedSingle.getTree(),
    (n) => n.tag === 'button' && n.props['data-action-help'] === 'company.email_send_later',
  )[0]!;
  (laterInfoBtn.props.onClick as Function)({ stopPropagation: noop });
  tooltips = findAll(mountedSingle.getTree(), (n) => n.props.role === 'tooltip');
  assert.match(textContent(tooltips[0]), /approve this AI draft/i);
  mountedSingle.unmount();
});

test('Point 5 UI: EmailComposer names the fields requiring rewrite, and after Ignore offers "Fill the fields without AI"', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const saved = {
    to: 'clara@kestrelvalves.example',
    subject: 'Note for {{company}}',
    html: '<p>Hello {{contact_first_name|there}}, {{why_qualified}} and {{dna_stack}}.</p>',
    preview_text: '',
  };
  const checkFieldPayloads: unknown[] = [];

  mockFetch(t, ({ url, method, body }) => {
    if (url.endsWith('/contacts')) return { status: 200, body: [] };
    if (url.endsWith('/email/check-fields')) {
      checkFieldPayloads.push(body);
      const reqBody = body as { without_ai?: boolean };
      if (reqBody?.without_ai) {
        return {
          status: 200,
          body: {
            subject: 'Note for {{company}}',
            preview_text: '',
            html: '<p>Hello {{contact_first_name|there}}, Manufactures industrial valves and Uses CNC machining.</p>',
            notes: 'Filled without AI.',
            warning: '',
          },
        };
      }
      return {
        status: 200,
        body: {
          subject: 'Note for {{company}}',
          preview_text: '',
          html: '<p>Hello {{contact_first_name|there}}, we saw you manufacture industrial valves with CNC machining.</p>',
          kept: 0,
          notes: 'Mistakes fixed.',
          warning: '',
        },
      };
    }
    if (url.endsWith('/email/preview'))
      return {
        status: 200,
        body: { reviewed: 'current',
          html: '<p>Preview</p>',
          subject: 'Note for Kestrel Valve Works',
          preview_line: '',
          first_email: true,
          word_count: 12,
          missing_merge_fields: [],
          warnings: [],
          guard_problems: [],
          recipient_details: 'hash-rw',
        },
      };
    if (method === 'PUT') return { status: 200, body: { revision: 2, updated_at: '2026-12-24T10:00:00Z', ai_unapproved: false } };
    if (url.endsWith('/email/draft'))
      return {
        status: 200,
        body: {
          saved: { revision: 1, document: saved, updated_at: '2026-12-24T10:00:00Z' },
          files: [],
          campaigns: [],
          ai_unapproved: false,
          mailbox: { mailbox_id: 1, from_email: 'outreach@valves.example', from_name: 'Team', brand_name: 'Kestrel' },
        },
      };
    return { status: 200, body: { templates: [], starters: [], merge_fields: [] } };
  });

  const mounted = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(EmailComposer, {
          lead: { id: 5, name: 'Kestrel Valve Works', stage: 'QUALIFIED', contact_email: 'clara@kestrelvalves.example' } as Lead,
          base: '/projects/1/leads/5',
          onSent: noop,
          onCampaign: noop,
        }),
      ),
    { stopAt: (fn) => ['RichEmailEditor', 'CompanyImage'].includes(fn.name) },
  );
  t.after(() => mounted.unmount());
  await flushAsync();
  t.mock.timers.tick(500);
  await flushAsync();

  // Names {{why_qualified}} and {{dna_stack}}
  const fullText = textContent(mounted.getTree());
  assert.match(fullText, /\{\{why_qualified\}\}/);
  assert.match(fullText, /\{\{dna_stack\}\}/);

  // Before ignoring, "Fill the fields without AI" is not shown yet
  const findBtn = (label: string) =>
    findAll(mounted.getTree(), (n) => n.tag === 'button' && textContent(n) === label)[0];
  assert.equal(findBtn('Fill the fields without AI'), undefined);

  // Click Fix and humanize -> suggestion appears -> click Ignore -> "Fill the fields without AI" appears!
  await (findBtn('Fix and humanize')!.props.onClick as Function)();
  await flushAsync();
  assert.ok(findBtn('Ignore'), 'Expected Ignore button on AI suggestion');
  (findBtn('Ignore')!.props.onClick as Function)();

  const fillWithoutAiBtn = findBtn('Fill the fields without AI');
  assert.ok(fillWithoutAiBtn, 'Expected "Fill the fields without AI" button after ignoring rewrite');

  await (fillWithoutAiBtn!.props.onClick as Function)();
  await flushAsync();
  t.mock.timers.tick(500);
  await flushAsync();

  assert.equal((checkFieldPayloads[1] as { without_ai?: boolean })?.without_ai, true);
  assert.equal(findBtn('Send email')!.props.disabled, false);
  assert.equal(findBtn('Send later')!.props.disabled, false);
});

test('Point 3 UI: BulkEmailDrafts shows "Cannot send yet: <reason>" notice with fix action and syncs InfoTip on locked Send & next', async (t) => {
  installBrowserStubs(t);

  mockFetch(t, ({ url }) => {
    if (url.includes('/email/templates'))
      return { status: 200, body: { templates: [], merge_fields: [] } };
    if (url.endsWith('/email/draft-ai/batch'))
      return {
        status: 200,
        body: {
          mailbox: { configured: false, from_email: '', from_name: '' },
          drafts: [
            {
              lead_id: 9,
              lead_name: 'Solstice Controls GmbH',
              to: 'clara@solstice.example',
              contacts: [],
              subject: 'Valve controls note',
              html: '<p>Hello Clara, quick note in {{city}}.</p>',
              notes: '',
              draft_revision: 1,
              status: 'generated',
            },
          ],
        },
      };
    return { status: 200, body: {} };
  });

  const mounted = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(BulkEmailDrafts, {
          projectId: 1,
          leadIds: [9],
          onClose: noop,
          onSent: noop,
        }),
      ),
    { stopAt: (fn) => ['RichEmailEditor'].includes(fn.name) },
  );
  t.after(() => mounted.unmount());
  await flushAsync();

  const genBtn = findAll(
    mounted.getTree(),
    (n) => n.tag === 'button' && textContent(n).includes('Generate AI drafts'),
  )[0]!;
  await (genBtn.props.onClick as Function)();
  await flushAsync();

  const notices = findAll(
    mounted.getTree(),
    (n) => String(n.props.className || '').includes('inline-notice') && textContent(n).includes('Cannot send yet:'),
  );
  assert.equal(notices.length, 1, 'Expected Cannot send yet notice in BulkEmailDrafts');
  assert.match(textContent(notices[0]), /mailbox/i);

  const sendNextBtn = findAll(
    mounted.getTree(),
    (n) => n.tag === 'button' && textContent(n).includes('Send & next'),
  )[0]!;
  assert.equal(sendNextBtn.props.disabled, true);

  const sendInfoBtn = findAll(
    mounted.getTree(),
    (n) => n.tag === 'button' && n.props['data-action-help'] === 'company.email_send',
  )[0]!;
  (sendInfoBtn.props.onClick as Function)({ stopPropagation: noop });
  const tooltips = findAll(mounted.getTree(), (n) => n.props.role === 'tooltip');
  assert.match(textContent(tooltips[0]), /Cannot send yet:/);
  assert.match(textContent(tooltips[0]), /mailbox/i);
  mounted.unmount();
});
