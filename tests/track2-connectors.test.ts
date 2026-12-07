import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { hn } from '../server/signal-sources/hn';
import { parseFeedXml, rss } from '../server/signal-sources/rss';
import type { SourceQuery } from '../server/signal-sources/types';
import { web } from '../server/signal-sources/web';

const password = 'Disposable-track2-conn-2026';
type Agent = ReturnType<typeof request.agent>;

function call(
  agent: Agent,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  url: string,
  csrf: string,
) {
  return agent[method]('/api' + url)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', csrf);
}

const baseQuery: SourceQuery = {
  id: 1,
  project_id: 1,
  source: 'web',
  query: 'AI automation',
  board_token: '',
  feed_url: '',
  enabled: true,
  interval_minutes: 60,
  last_run_at: null,
  last_error: null,
};

const noFetchJson = async (): Promise<never> => assert.fail('Unexpected fetchJson');
const noWebSearch = async (): Promise<never> => assert.fail('Unexpected webSearch');

test('web connector supports custom intent queries, fetches page text up to 12000 chars, falls back on error, and skips blocked platforms', async () => {
  const queriesSent: string[] = [];
  const fetchedUrls: string[] = [];
  const longBody = 'We are actively looking for a web redesign agency in Dubai. ' + 'x'.repeat(13000);

  const posts = await web(
    { ...baseQuery, source: 'web', query: 'looking for web redesign agency Dubai' },
    {
      fetchJson: noFetchJson,
      webSearch: async ({ query }) => {
        queriesSent.push(query);
        return [
          { url: 'https://www.linkedin.com/jobs/view/99', title: 'LinkedIn post' },
          { url: 'https://www.upwork.com/jobs/~abc', title: 'Upwork post' },
          { url: 'https://www.indeed.com/viewjob?jk=1', title: 'Indeed post' },
          { url: 'https://desert-clinic.example/rfp', title: 'Desert Clinic RFP' },
          {
            url: 'https://broken-long.example/post',
            title: 'Fallback title longer than twenty characters for RFP',
          },
          { url: 'https://broken-short.example/post', title: 'Short title' },
        ];
      },
      fetchPage: async (url) => {
        fetchedUrls.push(url);
        if (url.includes('desert-clinic.example')) {
          return { url, content: longBody, truncated: false };
        }
        throw new Error('Blocked');
      },
    },
  );

  assert.deepEqual(queriesSent, ['looking for web redesign agency Dubai']);
  assert.deepEqual(fetchedUrls, [
    'https://desert-clinic.example/rfp',
    'https://broken-long.example/post',
    'https://broken-short.example/post',
  ]);
  assert.equal(posts.length, 2);
  assert.equal(posts[0].url, 'https://desert-clinic.example/rfp');
  assert.equal(posts[0].text.length, 12_000);
  assert.match(posts[0].text, /web redesign agency in Dubai/);
  assert.equal(posts[1].url, 'https://broken-long.example/post');
  assert.equal(posts[1].text, 'Fallback title longer than twenty characters for RFP');

  // Bare service name still prepends 'hiring '
  const bareQueries: string[] = [];
  await web(
    { ...baseQuery, source: 'web', query: 'AI automation' },
    {
      fetchJson: noFetchJson,
      webSearch: async ({ query }) => {
        bareQueries.push(query);
        return [];
      },
      fetchPage: async () => assert.fail('Should not fetch'),
    },
  );
  assert.deepEqual(bareQueries, ['hiring AI automation']);
});

test('hn connector pulls both Who is hiring and Freelancer threads, keeping buyer posts and dropping SEEKING WORK', async () => {
  const posts = await hn(
    { ...baseQuery, source: 'hn', query: 'React' },
    {
      webSearch: noWebSearch,
      fetchJson: async (url) => {
        if (url.includes('Who+is+hiring') || url.includes('Who%20is%20hiring')) {
          return {
            hits: [{ title: 'Ask HN: Who is hiring? (December 2026)', objectID: '100' }],
          };
        }
        if (url.endsWith('/items/100')) {
          return {
            children: [
              {
                id: 101,
                text: 'Acme Corp | React Engineer | Full-time',
                created_at: '2026-12-01T10:00:00Z',
              },
            ],
          };
        }
        if (url.includes('Freelancer')) {
          return {
            hits: [
              {
                title: 'Ask HN: Freelancer? Seeking freelancer? (December 2026)',
                objectID: '200',
              },
            ],
          };
        }
        if (url.endsWith('/items/200')) {
          return {
            children: [
              {
                id: 201,
                text: 'SEEKING FREELANCER: We are looking for a React agency with a $20k budget to rebuild our portal.',
                created_at: '2026-12-02T12:00:00Z',
              },
              {
                id: 202,
                text: 'SEEKING WORK: Senior React developer available for contract work.',
                created_at: '2026-12-02T13:00:00Z',
              },
              {
                id: 203,
                text: 'Just chatting about React performance benchmarks.',
                created_at: '2026-12-02T14:00:00Z',
              },
            ],
          };
        }
        throw new Error('Unexpected URL: ' + url);
      },
    },
  );

  assert.equal(posts.length, 2);
  assert.deepEqual(
    posts.map((p) => p.url),
    [
      'https://news.ycombinator.com/item?id=101',
      'https://news.ycombinator.com/item?id=201',
    ],
  );
  assert.match(posts[1].text, /SEEKING FREELANCER/);
});

test('rss connector parses RSS 2.0 and Atom feeds, filters by terms, and handles malformed XML safely', async () => {
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE rss [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
    <rss version="2.0"><channel>
      <item>
        <title><![CDATA[Senior React Agency Needed]]></title>
        <link>https://jobs.example/react-agency</link>
        <description><![CDATA[<p>We need a <b>React</b> partner for a redesign.</p> &xxe;]]></description>
        <pubDate>Mon, 07 Dec 2026 09:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Java Backend Developer</title>
        <link>https://jobs.example/java-dev</link>
        <description>Enterprise Java maintenance role.</description>
        <pubDate>Mon, 07 Dec 2026 08:00:00 GMT</pubDate>
      </item>
    </channel></rss>`;

  const rssPosts = await rss(
    {
      ...baseQuery,
      source: 'rss',
      query: 'React',
      feed_url: 'https://feeds.example/jobs.rss',
    },
    {
      fetchJson: noFetchJson,
      webSearch: noWebSearch,
      fetchText: async () => rssXml,
    },
  );
  assert.equal(rssPosts.length, 1);
  assert.equal(rssPosts[0].source, 'rss');
  assert.equal(rssPosts[0].url, 'https://jobs.example/react-agency');
  assert.equal(rssPosts[0].title, 'Senior React Agency Needed');
  assert.equal(rssPosts[0].posted_at, '2026-12-07');
  assert.match(rssPosts[0].text, /React partner for a redesign/);
  assert.doesNotMatch(rssPosts[0].text, /root:/);

  const atomXml = `<?xml version="1.0" encoding="utf-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>AI Automation Contract</title>
        <link rel="alternate" href="https://atom.example/ai-contract"/>
        <updated>2026-12-06T15:30:00Z</updated>
        <summary type="html">&lt;div&gt;Looking for AI automation workflow help.&lt;/div&gt;</summary>
      </entry>
    </feed>`;

  const atomPosts = await rss(
    {
      ...baseQuery,
      source: 'rss',
      query: 'AI automation',
      feed_url: 'https://feeds.example/jobs.atom',
    },
    {
      fetchJson: noFetchJson,
      webSearch: noWebSearch,
      fetchText: async () => atomXml,
    },
  );
  assert.equal(atomPosts.length, 1);
  assert.equal(atomPosts[0].url, 'https://atom.example/ai-contract');
  assert.equal(atomPosts[0].posted_at, '2026-12-06');
  assert.match(atomPosts[0].text, /AI automation workflow help/);

  // Malformed XML returns [] cleanly without crashing
  const brokenPosts = await rss(
    {
      ...baseQuery,
      source: 'rss',
      query: '',
      feed_url: 'https://feeds.example/broken.xml',
    },
    {
      fetchJson: noFetchJson,
      webSearch: noWebSearch,
      fetchText: async () => '<rss><item><title>Unclosed',
    },
  );
  assert.deepEqual(brokenPosts, []);

  // Adversarial unclosed tags complete linearly without ReDoS stalling
  const adversarialXml =
    '<!DOCTYPE foo ['.repeat(5_000) +
    '<item><title>x'.repeat(25_000) +
    '<entry><summary>y'.repeat(15_000) +
    '<![CDATA[abc'.repeat(15_000);
  const t0 = performance.now();
  const adversarialPosts = parseFeedXml(adversarialXml, '');
  const elapsedMs = performance.now() - t0;
  assert.deepEqual(adversarialPosts, []);
  assert.ok(elapsedMs < 500, `Expected linear O(N) scan < 500ms, took ${elapsedMs.toFixed(1)}ms`);
});

test('RSS query creation refuses non-https and private IPs, and web accepts custom intent queries', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track2-rss-api-'));
  const app = createApp({
    dataDir,
    runJobs: false,
    fetchText: async () => `<?xml version="1.0"?><rss><channel><item>
      <title>Custom Web Redesign RFP</title>
      <link>https://buyer.example/rfp-1</link>
      <description>We are looking for a redesign partner this quarter.</description>
      <pubDate>Mon, 07 Dec 2026 09:00:00 GMT</pubDate>
    </item></channel></rss>`,
    generate: async () => ({
      company_name: 'Buyer Co',
      matched_category: 'Web Redesign',
      quote: 'looking for a redesign partner',
    }),
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Admin',
    username: 'rss-admin',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);
  const proj = await admin('post', '/projects').send({ name: 'Feeds Project' });
  const basePath = `/projects/${proj.body.id}/signals/queries`;

  // Private IP and http:// refused for RSS
  for (const badUrl of [
    'http://127.0.0.1/feed.xml',
    'https://127.0.0.1/feed.xml',
    'https://localhost/feed.xml',
    'http://feeds.example/rss.xml',
    '',
  ]) {
    const res = await admin('post', basePath).send({ source: 'rss', feed_url: badUrl });
    assert.equal(res.status, 400, `Expected 400 for ${badUrl}, got ${res.status}: ${res.text}`);
  }

  // Valid https public RSS accepted
  const createdRss = await admin('post', basePath).send({
    source: 'rss',
    feed_url: 'https://feeds.example/rss.xml',
    query: 'redesign',
    interval_minutes: 60,
  });
  assert.equal(createdRss.status, 201, createdRss.text);
  assert.equal(createdRss.body.query.feed_url, 'https://feeds.example/rss.xml');

  // Custom intent query allowed for web (not locked to exact service category)
  const customWeb = await admin('post', basePath).send({
    source: 'web',
    query: 'looking for web redesign agency Dubai',
    interval_minutes: 360,
  });
  assert.equal(customWeb.status, 201, customWeb.text);

  // Empty query still refused for web
  const emptyWeb = await admin('post', basePath).send({
    source: 'web',
    query: '',
  });
  assert.equal(emptyWeb.status, 400);

  // Running the RSS query creates a signal
  const run = await admin('post', `${basePath}/${createdRss.body.query.id}/run`).send({});
  assert.equal(run.status, 200, run.text);
  assert.equal(run.body.created, 1);
});
