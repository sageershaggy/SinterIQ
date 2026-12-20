import assert from 'node:assert/strict';
import test from 'node:test';
import { assertSafeModel, assertTaskModel } from '../server/ai-model';

test('a saved workspace model the strict task rules refuse keeps working at run time', () => {
  assert.doesNotThrow(() => assertSafeModel('@cf/meta/llama-3.1-8b-instruct', 'sk-real-key'));
  assert.throws(() => assertTaskModel('@cf/meta/llama-3.1-8b-instruct'), /valid model/);
});

test('run-time checks still refuse a pasted credential or the saved key as a model', () => {
  for (const id of ['sk-or-v1-abcdef', 'Bearer abc', 'AIzaSyA1234567890abcdefghijklmnopqrstu'])
    assert.throws(() => assertSafeModel(id), /valid model/, id);
  assert.throws(() => assertSafeModel('my-secret-key-value', 'my-secret-key-value'), /valid model/);
  assert.throws(
    () => assertSafeModel('custom/my-secret-key-value-v1', 'my-secret-key-value'),
    /valid model/,
  );
  assert.throws(
    () =>
      assertSafeModel(
        'custom/' + encodeURIComponent('my-secret+key/value') + '-v1',
        'my-secret+key/value',
      ),
    /valid model/,
  );
  assert.throws(() => assertSafeModel('has space'), /valid model/);
  assert.throws(() => assertSafeModel(''), /valid model/);
});
