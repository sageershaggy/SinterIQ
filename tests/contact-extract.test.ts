import test from 'node:test';
import assert from 'node:assert/strict';
import { extractContacts, type ExtractPage } from '../shared/contact-extract';
import { checkEmail, checkPhone } from '../shared/contact-check';

const ACME = { website: 'https://www.acmewidgets.co.uk', country: 'UK' };

test('email separators are literal and labels are bounded', () => {
  for (const email of [
    'a.b+sales@uk-1.acmewidgets.co.uk',
    "o'brien@a.io",
    'a'.repeat(64) + '@b.org',
  ])
    assert.ok(checkEmail(email).ok, email);
  for (const email of [
    'first last@domain.org',
    'a..b@domain.org',
    'first@domainXcom',
    'a@b..com',
    'a@bad-.org',
    'a@b.org!',
    'a'.repeat(65) + '@b.org',
    'a@' + 'b'.repeat(64) + '.org',
  ])
    assert.equal(checkEmail(email).ok, false, email);
});

test('malformed contact candidates and markup take under 80 ms per page', (t) => {
  for (const length of [10_000, 100_000]) {
    const letters = 'a'.repeat(length);
    const pages = [
      letters + '@bad.org',
      '<a href="mailto:' + '.'.repeat(length) + 'x">Contact</a>',
      '<a href="tel:' + '-'.repeat(length) + 'x">Call</a>',
      'Sales' + ' '.repeat(length) + 'away',
      '<' + letters,
      letters + ' linkedin.com/',
    ];
    let worst = 0;
    for (const html of pages) {
      const start = performance.now();
      assert.equal(checkEmail(html).ok, false);
      assert.equal(checkPhone(html).ok, false);
      // Malformed but short enough to reach the shape check.
      assert.equal(checkEmail(letters.slice(0, 64) + '@' + letters.slice(0, 150) + '!').ok, false);
      const result = extractContacts([{ url: '/contact', html }], ACME);
      const ms = performance.now() - start;
      assert.deepEqual(result.emails, []);
      assert.deepEqual(result.phones, []);
      assert.ok(ms < 80, `Input of length ${html.length} took ${ms.toFixed(1)} ms`);
      worst = Math.max(worst, ms);
    }
    t.diagnostic(`${length} characters, slowest case ${worst.toFixed(1)} ms`);
  }
});

test('extracts mailto links stripping query strings and URL-decoding', () => {
  const pages: ExtractPage[] = [
    {
      url: 'https://www.acmewidgets.co.uk/contact?utm_source=nav',
      html: `
        <main>
          <a href="mailto:Sales%20Team?subject=ignored">bad</a>
          <a href="mailto:sales%40acmewidgets.co.uk?subject=Quote%20Request&amp;body=Hello">Email sales</a>
          <a href="mailto:support@acmewidgets.co.uk?subject=Help">Support</a>
        </main>
      `,
    },
  ];

  const res = extractContacts(pages, ACME);
  assert.deepEqual(res.emails, [
    { value: 'sales@acmewidgets.co.uk', page: '/contact', how: 'mailto link' },
    { value: 'support@acmewidgets.co.uk', page: '/contact', how: 'mailto link' },
  ]);
});

test('extracts plain text emails and HTML entity-encoded @ addresses', () => {
  const pages: ExtractPage[] = [
    {
      url: 'https://www.acmewidgets.co.uk/about',
      html: `
        <p>Write to hello@acmewidgets.co.uk for press enquiries.</p>
        <p>Engineering: eng&#64;acmewidgets.co.uk</p>
        <p>Billing: billing&commat;acmewidgets.co.uk</p>
        <p>Hex: accounts&#x40;acmewidgets.co.uk</p>
      `,
    },
  ];

  const res = extractContacts(pages, ACME);
  assert.deepEqual(res.emails, [
    { value: 'hello@acmewidgets.co.uk', page: '/about', how: 'text' },
    { value: 'eng@acmewidgets.co.uk', page: '/about', how: 'text' },
    { value: 'billing@acmewidgets.co.uk', page: '/about', how: 'text' },
    { value: 'accounts@acmewidgets.co.uk', page: '/about', how: 'text' },
  ]);
});

test('extracts obfuscated [at]/[dot], (at), and "at ... dot" emails while ignoring prose', () => {
  const pages: ExtractPage[] = [
    {
      url: 'https://www.acmewidgets.co.uk/contact',
      html: `
        <p>Sales: sales [at] acmewidgets [dot] co [dot] uk</p>
        <p>Partners: partners(at)acmewidgets.co.uk</p>
        <p>Direct: jane.foster at acmewidgets dot co dot uk today.</p>
        <p>Buyer: jamie (dot) lee [at] acmewidgets [dot] co.uk</p>
        <p>Visit us at acmewidgets.co.uk or meet us at London Bridge.</p>
      `,
    },
  ];

  const res = extractContacts(pages, ACME);
  assert.deepEqual(res.emails, [
    { value: 'sales@acmewidgets.co.uk', page: '/contact', how: 'hidden as [at]' },
    { value: 'partners@acmewidgets.co.uk', page: '/contact', how: 'hidden as [at]' },
    { value: 'jane.foster@acmewidgets.co.uk', page: '/contact', how: 'hidden as [at]' },
    { value: 'jamie.lee@acmewidgets.co.uk', page: '/contact', how: 'hidden as [at]' },
  ]);
});

test('ignores script, style, HTML comments, image filenames and placeholder emails', () => {
  const pages: ExtractPage[] = [
    {
      url: 'https://www.acmewidgets.co.uk/',
      html: `
        <head>
          <style>.hero { background: url('hero@2x.png'); /* hidden@acmewidgets.co.uk */ }</style>
          <script>
            const cfg = { email: "script-only@acmewidgets.co.uk", dsn: "abc@sentry.io" };
            const mail = "mailto:inside-script@acmewidgets.co.uk";
          </script>
        </head>
        <body>
          <!-- comment@acmewidgets.co.uk -->
          <img src="/img/logo@2x.png" alt="logo@2x.png">
          <p>Asset reference: logo@2x.png and icon@3x.webp</p>
          <p>Placeholders: you@acmewidgets.co.uk, name@acmewidgets.co.uk, info@example.com,
             abc123@sentry.wixpress.com, 99f@sentry-next.wixpress.com, user@test.org</p>
          <p>Real address: enquiries@acmewidgets.co.uk</p>
        </body>
      `,
    },
  ];

  const res = extractContacts(pages, ACME);
  assert.deepEqual(res.emails, [
    { value: 'enquiries@acmewidgets.co.uk', page: '/', how: 'text' },
  ]);
});

test('orders own-domain emails first and merges case-insensitive duplicates preferring mailto', () => {
  const pages: ExtractPage[] = [
    {
      url: 'https://www.acmewidgets.co.uk/',
      html: `
        <p>Agency: hello@externalagency.co.uk</p>
        <p>Plain: SALES@acmewidgets.co.uk</p>
        <p>Hidden: info [at] acmewidgets [dot] co [dot] uk</p>
      `,
    },
    {
      url: 'https://www.acmewidgets.co.uk/contact',
      html: `
        <a href="mailto:sales@acmewidgets.co.uk?subject=Hi">Email Sales</a>
        <p>Subdomain: team@uk.acmewidgets.co.uk</p>
        <p>External again: HELLO@externalagency.co.uk</p>
      `,
    },
  ];

  const res = extractContacts(pages, ACME);
  assert.deepEqual(res.emails, [
    { value: 'sales@acmewidgets.co.uk', page: '/contact', how: 'mailto link' },
    { value: 'team@uk.acmewidgets.co.uk', page: '/contact', how: 'text' },
    { value: 'info@acmewidgets.co.uk', page: '/', how: 'hidden as [at]' },
    { value: 'hello@externalagency.co.uk', page: '/', how: 'text' },
  ]);
});

test('extracts tel links first, then phones near cue words, and deduplicates by digits', () => {
  const pages: ExtractPage[] = [
    {
      url: 'https://www.acmewidgets.co.uk/contact',
      html: `
        <p>Call us on +44 20 7946 0123 for sales enquiries.</p>
        <p>US desk phone: +1 (415) 555-0192</p>
        <p>Duplicate formatted: 020 7946 0123 (Office)</p>
        <p>Mobile: +44 (0) 7700 900123</p>
        <p>Unrelated SKU number 883412904 in a product table.</p>
        <a href="tel:%2B44%2020%207946%200999;ext=10">Direct Line</a>
      `,
    },
  ];

  const res = extractContacts(pages, ACME);
  assert.deepEqual(res.phones, [
    { value: '+44 20 7946 0999', page: '/contact', how: 'tel link' },
    { value: '+44 20 7946 0123', page: '/contact', how: 'text' },
    { value: '+44 (0) 7700 900123', page: '/contact', how: 'text' },
    { value: '+1 (415) 555-0192', page: '/contact', how: 'text' },
  ]);
});

test('rejects dates, year ranges, prices, postcodes, VAT, GST, TRN, Company No and CR', () => {
  const pages: ExtractPage[] = [
    {
      url: 'https://www.acmewidgets.co.uk/contact',
      html: `
        <p>Contact us before 2025-03-15 or 15.04.2026.</p>
        <p>Office established 1998-2026.</p>
        <p>Call for pricing starting at £1250000 or USD 1500000 or 12345.99.</p>
        <p>Office address: 120 Congress Ave, Austin, TX 78701-1234</p>
        <p>Contact us | Postcode 1100012</p>
        <p>Contact footer: VAT No. 123 456 789 | GST 987654321 | TRN 100234567800003</p>
        <p>Office legal: Company No. 08451234 | Reg. 09123456 | CR 1010456789 | Fax: +44 20 7946 0888</p>
        <p>Company No. 08451234 | Tel: +44 20 7946 0123</p>
      `,
    },
  ];

  const res = extractContacts(pages, ACME);
  assert.deepEqual(res.phones, [
    { value: '+44 20 7946 0123', page: '/contact', how: 'text' },
  ]);
});

test('extracts and normalizes LinkedIn company pages before person profiles', () => {
  const pages: ExtractPage[] = [
    {
      url: 'https://www.acmewidgets.co.uk/team',
      html: `
        <a href="http://uk.linkedin.com/in/claire-bennett/?originalSubdomain=uk&amp;trk=public">Claire</a>
        <a href="https://linkedin.com/company/acme-widgets/about?utm_source=site#top">Company</a>
        <a href="https://www.linkedin.com/company/acme-widgets/?trk=dup">Company dup</a>
        <a href="https://www.linkedin.com/sharing/share-offsite/?url=https://acmewidgets.co.uk">Share</a>
        <p>Also find us at linkedin.com/in/marcus-cole?ref=bio.</p>
      `,
    },
  ];

  const res = extractContacts(pages, ACME);
  assert.deepEqual(res.linkedin, [
    { value: 'https://www.linkedin.com/company/acme-widgets', page: '/team', how: 'link' },
    { value: 'https://www.linkedin.com/in/claire-bennett', page: '/team', how: 'link' },
    { value: 'https://www.linkedin.com/in/marcus-cole', page: '/team', how: 'text' },
  ]);
});

test('extracts people from team cards and inline entries, ignoring far-apart text and non-team pages', () => {
  const pages: ExtractPage[] = [
    {
      url: 'https://www.acmewidgets.co.uk/blog/factory-news',
      html: `
        <div class="card"><h3>Oliver Grant</h3><p>CEO</p></div>
      `,
    },
    {
      url: 'https://www.acmewidgets.co.uk/about-us',
      html: `
        <section class="intro">
          <h2>Hannah Brooks</h2>
          <p>Hannah wrote our annual sustainability report covering industrial widget alloys across Europe.</p>
        </section>
        <section class="hiring">
          <p>Marketing Manager</p>
        </section>
        <div class="team-grid">
          <div class="card">
            <img src="/img/claire.jpg" alt="Claire">
            <h3>Claire Bennett</h3>
            <p class="role">Managing Director</p>
          </div>
          <div class="card">
            <div class="name"><h4>Marcus O'Connor</h4></div>
            <div class="title"><span>Head of Engineering</span></div>
          </div>
          <ul>
            <li><strong>Priya Nair</strong> — Co-founder &amp; CTO</li>
            <li>Jean-Luc Moreau, Sales Manager</li>
          </ul>
          <div class="card">
            <p>CFO</p>
            <h3>David van Dijk</h3>
          </div>
        </div>
      `,
    },
  ];

  const res = extractContacts(pages, ACME);
  assert.deepEqual(res.people, [
    { name: 'Claire Bennett', title: 'Managing Director', page: '/about-us' },
    { name: "Marcus O'Connor", title: 'Head of Engineering', page: '/about-us' },
    { name: 'Priya Nair', title: 'Co-founder & CTO', page: '/about-us' },
    { name: 'Jean-Luc Moreau', title: 'Sales Manager', page: '/about-us' },
    { name: 'David van Dijk', title: 'CFO', page: '/about-us' },
  ]);
});

test('caps extracted people at 10', () => {
  const names = [
    'Alice Turner',
    'Brian Patel',
    'Clara Evans',
    'Daniel Hughes',
    'Emma Roberts',
    'Felix Weber',
    'Grace Kim',
    'Henry Clark',
    'Isla Murray',
    'Jack Davies',
    'Karen Scott',
    'Liam Wright',
  ];
  const cards = names
    .map((n) => `<div class="card"><h3>${n}</h3><p>Director</p></div>`)
    .join('\n');

  const res = extractContacts(
    [{ url: 'https://www.acmewidgets.co.uk/team', html: cards }],
    ACME,
  );
  assert.equal(res.people.length, 10);
  assert.equal(res.people[0].name, 'Alice Turner');
  assert.equal(res.people[9].name, 'Jack Davies');
});

test('handles empty, broken, and odd HTML without throwing', () => {
  assert.deepEqual(extractContacts([], ACME), {
    emails: [],
    phones: [],
    linkedin: [],
    people: [],
  });

  const broken: ExtractPage[] = [
    { url: '', html: '' },
    { url: 'not a valid :// url', html: '<<<>>><div><p>unclosed <!-- never closed' },
    { url: '/contact', html: '<script>unclosed script sales@acmewidgets.co.uk' },
    { url: '/team', html: '<a href="mailto:%E0%A4%A">bad percent</a><p>1 < 2 and 3 > 1</p>' },
  ];

  const res = extractContacts(broken, { website: '', country: '' });
  assert.deepEqual(res, {
    emails: [],
    phones: [],
    linkedin: [],
    people: [],
  });
});

test('processes a 1 MB page (and 6 x 1 MB crawl) quickly without backtracking', () => {
  const filler = '<div class="product"><p>Precision sintered widget alloy batch info.</p></div>\n';
  const repeats = Math.ceil((1024 * 1024) / filler.length);
  const body = filler.repeat(repeats);
  const bigPage: ExtractPage = {
    url: 'https://www.acmewidgets.co.uk/contact',
    html:
      '<html><body>' +
      '<!-- ' +
      '<'.repeat(2000) +
      ' -->' +
      body +
      '<a href="mailto:sales@acmewidgets.co.uk">Email</a>' +
      '<p>Call us: +44 20 7946 0123</p>' +
      '<a href="https://linkedin.com/company/acme-widgets?trk=1">LinkedIn</a>' +
      '<div class="card"><h3>Claire Bennett</h3><p>Managing Director</p></div>' +
      '</body></html>',
  };
  assert.ok(bigPage.html.length >= 1024 * 1024);

  const t0 = performance.now();
  const single = extractContacts([bigPage], ACME);
  const singleMs = performance.now() - t0;

  assert.equal(single.emails[0]?.value, 'sales@acmewidgets.co.uk');
  assert.equal(single.phones[0]?.value, '+44 20 7946 0123');
  assert.equal(single.linkedin[0]?.value, 'https://www.linkedin.com/company/acme-widgets');
  assert.equal(single.people[0]?.name, 'Claire Bennett');
  assert.ok(singleMs < 500, `Expected 1 MB page under 500ms, took ${singleMs.toFixed(1)}ms`);

  // Also check 6 x 1 MB pages stay fast
  const sixPages: ExtractPage[] = [
    bigPage,
    { url: 'https://www.acmewidgets.co.uk/', html: body },
    { url: 'https://www.acmewidgets.co.uk/products', html: body },
    { url: 'https://www.acmewidgets.co.uk/services', html: body },
    { url: 'https://www.acmewidgets.co.uk/about', html: body },
    { url: 'https://www.acmewidgets.co.uk/team', html: body },
  ];
  const t1 = performance.now();
  extractContacts(sixPages, ACME);
  const sixMs = performance.now() - t1;
  assert.ok(sixMs < 1500, `Expected 6 x 1 MB pages under 1500ms, took ${sixMs.toFixed(1)}ms`);
});
