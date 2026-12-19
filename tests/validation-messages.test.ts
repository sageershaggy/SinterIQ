import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { createWebSearch } from '../server/web-search';
import { validationMessage } from '../server/app';
import { providerFailure, QualificationFormatError } from '../server/validation';

test('Validation explains form errors without raw paths, unknown keys or schema values', () => {
  const result = z
    .object({
      targets: z.array(z.object({ amount: z.number() })),
      contact_name: z.string().min(5),
      notes: z.string().max(8),
      sort: z.enum(['updated', 'name']),
    })
    .strict()
    .safeParse({
      targets: [{}],
      contact_name: '',
      notes: 'a long message',
      sort: 'bad',
      secret_key: 1,
    });
  assert.ok(!result.success);
  const message = validationMessage(result.error);
  assert.match(message, /Target 1 Amount must be a number/);
  assert.match(message, /Contact name must contain at least 5 characters/);
  assert.match(message, /Notes must contain at most 8 characters/);
  assert.match(message, /Choose a valid option for Sort order/);
  assert.match(message, /Some fields/);
  assert.doesNotMatch(message, /[:_]|undefined|NaN|Invalid input|expected|updated|secret|[<>]/);
});

test('Provider failures keep status and schema details out of public messages', (t) => {
  const logs = t.mock.method(console, 'error', (..._args: unknown[]) => {});
  for (const service of ['Web search', 'Quick decision', 'AI analysis'] as const) {
    for (const status of [401, 402, 403, 404, 429, 500]) {
      const error = providerFailure(service, status);
      assert.equal(error.status, 502);
      assert.doesNotMatch(error.message, /HTTP|[0-9]|API_KEY_INVALID/);
      assert.ok(logs.mock.calls.at(-1)?.arguments.includes(status));
    }
  }
  const result = z.object({ service_fit: z.array(z.string()) }).safeParse({ service_fit: [false] });
  assert.ok(!result.success);
  const error = new QualificationFormatError(result.error);
  assert.match(error.issues[0], /service_fit/);
  assert.doesNotMatch(error.message, /service_fit|JSON/);
});

test('provider quota and rate failures use only safe error codes and fixed advice', async (t) => {
  const logs = t.mock.method(console, 'error', (..._args: unknown[]) => {});
  const quota = "The provider account has reached its usage limit or is out of credits. Raise the limit in the provider's billing settings.";
  const rate = 'Too many requests to the provider right now. Try again in a minute.';
  for (const [status, code, reason] of [
    [402, undefined, quota],
    [429, 'insufficient_quota', quota],
    [429, 'rate_limit_exceeded', rate],
    [429, undefined, rate],
    [429, 'private value', rate],
  ] as const) {
    const error = providerFailure('AI analysis', status, code);
    assert.equal(error.message, 'AI analysis failed. ' + reason);
    const suffix = code && code !== 'private value' ? [code] : [];
    assert.deepEqual(logs.mock.calls.at(-1)?.arguments, ['[provider]', 'AI analysis', status, ...suffix]);
  }
  for (const [text, reason] of [
    ['{"error":{"code":"insufficient_quota","message":"private value"}}', quota],
    ['{"error":{"code":429,"type":"insufficient_quota"}}', quota],
    ['{"error":{"type":"rate_limit_exceeded","message":"insufficient_quota"}}', rate],
    ['{"error":{"code":"private value"}}', rate],
    ['private value', rate],
  ]) {
    const search = createWebSearch(async () => ({
      status: 429, text, url: 'https://example.org', contentType: 'application/json',
    }));
    await assert.rejects(search({ query: 'private value', apiKey: 'fixture' }), {
      message: 'Web search failed. ' + reason,
    });
  }
  assert.doesNotMatch(JSON.stringify(logs.mock.calls.map((call) => call.arguments)), /private value/);
});

test('Search connection failures keep socket codes in logs without quoting the request', async (t) => {
  const logs = t.mock.method(console, 'error', (..._args: unknown[]) => {});
  const search = createWebSearch(async () => {
    throw Object.assign(new Error('private query'), { code: 'ECONNREFUSED' });
  });
  await assert.rejects(search({ query: 'private query', apiKey: 'fixture' }), {
    message: 'Could not connect to the provider. Please try again.',
  });
  assert.deepEqual(logs.mock.calls[0].arguments, ['[provider] Connection failed', 'ECONNREFUSED']);
});
