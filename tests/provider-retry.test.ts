import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, type GenerationConfig } from '../server/ai';
import { ProviderBusy, providerLimit, retryChecks } from '../server/provider-retry';
import { providerQuota } from '../server/validation';

const config: GenerationConfig = {
  source: 'database',
  provider: 'openai_compatible',
  preset: 'custom',
  base_url: 'https://provider.example',
  api_key: 'fixture-key',
  model: 'test-model',
};

test('DNA retries temporary provider failures and rechecks admission', async () => {
  let attempts = 0,
    checks = 0;
  const call = retryChecks(
    async (...args) =>
      (
        await generate(...args, async (url) => ({
          url,
          contentType: 'application/json',
          status: ++attempts < 3 ? 429 : 200,
          text:
            attempts < 3
              ? 'too many requests'
              : JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
        }))
      ).data,
  );
  assert.deepEqual(await call(config, '', {}, { op: 'dna', beforeRetry: () => checks++ }), {
    ok: true,
  });
  assert.equal(attempts, 3);
  assert.equal(checks, 2);
});

test('long Retry-After pauses checks without retrying early, quota is separate', async (t) => {
  const now = Date.UTC(2026, 11, 22, 10);
  t.mock.method(Date, 'now', () => now);
  let attempts = 0;
  const call = retryChecks(async (...args) =>
    generate(...args, async (url) => {
      attempts++;
      return {
        url,
        status: 429,
        contentType: 'application/json',
        headers: { 'retry-after': '120' },
        text: attempts === 1 ? 'too many requests' : '{"error":{"code":"insufficient_quota"}}',
      };
    }),
  );
  await assert.rejects(
    call(config, '', {}, { op: 'qualification' }),
    (error: unknown) =>
      error instanceof ProviderBusy &&
      error.reset === now + 120000 &&
      /Try again after/.test(error.message),
  );
  await assert.rejects(call(config, '', {}, { op: 'dna' }), { message: providerQuota });
  assert.equal(attempts, 2);
  const limited = providerLimit(503, 'Too many requests', { 'x-ratelimit-reset-tokens': '1m1s' });
  assert.ok(limited instanceof ProviderBusy);
  assert.equal(limited.reset, now + 61000);
  const reset = providerLimit(
    429,
    '',
    new Headers({
      'Retry-After': new Date(now + 90000).toUTCString(),
      'X-RateLimit-Reset-Requests': '1m30.5s',
    }),
  );
  assert.ok(reset instanceof ProviderBusy);
  assert.equal(reset.reset, now + 90500);
  const estimated = providerLimit(429, '');
  assert.ok(estimated instanceof ProviderBusy);
  assert.equal(estimated.reset, now + 60000);
});
