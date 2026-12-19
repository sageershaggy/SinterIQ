import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync('src/assistant/AssistantPanel.css', 'utf8');

test('the open Assistant keeps the project stripe in its own full-width row', () => {
  assert.match(css, /grid-template-rows:\s*auto auto 1fr/);
  assert.match(css, />\s*:is\(\.topbar, \.project-stripe\)\s*\{\s*grid-column:\s*1 \/ -1/);
  assert.match(css, />\s*\.main-content\s*\{\s*grid-row:\s*3;\s*grid-column:\s*1/);
  assert.match(css, />\s*\.assistant-panel\s*\{\s*grid-row:\s*3;\s*grid-column:\s*2/);
});
