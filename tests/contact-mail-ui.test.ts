import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { LeadContact } from '../shared/research';
import { blankSignature } from '../shared/signature';

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const { ContactPicker } = await import('../src/ContactPicker');
const { SignatureDesigner } = await import('../src/SignatureDesigner');
hooks.deregister();

test('contact picker explains rank, hides unusable rows and disables a fourth address', () => {
  const contacts = ['Manager', 'Director', 'Owner', 'Buyer', 'Locked', 'No address'].map(
    (role, id) => ({
      id: id + 1,
      role,
      name: 'Person ' + id,
      email: id === 5 ? '' : id + '@example.org',
      locked: id === 4,
    }),
  ) as LeadContact[];
  const html = render(
    h(ContactPicker, {
      base: '/company',
      contacts,
      selected: contacts.slice(0, 3),
      onChange: () => {},
    }),
  );
  assert.match(html, /Owner.*Director.*Manager.*Buyer/s);
  assert.doesNotMatch(html, /Locked|No address/);
  assert.equal(html.match(/checked=""/g)?.length, 3);
  assert.match(html, /<input[^>]*disabled=""[^>]*>[^<]*<span>Person 3/);
});

test('contact picker marks an address from an imported list and keeps it selectable', () => {
  const person = (id: number, note: string) =>
    ({
      id,
      role: 'Buyer',
      name: 'Person ' + id,
      email: id + '@pumps.example',
      outreach: { default: !note, note },
    }) as LeadContact;
  const html = render(
    h(ContactPicker, {
      base: '/company',
      contacts: [person(1, ''), person(2, 'From an imported list, unconfirmed')],
      selected: [],
      onChange: () => {},
    }),
  );
  assert.match(html, /2@pumps\.example · From an imported list, unconfirmed/);
  assert.equal(html.match(/unconfirmed/g)?.length, 1);
  assert.doesNotMatch(html, /<input[^>]*disabled/);
});

test('both signature layouts preview escaped text in light and dark with automatic plain text', () => {
  for (const layout of ['side', 'stack'] as const) {
    const design = {
      ...blankSignature,
      layout,
      name: 'Sana <Amir>',
      company: 'Pumps & Co',
      links: [{ label: 'Talk', url: 'https://example.org/book' }],
    };
    const html = render(
      h(SignatureDesigner, {
        design,
        fromName: 'Sana',
        plain: '',
        onChange: () => {},
        onPlain: () => {},
      }),
    );
    assert.match(html, /Light mail preview/);
    assert.match(html, /Dark mail preview/);
    assert.match(html, layout === 'side' ? /border-left:3px/ : /border-top:2px/);
    assert.equal(html.match(/<table role="presentation"/g)?.length, 2);
    assert.doesNotMatch(html, /<Amir>/);
    assert.match(html, /Sana &lt;Amir&gt;\nPumps &amp; Co\nTalk https:\/\/example.org\/book/);
  }
});
