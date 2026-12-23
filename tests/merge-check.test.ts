import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../server/app';
import { mergeFields, type MergeContext } from '../server/email-blocks';
import { applyCorrections, fillWordedFields, safeCorrection } from '../server/merge-check';
import { plainDashes } from '../shared/brand-voice';
import { isWorded, mergeFieldInfo } from '../shared/merge-fields';

const context = {
  ...Object.fromEntries(mergeFields.map((name) => [name, ''])),
  company: 'Kestrel Pumps',
  contact_name: 'Dana Example',
  contact_first_name: 'Dana',
  industry: 'Industrial pumps',
  best_service: 'Website design',
  site_health_issue: 'The home page took more than 4 seconds to fetch.',
} as MergeContext;
const message = {
  subject: 'An idea for {{industry}}',
  preview_text: '',
  html:
    '<p>Hello {{contact_first_name|there}},</p>' +
    '<p>I noticed that {{site_health_issue}} on your site, {{company}}.</p>' +
    '<ul><li>We do <strong>{{best_service}}</strong> <a href="https://example.com/work">like this</a></li></ul>',
};
const fill = () => fillWordedFields(message, context, 1);

test('every merge field says what it is and where it comes from', () => {
  for (const name of mergeFields) assert.ok(mergeFieldInfo[name]?.from, name);
  assert.deepEqual(Object.keys(mergeFieldInfo).sort(), [...mergeFields].sort());
});

test('greetings and lone fields are left out, and people stay as fields', () => {
  const { lines, result } = fill();
  assert.deepEqual(lines.map((line) => line.id), ['L1', 'L2', 'subject']);
  const sent = JSON.stringify(lines);
  assert.ok(!sent.includes('Dana') && !sent.includes('Hello'));
  assert.match(lines[0].html, /took more than 4 seconds to fetch\. on your site, \{\{company\}\}/);
  assert.match(result().html, /Hello \{\{contact_first_name\|there\}\},/);
  assert.equal(result().subject, 'An idea for Industrial pumps');
});

test('a good correction is used in place, with formatting and links kept', () => {
  const work = fill();
  const checked = applyCorrections(
    work,
    {
      lines: [
        { id: 'L1', html: '<p>I noticed that your home page took more than 4 seconds to load, {{company}}.</p>' },
        { id: 'L2', html: 'We do <strong>website design</strong>, <a href="https://example.com/work">like this</a>.' },
        { id: 'subject', html: 'An idea for industrial pumps' },
      ],
    },
    1,
  );
  assert.equal(checked.kept, 0);
  assert.equal(checked.subject, 'An idea for industrial pumps');
  assert.match(checked.html, /<p>I noticed that your home page took more than 4 seconds to load, \{\{company\}\}\.<\/p>/);
  assert.match(checked.html, /<ul><li>We do <strong>website design<\/strong>, <a href="https:\/\/example.com\/work"/);
});

test('a correction that changes facts, links or fields is dropped, and the filled words stay', () => {
  const before = 'We saw 4 problems on {{company}} <a href="https://example.com/a">here</a>.';
  const ok = (after: string) => safeCorrection(before, after, 1, before);
  assert.ok(ok('We saw 4 problems on {{company}}, <a href="https://example.com/a">here</a>.'));
  for (const bad of [
    'We saw 9 problems on {{company}} <a href="https://example.com/a">here</a>.',
    'We saw 4 problems on Kestrel <a href="https://example.com/a">here</a>.',
    'We saw 4 problems on {{company}} <a href="https://evil.example/a">here</a>.',
    'We saw 4 problems on {{company}} here.',
    'We saw 4 problems on {{company}} for free <a href="https://example.com/a">here</a>.',
    'We guarantee doubled revenue within weeks for 4 problems on {{company}} <a href="https://example.com/a">here</a>.',
    '',
  ])
    assert.ok(!ok(bad), bad);
  for (const raw of [undefined, 'no', { lines: [] }]) {
    const checked = applyCorrections(fill(), raw, 1);
    assert.equal(checked.kept, 3);
    assert.match(checked.html, /took more than 4 seconds to fetch/);
    assert.ok(!/\{\{(site_health_issue|best_service|industry)/.test(checked.html + checked.subject));
  }
});

test('a field without a value names itself, and a backup is used when there is one', () => {
  const one = (html: string) => fillWordedFields({ subject: '', preview_text: '', html }, context, 1);
  assert.throws(() => one('<p>In {{city}} today</p>'), /no value for \{\{city\}\}/);
  assert.match(one('<p>In {{city|your area}} today</p>').result().html, /In your area today/);
  assert.equal(one('<p>Hello {{company}}</p>').lines.length, 0);
  assert.ok(!isWorded('company') && isWorded('site_health_issue'));
});

test('the whole email is corrected, with or without merge fields', () => {
  const work = fillWordedFields(
    {
      subject: 'Your bookng form',
      preview_text: '',
      html: '<p>Hi {{contact_first_name|there}},</p><p>We leverages robust solutions — to elevate your enquiries.</p><p><img src="https://example.com/a.png" alt="Chart"></p>',
    },
    context,
    1,
  );
  assert.deepEqual(work.lines.map((line) => line.id), ['L1', 'subject']);
  const checked = applyCorrections(
    work,
    {
      lines: [
        { id: 'L1', html: 'We can help you answer enquiries faster — usually the same day.' },
        { id: 'subject', html: 'Your booking form' },
      ],
    },
    1,
  );
  assert.equal(checked.kept, 0);
  assert.equal(checked.subject, 'Your booking form');
  assert.match(checked.html, /<p>We can help you answer enquiries faster, usually the same day\.<\/p>/);
  assert.match(checked.html, /Hi \{\{contact_first_name\|there\}\}/);
});

test('long dashes go from the words and stay in links', () => {
  assert.equal(
    plainDashes('<p>One site — five branches, 9–5 <a href="https://example.com/a—b">here</a> – today</p>'),
    '<p>One site, five branches, 9-5 <a href="https://example.com/a—b">here</a>, today</p>',
  );
});
