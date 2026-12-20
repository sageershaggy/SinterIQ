import assert from 'node:assert/strict';
import test from 'node:test';
import { containsCredential } from '../server/ai-model';

test('short workspace keys match only exactly, never as a substring of a client key', () => {
  const short = ['sk', 'dev', '1', 'ollama'];
  assert.equal(containsCredential('sk-proj-abc1234567890def', short), false);
  assert.equal(containsCredential('tvly-dev-abcdef1234567890', short), false);
  assert.equal(containsCredential('ollama', short), true);
  assert.equal(containsCredential('prefix-0123456789abcdef-suffix', ['0123456789abcdef']), true);
});
