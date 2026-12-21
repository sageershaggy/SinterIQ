import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { createApp } from '../server/app';
import { adminOnly } from '../server/auth';
import { SANDBOX_GUIDES_ORIGIN } from '../server/guides';
import { salesAllowlist, salesOrAdmin } from '../server/roles';
import { byTool, catalogue, catalogueKey } from '../server/assistant/catalogue';
import { isKnownTool } from '../server/assistant/tools';

const project = '/api/projects/:projectId';
type Layer = {
  handle: { stack?: Layer[] };
  route?: {
    path: string | string[];
    methods: Record<string, boolean>;
    stack: Layer[];
  };
};

function registered(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-catalogue-'));
  // Express 5 keeps matchers, not the original mount paths. Observe use() as in access-matrix.
  const use = t.mock.method(
    express.Router.prototype as { use: (...args: unknown[]) => unknown },
    'use',
  );
  const { app, db } = createApp({
    dataDir: dir,
    runJobs: false,
    origin: SANDBOX_GUIDES_ORIGIN,
    guidesDir: dir,
  });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  use.mock.restore();
  const mounts = new Map<unknown, string[]>();
  const adminPrefixes: string[] = [];
  for (const { arguments: args } of use.mock.calls) {
    const [mount, ...handlers] = typeof args[0] === 'function' ? ['', ...args] : args;
    if (typeof mount !== 'string' && !Array.isArray(mount)) continue;
    if (handlers.flat().includes(adminOnly)) adminPrefixes.push(...[mount].flat());
    for (const handler of handlers.flat()) {
      if (typeof handler === 'function' && 'stack' in handler) {
        mounts.set(handler, [
          ...(mounts.get(handler) ?? []),
          ...[mount].flat().map((p) => (p === '/' ? '' : p)),
        ]);
      }
    }
  }

  // Observers and handlers can register separately under the same key.
  const routes = new Map<string, Set<unknown>>();
  function walk(stack: Layer[], prefix = '') {
    for (const { route, handle } of stack) {
      if (!route) {
        if (handle.stack) {
          const prefixes = mounts.get(handle);
          assert.ok(prefixes, 'Missing Express router mount');
          for (const mount of prefixes) walk(handle.stack, prefix + mount);
        }
        continue;
      }
      for (const pattern of [route.path].flat()) {
        assert.equal(typeof pattern, 'string');
        const path = prefix + pattern;
        if (path !== '/api' && !path.startsWith('/api/')) continue;
        for (const [method, enabled] of Object.entries(route.methods)) {
          if (!enabled) continue;
          const key = catalogueKey(method, path);
          const handlers = routes.get(key) ?? new Set<unknown>();
          if (adminPrefixes.some((root) => path === root || path.startsWith(root + '/'))) {
            handlers.add(adminOnly);
          }
          for (const layer of route.stack) handlers.add(layer.handle);
          routes.set(key, handlers);
        }
      }
    }
  }
  walk((app.router as unknown as { stack: Layer[] }).stack);
  return routes;
}

test('catalogue matches every registered /api method and path exactly once', (t) => {
  const routes = registered(t);
  const keys = catalogue.map(({ method, path }) => catalogueKey(method, path));
  assert.ok(routes.has('GET /api/health'));
  assert.ok(routes.has('GET /api/guides/'), 'expected the mounted guides router');
  assert.deepEqual(keys.sort(), [...routes.keys()].sort());

  for (const entry of catalogue) {
    const key = catalogueKey(entry.method, entry.path);
    const handlers = routes.get(key)!;
    if (handlers.has(adminOnly)) assert.deepEqual(entry.roles, ['admin'], key);
    if (handlers.has(salesOrAdmin)) assert.deepEqual(entry.roles, ['admin', 'sales'], key);
  }

  const counts = new Map<string, number>();
  for (const { area, exposure } of catalogue) {
    for (const label of [area, exposure]) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  t.diagnostic(JSON.stringify({ total: catalogue.length, ...Object.fromEntries(counts) }));
});

test('Sales access stays within salesGuard and respects additional handler checks', () => {
  const allowed = new Set(
    salesAllowlist.map(({ method, path }) => catalogueKey(method, project + path)),
  );
  for (const { method, path, roles } of catalogue) {
    const key = catalogueKey(method, path);
    if (path === project || path.startsWith(project + '/')) {
      if (roles.includes('sales')) assert.ok(allowed.has(key), key);
    } else if (path.startsWith('/api/lead-library/') || path === '/api/me/daily-progress') {
      assert.ok(!roles.includes('sales'), key);
    }
    if (path.endsWith('/sales/take')) assert.deepEqual(roles, ['sales'], key);
  }
});

test('Manager checks inside handlers also restrict the catalogue', () => {
  const restricted = new Set([
    'POST /signals/discover-boards',
    'POST /signals/upwork/sync-services',
    'POST /archive',
    'POST /restore',
    'GET /not-a-fit',
    'POST /leads/:leadId/reopen',
  ]);
  for (const { method, path, roles } of catalogue) {
    if (
      path.startsWith('/api/admin/') ||
      path.startsWith(project + '/alerts') ||
      path.startsWith(project + '/signals/queries') ||
      (path.startsWith(project) && restricted.has(catalogueKey(method, path.slice(project.length))))
    ) {
      assert.deepEqual(roles, ['admin'], catalogueKey(method, path));
    }
  }
});

test('assistant audit and tool controls are Manager-only and forbidden to tools', () => {
  for (const [method, route] of [
    ['GET', 'audit'],
    ['PUT', 'tools'],
    ['PUT', 'members/:accountId/block'],
  ]) {
    const path = project + '/assistant/' + route;
    assert.deepEqual(
      catalogue.find((entry) => entry.method === method && entry.path === path),
      {
        method,
        path,
        area: 'assistant',
        roles: ['admin'],
        rowRule: 'project',
        sensitivity: 'never',
        effect: 'admin',
        exposure: 'forbidden',
        tool: null,
      },
    );
  }
});

test('only enabled entries name a tool and every name is registered', () => {
  for (const { method, path, exposure, tool } of catalogue) {
    const key = catalogueKey(method, path);
    if (exposure === 'enabled') {
      assert.ok(tool && isKnownTool(tool), key + ' references ' + tool);
    } else {
      assert.equal(tool, null, key);
    }
  }
  assert.ok(byTool('get_company').some((entry) => entry.path === project + '/leads/:leadId'));
  assert.deepEqual(byTool('unknown'), []);
});

test('sensitive operations stay forbidden even if left without a tool', () => {
  for (const { method, path, sensitivity, exposure } of catalogue) {
    if (
      /^\/api\/(auth|users|admin\/view-as|workspace\/exports?)(\/|$)/.test(path) ||
      /^\/api\/account\/(admins|calendar|extension|slack)(\/|$)/.test(path) ||
      path === '/api/guides/:phase/:file' ||
      /^\/api\/settings\/(llm|jev|signup-domains|system-email|tavily|google-places|upwork)(\/|$)/.test(
        path,
      ) ||
      /\/assistant\/(members|actions\/:id\/(confirm|cancel|undo))$/.test(path) ||
      /\/(export|download|invite\.ics|incoming|mailbox|mailbox\/settings|mailbox\/email)$/.test(
        path,
      ) ||
      (method === 'DELETE' && path === project)
    ) {
      const key = catalogueKey(method, path);
      assert.equal(exposure, 'forbidden', key);
      assert.equal(sensitivity, 'never', key);
    }
  }
});
