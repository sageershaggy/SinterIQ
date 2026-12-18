import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import {
  applyProviderRefresh,
  applyAssistantSave,
  ASSISTANT_STATE_TEXT,
  AssistantSettingsView,
  assistantStateText,
  buildAssistantSavePayload,
  canToggleAssistantSwitch,
  formatAssistantProvider,
  isRevisionConflict,
  validateMonthlyTokens,
  type AssistantReason,
  type AssistantSettingsResponse,
} from '../src/AssistantSettings';

function renderedText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function sampleData(overrides: Partial<AssistantSettingsResponse> = {}): AssistantSettingsResponse {
  return {
    enabled: false,
    monthly_tokens: 5_000_000,
    revision: 1,
    used_this_month: 12_345,
    reason: 'locked',
    provider: 'openai_compatible',
    model: 'gpt-4.1-mini',
    ...overrides,
  };
}

test('1. renders the exact plain sentence, badge, usage, provider, model and switch lock for every state', () => {
  const cases: Array<{
    reason: AssistantReason;
    enabled: boolean;
    sentence: string;
    badge: string;
    switchDisabled: boolean;
    provider?: string;
    providerLabel?: string;
  }> = [
    {
      reason: 'locked',
      enabled: false,
      sentence: 'Chat is locked on this server.',
      badge: 'Locked',
      switchDisabled: true,
    },
    {
      reason: 'wrong_provider',
      enabled: false,
      sentence: 'Chat needs an OpenAI-compatible provider. Choose one under AI provider.',
      badge: 'Locked',
      switchDisabled: true,
      provider: 'gemini',
      providerLabel: 'Google Gemini',
    },
    {
      reason: 'no_key',
      enabled: false,
      sentence: 'Add an AI key first.',
      badge: 'Locked',
      switchDisabled: true,
    },
    {
      reason: 'untested_model',
      enabled: true,
      sentence: 'This model has not passed the chat test yet, so chat stays locked.',
      badge: 'Locked',
      switchDisabled: true,
    },
    {
      reason: 'off',
      enabled: false,
      sentence: 'Chat is ready. Turn it on for your team.',
      badge: 'Off',
      switchDisabled: false,
    },
    {
      reason: null,
      enabled: true,
      sentence: 'Chat is on.',
      badge: 'On',
      switchDisabled: false,
    },
  ];

  assert.equal(Object.keys(ASSISTANT_STATE_TEXT).length, 6);

  for (const c of cases) {
    assert.equal(assistantStateText(c.reason), c.sentence);
    assert.equal(canToggleAssistantSwitch(c.reason), !c.switchDisabled);

    const data = sampleData({
      reason: c.reason,
      enabled: c.enabled,
      provider: c.provider ?? 'openai_compatible',
      model: 'gpt-4.1-mini',
    });
    const html = renderToStaticMarkup(
      React.createElement(AssistantSettingsView, {
        data,
        draft: { enabled: c.enabled, monthly_tokens: String(data.monthly_tokens) },
      }),
    );
    const text = renderedText(html);

    assert.ok(text.includes(c.sentence), `missing sentence for ${String(c.reason)}: ${text}`);
    assert.ok(text.includes(c.badge), `missing badge ${c.badge} for ${String(c.reason)}`);
    assert.ok(text.includes('12,345'), 'should show tokens used this month');
    assert.ok(text.includes('5,000,000'), 'should show monthly token limit');
    assert.ok(
      text.includes(c.providerLabel ?? 'OpenAI-compatible'),
      `should show formatted provider for ${String(c.reason)}`,
    );
    assert.ok(text.includes('gpt-4.1-mini'), 'should show model in use');
    assert.ok(text.includes('Chat model'), 'should label the active chat model');
    assert.ok(
      text.includes('Must pass the Assistant AI test before chat can be switched on.'),
      'should explain that the chat model must pass the Assistant AI test',
    );

    const switchTag = html.match(/<input[^>]*name="assistant_enabled"[^>]*>/)?.[0] ?? '';
    assert.ok(switchTag.includes('role="switch"'), 'switch input must have role="switch"');
    if (c.switchDisabled) {
      assert.ok(switchTag.includes('disabled=""'), `switch must be disabled for ${String(c.reason)}`);
    } else {
      assert.ok(
        !switchTag.includes('disabled=""'),
        `switch must be enabled for ${String(c.reason)}`,
      );
    }

    // Monthly limit input and Save button remain enabled in every state when not readOnly.
    const limitTag = html.match(/<input[^>]*name="monthly_tokens"[^>]*>/)?.[0] ?? '';
    assert.ok(limitTag, 'monthly_tokens input must render');
    assert.ok(
      !limitTag.includes('disabled=""'),
      `monthly limit must stay editable for ${String(c.reason)}`,
    );
    const submitTag = html.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? '';
    assert.ok(submitTag, 'submit button must render');
    assert.ok(
      !submitTag.includes('disabled=""'),
      `save button must stay enabled for ${String(c.reason)}`,
    );
  }

  // Escapes unusual model names safely as text.
  const xssHtml = renderToStaticMarkup(
    React.createElement(AssistantSettingsView, {
      data: sampleData({ model: '<script>alert(1)</script>' }),
      draft: { enabled: false, monthly_tokens: '5000000' },
    }),
  );
  assert.ok(!xssHtml.includes('<script>'));
  assert.ok(xssHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(formatAssistantProvider('openai_compatible'), 'OpenAI-compatible');
  assert.equal(formatAssistantProvider('gemini'), 'Google Gemini');
});

test('2. every control has accessible labels and associations', () => {
  const html = renderToStaticMarkup(
    React.createElement(AssistantSettingsView, {
      data: sampleData({ reason: 'off', enabled: false }),
      draft: { enabled: false, monthly_tokens: '5000000' },
    }),
  );

  assert.match(html, /aria-labelledby="assistant-settings-heading"/);
  assert.match(html, /<h2 id="assistant-settings-heading">/);
  assert.match(html, /<label[^>]*for="assistant-chat-enabled"/);
  assert.match(html, /<input[^>]*id="assistant-chat-enabled"[^>]*role="switch"/);
  assert.match(html, /<label[^>]*for="assistant-monthly-tokens"/);
  assert.match(
    html,
    /<input[^>]*id="assistant-monthly-tokens"[^>]*aria-describedby="assistant-monthly-tokens-hint"/,
  );
  assert.match(html, /id="assistant-monthly-tokens-hint"/);
});

test('3. validates monthly limit bounds, protects switch while locked, and updates revision/reason on save', () => {
  assert.deepEqual(validateMonthlyTokens('10000'), { ok: true, value: 10_000 });
  assert.deepEqual(validateMonthlyTokens('100000000'), { ok: true, value: 100_000_000 });
  assert.equal(validateMonthlyTokens('9999').ok, false);
  assert.equal(validateMonthlyTokens('100000001').ok, false);
  assert.equal(validateMonthlyTokens('10000.5').ok, false);
  assert.equal(validateMonthlyTokens('').ok, false);
  assert.equal(validateMonthlyTokens('abc').ok, false);

  // Locked state: monthly limit can be saved, enabled stays as stored on server.
  const lockedPayload = buildAssistantSavePayload(
    sampleData({ reason: 'locked', enabled: false, revision: 3 }),
    { enabled: true, monthly_tokens: '2500000' },
  );
  assert.deepEqual(lockedPayload, {
    ok: true,
    payload: { enabled: false, monthly_tokens: 2_500_000, revision: 3 },
  });

  // Untested model with previously enabled=true preserves enabled=true when saving monthly limit.
  const untestedPayload = buildAssistantSavePayload(
    sampleData({ reason: 'untested_model', enabled: true, revision: 4 }),
    { enabled: false, monthly_tokens: '3000000' },
  );
  assert.deepEqual(untestedPayload, {
    ok: true,
    payload: { enabled: true, monthly_tokens: 3_000_000, revision: 4 },
  });

  // Off state: switch change is included in save payload and transitions reason to ready (null).
  const offData = sampleData({ reason: 'off', enabled: false, revision: 5 });
  const offPayload = buildAssistantSavePayload(offData, {
    enabled: true,
    monthly_tokens: '4000000',
  });
  assert.deepEqual(offPayload, {
    ok: true,
    payload: { enabled: true, monthly_tokens: 4_000_000, revision: 5 },
  });
  const afterEnable = applyAssistantSave(offData, {
    enabled: true,
    monthly_tokens: 4_000_000,
    revision: 6,
  });
  assert.equal(afterEnable.reason, null);
  assert.equal(afterEnable.revision, 6);
  assert.equal(afterEnable.enabled, true);

  // Ready state turned off transitions reason back to 'off'.
  const afterDisable = applyAssistantSave(afterEnable, {
    enabled: false,
    monthly_tokens: 4_000_000,
    revision: 7,
  });
  assert.equal(afterDisable.reason, 'off');
  assert.equal(afterDisable.revision, 7);

  // Locked state keeps reason locked after monthly limit save.
  const afterLockedSave = applyAssistantSave(sampleData({ reason: 'locked', revision: 1 }), {
    enabled: false,
    monthly_tokens: 2_000_000,
    revision: 2,
  });
  assert.equal(afterLockedSave.reason, 'locked');
  assert.equal(afterLockedSave.monthly_tokens, 2_000_000);
  assert.equal(afterLockedSave.revision, 2);
});

test('4. handles 409 revision conflicts with error alert + Refresh button, and disables all controls in View as', () => {
  const conflictMessage = 'This record changed in another session. Refresh before saving.';
  assert.equal(isRevisionConflict(conflictMessage), true);
  assert.equal(isRevisionConflict('Network error'), false);

  const conflictHtml = renderToStaticMarkup(
    React.createElement(AssistantSettingsView, {
      data: sampleData({ reason: 'off', enabled: false }),
      draft: { enabled: true, monthly_tokens: '5000000' },
      error: conflictMessage,
      stale: true,
      onRefresh: () => undefined,
    }),
  );
  assert.ok(conflictHtml.includes('role="alert"'));
  assert.ok(renderedText(conflictHtml).includes(conflictMessage));
  assert.ok(renderedText(conflictHtml).includes('Refresh'));

  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(AssistantSettingsView, {
      data: sampleData({ reason: null, enabled: true }),
      draft: { enabled: true, monthly_tokens: '5000000' },
      readOnly: true,
      readOnlyTip: VIEW_AS_READ_ONLY_TIP,
    }),
  );
  const inputs = readOnlyHtml.match(/<input\b[^>]*>/g) ?? [];
  assert.equal(inputs.length, 2, 'expected switch input and monthly token input');
  for (const input of inputs) {
    assert.ok(input.includes('disabled=""'), `input must be disabled in View as: ${input}`);
  }
  assert.match(
    readOnlyHtml,
    new RegExp(`type="submit"[^>]*disabled=""[^>]*title="${VIEW_AS_READ_ONLY_TIP}"`),
  );
});

test('a provider save refreshes readiness without replacing the draft or advancing its revision', () => {
  const settings = fs.readFileSync('src/Settings.tsx', 'utf8');
  assert.ok(!settings.includes('key={providerSaves}'));
  assert.ok(settings.includes('providerSaves={providerSaves}'));
  const original = sampleData({ reason: 'off' });
  const fresh = sampleData({ provider: 'gemini', model: 'new-model', reason: 'wrong_provider', revision: 2 });
  const data = applyProviderRefresh(original, fresh);
  assert.equal(data.revision, original.revision);
  const draft = { enabled: true, monthly_tokens: '123456' };
  const html = renderToStaticMarkup(React.createElement(AssistantSettingsView, { data, draft }));
  assert.ok(html.includes('new-model') && html.includes('Google Gemini'));
  assert.ok(html.includes(assistantStateText('wrong_provider')));
  assert.ok(html.includes('value="123456"'));
  assert.deepEqual(buildAssistantSavePayload(applyProviderRefresh(data, original), draft), {
    ok: true, payload: { enabled: true, monthly_tokens: 123456, revision: 1 },
  });
});

test('5. Settings.tsx hides AssistantSettings from BDA and Sales (admin-only mounting) and wires View as readOnly', () => {
  const settingsSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/Settings.tsx'),
    'utf8',
  );
  const mounts = settingsSource.match(/<AssistantSettings\b/g) ?? [];
  assert.equal(mounts.length, 1, 'AssistantSettings should be mounted once in Settings.tsx');
  assert.match(
    settingsSource,
    /import \{ AssistantSettings \} from '\.\/AssistantSettings';/,
    'Settings.tsx must import AssistantSettings',
  );
  assert.match(
    settingsSource,
    /import '\.\/AssistantSettings\.css';/,
    'Settings.tsx must import AssistantSettings.css',
  );
  assert.match(
    settingsSource,
    /user\.role === 'admin' && \(\s*<AssistantSettings[\s\S]*?notify=\{notify\}[\s\S]*?readOnly=\{readOnly\}[\s\S]*?readOnlyTip=\{readOnlyTip\}[\s\S]*?onSaved=\{\(\) => setAssistantSaves\(\(count\) => count \+ 1\)\}/,
    'AssistantSettings must be gated to admin only, receive readOnly props, and notify Settings on save',
  );
  assert.match(
    settingsSource,
    /<AiTaskModels[\s\S]*?assistantSaves=\{assistantSaves\}/,
    'Settings must pass assistantSaves to AiTaskModels so chat status refreshes after Assistant saves',
  );
  const assistantSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/AssistantSettings.tsx'),
    'utf8',
  );
  assert.match(assistantSource, /onSaved\?: \(\) => void;/);
  assert.match(assistantSource, /notify\('Assistant settings saved\.'\);\s*onSaved\?\.\(\);/);
});
