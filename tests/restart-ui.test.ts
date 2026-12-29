import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as RealReact from 'react';
import type { Lead, Project, User } from '../shared/types';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import { forgetSeen, lastSeen, projectScope, rememberSeen, withoutChannels } from '../src/lastSeen';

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
  useReducer<S, A>(reducer: (s: S, a: A) => S, init: S): [S, (a: A) => void];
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

const BRIDGE_KEY = '__imtRestartUiTestBridge__';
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
      return { url: 'restart-ui-test:react', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', source: '', shortCircuit: true };
    }
    if (url === 'restart-ui-test:react') {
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
export const lazy = (load) => String(load).includes('/Settings') ? function Settings() { return null; } : R.lazy(load);
export const startTransition = R.startTransition;
export const createContext = (defaultValue) => {
  const ctx = R.createContext(defaultValue);
  B.contextDefaults.set(ctx, defaultValue);
  if (ctx.Provider && ctx.Provider !== ctx) B.providerContexts.set(ctx.Provider, ctx);
  return ctx;
};
export const useContext = (ctx) => (B.host ? B.host.useContext(ctx) : R.useContext(ctx));
export const useState = (init) => (B.host ? B.host.useState(init) : R.useState(init));
export const useReducer = (red, init) => (B.host ? B.host.useReducer(red, init) : R.useReducer(red, init));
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
  useReducer,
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
const { CompanyProfile } = await import('../src/CompanyProfile');
const { DealCard } = await import('../src/DealFields');
const { RecordActivity, RecordTasks, useRecordActivity } = await import('../src/RecordActivity');
const { default: Leads } = await import('../src/Leads');
const { MyTasks, TaskDock } = await import('../src/MyTasks');
const { default: SalesLeads } = await import('../src/SalesLeads');
const { LeadLibrary } = await import('../src/LeadLibrary');
const { default: Calls } = await import('../src/Calls');
const { default: Inbox } = await import('../src/Inbox');
const { OutboxPanel } = await import('../src/OutboxPanel');
const { TemplateLibrary } = await import('../src/TemplateLibrary');
const { default: ApprovedAnswers } = await import('../src/ApprovedAnswers');
const { default: Pipeline } = await import('../src/Pipeline');
const { default: Campaigns } = await import('../src/Campaigns');
const { InquiriesInbox } = await import('../src/InquiriesInbox');
const { Duplicates } = await import('../src/Duplicates');
const { AnalysisIndicator } = await import('../src/AnalysisIndicator');
const { useCheckProgress } = await import('../src/CheckProgress');
const { IntroVideos } = await import('../src/IntroVideos');
const { Notifications } = await import('../src/Notifications');
const { AiServiceLog } = await import('../src/AiServiceLog');
const { default: Funnels } = await import('../src/Funnels');
const { default: Mailbox } = await import('../src/Mailbox');
const { default: Training } = await import('../src/Training');
const { DailyShare } = await import('../src/DailyShare');
const { default: Signals } = await import('../src/Signals');
const { CompanyWhatChanged } = await import('../src/CompanyWhatChanged');
const { TodayWhatChanged } = await import('../src/TodayWhatChanged');
const { CompanyActivity } = await import('../src/CompanyActivity');
const { AssignRules } = await import('../src/AssignRules');
const { IncomingReplies } = await import('../src/IncomingReplies');
const { MailboxesSettings } = await import('../src/MailboxesSettings');
const { SuggestedRules } = await import('../src/SuggestedRules');
const { WebsiteForms } = await import('../src/WebsiteForms');
const { default: ResearchLog } = await import('../src/ResearchLog');
const { DnaQuestionsSettings } = await import('../src/DnaQuestionsSettings');
const { default: Today } = await import('../src/Today');
const { AuditLog } = await import('../src/AuditLog');
const { AssistantQuality } = await import('../src/AssistantQuality');
const { default: App } = await import('../src/App');
const { ProjectScorecard, ScorecardTodayLine } = await import('../src/Scorecard');
const { CheckCompany } = await import('../src/CheckCompany');
const { YourData } = await import('../src/YourData');
const { EmailReports } = await import('../src/EmailReports');
const { CompanyDna } = await import('../src/CompanyDna');
const { CompanyVideo } = await import('../src/CompanyVideo');
const { DeleteProjectDialog } = await import('../src/DeleteProject');
const { CheckOutcomes } = await import('../src/CheckOutcomes');
const { IntakePanel } = await import('../src/IntakePanel');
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
  options?: {
    stopAt?: (fn: Function) => boolean;
    onMount?: (fn: Function, props: Record<string, unknown>) => void;
    onProps?: (fn: Function, props: Record<string, unknown>) => void;
    onUnmount?: (fn: Function) => void;
  },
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
    useReducer<S, A>(reducer: (s: S, a: A) => S, init: S) {
      const inst = currentInstance!;
      const idx = inst.hookIndex++;
      if (!(idx in inst.hooks)) {
        const dispatch = (action: A) => {
          const prev = (inst.hooks[idx] as [S, typeof dispatch])[0];
          const next = reducer(prev, action);
          if (!Object.is(prev, next)) {
            (inst.hooks[idx] as [S, typeof dispatch])[0] = next;
            scheduleRender();
          }
        };
        inst.hooks[idx] = [init, dispatch];
      }
      return inst.hooks[idx] as [S, (a: A) => void];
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
    if (typeof inst.type === 'function') options?.onUnmount?.(inst.type);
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
    if (
      type === RealReact.Fragment ||
      type === RealReact.StrictMode ||
      type === RealReact.Suspense
    ) {
      return resolveNode(props.children, `${pathKey}.f`);
    }

    const providedContext =
      type && typeof type === 'object'
        ? bridge.providerContexts.get(type) ??
          (bridge.contextDefaults.has(type) ? type : undefined)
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
      if (options?.stopAt?.(type)) {
        const prev = instances.get(pathKey);
        if (!prev || prev.type !== type) {
          if (prev) cleanupInstance(prev);
          instances.set(pathKey, { type, hooks: [], hookIndex: 0, pendingEffects: [] });
          options?.onMount?.(type, props);
        }
        options?.onProps?.(type, props);
        activePaths.add(pathKey);
        return [];
      }
      activePaths.add(pathKey);
      let inst = instances.get(pathKey);
      if (!inst || inst.type !== type) {
        if (inst) cleanupInstance(inst);
        inst = { type, hooks: [], hookIndex: 0, pendingEffects: [] };
        instances.set(pathKey, inst);
        options?.onMount?.(type, props);
      }
      options?.onProps?.(type, props);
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
      const toRun: Array<{
        inst: ComponentInstance;
        item: ComponentInstance['pendingEffects'][number];
      }> = [];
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
      if (!mounted) return;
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

const flush = async () => {
  for (let i = 0; i < 6; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

function installBrowserStubs(t: TestContext, initialHash = '') {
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
  const loc = {
    origin: 'https://restart-ui.example.com',
    hash: initialHash,
    pathname: '/',
    replace(next: string) {
      this.hash = next;
    },
  };
  (globalThis as Record<string, unknown>).location = loc;
  (globalThis as Record<string, unknown>).window = {
    location: loc,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    matchMedia: () => ({ matches: true, addEventListener: noop, removeEventListener: noop }),
    addEventListener: addListener,
    removeEventListener: removeListener,
    scrollTo: noop,
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
    setInterval: (...args: Parameters<typeof setInterval>) => globalThis.setInterval(...args),
    clearInterval: (...args: Parameters<typeof clearInterval>) => globalThis.clearInterval(...args),
    dispatchEvent(event: Event) {
      for (const listener of [...(listeners.get(event.type) ?? [])]) listener(event);
      return true;
    },
  };
  (globalThis as Record<string, unknown>).document = {
    title: '',
    hidden: false,
    visibilityState: 'visible',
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
  });
}

const sampleUser: User = { id: 1, name: 'Test Manager', username: 'manager', role: 'admin' };
const sampleProject: Project = {
  id: 1,
  name: 'Fictional Turbines',
  description: '',
  website: 'https://fictional-turbines.example',
  active_version: 1,
  revision: 1,
  trained_revision: 1,
  rubric: {
    summary: '',
    criteria: [],
    exclusions: [],
    questions: [],
    required_criteria: [],
    categories: [],
  },
  lead_count: 0,
  source_count: 0,
  preserved_lead_count: 0,
  preserved_contact_count: 0,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
} as unknown as Project;
const sampleLead: Lead = {
  id: 7,
  project_id: 1,
  name: 'Northwind Forgings Ltd',
  website: 'https://northwind-forgings.example',
  country: 'Germany',
  city: 'Bremen',
  industry: 'Industrial equipment',
  employee_count: '50-100',
  contact_name: '',
  contact_role: '',
  contact_email: '',
  contact_phone: '',
  notes: '',
  status: 'QUALIFIED',
  stage: 'QUALIFIED',
  score: 82,
  revision: 1,
  qualified_revision: 1,
  training_version: 1,
  latest_run_id: 1,
  assigned_to: 1,
  outreach_status: 'NOT_CONTACTED',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
} as unknown as Lead;

const viewAsValue = (): ViewAsContextValue => ({
  realUser: sampleUser,
  viewAs: null,
  readOnly: false,
  effectiveUser: sampleUser,
  readOnlyTip: VIEW_AS_READ_ONLY_TIP,
  people: [],
  switching: false,
  startViewAs: async () => {},
  endViewAs: async () => {},
});

test('CompanyProfile Contacts, Deals and Tasks show Could not load with Try again instead of (0) on failure, and reload on Try again', async (t) => {
  installBrowserStubs(t);
  let healthy = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/send-gate')) return Response.json({ pending: [] });
    if (!healthy && (url.endsWith('/research-profile') || url.endsWith('/tasks') || url.endsWith('/deal-fields'))) {
      return new Response(JSON.stringify({ error: 'Temporary failure.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/brands')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/research-profile')) {
      return new Response(
        JSON.stringify({
          citations: [],
          contacts: [
            {
              id: 31,
              name: 'Maren Solberg',
              role: 'Operations Director',
              buying_role: 'Decision maker',
              email: 'maren@northwind-forgings.example',
              phone: '',
              source_kind: 'website',
            },
          ],
          runs: [],
          roles_sought: { categories: [], phrases: [] },
          history: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/tasks')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/deal-fields')) {
      return new Response(
        JSON.stringify({
          has_handoff: false,
          owner_id: null,
          opportunities: [],
          history: [],
          updated_at: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/scorecard/revenue-targets')) {
      return new Response(JSON.stringify({ month: '2026-12', targets: [], currencies: ['EUR'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/contact-plan') || url.endsWith('/intake')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const base = '/projects/1/leads/7';
  function ProfileHost() {
    const activity = useRecordActivity(base, 1, false);
    return h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(CompanyProfile, {
        project: sampleProject,
        base,
        lead: sampleLead,
        user: sampleUser,
        brands: [],
        ready: true,
        readOnly: false,
        readOnlyTip: '',
        refreshKey: 1,
        research: {
          missing: [],
          outcome: null,
          running: false,
          busy: false,
          ready: true,
          onRun: noop,
          onQualify: noop,
        },
        checkPanelRef: { current: null },
        brandPanelRef: { current: null },
        afterContact: h(
          RealReact.Fragment,
          null,
          h(DealCard, {
            base,
            user: sampleUser,
            lead: sampleLead,
            refresh: 1,
            readOnly: false,
            onChanged: noop,
          }),
          h(RecordTasks, {
            tasks: activity.tasks,
            loadError: (activity as { tasksError?: string }).tasksError,
            onRetry: (activity as { reload?: () => void }).reload,
            user: sampleUser,
            lead: sampleLead,
            locked: false,
          } as Parameters<typeof RecordTasks>[0]),
        ),
        onTraining: noop,
        onTab: noop,
        onJumpCheck: noop,
        onLeadPatch: noop,
        onChanged: noop,
        onFocusReply: noop,
        onFocusCall: noop,
        notify: noop,
      }),
    );
  }

  const mounted = mountTree(() => h(ProfileHost), {
    stopAt: (fn) =>
      fn.name === 'CompanyDna' ||
      fn.name === 'CheckCompany' ||
      fn.name === 'CompanyWhatChanged' ||
      fn.name === 'ContactPlan' ||
      fn.name === 'BrandPanel' ||
      fn.name === 'NextAction',
  });
  t.after(() => mounted.unmount());
  await flush();

  const failedText = textContent(mounted.getTree());
  assert.doesNotMatch(failedText, /Contacts\s*\(\s*0\s*\)/);
  assert.doesNotMatch(failedText, /Tasks\s*\(\s*0\s*\)/);
  assert.doesNotMatch(failedText, /Deals\s*\(\s*0\s*\)/);
  assert.match(failedText, /Could not load contacts/i);
  assert.match(failedText, /Could not load tasks/i);
  assert.match(failedText, /Could not load deals/i);

  const retryButtons = findAll(
    mounted.getTree(),
    (node) => node.tag === 'button' && textContent(node.children) === 'Try again',
  );
  assert.ok(retryButtons.length >= 3, `expected Try again buttons, found ${retryButtons.length}`);

  // Clicking Try again after service recovers loads the real contacts/deals/tasks
  healthy = true;
  for (const btn of retryButtons) {
    (btn.props.onClick as () => void)();
  }
  await flush();

  const recoveredText = textContent(mounted.getTree());
  assert.match(recoveredText, /Contacts\s*\(\s*1\s*\)/);
  assert.match(recoveredText, /Maren Solberg/);
  assert.match(recoveredText, /Tasks\s*\(\s*0\s*\)/);
  mounted.unmount();
});

test('list screens show Could not load with Try again instead of 0 counts or empty-state text when loading fails', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  let failLoads = true;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (failLoads) {
      return new Response(JSON.stringify({ error: 'Database unavailable.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/my-tasks')) {
      return new Response(
        JSON.stringify({
          tasks: [
            {
              id: 91,
              project_id: 1,
              lead_id: 7,
              lead_name: 'Northwind Forgings Ltd',
              owner_id: 1,
              owner_name: 'Test Manager',
              owner_label: 'Test Manager',
              owner_removed: false,
              title: 'Send specification sheet',
              due_at: null,
              due_label: 'No date',
              done_at: null,
              created_at: '2026-12-10T09:00:00Z',
            },
          ],
          counts: { open: 1, overdue: 0, today: 0, upcoming: 0, nodate: 1, completed: 0 },
          tz: 'UTC',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/contact-plan') || url.endsWith('/intake')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const cases: Array<{
    name: string;
    forbidden: RegExp;
    render: () => RealReact.ReactNode;
  }> = [
    {
      name: 'Companies',
      forbidden: /0 companies|No companies match|Your next discovery starts here/,
      render: () =>
        h(Leads, {
          project: sampleProject,
          user: sampleUser,
          notify: noop,
          onChange: noop,
          onTraining: noop,
          queue: false,
          detailId: null,
          detailTab: 'profile',
          refresh: 1,
        }),
    },
    {
      name: 'MyTasks',
      forbidden: /0 open|No tasks in this view/,
      render: () =>
        h(MyTasks, {
          project: sampleProject,
          readOnly: false,
          isManager: true,
          currentUserId: 1,
          refresh: 1,
        }),
    },
    {
      name: 'SalesLeads',
      forbidden: /Nothing here now/,
      render: () =>
        h(SalesLeads, {
          project: sampleProject,
          user: sampleUser,
          refresh: 1,
          onChange: noop,
          notify: noop,
        }),
    },
    {
      name: 'Calls',
      forbidden: /No calls assigned/,
      render: () =>
        h(Calls, {
          project: sampleProject,
          user: sampleUser,
          refresh: 1,
          notify: noop,
        }),
    },
    {
      name: 'Inbox',
      forbidden: /Waiting\s*\(\s*0\s*\)|No replies waiting|No replies in this view/,
      render: () =>
        h(Inbox, {
          project: sampleProject,
          user: sampleUser,
          notify: noop,
          onChange: noop,
        }),
    },
    {
      name: 'OutboxPanel',
      forbidden: /Scheduled\s*\(\s*0\s*\)|No scheduled emails/,
      render: () =>
        h(OutboxPanel, {
          projectId: 1,
          notify: noop,
        }),
    },
    {
      name: 'TemplateLibrary',
      forbidden: /Templates\s*\(\s*0\s*\)|Snippets\s*\(\s*0\s*\)|No templates match|No snippets yet/,
      render: () =>
        h(TemplateLibrary, {
          projectId: 1,
          isAdmin: true,
          currentUserId: 1,
          brands: [],
          notify: noop,
        }),
    },
    {
      name: 'ApprovedAnswers',
      forbidden: /No answers yet|No answers match/,
      render: () =>
        h(ApprovedAnswers, {
          projectId: 1,
          canEdit: true,
        }),
    },
    {
      name: 'Pipeline',
      forbidden: /No companies in this view|Showing 0 of 0/,
      render: () =>
        h(Pipeline, {
          project: sampleProject,
          user: sampleUser,
          refresh: 1,
        }),
    },
    {
      name: 'Campaigns',
      forbidden: /0 campaigns|No campaigns yet|No leads yet/,
      render: () =>
        h(Campaigns, {
          project: sampleProject,
          user: sampleUser,
          refresh: 1,
          notify: noop,
        }),
    },
    {
      name: 'InquiriesInbox',
      forbidden: /Overdue\s*\(\s*0\s*\)|No companies in/,
      render: () =>
        h(InquiriesInbox, {
          projectId: 1,
          user: sampleUser,
        }),
    },
    {
      name: 'Duplicates',
      forbidden: /No possible duplicates found/,
      render: () =>
        h(Duplicates, {
          projectId: 1,
          userRole: 'admin',
        }),
    },
  ];

  for (const item of cases) {
    const mounted = mountTree(() => h(ViewAsContext.Provider, { value: viewAsValue() }, item.render()), {
      stopAt: (fn) => fn.name === 'QualificationJob' || fn.name === 'SavedViews',
    });
    t.mock.timers.tick(350);
    await flush();

    const txt = textContent(mounted.getTree());
    assert.doesNotMatch(txt, item.forbidden, `${item.name} must not show 0 count or empty state on failure: "${txt}"`);
    assert.match(txt, /Could not load/i, `${item.name} must show Could not load on failure`);
    const retryBtn = findAll(
      mounted.getTree(),
      (node) => node.tag === 'button' && textContent(node.children) === 'Try again',
    );
    assert.ok(retryBtn.length >= 1, `${item.name} must show a Try again button`);

    if (item.name === 'MyTasks') {
      failLoads = false;
      (retryBtn[0].props.onClick as () => void)();
      await flush();
      assert.match(textContent(mounted.getTree()), /Send specification sheet/);
      failLoads = true;
    }

    mounted.unmount();
  }
});

test('timer-refreshing components do not pile up overlapping retries during a restart', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });

  const inFlightByRoute = new Map<string, number>();
  const maxConcurrentByRoute = new Map<string, number>();
  const callsByRoute = new Map<string, number>();

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const key = raw.split('?')[0];
    callsByRoute.set(key, (callsByRoute.get(key) ?? 0) + 1);
    const active = (inFlightByRoute.get(key) ?? 0) + 1;
    inFlightByRoute.set(key, active);
    maxConcurrentByRoute.set(key, Math.max(maxConcurrentByRoute.get(key) ?? 0, active));
    try {
      await Promise.resolve();
      // First call to intro-videos returns an in-progress video so its 10s poll starts
      if (key.endsWith('/intro-videos') && callsByRoute.get(key) === 1) {
        return new Response(
          JSON.stringify({
            eligible: true,
            services: [{ name: 'Engineering', fit: 'GOOD', reason: '' }],
            videos: [{ id: 1, service: 'Engineering', state: 'RENDERING' }],
            words: [40, 90],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (key.endsWith('/analysis/running') && callsByRoute.get(key) === 1) {
        return new Response(
          JSON.stringify({
            running: [
              {
                id: 1,
                project_id: 1,
                project_name: 'Fictional Turbines',
                status: 'RUNNING',
                total: 10,
                done: 2,
                failed: 0,
                skipped: 0,
                outcomes: { QUALIFIED: 1, NEEDS_REVIEW: 1, NOT_A_TARGET: 0, UNREVIEWED: 0 },
                mine: true,
              },
            ],
            recent: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('<html>502 Bad Gateway</html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      });
    } finally {
      inFlightByRoute.set(key, (inFlightByRoute.get(key) ?? 1) - 1);
    }
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  function ProgressProbe() {
    useCheckProgress('/projects/1/leads/7', true);
    return null;
  }

  const mounted = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(AnalysisIndicator),
      h(ProgressProbe),
      h(IntroVideos, {
        base: '/projects/1/leads/7',
        projectId: 1,
        leadId: 7,
        refresh: 1,
        notify: noop,
        onUse: async () => {},
      }),
      h(Notifications, { refresh: 1 }),
      h(TaskDock, {
        project: sampleProject,
        readOnly: false,
        isManager: true,
        currentUserId: 1,
        refresh: 1,
      }),
    ),
  );
  await flush();

  // Advance 14 seconds in 500ms increments (crossing 3s CheckProgress, 4s AnalysisIndicator, 10s IntroVideos)
  for (let step = 0; step < 28; step++) {
    t.mock.timers.tick(500);
    await flush();
  }

  // CheckProgress (3s interval) during a ~10.2..13.8s retry cycle must serialize (max 1 concurrent, <= 6 calls in 14s, not 16+)
  const progressCalls = callsByRoute.get('/api/projects/1/leads/7/dna/progress') ?? 0;
  assert.equal(maxConcurrentByRoute.get('/api/projects/1/leads/7/dna/progress'), 1);
  assert.ok(
    progressCalls <= 6,
    `expected CheckProgress not to pile up overlapping retries, got ${progressCalls} calls`,
  );

  // AnalysisIndicator (4s running interval) after initial load starts at t=4s -> 1 retry cycle in 4..14s (<= 5 calls total, not 13+)
  const analysisCalls = callsByRoute.get('/api/analysis/running') ?? 0;
  assert.ok(
    analysisCalls <= 5,
    `expected AnalysisIndicator not to pile up overlapping retries, got ${analysisCalls} calls`,
  );

  // IntroVideos (10s interval): starts poll at t=10s -> at t=14s is on attempt 3 (<= 4 calls total, and must not cut off its own retry)
  const videoCalls = callsByRoute.get('/api/projects/1/leads/7/intro-videos') ?? 0;
  assert.ok(videoCalls >= 3 && videoCalls <= 5, `expected IntroVideos single retry cycle, got ${videoCalls}`);

  // Unmounting stops any waiting retries immediately
  const beforeUnmount = new Map(callsByRoute);
  mounted.unmount();
  t.mock.timers.tick(20_000);
  await flush();
  assert.deepEqual(callsByRoute, beforeUnmount, 'no retries may fire after unmount');
});

test('Finding 1: IntroVideos keeps 10s progress polling alive when a mutation calls update() during an in-flight GET', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });

  let getCount = 0;
  let releaseSecondGet: () => void = noop;
  let videoState: 'WRITING' | 'READY' = 'WRITING';

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    if (method === 'POST' && url.endsWith('/intro-videos')) {
      return new Response(
        JSON.stringify({
          video: {
            id: 2,
            service: 'Support',
            revision: 1,
            state: 'WRITING',
            angle: '',
            scenes: [],
            facts: [],
            problems: [],
            error: '',
            seconds: null,
            share_on: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (method === 'GET' && url.endsWith('/intro-videos')) {
      getCount++;
      if (getCount === 2) {
        await new Promise<void>((resolve) => {
          releaseSecondGet = resolve;
          init?.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      }
      return new Response(
        JSON.stringify({
          eligible: true,
          services: [
            { name: 'Engineering', fit: 'GOOD', reason: '' },
            { name: 'Support', fit: 'GOOD', reason: '' },
          ],
          videos: [
            {
              id: 1,
              service: 'Engineering',
              revision: 1,
              state: videoState,
              angle: '',
              scenes: [],
              facts: [],
              problems: [],
              error: '',
              seconds: videoState === 'READY' ? 60 : null,
              share_on: false,
            },
          ],
          words: [40, 90],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const mounted = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(IntroVideos, {
        base: '/projects/1/leads/7',
        projectId: 1,
        leadId: 7,
        refresh: 1,
        notify: noop,
        onUse: async () => {},
      }),
    ),
  );
  t.after(() => mounted.unmount());
  await flush();
  assert.equal(getCount, 1);

  // Fire 10s interval poll -> GET #2 is now in flight
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(getCount, 2);

  // While GET #2 is in flight, click "Write script" on Support service -> calls update()
  const writeBtn = findAll(
    mounted.getTree(),
    (node) => node.tag === 'button' && textContent(node.children) === 'Write script',
  )[0];
  assert.ok(writeBtn, 'expected Write script button');
  (writeBtn.props.onClick as () => void)();
  await flush();

  // Let GET #2 settle (if not already aborted)
  releaseSecondGet();
  await flush();

  // Next 10s interval must NOT be stuck behind a permanent inFlight=true
  videoState = 'READY';
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(getCount, 3, '10s polling must continue after mutation during in-flight GET');
  mounted.unmount();
});

test('Finding 7: aborted request finally() does not clear active guard while a newer AiServiceLog or Mailbox request is still in flight', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });

  let logCalls = 0;
  let mailCalls = 0;
  const resolvers: Array<() => void> = [];

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/admin/ai-service-logs')) {
      const myCall = ++logCalls;
      if (myCall <= 2) {
        await new Promise<void>((resolve, reject) => {
          resolvers.push(resolve);
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      }
      return new Response(
        JSON.stringify({
          bridges: { claude: 'ready', codex: 'ready', gemini: 'ready' },
          entries: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/mailbox?folder=')) {
      const myCall = ++mailCalls;
      if (myCall <= 2) {
        await new Promise<void>((resolve, reject) => {
          resolvers.push(resolve);
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      }
      return new Response(
        JSON.stringify({
          counts: { inbox: 0, sent: 0, outbox: 0, drafts: 0 },
          items: [],
          total: 0,
          page: 1,
          pages: 1,
          earlier: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/mailboxes')) {
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const mounted = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(AiServiceLog),
      h(Mailbox, {
        project: sampleProject,
        notify: noop,
      }),
    ),
  );
  t.after(() => mounted.unmount());

  // Enable Auto-refresh on AiServiceLog and let Mailbox's 180ms debounce fire Request 1
  const autoCheckbox = findAll(
    mounted.getTree(),
    (node) => node.tag === 'input' && node.props.type === 'checkbox',
  )[0];
  (autoCheckbox.props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: true },
  });
  t.mock.timers.tick(200);
  await flush();
  assert.equal(logCalls, 1);
  assert.equal(mailCalls, 1);

  // Trigger Request 2 while Request 1 is still in flight (change AiServiceLog range & Mailbox folder)
  const rangeSelect = findAll(
    mounted.getTree(),
    (node) =>
      node.tag === 'select' &&
      findAll(node.children, (c) => c.tag === 'option' && c.props.value === '7d').length > 0,
  )[0];
  (rangeSelect.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: '7d' },
  });
  const sentTab = findAll(
    mounted.getTree(),
    (node) => node.tag === 'button' && /^Sent\b/.test(textContent(node.children)),
  )[0];
  (sentTab.props.onClick as () => void)();
  t.mock.timers.tick(200);
  await flush();

  // Request 1 was aborted (its .finally() ran); Request 2 is still in flight!
  assert.equal(logCalls, 2);
  assert.equal(mailCalls, 2);

  // Advance 60s across both 30s AiServiceLog timer and 60s Mailbox timer while Request 2 is STILL in flight:
  // Neither timer may fire Request 3 or abort Request 2!
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(logCalls, 2, 'AiServiceLog 30s poll must not interrupt in-flight Request 2');
  assert.equal(mailCalls, 2, 'Mailbox 60s poll must not interrupt in-flight Request 2');
  mounted.unmount();
});

test('Finding 9: Training document READING poll keeps polling after a failed /training/uploads request during a restart', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });

  let uploadCalls = 0;
  let onChangeCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/training/uploads')) {
      uploadCalls++;
      if (uploadCalls === 1) {
        return new Response(
          JSON.stringify([
            {
              id: 11,
              filename: 'catalogue.pdf',
              status: 'READING',
              error: null,
              created_at: '2026-12-10T00:00:00Z',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (uploadCalls === 2) {
        return new Response(JSON.stringify({ error: 'Database restarting.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify([
          {
            id: 11,
            filename: 'catalogue.pdf',
            status: 'DONE',
            error: null,
            created_at: '2026-12-10T00:00:00Z',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/training/duplicates') || url.endsWith('/training/analyses')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/training/graph')) {
      return new Response(JSON.stringify({ nodes: [], links: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' } ,
      });
    }
    if (url.includes('/training/versions/')) {
      return new Response(
        JSON.stringify({ snapshot: { sources: [], rubric: null } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url === '/api/projects/1') {
      return new Response(JSON.stringify({ sources: [], versions: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const mounted = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(Training, {
          project: {
            ...sampleProject,
            active_version: 0,
            rubric: {
              summary: '',
              criteria: [],
              exclusions: [],
              questions: [],
              required_criteria: [],
              categories: [],
            },
          } as unknown as Project,
          user: sampleUser,
          onChange: () => onChangeCalls++,
          onEditProject: noop,
          notify: noop,
        }),
      ),
    { stopAt: (fn) => fn.name === 'SuggestedRules' || fn.name === 'QualificationJob' },
  );
  t.after(() => mounted.unmount());
  await flush();
  assert.equal(uploadCalls, 1);

  // t=3s: poll #2 fails with 500
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(uploadCalls, 2);
  assert.match(textContent(mounted.getTree()), /Could not load/);

  // t=6s..8s: must schedule another poll automatically and recover to DONE, calling onChange()
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(uploadCalls, 3, 'must continue polling /training/uploads after a transient error');
  assert.equal(onChangeCalls, 1, 'must notify onChange once READING upload finishes');
  assert.doesNotMatch(textContent(mounted.getTree()), /Could not load/, 'the notice goes once the list is back');
  mounted.unmount();
});

test('Page-loading review 15: an answer saved after the list failed to load brings the whole list, not only itself', async (t) => {
  installBrowserStubs(t);
  const origFetch = globalThis.fetch;
  const origFormData = globalThis.FormData;
  t.after(() => {
    globalThis.fetch = origFetch;
    globalThis.FormData = origFormData;
  });
  globalThis.FormData = class {
    get = () => '1';
    *[Symbol.iterator]() {}
  } as unknown as typeof FormData;
  const answer = (id: number, question: string) => ({
    id, question, answer: 'Yes.', tags: '', brand: 'Demo', brand_id: 1, owner: 'Manager',
    status: 'APPROVED', revision: 1, created_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:00:00Z',
  });
  let fail = true;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const reply = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (input.endsWith('/brands')) return reply([]);
    if (init?.method === 'POST') return reply(answer(2, 'Newly saved question'), 201);
    return fail
      ? reply({ error: 'Database restarting.' }, 500)
      : reply([answer(2, 'Newly saved question'), answer(1, 'Older question')]);
  }) as typeof fetch;
  const mounted = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() }, h(ApprovedAnswers, { projectId: 1, canEdit: true })),
  );
  t.after(() => mounted.unmount());
  await flush();
  assert.match(textContent(mounted.getTree()), /Could not load/);
  (findAll(mounted.getTree(), (n) => n.tag === 'button' && /New answer/.test(textContent([n])))[0].props.onClick as () => void)();
  await flush();
  fail = false;
  (findAll(mounted.getTree(), (n) => n.tag === 'form')[0].props.onSubmit as (e: unknown) => void)({
    preventDefault: noop,
    currentTarget: {},
  });
  await flush();
  await flush();
  const text = textContent(mounted.getTree());
  assert.match(text, /Newly saved question/);
  assert.match(text, /Older question/);
  assert.doesNotMatch(text, /Could not load/);
});

test('Finding 11: DailyShare avoids duplicate GET after Try again or save and renders 60s refresh errors', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });

  let dailyGets = 0;
  let failGet = true;
  const payload = {
    settings: {
      enabled: true,
      daily_limit: 20,
      country: '',
      account_ids: [2],
      percentages: [],
      filter: null,
    },
    people: [{ id: 2, name: 'Bina BDA' }],
    ready: { qualified: 4, review: 1 },
    today: [{ id: 2, name: 'Bina BDA', count: 3 }],
    total: 3,
    next: 'tomorrow',
    time_zone: 'UTC',
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    if (url.endsWith('/assignment-rules/daily-share')) {
      if (method === 'PUT') {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      dailyGets++;
      if (failGet) {
        return new Response(JSON.stringify({ error: 'Temporary outage.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const mounted = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(DailyShare, { projectId: 1, readOnly: false }),
      ),
    { stopAt: (fn) => fn.name === 'CompanyFilterBuilder' },
  );
  t.after(() => mounted.unmount());
  await flush();
  assert.equal(dailyGets, 1);
  assert.match(textContent(mounted.getTree()), /Could not load daily share/i);

  // Recover and click Try again -> must issue ONLY 1 GET (total 2, not 3)
  failGet = false;
  const retryBtn = findAll(
    mounted.getTree(),
    (node) => node.tag === 'button' && textContent(node.children) === 'Try again',
  )[0];
  (retryBtn.props.onClick as () => void)();
  await flush();
  assert.equal(dailyGets, 2, 'Try again recovery must not fire an immediate duplicate GET');

  // Edit country and submit form -> PUT returns updated data -> must NOT fire extra GET
  const countryInput = findAll(
    mounted.getTree(),
    (node) => node.tag === 'input' && node.props.placeholder === 'All countries',
  )[0];
  (countryInput.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: 'Germany' },
  });
  const form = findAll(mounted.getTree(), (node) => node.tag === 'form')[0];
  (form.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: noop });
  await flush();
  assert.equal(dailyGets, 2, 'saving DailyShare must not fire a redundant GET');

  // 60s timer refresh fails -> must keep DailyShare form visible AND show Could not load daily share
  failGet = true;
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(dailyGets, 3);
  const afterFail = textContent(mounted.getTree());
  assert.match(afterFail, /Could not load daily share/i);
  assert.match(afterFail, /Bina BDA/);
  mounted.unmount();
});

test('Finding 3: Inbox hides previous company email thread when switching to another company whose thread fails to load, while keeping same-company thread on refresh failure', async (t) => {
  installBrowserStubs(t);
  let failThread = false;

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/inbox?')) {
      return new Response(
        JSON.stringify({
          counts: { waiting: 2, interested: 0, all: 2 },
          target: { minutes: 120 },
          total: 2,
          page: 1,
          pages: 1,
          items: [
            {
              id: 101,
              lead_id: 1,
              company: 'Alpha Hydraulics',
              from_name: 'Eva',
              from_email: 'eva@alpha.example',
              subject: 'Re: Quote',
              snippet: 'Alpha snippet',
              received_at: '2026-12-10T10:00:00Z',
              wait_minutes: 30,
              reply_category: null,
              handed_off: false,
              assigned_to: 1,
              owner_id: 1,
              owner_name: 'Test Manager',
            },
            {
              id: 102,
              lead_id: 2,
              company: 'Beta Castings',
              from_name: 'Lars',
              from_email: 'lars@beta.example',
              subject: 'Re: Intro',
              snippet: 'Beta snippet',
              received_at: '2026-12-10T11:00:00Z',
              wait_minutes: 20,
              reply_category: null,
              handed_off: false,
              assigned_to: 1,
              owner_id: 1,
              owner_name: 'Test Manager',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/leads/1/incoming') || url.endsWith('/leads/2/incoming')) {
      if (failThread) {
        return new Response(JSON.stringify({ error: 'Restarting.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const isAlpha = url.endsWith('/leads/1/incoming');
      return new Response(
        JSON.stringify([
          {
            id: isAlpha ? 101 : 102,
            lead_id: isAlpha ? 1 : 2,
            from_name: isAlpha ? 'Eva' : 'Lars',
            from_email: isAlpha ? 'eva@alpha.example' : 'lars@beta.example',
            subject: isAlpha ? 'Re: Quote' : 'Re: Intro',
            body: isAlpha ? 'Alpha confidential thread body' : 'Beta thread body',
            received_at: '2026-12-10T10:00:00Z',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const mounted = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(Inbox, { project: sampleProject, user: sampleUser, notify: noop, onChange: noop }),
    ),
  );
  await flush();
  assert.match(textContent(mounted.getTree()), /Alpha confidential thread body/);

  // Same-company refresh failure keeps Alpha's thread visible under Could not load thread
  failThread = true;
  const refreshBtn = findAll(
    mounted.getTree(),
    (node) => node.tag === 'button' && /Refresh/.test(textContent(node.children)),
  )[0];
  (refreshBtn.props.onClick as () => void)();
  await flush();
  assert.match(textContent(mounted.getTree()), /Could not load thread/i);
  assert.match(textContent(mounted.getTree()), /Alpha confidential thread body/);

  // Switching to Beta Castings while thread loading fails MUST NOT show Alpha's thread or empty state
  const betaOption = findAll(
    mounted.getTree(),
    (node) => node.props.role === 'option' && /Beta Castings/.test(textContent(node.children)),
  )[0];
  assert.ok(betaOption, 'expected Beta Castings row');
  (betaOption.props.onClick as () => void)();
  await flush();

  const betaText = textContent(mounted.getTree());
  assert.match(betaText, /Could not load thread/i);
  assert.doesNotMatch(betaText, /Alpha confidential thread body/);
  assert.doesNotMatch(betaText, /No messages found on this company/);
  mounted.unmount();
});

test('Finding 6: AiServiceLog, MyTasks, Pipeline, Signals, DealCard, RecordTasks, CompanyWhatChanged and TodayWhatChanged keep existing rows visible when a refresh fails', async (t) => {
  installBrowserStubs(t);
  let failLoads = false;
  let refreshProp = 1;

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (failLoads) {
      return new Response(JSON.stringify({ error: 'Server unavailable.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/admin/ai-service-logs')) {
      return new Response(
        JSON.stringify({
          bridges: { claude: 'ready', codex: 'ready', gemini: 'ready' },
          entries: [
            {
              engine: 'claude',
              call_id: 'c-1',
              phase: 'done',
              op: 'qualify',
              model: 'sonnet',
              started_at: '2026-12-10T10:00:00Z',
              duration_ms: 420,
              outcome: 'ok',
              error: '',
              project_id: 1,
              project: 'Fictional Turbines',
              job: 'job-99',
              trace_id: 'tr-1',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/my-tasks')) {
      return new Response(
        JSON.stringify({
          tasks: [
            {
              id: 91,
              project_id: 1,
              lead_id: 7,
              lead_name: 'Northwind Forgings Ltd',
              owner_id: 1,
              owner_name: 'Test Manager',
              owner_label: 'Test Manager',
              owner_removed: false,
              title: 'Send specification sheet',
              due_at: null,
              due_label: 'No date',
              done_at: null,
              created_at: '2026-12-10T09:00:00Z',
            },
          ],
          counts: { open: 1, overdue: 0, today: 0, upcoming: 0, nodate: 1, completed: 0 },
          tz: 'UTC',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/pipeline-board')) {
      return new Response(
        JSON.stringify({
          today: '2026-12-10',
          columns: [
            {
              stage: 'QUALIFIED',
              count: 1,
              companies: 1,
              totals: [],
              cards: [
                {
                  id: 7,
                  name: 'Northwind Forgings Ltd',
                  stage: 'QUALIFIED',
                  entered_at: '2026-12-01T00:00:00Z',
                  owner_name: 'Test Manager',
                  score: 82,
                  deals: [],
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/signals') && !url.endsWith('/context')) {
      return new Response(
        JSON.stringify({
          signals: [
            {
              id: 55,
              project_id: 1,
              source: 'manual',
              category: 'RFP',
              status: 'NEW',
              workflow_status: 'OPEN',
              title: 'Precision turbine blades tender',
              url: 'https://tender.example/55',
              snippet: 'Seeking supplier',
              published_at: '2026-12-10T00:00:00Z',
              created_at: '2026-12-10T00:00:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/deal-fields')) {
      return new Response(
        JSON.stringify({
          has_handoff: true,
          owner_id: 1,
          expected_value: 4500,
          expected_currency: 'EUR',
          expected_close_date: '2027-02-01',
          confidence: 'LIKELY',
          sales_next_step: 'Review quote',
          opportunities: [
            {
              id: 12,
              name: 'Turbine rotor supply',
              stage: 'OPEN',
              owner_id: 1,
              owner_name: 'Test Manager',
              currency: 'EUR',
              expected_value: 4500,
              expected_currency: 'EUR',
              monthly_value: 4500,
              setup_fee: 0,
              min_term_months: 12,
              confidence: 'LIKELY',
              expected_close_date: '2027-02-01',
              next_step: 'Review quote',
              updated_at: '2026-12-10T00:00:00Z',
            },
          ],
          history: [],
          updated_at: '2026-12-10T00:00:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/scorecard/revenue-targets')) {
      return new Response(JSON.stringify({ month: '2026-12', targets: [], currencies: ['EUR'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/leads/7/tasks')) {
      return new Response(
        JSON.stringify([
          {
            id: 77,
            project_id: 1,
            lead_id: 7,
            owner_id: 1,
            owner_label: 'Test Manager',
            title: 'Call procurement lead',
            due_at: null,
            due_label: 'Tomorrow',
            done_at: null,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/leads/7/incoming')) {
      return new Response(
        JSON.stringify([
          {
            id: 88,
            lead_id: 7,
            from_name: 'Maren',
            from_email: 'maren@northwind.example',
            subject: 'Specs attached',
            body: 'Attached drawing.',
            received_at: '2026-12-10T08:00:00Z',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/dna/changes')) {
      return new Response(
        JSON.stringify({
          changes: [
            {
              id: 301,
              text: 'Added aerospace machining cell',
              quote: 'New 5-axis aerospace machining cell.',
              category: 'news',
              kind: 'CHANGE',
              source_url: 'https://northwind-forgings.example/news',
              detected_at: '2026-12-10T00:00:00Z',
            },
          ],
          last_refreshed_at: '2026-12-10T00:00:00Z',
          next_due_at: null,
          band: 'weekly',
          requalify_suggested: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/dna-changes') || url.includes('/changes')) {
      return new Response(
        JSON.stringify({
          changes: [
            {
              id: 401,
              lead_id: 7,
              company_name: 'Northwind Forgings Ltd',
              text: 'Expanded Bremen forge line',
              quote: 'Expanded Bremen forge line.',
              category: 'news',
              kind: 'CHANGE',
              source_url: 'https://northwind-forgings.example',
              detected_at: '2026-12-10T00:00:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  function ActivityProbe({ r }: { r: number }) {
    const act = useRecordActivity('/projects/1/leads/7', r, false);
    return h(
      'div',
      null,
      h('span', null, `incoming:${act.incoming.length}`),
      h(RecordTasks, {
        tasks: act.tasks,
        loadError: act.tasksError,
        onRetry: act.reload,
        user: sampleUser,
        lead: sampleLead,
        locked: false,
      }),
    );
  }

  const mounted = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(AiServiceLog),
      h(MyTasks, {
        project: sampleProject,
        readOnly: false,
        isManager: true,
        currentUserId: 1,
        refresh: refreshProp,
      }),
      h(Pipeline, { project: sampleProject, user: sampleUser, refresh: refreshProp }),
      h(Signals, { project: sampleProject, admin: true }),
      h(DealCard, {
        base: '/projects/1/leads/7',
        user: sampleUser,
        lead: sampleLead,
        refresh: refreshProp,
        readOnly: false,
        onChanged: noop,
      }),
      h(ActivityProbe, { r: refreshProp }),
      h(CompanyWhatChanged, {
        base: '/projects/1/leads/7',
        lead: sampleLead,
        user: sampleUser,
        ready: true,
        readOnly: false,
        readOnlyTip: '',
        refreshKey: refreshProp,
        qualifying: false,
        notify: noop,
      }),
      h(TodayWhatChanged, { projectId: 1, kind: 'bda', refreshKey: refreshProp }),
    ),
    {
      stopAt: (fn) =>
        fn.name === 'SavedViews' ||
        fn.name === 'ProjectScorecard' ||
        fn.name === 'ProjectRevenue' ||
        fn.name === 'PipelineSummary',
    },
  );
  await flush();

  const initialText = textContent(mounted.getTree());
  for (const expected of [
    'job-99',
    'Send specification sheet',
    'Northwind Forgings Ltd',
    'Precision turbine blades tender',
    'Turbine rotor supply',
    'Call procurement lead',
    'incoming:1',
    'Added aerospace machining cell',
    'Expanded Bremen forge line',
  ]) {
    assert.ok(initialText.includes(expected), `expected initial render to include "${expected}"`);
  }

  // Trigger refresh across all views while loads fail
  failLoads = true;
  refreshProp = 2;
  mounted.rerender();
  // Also click Refresh on AiServiceLog (state-driven) and Signals (via retry/filter)
  const serviceRefresh = findAll(
    mounted.getTree(),
    (node) => node.tag === 'button' && textContent(node.children) === 'Refresh',
  )[0];
  (serviceRefresh.props.onClick as () => void)();
  await flush();

  const failedRefreshText = textContent(mounted.getTree());
  for (const preserved of [
    'job-99',
    'Send specification sheet',
    'Northwind Forgings Ltd',
    'Turbine rotor supply',
    'Call procurement lead',
    'incoming:1',
    'Added aerospace machining cell',
    'Expanded Bremen forge line',
  ]) {
    assert.ok(
      failedRefreshText.includes(preserved),
      `expected "${preserved}" to stay visible when refresh fails`,
    );
  }
  for (const banner of [
    /Could not load AI service log/i,
    /Could not load tasks/i,
    /Could not load pipeline/i,
    /Could not load deals/i,
    /Could not load changes/i,
  ]) {
    assert.match(failedRefreshText, banner);
  }
  mounted.unmount();
});

test('Finding 8: OutboxPanel, Mailbox, TemplateLibrary, ApprovedAnswers, Leads and SalesLeads show loadError on failed reloads and never show wrong-tab rows or empty states on failed switches', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });

  let failLoads = false;
  let refreshProp = 1;

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (failLoads) {
      return new Response(JSON.stringify({ error: 'Database unavailable.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/outbox?status=')) {
      return new Response(
        JSON.stringify({
          counts: { SCHEDULED: 1, SENDING: 0, BLOCKED: 0, SENT: 0, CANCELLED: 0 },
          items: url.includes('status=SCHEDULED')
            ? [
                {
                  id: 1,
                  lead_id: 7,
                  lead_name: 'Outbox Valve Co',
                  lead_country: 'Germany',
                  recipient_zone: 'Europe/Berlin',
                  to_email: 'buyer@valve.example',
                  subject: 'Scheduled intro subject',
                  html: '<p>Hi</p>',
                  scheduled_for: '2026-12-12T09:00:00Z',
                  recipient_tz_label: 'UTC+1',
                  status: 'SCHEDULED',
                  created_by: 'Test Manager',
                  revision: 1,
                },
              ]
            : [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/mailboxes')) {
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/mailbox?folder=')) {
      return new Response(
        JSON.stringify({
          counts: { inbox: 1, sent: 0, outbox: 0, drafts: 0 },
          total: url.includes('folder=inbox') ? 1 : 0,
          page: 1,
          pages: 1,
          earlier: 0,
          items: url.includes('folder=inbox')
            ? [
                {
                  id: 1,
                  kind: 'in',
                  company: 'Mailbox Rotor GmbH',
                  address: 'info@rotor.example',
                  subject: 'Inbox rotor inquiry',
                  timestamp: '2026-12-10T10:00:00Z',
                  status: 'UNREAD',
                },
              ]
            : [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/templates')) {
      return new Response(
        JSON.stringify({
          templates: [
            {
              id: 1,
              name: 'Precision Intro Template',
              purpose: 'FIRST',
              status: 'APPROVED',
              availability: 'project',
              revision: 1,
              subject: 'Hello',
              html: '<p>Hello</p>',
            },
          ],
          merge_fields: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/snippets')) {
      return new Response(JSON.stringify({ snippets: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/approved-answers')) {
      return new Response(
        JSON.stringify([
          {
            id: 5,
            question: 'What is our lead time?',
            answer: 'Four weeks.',
            tags: 'delivery',
            brand_id: 1,
            brand: 'Brand A',
            owner: 'Test Manager',
            status: 'Approved',
            revision: 1,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/brands')) {
      return new Response(JSON.stringify([{ id: 1, name: 'Brand A', active: true, services: [] }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/lead-facets')) {
      return new Response(JSON.stringify({ stage: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/projects/1/leads?')) {
      return new Response(
        JSON.stringify({
          leads: [{ ...sampleLead, name: 'Northwind Forgings Ltd' }],
          total: 60,
          page: 1,
          pages: 2,
          summary: { total: 60, qualified: 1, review: 0, new_unassigned: 0, active_checks: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/projects/1/sales?')) {
      return new Response(
        JSON.stringify({
          counts: { new: 1, schedule: 0, call: 0, offer: 0, later: 0, closed: 0 },
          sales_people: [{ id: 1, name: 'Test Manager' }],
          rows: [
            {
              lead_id: 7,
              name: 'Sales Turbine AG',
              step: 'new',
              given_by: 'Bina BDA',
              given_at: '2026-12-10T00:00:00Z',
              note: 'Interested in quote',
              owner_id: null,
              owner_name: null,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  // Check ApprovedAnswers hides "0 of 0 · Newest first" on initial load failure
  failLoads = true;
  const failedAns = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(ApprovedAnswers, { projectId: 1, canEdit: true }),
    ),
  );
  await flush();
  assert.doesNotMatch(textContent(failedAns.getTree()), /0 of 0/);
  failedAns.unmount();

  // Now load OutboxPanel, Mailbox, Leads and SalesLeads cleanly
  failLoads = false;
  const mounted = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(OutboxPanel, { projectId: 1, notify: noop }),
        h(Mailbox, { project: sampleProject, notify: noop }),
        h(TemplateLibrary, {
          projectId: 1,
          isAdmin: true,
          currentUserId: 1,
          brands: [],
          notify: noop,
        }),
        h(ApprovedAnswers, { projectId: 1, canEdit: true }),
        h(Leads, {
          project: sampleProject,
          user: sampleUser,
          notify: noop,
          onChange: noop,
          onTraining: noop,
          queue: false,
          detailId: null,
          detailTab: 'profile',
          refresh: refreshProp,
        }),
        h(SalesLeads, {
          project: sampleProject,
          user: sampleUser,
          refresh: refreshProp,
          onChange: noop,
          notify: noop,
        }),
      ),
    {
      stopAt: (fn) =>
        fn.name === 'QualificationJob' ||
        fn.name === 'SavedViews' ||
        fn.name === 'ProjectScorecard' ||
        fn.name === 'DecisionInsights' ||
        fn.name === 'ArchiveTools',
    },
  );
  t.mock.timers.tick(350);
  await flush();

  const loadedTxt = textContent(mounted.getTree());
  assert.match(loadedTxt, /Outbox Valve Co/);
  assert.match(loadedTxt, /Mailbox Rotor GmbH/);
  assert.match(loadedTxt, /Precision Intro Template/);
  assert.match(loadedTxt, /What is our lead time\?/);
  assert.match(loadedTxt, /Northwind Forgings Ltd/);
  assert.match(loadedTxt, /Sales Turbine AG/);

  // 1. Same-scope refresh failure surfaces Could not load ABOVE preserved rows
  failLoads = true;
  refreshProp = 2;
  mounted.rerender();
  const outboxRefresh = findAll(
    mounted.getTree(),
    (node) => node.tag === 'button' && /Refresh/.test(textContent(node.children)),
  )[0];
  (outboxRefresh.props.onClick as () => void)();
  t.mock.timers.tick(60_000);
  await flush();
  t.mock.timers.tick(200);
  await flush();

  const sameScopeFailTxt = textContent(mounted.getTree());
  assert.match(sameScopeFailTxt, /Could not load outbox/i);
  assert.match(sameScopeFailTxt, /Could not load messages/i);
  assert.match(sameScopeFailTxt, /Could not load companies/i);
  assert.match(sameScopeFailTxt, /Could not load Sales leads/i);
  assert.match(sameScopeFailTxt, /Outbox Valve Co/);
  assert.match(sameScopeFailTxt, /Mailbox Rotor GmbH/);
  assert.match(sameScopeFailTxt, /Northwind Forgings Ltd/);
  assert.match(sameScopeFailTxt, /Sales Turbine AG/);

  // 2. Switching to a DIFFERENT tab/folder/page while failing shows Could not load ALONE (no old rows, no empty state)
  const outboxSentTab = findAll(
    mounted.getTree(),
    (node) => node.tag === 'button' && /^Sent\s*\(/.test(textContent(node.children)),
  )[0];
  (outboxSentTab.props.onClick as () => void)();

  const mailboxDraftsTab = findAll(
    mounted.getTree(),
    (node) => node.tag === 'button' && /^My drafts\b/.test(textContent(node.children)),
  )[0];
  (mailboxDraftsTab.props.onClick as () => void)();

  const nextBtns = findAll(
    mounted.getTree(),
    (node) => node.tag === 'button' && /^Next$/.test(textContent(node.children)),
  );
  for (const btn of nextBtns) {
    if (!btn.props.disabled) (btn.props.onClick as () => void)();
  }

  t.mock.timers.tick(350);
  await flush();

  const switchedFailTxt = textContent(mounted.getTree());
  assert.doesNotMatch(switchedFailTxt, /Outbox Valve Co/);
  assert.doesNotMatch(switchedFailTxt, /No sent emails/i);
  assert.doesNotMatch(switchedFailTxt, /Mailbox Rotor GmbH/);
  assert.doesNotMatch(switchedFailTxt, /No messages here yet/i);
  assert.doesNotMatch(switchedFailTxt, /Northwind Forgings Ltd/);
  assert.doesNotMatch(switchedFailTxt, /No companies match/i);
  mounted.unmount();
});

test('Finding 12 & 13: FunnelQueue shows loading spinner instead of empty state during load, duplicate ListLoadError banners are suppressed, and background refreshes do not hide loaded rows behind a spinner', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });

  let holdEnrollments = true;
  let releaseEnrollments: () => void = noop;
  let failCampaignDetail = true;
  let holdLeadsRefresh = false;
  let releaseLeadsRefresh: () => void = noop;
  t.after(() => {
    releaseEnrollments();
    releaseLeadsRefresh();
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/funnels')) {
      return new Response(
        JSON.stringify({
          mailbox_ready: true,
          funnels: [
            {
              id: 10,
              project_id: 1,
              name: 'Follow-up sequence',
              audience: '',
              campaign_id: null,
              campaign_name: null,
              created_at: '2026-12-10T00:00:00Z',
              status: 'ACTIVE',
              fit_band: 'ANY',
              steps: [{ step_number: 1, channel: 'email', wait_days: 0, subject: 'Hi', html: '<p>Hi</p>' }],
              counts: { active: 0, completed: 0, paused: 0, stopped: 0, total: 0 },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/funnels/10/enrollments')) {
      if (holdEnrollments) {
        await new Promise<void>((resolve) => {
          releaseEnrollments = resolve;
        });
      }
      return new Response(JSON.stringify({ enrollments: [], total: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/campaigns')) {
      return new Response(
        JSON.stringify({
          campaigns: [
            {
              id: 21,
              project_id: 1,
              name: 'Hannover Messe',
              campaign_type: 'EVENT',
              channel: 'Event',
              brand_id: 1,
              brand_name: 'Brand A',
              service: 'CNC',
              lane: 'Outbound',
              status: 'ACTIVE',
              member_count: 1,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/campaigns/21/')) {
      if (failCampaignDetail) {
        return new Response(JSON.stringify({ error: 'Unavailable.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }
    if (url.endsWith('/lead-facets')) {
      return new Response(JSON.stringify({ stage: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/projects/1/leads?')) {
      if (holdLeadsRefresh) {
        await new Promise<void>((resolve) => {
          releaseLeadsRefresh = resolve;
        });
      }
      return new Response(
        JSON.stringify({
          leads: [{ ...sampleLead, name: 'Persistent Row Co' }],
          total: 1,
          page: 1,
          pages: 1,
          summary: { total: 1, qualified: 1, review: 0, new_unassigned: 0, active_checks: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/brands')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/research-profile')) {
      return new Response(JSON.stringify({ error: 'Temporary outage.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/lead-facets')) {
      return new Response(JSON.stringify({ stage: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  // 12a: FunnelQueue shows loading spinner, not "No leads enrolled yet."
  const funnelMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(Funnels, {
        project: sampleProject,
        user: sampleUser,
        notify: noop,
        onSettings: noop,
      }),
    ),
  );
  await flush();
  const funnelRowBtn = findAll(
    funnelMount.getTree(),
    (node) => node.tag === 'button' && /Follow-up sequence/.test(textContent(node.children)),
  )[0];
  (funnelRowBtn.props.onClick as () => void)();
  await flush();
  assert.doesNotMatch(
    textContent(funnelMount.getTree()),
    /No leads enrolled yet/i,
    'FunnelQueue must not show empty state while initial GET is in flight',
  );
  holdEnrollments = false;
  releaseEnrollments();
  await flush();
  funnelMount.unmount();

  // 12b & 12c: CampaignDetail and CompanyActivity render only 1 ListLoadError banner on failure
  const campMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(Campaigns, { project: sampleProject, user: sampleUser, refresh: 1, notify: noop }),
    ),
  );
  await flush();
  const openCamp = findAll(
    campMount.getTree(),
    (node) => /Hannover Messe/.test(textContent(node.children)) && typeof node.props.onClick === 'function',
  )[0];
  if (openCamp) {
    (openCamp.props.onClick as () => void)();
    await flush();
    const campRetries = findAll(
      campMount.getTree(),
      (node) => node.tag === 'button' && textContent(node.children) === 'Try again',
    );
    assert.equal(campRetries.length, 1, 'CampaignDetail must not render duplicate ListLoadError banners');
  }
  campMount.unmount();

  const actMount = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(CompanyActivity, {
          base: '/projects/1/leads/7',
          lead: sampleLead,
          refreshKey: 1,
          onCrmSaved: noop,
          onTab: noop,
        }),
      ),
    { stopAt: (fn) => fn.name === 'LeadComments' },
  );
  await flush();
  const actRetries = findAll(
    actMount.getTree(),
    (node) => node.tag === 'button' && textContent(node.children) === 'Try again',
  );
  assert.equal(actRetries.length, 1, 'CompanyActivity must not render duplicate ListLoadError banners');
  actMount.unmount();

  // 13: Leads keeps existing rows visible (no full-area spinner) while a background refresh is in flight
  let leadsRefresh = 1;
  const leadsMount = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(Leads, {
          project: sampleProject,
          user: sampleUser,
          notify: noop,
          onChange: noop,
          onTraining: noop,
          queue: false,
          detailId: null,
          detailTab: 'profile',
          refresh: leadsRefresh,
        }),
      ),
    {
      stopAt: (fn) =>
        fn.name === 'QualificationJob' ||
        fn.name === 'SavedViews' ||
        fn.name === 'ProjectScorecard' ||
        fn.name === 'DecisionInsights' ||
        fn.name === 'ArchiveTools',
    },
  );
  await flush();
  assert.match(textContent(leadsMount.getTree()), /Persistent Row Co/);

  holdLeadsRefresh = true;
  leadsRefresh = 2;
  leadsMount.rerender();
  await flush();
  assert.match(
    textContent(leadsMount.getTree()),
    /Persistent Row Co/,
    'background refresh must keep loaded rows visible instead of replacing them with a spinner',
  );
  leadsMount.unmount();
});

test('Companies previews a direct Take, rolls it back and locks kept rows until a successful retry', async (t) => {
  installBrowserStubs(t);
  forgetSeen();
  t.after(forgetSeen);
  const user = { ...sampleUser, role: 'researcher' as const, name: 'Test BDA' };
  const lead = { ...sampleLead, assigned_to: null, assigned_to_name: null };
  let fail = false;
  let refresh = 1;
  let finishTake!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/assignment')) return new Promise<Response>((resolve) => { finishTake = resolve; });
    if (url.endsWith('/lead-facets')) return Response.json({ stage: [], assignee: [] });
    if (!url.includes('/leads?')) return Response.json([]);
    if (fail) return Response.json({ error: 'Refresh failed.' }, { status: 500 });
    return Response.json({ leads: [lead], total: 1, page: 1, pages: 1, summary: { total: 1 } });
  });
  // The row menu normally renders its contents into a portal.
  let take!: () => void;
  function inspectMenu(child: unknown) {
    if (Array.isArray(child)) child.forEach(inspectMenu);
    if (!isElement(child)) return;
    if (child.props['aria-label'] === 'Take ' + lead.name) take = child.props.onClick as () => void;
    inspectMenu(child.props.children);
  }
  const open = () => mountTree(
    () => h(Leads, {
      project: sampleProject, user, queue: false, initialQuery: 'assignee=none', refresh,
      notify: noop, onChange: () => { refresh++; }, onTraining: noop, detailId: null, detailTab: 'profile',
    }),
    {
      stopAt: (fn) => ['SavedViews', 'QualificationJob', 'ArchiveTools', 'ProjectScorecard'].includes(fn.name),
      onProps: (fn, props) => { if (fn.name === 'Menu') inspectMenu(props.children); },
    },
  );
  const first = open();
  await flush();
  const owner = () => textContent(findAll(first.getTree(), (n) => n.props['data-label'] === 'Owner')[0].children);
  assert.equal(owner(), 'Unassigned');
  take();
  assert.equal(owner(), user.name);
  finishTake(Response.json({ error: 'Already taken.' }, { status: 409 }));
  await flush();
  assert.equal(owner(), 'Unassigned');
  assert.match(textContent(first.getTree()), /Already taken/);
  // Once saved, the company stays taken on screen even before the list is read again.
  fail = true;
  take();
  finishTake(Response.json({}));
  await flush();
  first.rerender();
  assert.equal(owner(), user.name);
  await flush();
  assert.match(textContent(first.getTree()), /Refresh failed/);
  assert.equal(owner(), user.name);
  first.unmount();

  const back = open();
  t.after(() => back.unmount());
  const locked = () => findAll(back.getTree(), (n) => n.props['aria-label'] === 'Actions for ' + lead.name)[0].props.disabled;
  assert.match(textContent(back.getTree()), /Northwind Forgings Ltd/);
  assert.equal(locked(), true);
  assert.equal(findAll(back.getTree(), (n) => n.props.className === 'refresh-line').length, 1);
  await flush();
  assert.match(textContent(back.getTree()), /Refresh failed/);
  assert.equal(locked(), true);
  fail = false;
  const retry = findAll(back.getTree(), (n) => n.tag === 'button' && textContent(n.children) === 'Try again')[0];
  (retry.props.onClick as () => void)();
  await flush();
  assert.equal(locked(), false);
});

test('Sales and Library restore matching rows read-only and never reuse them for a different project', async (t) => {
  installBrowserStubs(t);
  forgetSeen();
  t.after(forgetSeen);
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/sales?')) return Response.json({
      counts: { new: 1 }, sales_people: [], open_count: 1,
      rows: [{ lead_id: 7, name: 'Sales Turbine', step: 'new', owner: null, waiting_minutes: 5 }],
    });
    if (url.endsWith('/lead-library/catalog')) return Response.json({ services: [] });
    if (url.endsWith('/jobs/active')) return Response.json({
      project_id: 1,
      job: {
        id: 4, status: 'READY', eligible: 2, fresh: 2, already_in_project: 0, ambiguous: 0,
        in_other_projects: 0, blocked_contacts: 0, overlaps: 0, preview: [{ name: 'Library Pumps' }],
      },
    });
    return Response.json([]);
  });
  const open = (project = sampleProject) => mountTree(
    () => h(RealReact.Fragment, null,
      h(SalesLeads, { project, user: sampleUser, refresh: 1, onChange: noop, notify: noop }),
      h(LeadLibrary, { project, user: sampleUser }),
    ),
    { stopAt: (fn) => fn.name === 'SavedViews' },
  );
  const first = open();
  await flush();
  first.unmount();
  const back = open();
  const controls = () => findAll(back.getTree(), (n) =>
    n.props['aria-label'] === 'Sales owner for Sales Turbine' ||
    (n.tag === 'button' && textContent(n.children) === 'Add 2 companies'),
  ).map((n) => n.props.disabled);
  assert.match(textContent(back.getTree()), /Library Pumps/);
  assert.deepEqual(controls(), [true, true]);
  await flush();
  assert.deepEqual(controls(), [false, false]);
  back.unmount();
  const reused = open({ ...sampleProject, created_at: '2026-12-24T00:00:00Z' });
  assert.doesNotMatch(textContent(reused.getTree()), /Sales Turbine|Library Pumps/);
  reused.unmount();
  const other = open({ ...sampleProject, id: 2 });
  assert.doesNotMatch(textContent(other.getTree()), /Sales Turbine|Library Pumps/);
  assert.equal(findAll(other.getTree(), (n) => n.props.className === 'skeleton skeleton-rows').length, 2);
  other.unmount();
});

test('held-open first GETs show title and loading feedback without false 0, (0), 0–0 of 0 or empty-state text', async (t) => {
  forgetSeen();
  installBrowserStubs(t);
  const origFetch = globalThis.fetch;
  globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const base = '/projects/1/leads/7';
  function HeldCompanyRecordHost() {
    const activity = useRecordActivity(base, 1, false);
    return h(
      RealReact.Fragment,
      null,
      h(CompanyProfile, {
        project: sampleProject,
        base,
        lead: sampleLead,
        user: sampleUser,
        brands: [],
        ready: true,
        readOnly: false,
        readOnlyTip: '',
        refreshKey: 1,
        research: {
          missing: [],
          outcome: null,
          running: false,
          busy: false,
          ready: true,
          onRun: noop,
          onQualify: noop,
        },
        checkPanelRef: { current: null },
        brandPanelRef: { current: null },
        afterContact: h(
          RealReact.Fragment,
          null,
          h(DealCard, {
            base,
            user: sampleUser,
            lead: sampleLead,
            refresh: 1,
            readOnly: false,
            onChanged: noop,
          }),
          h(RecordTasks, {
            tasks: activity.tasks,
            loadError: (activity as { tasksError?: string }).tasksError,
            onRetry: (activity as { reload?: () => void }).reload,
            loading: (activity as { tasksLoading?: boolean }).tasksLoading,
            user: sampleUser,
            lead: sampleLead,
            locked: false,
          } as Parameters<typeof RecordTasks>[0] & { loading?: boolean }),
        ),
        onTraining: noop,
        onTab: noop,
        onJumpCheck: noop,
        onLeadPatch: noop,
        onChanged: noop,
        onFocusReply: noop,
        onFocusCall: noop,
        notify: noop,
      }),
      h(RecordActivity, {
        lead: sampleLead,
        base,
        locked: false,
        onCall: noop,
        onChanged: noop,
        ...activity,
      }),
    );
  }

  const cases: Array<{
    name: string;
    element: () => RealReact.ReactNode;
    stopAt?: (fn: Function) => boolean;
    mustMatch: RegExp[];
    mustNotMatch: RegExp[];
    extraCheck?: (tree: VirtualChild[]) => void;
  }> = [
    {
      name: 'Leads (header, footer, AI agreement, summary counts)',
      element: () =>
        h(Leads, {
          project: sampleProject,
          user: sampleUser,
          notify: noop,
          onChange: noop,
          onTraining: noop,
          queue: false,
          detailId: null,
          detailTab: 'profile',
          refresh: 1,
        }),
      stopAt: (fn) =>
        fn.name === 'QualificationJob' ||
        fn.name === 'SavedViews' ||
        fn.name === 'ArchiveTools',
      mustMatch: [/Companies/, /Loading companies…/, /AI agreement/],
      mustNotMatch: [
        /\b0 companies\b/,
        /0\s*–\s*0 of 0/,
        /0 of 0/,
        /\(0\)/,
        /No companies match/,
        /No companies in this project/,
      ],
      extraCheck: (tree) => {
        const scValues = findAll(
          tree,
          (node) => typeof node.props.className === 'string' && node.props.className.includes('sc-cell-value'),
        ).map((node) => textContent(node.children));
        assert.ok(scValues.length >= 4, 'ScorecardStrip summary cells should render');
        for (const val of scValues) {
          assert.notEqual(val, '0', 'ScorecardStrip must not show 0 while loading');
        }
      },
    },
    {
      name: 'CompanyProfile Contacts, Deals, Tasks and RecordActivity',
      element: () => h(HeldCompanyRecordHost),
      stopAt: (fn) =>
        fn.name === 'CompanyDna' ||
        fn.name === 'CheckCompany' ||
        fn.name === 'CompanyWhatChanged' ||
        fn.name === 'ContactPlan' ||
        fn.name === 'BrandPanel' ||
        fn.name === 'NextAction' ||
        fn.name === 'CompanyWhatsApp' ||
        fn.name === 'CompanyAudit',
      mustMatch: [
        /Contacts/,
        /Loading contacts…/,
        /Deals/,
        /Loading deals…/,
        /Tasks/,
        /Loading tasks…/,
        /Loading activity…/,
      ],
      mustNotMatch: [
        /Contacts\s*\(\s*0\s*\)/,
        /Deals\s*\(\s*0\s*\)/,
        /Tasks\s*\(\s*0\s*\)/,
        /\(0\)/,
        /No activity yet/,
        /No deals yet/,
        /Give this company to Sales to add a deal/,
      ],
    },
    {
      name: 'CompanyActivity',
      element: () =>
        h(CompanyActivity, {
          base,
          lead: sampleLead,
          refreshKey: 1,
          onCrmSaved: noop,
          onTab: noop,
        }),
      stopAt: (fn) => fn.name === 'LeadComments',
      mustMatch: [/Loading activity…/],
      mustNotMatch: [/New company added/],
    },
    {
      name: 'Inbox (list, reading pane and triage pane)',
      element: () =>
        h(Inbox, {
          project: sampleProject,
          user: sampleUser,
          onChange: noop,
          notify: noop,
        }),
      mustMatch: [/Inbox/, /Loading replies…/],
      mustNotMatch: [
        /No replies waiting/,
        /Select a reply/,
        /\b0 waiting\b/,
        /\(0\)/,
        /Page 1 of/,
      ],
    },
    {
      name: 'SalesLeads',
      element: () =>
        h(SalesLeads, {
          project: sampleProject,
          user: sampleUser,
          refresh: 1,
          onChange: noop,
          notify: noop,
        }),
      mustMatch: [/Sales leads/, /Loading/i],
      mustNotMatch: [/\b0 open\b/, /\(0\)/, /Nothing here now/],
    },
    {
      name: 'MyTasks',
      element: () =>
        h(MyTasks, {
          project: sampleProject,
          readOnly: false,
          isManager: true,
          currentUserId: 1,
          refresh: 1,
        }),
      mustMatch: [/My tasks/, /Loading…/],
      mustNotMatch: [/\(0\)/, /No tasks in this view/],
    },
    {
      name: 'Calls',
      element: () =>
        h(Calls, {
          project: sampleProject,
          user: sampleUser,
          refresh: 1,
          notify: noop,
        }),
      mustMatch: [/Calls/, /Loading calls…/],
      mustNotMatch: [/\(0\)/, /No calls assigned/],
    },
    {
      name: 'OutboxPanel',
      element: () =>
        h(OutboxPanel, {
          projectId: 1,
          notify: noop,
        }),
      mustMatch: [/Loading outbox…/],
      mustNotMatch: [/\(0\)/, /No scheduled emails/],
    },
    {
      name: 'TemplateLibrary',
      element: () =>
        h(TemplateLibrary, {
          projectId: 1,
          isAdmin: true,
          currentUserId: 1,
          brands: [],
          notify: noop,
        }),
      mustMatch: [/Templates/, /Loading templates…/],
      mustNotMatch: [/\(0\)/, /No templates/],
    },
    {
      name: 'ApprovedAnswers',
      element: () =>
        h(ApprovedAnswers, {
          projectId: 1,
          canEdit: true,
        }),
      mustMatch: [/Approved answers/, /Loading/i],
      mustNotMatch: [/0 of 0/, /\(0\)/, /No answers/],
    },
    {
      name: 'Pipeline',
      element: () =>
        h(Pipeline, {
          project: sampleProject,
          user: sampleUser,
          refresh: 1,
        }),
      stopAt: (fn) => fn.name === 'SavedViews' || fn.name === 'ProjectScorecard',
      mustMatch: [/Pipeline/, /Loading/i],
      mustNotMatch: [/0\s*–\s*0 of 0/, /Showing 0 of 0/, /\(0\)/, /No companies/],
    },
    {
      name: 'Campaigns',
      element: () =>
        h(Campaigns, {
          project: sampleProject,
          user: sampleUser,
          refresh: 1,
          notify: noop,
        }),
      mustMatch: [/Campaigns/, /Loading campaigns/],
      mustNotMatch: [/\b0 campaigns\b/, /\(0\)/, /No campaigns yet/],
    },
    {
      name: 'InquiriesInbox',
      element: () =>
        h(InquiriesInbox, {
          projectId: 1,
          user: sampleUser,
        }),
      mustMatch: [/Loading inquiries/],
      mustNotMatch: [/\(0\)/, /No companies in/],
    },
    {
      name: 'Duplicates',
      element: () =>
        h(Duplicates, {
          projectId: 1,
          userRole: 'admin',
        }),
      mustMatch: [/Checking for possible duplicates…/],
      mustNotMatch: [/\(0\)/, /No possible duplicates/],
    },
    {
      name: 'Funnels',
      element: () =>
        h(Funnels, {
          project: sampleProject,
          user: sampleUser,
          notify: noop,
          onSettings: noop,
        }),
      mustMatch: [/Sequences/, /Loading/i],
      mustNotMatch: [/\(0\)/, /No sequences yet/],
    },
    {
      name: 'Mailbox',
      element: () =>
        h(Mailbox, {
          project: sampleProject,
          notify: noop,
        }),
      mustMatch: [/Mail/, /Loading/i],
      mustNotMatch: [/\b0 mailboxes\b/, /0\s*–\s*0 of 0/, /Page 1 of/, /No project mailboxes/],
      extraCheck: (tree) => {
        const mailboxHeadings = findAll(
          tree,
          (node) => node.tag === 'h2' && /Mailboxes/.test(textContent(node.children)),
        );
        assert.equal(mailboxHeadings.length, 1);
        assert.doesNotMatch(textContent(mailboxHeadings[0].children), /\b0\b/);
      },
    },
    {
      name: 'Training',
      element: () =>
        h(Training, {
          project: {
            ...sampleProject,
            active_version: 0,
            rubric: {
              summary: '',
              criteria: [],
              exclusions: [],
              questions: [],
              required_criteria: [],
              categories: [],
            },
          } as unknown as Project,
          user: sampleUser,
          onChange: noop,
          onEditProject: noop,
          notify: noop,
        }),
      stopAt: (fn) =>
        fn.name === 'QualificationJob' ||
        fn.name === 'SuggestedRules' ||
        fn.name === 'CheckOutcomes' ||
        fn.name === 'NotFitWeek',
      mustMatch: [/Source library/, /Loading source library…/, /Loading versions…/],
      mustNotMatch: [
        /Source library 0/,
        /No training sources yet/,
        /Your first published version will appear here/,
      ],
    },
    {
      name: 'Signals',
      element: () =>
        h(Signals, {
          project: sampleProject,
          admin: true,
        }),
      stopAt: (fn) => fn.name === 'SignalSources',
      mustMatch: [/Signals/, /Loading…/],
      mustNotMatch: [/\(0\)/, /No buying signals/],
    },
    {
      name: 'ResearchLog',
      element: () =>
        h(ResearchLog, {
          project: sampleProject,
          refresh: 1,
          activity: null,
        }),
      mustMatch: [/Research log/, /Loading the research log…/],
      mustNotMatch: [/\b0 entries shown\b/, /No research recorded yet/],
    },
    {
      name: 'DnaQuestionsSettings',
      element: () =>
        h(DnaQuestionsSettings, {
          projects: [sampleProject],
          notify: noop,
        }),
      mustMatch: [/DNA questions/, /Loading DNA questions…/],
      mustNotMatch: [/\b0 of \d+ active/],
    },
    {
      name: 'IncomingReplies',
      element: () =>
        h(IncomingReplies, {
          base,
          onSent: noop,
        }),
      mustMatch: [/Loading/i],
      mustNotMatch: [/No incoming|No linked incoming/i],
    },
    {
      name: 'MailboxesSettings',
      element: () =>
        h(MailboxesSettings, {
          projects: [sampleProject],
          notify: noop,
        }),
      mustMatch: [/Loading/i],
      mustNotMatch: [/\(0\)/, /No mailboxes/i],
    },
    {
      name: 'SuggestedRules',
      element: () =>
        h(SuggestedRules, {
          projectId: 1,
          projectRevision: 1,
          user: sampleUser,
          onApproved: noop,
          notify: noop,
        }),
      mustMatch: [/Loading/i],
      mustNotMatch: [/\(0\)/, /No rule suggestions|No suggested rules/i],
    },
    {
      name: 'AssignRules',
      element: () =>
        h(AssignRules, {
          projectId: 1,
        }),
      stopAt: (fn) => fn.name === 'DailyShare',
      mustMatch: [/Loading/i],
      mustNotMatch: [/\(0\)/, /No assignment rules/i],
    },
    {
      name: 'WebsiteForms',
      element: () =>
        h(WebsiteForms, {
          projectId: 1,
        }),
      mustMatch: [/Loading/i],
      mustNotMatch: [/\(0\)/, /No website forms/i],
    },
    {
      name: 'Today',
      element: () =>
        h(Today, {
          project: sampleProject,
          user: sampleUser,
          refresh: 1,
          onChange: noop,
          notify: noop,
        }),
      stopAt: (fn) => fn.name === 'TodayWhatChanged' || fn.name === 'NextAction',
      mustMatch: [/Loading/i],
      mustNotMatch: [/\(0\)/, /Nothing waiting/i],
    },
    {
      name: 'TodayWhatChanged',
      element: () => h(TodayWhatChanged, { projectId: 1, kind: 'manager' }),
      mustMatch: [/Loading/i],
      mustNotMatch: [/Nothing changed|No changes/i],
    },
    {
      name: 'AuditLog',
      element: () => h(AuditLog, { projects: [sampleProject] }),
      mustMatch: [/Audit history/, /Loading audit history…/],
      mustNotMatch: [/0 events/, /No audit events/i],
    },
    {
      name: 'AssistantQuality',
      element: () => h(AssistantQuality),
      mustMatch: [/Assistant quality/, /Loading assistant quality…/],
      mustNotMatch: [/No assistant/i],
    },
  ];

  for (const entry of cases) {
    const mounted = mountTree(
      () => h(ViewAsContext.Provider, { value: viewAsValue() }, entry.element()),
      entry.stopAt ? { stopAt: entry.stopAt } : undefined,
    );
    await flush();
    const text = textContent(mounted.getTree());
    for (const expected of entry.mustMatch) {
      assert.match(text, expected, `${entry.name}: expected ${expected} in "${text}"`);
    }
    for (const forbidden of entry.mustNotMatch) {
      assert.doesNotMatch(text, forbidden, `${entry.name}: forbidden ${forbidden} found in "${text}"`);
    }
    entry.extraCheck?.(mounted.getTree());
    mounted.unmount();
  }

  // Notifications bell menu opened while GET /notifications is still held open
  const notifMount = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() }, h(Notifications, { refresh: 1 })),
  );
  await flush();
  const bellBtn = findAll(
    notifMount.getTree(),
    (node) => node.tag === 'button' && node.props['aria-label'] === 'Notifications',
  )[0];
  assert.ok(bellBtn, 'Notifications bell button should exist');
  (bellBtn.props.onClick as () => void)();
  await flush();
  const notifText = textContent(notifMount.getTree());
  assert.match(notifText, /Loading updates…/);
  assert.doesNotMatch(notifText, /No updates yet/);
  notifMount.unmount();
});

test('project or tab switch with held-open GET shows no false zero or empty state, while same-view refresh keeps rows', async (t) => {
  installBrowserStubs(t);
  let holdRequests = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (holdRequests) return new Promise<Response>(() => {});
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/lead-facets')) {
      return new Response(
        JSON.stringify({
          industry: [],
          country: [],
          city: [],
          assignee: [],
          creator: [],
          service_fit: [],
          stage: [{ value: 'QUALIFIED', count: 1 }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/decision-insights')) {
      return new Response(
        JSON.stringify([{ recommendation: 'QUALIFIED', choice: 'QUALIFIED', total: 1 }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/scorecard')) {
      return new Response(
        JSON.stringify({
          tz: 'UTC',
          by: 'none',
          targets: {
            contacts: 120,
            reply_rate: 4,
            positive: 10,
            audits: 10,
            calls_booked: 6,
            proposals: 3,
            wins: 1,
            bounce_rate: 2,
          },
          weeks: [
            {
              start: '2026-12-21',
              end: '2026-12-27',
              total: {
                contacts: 5,
                emails: 5,
                emailed: 5,
                replied: 1,
                reply_rate: 20,
                positive: 1,
                audits: 0,
                calls_booked: 1,
                calls_held: 1,
                proposals: 1,
                wins: 0,
                bounced: 0,
                bounce_rate: 0,
              },
              rows: [],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/incoming')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/leads')) {
      return new Response(
        JSON.stringify({
          leads: [sampleLead],
          total: 1,
          page: 1,
          pages: 1,
          summary: {
            total: 1,
            raw: 0,
            qualified: 1,
            needs_review: 0,
            requalify: 0,
            not_qualified: 0,
            potential_partners: 0,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/inbox')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 41,
              lead_id: 7,
              company: 'Northwind Forgings Ltd',
              assigned_to: 1,
              owner_name: 'Test Manager',
              from_name: 'Maren',
              from_email: 'maren@northwind-forgings.example',
              subject: 'Re: Intro',
              snippet: 'Interested in talking',
              received_at: '2026-12-24T10:00:00Z',
              wait_label: '5m',
              late: false,
              reply_category: 'INTERESTED',
              ooo_return_date: null,
              handed_off: false,
            },
          ],
          total: 1,
          page: 1,
          target: { minutes: 120 },
          counts: { waiting: 1, interested: 1, all: 1 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/templates')) {
      return new Response(
        JSON.stringify({
          templates: [
            {
              id: 9,
              project_id: 1,
              name: 'Warm Intro Template',
              subject: 'Hello',
              body: 'Hi there',
              status: 'APPROVED',
              purpose: 'FIRST_CONTACT',
              availability: 'project',
              revision: 1,
              brand_id: null,
              brand_name: null,
              service: null,
              first_email_blocked: false,
              first_email_problems: [],
              created_by_id: 1,
              created_by_name: 'Test Manager',
              approved_by_name: 'Test Manager',
              updated_at: '2026-12-24T10:00:00Z',
            },
          ],
          merge_fields: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/snippets')) {
      return new Response(JSON.stringify({ snippets: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  // 1. Leads project switch holds GET open: no stale row and no false zero
  let currentProject = sampleProject;
  const leadsMount = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(Leads, {
          project: currentProject,
          user: sampleUser,
          notify: noop,
          onChange: noop,
          onTraining: noop,
          queue: false,
          detailId: null,
          detailTab: 'profile',
          refresh: 1,
        }),
      ),
    {
      stopAt: (fn) =>
        fn.name === 'QualificationJob' ||
        fn.name === 'SavedViews' ||
        fn.name === 'ArchiveTools',
    },
  );
  await flush();
  assert.match(textContent(leadsMount.getTree()), /1 company/);
  assert.match(textContent(leadsMount.getTree()), /Northwind Forgings Ltd/);

  holdRequests = true;
  currentProject = { ...sampleProject, id: 2, name: 'Second Project' };
  leadsMount.rerender();
  await flush();
  const switchedLeadsText = textContent(leadsMount.getTree());
  assert.match(switchedLeadsText, /Loading companies…/);
  assert.doesNotMatch(switchedLeadsText, /Northwind Forgings Ltd/);
  assert.doesNotMatch(switchedLeadsText, /\b[01] companies?\b/);
  assert.doesNotMatch(switchedLeadsText, /0\s*–\s*0 of 0|1\s*–\s*1 of 1/);
  assert.doesNotMatch(switchedLeadsText, /0 of 0 reviewed checks|1 of 1 reviewed checks/);
  leadsMount.unmount();

  // 2. Inbox tab switch holds GET open: reading pane does not say empty or Select a reply
  holdRequests = false;
  const inboxMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(Inbox, {
        project: sampleProject,
        user: sampleUser,
        onChange: noop,
        notify: noop,
      }),
    ),
  );
  await flush();
  assert.match(textContent(inboxMount.getTree()), /Northwind Forgings Ltd/);

  holdRequests = true;
  const interestedTab = findAll(
    inboxMount.getTree(),
    (node) =>
      node.tag === 'button' &&
      /Interested/.test(textContent(node.children)) &&
      typeof node.props.onClick === 'function',
  )[0];
  assert.ok(interestedTab, 'Interested tab button should exist');
  (interestedTab.props.onClick as () => void)();
  await flush();
  const switchedInboxText = textContent(inboxMount.getTree());
  assert.match(switchedInboxText, /Loading replies…/);
  assert.doesNotMatch(switchedInboxText, /No replies in this view|No replies waiting/);
  assert.doesNotMatch(switchedInboxText, /Select a reply/);
  inboxMount.unmount();

  // 3. TemplateLibrary project switch clears stale rows without empty state while loading
  holdRequests = false;
  let tplProjectId = 1;
  const tplMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(TemplateLibrary, {
        projectId: tplProjectId,
        isAdmin: true,
        currentUserId: 1,
        brands: [],
        notify: noop,
      }),
    ),
  );
  await flush();
  assert.match(textContent(tplMount.getTree()), /Warm Intro Template/);

  holdRequests = true;
  tplProjectId = 2;
  tplMount.rerender();
  await flush();
  const switchedTplText = textContent(tplMount.getTree());
  assert.match(switchedTplText, /Loading templates…/);
  assert.doesNotMatch(switchedTplText, /Warm Intro Template/);
  assert.doesNotMatch(switchedTplText, /No templates/);
  tplMount.unmount();
});

test('true empty answers still show zero counts and empty-state text', async (t) => {
  installBrowserStubs(t);
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/send-gate')) return Response.json({ pending: [] });
    if (url.includes('/lead-facets')) {
      return new Response(
        JSON.stringify({
          industry: [],
          country: [],
          city: [],
          assignee: [],
          creator: [],
          service_fit: [],
          stage: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/decision-insights')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/scorecard/revenue-targets')) {
      return new Response(JSON.stringify({ month: '2026-12', targets: [], currencies: ['USD'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/scorecard')) {
      return new Response(
        JSON.stringify({
          tz: 'UTC',
          by: 'none',
          targets: {
            contacts: 120,
            reply_rate: 4,
            positive: 10,
            audits: 10,
            calls_booked: 6,
            proposals: 3,
            wins: 1,
            bounce_rate: 2,
          },
          weeks: [
            {
              start: '2026-12-21',
              end: '2026-12-27',
              total: {
                contacts: 0,
                emails: 0,
                emailed: 0,
                replied: 0,
                reply_rate: null,
                positive: 0,
                audits: 0,
                calls_booked: 0,
                calls_held: 0,
                proposals: 0,
                wins: 0,
                bounced: 0,
                bounce_rate: null,
              },
              rows: [],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/research-profile')) {
      return new Response(
        JSON.stringify({
          citations: [],
          contacts: [],
          runs: [],
          roles_sought: { categories: [], phrases: [] },
          history: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/deal-fields')) {
      return new Response(
        JSON.stringify({
          has_handoff: false,
          owner_id: null,
          opportunities: [],
          history: [],
          updated_at: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/tasks') || url.includes('/contact-plan') || url.endsWith('/intake') || url.endsWith('/incoming')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/projects/1/leads?')) {
      return new Response(
        JSON.stringify({
          leads: [],
          total: 0,
          page: 1,
          pages: 1,
          summary: {
            total: 0,
            raw: 0,
            qualified: 0,
            needs_review: 0,
            requalify: 0,
            not_qualified: 0,
            potential_partners: 0,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/inbox')) {
      return new Response(
        JSON.stringify({
          items: [],
          total: 0,
          page: 1,
          target: { minutes: 120 },
          counts: { waiting: 0, interested: 0, all: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/projects/1/sales?')) {
      return new Response(
        JSON.stringify({
          rows: [],
          counts: { new: 0, schedule: 0, call: 0, offer: 0, later: 0, closed: 0 },
          open_count: 0,
          sales_people: [],
          working_hours: {
            days: [1, 2, 3, 4, 5],
            start_hour: 9,
            end_hour: 18,
            time_zone: 'UTC',
            answer_within_minutes: 60,
          },
          currencies: ['USD'],
          today: '2026-12-25',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url === '/api/projects/1') {
      return new Response(JSON.stringify({ sources: [], versions: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/training/uploads') || url.endsWith('/training/duplicates') || url.endsWith('/training/analyses')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/training/graph')) {
      return new Response(JSON.stringify({ nodes: [], links: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/research-log')) {
      return new Response(JSON.stringify({ entries: [], next_before: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/dna-questions')) {
      return new Response(JSON.stringify({ questions: [], limit: 12 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/notifications')) {
      return new Response(JSON.stringify({ unread: 0, items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  // Leads empty answer
  const leadsMount = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(Leads, {
          project: sampleProject,
          user: sampleUser,
          notify: noop,
          onChange: noop,
          onTraining: noop,
          queue: false,
          detailId: null,
          detailTab: 'profile',
          refresh: 1,
        }),
      ),
    {
      stopAt: (fn) =>
        fn.name === 'QualificationJob' ||
        fn.name === 'SavedViews' ||
        fn.name === 'ArchiveTools',
    },
  );
  await flush();
  const emptyLeadsText = textContent(leadsMount.getTree());
  assert.match(emptyLeadsText, /\b0 companies\b/);
  assert.match(emptyLeadsText, /0\s*–\s*0 of 0 companies/);
  assert.match(emptyLeadsText, /AI agreement · 0 of 0 reviewed checks/);
  leadsMount.unmount();

  // CompanyProfile + DealCard + RecordTasks + RecordActivity empty answer
  const base = '/projects/1/leads/7';
  function EmptyRecordHost() {
    const activity = useRecordActivity(base, 1, false);
    return h(
      RealReact.Fragment,
      null,
      h(CompanyProfile, {
        project: sampleProject,
        base,
        lead: sampleLead,
        user: sampleUser,
        brands: [],
        ready: true,
        readOnly: false,
        readOnlyTip: '',
        refreshKey: 1,
        research: {
          missing: [],
          outcome: null,
          running: false,
          busy: false,
          ready: true,
          onRun: noop,
          onQualify: noop,
        },
        checkPanelRef: { current: null },
        brandPanelRef: { current: null },
        afterContact: h(
          RealReact.Fragment,
          null,
          h(DealCard, {
            base,
            user: sampleUser,
            lead: sampleLead,
            refresh: 1,
            readOnly: false,
            onChanged: noop,
          }),
          h(RecordTasks, {
            tasks: activity.tasks,
            loadError: (activity as { tasksError?: string }).tasksError,
            onRetry: (activity as { reload?: () => void }).reload,
            loading: (activity as { tasksLoading?: boolean }).tasksLoading,
            user: sampleUser,
            lead: sampleLead,
            locked: false,
          } as Parameters<typeof RecordTasks>[0] & { loading?: boolean }),
        ),
        onTraining: noop,
        onTab: noop,
        onJumpCheck: noop,
        onLeadPatch: noop,
        onChanged: noop,
        onFocusReply: noop,
        onFocusCall: noop,
        notify: noop,
      }),
      h(RecordActivity, {
        lead: sampleLead,
        base,
        locked: false,
        onCall: noop,
        onChanged: noop,
        ...activity,
      }),
    );
  }
  const recordMount = mountTree(
    () => h(ViewAsContext.Provider, { value: viewAsValue() }, h(EmptyRecordHost)),
    {
      stopAt: (fn) =>
        fn.name === 'CompanyDna' ||
        fn.name === 'CheckCompany' ||
        fn.name === 'CompanyWhatChanged' ||
        fn.name === 'ContactPlan' ||
        fn.name === 'BrandPanel' ||
        fn.name === 'NextAction' ||
        fn.name === 'CompanyWhatsApp' ||
        fn.name === 'CompanyAudit',
    },
  );
  await flush();
  const emptyRecordText = textContent(recordMount.getTree());
  assert.match(emptyRecordText, /Contacts\s*\(\s*0\s*\)/);
  assert.match(emptyRecordText, /Deals\s*\(\s*0\s*\)/);
  assert.match(emptyRecordText, /Tasks\s*\(\s*0\s*\)/);
  assert.match(emptyRecordText, /Give this company to Sales to add a deal\./);
  assert.match(emptyRecordText, /No activity yet/);
  recordMount.unmount();

  // Inbox empty answer
  const inboxMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(Inbox, {
        project: sampleProject,
        user: sampleUser,
        onChange: noop,
        notify: noop,
      }),
    ),
  );
  await flush();
  const emptyInboxText = textContent(inboxMount.getTree());
  assert.match(emptyInboxText, /\b0 waiting\b/);
  assert.match(emptyInboxText, /No replies waiting\./);
  inboxMount.unmount();

  // SalesLeads empty answer
  const salesMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(SalesLeads, {
        project: sampleProject,
        user: sampleUser,
        refresh: 1,
        onChange: noop,
        notify: noop,
      }),
    ),
  );
  await flush();
  const emptySalesText = textContent(salesMount.getTree());
  assert.match(emptySalesText, /\b0 open\b/);
  assert.match(emptySalesText, /Nothing here now/);
  salesMount.unmount();

  // Training, ResearchLog, DnaQuestionsSettings and Notifications empty answers
  const trainMount = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(Training, {
          project: {
            ...sampleProject,
            active_version: 0,
            rubric: {
              summary: '',
              criteria: [],
              exclusions: [],
              questions: [],
              required_criteria: [],
              categories: [],
            },
          } as unknown as Project,
          user: sampleUser,
          onChange: noop,
          onEditProject: noop,
          notify: noop,
        }),
      ),
    {
      stopAt: (fn) =>
        fn.name === 'QualificationJob' ||
        fn.name === 'SuggestedRules' ||
        fn.name === 'CheckOutcomes' ||
        fn.name === 'NotFitWeek',
    },
  );
  await flush();
  const emptyTrainText = textContent(trainMount.getTree());
  assert.match(emptyTrainText, /Source library 0/);
  assert.match(emptyTrainText, /No training sources yet/);
  assert.match(emptyTrainText, /Your first published version will appear here\./);
  trainMount.unmount();

  const logMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(ResearchLog, { project: sampleProject, refresh: 1, activity: null }),
    ),
  );
  await flush();
  const emptyLogText = textContent(logMount.getTree());
  assert.match(emptyLogText, /\b0 entries shown\b/);
  assert.match(emptyLogText, /No research recorded yet/);
  logMount.unmount();

  const dnaQMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(DnaQuestionsSettings, { projects: [sampleProject], notify: noop }),
    ),
  );
  await flush();
  assert.match(textContent(dnaQMount.getTree()), /0 of 12 active/);
  dnaQMount.unmount();

  const notifMount = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() }, h(Notifications, { refresh: 1 })),
  );
  await flush();
  const bellBtn = findAll(
    notifMount.getTree(),
    (node) => node.tag === 'button' && node.props['aria-label'] === 'Notifications',
  )[0];
  (bellBtn.props.onClick as () => void)();
  await flush();
  assert.match(textContent(notifMount.getTree()), /No updates yet/);
  notifMount.unmount();
});

test('Page-loading review 1: Companies keeps selection and open bulk dialog ids across refresh, prunes removed rows from actions, resets dialog flags on close, and clears on scope change', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

  const secondLead = {
    ...sampleLead,
    id: 8,
    name: 'Southwind Pumps GmbH',
    website: 'https://southwind-pumps.example',
  } as unknown as Lead;
  let visibleLeads: Lead[] = [sampleLead, secondLead];
  let failLeads = false;
  let qualifiedPostedIds: number[] = [];

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    if (url.endsWith('/leads/qualify-many') && method === 'POST') {
      const parsed = JSON.parse(String(init?.body || '{}')) as { ids: number[] };
      qualifiedPostedIds = parsed.ids;
      return new Response(JSON.stringify({ qualified: parsed.ids.length, skipped: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/projects/1/leads?')) {
      if (failLeads) {
        return new Response(JSON.stringify({ error: 'Restarting.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          leads: visibleLeads,
          total: visibleLeads.length,
          page: 1,
          pages: 1,
          summary: {
            total: visibleLeads.length,
            raw: 0,
            qualified: visibleLeads.length,
            needs_review: 0,
            requalify: 0,
            not_qualified: 0,
            potential_partners: 0,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/lead-facets')) {
      return new Response(JSON.stringify({ stage: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  let bulkDialogOpen = false;
  let bulkDialogProps = null as Record<string, unknown> | null;
  let enrollDialogOpen = false;
  let enrollDialogProps = null as Record<string, unknown> | null;
  let refreshProp = 1;

  const mounted = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(Leads, {
          project: sampleProject,
          user: sampleUser,
          notify: noop,
          onChange: noop,
          onTraining: noop,
          queue: false,
          detailId: null,
          detailTab: 'profile',
          refresh: refreshProp,
        }),
      ),
    {
      stopAt: (fn) =>
        fn.name === 'BulkEmailDrafts' ||
        fn.name === 'EnrollmentPicker' ||
        fn.name === 'QualificationJob' ||
        fn.name === 'SavedViews' ||
        fn.name === 'ProjectScorecard' ||
        fn.name === 'DecisionInsights' ||
        fn.name === 'ArchiveTools',
      onMount: (fn, props) => {
        if (fn.name === 'BulkEmailDrafts') {
          bulkDialogOpen = true;
          bulkDialogProps = props;
        }
        if (fn.name === 'EnrollmentPicker') {
          enrollDialogOpen = true;
          enrollDialogProps = props;
        }
      },
      onProps: (fn, props) => {
        if (fn.name === 'BulkEmailDrafts') bulkDialogProps = props;
        if (fn.name === 'EnrollmentPicker') enrollDialogProps = props;
      },
      onUnmount: (fn) => {
        if (fn.name === 'BulkEmailDrafts') bulkDialogOpen = false;
        if (fn.name === 'EnrollmentPicker') enrollDialogOpen = false;
      },
    },
  );
  t.after(() => mounted.unmount());
  await flush();

  const tickRow = (label: string, checked: boolean) => {
    const box = findAll(
      mounted.getTree(),
      (n) => n.tag === 'input' && n.props.type === 'checkbox' && n.props['aria-label'] === label,
    )[0];
    assert.ok(box, `checkbox ${label} exists`);
    (box.props.onChange as (e: { target: { checked: boolean } }) => void)({
      target: { checked },
    });
  };

  tickRow('Select Northwind Forgings Ltd', true);
  tickRow('Select Southwind Pumps GmbH', true);
  assert.match(textContent(mounted.getTree()), /2 selected/);

  const draftBtn = findAll(
    mounted.getTree(),
    (n) => n.tag === 'button' && /Draft emails with AI/.test(textContent(n.children)),
  )[0];
  (draftBtn.props.onClick as () => void)();
  assert.equal(bulkDialogOpen, true);
  assert.deepEqual(bulkDialogProps?.leadIds, [7, 8]);

  // Background refresh removes company 7 from the shown list:
  // open dialog stays mounted with [7, 8], while list selection prunes to [8]
  visibleLeads = [secondLead];
  refreshProp = 2;
  mounted.rerender();
  await flush();

  assert.equal(bulkDialogOpen, true, 'BulkEmailDrafts stays mounted across refresh');
  assert.deepEqual(bulkDialogProps?.leadIds, [7, 8], 'BulkEmailDrafts keeps original leadIds');
  assert.match(textContent(mounted.getTree()), /1 selected/, 'remaining row stays ticked');

  // Closing BulkEmailDrafts sets batchDrafting false so re-ticking does not pop it back open
  (bulkDialogProps?.onClose as () => void)();
  assert.equal(bulkDialogOpen, false);

  // Acting from the toolbar never includes company 7 which is no longer in the list shown
  const qualifyBtn = findAll(
    mounted.getTree(),
    (n) => n.tag === 'button' && textContent(n.children) === 'Qualify',
  )[0];
  await (qualifyBtn.props.onClick as () => Promise<void>)();
  await flush();
  assert.deepEqual(qualifiedPostedIds, [8]);
  assert.equal(bulkDialogOpen, false);

  // Open EnrollmentPicker, fail a refresh, verify it stays open with [8], and closes cleanly
  tickRow('Select Southwind Pumps GmbH', true);
  const enrollBtn = findAll(
    mounted.getTree(),
    (n) => n.tag === 'button' && /Add to funnel/.test(textContent(n.children)),
  )[0];
  (enrollBtn.props.onClick as () => void)();
  assert.equal(enrollDialogOpen, true);
  assert.deepEqual(enrollDialogProps?.leadIds, [8]);

  failLeads = true;
  refreshProp = 3;
  mounted.rerender();
  await flush();
  assert.equal(enrollDialogOpen, true, 'EnrollmentPicker stays open across failed refresh');
  assert.deepEqual(enrollDialogProps?.leadIds, [8]);
  assert.match(textContent(mounted.getTree()), /1 selected/);

  (enrollDialogProps?.onClose as () => void)();
  assert.equal(enrollDialogOpen, false);

  // Changing search clears selection immediately
  failLeads = false;
  const searchInput = findAll(
    mounted.getTree(),
    (n) => n.tag === 'input' && n.props['aria-label'] === 'Search companies',
  )[0];
  (searchInput.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: 'turbine' },
  });
  t.mock.timers.tick(250);
  await flush();
  assert.doesNotMatch(textContent(mounted.getTree()), /\d+ selected/);
  mounted.unmount();
  t.mock.timers.reset();
});

test('Page-loading review 2: App shows exactly one projects error with Try again on every address when /api/projects fails and nothing is shown', async (t) => {
  installBrowserStubs(t, '#projects/1/leads');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let failProjects = true;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('/api/projects')) {
      if (failProjects) {
        return new Response(
          JSON.stringify({ error: 'IMT is restarting. Please wait a moment and try again.' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify([sampleProject]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/onboarding')) {
      if (failProjects) {
        return new Response(JSON.stringify({ error: 'IMT is restarting.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ complete: true, steps: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/users')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  for (const hash of ['#projects/1/leads', '#settings', '#welcome', '#projects', '#today']) {
    window.location.hash = hash;
    const mounted = mountTree(
      () => h(App, { user: sampleUser, onGuideMode: noop, onLogout: async () => {} }),
      {
        stopAt: (fn) =>
          fn.name === 'AnalysisIndicator' ||
          fn.name === 'Notifications' ||
          fn.name === 'FestiveSlot' ||
          fn.name === 'UpdateNotice' ||
          fn.name === 'TaskDock',
      },
    );
    t.after(() => mounted.unmount());
    await flush();

    const mainEl = findAll(mounted.getTree(), (n) => n.tag === 'main')[0];
    assert.ok(mainEl, `main exists on ${hash}`);
    assert.match(textContent(mainEl.children), /Could not load projects\./, `error shown in <main> on ${hash}`);
    const retryInMain = findAll(
      mainEl.children,
      (n) => n.tag === 'button' && textContent(n.children) === 'Try again',
    );
    assert.equal(retryInMain.length, 1, `exactly one Try again button in <main> on ${hash}`);

    const allAlerts = findAll(mounted.getTree(), (n) => n.props.role === 'alert');
    assert.equal(allAlerts.length, 1, `exactly one error message across the whole page on ${hash}`);
    assert.doesNotMatch(textContent(mounted.getTree()), /No projects yet/i);

    if (hash === '#today') {
      failProjects = false;
      (retryInMain[0].props.onClick as () => void)();
      await flush();
      assert.doesNotMatch(textContent(mounted.getTree()), /Could not load projects\./);
    }
    mounted.unmount();
  }
  t.mock.timers.reset();
});

test('Page-loading review 3: LeadDetail shows not available without spinner on 404 or 403, and offers Try again on other failures', async (t) => {
  installBrowserStubs(t);
  let detailStatus = 404;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === '/api/projects/1/leads/7') {
      if (detailStatus === 200) {
        return new Response(JSON.stringify(sampleLead), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          error:
            detailStatus === 500
              ? 'IMT is restarting. Please wait a moment and try again.'
              : 'Lead not found.',
        }),
        { status: detailStatus, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/projects/1/leads?')) {
      return new Response(
        JSON.stringify({
          leads: [],
          total: 0,
          page: 1,
          pages: 1,
          summary: {
            total: 0,
            raw: 0,
            qualified: 0,
            needs_review: 0,
            requalify: 0,
            not_qualified: 0,
            potential_partners: 0,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/lead-facets')) {
      return new Response(JSON.stringify({ stage: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const mountDetail = () =>
    mountTree(
      () =>
        h(
          ViewAsContext.Provider,
          { value: viewAsValue() },
          h(Leads, {
            project: sampleProject,
            user: sampleUser,
            notify: noop,
            onChange: noop,
            onTraining: noop,
            queue: false,
            detailId: 7,
            detailTab: 'profile',
            refresh: 1,
          }),
        ),
      {
        stopAt: (fn) =>
          fn.name === 'QualificationJob' ||
          fn.name === 'SavedViews' ||
          fn.name === 'ProjectScorecard' ||
          fn.name === 'DecisionInsights' ||
          fn.name === 'ArchiveTools' ||
          fn.name === 'CompanyProfile',
      },
    );

  for (const code of [404, 403]) {
    detailStatus = code;
    const mounted = mountDetail();
    t.after(() => mounted.unmount());
    await flush();
    const detailNode = findAll(mounted.getTree(), (n) => n.props.className === 'lead-detail')[0];
    const txt = textContent(detailNode.children);
    assert.match(txt, /not available/i);
    assert.doesNotMatch(txt, /Loading research…/);
    assert.doesNotMatch(textContent(mounted.getTree()), /Loading company…/);
    assert.equal(
      findAll(detailNode.children, (n) => n.tag === 'button' && textContent(n.children) === 'Try again').length,
      0,
    );
    mounted.unmount();
  }

  detailStatus = 500;
  const mounted = mountDetail();
  t.after(() => mounted.unmount());
  await flush();
  const detailNode = findAll(mounted.getTree(), (n) => n.props.className === 'lead-detail')[0];
  assert.match(textContent(detailNode.children), /Could not load company\./);
  assert.doesNotMatch(textContent(detailNode.children), /Loading research…/);
  const retryBtn = findAll(
    detailNode.children,
    (n) => n.tag === 'button' && textContent(n.children) === 'Try again',
  )[0];
  assert.ok(retryBtn, 'Try again button offered on 500 failure');

  detailStatus = 200;
  (retryBtn.props.onClick as () => void)();
  await flush();
  assert.match(textContent(mounted.getTree()), /Northwind Forgings Ltd/);
  mounted.unmount();
});

test('Page-loading review 4: Mailbox refreshes the open folder when clicked and keeps messages on screen', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

  let inboxGets = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/mailboxes')) {
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/mailbox?folder=inbox')) {
      inboxGets++;
      const items =
        inboxGets === 1
          ? [
              {
                id: 1,
                kind: 'in',
                company: 'Rotor GmbH',
                address: 'a@b.com',
                subject: 'Hi',
                timestamp: '2026-12-10T00:00:00Z',
                status: 'UNREAD',
              },
            ]
          : [
              {
                id: 1,
                kind: 'in',
                company: 'Rotor GmbH',
                address: 'a@b.com',
                subject: 'Hi',
                timestamp: '2026-12-10T00:00:00Z',
                status: 'UNREAD',
              },
              {
                id: 2,
                kind: 'in',
                company: 'Stator AG',
                address: 'c@d.com',
                subject: 'Quote',
                timestamp: '2026-12-11T00:00:00Z',
                status: 'UNREAD',
              },
            ];
      return new Response(
        JSON.stringify({
          counts: { inbox: items.length, sent: 0, outbox: 0, drafts: 0 },
          total: items.length,
          page: 1,
          pages: 1,
          earlier: 0,
          items,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const mounted = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() }, h(Mailbox, { project: sampleProject, notify: noop })),
  );
  t.after(() => mounted.unmount());
  t.mock.timers.tick(200);
  await flush();
  assert.equal(inboxGets, 1);
  assert.match(textContent(mounted.getTree()), /Rotor GmbH/);

  const inboxFolderBtn = findAll(
    mounted.getTree(),
    (n) => n.tag === 'button' && /^Inbox\b/.test(textContent(n.children)),
  )[0];
  (inboxFolderBtn.props.onClick as () => void)();

  // Immediately while refresh is pending, existing messages and counts stay visible
  assert.match(textContent(mounted.getTree()), /Rotor GmbH/);
  assert.doesNotMatch(textContent(mounted.getTree()), /Connect an inbox on a mailbox/);
  assert.match(textContent(inboxFolderBtn.children), /Inbox\s+1/);

  // Once the refresh timer fires, the folder fetches fresh messages
  t.mock.timers.tick(200);
  await flush();
  assert.equal(inboxGets, 2);
  assert.match(textContent(mounted.getTree()), /Rotor GmbH/);
  assert.match(textContent(mounted.getTree()), /Stator AG/);
  mounted.unmount();
  t.mock.timers.reset();
});

test('Page-loading review 5: Duplicates aborts superseded filter requests via startRequest/endRequest so late answers never overwrite newer state', async (t) => {
  installBrowserStubs(t);
  let releaseIncludeLater: () => void = noop;
  const pairPayload = {
    later_count: 2,
    pairs: [
      {
        reasons: ['Same website'],
        lead_a: { id: 1, name: 'Alpha Valves GmbH', stage: 'NEW', other_projects: [] },
        lead_b: { id: 2, name: 'Alpha Valves Ltd', stage: 'NEW', other_projects: [] },
      },
    ],
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('include_later=1')) {
      await new Promise<void>((resolve) => {
        releaseIncludeLater = resolve;
      });
      return new Response(JSON.stringify(pairPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify(pairPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    releaseIncludeLater();
    globalThis.fetch = origFetch;
  });

  const mounted = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() }, h(Duplicates, { projectId: 1, userRole: 'admin' })),
  );
  t.after(() => mounted.unmount());
  await flush();
  assert.match(textContent(mounted.getTree()), /Alpha Valves GmbH/);

  const toggle = () =>
    findAll(mounted.getTree(), (n) => n.tag === 'input' && n.props.type === 'checkbox')[0];
  (toggle().props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: true },
  });
  await flush();
  (toggle().props.onChange as (e: { target: { checked: boolean } }) => void)({
    target: { checked: false },
  });
  await flush();
  assert.match(textContent(mounted.getTree()), /Alpha Valves GmbH/);

  // Late completion of the superseded include_later=1 request must be ignored
  releaseIncludeLater();
  await flush();
  const finalTxt = textContent(mounted.getTree());
  assert.match(finalTxt, /Alpha Valves GmbH/);
  assert.doesNotMatch(finalTxt, /No possible duplicates found in this project\./);
  mounted.unmount();
});

test('Page-loading review 6: ProjectScorecard shows – whenever unloaded or failed with Try again, scopes by breakdown, and ScorecardTodayLine keeps loaded data on failed refresh', async (t) => {
  installBrowserStubs(t);
  let failScorecard = true;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    if (failScorecard) {
      return new Response(JSON.stringify({ error: 'Database restarting.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        tz: 'UTC',
        by: 'none',
        targets: {
          contacts: 120,
          reply_rate: 4,
          positive: 10,
          audits: 10,
          calls_booked: 6,
          proposals: 3,
          wins: 1,
          bounce_rate: 2,
        },
        weeks: [
          {
            start: '2026-12-21',
            end: '2026-12-27',
            total: {
              contacts: 9,
              emails: 9,
              emailed: 9,
              replied: 2,
              reply_rate: 22,
              positive: 2,
              audits: 0,
              calls_booked: 1,
              calls_held: 1,
              proposals: 1,
              wins: 0,
              bounced: 0,
              bounce_rate: 0,
            },
            rows: [{ key: 'only-none-row', label: 'Whole project row', total: { contacts: 9, emails: 9, emailed: 9, replied: 2, reply_rate: 22, positive: 2, audits: 0, calls_booked: 1, calls_held: 1, proposals: 1, wins: 0, bounced: 0, bounce_rate: 0 } }],
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const scMount = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() }, h(ProjectScorecard, { projectId: 1, userRole: 'admin', initialOpen: true })),
  );
  t.after(() => scMount.unmount());
  await flush();

  const cellValues = () =>
    findAll(
      scMount.getTree(),
      (n) => typeof n.props.className === 'string' && n.props.className.includes('sc-cell-value'),
    ).map((n) => textContent(n.children));

  assert.deepEqual(cellValues(), ['–', '–', '–', '–']);
  assert.match(textContent(scMount.getTree()), /Could not load scorecard\./);
  const retryBtn = findAll(
    scMount.getTree(),
    (n) => n.tag === 'button' && textContent(n.children) === 'Try again',
  )[0];
  assert.ok(retryBtn, 'Try again button rendered on scorecard failure');

  failScorecard = false;
  (retryBtn.props.onClick as () => void)();
  await flush();
  assert.deepEqual(cellValues(), ['9', '2', '1', '1']);
  assert.match(textContent(scMount.getTree()), /21 Dec/);

  // Switch breakdown to 'lane' while server fails: old 'none' rows do not leak and strip shows '–'
  failScorecard = true;
  const laneBtn = findAll(
    scMount.getTree(),
    (n) => n.tag === 'button' && /By lane/i.test(textContent(n.children)),
  )[0];
  assert.ok(laneBtn, 'By lane breakdown button exists');
  (laneBtn.props.onClick as () => void)();
  await flush();
  assert.deepEqual(cellValues(), ['–', '–', '–', '–']);
  assert.doesNotMatch(textContent(scMount.getTree()), /21 Dec/);
  scMount.unmount();

  // ScorecardTodayLine preserves loaded weekly line on transient refresh failure
  failScorecard = false;
  let refreshProp = 1;
  const lineMount = mountTree(() => h(ScorecardTodayLine, { projectId: 1, refresh: refreshProp }));
  t.after(() => lineMount.unmount());
  await flush();
  assert.match(textContent(lineMount.getTree()), /9 Contacted/);

  failScorecard = true;
  refreshProp = 2;
  lineMount.rerender();
  await flush();
  assert.match(textContent(lineMount.getTree()), /9 Contacted/);
  lineMount.unmount();
});

test('Page-loading review 7: Calls preserves teammate options in Assigned-to select across selection and failed load', async (t) => {
  installBrowserStubs(t);
  let failCalls = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/calls?')) {
      if (failCalls) {
        return new Response(JSON.stringify({ error: 'Restarting.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ rows: [], truncated: false, people: [{ id: 5, name: 'Alice Caller' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ items: [], leads: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const mounted = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(Calls, { project: sampleProject, user: sampleUser, refresh: 1, notify: noop }),
    ),
  );
  t.after(() => mounted.unmount());
  await flush();

  const getAssigneeOptions = () => {
    const sel = findAll(mounted.getTree(), (n) => n.tag === 'select')[0];
    return findAll(sel.children, (n) => n.tag === 'option').map((o) => String(o.props.value));
  };
  assert.deepEqual(getAssigneeOptions(), ['me', 'all', '5']);

  failCalls = true;
  const sel = findAll(mounted.getTree(), (n) => n.tag === 'select')[0];
  (sel.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: '5' } });
  await flush();

  assert.deepEqual(getAssigneeOptions(), ['me', 'all', '5']);
  assert.equal(findAll(mounted.getTree(), (n) => n.tag === 'select')[0].props.value, '5');
  assert.match(textContent(mounted.getTree()), /Alice Caller/);
  mounted.unmount();
});

test('Page-loading review 8: ResearchLog and IncomingReplies hide older-page buttons when a filter or company switch fails and offer Try again', async (t) => {
  installBrowserStubs(t);
  let failNext = false;
  const thirtyReplies = Array.from({ length: 30 }, (_, i) => ({
    id: i + 1,
    lead_id: 7,
    from_name: 'Buyer',
    from_email: 'buyer@example.com',
    subject: `Reply ${i + 1}`,
    body: 'Hello',
    received_at: '2026-12-10T10:00:00Z',
  }));

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (failNext) {
      return new Response(JSON.stringify({ error: 'Restarting.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/research-log')) {
      return new Response(
        JSON.stringify({
          next_before: '2026-12-01T00:00:00Z',
          entries: [
            {
              id: 'r1',
              kind: 'research',
              lead_id: 7,
              lead_name: 'Alpha',
              created_at: '2026-12-10T10:00:00Z',
              created_by: 'Alex',
              found: [],
              erased: [],
              tried: [],
              notes: [],
              searches: [],
              pages_read: [],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/incoming')) {
      return new Response(JSON.stringify(thirtyReplies), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  let base = '/projects/1/leads/7';
  const mounted = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(ResearchLog, { project: sampleProject, refresh: 1, activity: null }),
      h(IncomingReplies, { base, onSent: noop }),
    ),
  );
  t.after(() => mounted.unmount());
  await flush();
  assert.equal(
    findAll(mounted.getTree(), (n) => n.tag === 'button' && textContent(n.children) === 'Show older entries').length,
    1,
  );
  assert.equal(
    findAll(mounted.getTree(), (n) => n.tag === 'button' && textContent(n.children) === 'Older replies').length,
    1,
  );

  failNext = true;
  base = '/projects/1/leads/8';
  const reviewBtn = findAll(
    mounted.getTree(),
    (n) => n.tag === 'button' && textContent(n.children) === 'Reviews',
  )[0];
  (reviewBtn.props.onClick as () => void)();
  mounted.rerender();
  await flush();

  assert.equal(
    findAll(mounted.getTree(), (n) => n.tag === 'button' && textContent(n.children) === 'Show older entries').length,
    0,
  );
  assert.equal(
    findAll(mounted.getTree(), (n) => n.tag === 'button' && textContent(n.children) === 'Older replies').length,
    0,
  );
  assert.match(textContent(mounted.getTree()), /Could not load research log\./);
  const retryButtons = findAll(
    mounted.getTree(),
    (n) => n.tag === 'button' && textContent(n.children) === 'Try again',
  );
  assert.equal(retryButtons.length, 2);
  mounted.unmount();
});

test('Page-loading review 9: CompanyDna and CheckCompany share one /dna/progress poller that continues after a restart and stops on unmount, and YourData keeps polling RUNNING exports', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

  let progressCalls = 0;
  let exportCalls = 0;
  let onChangedCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/dna')) {
      return new Response(
        JSON.stringify({
          run: null,
          missing: [],
          source_counts: { pages: 0, website: 0, manual: 0 },
          running_since: '2026-12-10T00:00:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/dna/progress')) {
      progressCalls++;
      if (progressCalls === 1) {
        return new Response(JSON.stringify({ error: 'Temporary failure.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (progressCalls === 2) {
        return new Response(
          JSON.stringify({
            progress: {
              id: 'chk-1',
              qualify: true,
              step: 'reading',
              step_ms: 500,
              waiting: false,
              pages: { read: 2, total: 5 },
              usual_ms: 4000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ progress: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/workspace/exports')) {
      exportCalls++;
      if (exportCalls === 1) {
        return new Response(
          JSON.stringify([
            {
              id: 1,
              status: 'RUNNING',
              created_at: '2026-12-10T00:00:00Z',
              ready_at: null,
              expires_at: null,
              bytes: null,
              sha256: null,
              error: null,
              downloaded_at: null,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (exportCalls === 2) {
        return new Response(JSON.stringify({ error: 'Temporary failure.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify([
          {
            id: 1,
            status: 'READY',
            created_at: '2026-12-10T00:00:00Z',
            ready_at: '2026-12-10T00:01:00Z',
            expires_at: '2026-12-17T00:00:00Z',
            bytes: 2048,
            sha256: 'abc',
            error: null,
            downloaded_at: null,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const lockedLead = { ...sampleLead, stage: 'ASSIGNED', latest_run_id: null } as unknown as Lead;
  const mounted = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(CompanyDna, {
        project: sampleProject,
        base: '/projects/1/leads/7',
        lead: lockedLead,
        user: sampleUser,
        refreshKey: 1,
      }),
      h(CheckCompany, {
        projectId: 1,
        base: '/projects/1/leads/7',
        lead: lockedLead,
        user: sampleUser,
        ready: true,
        onTraining: noop,
        onChanged: () => {
          onChangedCalls++;
        },
        onQualified: noop,
        notify: noop,
      }),
      h(YourData, { notify: noop, readOnly: false }),
    ),
  );
  t.after(() => mounted.unmount());
  await flush();

  // Only ONE shared /dna/progress request fired even though both CompanyDna and CheckCompany are mounted
  assert.equal(progressCalls, 1);
  assert.equal(exportCalls, 1);

  // At t=3s: shared /dna/progress poller retries after initial 500 and discovers running check (still 1 call per tick);
  // YourData hits 500 on poll #2
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(progressCalls, 2);
  assert.equal(exportCalls, 2);

  // At t=6s: shared /dna/progress sees check finish and fires onChanged; YourData recovers to READY
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(progressCalls, 3);
  assert.equal(onChangedCalls, 1);
  assert.equal(exportCalls, 3);
  assert.doesNotMatch(textContent(mounted.getTree()), /Preparing…/);

  // Unmount stops all pollers cleanly
  mounted.unmount();
  t.mock.timers.tick(30_000);
  await flush();
  assert.equal(progressCalls, 3);
  assert.equal(exportCalls, 3);
  t.mock.timers.reset();
});

test('Page-loading review 10: EmailReports, CompanyDna, CheckOutcomes, Training and DnaQuestionsSettings keep toolbars visible, show ListLoadError with Try again, and keep rows on failed refresh', async (t) => {
  installBrowserStubs(t);
  let failAll = true;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (failAll) {
      return new Response(JSON.stringify({ error: 'Database unavailable.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/email-activity')) {
      return Response.json({
        rows: [{
          message_id: 17,
          lead_id: 7,
          company: 'Pump Works',
          owner: null,
          to_email: 'buyer@example.org',
          subject: 'Pump parts',
          clicks: 0,
          opens: 2,
          last_activity_ms: Date.parse('2026-12-28T12:00:00Z'),
        }],
        has_more: false,
      });
    }
    if (url.includes('/email-performance')) {
      return new Response(
        JSON.stringify({
          opens_note: 'Approx. open tracking note.',
          min_sample: 5,
          overall: {
            sent: 12,
            human_replies: 3,
            reply_rate: 0.25,
            positive_replies: 2,
            positive_rate: 0.16,
            calls_booked: 1,
            handoffs: 1,
            bounces: 0,
            bounce_rate: 0,
            unsubscribes: 0,
            unsubscribe_rate: 0,
            clicks: 0,
            tracked_clicks: 0,
            click_rate: null,
            opens: 0,
            tracked_opens: 0,
            open_rate: null,
          },
          by_template_revision: [],
          by_sequence_step: [],
          best_send_times: [],
          top_send_times: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/dna')) {
      return new Response(
        JSON.stringify({ run: null, missing: [], source_counts: { pages: 0, website: 0, manual: 0 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/check-outcomes')) {
      return new Response(
        JSON.stringify({
          summary: {
            checked: 0,
            too_new: 0,
            too_few_to_tell: false,
            qualified_by_person: { count: 0, rate: null },
            positive_reply: { count: 0, rate: null },
            won: { count: 0, rate: null },
            revenue_won: [],
          },
          by_score_band: [],
          by_training_version: [],
          by_service: [],
          by_source: [],
          by_month: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url === '/api/projects/1') {
      return new Response(JSON.stringify({ sources: [], versions: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/training/uploads') || url.endsWith('/training/duplicates') || url.endsWith('/training/analyses')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/training/graph')) {
      return new Response(JSON.stringify({ nodes: [], links: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/training/versions/')) {
      return new Response(JSON.stringify({ snapshot: { sources: [], rubric: sampleProject.rubric } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/dna-questions')) {
      return new Response(JSON.stringify({ questions: [], limit: 12 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  // Initial load failure shows toolbar + ListLoadError + Try again across EmailReports, CheckOutcomes, Training, DnaQuestionsSettings
  const initialMount = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(EmailReports, { projectId: 1 }),
        h(CheckOutcomes, { projectId: 1 }),
        h(Training, { project: sampleProject, user: sampleUser, onChange: noop, onEditProject: noop, notify: noop }),
        h(DnaQuestionsSettings, { projects: [sampleProject], notify: noop }),
      ),
    { stopAt: (fn) => fn.name === 'SuggestedRules' || fn.name === 'QualificationJob' },
  );
  t.after(() => initialMount.unmount());
  await flush();

  const initialTxt = textContent(initialMount.getTree());
  assert.match(initialTxt, /Refresh/);
  assert.match(initialTxt, /Could not load email activity\./);
  assert.ok(findAll(initialMount.getTree(), (n) => n.props['aria-label'] === 'Email activity').length);
  assert.match(initialTxt, /Could not load email performance\./);
  assert.match(initialTxt, /Could not load check outcomes\./);
  assert.match(initialTxt, /Could not load training\./);
  assert.match(initialTxt, /Could not load DNA questions\./);
  assert.doesNotMatch(initialTxt, /Add a question/);
  assert.equal(
    findAll(initialMount.getTree(), (n) => n.tag === 'button' && textContent(n.children) === 'Try again').length,
    5, // Email activity and performance load independently, plus the other three lists.
  );
  initialMount.unmount();

  // Loaded EmailReports and CompanyDna keep existing content AND display ListLoadError when a refresh fails
  failAll = false;
  let dnaRefresh = 1;
  const refreshMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(EmailReports, { projectId: 1 }),
      h(CompanyDna, { project: sampleProject, base: '/projects/1/leads/7', lead: sampleLead, user: sampleUser, refreshKey: dnaRefresh }),
    ),
  );
  t.after(() => refreshMount.unmount());
  await flush();
  assert.match(textContent(refreshMount.getTree()), /All emails/);
  assert.match(textContent(refreshMount.getTree()), /Pump Works/);
  assert.match(textContent(refreshMount.getTree()), /Company DNA/);

  failAll = true;
  const erRefreshBtn = findAll(
    refreshMount.getTree(),
    (n) => n.tag === 'button' && /Refresh/.test(textContent(n.children)),
  )[0];
  (erRefreshBtn.props.onClick as () => void)();
  dnaRefresh = 2;
  refreshMount.rerender();
  await flush();

  const afterFailedRefresh = textContent(refreshMount.getTree());
  assert.match(afterFailedRefresh, /All emails/, 'EmailReports keeps loaded rows on failed refresh');
  assert.match(afterFailedRefresh, /Could not load email performance\./);
  assert.match(afterFailedRefresh, /Pump Works/, 'Email activity keeps loaded rows on failed refresh');
  assert.match(afterFailedRefresh, /Could not load email activity\./);
  assert.match(afterFailedRefresh, /Company DNA/, 'CompanyDna keeps loaded view on failed refresh');
  assert.match(afterFailedRefresh, /Could not load company DNA\./);

  const filter = findAll(refreshMount.getTree(), (n) => n.props['aria-label'] === 'Email activity')[0];
  (filter.props.onChange as (event: unknown) => void)({ target: { value: 'clicked' } });
  await flush();
  assert.doesNotMatch(textContent(refreshMount.getTree()), /Pump Works/, 'A new filter hides stale rows');
  assert.match(textContent(refreshMount.getTree()), /Could not load email activity\./);
  refreshMount.unmount();
});

test('Page-loading review 11: DailyShare, Inbox, IntakePanel, IntroVideos and Training clear old notices and cross-project sub-states on project, company, tab or filter changes', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

  let failRequests = false;
  let holdPending = false;
  const pendingResolvers: Array<() => void> = [];
  const releasePending = () => {
    while (pendingResolvers.length) pendingResolvers.pop()!();
  };
  t.after(releasePending);

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (holdPending) {
      await new Promise<void>((resolve) => {
        pendingResolvers.push(resolve);
      });
    }
    if (failRequests) {
      return new Response(JSON.stringify({ error: 'Database unavailable.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/daily-share')) {
      return new Response(
        JSON.stringify({
          settings: {
            enabled: true,
            daily_limit: 20,
            country: '',
            account_ids: [],
            percentages: [],
            filter: null,
          },
          people: [],
          ready: { qualified: 0, review: 0 },
          today: [],
          total: 0,
          next: 'tomorrow',
          time_zone: 'UTC',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/inbox?')) {
      return new Response(
        JSON.stringify({
          counts: { waiting: 1, interested: 0, all: 1 },
          target: { minutes: 120 },
          total: 1,
          page: 1,
          pages: 1,
          items: [
            {
              id: 1,
              lead_id: 7,
              company: 'Alpha Co',
              from_name: 'Eva',
              from_email: 'eva@a.com',
              subject: 'Hi',
              snippet: 'Hi',
              received_at: '2026-12-10T00:00:00Z',
              wait_label: '5m',
              late: false,
              reply_category: null,
              ooo_return_date: null,
              handed_off: false,
              assigned_to: 1,
              owner_name: 'Test Manager',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/incoming') || url.endsWith('/intake')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/intro-videos')) {
      return new Response(JSON.stringify({ eligible: true, services: [], videos: [], words: 80 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/projects/1') {
      return new Response(JSON.stringify({ sources: [], versions: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/projects/1/training/analyses') {
      return new Response(
        JSON.stringify([
          {
            id: 91,
            rubric: sampleProject.rubric,
            revision: 1,
            created_at: '2026-12-10T00:00:00Z',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/training/uploads') || url.endsWith('/training/duplicates') || url.endsWith('/training/analyses')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/training/graph')) {
      return new Response(JSON.stringify({ nodes: [], links: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/training/versions/')) {
      return new Response(JSON.stringify({ snapshot: { sources: [], rubric: sampleProject.rubric } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  // 1. DailyShare: Project 1 (ok) -> Project 2 (fail) -> Project 1 clears Project 2's error
  let dsProject = 1;
  const dsMount = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(DailyShare, { projectId: dsProject, readOnly: false }),
      ),
    { stopAt: (fn) => fn.name === 'CompanyFilterBuilder' },
  );
  t.after(() => dsMount.unmount());
  await flush();
  assert.doesNotMatch(textContent(dsMount.getTree()), /Could not load daily share/i);

  failRequests = true;
  dsProject = 2;
  dsMount.rerender();
  await flush();
  assert.match(textContent(dsMount.getTree()), /Could not load daily share/i);

  failRequests = false;
  dsProject = 1;
  dsMount.rerender();
  assert.doesNotMatch(
    textContent(dsMount.getTree()),
    /Could not load daily share/i,
    'Project 2 error cleared immediately on return to Project 1',
  );
  await flush();
  dsMount.unmount();

  // 2. Inbox: Waiting (ok) -> Interested (fail) -> Waiting (pending refresh) clears Interested's error immediately
  const inbMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(Inbox, { project: sampleProject, user: sampleUser, notify: noop, onChange: noop }),
    ),
  );
  t.after(() => inbMount.unmount());
  await flush();
  assert.match(textContent(inbMount.getTree()), /Alpha Co/);

  failRequests = true;
  const intTab = findAll(
    inbMount.getTree(),
    (n) => n.tag === 'button' && /^Interested\b/.test(textContent(n.children)),
  )[0];
  (intTab.props.onClick as () => void)();
  await flush();
  assert.match(textContent(inbMount.getTree()), /Could not load replies/i);

  failRequests = false;
  holdPending = true;
  const waitTab = findAll(
    inbMount.getTree(),
    (n) => n.tag === 'button' && /^Waiting\b/.test(textContent(n.children)),
  )[0];
  (waitTab.props.onClick as () => void)();
  assert.match(textContent(inbMount.getTree()), /Loading replies/);
  assert.doesNotMatch(textContent(inbMount.getTree()), /Alpha Co|Could not load replies/i);
  holdPending = false;
  releasePending();
  await flush();
  assert.match(textContent(inbMount.getTree()), /Alpha Co/);
  inbMount.unmount();

  // 3. IntakePanel & IntroVideos: Company 7 fails -> switching to Company 8 (pending) clears Company 7's error
  failRequests = true;
  let companyBase = '/projects/1/leads/7';
  const companyMount = mountTree(() =>
    h(
      ViewAsContext.Provider,
      { value: viewAsValue() },
      h(IntakePanel, { base: companyBase, lead: sampleLead, user: sampleUser }),
      h(IntroVideos, {
        base: companyBase,
        projectId: 1,
        leadId: 7,
        refresh: 1,
        notify: noop,
        onUse: async () => {},
      }),
    ),
  );
  t.after(() => companyMount.unmount());
  await flush();
  assert.match(textContent(companyMount.getTree()), /Could not load intake history\./);
  assert.match(textContent(companyMount.getTree()), /Could not load intro videos\./);

  failRequests = false;
  holdPending = true;
  companyBase = '/projects/1/leads/8';
  companyMount.rerender();
  assert.doesNotMatch(textContent(companyMount.getTree()), /Could not load intake history\./);
  assert.doesNotMatch(textContent(companyMount.getTree()), /Could not load intro videos\./);
  holdPending = false;
  releasePending();
  await flush();
  companyMount.unmount();

  // 4. Training: Project 1 loads analyses -> switching to Project 2 hides Project 1 analyses and clears Project 2 error on return
  let trainProject = sampleProject;
  const trainMount = mountTree(
    () =>
      h(
        ViewAsContext.Provider,
        { value: viewAsValue() },
        h(Training, {
          project: trainProject,
          user: sampleUser,
          onChange: noop,
          onEditProject: noop,
          notify: noop,
        }),
      ),
    { stopAt: (fn) => fn.name === 'SuggestedRules' || fn.name === 'QualificationJob' },
  );
  t.after(() => trainMount.unmount());
  await flush();
  assert.match(textContent(trainMount.getTree()), /Previous training analyses\s*\(\s*1\s*\)/);

  failRequests = true;
  trainProject = { ...sampleProject, id: 2, name: 'Second Project' } as unknown as Project;
  trainMount.rerender();
  await flush();
  assert.doesNotMatch(
    textContent(trainMount.getTree()),
    /Previous training analyses/,
    'Project 1 analyses must not leak into Project 2',
  );
  assert.match(textContent(trainMount.getTree()), /Could not load training\./);

  failRequests = false;
  holdPending = true;
  trainProject = sampleProject;
  trainMount.rerender();
  assert.doesNotMatch(textContent(trainMount.getTree()), /Could not load training\./);
  holdPending = false;
  releasePending();
  await flush();
  trainMount.unmount();
  t.mock.timers.reset();
});

/** Answers each request from the first route that matches; a number is an error with that status. */
function serve(t: TestContext, answer: (path: string, method: string) => unknown) {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input).replace(/^\/api/, '');
    asked.push((init?.method ?? 'GET') + ' ' + path);
    const body = await answer(path, init?.method ?? 'GET');
    return typeof body === 'number'
      ? new Response(JSON.stringify({ error: 'Try later.' }), { status: body, headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify(body ?? {}), { headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return asked;
}
const buttons = (tree: VirtualChild[], text: RegExp) =>
  findAll(tree, (n) => n.tag === 'button' && text.test(textContent(n.children)));
const press = async (tree: VirtualChild[], text: RegExp) => {
  const [found] = buttons(tree, text);
  assert.ok(found, 'button ' + text);
  (found.props.onClick as (e: unknown) => void)({ preventDefault: noop, stopPropagation: noop });
  await flush();
};
const appParts = ['AnalysisIndicator', 'Notifications', 'FestiveSlot', 'UpdateNotice', 'TaskDock'];
const mountApp = () =>
  mountTree(() => h(App, { user: sampleUser, onGuideMode: noop, onLogout: async () => {} }), {
    stopAt: (fn) => [...appParts, 'Settings', 'Leads', 'Today', 'SalesLeads'].includes(fn.name),
  });

test('Last review 2 and 11: Try again on Training keeps the rules being typed, and a graph that did not load claims nothing', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let graphDown = true;
  let libraryDown = false;
  serve(t, (path) => {
    if (libraryDown && path.endsWith('/analyses')) return 500;
    if (path.endsWith('/training/graph')) return graphDown ? 500 : { nodes: [], links: [] };
    if (/uploads|duplicates|analyses/.test(path)) return [];
    return { sources: [], versions: [] };
  });
  const project = {
    ...sampleProject,
    active_version: 0,
    rubric: { summary: 'Saved summary', criteria: [], exclusions: [], questions: [], required_criteria: [], categories: [] },
  } as unknown as Project;
  let shown = project;
  const graphs: unknown[] = [];
  const mounted = mountTree(
    () =>
      h(ViewAsContext.Provider, { value: viewAsValue() },
        h(Training, { project: shown, user: sampleUser, onChange: noop, onEditProject: noop, notify: noop })),
    {
      stopAt: (fn) => ['SuggestedRules', 'QualificationJob', 'TrainingGraphView'].includes(fn.name),
      onMount: (fn) => fn.name === 'TrainingGraphView' && graphs.push(1),
    },
  );
  t.after(() => mounted.unmount());
  await flush();
  assert.equal(graphs.length, 0);
  assert.match(textContent(mounted.getTree()), /Could not load/);
  const field = () =>
    findAll(mounted.getTree(), (n) => ['Saved summary', 'Typed but not saved'].includes(String(n.props.value)))[0];
  assert.ok(field(), 'the rules can be edited');
  (field().props.onChange as (e: unknown) => void)({ target: { value: 'Typed but not saved' }, currentTarget: { value: 'Typed but not saved' } });
  await flush();
  graphDown = false;
  await press(mounted.getTree(), /Try again/);
  assert.equal(field()?.props.value, 'Typed but not saved');
  assert.doesNotMatch(textContent(mounted.getTree()), /Could not load/);
  // Someone else changed the project, and the new state does not load.
  libraryDown = true;
  shown = { ...project, revision: project.revision + 1 };
  mounted.rerender();
  await flush();
  assert.equal(field()?.props.value, 'Typed but not saved');
  // Another project never shows these rules.
  shown = { ...project, id: 2, rubric: { ...project.rubric, summary: 'Saved summary' } };
  mounted.rerender();
  await flush();
  assert.equal(field()?.props.value, 'Saved summary');
  mounted.unmount();
});

test('Last review 3: Settings stays open when a later refresh of the projects fails', async (t) => {
  installBrowserStubs(t, '#settings');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let down = false;
  serve(t, (path) => (path.startsWith('/projects') ? (down ? 500 : []) : path.includes('/users') ? [] : { complete: true, steps: [] }));
  let gone = 0;
  let opened = 0;
  const mounted = mountTree(() => h(App, { user: sampleUser, onGuideMode: noop, onLogout: async () => {} }), {
    stopAt: (fn) => [...appParts, 'Settings'].includes(fn.name),
    onMount: (fn) => fn.name === 'Settings' && opened++,
    onUnmount: (fn) => fn.name === 'Settings' && gone++,
  });
  t.after(() => mounted.unmount());
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(opened, 1);
  down = true;
  window.dispatchEvent(new Event('focus'));
  await flush();
  assert.match(textContent(mounted.getTree()), /Could not load projects/);
  assert.equal(gone, 0, 'what was typed in Settings is still there');
  mounted.unmount();
});

test('Last review 4 and 5: an older projects answer changes nothing, and a failed load keeps the project chosen last', async (t) => {
  installBrowserStubs(t, '#projects');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const kept: string[] = [];
  const store = window.localStorage as unknown as { setItem: (k: string, v: string) => void; removeItem: (k: string) => void };
  store.setItem = (k, v) => void (/project/i.test(k) && kept.push(v));
  store.removeItem = (k) => void (/project/i.test(k) && kept.push('removed'));
  const waiting: ((value: unknown) => void)[] = [];
  serve(t, (path) =>
    path.startsWith('/projects') && !path.includes('/projects/')
      ? new Promise((resolve) => waiting.push(resolve))
      : path.includes('/users') ? [] : { complete: true, steps: [] });
  const mounted = mountApp();
  t.after(() => mounted.unmount());
  await flush();
  window.dispatchEvent(new Event('focus'));
  await flush();
  const asked = waiting.length;
  assert.ok(asked >= 2);
  waiting[asked - 1]([sampleProject]);
  await flush();
  waiting[0](500);
  await flush();
  assert.doesNotMatch(textContent(mounted.getTree()), /Could not load projects/);
  mounted.unmount();

  kept.length = 0;
  waiting.length = 0;
  const second = mountApp();
  t.after(() => second.unmount());
  await flush();
  waiting.forEach((resolve) => resolve(500));
  await flush();
  assert.match(textContent(second.getTree()), /Could not load projects/);
  assert.deepEqual(kept, [], 'the last project is not forgotten');
  second.unmount();
});

test('Last review 9: clicking the open Inbox tab after a failed load asks again and never says there are no replies', async (t) => {
  installBrowserStubs(t);
  const asked = serve(t, () => 500);
  const mounted = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() }, h(Inbox, { project: sampleProject, user: sampleUser, notify: noop } as never)));
  t.after(() => mounted.unmount());
  await flush();
  const inboxAsks = () => asked.filter((a) => a.includes('/inbox?')).length;
  assert.equal(inboxAsks(), 1);
  const tab = findAll(mounted.getTree(), (n) => n.props.role === 'tab' && n.props['aria-selected'] === true)[0];
  (tab.props.onClick as (e: unknown) => void)({ preventDefault: noop });
  await flush();
  assert.equal(inboxAsks(), 2);
  assert.match(textContent(mounted.getTree()), /Could not load/);
  assert.doesNotMatch(textContent(mounted.getTree()), /No replies/);
  mounted.unmount();
});

test('Last review 12: a data export that just started is followed even when the first look fails', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let looks = 0;
  serve(t, (_path, method) => (method === 'POST' ? { id: 1, status: 'RUNNING' } : ++looks === 2 ? 500 : []));
  const mounted = mountTree(() => h(YourData, { notify: noop, readOnly: false }));
  t.after(() => mounted.unmount());
  await flush();
  await press(mounted.getTree(), /Download all my data/);
  await flush();
  assert.equal(looks, 2);
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(looks, 3);
  mounted.unmount();
});

test('Last review 14: Try again after older research entries failed asks for the same page and keeps the rest', async (t) => {
  installBrowserStubs(t);
  let olderDown = true;
  let newestDown = false;
  let refresh = 0;
  const entry = (id: number, notes: string) => ({
    id, kind: 'review', lead_id: 7, lead_name: 'Sample Pumps', created_at: '2026-12-10T10:00:00Z', created_by: 'Manager', decision: 'QUALIFIED', notes,
  });
  const asked = serve(t, (path) =>
    path.includes('before=')
      ? olderDown ? 500 : { entries: [entry(1, 'Older note')], next_before: null }
      : newestDown ? 500 : { entries: [entry(2, 'Newer note')], next_before: 'c1' });
  const mounted = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() }, h(ResearchLog, { project: sampleProject, user: sampleUser, refresh } as never)));
  t.after(() => mounted.unmount());
  await flush();
  await press(mounted.getTree(), /older/i);
  assert.match(textContent(mounted.getTree()), /Could not load/);
  const before = asked.length;
  olderDown = false;
  await press(mounted.getTree(), /Try again/);
  assert.deepEqual(asked.slice(before).map((a) => a.includes('before=c1')), [true]);
  assert.match(textContent(mounted.getTree()), /Newer note.*Older note/);
  assert.doesNotMatch(textContent(mounted.getTree()), /Could not load/);
  refresh = 1;
  mounted.rerender();
  await flush();
  newestDown = true;
  refresh = 2;
  mounted.rerender();
  await flush();
  assert.match(textContent(mounted.getTree()), /Could not load/);
  await press(mounted.getTree(), /older/i);
  assert.match(textContent(mounted.getTree()), /Could not load/, 'the newest entries are still missing');
  mounted.unmount();
});

test('Last review 6: a check that is refused or gone is no longer followed', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { useCheckProgress } = await import('../src/CheckProgress');
  let gone = false;
  let busy = false;
  const asked = serve(t, () =>
    busy ? 429 : gone ? 404 : { progress: { step: 'reading', step_ms: 0, qualify: true, started_at: '2026-12-10T10:00:00Z' } });
  let following = false;
  let finished = 0;
  function Follow() {
    following = useCheckProgress('/projects/1/leads/7', false, { followQualify: true, onQualifyFinished: () => finished++ }).following;
    return null;
  }
  const mounted = mountTree(() => h(Follow));
  await flush();
  assert.equal(following, true);
  busy = true;
  t.mock.timers.tick(3000);
  await flush();
  assert.deepEqual([following, finished], [true, 0], 'a busy server is asked again');
  busy = false;
  gone = true;
  t.mock.timers.tick(3000);
  await flush();
  assert.deepEqual([following, finished], [false, 1]);
  const before = asked.length;
  t.mock.timers.tick(9000);
  await flush();
  assert.equal(asked.length, before);
  mounted.unmount();
});

test('Last review 7: the list loading again does not wipe the warning that an action may have gone through', async (t) => {
  installBrowserStubs(t);
  let refresh = 1;
  serve(t, (path) => {
    if (path.includes('/quick-decisions')) return 503;
    if (path.includes('/leads?')) return { leads: [sampleLead], total: 1, page: 1, pages: 1, summary: { total: 1, qualified: 1 } };
    return path.endsWith('/lead-facets') ? { stage: [] } : [];
  });
  const mounted = mountTree(
    () =>
      h(ViewAsContext.Provider, { value: viewAsValue() },
        h(Leads, {
          project: { ...sampleProject, active_version: 1, revision: 1, trained_revision: 1 }, user: sampleUser, notify: noop,
          onChange: () => refresh++, onTraining: noop, queue: false, detailId: null, detailTab: 'profile', refresh,
        } as never)),
    { stopAt: (fn) => ['QualificationJob', 'SavedViews', 'ProjectScorecard', 'DecisionInsights', 'ArchiveTools'].includes(fn.name) },
  );
  await flush();
  const box = findAll(mounted.getTree(), (n) => String(n.props['aria-label']).startsWith('Select ' + sampleLead.name))[0];
  (box.props.onChange as (e: unknown) => void)({ target: { checked: true } });
  await flush();
  await press(mounted.getTree(), /Fast decision \(Jev\)/);
  await flush();
  assert.equal(refresh, 2);
  mounted.rerender();
  await flush();
  assert.match(textContent(mounted.getTree()), /Try later\./);
  mounted.unmount();
});

test('Last review 10: cancelling an email and opening another Outbox tab loads that tab', async (t) => {
  installBrowserStubs(t);
  let done: (value: unknown) => void = noop;
  const asked = serve(t, (path, method) =>
    method === 'POST'
      ? new Promise((resolve) => { done = resolve; })
      : {
          counts: { SCHEDULED: 1, SENDING: 0, BLOCKED: 0, SENT: 1, CANCELLED: 0 },
          items: [{
            id: 1, lead_id: 7, lead_name: 'Outbox Valve Co', lead_country: 'Germany', recipient_zone: 'Europe/Berlin',
            to_email: 'buyer@valve.example', subject: 'Hello', html: '<p>Hi</p>', scheduled_for: '2026-12-12T09:00:00Z',
            status: path.includes('SCHEDULED') ? 'SCHEDULED' : 'SENT', created_by: 'Test Manager', revision: 1,
          }],
        });
  const mounted = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() }, h(OutboxPanel, { projectId: 1, notify: noop })));
  await flush();
  await press(mounted.getTree(), /Cancel to draft/);
  await press(mounted.getTree(), /^Sent/);
  done({ restored: true });
  await flush();
  assert.match(asked.at(-1)!, /status=SENT/);
  assert.match(textContent(mounted.getTree()), /Outbox Valve Co/);
  mounted.unmount();
});

test('Last review 15: a failed search for companies to add says so instead of finding none', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let down = true;
  serve(t, (path) => {
    if (path.endsWith('/campaigns'))
      return { campaigns: [{ id: 21, project_id: 1, name: 'Hannover Messe', campaign_type: 'EVENT', channel: 'Event', brand_id: 1, brand_name: 'Brand A', service: 'CNC', lane: 'Outbound', status: 'ACTIVE', member_count: 0 }], recent_leads: [] };
    if (path.endsWith('/members')) return { members: [] };
    if (path.endsWith('/payback'))
      return { campaign_id: 21, cost: { amount: null, currency: 'AED' }, companies: 0, qualified: 0, replies: 0, wins: 0, first_touch_wins: 0, revenue_won: { first_touch: [], even_split: [] } };
    if (path.includes('/leads?')) return down ? 500 : { leads: [] };
    return path.includes('/settings') ? { lanes: [], channels: [], consent_default: '' } : [];
  });
  const mounted = mountTree(() =>
    h(ViewAsContext.Provider, { value: viewAsValue() }, h(Campaigns, { project: sampleProject, user: sampleUser, refresh: 1, notify: noop })));
  await flush();
  await press(mounted.getTree(), /^Hannover Messe/);
  await press(mounted.getTree(), /Add companies/);
  t.mock.timers.tick(200);
  await flush();
  assert.match(textContent(mounted.getTree()), /Could not load companies/);
  assert.doesNotMatch(textContent(mounted.getTree()), /No matching companies/);
  down = false;
  await press(mounted.getTree(), /Try again/);
  t.mock.timers.tick(200);
  await flush();
  assert.match(textContent(mounted.getTree()), /No matching companies/);
  mounted.unmount();
});

test('My tasks locks kept rows and rolls a failed tick and its counts back before reloading', async (t) => {
  installBrowserStubs(t);
  const project = { ...sampleProject, id: 801 };
  const task = { id: 3, project_id: project.id, owner_id: 1, title: 'Check dimensions', done_at: null };
  const list = { tasks: [task], counts: { open: 1 }, tz: 'UTC' };
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let finish!: (status: number) => void;
  const save = new Promise<number>((resolve) => { finish = resolve; });
  let reads = 0;
  serve(t, async (_, method) => {
    if (method === 'POST') return save;
    if (++reads === 2) await hold;
    return list;
  });
  const mount = () => mountTree(() =>
    h(MyTasks, { project, currentUserId: 1, readOnly: false, refresh: 1 }));
  const first = mount();
  await flush();
  first.unmount();
  const page = mount();
  const box = () => findAll(page.getTree(), (n) => n.props.type === 'checkbox')[0].props;
  assert.match(textContent(page.getTree()), /Refreshing…/);
  assert.equal(box().disabled, true);
  assert.equal(buttons(page.getTree(), /Delete/)[0].props.disabled, true);
  release();
  await flush();
  assert.equal(box().disabled, false);
  (box().onChange as Function)({ currentTarget: {} });
  assert.equal(box().checked, true);
  assert.match(textContent(page.getTree()), /0 open/);
  window.dispatchEvent(new Event('imt-tasks'));
  await flush();
  assert.equal(box().checked, true);
  finish(409);
  await flush();
  assert.equal(reads, 3);
  assert.equal(box().checked, false);
  assert.match(textContent(page.getTree()), /1 open/);
  assert.match(textContent(page.getTree()), /Try later/);
  page.unmount();
});

test('Pipeline moves all visible deals once, ignores a late column page and restores a refused move', async (t) => {
  installBrowserStubs(t);
  const project = { ...sampleProject, id: 802 };
  const cards = [1, 2].map((deal_id) => ({
    ...sampleLead, deal_id, move: { status: 'QUALIFIED', assigned_to: 1 },
  }));
  const source = { stage: 'QUALIFIED', cards, count: 3, companies: 2, totals: [] };
  const target = { stage: 'CONTACTED', cards: [], count: 0, totals: [] };
  let finish!: (status: number) => void;
  const save = new Promise<number>((resolve) => { finish = resolve; });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const asked = serve(t, async (path, method) => {
    if (method === 'PUT') return save;
    if (path.includes('offset=')) {
      await hold;
      return { columns: [{ ...source, cards: [{ ...sampleLead, id: 8, name: 'Late page' }] }] };
    }
    if (path.includes('pipeline-board')) return { columns: [source, target], today: '2026-12-01' };
    return {};
  });
  const page = mountTree(() => h(Pipeline, { project, user: sampleUser, refresh: 1 }), {
    stopAt: (fn) => ['ProjectScorecard', 'PipelineSummary', 'SavedViews'].includes(fn.name),
  });
  t.after(() => page.unmount());
  await flush();
  const column = (name: string) =>
    findAll(page.getTree(), (n) => n.tag === 'section' && n.props['aria-label'] === name)[0];
  const articles = () => findAll(page.getTree(), (n) => n.tag === 'article');
  await press(page.getTree(), /Load more/);
  (articles()[0].props.onDragStart as Function)({ dataTransfer: { setData: noop } });
  (column('Contacted').props.onDrop as Function)({ preventDefault: noop });
  assert.match(textContent(column('Contacted')), /Contacted 2 Northwind/);
  assert.match(textContent(column('Qualified')), /Qualified 1/);
  assert.ok(articles().every((card) => !card.props.draggable));
  release();
  await flush();
  assert.doesNotMatch(textContent(page.getTree()), /Late page/);
  assert.match(textContent(column('Contacted')), /Contacted 2 Northwind/);
  finish(409);
  await flush();
  assert.equal(asked.filter((path) => path.startsWith('PUT')).length, 1);
  assert.match(textContent(column('Qualified')), /Qualified 3 Northwind/);
  assert.match(textContent(page.getTree()), /Try later/);
});

test('Today keeps matching rows read-only after a failed refresh, Inbox starts empty, and both isolate projects', async (t) => {
  installBrowserStubs(t);
  let project = { ...sampleProject, id: 803 };
  let down = false;
  serve(t, (path) => {
    if (down) return 500;
    if (path.includes('/today?')) return {
      kind: 'manager', person: sampleUser, strip: {}, bda: [], sales: [],
      no_person: { total: 1, rows: [{ lead_id: 7, name: 'Unassigned workshop' }] },
    };
    if (path.includes('/inbox?')) return {
      counts: { waiting: 1, all: 1, interested: 0 }, target: { minutes: 60 }, total: 1,
      items: [{ id: 8, lead_id: 7, company: 'Reply workshop', handled_at: null }],
    };
    if (path.endsWith('/incoming')) return [{ id: 8, body: 'Private conversation' }];
    return [];
  });
  const mount = () => mountTree(() =>
    h(RealReact.Fragment, null,
      h(Today, { project, user: sampleUser, refresh: 1, notify: noop, onChange: noop }),
      h(Inbox, { project, user: sampleUser, notify: noop, onChange: noop }),
    ), {
      stopAt: (fn) => ['NextAction', 'AuditWeek', 'TodayWhatChanged', 'FestiveSlot'].includes(fn.name),
    });
  const first = mount();
  await flush();
  first.unmount();
  down = true;
  const page = mount();
  t.after(() => page.unmount());
  for (const phase of ['refresh', 'failed']) {
    if (phase === 'failed') await flush();
    const tree = page.getTree();
    assert.match(textContent(tree), /Unassigned workshop/);
    assert.doesNotMatch(textContent(tree), /Reply workshop|Private conversation/);
    assert.match(textContent(tree), phase === 'refresh' ? /Refreshing…/ : /Try again/);
    for (const action of [/^Assign$/, /^Assign all/])
      assert.equal(buttons(tree, action)[0].props.disabled, true);
  }
  project = { ...project, id: 804 };
  page.rerender();
  assert.doesNotMatch(textContent(page.getTree()), /workshop|Private conversation/);
});

test('Pipeline asks before moving backwards and keeps table pages separate on retry', async (t) => {
  installBrowserStubs(t);
  const project = { ...sampleProject, id: 805 };
  let down = false;
  const asked = serve(t, (path, method) => {
    if (method === 'PUT') return 409;
    if (path.includes('pipeline-board')) return {
      columns: [
        { stage: 'QUALIFIED', cards: [], count: 0, totals: [] },
        { stage: 'CONTACTED', cards: [{ ...sampleLead, move: sampleLead }], count: 1, totals: [] },
      ],
    };
    if (path.includes('/leads?')) {
      if (down) return 500;
      const page = Number(new URL(path, 'https://test.example').searchParams.get('page'));
      return { leads: [{ ...sampleLead, name: 'Company on page ' + page }], page, pages: 2, total: 51 };
    }
    return {};
  });
  const page = mountTree(() => h(Pipeline, { project, user: sampleUser, refresh: 1 }), {
    stopAt: (fn) => ['ProjectScorecard', 'PipelineSummary', 'SavedViews'].includes(fn.name),
  });
  await flush();
  const column = (name: string) =>
    findAll(page.getTree(), (n) => n.tag === 'section' && n.props['aria-label'] === name)[0];
  const card = findAll(page.getTree(), (n) => n.tag === 'article')[0];
  (card.props.onDragStart as Function)({ dataTransfer: { setData: noop } });
  (column('Qualified').props.onDrop as Function)({ preventDefault: noop });
  assert.equal(asked.some((path) => path.startsWith('PUT')), false);
  assert.match(textContent(column('Contacted')), /Northwind/);
  const form = findAll(page.getTree(), (n) => n.tag === 'form')[0];
  (form.props.onSubmit as Function)({ preventDefault: noop });
  assert.match(textContent(column('Qualified')), /Northwind/);
  await flush();
  await press(page.getTree(), /^Table$/);
  assert.match(textContent(page.getTree()), /Company on page 1/);
  await press(page.getTree(), /^Next$/);
  assert.match(textContent(page.getTree()), /Company on page 2/);
  down = true;
  await press(page.getTree(), /^Previous$/);
  const text = textContent(page.getTree());
  assert.match(text, /Could not load companies/);
  assert.match(text, /Company on page 1/);
  assert.doesNotMatch(text, /Company on page 2/);
  page.unmount();
});

test('Inbox and tasks forget refused answers even on a retry or return visit', async (t) => {
  installBrowserStubs(t);
  forgetSeen();
  t.after(forgetSeen);
  const project = sampleProject;
  let status = 0;
  serve(t, (path) => {
    if (status) return status;
    if (path.includes('/my-tasks?')) return {
      tasks: [{ id: 3, project_id: 1, owner_id: 1, title: 'Private task', done_at: null }],
      counts: { open: 1 }, tz: 'UTC',
    };
    if (path.includes('/inbox?')) return {
      counts: { waiting: 1, all: 1, interested: 0 }, target: { minutes: 60 }, total: 1,
      items: [{ id: 8, lead_id: 7, company: 'Private reply', snippet: 'Ring 5551234', handled_at: null }],
    };
    if (path.endsWith('/incoming')) return [{ id: 8, body: 'Private conversation', from_email: 'sender@example.org' }];
    return [];
  });
  const open = () => mountTree(() => h(RealReact.Fragment, null,
    h(Inbox, { project, user: sampleUser, notify: noop, onChange: noop }),
    h(MyTasks, { project, currentUserId: 1, readOnly: false, refresh: 1 }),
  ));
  // Being busy or out of date is not a refusal, so what was seen stays.
  for (const passing of [409, 429, 500]) {
    status = 0;
    const first = open();
    await flush();
    first.unmount();
    status = passing;
    const back = open();
    await flush();
    assert.match(textContent(back.getTree()), /Private task/, String(passing));
    back.unmount();
  }
  for (const refusal of [404, 403, 401]) {
    status = 0;
    const first = open();
    await flush();
    assert.match(textContent(first.getTree()), /Private reply.*Private conversation.*Private task/);
    first.unmount();
    status = refusal;
    const back = open();
    assert.match(textContent(back.getTree()), /Private task/);
    // Messages can name addresses and numbers in their text, so the Inbox is never kept.
    assert.doesNotMatch(textContent(back.getTree()), /sender@example.org|Private reply|Private conversation|Ring 5551234/);
    await flush();
    assert.doesNotMatch(textContent(back.getTree()), /Private/, String(refusal));
    await press(back.getTree(), /Try again/);
    assert.doesNotMatch(textContent(back.getTree()), /Private/);
    back.unmount();
    const again = open();
    assert.doesNotMatch(textContent(again.getTree()), /Private/);
    again.unmount();
  }
});

test('Companies and Sales show contact channels only after a successful refresh', async (t) => {
  installBrowserStubs(t);
  forgetSeen();
  t.after(forgetSeen);
  const lead = {
    ...sampleLead, contact_name: 'Pat', contact_email: 'pat@example.org', contact_phone: '5551234',
    company_email: 'office@example.org', company_phone: '5559876', contact_locked: false,
  };
  let status = 0;
  let refresh = 1;
  serve(t, (path) => {
    if (path.includes('/leads?')) return status || { leads: [lead], total: 1, pages: 1, page: 1, summary: { total: 1 } };
    if (path.includes('/sales?')) return status || {
      counts: { new: 1 }, sales_people: [], open_count: 1,
      rows: [{ lead_id: 7, name: 'Sales Turbine', step: 'new', owner: null, waiting_minutes: 5, contact_phone: '5554321' }],
    };
    if (path.endsWith('/lead-facets')) return { stage: [], assignee: [] };
    return [];
  });
  const open = () => mountTree(() => h(RealReact.Fragment, null,
    h(Leads, {
      project: sampleProject, user: sampleUser, queue: false, refresh,
      notify: noop, onChange: noop, onTraining: noop, detailId: null, detailTab: 'profile',
    }),
    h(SalesLeads, { project: sampleProject, user: sampleUser, refresh, onChange: noop, notify: noop }),
  ), { stopAt: (fn) => ['SavedViews', 'QualificationJob', 'ArchiveTools', 'ProjectScorecard'].includes(fn.name) });
  const first = open();
  await flush();
  assert.match(textContent(first.getTree()), /pat@example.org.*5551234.*5554321/);
  assert.deepEqual(withoutChannels(lead), {
    ...lead, company_email: '', company_phone: '', contact_email: '', contact_phone: '',
  });
  assert.equal(lead.company_phone, '5559876');
  first.unmount();
  status = 500;
  const back = open();
  t.after(() => back.unmount());
  function checkKept() {
    assert.match(textContent(back.getTree()), /Northwind.*Sales Turbine/);
    assert.doesNotMatch(textContent(back.getTree()), /@example.org|555\d+|Contact locked/);
    assert.equal(findAll(back.getTree(), (n) => /^(mailto|tel):/.test(String(n.props.href))).length, 0);
  }
  checkKept();
  await flush();
  checkKept();
  status = 0;
  refresh++;
  back.rerender();
  await flush();
  assert.match(textContent(back.getTree()), /pat@example.org.*5551234.*5554321/);
  status = 500;
  refresh++;
  back.rerender();
  await flush();
  checkKept();
  status = 403;
  refresh++;
  back.rerender();
  await flush();
  assert.doesNotMatch(textContent(back.getTree()), /Northwind|Sales Turbine/);
});

test('Inbox keeps nothing between visits, and hides an open list once refused', async (t) => {
  installBrowserStubs(t);
  forgetSeen();
  t.after(forgetSeen);
  let status = 0;
  serve(t, (path) => {
    if (status) return status;
    if (path.endsWith('/incoming')) return [{ id: 8, body: 'New message' }];
    if (path.includes('/inbox?')) return {
      counts: { waiting: 1, all: 1, interested: 0 }, target: { minutes: 60 }, total: 1,
      items: [{ id: 8, lead_id: 7, company: 'Reply workshop', subject: 'Call 5551234', handled_at: null }],
    };
    return [];
  });
  const open = () => mountTree(() => h(Inbox, { project: sampleProject, user: sampleUser, notify: noop, onChange: noop }));
  const first = open();
  await flush();
  await flush();
  assert.match(textContent(first.getTree()), /Reply workshop.*New message/);
  status = 500;
  await press(first.getTree(), /^Refresh$/);
  await flush();
  assert.match(textContent(first.getTree()), /Reply workshop.*New message/, 'a busy server is not a refusal');
  first.unmount();
  const back = open();
  assert.doesNotMatch(textContent(back.getTree()), /Reply workshop|New message|5551234/);
  status = 0;
  await flush();
  back.unmount();
  const again = open();
  t.after(() => again.unmount());
  await flush();
  await flush();
  assert.match(textContent(again.getTree()), /Reply workshop/);
  status = 404;
  await press(again.getTree(), /^Refresh$/);
  await flush();
  assert.doesNotMatch(textContent(again.getTree()), /Reply workshop|New message|5551234/);
});

test('Inbox reads a thread only after its list answers, and drops a list once its tab is left', async (t) => {
  installBrowserStubs(t);
  let down = false;
  let message = 'First message';
  let answerList: ((value: unknown) => void) | undefined;
  let hold = false;
  const list = {
    counts: { waiting: 2, all: 2, interested: 0 }, target: { minutes: 60 }, total: 2,
    items: [
      { id: 8, lead_id: 7, company: 'Reply workshop', handled_at: null },
      { id: 9, lead_id: 6, company: 'Second workshop', handled_at: null },
    ],
  };
  const asked = serve(t, (path) => {
    if (path.endsWith('/incoming')) return message ? [{ id: 8, body: message }] : 500;
    if (path.includes('/inbox?')) {
      if (hold) return new Promise((resolve) => { answerList = resolve; });
      return down ? 500 : list;
    }
    return [];
  });
  const page = mountTree(() => h(Inbox, { project: sampleProject, user: sampleUser, notify: noop, onChange: noop }));
  t.after(() => page.unmount());
  const text = () => textContent(page.getTree());
  const threads = () => asked.filter((path) => path.endsWith('/incoming')).length;
  await flush();
  await flush();
  assert.match(text(), /Reply workshop.*First message/);
  assert.equal(threads(), 1);

  message = 'New message';
  hold = true;
  await press(page.getTree(), /^Refresh$/);
  assert.equal(threads(), 1, 'the list has not answered yet');
  assert.match(text(), /First message/);
  hold = false;
  answerList!(500);
  await flush();
  await flush();
  assert.equal(threads(), 1, 'a failed list confirms nothing');
  assert.match(text(), /Reply workshop.*First message/);
  await press(page.getTree(), /Try again/);
  await flush();
  assert.equal(threads(), 2);
  assert.match(text(), /New message/);

  down = true;
  await press(page.getTree(), /^All\b/);
  await flush();
  hold = true;
  await press(page.getTree(), /^Waiting\b/);
  assert.doesNotMatch(text(), /workshop|New message|No messages/, 'a tab that was left starts empty');
  answerList!(list);
  await flush();
  await flush();
  assert.equal(threads(), 3);
  assert.match(text(), /Reply workshop.*New message/);

  message = '';
  hold = down = false;
  await press(page.getTree(), /^Refresh$/);
  await flush();
  assert.match(text(), /Could not load thread.*New message/);
  hold = true;
  await press(page.getTree(), /Try again/);
  assert.doesNotMatch(text(), /Could not load thread/, 'the old error goes while it tries again');
  assert.match(text(), /New message/);
});

test('Pipeline ignores an older board answer after the table is refused, and offers a retry', async (t) => {
  installBrowserStubs(t);
  forgetSeen();
  t.after(forgetSeen);
  const project = { ...sampleProject, id: 808 };
  const board = { columns: [{ stage: 'QUALIFIED', cards: [{ ...sampleLead, move: sampleLead }], count: 1, totals: [] }] };
  let boards: unknown = board;
  let table: unknown = 404;
  const asked = serve(t, (path) => {
    if (path.includes('/leads?')) return table;
    if (path.includes('pipeline-board')) return boards;
    return {};
  });
  const open = () => mountTree(() => h(Pipeline, { project, user: sampleUser, refresh: 1 }), {
    stopAt: (fn) => ['ProjectScorecard', 'PipelineSummary', 'SavedViews'].includes(fn.name),
  });
  const first = open();
  await flush();
  first.unmount();
  let answerBoard!: (value: unknown) => void;
  boards = new Promise((resolve) => { answerBoard = resolve; });
  const late = open();
  await press(late.getTree(), /^Table$/);
  await flush();
  assert.ok(buttons(late.getTree(), /Try again/).length, 'the refusal is shown');
  asked.length = 0;
  answerBoard(board);
  await flush();
  assert.ok(!asked.some((path) => path.includes('/leads?')), 'the board did not come back and ask for its table');
  await press(late.getTree(), /^Kanban$/);
  assert.doesNotMatch(textContent(late.getTree()), /Northwind/);
  late.unmount();
  const seen = open();
  assert.doesNotMatch(textContent(seen.getTree()), /Northwind/, 'the late answer was not kept');
  seen.unmount();

  boards = board;
  const before = open();
  await flush();
  before.unmount();
  boards = 500;
  let answerTable!: (value: unknown) => void;
  table = new Promise((resolve) => { answerTable = resolve; });
  const page = open();
  t.after(() => page.unmount());
  await flush();
  await press(page.getTree(), /^Table$/);
  boards = board;
  await press(page.getTree(), /Try again/);
  await flush();
  answerTable(404);
  await flush();
  assert.doesNotMatch(textContent(page.getTree()), /Northwind|Loading stages/);
  assert.ok(buttons(page.getTree(), /Try again/).length);
});

test('Pipeline forgets the board when the table is refused, and never keeps or guesses a moved card', async (t) => {
  installBrowserStubs(t);
  forgetSeen();
  t.after(forgetSeen);
  const project = { ...sampleProject, id: 807 };
  let board = 0;
  let table = 0;
  serve(t, (path, method) => {
    if (method === 'PUT') { board = 500; return {}; }
    if (path.includes('/leads?')) return table || { leads: [], total: 0, page: 1, pages: 1 };
    if (path.includes('pipeline-board')) return board || {
      columns: [
        { stage: 'QUALIFIED', cards: [{ ...sampleLead, move: sampleLead }], count: 1, totals: [{ currency: 'USD', amount: 100, weighted: 70 }] },
        { stage: 'CONTACTED', cards: [], count: 0, totals: [] },
      ],
    };
    return {};
  });
  const open = (query = '') => mountTree(() => h(Pipeline, { project, user: sampleUser, refresh: 1, query }), {
    stopAt: (fn) => ['ProjectScorecard', 'PipelineSummary', 'SavedViews'].includes(fn.name),
  });
  const move = async (page: ReturnType<typeof open>) => {
    const card = findAll(page.getTree(), (n) => n.tag === 'article')[0];
    (card.props.onDragStart as Function)({ dataTransfer: { setData: noop } });
    const target = findAll(page.getTree(), (n) => n.tag === 'section' && n.props['aria-label'] === 'Contacted')[0];
    (target.props.onDrop as Function)({ preventDefault: noop });
    await flush();
  };
  const plain = open();
  await flush();
  await move(plain);
  assert.match(textContent(plain.getTree()), /Contacted 1 Northwind/);
  plain.unmount();
  const back = open();
  await flush();
  assert.doesNotMatch(textContent(back.getTree()), /Northwind|USD 100/, 'the board from before the move is gone');
  back.unmount();

  board = 0;
  const quiet = open('inactive=7');
  await flush();
  await move(quiet);
  assert.doesNotMatch(textContent(quiet.getTree()), /Northwind/, 'a moved company may no longer match the filter');
  quiet.unmount();

  board = 0;
  const refused = open();
  t.after(() => refused.unmount());
  await flush();
  assert.match(textContent(refused.getTree()), /Northwind/);
  table = 404;
  await press(refused.getTree(), /^Table$/);
  await flush();
  await press(refused.getTree(), /^Kanban$/);
  assert.doesNotMatch(textContent(refused.getTree()), /Northwind/);
});

test('Pipeline hides both moved totals through a failed refresh and keeps other totals', async (t) => {
  installBrowserStubs(t);
  const project = { ...sampleProject, id: 806 };
  const total = (currency: string) => [{ currency, amount: 100, weighted: 70 }];
  let saved = false;
  serve(t, (path, method) => {
    if (method === 'PUT') {
      saved = true;
      return {};
    }
    if (path.includes('pipeline-board')) return saved ? 500 : {
      columns: [
        { stage: 'QUALIFIED', cards: [{ ...sampleLead, move: sampleLead }], count: 1, totals: total('USD') },
        { stage: 'CONTACTED', cards: [], count: 0, totals: total('EUR') },
        { stage: 'REPLIED', cards: [], count: 0, totals: total('GBP') },
      ],
    };
    return {};
  });
  const page = mountTree(() => h(Pipeline, { project, user: sampleUser, refresh: 1 }), {
    stopAt: (fn) => ['ProjectScorecard', 'PipelineSummary', 'SavedViews'].includes(fn.name),
  });
  t.after(() => page.unmount());
  await flush();
  assert.match(textContent(page.getTree()), /USD 100.*EUR 100.*GBP 100/);
  const card = findAll(page.getTree(), (n) => n.tag === 'article')[0];
  (card.props.onDragStart as Function)({ dataTransfer: { setData: noop } });
  const target = findAll(page.getTree(), (n) => n.tag === 'section' && n.props['aria-label'] === 'Contacted')[0];
  (target.props.onDrop as Function)({ preventDefault: noop });
  for (const phase of ['saving', 'failed']) {
    if (phase === 'failed') await flush();
    assert.doesNotMatch(textContent(page.getTree()), /USD 100|EUR 100/);
    assert.match(textContent(page.getTree()), /Contacted 1 Northwind.*GBP 100/);
  }
  assert.match(textContent(page.getTree()), /Try later/);
});

test('Lead Library drops a READY preview immediately on add, completion, cancellation or failure', async (t) => {
  installBrowserStubs(t);
  forgetSeen();
  t.after(forgetSeen);
  const project = sampleProject;
  const ready = {
    id: 4, status: 'READY', eligible: 2, fresh: 2, already_in_project: 0, ambiguous: 0,
    in_other_projects: 0, blocked_contacts: 0, overlaps: 0, preview: [{ name: 'Library Pumps' }],
  };
  let next = '';
  serve(t, (path) => {
    if (path.endsWith('/catalog')) return { services: [] };
    if (path.endsWith('/jobs/active')) return { project_id: project.id, job: ready };
    if (path.endsWith('/add') || path.endsWith('/cancel')) return { ...ready, status: next, added: 2 };
    return [];
  });
  const other = { ...project, id: 2 };
  const projects = [project, other];
  const open = (current = project) => mountTree(() => h(LeadLibrary, { project: current, projects, user: sampleUser }));
  for (next of ['CANCELLED', 'ADDING', 'DONE', 'FAILED']) {
    const page = open();
    await flush();
    assert.match(textContent(page.getTree()), /Library Pumps/);
    await press(page.getTree(), next === 'CANCELLED' ? /^Cancel$/ : /Add 2 companies/);
    page.unmount();
    const back = open();
    assert.doesNotMatch(textContent(back.getTree()), /Library Pumps/, next);
    back.unmount();
  }
  // The active-job endpoint can also restore that search from another project.
  const first = open();
  await flush();
  first.unmount();
  const elsewhere = open(other);
  await flush();
  next = 'CANCELLED';
  await press(elsewhere.getTree(), /^Cancel$/);
  elsewhere.unmount();
  const original = open();
  assert.doesNotMatch(textContent(original.getTree()), /Library Pumps/);
  original.unmount();
});

test('only a successful project deletion forgets all its views and leaves other projects alone', async (t) => {
  installBrowserStubs(t);
  t.after(forgetSeen);
  const project = sampleProject;
  const keys = ['inbox', 'tasks'].map((view) => projectScope(project, view) + 'page');
  const other = projectScope({ ...project, id: 10 }, 'tasks') + 'page';
  for (const key of [...keys, other]) rememberSeen(key, 'kept');
  let blocked = true;
  let deleted = false;
  serve(t, (_, method) => method === 'DELETE' ? (blocked ? 409 : {}) : {});
  const page = mountTree(() => h(DeleteProjectDialog, {
    project, onClose: noop, onDeleted: () => { deleted = true; },
  }));
  await flush();
  const input = findAll(page.getTree(), (n) => n.tag === 'input')[0];
  (input.props.onChange as Function)({ target: { value: project.name } });
  const submit = () => (findAll(page.getTree(), (n) => n.tag === 'form')[0].props.onSubmit as Function)({ preventDefault: noop });
  await submit();
  assert.equal(deleted, false);
  for (const key of keys) assert.equal(lastSeen(key), 'kept');
  blocked = false;
  await submit();
  assert.equal(deleted, true);
  for (const key of keys) assert.equal(lastSeen(key), undefined);
  assert.equal(lastSeen(other), 'kept');
  page.unmount();
});

test('Today, Pipeline, Library and company panels remove refused previews from the page and memory', async (t) => {
  installBrowserStubs(t);
  forgetSeen();
  t.after(forgetSeen);
  const project = sampleProject;
  const user = sampleUser;
  const base = '/projects/1/leads/7';
  let refused = false;
  serve(t, (path) => {
    if (refused) return 404;
    if (path.includes('/today?')) return {
      kind: 'sales', person: user, calls_today: [], to_schedule: [], offers_waiting: [],
      new_leads: [{ lead_id: 7, name: 'Day Pumps', contact_phone: '5557654', step: 'new', owner: null }],
    };
    if (path.includes('pipeline-board')) return {
      columns: [{ stage: 'QUALIFIED', cards: [sampleLead], count: 1, totals: [] }],
    };
    if (path.endsWith('/catalog')) return { services: [] };
    if (path.endsWith('/jobs/active')) return {
      project_id: 1, job: {
        id: 1, status: 'READY', eligible: 1, fresh: 1, already_in_project: 0, ambiguous: 0,
        in_other_projects: 0, blocked_contacts: 0, overlaps: 0, preview: [{ name: 'Library Pumps' }],
      },
    };
    if (path.endsWith('/dna')) return { run: null, missing: [], source_counts: { pages: 0, notes: 0 } };
    if (path.endsWith('/video')) return { video: null, reason: 'Video details', hosts: [] };
    return [];
  });
  const open = () => mountTree(() => h(RealReact.Fragment, null,
    h(Today, { project, user, refresh: 1, notify: noop, onChange: noop }),
    h(Pipeline, { project, user, refresh: 1 }),
    h(LeadLibrary, { project, user }),
    h(CompanyDna, { project, base, user, lead: sampleLead }),
    h(CompanyVideo, { project, base, leadId: 7, refresh: 1, isSales: false, notify: noop, onChanged: noop }),
  ), { stopAt: (fn) => [
    'NextAction', 'AuditWeek', 'TodayWhatChanged', 'FestiveSlot', 'ProjectScorecard', 'PipelineSummary', 'SavedViews',
  ].includes(fn.name) });
  const first = open();
  await flush();
  assert.match(textContent(first.getTree()), /Day Pumps.*5557654/);
  first.unmount();
  refused = true;
  const back = open();
  assert.match(textContent(back.getTree()), /Day Pumps.*Northwind.*Library Pumps.*Run the DNA check.*Video details/);
  assert.doesNotMatch(textContent(back.getTree()), /5557654/);
  await flush();
  const privateData = /Day Pumps|Northwind|Library Pumps|Run the DNA check|Video details/;
  assert.doesNotMatch(textContent(back.getTree()), privateData);
  back.unmount();
  const again = open();
  assert.doesNotMatch(textContent(again.getTree()), privateData);
  again.unmount();
});

test('a rate-limited Library poll resumes the search and clears its new preview on cancellation', async (t) => {
  installBrowserStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  forgetSeen();
  t.after(forgetSeen);
  let polls = 0;
  const job = { id: 7, files_read: 0, scanned: 0, matched: 0, added: 0 };
  serve(t, (path) => {
    if (path.endsWith('/catalog')) return { services: [] };
    if (path.endsWith('/jobs/active')) return { project_id: 1, job: { ...job, status: 'FINDING' } };
    if (path.endsWith('/jobs/7')) return ++polls === 1 ? 429 : {
      ...job, status: 'READY', eligible: 1, fresh: 1, already_in_project: 0, ambiguous: 0,
      in_other_projects: 0, blocked_contacts: 0, overlaps: 0, preview: [{ name: 'Found Pumps' }],
    };
    if (path.endsWith('/cancel')) return { ...job, status: 'CANCELLED' };
    return [];
  });
  const open = () => mountTree(() => h(LeadLibrary, { project: sampleProject, user: sampleUser }));
  const page = open();
  await flush();
  for (const wait of [2000, 4000]) {
    t.mock.timers.tick(wait);
    await flush();
  }
  assert.equal(polls, 2);
  assert.match(textContent(page.getTree()), /Found Pumps/);
  await press(page.getTree(), /^Cancel$/);
  page.unmount();
  const back = open();
  assert.doesNotMatch(textContent(back.getTree()), /Found Pumps/);
  back.unmount();
});
