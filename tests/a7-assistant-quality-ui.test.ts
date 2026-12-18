import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AssistantQualityView,
  FEEDBACK_REASONS,
  FeedbackButtons,
  formatDurationMs,
  type AssistantQualityResponse,
} from '../src/AssistantQuality';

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

function sampleQuality(
  overrides: Partial<AssistantQualityResponse> = {},
): AssistantQualityResponse {
  return {
    period_days: 30,
    since: '2026-11-18T12:00:00.000Z',
    month: '2026-12',
    current_test_version: 5,
    summary: {
      questions_asked: 48,
      people_using: 4,
      thumbs_up: 18,
      thumbs_down: 6,
      feedback_total: 24,
      thumbs_up_rate: 75,
      avg_answer_ms: 1450,
      failures: {
        total: 3,
        timeouts: 2,
        provider_errors: 1,
      },
    },
    cost: {
      month: '2026-12',
      assistant_cost_usd: 1.42,
      workspace_cost_usd: 4.85,
      assistant_input_tokens: 180_000,
      assistant_output_tokens: 45_000,
      assistant_calls: 54,
      unpriced_calls: 0,
      tokens_used: 225_000,
      tokens_budget: 5_000_000,
      budget_percent: 4.5,
    },
    by_skill: [
      {
        skill: 'start-my-day',
        label: 'Start my day',
        uses: 28,
        up: 12,
        down: 2,
        thumbs_up_rate: 85.7,
        top_down_reason: 'Too long',
        top_down_reason_count: 2,
        avg_answer_ms: 1200,
        failures: { total: 1, timeouts: 1, provider_errors: 0 },
      },
      {
        skill: 'explain-company',
        label: 'Explain a company',
        uses: 20,
        up: 6,
        down: 4,
        thumbs_up_rate: 60,
        top_down_reason: 'Wrong facts',
        top_down_reason_count: 3,
        avg_answer_ms: 1800,
        failures: { total: 2, timeouts: 1, provider_errors: 1 },
      },
    ],
    by_person: [
      {
        account_id: 2,
        name: 'Mira Holt',
        role: 'researcher',
        questions: 24,
        last_used_at: '2026-12-18T09:00:00.000Z',
      },
      {
        account_id: 5,
        name: 'Lena Marsh',
        role: 'sales',
        questions: 14,
        last_used_at: '2026-12-17T16:30:00.000Z',
      },
    ],
    latest_eval: {
      id: 9,
      test_version: 5,
      ran_at: '2026-12-17T18:00:00.000Z',
      passed: 41,
      total: 42,
      pass_threshold: 38,
      ok: true,
      provider: 'openai_compatible',
      model: 'gpt-4.1-mini',
    },
    ...overrides,
  };
}

test('AssistantQualityView renders IMT Lightning header, period picker, 4 cards, skill table, usage-only person table, and latest eval', () => {
  const html = renderToStaticMarkup(
    React.createElement(AssistantQualityView, {
      data: sampleQuality(),
      period: 30,
    }),
  );
  const text = renderedText(html);

  // Header & period picker
  assert.match(text, /Assistant quality/);
  assert.match(text, /7 days/);
  assert.match(text, /30 days/);
  assert.match(text, /90 days/);
  assert.match(html, /aria-pressed="true"[^>]*>30 days/);
  assert.match(html, /class="ui-header"/);

  // 4 summary cards
  assert.match(text, /Questions asked/);
  assert.match(text, /\b48\b/);
  assert.match(text, /People using it/);
  assert.match(text, /\b4\b/);
  assert.match(text, /Thumbs up rate/);
  assert.match(text, /75%/);
  assert.match(text, /18 up/);
  assert.match(text, /6 down/);
  assert.match(text, /AI cost this month/);
  assert.match(text, /\$1\.42/);
  assert.match(text, /225,000/);
  assert.match(text, /5,000,000/);

  // Skill table with data-label for mobile responsiveness
  assert.match(text, /Start my day/);
  assert.match(text, /Explain a company/);
  assert.match(text, /Wrong facts/);
  assert.match(text, /Too long/);
  assert.match(text, /1\.2 s/);
  assert.match(text, /1\.8 s/);
  assert.match(text, /1 timeout/);
  assert.match(text, /1 provider error/);
  assert.match(html, /data-label="Skill"/);
  assert.match(html, /data-label="Top down reason"/);

  // Usage by person shows usage counts only (no ratings columns)
  assert.match(text, /Usage by person/);
  assert.match(text, /Mira Holt/);
  assert.match(text, /Lena Marsh/);
  assert.match(text, /Question counts only/);

  // Latest evaluation
  assert.match(text, /Latest evaluation/);
  assert.match(text, /Passed/);
  assert.match(text, /v5/);
  assert.match(text, /41 \/ 42/);
  assert.match(text, /38 \/ 42/);
  assert.match(text, /gpt-4\.1-mini/);
});

test('AssistantQualityView renders plain-English empty states and Not priced when prices are missing', () => {
  const empty = sampleQuality({
    summary: {
      questions_asked: 0,
      people_using: 0,
      thumbs_up: 0,
      thumbs_down: 0,
      feedback_total: 0,
      thumbs_up_rate: null,
      avg_answer_ms: null,
      failures: { total: 0, timeouts: 0, provider_errors: 0 },
    },
    cost: {
      month: '2026-12',
      assistant_cost_usd: null,
      workspace_cost_usd: null,
      assistant_input_tokens: 1_000,
      assistant_output_tokens: 500,
      assistant_calls: 2,
      unpriced_calls: 2,
      tokens_used: 1_500,
      tokens_budget: 5_000_000,
      budget_percent: 0,
    },
    by_skill: [],
    by_person: [],
    latest_eval: null,
  });

  const html = renderToStaticMarkup(
    React.createElement(AssistantQualityView, {
      data: empty,
      period: 7,
    }),
  );
  const text = renderedText(html);

  assert.match(text, /No ratings yet/);
  assert.match(text, /Not priced/);
  assert.doesNotMatch(text, /\$0\.00/);
  assert.match(text, /No assistant questions yet/);
  assert.match(text, /No usage recorded yet/);
  assert.match(text, /No evaluation run yet/);
});

test('FeedbackButtons exports all 5 reasons and renders accessible up/down controls and saved state', () => {
  assert.deepEqual(FEEDBACK_REASONS, [
    'Wrong facts',
    'Not useful',
    'Too long',
    'Unsafe or private',
    'Other',
  ]);

  const initialHtml = renderToStaticMarkup(
    React.createElement(FeedbackButtons, {
      projectId: 1,
      messageId: 42,
    }),
  );
  assert.match(initialHtml, /aria-label="Helpful answer"/);
  assert.match(initialHtml, /aria-label="Not helpful"/);

  const downHtml = renderToStaticMarkup(
    React.createElement(FeedbackButtons, {
      projectId: 1,
      messageId: 42,
      initialRating: 'down',
      initialReason: 'Unsafe or private',
    }),
  );
  assert.match(downHtml, /aria-pressed="true"/);
  assert.match(renderedText(downHtml), /Unsafe or private/);

  const disabledHtml = renderToStaticMarkup(
    React.createElement(FeedbackButtons, {
      projectId: 1,
      messageId: 42,
      disabled: true,
    }),
  );
  assert.match(disabledHtml, /disabled=""/);
});

test('formatDurationMs formats sub-second and multi-second durations cleanly', () => {
  assert.equal(formatDurationMs(null), '—');
  assert.equal(formatDurationMs(450), '450 ms');
  assert.equal(formatDurationMs(1450), '1.5 s');
  assert.equal(formatDurationMs(12_340), '12.3 s');
});

test('Settings mounts AssistantQuality only for Managers', () => {
  const settingsSource = fs.readFileSync(path.resolve('src/Settings.tsx'), 'utf8');
  assert.match(settingsSource, /import\s*\{\s*AssistantQuality\s*\}\s*from\s*['"]\.\/AssistantQuality['"]/);
  assert.match(settingsSource, /user\.role === 'admin'\s*&&\s*<AssistantQuality/);
});

test('AssistantQualityView shows Failed badge and outdated version notice when eval failed on an older version', () => {
  const html = renderToStaticMarkup(
    React.createElement(AssistantQualityView, {
      data: sampleQuality({
        current_test_version: 6,
        latest_eval: {
          id: 4,
          test_version: 5,
          ran_at: '2026-12-10T10:00:00.000Z',
          passed: 34,
          total: 42,
          pass_threshold: 38,
          ok: false,
          provider: 'openai_compatible',
          model: 'gpt-4.1-mini',
        },
      }),
      period: 90,
    }),
  );
  const text = renderedText(html);
  assert.match(text, /Failed/);
  assert.match(text, /Did not pass the required checks/);
  assert.match(text, /34 \/ 42/);
  assert.match(text, /Current test version is v6/);
});
