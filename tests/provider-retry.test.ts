import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, type GenerationConfig } from '../server/ai';
import { ProviderBusy, providerLimit, retryChecks } from '../server/provider-retry';
import { providerQuota } from '../server/validation';
import { fixture } from './unavailable-fixture';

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

test('provider codes distinguish per-minute throttling from exhausted credits', () => {
  assert.ok(providerLimit(429, 'Quota exceeded for requests per minute') instanceof ProviderBusy);
  assert.ok(providerLimit(429, '{"error":{"type":"rate_limit_exceeded","message":"insufficient_quota"}}') instanceof ProviderBusy);
  assert.equal(providerLimit(429, 'Quota exhausted')?.message, providerQuota);
  assert.equal(providerLimit(402, 'Too many requests')?.message, providerQuota);
});

test('DNA discovery respects the provider reset before collecting or requesting answers', async t => {
  const calls: string[] = [];
  const f = fixture(t, {
    generate: async (_config, _system, _input, options) => {
      calls.push(options.op);
      throw Object.assign(new Error('Too many requests'), {
        status: 429, headers: { 'Retry-After': '120' },
      });
    },
  });
  const id = await f.lead();
  const start = Date.now();
  const res = await f.post('leads/' + id + '/dna').expect(429);
  assert.match(res.body.error, /^AI is busy at the provider\. Try again after /);
  assert.ok(res.body.provider_reset_at >= start + 120_000);
  assert.deepEqual(calls, ['research']);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM dna_runs').pluck().get(), 0);
});
