import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync('src/ui/Menu.css', 'utf8');

test('a menu row with a note keeps its info icon beside the text', () => {
  // A bare `> :has(small)` also matches the .ui-menu-item row and stacks the icon under the text.
  assert.doesNotMatch(css, /\.ui-menu\[role\] > :has\(small\)/);
  assert.match(css, /\.ui-menu\[role\] > :is\(a, button\):has\(small\)/);
});
