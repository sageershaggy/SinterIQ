import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MailPreview, PreviewFrame, TestDialog } from '../src/MailPreview';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gmailLimit, mailPreview, type MailApp } from '../shared/mail-preview';

const sample =
  '<style>@font-face{font-family:Web}</style><table width="560"><tr><td style="max-width:560px;border-radius:8px;background-image:url(pic);margin:12px;font-family:Web;display:flex;position:relative;float:left;color:#111">Hi</td></tr></table>';
function render(app: MailApp, html = sample, dark = false) {
  return mailPreview(html, 'Preview', app, dark).html;
}
test('Gmail drops embedded styles, floats and positioning but retains ordinary inline CSS', () => {
  const html = render('gmail');
  assert.doesNotMatch(html, /<style|float:|position:/);
  assert.match(html, /border-radius:8px/);
});
test('Gmail clips by UTF-8 bytes, closes the frame and can expand the original', () => {
  const exact = 'é'.repeat(gmailLimit / 2);
  assert.equal(mailPreview(exact, 'Hi', 'gmail', false).clipped, false);
  const source = '<body><table><tr><td>' + exact + 'end of message</td></tr></table></body>';
  const preview = mailPreview(source, 'Hi', 'gmail', false);
  assert.match(preview.html, /<\/table>.*\[Message clipped\] View entire message/);
  assert.doesNotMatch(preview.html, /end of message|�/);
  assert.match(mailPreview(source, 'Hi', 'gmail', false, true).html, /end of message/);
  assert.match(render('yahoo', source), /end of message/);
  assert.match(mailPreview(source, 'Hi', 'apple', false).issues.join(), /102 KB/);
  const logo = 'data:image/png;base64,' + 'A'.repeat(gmailLimit + 100);
  const inline = mailPreview('<img alt="Logo" src="' + logo + '">', 'Hi', 'gmail', false);
  assert.ok(inline.html.includes(logo));
  assert.deepEqual(inline.issues, []);
});
test('only a full frame can unlock approval, including after expanding Gmail or changing tabs', () => {
  const html = 'a'.repeat(gmailLimit) + 'last line';
  let approvals = 0;
  const frame = (app: MailApp, expanded = false) =>
    PreviewFrame({
      preview: mailPreview(html, 'Snippet', app, false, expanded),
      onFullLoad: () => approvals++,
    });
  const clipped = frame('gmail');
  clipped.props.onLoad?.();
  assert.equal(approvals, 0);
  for (const full of [frame('gmail', true), frame('outlookWeb')]) {
    assert.notEqual(full.key, clipped.key);
    assert.match(full.props.srcDoc, /last line/);
    full.props.onLoad();
  }
  assert.equal(approvals, 2);
});

test('switching group recipients reloads identical previews and unlocks each full copy', () => {
  const loaded: number[] = [];
  const preview = mailPreview('<p>Same message</p>', '', 'gmail', false);
  const frame = (personId: number) =>
    PreviewFrame({ personId, preview, onFullLoad: () => loaded.push(personId) });
  const first = frame(11);
  first.props.onLoad();
  const second = frame(12);
  assert.notEqual(first.key, second.key);
  assert.deepEqual(loaded, [11]);
  second.props.onLoad();
  assert.deepEqual(loaded, [11, 12]);
});

test('link tooltips show the escaped destination without enabling navigation', () => {
  for (const app of ['gmail', 'outlookWeb', 'outlookDesktop', 'yahoo', 'apple'] as const) {
    const html = render(
      app,
      '<a title="old" href="https://example.org/?a=1&amp;b=&quot;x&quot;">More</a>',
    );
    assert.match(html, /title="https:\/\/example.org\/\?a=1&amp;b=&quot;x&quot;"/);
    assert.doesNotMatch(html, /href=/);
  }
});

test('the test dialog discloses Manager access to addresses', () => {
  const html = renderToStaticMarkup(
    createElement(TestDialog, {
      base: '/projects/1/leads/1',
      message: { subject: 'Hello', to: 'company@example.com', preview_text: 'Snippet' },
      initial: {},
      sender: 'team@example.org',
      onClose: () => {},
      onSent: () => {},
    }),
  );
  assert.match(html, /Managers can see test addresses in the test log\./);
});

test('classic Outlook keeps table layout and drops unsupported layout, backgrounds and web fonts', () => {
  const html = render('outlookDesktop');
  assert.match(html, /<table width="560">/);
  assert.doesNotMatch(
    html,
    /font-face|Web|flex|margin:|border-radius|max-width|background-image|float:|position:/,
  );
  assert.match(html, /font-family:Arial/);
});
test('Outlook web and Yahoo differ on relative, sticky and inline-flex', () => {
  const source = sample + '<div style="position:sticky;display:inline-flex">End</div>';
  assert.match(render('outlookWeb', source), /position:sticky;display:inline-flex/);
  assert.doesNotMatch(render('outlookWeb', source), /position:relative/);
  assert.match(render('yahoo', source), /position:relative/);
  assert.doesNotMatch(render('yahoo', source), /sticky|inline-flex/);
});
test('Apple keeps the browser layout and each dark palette adjusts text and backgrounds', () => {
  assert.match(render('apple'), /font-family:Web;display:flex;position:relative;float:left/);
  const source = '<body style="background:#fff"><p style="color:#25352e">Hello</p></body>';
  for (const app of ['apple', 'gmail', 'outlookWeb', 'outlookDesktop', 'yahoo'] as const) {
    assert.match(render(app, source), /color:#25352e/);
    assert.doesNotMatch(render(app, source, true), /background:#fff|color:#25352e/);
  }
});
test('issues cover the entire document, empty labels and large blank runs without counting normal spacing', () => {
  const html =
    '<img alt=" "><a href="https://example.org"><b>&nbsp;</b></a><p><br></p> <p>&nbsp;</p><p></p>';
  const issues = mailPreview(html, '  ', 'apple', false).issues;
  for (const term of ['alt text', 'link', 'gap', 'preview text'])
    assert.ok(issues.some((issue) => issue.includes(term)));
  assert.match(mailPreview('a<br><br/> <br>b', 'Hi', 'gmail', false).issues.join(), /gap/);
  assert.deepEqual(
    mailPreview('<img alt="Logo"><a>More</a><br><br>text<br>', 'Hi', 'gmail', false).issues,
    [],
  );
});

test('the composer renders five keyboard tabs, isolated markup and a disabled read-only test action', () => {
  const rendered = renderToStaticMarkup(
    createElement(MailPreview, {
      base: '/projects/1/leads/1',
      mailbox: { from_name: 'Jordan Lee', from_email: 'jordan@example.com' },
      message: { subject: 'Hi Jordan', to: 'company@example.com', preview_text: 'For you' },
      shown: {
        subject: 'Hi Jordan',
        html: '<p>Sample</p>',
        preview_line: 'For you',
        reviewed: 'ready',
        first_email: false,
        first_email_rules: { first_email_plain_text: true },
      },
      disabled: true,
      onFullLoad: () => {},
    }),
  );
  assert.equal(rendered.match(/role="tab"/g)?.length, 5);
  assert.match(rendered, /sandbox=""/);
  assert.match(rendered, /srcDoc="[^"]*Sample/i);
  assert.match(rendered, /disabled="">Send a test/);
  assert.match(rendered, /Jordan Lee/);
  assert.match(rendered, /Hi Jordan/);
  assert.match(rendered, /For you/);
  assert.match(rendered, /Approximate preview/);
});
