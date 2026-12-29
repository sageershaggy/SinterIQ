import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import {
  activeCompany,
  AuditWebsiteFailure,
  collectAudit,
  type Transport,
} from '../server/audit-company';
import { fetchWebsite, ShortWebsiteError, WebsiteHttpError } from '../server/network';
import { BrowserBusy, browserSlots } from '../server/page-reader';
import { createGuardedCompanyFetch } from '../server/dna-sources';
import { HttpError } from '../server/validation';
import { websiteIssues } from '../server/website-moves';
import { fixture, original } from './unavailable-fixture';

const website = 'https://workshop-pumps.de';
const url = website + '/';
const page = {
  finalUrl: url,
  status: 200,
  contentType: 'text/html',
  title: 'Home',
  html: '<p>' + original + '</p>',
};
const coded = (code: string) => Object.assign(Error('failed'), { code });
const blocked = 'The website blocks automated reading. Check it in a browser.';

async function setup(t: TestContext) {
  const f = fixture(t);
  const company = activeCompany(f.db, 1, await f.lead({ website }))!;
  process.env.IMT_PAGE_READER_URL = 'http://imt-page-reader:8793';
  process.env.IMT_PAGE_READER_TOKEN = 't'.repeat(32);
  t.after(() => {
    delete process.env.IMT_PAGE_READER_URL;
    delete process.env.IMT_PAGE_READER_TOKEN;
  });
  const requests: { target: string; init: RequestInit }[] = [];
  const fake = { reply: () => Response.json(page) };
  t.mock.method(globalThis, 'fetch', async (target: URL, init: RequestInit) => {
    requests.push({ target: String(target), init });
    return fake.reply();
  });
  const run = (error: Error, transport: Transport = {}) =>
    collectAudit(f.db, company, {
      fetchText: async () => '',
      fetchWebsite: async () => {
        throw error;
      },
      ...transport,
    });
  return { run, requests, fake, db: f.db };
}

test('only eligible homepage errors retry and only TLS failures relax certificates', async (t) => {
  const { run, requests } = await setup(t);
  for (const [error, tls] of [
    [new WebsiteHttpError(403), false],
    [new ShortWebsiteError(), false],
    [coded('HPE_INVALID_HEADER_TOKEN'), false],
    [coded('ECONNRESET'), false],
    [coded('EPROTO'), true],
    [coded('ERR_TLS_CERT_ALTNAME_INVALID'), true],
    [coded('CERT_HAS_EXPIRED'), true],
  ] as const) {
    const result = await run(error);
    assert.ok(result.data);
    assert.equal(requests.length, 1);
    const { target, init } = requests.pop()!;
    assert.equal(target, 'http://imt-page-reader:8793/read');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + 't'.repeat(32));
    const body = JSON.parse(String(init.body));
    assert.deepEqual(body, {
      url,
      maxBytes: 2097152,
      timeoutMs: body.timeoutMs,
      ignoreCertificate: tls,
      robots: '',
      requestLimit: 128,
    });
    assert.ok(body.timeoutMs > 0 && body.timeoutMs <= 30_000);
  }
});

test('robots refusals and robots transport errors, including on redirects, never start a browser', async (t) => {
  const { run, requests } = await setup(t);
  await assert.rejects(
    run(new WebsiteHttpError(403), {
      fetchText: async () => 'User-agent: *\nDisallow: /',
    }),
    /robots\.txt/,
  );
  await assert.rejects(
    run(new WebsiteHttpError(403), {
      fetchText: undefined,
      robotsRequest: async () => ({ status: 403, text: '' }),
    }),
    /blocks automated reading/,
  );
  await assert.rejects(
    run(new WebsiteHttpError(403), {
      fetchText: async (address) => {
        if (!address.startsWith(url)) throw coded('EPROTO');
        return '';
      },
      fetchWebsite: async (_, options) => {
        await options!.allowUrl!(new URL('https://other.example.org/'));
        throw Error('unexpected');
      },
    }),
    /secure connection/,
  );
  assert.equal(requests.length, 0);
});

test('dead, private, malformed, oversize, unsupported and temporarily unavailable sites do not retry in a browser', async (t) => {
  const { run, requests } = await setup(t);
  t.mock.method(console, 'warn', () => {});
  assert.match((await run(coded('ENOTFOUND'))).reason!, /does not exist/);
  for (const cause of [
    coded('ERR_INVALID_URL'),
    new HttpError(400, 'The website resolves to a private or reserved network.'),
    new HttpError(413, 'too large'),
    new HttpError(422, 'This URL does not serve a readable web page.'),
    new WebsiteHttpError(415),
    new WebsiteHttpError(503),
    new WebsiteHttpError(429),
  ])
    await assert.rejects(run(cause));
  assert.equal(requests.length, 0);
});

test('browser failures preserve the plain reason and retry decision', async (t) => {
  const { run, requests, fake } = await setup(t);
  t.mock.method(console, 'warn', () => {});
  for (const reply of [
    () => Response.json({ ...page, status: 404 }),
    () => Response.json({ ...page, finalUrl: 'http://127.0.0.1/' }),
    () => Response.json({ ...page, html: '<p>empty</p>' }),
    () => {
      throw Error('offline');
    },
  ]) {
    fake.reply = reply;
    await assert.rejects(run(new WebsiteHttpError(403)), { message: blocked, retry: false });
  }
  await assert.rejects(
    run(coded('ECONNRESET')),
    (error) => error instanceof AuditWebsiteFailure && error.retry && /reset/.test(error.message),
  );
  assert.equal(requests.length, 5);
});

test('a busy browser sends the company back to the queue without a failure', async (t) => {
  const { run, fake } = await setup(t);
  t.mock.method(console, 'warn', () => {});
  fake.reply = () => Response.json({ error: 'busy' }, { status: 503 });
  await assert.rejects(run(new WebsiteHttpError(403)), (error) => error instanceof BrowserBusy);
  const { size, waitMs } = browserSlots;
  t.after(() => Object.assign(browserSlots, { size, waitMs }));
  Object.assign(browserSlots, { size: 0, waitMs: 5 });
  fake.reply = () => Response.json(page);
  await assert.rejects(run(new WebsiteHttpError(403)), (error) => error instanceof BrowserBusy);
});

test('a browser redirect must pass robots and the existing landing decision', async (t) => {
  const { run, requests, fake } = await setup(t);
  fake.reply = () => Response.json({ ...page, status: 302, requests: 1, finalUrl: url + 'closed' });
  await assert.rejects(
    run(new WebsiteHttpError(403), {
      fetchText: async () => 'User-agent: *\nDisallow: /closed',
    }),
    { message: blocked },
  );
  assert.equal(requests.length, 1);
  const moved = 'https://different-tools.de/';
  fake.reply = () => Response.json({ ...page, finalUrl: moved });
  const result = await run(new WebsiteHttpError(403));
  assert.equal(result.reason, websiteIssues.ask);
  assert.equal(result.move, moved);
  assert.equal(result.data, undefined);
});

test('missing configuration leaves a blocked site unchanged', async (t) => {
  const { run, requests } = await setup(t);
  delete process.env.IMT_PAGE_READER_TOKEN;
  await assert.rejects(run(new WebsiteHttpError(403)), { message: blocked });
  delete process.env.IMT_PAGE_READER_URL;
  await assert.rejects(run(new WebsiteHttpError(403)), { message: blocked });
  assert.equal(requests.length, 0);
});

function fakeNetwork(
  t: TestContext,
  respond: (target: URL) => { status: number; location?: string; body?: string },
) {
  const connections: string[] = [];
  t.mock.method(dns, 'lookup', async (host: string) => [
    host.includes(':')
      ? { address: host, family: 6 }
      : { address: host === 'platform.example.org' ? '168.63.129.16' : '8.8.8.8', family: 4 },
  ]);
  for (const transport of [http, https]) {
    t.mock.method(
      transport,
      'request',
      (target: URL, _options: object, receive: (r: Readable) => void) =>
        Object.assign(new EventEmitter(), {
          end() {
            connections.push(target.href);
            const { status, location, body } = respond(target);
            receive(
              Object.assign(Readable.from([Buffer.from(body ?? '')]), {
                statusCode: status,
                headers: { 'content-type': 'text/html', location },
              }),
            );
          },
        }),
    );
  }
  return connections;
}

test('ordinary robots and page reads still accept public mapped IPv4 without the reader', async (t) => {
  assert.equal(process.env.IMT_PAGE_READER_URL, undefined);
  assert.equal(process.env.IMT_PAGE_READER_TOKEN, undefined);
  const site = 'http://[::ffff:808:808]/';
  const connections = fakeNetwork(t, (target) => ({
    status: 200,
    body: target.pathname === '/' ? page.html : 'User-agent: *\nAllow: /',
  }));
  const guarded = await createGuardedCompanyFetch(site);
  assert.equal((await guarded.fetchPage(site)).url, site);
  assert.deepEqual(connections, [site + 'robots.txt', site]);
  for (const host of ['[::ffff:168.63.129.16]', '[::ffff:127.0.0.1]'])
    await assert.rejects(createGuardedCompanyFetch('http://' + host + '/'), { status: 400 });
  assert.equal(connections.length, 2);
});

test('browser redirects and robots redirects cannot open a platform address through DNS', async (t) => {
  const { run, requests, fake } = await setup(t);
  const platform = 'http://platform.example.org/';
  const relay = 'http://relay.example.org/';
  const connections = fakeNetwork(t, (target) =>
    target.origin === website
      ? { status: target.pathname === '/' ? 403 : 404 }
      : { status: 302, location: platform + 'robots.txt' },
  );
  for (const destination of [platform, relay]) {
    fake.reply = () => Response.json({ status: 302, finalUrl: destination, requests: 1 });
    await assert.rejects(
      run(new WebsiteHttpError(403), {
        fetchText: undefined,
        fetchWebsite,
      }),
      { message: blocked, retry: false },
    );
  }
  assert.equal(requests.length, 2);
  assert.deepEqual(connections, [
    url + 'robots.txt',
    url,
    url + 'robots.txt',
    url,
    relay + 'robots.txt',
  ]);
});

test('TLS exceptions, robots rules and remaining requests follow the actual navigation hops', async (t) => {
  const { run, requests, fake } = await setup(t);
  const failing = 'https://www.workshop-pumps.de/';
  const landing = url + 'home';
  const locations = [failing, landing];
  fake.reply = () => {
    const location = locations.shift();
    if (location) return Response.json({ status: 302, finalUrl: location, requests: 3 });
    const href = JSON.parse(String(requests.at(-1)!.init.body)).url;
    return Response.json({
      ...page,
      finalUrl: href,
      html: page.html + '<a href="/services">Services</a>',
    });
  };
  const rules = 'User-agent: *\nDisallow: /catalog-data/';
  const result = await run(coded('CERT_HAS_EXPIRED'), {
    fetchText: async (target) => (target.startsWith(failing) ? rules : ''),
    fetchWebsite: async (_, options) => {
      await options!.allowUrl!(new URL(failing));
      throw coded('CERT_HAS_EXPIRED');
    },
  });
  assert.ok(result.data);
  assert.deepEqual(
    requests.map(({ init }) => {
      const body = JSON.parse(String(init.body));
      return [body.url, body.ignoreCertificate, body.robots, body.requestLimit];
    }),
    [
      [url, false, '', 128],
      [failing, true, rules, 125],
      [landing, false, '', 122],
      [url + 'services', false, '', 128],
    ],
  );
});

test('a short plain homepage spends the same linked-page allowance as the browser retry', async (t) => {
  const { run, requests, fake, db } = await setup(t);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('dna_page_limit','2')").run();
  const connections = fakeNetwork(t, (target) =>
    target.href === url ? { status: 200, body: '<div>Loading</div>' } : { status: 404 },
  );
  fake.reply = () =>
    Response.json({
      ...page,
      html: page.html + '<a href="/contact">Contact</a><a href="/services">Services</a>',
    });
  const result = await run(new Error(), { fetchWebsite });
  assert.ok(result.data);
  assert.deepEqual(connections, [url, url + 'contact']);
  assert.deepEqual(
    requests.map(({ init }) => JSON.parse(String(init.body)).url),
    [url],
  );
});

test('a title alone preserves the original failure unless a linked page supplies proof', async (t) => {
  const { run, requests, fake } = await setup(t);
  const empty =
    '<html><head><title>Workshop services and support for industrial customers around the world including maintenance and repairs</title></head><body></body></html>';
  fake.reply = () => Response.json({ ...page, html: empty });
  await assert.rejects(run(new WebsiteHttpError(403)), { message: blocked, retry: false });
  fake.reply = () =>
    Response.json(
      requests.length === 2
        ? { ...page, html: empty.replace('<body>', '<body><a href="/services"></a>') }
        : { ...page, finalUrl: url + 'services' },
    );
  const result = await run(new WebsiteHttpError(403));
  assert.deepEqual(
    result.data?.fresh.map((p) => p.url),
    [url + 'services'],
  );
});

test('lease cancellation during a browser retry takes precedence over the original failure', async (t) => {
  const { run, fake } = await setup(t);
  let active = true;
  fake.reply = () => {
    active = false;
    return Response.json({ error: 'timeout' }, { status: 504 });
  };
  await assert.rejects(
    run(new WebsiteHttpError(403), { active: () => active }),
    /Audit lease ended/,
  );
});

test('recovered plain text preserves literal markup without an HTML snapshot', async (t) => {
  const { run, fake } = await setup(t);
  const text = original + ' <parts> & <tools>';
  fake.reply = () =>
    Response.json({ finalUrl: url, status: 200, contentType: 'text/plain', text, title: '' });
  const { data } = await run(new WebsiteHttpError(403));
  const source = data!.fresh[0].source;
  assert.equal(source.contentType, 'text/plain');
  assert.equal(source.text, text);
  assert.equal(source.htmlGz, null);
  assert.match(source.title, /read in a browser/);
});
