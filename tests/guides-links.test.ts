import assert from 'node:assert/strict';
import test from 'node:test';
import { renderGuideMarkdown } from '../server/guides';

const md = [
  '[Parity](parity/user-guide.md#chapter-1-manager)',
  '[Notes](parity/release-notes.md)',
  '[Assistant](assistant/user-guide.md)',
  '[Book](../imt-guide-book.md#6-the-assistant)',
  '[Bad notes](assistant/release-notes.md)',
  '[Unknown](secret/user-guide.md)',
  '[Escape](../../../etc/user-guide.md)',
  '[Script](javascript:alert(1))',
  '[Readme](README.md)',
].join('\n\n');

test('links between served guides open in the guide viewer, with their section', () => {
  const html = renderGuideMarkdown(md, 'book');
  assert.match(html, /href="\/api\/guides\/parity\/user-guide#chapter-1-manager"/);
  assert.match(html, /href="\/api\/guides\/parity\/release-notes"/);
  assert.match(html, /href="\/api\/guides\/assistant\/user-guide"/);
  assert.match(html, /href="\/api\/guides\/book#6-the-assistant"/);
});

test('links outside the served guides stay plain text', () => {
  const html = renderGuideMarkdown(md, 'book');
  for (const bad of ['assistant/release-notes', 'secret', 'etc', 'javascript', 'README'])
    assert.doesNotMatch(html, new RegExp('href="[^"]*' + bad), bad);
});
