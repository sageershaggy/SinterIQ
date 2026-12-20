import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildInput } from '../server/agy';
import { AiUnavailable } from '../server/ai-dispatch';

test('intact JSON and numbered paragraphs stay within 600 lines and 30 KiB', () => {
  const first = '界'.repeat(8000) + '\n\n';
  const text = first + 'y'.repeat(12000) + '\nline'.repeat(900);
  const fields = {
    rows: Array.from({ length: 5000 }, (_, id) => ({ id })),
    sources: [{ text }, { text }],
  };
  const { manifest, parts } = buildInput(fields);
  const json = JSON.parse(parts[0].text);
  assert.deepEqual(json.rows, fields.rows);
  assert.deepEqual(json.sources, [
    { text: { $file: 'text-1.md' } },
    { text: { $file: 'text-2-1.md' } },
  ]);
  assert.equal(parts[0].name, 'input.json');
  assert.equal(manifest, parts.map((p) => p.name).join('\n'));
  assert.equal(new Set(parts.map((p) => p.name)).size, parts.length);
  assert.equal(parts[1].text, first + '\n(continued in text-2.md)');
  for (const part of parts.slice(1)) {
    assert(Buffer.byteLength(part.text) <= 30 * 1024);
    assert(part.text.split(/\r\n?|\n/).length <= 600);
  }
});

test('50 KiB paragraph splits at sentence then code points with exact continuations', () => {
  const sentence = '界'.repeat(4000) + '。';
  const text = sentence + '😀'.repeat(9800);
  const { parts } = buildInput({ training: text });
  assert.equal(parts.length, 4);
  assert.equal(parts[1].text, sentence + '\n(continued in training-2.md)');
  const joined = parts.slice(1).map(({ text }, i) => {
    assert.equal(Buffer.from(text).toString(), text);
    const marker = parts[i + 2] ? '\n(continued in ' + parts[i + 2].name + ')' : '';
    assert(text.endsWith(marker));
    return text.slice(0, text.length - marker.length);
  });
  assert.equal(joined.join(''), text);
});

test('AGY_MAX_INPUT_BYTES includes manifest, JSON and markers, accepts equality and rejects one extra byte', () => {
  const value = '字'.repeat(20000);
  const { manifest, parts } = buildInput({ value });
  const bytes = parts.reduce((n, p) => n + Buffer.byteLength(p.text), Buffer.byteLength(manifest));
  process.env.AGY_MAX_INPUT_BYTES = String(bytes);
  try {
    assert.doesNotThrow(() => buildInput({ value }));
    assert.throws(
      () => buildInput({ value: value + '!' }),
      (e) => e instanceof AiUnavailable && e.code === 'input_too_large',
    );
  } finally {
    delete process.env.AGY_MAX_INPUT_BYTES;
  }
});

test('blank AGY_MAX_INPUT_BYTES uses the 1 MiB default', () => {
  process.env.AGY_MAX_INPUT_BYTES = '  ';
  try {
    assert.doesNotThrow(() => buildInput({ value: 'x'.repeat(1000000) }));
    assert.throws(
      () => buildInput({ value: 'x'.repeat(1024 * 1024) }),
      (e) => e instanceof AiUnavailable && e.code === 'input_too_large',
    );
  } finally {
    delete process.env.AGY_MAX_INPUT_BYTES;
  }
});

test('256 parts including input.json are allowed and a 257th is refused', () => {
  const fields = Array(255).fill('\n'.repeat(599) + 'x'.repeat(3500));
  assert.equal(buildInput(fields, 2 ** 21).parts.length, 256);
  assert.throws(
    () => buildInput([...fields, fields[0]], 2 ** 21),
    (e) => e instanceof AiUnavailable && e.code === 'input_too_large',
  );
});

test('CRLF stays together at the byte and line boundaries', () => {
  const marker = '\n(continued in doc-2.md)';
  const prefix = 'x'.repeat(30 * 1024 - Buffer.byteLength(marker) - 1);
  for (const doc of [prefix + '\r\n' + 'x'.repeat(100), 'x\r\n'.repeat(600)]) {
    const [, first, second] = buildInput({ doc }).parts;
    const before = first.text.slice(0, -marker.length);
    assert(!before.endsWith('\r'));
    assert(!second.text.startsWith('\n'));
    assert.equal(before + second.text, doc);
  }
});
