import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evidenceText, visibleText } from '../server/visible-text';
import { publishedHtml } from '../server/published-html';

const words = 'Example Workshop repairs pumps for farms and hotels. '.repeat(6).trim();
const page = (extra: string) => visibleText(`<main><p>${words}</p>${extra}</main>`);

test('quote and address proof share strict inline visibility, including ancestors', () => {
  for (const style of [
    'font-size:0', 'FONT-SIZE: 0.00rem !important', 'font-size:0%', 'font:0px Arial',
    'color:transparent', 'color:#1230', 'color:#11223300', 'color:rgba(0,0,0,0)',
    'color: rgb(10 20 30 / 0%)', '-webkit-text-fill-color: transparent',
    'opacity:0', 'opacity: 0.0% !important', 'filter:opacity(0%)', 'transform:scale(0)',
    'scale:0', 'SCALE: 1 /**/ -0.0% !important', 'scale: .0 1 1', 'transform:scale3d(1,0,1)',
    '-webkit-transform:translate(1px) scaleX(0)', 'scale:0e2',
    'visibility:collapse', 'content-visibility:hidden', 'display:/**/none',
    'height:0;overflow:hidden', 'clip-path:inset(100%)', 'font: italic 0em sans-serif',
  ]) {
    const html = `<div style="${style}"><a href="mailto:secret@site.example">Secret</a></div>
      <p style="opacity:0.5;font-size:0.9em;color:#123">Public</p>`;
    assert.equal(evidenceText(html), 'Public', style);
    assert.doesNotMatch(publishedHtml(html), /secret/i, style);
    assert.match(publishedHtml(html), /Public/, style);
  }
});

test('empty inline clips cannot publish text or an address through a descendant', () => {
  for (const style of [
    'clip-path:circle(0)', '-webkit-clip-path: Circle(0.00% at 20% 30%) !important',
    'clip-path:ellipse(50% -0px at center)', 'clip-path:inset(0 60% 0 40% round 10px)',
    'clip-path:inset(55% 0)', 'clip-path:inset(75% 2px 25%) border-box',
    'clip:rect(1px,1px,1px,1px)', 'clip-path:rect(0 80% 0 10%)',
    'clip-path:xywh(10px 20px 0 40%)', 'clip-path:polygon(0 0,50% 50%,100% 100%)',
    'clip-path:polygon(0 0,0 0,0 0)', 'clip-path:circle(calc(0px) at center)',
    'clip-path:circle(at 0 0)', 'clip-path:ellipse(closest-side closest-side at left center)',
    'max-block-size:0;overflow:hidden clip',
  ]) {
    const html = '<div style="' + style + '"><a href="mailto:desk@pump.de">Dubai</a></div>Public';
    assert.equal(evidenceText(html), 'Public', style);
    assert.doesNotMatch(publishedHtml(html), /Dubai|desk@/i, style);
  }
  for (const shape of ['circle(25% at 0 0)', 'ellipse(1px 50%)', 'inset(10% 20%)',
    'rect(0 100% 100% 0)', 'polygon(0 0,100% 0,100% 100%)'])
    assert.equal(evidenceText('<p style="clip-path:' + shape + '">Public</p>'), 'Public', shape);
});

test('nonzero scales and a flat depth axis keep the visible plane', () => {
  for (const style of ['scale:-1', 'scale:0.2 50%', 'scale:1 1 0', 'transform:scale3d(1,1,0)'])
    assert.equal(evidenceText(`<p style="${style}">Public</p>`), 'Public');
});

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
