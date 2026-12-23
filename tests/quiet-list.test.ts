import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file: string) => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');

test('the company list never reloads by itself while companies are qualified', () => {
  const job = read('QualificationJob.tsx');
  const uses = job.match(/onShowResults\b(?!\?:)/g) ?? [];
  assert.equal(uses.length, 3, 'taken as a prop, checked, and given to the button only');
  assert.match(job, /onClick=\{onShowResults\}/);
  assert.doesNotMatch(job, /onShowResults\??\.?\(/, 'no code calls it, only a person');
  assert.doesNotMatch(job, /onProgress/);
  const list = read('Leads.tsx');
  assert.match(list, /onShowResults=\{reload\}/);
  assert.doesNotMatch(list, /setInterval/);
});
