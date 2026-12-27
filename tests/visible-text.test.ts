import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visibleText } from '../server/visible-text';

const words = 'Example Workshop repairs pumps for farms and hotels. '.repeat(6).trim();
const page = (extra: string) => visibleText(`<main><p>${words}</p>${extra}</main>`);

test('hidden code never becomes page text', () => {
  for (const extra of [
    '<!-- <p>Lorem ipsum old block</p> -->',
    '<!-- a > b <h2>Lorem ipsum</h2> --!>',
    '<template><p>Lorem ipsum</p></template>',
    '<script>var a = "<p>Lorem ipsum</p>"</script>',
    '<style>.a{content:"Lorem ipsum"}</style>',
    '<noscript>Lorem ipsum</noscript>',
    '<div hidden><p>Lorem</p> ipsum</div>',
    '<div style="color:red; DISPLAY : none !important"><div>Lorem</div> ipsum</div>',
    '<div style="position:absolute;left:-9999px"><a href="/x">Lorem ipsum</a></div>',
    '<dialog>Lorem ipsum</dialog>',
    '<svg><title>Lorem ipsum</title></svg>',
  ])
    assert.equal(page(extra), words, extra);
});

test('text after a hidden part is kept, also with void and unclosed tags', () => {
  assert.equal(
    page('<div style="display:none"><br><img src=x><p>no<p>no</div><p>Shown'),
    words + ' Shown',
  );
  assert.equal(page('<ul><li hidden>no<li>Shown</ul>'), words + ' Shown');
});

test('text that fades in, menus and image spacing stay readable', () => {
  assert.equal(page('<p style="visibility:hidden">Fades in</p>'), words + ' Fades in');
  assert.equal(page('<p style="left:-15px;opacity:0">Slides in</p>'), words + ' Slides in');
  assert.equal(page('<div>Phone</div><div>Dubai</div>'), words + ' Phone Dubai');
  assert.equal(page('<p>15<sup>th</sup> <b>W</b>orkshop<br>Dubai'), words + ' 15th Workshop Dubai');
});

test('entities are decoded once', () => {
  assert.equal(page('A&amp;B &eacute;t&#233; &#x2019; &amp;lt; soft&shy;ware'), words + ' A&B été ’ &lt; software');
});

test('a page hidden until its script runs is read, without its code', () => {
  const html = `<title>Example</title><body style="display:none"><!-- Lorem --><p>${words}</p><script>x</script></body>`;
  assert.equal(visibleText(html), 'Example ' + words);
});

test('a broken page of megabytes takes linear time', () => {
  for (const part of ['<div ', '<!--', '<p style="', '<div hidden>', '<', '&', '<div style=";;display:">']) {
    const start = performance.now();
    visibleText(part.repeat(2_000_000 / part.length));
    assert.ok(performance.now() - start < 4000, part);
  }
});
