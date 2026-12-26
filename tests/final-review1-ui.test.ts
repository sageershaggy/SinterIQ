import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as steps from '../shared/funnels';
import * as scheduling from '../shared/send-later';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import { screenDraftInput } from '../server/email-projection';

const { stepCondition, stepChannelLabels, stepTitle } = steps;
const { formatScheduledTime } = scheduling;

const source = (file: string) =>
  readFileSync(new URL('../src/' + file + '.tsx', import.meta.url), 'utf8');

test('provider screening removes encoded addresses, international phones, names and private notes', () => {
  const value = screenDraftInput(
    {
      content: 'Team%20Weber https://example.org/?to=secret%2540example.org +49 (0)30/123 456',
      evidence: ['Internal only', 'Call 123/45', 'Review on 2026-12-15'],
    },
    { names: ['Team Weber'], phones: ['12345'], notes: 'Internal only' },
  );
  assert.doesNotMatch(JSON.stringify(value), /Weber|secret|%40|123|456|Internal/);
  assert.match(value.evidence[2], /2026-12-15/);
});

test('funnel editor preserves unconditional and no-reply steps on load and save', () => {
  const editor = source('Funnels');
  assert.match(editor, /condition: stepCondition\(step, idx\)/);
  assert.match(editor, /condition: stepCondition\(step, index\)/);
  assert.equal(editor.match(/\{conditionPicker\}/g)?.length, 4);
  for (const condition of [undefined, 'if_no_reply'] as const) {
    const loaded = stepCondition({ condition }, 1);
    assert.equal(stepCondition({ condition: loaded }, 1), condition);
    assert.equal(stepCondition({ condition }, 0), undefined);
  }
});

test('composer and Outbox show Berlin wall time through winter and summer', () => {
  for (const iso of ['2026-01-15T08:00:00Z', '2026-07-15T07:00:00Z']) {
    const scheduled_for = Date.parse(iso);
    const actual = formatScheduledTime({
      scheduled_for,
      recipient_zone: 'Europe/Berlin',
      lead_country: 'India',
    });
    assert.equal(
      actual,
      new Date(iso).toLocaleString([], {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Europe/Berlin',
      }),
    );
  }
  assert.equal(source('EmailComposer').match(/formatScheduledTime\(/g)?.length, 2);
  assert.match(source('OutboxPanel'), /formatScheduledTime\(item\)/);
});

test('View as disables reply, AI, triage, call logging and skip with the read-only tip', async () => {
  const hooks = registerHooks({
    load(url, ctx, next) {
      return url.endsWith('.css')
        ? { format: 'module', source: '', shortCircuit: true }
        : next(url, ctx);
    },
  });
  try {
    const { ReplyForm } = await import('../src/IncomingReplies');
    const { ViewAsContext } = await import('../src/ViewAs');
    const value = {
      readOnly: true,
      readOnlyTip: VIEW_AS_READ_ONLY_TIP,
    } as import('../src/ViewAs').ViewAsContextValue;
    const html = renderToStaticMarkup(
      h(
        ViewAsContext.Provider,
        { value },
        h(ReplyForm, {
          defaultOpen: true,
          base: '/fixture',
          message: { id: 1, subject: 'Hello', from_email: 'a@example.org' },
          onSent() {},
        }),
      ),
    );
    const controls = html.match(/<(?:button|textarea)\b[^>]*>/g) || [];
    assert.equal(controls.length, 3);
    for (const control of controls) {
      assert.match(control, /disabled=""/);
      assert.ok(control.includes('title="' + VIEW_AS_READ_ONLY_TIP + '"'));
    }
  } finally {
    hooks.deregister();
  }
  assert.equal(
    source('Inbox').match(/title=\{writeTip\}\s+disabled=\{rowsLocked \|\| triageBusy/g)?.length,
    7,
  );
  assert.match(source('Inbox'), /const rowsLocked = readOnly \|\|/);
  const calls = source('Calls');
  assert.match(
    calls,
    /disabled=\{readOnly \|\| skippingId === task.id\}\s+title=\{readOnly \? readOnlyTip/,
  );
  assert.match(
    calls,
    /disabled=\{readOnly\}\s+title=\{readOnly \? readOnlyTip : undefined\}\s+onClick=\{\(\) =>\s+setUpdating\(\{/,
  );
});

test('revenue keys identify deals and sequence reviews label all four channels', () => {
  assert.match(source('ScorecardView'), /<tr key=\{deal.deal_id\}>/);
  assert.deepEqual(stepChannelLabels, {
    email: 'Email',
    call: 'Call task',
    task: 'Task',
    stop: 'Stop sequence',
  });
  assert.equal(
    stepTitle({ channel: 'task', title: 'Review account', delay_days: 1 }),
    'Review account',
  );
  assert.equal(stepTitle({ channel: 'stop', note: 'Finish here', delay_days: 1 }), 'Finish here');
  for (const file of ['EmailComposer', 'Funnels']) {
    assert.ok((source(file).match(/stepChannelLabels\[/g)?.length || 0) >= 2);
    assert.match(source(file), /stepTitle\(step\)/);
  }
});
