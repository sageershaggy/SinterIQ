import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkProjectColour } from '../src/project-colour';

test('default badges use theme colours and only the stripe uses the active project colour', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const css = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.css'))
    .map((file) => readFileSync(join(src, file), 'utf8'))
    .join('\n');
  const badges = css.match(/^\.project-badge\s*\{[^}]*\}/gm) ?? [];
  assert.equal(badges.length, 1);
  assert.match(badges[0], /background:\s*var\(--action\)/);
  assert.match(badges[0], /color:\s*var\(--action-ink\)/);
  assert.match(css, /\.project-stripe\s*\{[^}]*var\(--project-colour/);
  assert.equal(css.match(/var\(--project-colour\b/g)?.length, 1);
});

test('only an empty project colour restores the company theme', () => {
  const empty = checkProjectColour('  ');
  assert.equal(empty.valid, true);
  assert.equal(empty.colour, null);
  for (const value of ['#fff', '123456', '#00zz00', '#12345678']) {
    assert.equal(checkProjectColour(value).valid, false);
  }
});

test('readability uses the unrounded contrast and offers a usable replacement', () => {
  const dark = checkProjectColour(' #00000a ');
  assert.equal(dark.valid, true);
  assert.equal(dark.colour, '#00000A');
  assert.equal(dark.message, 'Readable: white text passes 20.9 : 1');
  const light = checkProjectColour('#777777');
  assert.equal(light.valid, false);
  assert.ok(light.suggestion);
  assert.equal(light.message, 'Too light for white text. Try ' + light.suggestion);
  assert.equal(checkProjectColour(light.suggestion).valid, true);
  assert.equal(checkProjectColour('#767676').valid, true);
});
