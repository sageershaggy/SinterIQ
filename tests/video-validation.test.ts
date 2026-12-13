import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VIDEO_HOSTS_MAX,
  VIDEO_SCRIPT_GREETING_PLACEHOLDER,
  VIDEO_URL_MAX_LENGTH,
  countVideoScriptWords,
  extractStoredVideoDnaEvidence,
  findContactPiiLeaks,
  findInventedNumbers,
  hashVideoDnaEvidence,
  normalizeVideoHost,
  parseConfiguredVideoHosts,
  parseSceneTimestampSeconds,
  parseVideoScript,
  parseVideoUrl,
  validateStoredVideoDnaEvidence,
  validateVideoHosts,
  validateVideoScript,
  videoScriptFacts,
  type ValidatedVideoDnaEvidence,
  type VideoScriptLimits,
  type VideoScriptScene,
} from '../server/video-validation';
import { HttpError } from '../server/validation';
import type { CompanyDnaSummary } from '../shared/dna';

const testLimits90s: VideoScriptLimits = {
  minScenes: 4,
  maxScenes: 6,
  maxSceneChars: 600,
  maxWords: 230,
  maxDurationSeconds: 90,
};

function makeDnaSummary(): CompanyDnaSummary {
  return {
    ready: true,
    score: 86,
    stale: false,
    facts: {
      who_they_are: [
        {
          text: 'Website: https://kestrel-pumps.example',
          source_label: 'Verified by research',
          source_url: 'https://kestrel-pumps.example',
          date: '2026-12-10T09:00:00.000Z',
        },
      ],
      how_they_sell: [
        {
          text: 'Sells industrial pump lines to European plants.',
          source_label: 'Kestrel Home',
          source_url: 'https://kestrel-pumps.example/',
          date: '2026-12-10T09:00:00.000Z',
          quote: 'Industrial pump lines across 14 European plants.',
        },
      ],
      what_is_weak: [
        // Unquoted gap — must be skipped because video facts require verified quotes.
        {
          text: 'Missing pricing table for spare parts.',
          source_label: 'Qualification run #4',
          source_url: '',
          date: '2026-12-10T09:00:00.000Z',
        },
        {
          text: 'Home page loads in 6.4 seconds on mobile.',
          source_label: 'Website health',
          source_url: 'https://kestrel-pumps.example/',
          date: '2026-12-13T11:42:00.000Z',
          quote: 'Measured mobile load time of 6.4 seconds on home page.',
        },
        {
          text: 'Over 1,200 catalog SKUs lack a quote button.',
          source_label: 'Website health',
          source_url: 'https://kestrel-pumps.example/catalog/77',
          date: '2026-12-13T11:42:00.000Z',
          quote: '1,200 pump SKUs list PDF sheets with no quote request form.',
        },
        {
          text: 'Blog archive lacks category filtering.',
          source_label: 'Website health',
          source_url: 'https://kestrel-pumps.example/blog',
          date: '2026-12-13T11:42:00.000Z',
          quote: 'Blog archive shows 50 posts with no filter.',
        },
      ],
      what_changed: [],
      what_to_offer: [
        // Plain opportunity summary without explicit "Name: Why" or "(Good|Possible fit)" is skipped in favour of structured service-fit offer.
        {
          text: 'Needs modern product catalog and quote form.',
          source_label: 'Kestrel Home',
          source_url: 'https://kestrel-pumps.example/',
          date: '2026-12-10T09:00:00.000Z',
        },
        {
          text: 'Speak to Dana Prakash (VP Engineering)',
          source_label: 'Kestrel Team',
          source_url: 'https://kestrel-pumps.example/team',
          date: '2026-12-10T09:00:00.000Z',
        },
        {
          text: 'Website redesign (Good fit) — Fast mobile catalog with direct quote capture.',
          source_label: 'Kestrel Home',
          source_url: 'https://kestrel-pumps.example/',
          date: '2026-12-10T09:00:00.000Z',
          quote: 'Fast mobile catalog with direct quote capture.',
        },
      ],
    },
  };
}

function makeEvidence(): ValidatedVideoDnaEvidence {
  return validateStoredVideoDnaEvidence({
    dna: makeDnaSummary(),
    brand_name: 'Innovista Digital',
    company_name: 'Kestrel Pumps',
    company_website: 'https://kestrel-pumps.example',
    contact: {
      name: 'Dana Prakash',
      email: 'dana.prakash@kestrel-pumps.example',
      phone: '+49 89 1234 5678',
    },
  });
}

function makeValidScenes(): VideoScriptScene[] {
  return [
    {
      at: '0:00',
      text: `Hi ${VIDEO_SCRIPT_GREETING_PLACEHOLDER}, quick note from Innovista Digital about Kestrel Pumps.`,
    },
    {
      at: '0:15',
      text: 'We saw your mobile home page takes 6.4 seconds to load and 1,200 pump SKUs have no quote form.',
    },
    {
      at: '0:45',
      text: 'Website redesign: Fast mobile catalog with direct quote capture.',
    },
    {
      at: '1:15',
      text: 'Want to see how it works? Reply to my email, or pick up when I call.',
    },
  ];
}

function assertHttp400(fn: () => unknown, pattern?: RegExp) {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof HttpError, `Expected HttpError, got ${String(err)}`);
    assert.equal(err.status, 400);
    if (pattern) assert.match(err.message, pattern);
    return true;
  });
}

// ---------------------------------------------------------------------------
// 1. Configured host lists
// ---------------------------------------------------------------------------

test('1. validateVideoHosts and parseConfiguredVideoHosts normalize, deduplicate and enforce ceiling without defaults', () => {
  assert.deepEqual(validateVideoHosts([]), []);
  assert.deepEqual(parseConfiguredVideoHosts(null), []);
  assert.deepEqual(parseConfiguredVideoHosts(undefined), []);
  assert.deepEqual(parseConfiguredVideoHosts('   '), []);

  assert.deepEqual(validateVideoHosts(['Loom.COM', 'vimeo.com', 'loom.com', 'drive.google.com']), [
    'loom.com',
    'vimeo.com',
    'drive.google.com',
  ]);

  assert.deepEqual(
    parseConfiguredVideoHosts('["YouTube.com","youtu.be","wistia.com"]'),
    ['youtube.com', 'youtu.be', 'wistia.com'],
  );

  // Exactly 30 hosts passes; 31 fails even if duplicates would reduce the count.
  const thirty = Array.from({ length: VIDEO_HOSTS_MAX }, (_, i) => `host${i + 1}.example.com`);
  assert.equal(validateVideoHosts(thirty).length, VIDEO_HOSTS_MAX);
  assertHttp400(() => validateVideoHosts([...thirty, 'host31.example.com']), /30/);
  assertHttp400(() => validateVideoHosts([...thirty, 'host1.example.com']), /30/);
});

test('2. normalizeVideoHost and validateVideoHosts reject schemes, paths, spaces, ports, IPs and malformed hosts', () => {
  const invalidHosts: unknown[] = [
    '',
    '   ',
    'https://loom.com',
    'http://loom.com',
    'loom.com/share',
    'loom.com?id=1',
    'loom.com#top',
    'loom.com:443',
    'user@loom.com',
    'loom .com',
    ' loom.com',
    'loom.com ',
    'loom.com\n',
    'loom.com\t',
    '*.loom.com',
    '.loom.com',
    'loom.com.',
    'sub..loom.com',
    'localhost',
    'intranet',
    '127.0.0.1',
    '8.8.8.8',
    '0x7f000001',
    '[::1]',
    'video.local',
    'video.internal',
    'video.localhost',
    'a'.repeat(64) + '.com',
    'a.b.123',
    123,
    null,
  ];

  for (const bad of invalidHosts) {
    assertHttp400(() => normalizeVideoHost(bad));
    assertHttp400(() => validateVideoHosts([bad]));
  }

  assertHttp400(() => validateVideoHosts('loom.com'));
  assertHttp400(() => parseConfiguredVideoHosts('{not json'));
  assertHttp400(() => parseConfiguredVideoHosts('{"host":"loom.com"}'));
});

// ---------------------------------------------------------------------------
// 2. parseVideoUrl(raw, hosts)
// ---------------------------------------------------------------------------

test('3. parseVideoUrl accepts configured https hosts, matches subdomains, normalizes :443 and drops fragments', () => {
  const hosts = ['loom.com', 'vimeo.com', 'drive.google.com'];

  assert.deepEqual(parseVideoUrl('https://www.loom.com/share/abc', hosts), {
    url: 'https://www.loom.com/share/abc',
    host: 'loom.com',
  });
  assert.deepEqual(parseVideoUrl('https://vimeo.com/123', hosts), {
    url: 'https://vimeo.com/123',
    host: 'vimeo.com',
  });
  assert.deepEqual(parseVideoUrl('https://LOOM.COM:443/share/abc?sid=9#t=30', hosts), {
    url: 'https://loom.com/share/abc?sid=9',
    host: 'loom.com',
  });
  assert.deepEqual(parseVideoUrl('  https://drive.google.com/file/d/123/view#preview  ', hosts), {
    url: 'https://drive.google.com/file/d/123/view',
    host: 'drive.google.com',
  });
  // An @ character in the URL path (not authority) is permitted.
  assert.deepEqual(parseVideoUrl('https://www.youtube.com/@innovista/videos', ['youtube.com']), {
    url: 'https://www.youtube.com/@innovista/videos',
    host: 'youtube.com',
  });

  // Most specific configured host wins when both parent and child host are configured.
  assert.deepEqual(
    parseVideoUrl('https://drive.google.com/file/d/abc', ['google.com', 'drive.google.com']),
    {
      url: 'https://drive.google.com/file/d/abc',
      host: 'drive.google.com',
    },
  );

  // Exact 500-character URL passes; 501 fails.
  const prefix = 'https://loom.com/share/';
  const exact500 = prefix + 'a'.repeat(VIDEO_URL_MAX_LENGTH - prefix.length);
  assert.equal(exact500.length, VIDEO_URL_MAX_LENGTH);
  assert.equal(parseVideoUrl(exact500, hosts).url, exact500);
  assertHttp400(() => parseVideoUrl(exact500 + 'b', hosts));
});

test('4. parseVideoUrl refuses bad schemes, host spoofing, credentials, non-443 ports, long URLs, control chars and empty host list', () => {
  const hosts = ['loom.com', 'vimeo.com'];
  const badUrls = [
    '',
    '   ',
    'http://www.loom.com/share/abc',
    'https://evil.com/loom.com',
    'https://loom.com.evil.com/x',
    'https://notloom.com/x',
    'https://loom.com./share/abc',
    'https://user:pw@loom.com/x',
    'https://user@loom.com/x',
    'https://@loom.com/x',
    'https://:@loom.com/x',
    'https:///loom.com/share/abc',
    'https://loom.com:8443/x',
    'https://loom.com:80/x',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'https://loom.com/share/' + 'a'.repeat(580),
    'https://loom.com/share/abc\n',
    'https://loom.com/share/\nabc',
    'https://loom.com/share/abc\r\n',
    'https://loom.com/share/\tabc',
    'https://loom.com/share/abc\u0000',
    'https://loom.com/share/has space',
  ];

  for (const url of badUrls) {
    assertHttp400(() => parseVideoUrl(url, hosts));
  }

  // Empty host list must fail closed (no hardcoded default host list).
  assertHttp400(() => parseVideoUrl('https://www.loom.com/share/abc', []), /No allowed video hosts/);

  // Malformed entries in the host list are rejected rather than matched loosely.
  assertHttp400(() => parseVideoUrl('https://www.loom.com/share/abc', ['https://loom.com']));
});

// ---------------------------------------------------------------------------
// 3. Stored DNA evidence & contact PII safety
// ---------------------------------------------------------------------------

test('Script facts exclude source metadata and company URLs, including their numeric IDs', () => {
  const evidence = validateStoredVideoDnaEvidence({
    dna: makeDnaSummary(),
    brand_name: 'Innovista Digital',
    company_name: 'Kestrel 375',
    company_website: 'https://kestrel-pumps.example/page/987',
  });
  assert.deepEqual(findInventedNumbers([{ text: '375 hours and 987 visits.' }], evidence), [
    '375',
    '987',
  ]);
  assert.deepEqual(videoScriptFacts(evidence), {
    brand_name: 'Innovista Digital',
    weak_facts: evidence.weak_facts.map(({ text, quote }) => ({ text, quote })),
    offer: { name: evidence.offer.name, why: evidence.offer.why },
  });
});

test('A caller cannot expand the two-fact limit', () => {
  assertHttp400(() =>
    validateStoredVideoDnaEvidence({
      dna: makeDnaSummary(),
      brand_name: 'Innovista Digital',
      max_weak_facts: 3,
    }),
  );
});

test('5. validateStoredVideoDnaEvidence selects first two quoted weak facts, extracts offer and brand, and excludes all contact PII', () => {
  const evidence = makeEvidence();

  assert.equal(evidence.brand_name, 'Innovista Digital');
  assert.equal(evidence.company_name, 'Kestrel Pumps');
  assert.equal(evidence.company_website, 'https://kestrel-pumps.example');
  assert.equal(evidence.weak_facts.length, 2);
  assert.equal(evidence.weak_facts[0].text, 'Home page loads in 6.4 seconds on mobile.');
  assert.equal(
    evidence.weak_facts[1].text,
    'Over 1,200 catalog SKUs lack a quote button.',
  );
  assert.equal(evidence.offer.name, 'Website redesign');
  assert.equal(evidence.offer.why, 'Fast mobile catalog with direct quote capture.');
  assert.match(evidence.facts_hash, /^[a-f0-9]{64}$/);

  const serialized = JSON.stringify(videoScriptFacts(evidence));
  assert.ok(serialized.includes('6.4 seconds'));
  assert.ok(serialized.includes('Website redesign'));
  assert.ok(serialized.includes('Innovista Digital'));
  // Task 4.2 test 2 invariant: no contact name, email or phone in serialized model facts.
  assert.ok(!serialized.includes('Dana'));
  assert.ok(!serialized.includes('Prakash'));
  assert.ok(!serialized.includes('dana.prakash@kestrel-pumps.example'));
  assert.ok(!serialized.includes('1234 5678'));
  assert.deepEqual(
    findContactPiiLeaks(evidence, {
      name: 'Dana Prakash',
      email: 'dana.prakash@kestrel-pumps.example',
      phone: '+49 89 1234 5678',
    }),
    [],
  );
});

test('6. stored DNA evidence skips stale/unquoted/PII-tainted facts, refuses company emails and produces deterministic facts_hash', () => {
  const summary = makeDnaSummary();
  summary.facts.what_is_weak = [
    // Stale fact — skipped unless allow_stale is true.
    {
      text: 'Old mobile score was 35.',
      source_label: 'Website health',
      source_url: 'https://kestrel-pumps.example/',
      date: '2026-10-01T00:00:00.000Z',
      quote: 'Old mobile score was 35.',
      stale: true,
    },
    // Contains a company email — must be skipped so no company email reaches the model.
    {
      text: 'Enquiries go to info@kestrel-pumps.example with no auto-reply.',
      source_label: 'Contact page',
      source_url: 'https://kestrel-pumps.example/contact',
      date: '2026-12-10T09:00:00.000Z',
      quote: 'Write to info@kestrel-pumps.example for support.',
    },
    // Invalid date — skipped.
    {
      text: 'Broken quote page.',
      source_label: 'Website health',
      source_url: 'https://kestrel-pumps.example/quote',
      date: 'not-a-date',
      quote: 'Quote page returns 500.',
    },
    // Bad source_url scheme — skipped.
    {
      text: 'Script error on catalog.',
      source_label: 'Website health',
      source_url: 'javascript:alert(1)',
      date: '2026-12-10T09:00:00.000Z',
      quote: 'Catalog script failed.',
    },
    // Clean verified quoted fact — kept.
    {
      text: 'Quote form is hidden behind login.',
      source_label: 'Website health',
      source_url: 'https://kestrel-pumps.example/catalog',
      date: '2026-12-12T09:00:00.000Z',
      quote: 'Sign in required before viewing quote form.',
    },
  ];

  const extracted = extractStoredVideoDnaEvidence({
    dna: summary,
    brand_name: 'Innovista Digital',
    company_name: 'Kestrel Pumps',
    company_website: 'https://kestrel-pumps.example',
    contact: { name: 'Dana Prakash', email: 'dana@kestrel-pumps.example', phone: '+49 89 1234 5678' },
  });
  assert.equal(extracted.ok, true);
  if (!extracted.ok) return;
  assert.equal(extracted.evidence.weak_facts.length, 1);
  assert.equal(extracted.evidence.weak_facts[0].text, 'Quote form is hidden behind login.');
  assert.equal(extracted.skipped_weak_facts, 4);

  // Hash is deterministic and sensitive to fact changes.
  const { facts_hash: hashA, ...withoutHash } = extracted.evidence;
  assert.equal(hashVideoDnaEvidence(withoutHash), hashA);
  assert.notEqual(
    hashVideoDnaEvidence({ ...withoutHash, brand_name: 'Second Brand' }),
    hashA,
  );

  // Rejects explicit offer or brand containing PII or company email, and mailto websites.
  assertHttp400(() =>
    validateStoredVideoDnaEvidence({
      dna: makeDnaSummary(),
      brand_name: 'Innovista Digital',
      offer: { name: 'Audit', why: 'Email sales@kestrel-pumps.example to start.' },
    }),
  );
  assertHttp400(() =>
    validateStoredVideoDnaEvidence({
      dna: makeDnaSummary(),
      brand_name: 'Innovista Digital',
      company_website: 'mailto:info@kestrel-pumps.example',
    }),
  );
  assertHttp400(() =>
    validateStoredVideoDnaEvidence({
      weak_facts: [
        {
          text: 'No quote on this gap.',
          source_label: 'Qualification run #1',
          source_url: '',
          date: '2026-12-10T09:00:00.000Z',
        },
      ],
      offer: { name: 'Website redesign', why: 'Faster mobile catalog.' },
      brand_name: 'Innovista Digital',
    }),
  );
});

test('7. findContactPiiLeaks catches emails, phones and contact names without false positives on dates or shared company words', () => {
  // ISO dates and normal quantities are not phones.
  assert.deepEqual(
    findContactPiiLeaks('Captured on 2026-12-13: 1,200 SKUs and 6.4 seconds load time.'),
    [],
  );

  // Company emails and phone numbers are caught even without a contact record.
  const generalLeaks = findContactPiiLeaks('Reach sales@acme.example or +1 (555) 234-5678.');
  assert.ok(generalLeaks.some((l) => l.kind === 'email'));
  assert.ok(generalLeaks.some((l) => l.kind === 'phone'));

  // Contact phone matched across formatting variants.
  const phoneLeaks = findContactPiiLeaks('Call 498912345678 today.', {
    phone: '+49 (89) 1234-5678',
  });
  assert.ok(phoneLeaks.some((l) => l.kind === 'phone'));

  // Shared company surname is ignored when passed in ignoreNameTokens, while first/full name still trips.
  assert.deepEqual(
    findContactPiiLeaks(
      'Kestrel Pumps has slow mobile pages.',
      { name: 'Anna Kestrel' },
      { ignoreNameTokens: ['Kestrel Pumps'] },
    ),
    [],
  );
  const nameLeaks = findContactPiiLeaks(
    'Hi Anna, Kestrel Pumps has slow mobile pages.',
    { name: 'Anna Kestrel' },
    { ignoreNameTokens: ['Kestrel Pumps'] },
  );
  assert.ok(nameLeaks.some((l) => l.kind === 'contact_name'));
});

// ---------------------------------------------------------------------------
// 4. Script validation & invented-number detection
// ---------------------------------------------------------------------------

test('8. parseSceneTimestampSeconds and countVideoScriptWords enforce strict timestamp and word counting rules', () => {
  assert.equal(parseSceneTimestampSeconds('0:00'), 0);
  assert.equal(parseSceneTimestampSeconds('0:15'), 15);
  assert.equal(parseSceneTimestampSeconds('1:30'), 90);
  assert.equal(parseSceneTimestampSeconds('9:59'), 599);

  for (const bad of ['0:60', '0:75', '00:00', '10:00', '1:5', '-0:10', '0:00 ', ' 0:00', 'abc']) {
    assert.equal(parseSceneTimestampSeconds(bad), null, `Expected null for ${bad}`);
  }

  // Merge placeholder counts as a single word; timestamps are excluded from word count.
  assert.equal(
    countVideoScriptWords([
      { at: '0:00', text: `Hi ${VIDEO_SCRIPT_GREETING_PLACEHOLDER} — quick check.` },
    ]),
    4,
  );
});

test('9. validateVideoScript accepts valid scripts in array or { scenes } shape and enforces configurable limits', () => {
  const evidence = makeEvidence();
  const scenes = makeValidScenes();

  const resObj = validateVideoScript(
    { scenes },
    {
      limits: testLimits90s,
      evidence,
      contact: {
        name: 'Dana Prakash',
        email: 'dana.prakash@kestrel-pumps.example',
        phone: '+49 89 1234 5678',
      },
      requireGreetingPlaceholder: true,
    },
  );
  assert.equal(resObj.ok, true, JSON.stringify(resObj.problems));
  assert.equal(resObj.scenes.length, 4);
  assert.equal(resObj.durationSeconds, 75);
  assert.deepEqual(resObj.offendingNumbers, []);

  // Also accepts a direct array (PUT .../script payload shape) and parses cleanly.
  const parsed = parseVideoScript(scenes, { limits: testLimits90s, evidence });
  assert.equal(parsed.scenes.length, 4);
  assert.equal(parsed.durationSeconds, 75);

  // Configurable limits work for an alternative 2-minute / 300-word configuration (no hardcoded 230/90s).
  const twoMinScenes: VideoScriptScene[] = [
    ...scenes.slice(0, 3),
    { at: '1:55', text: 'Want to see how it works? ' + Array(210).fill('word').join(' ') },
  ];
  assert.equal(
    validateVideoScript(twoMinScenes, { limits: testLimits90s, evidence }).ok,
    false,
  );
  assert.equal(
    validateVideoScript(twoMinScenes, {
      limits: { minScenes: 4, maxScenes: 6, maxSceneChars: 1500, maxWords: 300, maxDurationSeconds: 120 },
      evidence,
    }).ok,
    true,
  );
});

test('10. findInventedNumbers and validateVideoScript catch invented numbers and ignore metadata dates/URLs', () => {
  const evidence = makeEvidence();

  // Task 4.2 test 3: inventing "11 hours" when facts do not contain 11 is rejected and names "11".
  // Note: makeDnaSummary() deliberately has "11:42" and "/catalog/77" in metadata date/source_url;
  // neither 11, 42 nor 77 may leak into the allowed-number set!
  const inventedScenes: VideoScriptScene[] = [
    ...makeValidScenes().slice(0, 1),
    { at: '0:15', text: 'Your team loses 11 hours every week across 42 tickets and 77 pages.' },
    ...makeValidScenes().slice(2),
  ];
  assert.deepEqual(findInventedNumbers(inventedScenes, evidence), ['11', '42', '77']);

  const res = validateVideoScript({ scenes: inventedScenes }, { limits: testLimits90s, evidence });
  assert.equal(res.ok, false);
  assert.deepEqual(res.offendingNumbers, ['11', '42', '77']);
  assert.ok(res.problems.some((p) => p.code === 'INVENTED_NUMBERS'));

  // Substring of an allowed number (e.g. "12" when facts only have "1,200") must NOT pass.
  const subScenes: VideoScriptScene[] = [
    ...makeValidScenes().slice(0, 1),
    { at: '0:15', text: 'We reviewed 12 pages and found 6 issues.' },
    ...makeValidScenes().slice(2),
  ];
  assert.deepEqual(findInventedNumbers(subScenes, evidence), ['12', '6']);

  // Comma-stripped equivalent ("1200" for "1,200") and valid timestamps ("0:45") in scene text ARE allowed.
  const groundedScenes: VideoScriptScene[] = [
    ...makeValidScenes().slice(0, 1),
    { at: '0:15', text: 'By 0:45 we show why 1200 SKUs and a 6.4 second load time slow buyers down.' },
    ...makeValidScenes().slice(2),
  ];
  assert.deepEqual(findInventedNumbers(groundedScenes, evidence), []);
  assert.equal(validateVideoScript(groundedScenes, { limits: testLimits90s, evidence }).ok, true);
});

test('11. validateVideoScript rejects over-word-limit, bad scene count, out-of-order times, PII leaks and unfilled placeholders', () => {
  const evidence = makeEvidence();

  // Task 4.2 test 5: exact 230-word boundary passes; 231 words is rejected.
  const wordChunk = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
  const exact230Scenes: VideoScriptScene[] = [
    { at: '0:00', text: `Hi ${VIDEO_SCRIPT_GREETING_PLACEHOLDER}.` }, // 2 words
    { at: '0:15', text: wordChunk(76) },
    { at: '0:45', text: wordChunk(76) },
    { at: '1:15', text: wordChunk(76) },
  ];
  assert.equal(countVideoScriptWords(exact230Scenes), 230);
  assert.equal(validateVideoScript(exact230Scenes, { limits: testLimits90s }).ok, true);

  const over231Scenes: VideoScriptScene[] = [
    ...exact230Scenes.slice(0, 3),
    { at: '1:15', text: wordChunk(77) },
  ];
  assert.equal(countVideoScriptWords(over231Scenes), 231);
  const overRes = validateVideoScript(over231Scenes, { limits: testLimits90s });
  assert.equal(overRes.ok, false);
  assert.ok(overRes.problems.some((p) => p.code === 'WORD_COUNT'));

  // Task 4.2 test 5: scene times out of order rejected.
  const outOfOrder = makeValidScenes();
  outOfOrder[1].at = '0:45';
  outOfOrder[2].at = '0:30';
  const orderRes = validateVideoScript(outOfOrder, { limits: testLimits90s, evidence });
  assert.equal(orderRes.ok, false);
  assert.ok(orderRes.problems.some((p) => p.code === 'TIMESTAMP_ORDER'));

  // Duplicate timestamp rejected.
  const dupTime = makeValidScenes();
  dupTime[2].at = '0:15';
  assert.ok(
    validateVideoScript(dupTime, { limits: testLimits90s, evidence }).problems.some(
      (p) => p.code === 'TIMESTAMP_ORDER',
    ),
  );

  // First scene not at 0:00 rejected.
  const lateStart = makeValidScenes();
  lateStart[0].at = '0:05';
  assert.ok(
    validateVideoScript(lateStart, { limits: testLimits90s, evidence }).problems.some(
      (p) => p.code === 'FIRST_TIMESTAMP',
    ),
  );

  // Too few / too many scenes rejected.
  assert.ok(
    validateVideoScript(makeValidScenes().slice(0, 3), { limits: testLimits90s }).problems.some(
      (p) => p.code === 'SCENE_COUNT',
    ),
  );
  const sevenScenes: VideoScriptScene[] = [
    { at: '0:00', text: 'One.' },
    { at: '0:10', text: 'Two.' },
    { at: '0:20', text: 'Three.' },
    { at: '0:30', text: 'Four.' },
    { at: '0:40', text: 'Five.' },
    { at: '0:50', text: 'Six.' },
    { at: '1:00', text: 'Seven.' },
  ];
  assert.ok(
    validateVideoScript(sevenScenes, { limits: testLimits90s }).problems.some(
      (p) => p.code === 'SCENE_COUNT',
    ),
  );

  // Contact PII leak in script text rejected.
  const piiScenes = makeValidScenes();
  piiScenes[0].text = 'Hi Dana Prakash, quick note from Innovista Digital.';
  const piiRes = validateVideoScript(piiScenes, {
    limits: testLimits90s,
    evidence,
    contact: { name: 'Dana Prakash', email: 'dana@kestrel-pumps.example' },
  });
  assert.equal(piiRes.ok, false);
  assert.ok(piiRes.problems.some((p) => p.code === 'CONTACT_PII'));

  // Unfilled placeholders and unknown merge tags rejected.
  for (const badText of [
    'Hi [Your name], quick note.',
    'Quick note for {Company}.',
    'Hi {{unknown_field}}, quick note.',
    'Hi {{contact_first_name, broken merge.',
    'Lorem ipsum dolor sit amet.',
  ]) {
    const phScenes = makeValidScenes();
    phScenes[3].text = badText;
    const phRes = validateVideoScript(phScenes, { limits: testLimits90s, evidence });
    assert.equal(phRes.ok, false, `Expected failure for: ${badText}`);
    assert.ok(
      phRes.problems.some((p) => p.code === 'PLACEHOLDER'),
      `Expected PLACEHOLDER for: ${badText}`,
    );
  }

  // Missing greeting placeholder rejected only when requireGreetingPlaceholder is true.
  const noMergeGreeting = makeValidScenes();
  noMergeGreeting[0].text = 'Hi there, quick note from Innovista Digital about Kestrel Pumps.';
  assert.equal(
    validateVideoScript(noMergeGreeting, { limits: testLimits90s, evidence }).ok,
    true,
  );
  const reqMergeRes = validateVideoScript(noMergeGreeting, {
    limits: testLimits90s,
    evidence,
    requireGreetingPlaceholder: true,
  });
  assert.equal(reqMergeRes.ok, false);
  assert.ok(reqMergeRes.problems.some((p) => p.code === 'GREETING_PLACEHOLDER'));

  // Extra top-level properties rejected (strict wrapper), and parseVideoScript throws HttpError(400).
  assertHttp400(() =>
    parseVideoScript({ scenes: makeValidScenes(), extra: true }, { limits: testLimits90s }),
  );
  assertHttp400(() =>
    validateVideoScript(makeValidScenes(), {
      limits: { minScenes: 0, maxScenes: 6, maxSceneChars: 600, maxWords: 230 },
    }),
  );
});
