import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const hooks = registerHooks({
  load(url, ctx, next) {
    return url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : next(url, ctx);
  },
});

const { canEditTemplate, canManageSnippet } = await import('../src/TemplateLibrary');
hooks.deregister();

test('canEditTemplate gates Edit by retired status, Manager role, and BDA own draft ownership', () => {
  // Retired templates can never be edited (even by Managers or the owner).
  assert.equal(canEditTemplate({ status: 'RETIRED', owner_id: 1 }, true, 1), false);
  assert.equal(canEditTemplate({ status: 'RETIRED', owner_id: 2 }, false, 2), false);

  // Approved templates can be edited by Managers only, never by BDAs (even their own).
  assert.equal(canEditTemplate({ status: 'APPROVED', owner_id: 2 }, true, 1), true);
  assert.equal(canEditTemplate({ status: 'APPROVED', owner_id: 2 }, false, 2), false);
  assert.equal(canEditTemplate({ status: 'APPROVED', owner_id: 1 }, false, 2), false);

  // Draft templates can be edited by Managers or the BDA who owns them, never another BDA.
  assert.equal(canEditTemplate({ status: 'DRAFT', owner_id: 2 }, true, 1), true);
  assert.equal(canEditTemplate({ status: 'DRAFT', owner_id: 2 }, false, 2), true);
  assert.equal(canEditTemplate({ status: 'DRAFT', owner_id: 3 }, false, 2), false);
  assert.equal(canEditTemplate({ status: 'DRAFT', owner_id: null }, false, 2), false);
});

test('canManageSnippet allows Managers or the snippet owner only', () => {
  assert.equal(canManageSnippet({ owner_id: 2 }, true, 1), true);
  assert.equal(canManageSnippet({ owner_id: 1 }, true, 1), true);
  assert.equal(canManageSnippet({ owner_id: 2 }, false, 2), true);
  assert.equal(canManageSnippet({ owner_id: 3 }, false, 2), false);
  assert.equal(canManageSnippet({ owner_id: 3 }, false, undefined), false);
});
