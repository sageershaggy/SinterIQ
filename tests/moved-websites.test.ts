import { checkedCompany } from './company-check-fixture';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import request from 'supertest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';
import { CompanyDnaView } from '../src/CompanyDna';
import { headers, nbaFixture, now } from './nba-fixture';
import { landingNamesCompany, websiteDecision } from '../server/website-decision';
import { ruleTerms } from '../server/rule-search';
import { loadFreshStoredPages } from '../server/crawl';
import { notACompanySite } from '../server/enrich';
import { collectSources, createGuardedCompanyFetch, fetchRobotsPolicy, type RobotsPolicy } from '../server/dna-sources';
import { websiteIssues } from '../server/website-moves';
import { fetchWebsite } from '../server/network';
import { recordFieldChanges } from '../server/field-history';
import { websiteKey } from '../server/database';

const saved = 'https://fablequill.co.uk';
const moved = 'https://fablequill.com.au';
const name = 'Fablequill Works';
const text =
  name + ' designs and builds custom industrial filters and replacement parts for local workshops.';
const base = '/api/projects/1/leads/1';
const page = (url: string, content = text) => ({ url, content, links: [], truncated: false });

test('domain and page must both support the move', () => {
  const decide = (url: string, body = text) => websiteDecision(saved, url, name, body);
  assert.equal(decide('https://www.fablequill.co.uk/shop'), 'same');
  assert.equal(decide('https://de.fablequill.co.uk'), 'same');
  assert.equal(decide(moved), 'moved');
  assert.equal(decide('https://new-fablequillworks.example'), 'moved');
  assert.equal(decide('https://other.co.uk'), 'ask');
  assert.equal(decide('https://fablequill.elsewhere.example'), 'ask');
  assert.equal(decide(moved, 'An unrelated business with a new shop'), 'ask');
  for (const bad of ['Domain for sale', 'Coming soon', 'Online casino and free spins'])
    assert.equal(decide(moved, text + ' ' + bad), 'refuse');
  for (const url of ['http://127.0.0.1', 'https://user:pass@host.example', 'https://x.com/page'])
    assert.equal(decide(url), 'refuse');
});

test('a saved website that does not name the company is a signal, never a refusal', () => {
  const silent = 'We make industrial filters for local workshops.';
  assert.equal(websiteDecision(saved, saved, name, silent), 'same');
  assert.equal(landingNamesCompany(name, silent), false);
  assert.equal(landingNamesCompany(name, 'Visit fablequillworks.co.uk or mail hi@fablequill-works.co.uk'), false);
  assert.equal(landingNamesCompany(name, text), true);
});

test('a bare domain cannot name the company but a separate mention can', () => {
  const decide = (body: string) =>
    websiteDecision(saved, 'https://fablequill.com', 'Fablequill Ltd', body);
  for (const address of [
    'fablequill.com',
    'shop.Fablequill.co.uk/about',
    'fablequill.filter-guide.com',
    'fablequill.公司',
    'other.com/fablequill',
    'fablequill@directory.com',
    'https://directory.com/fablequill',
  ]) {
    assert.equal(decide('Welcome to ' + address + '. Browse our directory.'), 'ask', address);
    assert.equal(decide('Fablequill Ltd (' + address + ') builds filters.'), 'moved', address);
  }
});

test('sibling hosts need independent proof and shared hosting suffixes are not parents', () => {
  const uk = 'https://uk.fablequill.example';
  const us = 'https://us.fablequill.example';
  assert.equal(websiteDecision(uk, us, name, 'Another business'), 'ask');
  assert.equal(websiteDecision(uk, us, name, text), 'moved');
  assert.equal(websiteDecision(uk, 'https://fablequill.example', name, 'Our shop'), 'same');
  const tenant = 'https://alpha.github.io';
  for (const other of ['https://beta.github.io', 'https://github.io']) {
    assert.equal(websiteDecision(tenant, other, name, 'Another business'), 'ask');
    assert.equal(websiteDecision(other, tenant, name, 'Another business'), 'ask');
  }
  assert.equal(websiteDecision(tenant, 'https://beta.github.io', name, text), 'ask');
  assert.equal(websiteDecision(tenant, 'https://shop.alpha.github.io', name, text), 'same');
});

test('parking needs context, on the saved host as on a changed one', () => {
  const long = text.repeat(30);
  for (const host of [saved, 'https://www.fablequill.co.uk', 'https://shop.fablequill.co.uk']) {
    const decide = (body: string) => websiteDecision(saved, host, name, body);
    assert.equal(decide(text + ' Online casino and free spins'), 'refuse');
    assert.equal(decide('Coming soon. ' + text), 'refuse');
    assert.equal(decide(long + ' This domain is for sale'), 'refuse');
    // A working site can announce something, and need not print its own name.
    assert.equal(decide(long + ' Coming soon'), 'same');
    assert.equal(decide('We make industrial filters for local workshops.'), 'same');
  }
  assert.equal(websiteDecision(saved, moved, name, long + ' Coming soon'), 'moved');
  assert.equal(websiteDecision(saved, moved, name, long + ' Buy this domain'), 'refuse');
  assert.equal(websiteDecision(saved, moved, name, text + ' desk@jordan.com'), 'moved');
  assert.ok(notACompanySite.test('Coming soon'));
  assert.ok(notACompanySite.test('https://dan.com/listing'));
});

test('pinned website reads share three hops across HTTP, meta and literal scripts', async (t) => {
  const calls: string[] = [];
  const server = http
    .createServer((req, res) => {
      const path = req.url!;
      calls.push(path);
      res.setHeader('Content-Type', 'text/html');
      if (/^\/3\d\d$/.test(path)) res.writeHead(Number(path.slice(1)), { Location: '/meta' }).end();
      else if (path === '/meta') res.end('<meta content="0; URL=/script" http-equiv="refresh">');
      else if (path === '/script') res.end('<script>window.location.replace("/ok")</script>');
      else if (path === '/four') res.end('<script>location = "/301";</script>');
      else if (path === '/private') res.writeHead(302, { Location: '/internal' }).end();
      else if (path === '/internal') res.end('<script>location = "http://10.0.0.1/";</script>');
      else if (path === '/slow') res.end('<meta http-equiv="refresh" content="10.1;url=/ok">');
      else if (path === '/ten') res.end('<meta http-equiv="refresh" content="10;url=/ok">');
      else if (path === '/self') res.end('<meta http-equiv="refresh" content="1;url=/self#top">');
      else if (path === '/fallback')
        res.end('<noscript><meta http-equiv="refresh" content="0;url=/ok"></noscript>');
      else if (path === '/news') res.end('<meta http-equiv="refresh" content="0;url=/ok">' + text);
      else res.end(text + '<script>location="/four"</script>');
    })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as { port: number };
  const open = http.request;
  const lookups: string[] = [];
  t.mock.method(dns, 'lookup', async (host: string) => {
    lookups.push(host);
    return [{ address: '8.8.8.8', family: 4 }];
  });
  t.mock.method(
    http,
    'request',
    (url: URL, opts: http.RequestOptions, cb: (r: http.IncomingMessage) => void) => {
      assert.equal(url.hostname, 'public.example');
      return open('http://127.0.0.1:' + port + url.pathname, { ...opts, lookup: undefined }, cb);
    },
  );
  const start = 'http://public.example';
  for (const path of ['/slow', '/self', '/fallback', '/news']) {
    assert.equal((await fetchWebsite(start + path, { allowShortPage: true })).url, start + path);
    assert.deepEqual(calls.splice(0), [path]);
  }
  assert.equal((await fetchWebsite(start + '/ten')).url, start + '/ok');
  assert.deepEqual(calls.splice(0), ['/ten', '/ok']);
  for (const code of [301, 302, 303, 307, 308]) {
    assert.equal((await fetchWebsite(start + '/' + code)).url, start + '/ok');
    assert.deepEqual(calls.splice(0), ['/' + code, '/meta', '/script', '/ok']);
  }
  await assert.rejects(fetchWebsite(start + '/four'));
  assert.deepEqual(calls.splice(0), ['/four', '/301', '/meta', '/script']);
  await assert.rejects(fetchWebsite(start + '/private'));
  assert.deepEqual(calls, ['/private', '/internal']);
  assert.deepEqual([...new Set(lookups)], ['public.example']);
});

test('robots retries once within one deadline and respects disallow', async () => {
  for (const status of [503, 429, 0, 200]) {
    let calls = 0;
    const deadline = Date.now() + 5000;
    const policy = await fetchRobotsPolicy(
      saved,
      undefined,
      false,
      async (_, opts) => {
        assert.ok(opts!.deadline! <= deadline, 'each attempt ends within the shared deadline');
        if (++calls === 1 && !status) throw Error('timeout');
        return { status: calls === 1 ? status : 200, text: 'User-agent: *\nDisallow: /secret' };
      },
      deadline,
    );
    assert.equal(policy(saved + '/secret'), false);
    assert.equal(policy(saved + '/ok'), true);
    assert.equal(calls, status === 200 ? 1 : 2);
  }
  let attempts = 0;
  const denied = await fetchRobotsPolicy(saved, undefined, false, async () => {
    attempts++;
    return { status: 503, text: '' };
  });
  assert.equal(denied(saved), false);
  assert.equal(attempts, 2);
});

test('robots: redirected rules apply, a missing name is unreachable, a slow server gets time', async () => {
  const deadline = Date.now() + 5000;
  // RFC 9309: rules at the end of a redirect apply to this host, whichever host serves them.
  let hops: boolean[] = [];
  const followed = await fetchRobotsPolicy(saved, undefined, false, async (_, opts) => {
    hops = ['https://cdn.example.org/rules.txt', moved + '/', 'http://127.0.0.1/robots.txt', 'https://www.linkedin.com/robots.txt']
      .map(target => opts!.allowUrl!(new URL(target)));
    return { status: 200, text: 'User-agent: *\nDisallow: /private' };
  }, deadline);
  assert.deepEqual(hops, [true, true, false, false]);
  assert.equal(followed(saved + '/private'), false);
  assert.equal(followed(saved + '/about'), true);

  const missing = (hostname: string) => async () => {
    throw Object.assign(new Error('getaddrinfo ENOTFOUND ' + hostname), { code: 'ENOTFOUND', hostname });
  };
  // The company's own name does not exist: still refused, but reported as unreachable.
  const gone = (await fetchRobotsPolicy(saved, undefined, false, missing(new URL(saved).hostname), deadline)) as RobotsPolicy;
  assert.equal(gone(saved + '/'), false);
  assert.equal(gone.missingHost, true);
  // Only the host a redirect leads to is missing: the site stays closed and is called blocked.
  const away = (await fetchRobotsPolicy(saved, undefined, false, missing('rules.example.org'), deadline)) as RobotsPolicy;
  assert.equal(away(saved + '/private'), false);
  assert.equal(away.missingHost, undefined);

  const guardedGone = await createGuardedCompanyFetch(saved, { robotsRequest: missing(new URL(saved).hostname) });
  assert.equal(guardedGone.refusal(saved + '/'), websiteIssues.unreachable);
  const guardedBusy = await createGuardedCompanyFetch(saved, { robotsRequest: async () => ({ status: 503, text: '' }) });
  assert.equal(guardedBusy.isAllowed(saved + '/'), false);
  assert.equal(guardedBusy.refusal(saved + '/'), websiteIssues.robots);

  // A first attempt that found no such name, then a busy server: busy, not unreachable.
  let tries = 0;
  const busy = (await fetchRobotsPolicy(saved, undefined, false, async () => {
    if (++tries === 1) await missing(new URL(saved).hostname)();
    return { status: 503, text: '' };
  }, deadline)) as RobotsPolicy;
  assert.equal(tries, 2);
  assert.equal(busy(saved + '/'), false);
  assert.equal(busy.missingHost, undefined);

  // The first attempt leaves the retry its share of the time, redirects and DNS included.
  const ends: number[] = [];
  await fetchRobotsPolicy(saved, undefined, false, async (_, opts) => {
    ends.push(opts!.deadline!);
    return { status: 503, text: '' };
  }, deadline);
  assert.ok(ends[0] < deadline - 1000, 'first attempt ends early: ' + (deadline - ends[0]));

  // Rules past the parser's limits are never lost: such a file refuses the whole site.
  const long = 'User-agent: *\n' + Array.from({ length: 5001 }, (_, i) => 'Disallow: /x' + i).join('\n') + '\nDisallow: /private';
  const huge = await fetchRobotsPolicy(saved, undefined, false, async () => ({ status: 200, text: long }), deadline);
  assert.equal(huge(saved + '/about'), false);
  const many = 'User-agent: *\n' + Array.from({ length: 600 }, (_, i) => 'Disallow: /x' + i).join('\n') + '\nDisallow: /private';
  const fine = await fetchRobotsPolicy(saved, undefined, false, async () => ({ status: 200, text: many }), deadline);
  assert.equal(fine(saved + '/private'), false);
  assert.equal(fine(saved + '/about'), true);

  // The limit counts only the group that applies, and a long rule is kept whole.
  const crowded = 'User-agent: InnovistaResearchAI\nAllow: /\n\nUser-agent: *\n' + Array.from({ length: 5001 }, (_, i) => 'Disallow: /x' + i).join('\n');
  const ours = await fetchRobotsPolicy(saved, undefined, false, async () => ({ status: 200, text: crowded }), deadline);
  assert.equal(ours(saved + '/about'), true);
  const longPath = '/' + 'a'.repeat(520);
  const precise = await fetchRobotsPolicy(saved, undefined, false, async () => ({
    status: 200, text: 'User-agent: *\nDisallow: ' + longPath + 'secret\nAllow: ' + longPath + 'open',
  }), deadline);
  assert.equal(precise(saved + longPath + 'secret'), false);
  assert.equal(precise(saved + longPath + 'open'), true);

  // Without a deadline of its own, even the first attempt gets more than the old five seconds in total.
  let given = 0;
  await fetchRobotsPolicy(saved, undefined, false, async (_, opts) => {
    given = opts!.deadline! - Date.now();
    return { status: 200, text: '' };
  });
  assert.ok(given > 5_000, 'first robots attempt alone outlasts the old five-second limit: ' + given);
});

function fixture(
  t: TestContext,
  read: typeof fetchWebsite = async () => page(moved + '/home'),
  fetchText?: (url: string) => Promise<string>,
  duringDna?: () => Promise<void>,
) {
  const rubric = {
    summary: 'Industrial filters',
    criteria: ['Builds filters'],
    exclusions: [],
    questions: [],
  };
  const f = nbaFixture(t, {
    fetchWebsite: read,
    fetchText,
    generate: async (_, system, input, options) => {
      if (options.op === 'dna') await duringDna?.();
      if (system.includes('extract company facts')) return { fields: [], notes: [] };
      if (!system.includes('Evaluate this lead')) return { answers: [] };
      const source =
        (input as { evidence: { id: string; kind: string }[] }).evidence.find(
          (e) => e.kind === 'website',
        )?.id ?? 'E1';
      return {
        decision: 'QUALIFIED',
        score: 100,
        confidence: 80,
        summary: text,
        criteria: [
          { criterion: rubric.criteria[0], outcome: 'MATCH', evidence: text, source_ids: [source] },
        ],
        exclusions: [],
        gaps: [],
        next_steps: [],
      };
    },
  });
  const { db, app } = f;
  db.prepare(
    "INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES(1,2,1,?,?,'Manager')",
  ).run(
    JSON.stringify({
      project: { name: 'First', description: '', website: '' },
      rubric,
      sources: [],
    }),
    now,
  );
  f.lead(1, 'NEW');
  db.prepare('UPDATE leads SET name=?,website=?,website_key=? WHERE project_id=1 AND id=1').run(
    name,
    saved,
    websiteKey(saved),
  );
  const current = () =>
    db
      .prepare(
        'SELECT website,website_key,revision,qualified_revision FROM leads WHERE project_id=1 AND id=1',
      )
      .get() as {
      website: string;
      website_key: string;
      revision: number;
      qualified_revision: number;
    };
  const collect = (fetch: typeof fetchWebsite = read) =>
    collectSources(db, 1, 1, { fetchWebsite: fetch });
  const choose = (choice: string, viewer = 1, revision = current().revision) =>
    request(app)
      .post(base + '/website-move')
      .set(headers(viewer))
      .send({ choice, revision, website: moved });
  const proposal = async () =>
    (
      await request(app)
        .get(base + '/research-profile')
        .set(headers(1))
        .expect(200)
    ).body.website_move;
  return { ...f, current, collect, choose, proposal };
}

test('DNA and direct qualification adopt the proved origin and cite the same page', async (t) => {
  for (const dna of [true, false]) {
    const { db, app, current, collect } = fixture(t);
    if (dna) {
      db.exec("UPDATE leads SET contact_status='FINDING' WHERE project_id=1 AND id=1");
      const task = () =>
        db
          .prepare('SELECT id FROM contact_find_tasks WHERE project_id=1 AND lead_id=1')
          .pluck()
          .get();
      const old = task();
      assert.equal((await collect()).website_pages, 1);
      assert.notEqual(task(), old);
    }
    const result = await request(app)
      .post(base + '/qualify')
      .set(headers(1))
      .send({});
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const lead = current();
    assert.equal(lead.website, moved);
    assert.equal(lead.website_key, websiteKey(moved));
    assert.equal(lead.revision, lead.qualified_revision);
    const evidence = db
      .prepare('SELECT evidence_json FROM qualification_runs WHERE project_id=1 AND lead_id=1')
      .pluck()
      .get() as string;
    assert.ok(JSON.parse(evidence).some((e: { url: string }) => e.url === moved + '/home'));
    assert.doesNotMatch(evidence, /The saved website redirected/);
    const history = db
      .prepare(
        "SELECT previous_value,origin,source_url,evidence FROM lead_field_history WHERE project_id=1 AND lead_id=1 AND field='website'",
      )
      .get();
    assert.ok(history);
    assert.equal(
      (history as { evidence: string }).evidence,
      'The saved website redirected here. The domain matches and the page names ' + name + '.',
    );
    assert.deepEqual(
      db
        .prepare(
          "SELECT value,source_url,evidence FROM lead_research_citations WHERE project_id=1 AND lead_id=1 AND field='website'",
        )
        .all(),
      [
        {
          value: moved,
          source_url: moved + '/home',
          evidence: '',
        },
      ],
    );
    assert.deepEqual(history, {
      ...history,
      previous_value: saved,
      origin: 'research',
      source_url: moved + '/home',
    });
  }
});

test('redirect explanations stay in history and out of website quotations', async (t) => {
  for (const manual of [false, true]) {
    const { app, collect, choose } = fixture(t);
    await collect(async () => page(moved, manual ? 'A different company' : text));
    if (manual) await choose('use').expect(200);
    const profile = (
      await request(app).get(base + '/research-profile').set(headers(1)).expect(200)
    ).body;
    assert.match(profile.history[0].evidence, /The saved website redirected/);
    const dna = (await request(app).get(base + '/dna').set(headers(1)).expect(200)).body;
    assert.doesNotMatch(JSON.stringify(dna.facts), /The saved website redirected/);
    if (!manual) assert.equal(profile.citations[0].evidence, '');
  }
});

test('typed site needs approval and Keep survives another crawl', async (t) => {
  const { db, collect, current, proposal, choose } = fixture(t);
  recordFieldChanges(db, {
    projectId: 1,
    leadId: 1,
    before: {},
    after: { website: saved },
    actor: 'Editor',
    origin: 'person',
  });
  const result = await collect();
  assert.equal(result.website_pages, 0);
  assert.match(result.websiteIssue!, /moved/i);
  assert.equal((await proposal()).website, moved);
  await choose('use', 3).expect(403);
  await choose('use', 1, current().revision + 1).expect(409);
  await choose('keep').expect(200);
  await collect();
  assert.equal(current().website, saved);
  assert.ok(!(await proposal()));
  await choose('use').expect(409);
});

test('duplicate is named and rechecked before a recorded edit', async (t) => {
  const { db, lead, collect, current, proposal, choose } = fixture(t);
  lead(2, 'NEW');
  db.prepare(
    "UPDATE leads SET name='Other record',website=?,website_key=? WHERE project_id=1 AND id=2",
  ).run(moved, websiteKey(moved));
  assert.equal((await collect()).website_pages, 0);
  assert.equal((await proposal()).duplicate, 'Other record');
  await choose('use').expect(409);
  db.exec("UPDATE leads SET website='',website_key='' WHERE project_id=1 AND id=2");
  await choose('use', 2).expect(200);
  assert.equal(current().website, moved);
  assert.equal(
    db
      .prepare(
        "SELECT origin FROM lead_field_history WHERE project_id=1 AND lead_id=1 AND field='website'",
      )
      .pluck()
      .get(),
    'person',
  );
});

test('manual research probes the landing only and remembers Keep', async (t) => {
  const calls: string[] = [];
  const policies: string[] = [];
  const { app, current, proposal, choose } = fixture(
    t,
    async (url) => {
      calls.push(url);
      return { ...page(moved, 'An unrelated business'), links: [moved + '/about'] };
    },
    async (url) => {
      policies.push(url);
      return '';
    },
  );
  const research = () =>
    request(app)
      .post(base + '/research')
      .set(headers(1))
      .send({})
      .expect(200);
  assert.deepEqual((await research()).body.pages, []);
  assert.equal((await proposal()).website, moved);
  await choose('keep').expect(200);
  assert.deepEqual((await research()).body.pages, []);
  assert.equal(current().website, saved);
  assert.ok(!(await proposal()));
  assert.deepEqual(calls, [saved, saved]);
  assert.deepEqual(policies, [moved + '/robots.txt', moved + '/robots.txt']);
});

test('manual research adopts a proved move and reads links only on the accepted host', async (t) => {
  const calls: string[] = [];
  const { app, current } = fixture(t, async (url) => {
    calls.push(url);
    if (url === saved) return { ...page(moved), links: [moved + '/about', saved + '/products'] };
    return page(url, text + ' More about our company.');
  });
  const result = await request(app)
    .post(base + '/research')
    .set(headers(1))
    .send({})
    .expect(200);
  assert.equal(current().website, moved);
  assert.equal(result.body.website, moved);
  assert.deepEqual(result.body.pages, [moved, moved + '/about']);
  assert.deepEqual(calls, [saved, moved + '/about']);
});

test('a review saved during the DNA landing read survives an automatic move attempt', async (t) => {
  const { db, app, collect, current, checkRun } = fixture(t);
  checkedCompany(db, 1, 1);
  checkRun(1, now);
  const before = current();
  const run_id = db
    .prepare('SELECT latest_run_id FROM leads WHERE project_id=1 AND id=1')
    .pluck()
    .get();
  const result = await collect(async () => {
    await request(app)
      .post(base + '/review')
      .set(headers(1))
      .send({ run_id, decision: 'QUALIFIED', notes: 'The factory matches our published criteria.' })
      .expect(200);
    return page(moved);
  });
  assert.equal(
    db.prepare('SELECT reviewed FROM leads WHERE project_id=1 AND id=1').pluck().get(),
    1,
  );
  assert.deepEqual(current(), before);
  assert.equal(result.website_pages, 0);
  assert.match(result.websiteIssue!, /changed/);
});

test('only the latest landing supplies cached pages, with www treated as the same host', async (t) => {
  const { db, collect } = fixture(t);
  const uk = 'https://uk.fablequill.co.uk/';
  const us = 'https://us.fablequill.co.uk/';
  const www = 'https://www.fablequill.co.uk/';
  const cached = () =>
    loadFreshStoredPages(saved, { db, projectId: 1, leadId: 1, companySite: true })
      .map(({ page }) => page.url);
  const crawl = (home: string, path: string) =>
    collect(async (url) =>
      url === home + path
        ? page(url, text + ' More on ' + path)
        : { ...page(home, text + home), links: [home + path] },
    );
  await crawl(uk, 'about');
  assert.deepEqual(cached(), [uk, uk + 'about']);
  await crawl(us, 'products');
  assert.deepEqual(cached(), [us, us + 'products']);
  await crawl(www, 'services');
  assert.deepEqual(cached(), [www, www + 'services']);
  await crawl(uk, 'contact');
  assert.deepEqual(cached(), [uk, uk + 'contact']);
});

test('DNA rechecks website eligibility after generation and allows unrelated edits', async (t) => {
  const landing = 'https://uk.fablequill.co.uk/';
  const other = 'https://replacement.example';
  for (const edits of [[saved], [other], [other, saved]]) {
    const { app, current, db } = fixture(
      t,
      async () => page(landing),
      undefined,
      async () => {
        for (const website of edits)
          await request(app)
            .put(base)
            .set(headers(1))
            .send({ revision: current().revision, name, website, city: 'Leeds' })
            .expect(200);
      },
    );
    const result = await request(app).post(base + '/dna').set(headers(1)).send({});
    assert.equal(current().website, edits.at(-1));
    assert.equal(result.status, edits.includes(other) ? 409 : 200);
    if (!edits.includes(other)) assert.equal(result.body.run.evidence_counts.website, 1);
    else {
      assert.match(result.body.error, /Website evidence changed/);
      assert.equal(
        db.prepare('SELECT 1 FROM dna_runs WHERE project_id=1 AND lead_id=1').get(),
        undefined,
      );
    }
  }
});

test('editing the website ends cached landing reuse, even if it is edited back', async (t) => {
  const { db, collect } = fixture(t);
  const landing = 'https://uk.fablequill.co.uk/';
  await collect(async () => page(landing));
  const cached = (url: string) =>
    loadFreshStoredPages(url, { db, projectId: 1, leadId: 1, companySite: true });
  assert.equal(cached(saved)[0].page.url, landing);
  const change = (url: string) =>
    db
      .prepare(
        'UPDATE leads SET website=?, website_key=?, revision=revision+1 WHERE project_id=1 AND id=1',
      )
      .run(url, websiteKey(url));
  const other = 'https://us.fablequill.co.uk';
  change(other);
  assert.deepEqual(cached(other), []);
  change(saved);
  assert.deepEqual(cached(saved), []);
});

test('a second review with an identical status and timestamp also stops a move', async (t) => {
  const { db, collect, checkRun, current } = fixture(t);
  checkRun(1, now);
  const review = () =>
    db
      .prepare(
        "INSERT INTO reviews(run_id,decision,notes,created_by,created_at) SELECT latest_run_id,'QUALIFIED','Confirmed against the rules','Manager',? FROM leads WHERE project_id=1 AND id=1",
      )
      .run(now);
  review();
  db.prepare(
    "UPDATE leads SET reviewed=1,status='QUALIFIED',updated_at=? WHERE project_id=1 AND id=1",
  ).run(now);
  const result = await collect(async () => {
    review();
    return page(moved);
  });
  assert.equal(current().website, saved);
  assert.equal(result.website_pages, 0);
  assert.match(result.websiteIssue!, /changed/);
});

test('discovery follows rule links on the cached landing under its own robots policy', async (t) => {
  const { db, collect } = fixture(t);
  const landing = 'https://en.fablequill.co.uk/';
  await collect(async () => ({
    ...page(landing),
    html: text + '<a href="/filters">Industrial filters</a><a href="/blocked">Filters</a>',
  }));
  const policies: string[] = [];
  const calls: string[] = [];
  await collectSources(db, 1, 1, {
    terms: ruleTerms(['Industrial filters']),
    fetchText: async (url) => {
      policies.push(url);
      return url.startsWith(landing) ? 'User-agent: *\nDisallow: /blocked' : '';
    },
    fetchWebsite: async (url) => {
      calls.push(url);
      return page(url, text + ' Filter catalogue');
    },
  });
  assert.deepEqual(calls, [landing + 'filters']);
  assert.ok(policies.includes(landing + 'robots.txt'));
});

test('ordinary research and qualification skip saved-host robots and keep long pages with coming soon', async (t) => {
  for (const action of ['research', 'qualify']) {
    const policies: string[] = [];
    const { app, collect, db } = fixture(
      t,
      async () => page(saved + '/', text.repeat(25) + ' Coming soon'),
      async (url) => {
        policies.push(url);
        throw Error('robots unavailable');
      },
    );
    const response = await request(app)
      .post(base + '/' + action)
      .set(headers(1))
      .send({})
      .expect(200);
    assert.deepEqual(policies, []);
    if (action === 'research') assert.deepEqual(response.body.pages, [saved + '/']);
    else
      assert.match(
        String(
          db
            .prepare(
              'SELECT evidence_json FROM qualification_runs WHERE project_id=1 AND lead_id=1',
            )
            .pluck()
            .get(),
        ),
        /Coming soon/,
      );
    assert.equal((await collect()).website_pages, 1);
  }
});

test('a new host still needs robots permission during qualification and manual research', async (t) => {
  for (const action of ['research', 'qualify']) {
    const policies: string[] = [];
    const { app, current } = fixture(
      t,
      async () => page(moved),
      async (url) => {
        policies.push(url);
        return 'User-agent: *\nDisallow: /';
      },
    );
    await request(app)
      .post(base + '/' + action)
      .set(headers(1))
      .send({})
      .expect(200);
    assert.deepEqual(policies, [moved + '/robots.txt']);
    assert.equal(current().website, saved);
  }
});

test('a concurrent edit discards the entire reading', async (t) => {
  const { db, collect, current, proposal } = fixture(t);
  const result = await collect(async () => {
    db.exec(
      "UPDATE leads SET website='https://edited.example',website_key='edited.example',revision=revision+1 WHERE project_id=1 AND id=1",
    );
    return page(moved);
  });
  assert.equal(result.website_pages, 0);
  assert.equal(current().website, 'https://edited.example');
  assert.ok(!(await proposal()));
});

test('robots on the destination is enforced before opening it', async (t) => {
  const { db, current } = fixture(t);
  let opened = false;
  const result = await collectSources(db, 1, 1, {
    fetchText: async (url) => (url.startsWith(moved) ? 'User-agent: *\nDisallow: /' : ''),
    fetchWebsite: async (_, opts) => {
      if (!(await opts!.allowUrl!(new URL(moved)))) throw Error('blocked');
      opened = true;
      return page(moved);
    },
  });
  assert.equal(opened, false);
  assert.match(result.websiteIssue!, /robots/);
  assert.equal(current().website, saved);
});

test('the combined check reuses an accepted sibling or moved homepage without another request', async (t) => {
  for (const url of [moved + '/home', 'https://en.fablequill.co.uk/home']) {
    let reads = 0;
    const { app, current, db } = fixture(t, async () => {
      reads++;
      return page(url);
    });
    const res = await request(app)
      .post(base + '/check')
      .set(headers(1))
      .send({});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(reads, 1);
    assert.equal(current().website, url.startsWith(moved) ? moved : saved);
    assert.equal(res.body.dna.run.evidence_counts.website, 1);
    const evidence = db
      .prepare('SELECT evidence_json FROM qualification_runs WHERE project_id=1 AND lead_id=1')
      .pluck()
      .get() as string;
    assert.ok(JSON.parse(evidence).some((e: { url: string }) => e.url === url));
  }
});

test('unproved redirect is only probed, and the DNA explanation survives a reload', async (t) => {
  const calls: string[] = [];
  const target = 'https://other.example';
  const { app, current, proposal } = fixture(t, async (url) => {
    calls.push(url);
    return { ...page(target), links: [target + '/about'] };
  });
  const dna = await request(app)
    .post(base + '/dna')
    .set(headers(1))
    .send({})
    .expect(200);
  assert.equal(dna.body.collected.website_pages, 0);
  const reloaded = await request(app)
    .get(base + '/dna')
    .set(headers(1))
    .expect(200);
  assert.match(reloaded.body.run.website_issue, /moved.*Company details/);
  assert.equal((await proposal()).website, target);
  const dnaView = renderToStaticMarkup(
    createElement(CompanyDnaView, {
      data: reloaded.body,
      website: saved,
      canRun: true,
    }),
  );
  assert.ok(dnaView.includes(reloaded.body.run.website_issue));
  const lead = (await request(app).get(base).set(headers(1)).expect(200)).body;
  const profile = (
    await request(app)
      .get(base + '/research-profile')
      .set(headers(1))
      .expect(200)
  ).body;
  // Only markup is rendered here. The app normally loads these styles through Vite.
  const styles = registerHooks({
    load(url, context, nextLoad) {
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      return nextLoad(url, context);
    },
  });
  t.after(() => styles.deregister());
  const { CompanyDetailsCard } = await import('../src/CompanyOverview');
  const details = (isSales: boolean) =>
    renderToStaticMarkup(
      createElement(CompanyDetailsCard, {
        lead,
        profile,
        base,
        isSales,
        readOnly: false,
        onOpenQualification() {},
        research: {
          missing: [],
          outcome: null,
          busy: false,
          running: false,
          ready: true,
          onRun() {},
          onQualify() {},
        },
      }),
    );
  const shown = details(false);
  assert.match(shown, /The website moved to .*other\.example.*Use it\?/);
  assert.match(shown, />Use it<\/button>/);
  assert.match(shown, /Keep the current one/);
  assert.doesNotMatch(details(true), /Keep the current one/);
  await request(app)
    .post(base + '/qualify')
    .set(headers(1))
    .send({})
    .expect(200);
  assert.equal(current().website, saved);
  assert.deepEqual(
    calls.map((u) => new URL(u).origin),
    [saved, saved],
  );
});

test('an accepted move retires old site data and keeps the new pages', async (t) => {
  const { db, collect } = fixture(t);
  await collect(async () => page(saved + '/'));
  db.prepare(
    'INSERT INTO company_brands(project_id,lead_id,website_key,page_url,checked_at) VALUES(1,1,?,?,?)',
  ).run(websiteKey(saved), saved, now);
  db.prepare(
    "INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at) VALUES(1,1,'team@fablequill.co.uk',?,?)",
  ).run(saved, now);
  await collect();
  assert.equal(
    db.prepare('SELECT 1 FROM company_brands WHERE project_id=1 AND lead_id=1').get(),
    undefined,
  );
  assert.equal(
    db.prepare('SELECT 1 FROM lead_website_emails WHERE project_id=1 AND lead_id=1').get(),
    undefined,
  );
  assert.deepEqual(
    db
      .prepare(
        "SELECT url FROM dna_sources WHERE project_id=1 AND lead_id=1 AND kind='website' AND superseded_at IS NULL",
      )
      .pluck()
      .all(),
    [moved + '/home'],
  );
  assert.ok(
    db
      .prepare("SELECT 1 FROM audit_events WHERE project_id=1 AND action='lead.research_applied'")
      .get(),
  );
});

test('DNA distinguishes parked, unreachable and short pages', async (t) => {
  const { collect } = fixture(t);
  assert.match(
    (await collect(async () => page(saved, 'Domain for sale'))).websiteIssue!,
    /parked/i,
  );
  assert.match(
    (
      await collect(async () => {
        throw Error('connection refused');
      })
    ).websiteIssue!,
    /could not be reached/i,
  );
  assert.match(
    (
      await collect(async (_, opts) => {
        opts?.onShortPage?.('Hi');
        throw Error('short');
      })
    ).websiteIssue!,
    /too little/i,
  );
});

test('a saved website that is later sold or hacked keeps none of its old pages as current', async (t) => {
  const { db, collect } = fixture(t);
  const current = () =>
    db
      .prepare("SELECT url FROM dna_sources WHERE kind='website' AND superseded_at IS NULL ORDER BY url")
      .pluck()
      .all();
  const about = saved + '/about';
  const site = async (url: string) =>
    url === about ? page(about, text + ' About us.') : { ...page(saved + '/'), links: [about] };
  await collect(site);
  assert.deepEqual(current(), [saved + '/', about]);
  // One hacked page is left out. The honest ones stay.
  await collect(async (url) => (url === about ? page(about, 'Online casino. Free spins.') : site(url)));
  assert.deepEqual(current(), [saved + '/', about]);
  assert.doesNotMatch(
    JSON.stringify(db.prepare('SELECT text FROM dna_sources').pluck().all()),
    /casino/,
  );
  const result = await collect(async () => page(saved + '/', 'This domain is for sale. ' + text));
  assert.equal(result.website_pages, 0);
  assert.match(result.websiteIssue!, /parked, for sale/);
  assert.deepEqual(current(), []);
});
