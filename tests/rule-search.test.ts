import assert from 'node:assert/strict';
import test from 'node:test';
import * as network from '../server/network';

const base = 'https://widget.co.uk/';
const anchor = (path: string, label: string) => '<a href="/' + path + '">' + label + '</a>';

test('site links retain bounded distinct labels and PDF addresses without changing category links', () => {
  const html = '<a href="https://elsewhere.com/about">External</a><a href="#top">Home</a>' +
    '<a href="http://127.0.0.1/">Local</a><a href="javascript:void(0)">Go</a>' +
    anchor('file.pdf#page', '<b>Paper</b> &amp; \u0000pen') + anchor('file.pdf', 'Again') +
    anchor('about', 'a'.repeat(100)) + Array.from({ length: 180 }, (_, i) => anchor('p' + i, 'Link')).join('');
  assert.deepEqual(network.siteLinks(html, base), [base + 'about']);
  const links = network.extractSiteLinks(html, base);
  assert.equal(links.length, 150);
  assert.deepEqual(links[0], { url: base + 'file.pdf', text: 'Paper & pen' });
  assert.equal(links[1].text.length, 80);
});

test('published terms rank identifiers, neighbouring words, URL slugs and short endings', async () => {
  const { ruleTerms, rankLinks } = await import('../server/rule-search');
  const html = ['Credit application', 'Trade', 'ISO 9001', 'Trade fair', 'Manufacturing',
    'CE', 'Company must provide a website', 'Creditworthiness', 'Café', 'B2B']
    .map((label, i) => anchor(String(i), label)).join('') + anchor('online-credit', 'Apply');
  const links = network.extractSiteLinks(html, base);
  const labels = (rule: string) => rankLinks(links, ruleTerms([rule])).map(link => link.text);
  assert.deepEqual(labels('Company must provide ISO certificates'), ['ISO 9001']);
  assert.deepEqual(labels('in-house manufacturing'), ['Manufacturing']);
  assert.deepEqual(labels('Trade fairs'), ['Trade fair', 'Trade']);
  assert.deepEqual(labels('online credit forms'), ['Apply', 'Credit application']);
  assert.deepEqual(labels('CE Cafe\u0301 B2B'), ['CE', 'Café', 'B2B']);
});

test('a common menu word counts on a small site but does not dominate a large menu', async () => {
  const { ruleTerms, rankLinks } = await import('../server/rule-search');
  const html = Array.from({ length: 120 }, (_, i) => anchor('p' + i, 'Region ' + (i === 119 ? 'Map' : 'East'))).join('');
  const links = network.extractSiteLinks(html, base);
  assert.equal(rankLinks(links.slice(0, 3), ruleTerms(['region'])).length, 3);
  assert.deepEqual(rankLinks(links, ruleTerms(['region'])), []);
});

test('fetchWebsite refuses an expired deadline before DNS', async () => {
  const dns = await import('node:dns/promises');
  const mock = test.mock.method(dns.default, 'lookup', async () => { throw new Error('unexpected DNS'); });
  try {
    await assert.rejects(network.fetchWebsite(base, { deadline: Date.now() - 1 }), /deadline/);
    assert.equal(mock.mock.callCount(), 0);
  } finally {
    mock.mock.restore();
  }
});

import * as crawl from '../server/crawl';
import { ruleTerms } from '../server/rule-search';
import { createGuardedCompanyFetch, discoverCompanyPages } from '../server/dna-sources';

test('ordinary website reads reject PDF targets and redirects before fetching them', async t => {
  const pdf = base + 'brochure%2Epdf';
  const guarded = await createGuardedCompanyFetch(base, {
    fetchText: async () => '',
    fetchWebsite: async (url, options) => {
      if (!await options!.allowUrl!(new URL(pdf))) throw new Error('blocked');
      return fixture(url, 'downloaded');
    },
  });
  await assert.rejects(guarded.fetchPage(base + 'about'), /blocked/);
  await assert.rejects(guarded.fetchPage(pdf), /outside/);
  const dns = await import('node:dns/promises');
  const lookup = t.mock.method(dns.default, 'lookup', async () => { throw new Error('unexpected DNS'); });
  await assert.rejects(network.fetchWebsite(pdf), /outside/);
  assert.equal(lookup.mock.callCount(), 0);
});

test('anchored robots wildcards match the final occurrence without overlapping earlier parts', () => {
  const allowed = crawl.parseRobotsTxt('User-agent: *\nDisallow: /*secret$\nDisallow: /a*end*end$');
  assert.equal(allowed(base + 'secret/secret'), false);
  assert.equal(allowed(base + 'secret/public'), true);
  assert.equal(allowed(base + 'a/end'), true);
  assert.equal(allowed(base + 'a/end/end/end'), false);
});

const limits = { pageLimit: 20, maxHtmlBytes: 100000, maxSourceChars: 30000,
  maxSources: 50, maxActiveQuestions: 10, tokenBudget: 50000 };

function fixture(url: string, html: string) {
  return { url, content: url + ' ' + html, truncated: false, site_links: network.extractSiteLinks(html, url) };
}

test('discovery redirects cannot revisit read, stored, failed or refused pages', async () => {
  const home = fixture(base, ['a', 'b', 'c', 'd'].map(path => anchor(path, 'Credit')).join(''));
  const reached: string[] = [];
  const destinations = [base, base + 'stored/', base + 'failed', base + 'refused'];
  const calls: string[] = [];
  await discoverCompanyPages(base, [{ page: home, category: 'home', storedUrls: [base + 'stored'],
    failedUrls: [base + 'failed'], attemptedUrls: [base + 'refused'] }], ruleTerms(['credit']), limits, {
    fetchWebsite: async (url, options) => {
      const target = destinations[calls.length];
      calls.push(url);
      if (!await options!.allowUrl!(new URL(target))) throw new Error('blocked');
      reached.push(target);
      return fixture(target, 'proof');
    },
  });
  assert.equal(calls.length, 4);
  assert.deepEqual(reached, []);
});

test('a link that redirects to a page already read is covered, not listed as unread', async () => {
  const home = fixture(base, anchor('a', 'Credit') + anchor('b', 'Credit'));
  const result = await discoverCompanyPages(base, [{ page: home, category: 'home' }], ruleTerms(['credit']), limits, {
    fetchWebsite: async (url, options) => {
      const target = url.endsWith('a') ? base : base + 'private/area';
      if (!url.endsWith('a') || !(await options!.allowUrl!(new URL(target)))) throw new Error('blocked');
      return fixture(target, 'proof');
    },
  });
  assert.deepEqual(result.unread.map(({ url, reason }) => [url, reason]), [[base + 'b', 'failed']]);
});

test('discovery checks each redirect hop before DNS and stops loops and later retries', async () => {
  const home = fixture(base, anchor('a', 'Credit') + anchor('b', 'Credit') + anchor('c', 'Credit'));
  const reached: string[] = [];
  await discoverCompanyPages(base, [{ page: home, category: 'home' }], ruleTerms(['credit']), limits, {
    fetchWebsite: async (url, options) => {
      for (const hop of [url, base + 'middle', base + 'end', base + 'middle']) {
        if (!(await options!.allowUrl!(new URL(hop)))) throw new Error('blocked');
        reached.push(hop);
      }
      throw new Error('failed');
    },
  });
  assert.deepEqual(reached, ['a', 'middle', 'end', 'b', 'c'].map(path => base + path));
});

test('discovery redirects check robots once per exact origin within the same deadline', async () => {
  const home = fixture(base, ['a', 'b', 'c', 'd', 'e'].map(path => anchor(path, 'Credit')).join(''));
  const reached: string[] = [];
  const policies: string[] = [];
  const deadlines: (number | undefined)[] = [];
  const robotsDeadlines: (number | undefined)[] = [];
  const www = 'https://www.widget.co.uk/';
  const http = 'http://www.widget.co.uk/';
  const result = await discoverCompanyPages(base, [{ page: home, category: 'home' }],
    ruleTerms(['credit']), limits, {
      robotsRequest: async (url, options) => {
        policies.push(url);
        robotsDeadlines.push(options?.deadline);
        return { status: 200, text: url.startsWith(www) ? 'User-agent: *\nDisallow: /private' : '' };
      },
      fetchWebsite: async (url, options) => {
        deadlines.push(options?.deadline);
        const target = (url.endsWith('c') ? http : www) + (url.endsWith('d') ? 'public' : 'private') + url.at(-1);
        if (!await options!.allowUrl!(new URL(target))) throw new Error('blocked');
        reached.push(target);
        return fixture(target, 'proof');
      },
    });
  assert.deepEqual(reached, [http + 'privatec', www + 'publicd']);
  assert.deepEqual(policies, [base, www, http].map(origin => origin + 'robots.txt'));
  assert.equal(result.pages.length, 2);
  assert.ok(deadlines[0] && deadlines.every(value => value === deadlines[0]));
  // Each robots attempt ends within the same discovery deadline, leaving room for its retry.
  assert.ok(robotsDeadlines.length && robotsDeadlines.every(value => value && value <= deadlines[0]!));
});

test('two hops use the German index and stop at four attempts including failures, skipping PDFs', async () => {
  const home = fixture(base, anchor('a', 'Credit') + anchor('b', 'Credit') +
    anchor('file.PDF?x', 'Credit') + anchor('index', 'Formulare') + anchor('c', 'Credit') +
    anchor('d', 'Credit'));
  const calls: string[] = [];
  const result = await crawl.followRules([{ page: home, category: 'home' }],
    ruleTerms(['online credit forms']), async url => {
      calls.push(url);
      if (url === base + 'a') throw new Error('unavailable');
      if (url === base + 'b') return fixture('https://elsewhere.com/', '');
      return fixture(url, url === base + 'index' ? anchor('proof', 'Online credit') : 'proof');
    }, { loads: 4, deadline: Date.now() + 20_000 });
  assert.deepEqual(calls, ['a', 'b', 'index', 'proof'].map(path => base + path));
  assert.deepEqual(result.pages.map(p => p.page.url), [base + 'index', base + 'proof']);
  assert.deepEqual(result.unread.map(item => item.reason), ['failed', 'failed', 'PDF', 'no place left', 'no place left']);
});

test('discovery keeps earlier pages at the shared deadline and never retries a failed category page', async () => {
  const page = fixture(base, ['a', 'b', 'c', 'd'].map(path => anchor(path, 'Credit')).join(''));
  const calls: string[] = [];
  const result = await crawl.followRules([{ page, category: 'home' }], ruleTerms(['credit']), async url => {
    calls.push(url);
    if (calls.length > 1) return new Promise<never>(() => {});
    return fixture(url, 'read');
  }, { loads: 4, deadline: Date.now() + 100, failures: [base + 'a'] });
  assert.deepEqual(calls, [base + 'b', base + 'c']);
  assert.equal(result.pages.length, 1);
  assert.equal(result.unread[0].reason, 'failed');
});

test('passages preserve short text and find proof after character 18000 with marked omissions', async () => {
  const { relevantText } = await import('../server/rule-search');
  const terms = ruleTerms(['ISO certificates']);
  const proof = 'Our ISO certificates cover each plant.';
  const long = 'Head. '.repeat(3000) + proof + ' Tail. '.repeat(2000);
  assert.equal(relevantText(proof, terms, 7000), proof);
  const excerpt = relevantText(long, terms, 7000);
  assert.ok(excerpt.startsWith(long.slice(0, 3000)));
  assert.ok(excerpt.includes(proof));
  assert.ok(excerpt.includes('\n[… text left out …]\n'));
  assert.ok(excerpt.length <= 7000);
  for (const passage of excerpt.split('\n[… text left out …]\n')) assert.ok(long.includes(passage));
});

test('discovery can use saved HTML alone, and records a refused index without another attempt', async () => {
  const html = anchor('library', 'Documents');
  const home = { url: base, content: 'Documents', truncated: false, html };
  const result = await crawl.followRules([{ page: home, category: 'home' }], ruleTerms(['credit']),
    async () => { throw new crawl.RobotsRefusal(); }, { loads: 4, deadline: Date.now() + 20_000 });
  assert.deepEqual(result.unread, [{ url: base + 'library', text: 'Documents', reason: 'robots' }]);
});

test('page addresses keep product numbers and dates but lose contact details', async () => {
  const { safeWebsiteUrl } = await import('../server/enrich');
  for (const url of [base + 'product/1234567', base + 'news/20261217', base + 'a?id=12'])
    assert.equal(safeWebsiteUrl(url), url);
  assert.equal(safeWebsiteUrl(base + 'team/pat%40example.org'), base);
  assert.equal(safeWebsiteUrl(base + 'call/+49-30-1234567'), base);
  assert.equal(safeWebsiteUrl(base + 'equipment?to=pat%40example.org'), base + 'equipment');
});
