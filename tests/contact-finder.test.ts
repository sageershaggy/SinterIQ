import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { createApp } from '../server/app';
import { websiteKey } from '../server/database';
import { installLeadLibrarySchema } from '../server/lead-library-schema';
import { installFieldHistorySchema } from '../server/field-history-schema';
import { saveSitePeople } from '../server/site-people';
import { defaultRecipients } from '../shared/contact-rank';
import type { LeadContact } from '../shared/research';
import { siteLinks, websiteText } from '../server/network';
import { assertExportCoverage, exportedTables } from '../server/workspace-export';
import type { Lead } from '../shared/types';
import { CompanyContactPanel } from '../src/CompanyContact';

const hour = 3600000;
const root = '/api/projects/1/leads';
const settings = '/api/lead-library/settings';
const host = 'acmewidgets.co.uk';
const home =
  '<a href="/products">Products</a><a href="/contact">Contact</a><a href="/team">Team</a>';
const contact =
  '<a href="mailto:office@acmewidgets.co.uk">Email</a><a href="tel:+442079460123">Call</a><a href="https://linkedin.com/company/acme-widgets">LinkedIn</a>';
const team =
  '<h3>Claire Bennett</h3><p>Managing Director</p><a href="mailto:claire.bennett@acmewidgets.co.uk">Write to Claire</a>';

async function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'imt-finder-'));
  let now = Date.now();
  let generated = 0;
  const requests: string[] = [];
  const pages = new Map<string, string>([
    ['/', home],
    ['/contact', contact],
    ['/team', team],
  ]);
  const stub = {
    before: async (_url: URL) => {},
    robots: (_url: URL) => '',
  };
  const { app, db, contactFinder } = createApp({
    dataDir,
    runJobs: false,
    clock: () => now,
    generate: async () => {
      generated++;
      throw new Error('Unexpected provider call');
    },
    fetchText: async (url) => stub.robots(new URL(url)),
    fetchWebsite: async (url, opts) => {
      requests.push(url);
      assert.equal(opts?.includeHtml, true);
      const parsed = new URL(url);
      await stub.before(parsed);
      const html = pages.get(parsed.pathname) ?? '<p>' + parsed.pathname + '</p>';
      return {
        url,
        html,
        content: websiteText(html),
        links: siteLinks(html, url),
        truncated: false,
      };
    },
  });
  t.after(() => {
    if (db.open) db.close();
    rmSync(dataDir, { force: true, recursive: true });
    assert.equal(generated, 0);
  });
  const admin = request.agent(app);
  const headers = { 'X-Requested-With': 'Innovista' };
  const setup = await admin
    .post('/api/auth/setup')
    .set(headers)
    .send({ username: 'manager', name: 'Manager', password: 'Disposable-contact-admin-2026!' })
    .expect(201);
  const auth = { ...headers, 'X-CSRF-Token': setup.body.csrf_token };
  const stamp = new Date(now).toISOString();
  for (const name of ['Local', 'Other', 'Third'])
    db.prepare('INSERT INTO projects(name,created_at,updated_at) VALUES(?,?,?)').run(
      name,
      stamp,
      stamp,
    );
  function add(domain = host, project = 1) {
    const website = 'https://' + domain + '/';
    return Number(
      db
        .prepare(
          `INSERT INTO leads(project_id,name,name_key,website,website_key,contact_status,created_at,updated_at)
      VALUES(?,'Acme','acme',?,?,'FINDING',?,?)`,
        )
        .run(project, website, websiteKey(website), stamp, stamp).lastInsertRowid,
    );
  }
  const task = (id: number, project = 1) =>
    db
      .prepare(
        'SELECT * FROM contact_find_tasks WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
      )
      .get(project, id) as {
      status: string;
      reason: string;
      pages_read: number;
      attempts: number;
      found_json: string;
    };
  const lead = (id: number, project = 1) =>
    db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(project, id) as Lead;
  return {
    db,
    admin,
    auth,
    add,
    task,
    lead,
    stamp,
    stub,
    pages,
    requests,
    tick: contactFinder.tick,
    advance: (ms: number) => (now += ms),
  };
}

test('a template cannot fill the company email during contact finding', async (t) => {
  const f = await fixture(t);
  f.pages.set('/', '<p>Our workshop</p><template><a href="mailto:info@' + host + '">Write</a></template>');
  const id = f.add();
  await f.tick();
  assert.equal(f.lead(id).company_email, '');
});

test('queued and recovered website reads fill both contacts, retain safe paths and respect the stage gate', async (t) => {
  const f = await fixture(t);
  const id = f.add(),
    url = root + '/' + id;
  assert.equal(f.task(id).status, 'QUEUED');
  f.db.prepare('DELETE FROM contact_find_tasks WHERE project_id=1 AND lead_id=?').run(id);
  installLeadLibrarySchema(f.db);
  installLeadLibrarySchema(f.db);
  assert.equal(f.task(id).attempts, 0);
  assert.equal((await f.admin.get(root + '?contact_email=find_contact').expect(200)).body.total, 1);
  assert.equal((await f.admin.get(root + '?status=REVIEW_QUEUE').expect(200)).body.total, 0);
  await f.tick();
  assert.equal(f.task(id).status, 'FOUND');
  assert.deepEqual(
    f.requests.map((url) => new URL(url).pathname),
    ['/', '/contact', '/team'],
  );
  assert.equal(f.task(id).pages_read, 3);
  assert.deepEqual(JSON.parse(f.task(id).found_json).company_phone, {
    value: '+442079460123',
    page: '/contact',
  });
  const lead = f.lead(id);
  assert.equal(lead.contact_status, '');
  assert.equal(lead.company_email, 'office@' + host);
  assert.equal(lead.company_phone, '+442079460123');
  assert.equal(lead.company_linkedin, 'https://www.linkedin.com/company/acme-widgets');
  assert.equal(lead.contact_name, 'Claire Bennett');
  assert.equal(lead.contact_role, 'Managing Director');
  assert.equal(lead.contact_email, 'claire.bennett@' + host);
  const detail = (await f.admin.get(url).expect(200)).body;
  // This is a Manager, who sees them before the check too.
  assert.equal(detail.contact_locked, false);
  assert.equal(detail.contact_email, lead.contact_email);
  assert.equal((await f.admin.get(root + '?contact_email=find_contact')).body.total, 0);
  assert.equal((await f.admin.get(root + '?contact_email=any_channel')).body.total, 1);
  const { history } = (await f.admin.get(url + '/research-profile').expect(200)).body;
  assert.equal(history.length, 6);
  for (const row of history) {
    assert.equal(row.origin, 'website');
    assert.equal(row.source_url, row.field.startsWith('company_') ? '/contact' : '/team');
    assert.equal(row.previous_value + row.new_value + row.evidence, '');
  }
  const panel = renderToStaticMarkup(createElement(CompanyContactPanel, { lead: { ...detail, contact_locked: true }, history }));
  assert.match(panel, /Contact found on the website: \/contact/);
  assert.doesNotMatch(panel, /@|442079460123/);
  const events = f.db.prepare("SELECT detail FROM audit_events WHERE action='contact.find'").all();
  assert.doesNotMatch(JSON.stringify(events), /@|442079460123|Claire/);
  assertExportCoverage(f.db);
  for (const key of ['contact_find_tasks', 'contact_find_sites'])
    assert.ok(!Object.hasOwn(exportedTables, key));
  await f.admin
    .delete(url + '/contact')
    .set(f.auth)
    .expect(200);
  assert.equal(f.task(id), undefined);
  assert.equal(f.lead(id).contact_email, '');
});

test('saving a usable channel returns the lead to Check and cancels pending reads', async (t) => {
  const f = await fixture(t);
  const queue = async () =>
    (await f.admin.get(root + '?status=REVIEW_QUEUE').expect(200)).body.total;
  for (const [index, channel] of [
    { contact_email: 'pat@widgets.org' },
    { contact_phone: '+442079460123' },
    { company_email: 'office@widgets.org' },
    { company_phone: '+442079460124' },
  ].entries()) {
    const id = f.add('widgets' + index + '.org');
    const edit = (changes: object) =>
      f.admin
        .put(root + '/' + id)
        .set(f.auth)
        .send({
          name: 'Widgets ' + index,
          website: f.lead(id).website,
          revision: f.lead(id).revision,
          ...changes,
        })
        .expect(200);
    await edit({ contact_phone: '12345', address: 'Office' });
    assert.equal(f.lead(id).contact_status, 'FINDING');
    assert.equal(f.task(id).status, 'QUEUED');
    if (index % 2) {
      f.pages.set('/', '<p>No details</p>');
      await f.tick();
      assert.equal(f.lead(id).contact_status, 'NEEDS_AI');
    }
    assert.equal(await queue(), index);
    await edit(channel);
    assert.equal(f.lead(id).contact_status, '');
    assert.equal(f.task(id)?.status, index % 2 ? 'NEEDS_AI' : undefined);
    assert.equal(await queue(), index + 1);
  }
});

test('updating a duplicate from an import resolves the pending search', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  await f.admin
    .post(root + '/import/rows')
    .set(f.auth)
    .send({
      list_name: 'Fair',
      on_duplicate: 'update',
      leads: [{ name: 'Acme', website: f.lead(id).website, company_email: 'office@' + host }],
    })
    .expect(200);
  assert.equal(f.lead(id).company_email, 'office@' + host);
  assert.equal(f.lead(id).contact_status, '');
  assert.equal(f.task(id), undefined);
});

test('a form save during a site read discards the outstanding result', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  f.stub.before = async (url) => {
    if (url.pathname !== '/') return;
    const lead = f.lead(id);
    await f.admin
      .put(root + '/' + id)
      .set(f.auth)
      .send({
        name: lead.name,
        website: lead.website,
        revision: lead.revision,
        company_email: 'manual@' + host,
      })
      .expect(200);
  };
  await f.tick();
  assert.equal(f.lead(id).company_email, 'manual@' + host);
  assert.equal(f.lead(id).company_phone, '');
  assert.equal(f.lead(id).contact_status, '');
  assert.equal(f.task(id), undefined);
  assert.deepEqual(f.db.pragma('foreign_key_check'), []);
});

test('human edits during a read win, and a shared mailbox never becomes a personal one', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  f.stub.before = async (url) => {
    if (url.hostname === host)
      f.db
        .prepare(
          "UPDATE leads SET company_email='manual@acmewidgets.co.uk', contact_name='Pat Lee',contact_role='Director' WHERE project_id=1 AND id=?",
        )
        .run(id);
  };
  await f.tick();
  const lead = f.lead(id);
  assert.equal(lead.company_email, 'manual@' + host);
  assert.equal(lead.contact_name, 'Pat Lee');
  assert.equal(lead.contact_role, 'Director');
  assert.equal(lead.contact_email, '');
  assert.equal(lead.company_phone, '+442079460123');
  f.pages.set('/team', team.replace(host, 'gmail.com'));
  const other = f.add('otherwidgets.org');
  await f.tick();
  assert.equal(f.lead(other).company_email, 'claire.bennett@gmail.com');
  assert.equal(f.lead(other).contact_email, '');
});

test('no contacts, parked, unreachable and robots refusals give plain reasons in the list and on the lead', async (t) => {
  const f = await fixture(t);
  f.pages.set(
    '/',
    ['about', 'legal', 'team', 'imprint', 'products', 'contact', 'staff', 'people']
      .map((path) => `<a href="/${path}">${path}</a>`)
      .join(''),
  );
  f.pages.set('/contact', 'Private');
  f.pages.set('/team', 'Team');
  f.stub.robots = (url) =>
    'User-agent: *\nDisallow: ' + (url.hostname === 'blocked.org' ? '/' : '/contact');
  f.stub.before = async (url) => {
    if (url.hostname === 'offline.org') throw new Error('sensitive@example.org');
  };
  const empty = f.add(),
    down = f.add('offline.org'),
    blocked = f.add('blocked.org');
  await f.tick();
  f.pages.set('/', 'This domain is for sale. ' + contact);
  const parked = f.add('parked.org');
  await f.tick();
  assert.equal(f.task(empty).pages_read, 6);
  assert.ok(f.requests.every((url) => !/(blocked\.org|\/products|\/contact)/.test(url)));
  assert.ok(f.requests.some((url) => url.endsWith('/legal')));
  const list = (await f.admin.get(root + '?contact_email=find_contact').expect(200)).body;
  assert.equal(list.total, 4);
  for (const [id, reason] of [
    [empty, 'No email or phone on 6 pages'],
    [down, 'Site not reachable'],
    [blocked, 'The site does not allow automated reading'],
    [parked, 'The website is parked or under construction'],
  ] as const) {
    assert.equal(f.task(id).status, 'NEEDS_AI');
    assert.equal(f.task(id).reason, reason);
    assert.equal(f.lead(id).contact_status, 'NEEDS_AI');
    assert.equal(list.leads.find((l: Lead) => l.id === id).contact_reason, reason);
    assert.equal((await f.admin.get(root + '/' + id).expect(200)).body.contact_reason, reason);
  }
});

test('four concurrent domains, rolling Manager cap and workspace domain reuse for 30 days', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.admin.get(settings)).body.contact_sites_per_hour, 200);
  await f.admin.put(settings).set(f.auth).send({ contact_sites_per_hour: -1 }).expect(400);
  await f.admin.put(settings).set(f.auth).send({ contact_sites_per_hour: 4 }).expect(200);
  f.pages.set('/', contact);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.stub.before = async () => gate;
  f.add();
  const duplicate = f.add('www.' + host, 2);
  const queued = [1, 2, 3, 4].map((i) => f.add('acme' + i + '.org'));
  const first = f.tick();
  await f.tick();
  assert.equal(
    f.db.prepare("SELECT count(*) FROM contact_find_tasks WHERE status='READING'").pluck().get(),
    4,
  );
  release();
  await first;
  await f.tick();
  assert.equal(f.requests.length, 4);
  assert.equal(f.task(queued[3]).status, 'QUEUED');
  assert.equal(f.lead(duplicate, 2).company_phone, '+442079460123');
  f.advance(hour);
  await f.tick();
  assert.equal(f.requests.length, 5);
  f.advance(30 * 24 * hour - hour - 1);
  f.add(host, 3);
  await f.tick();
  assert.equal(f.requests.length, 5);
  f.advance(1);
  f.db
    .prepare("UPDATE leads SET contact_status='FINDING' WHERE project_id=2 AND id=?")
    .run(duplicate);
  await f.tick();
  assert.equal(f.requests.length, 6);
  await f.admin.delete('/api/projects/2').set(f.auth).send({ confirm_name: 'Other' }).expect(200);
  assert.equal(f.task(duplicate, 2), undefined);
  assert.deepEqual(f.db.pragma('foreign_key_check'), []);
});

test('reuses stored HTML for this lead including mailto links, then retries a write once without rereading', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  f.db
    .prepare(
      `INSERT INTO dna_sources(project_id,lead_id,kind,url,page_kind,html_gz,text,content_hash,fetched_at)
    VALUES(1,?,'website',?,'home',?,'Office','hash',?)`,
    )
    .run(id, 'https://' + host + '/', gzipSync(contact), f.stamp);
  await f.tick();
  assert.equal(f.lead(id).company_email, 'office@' + host);
  assert.equal(f.requests.length, 0);
  const retry = f.add('morewidgets.org');
  f.pages.set('/', contact);
  f.db.exec(`CREATE TRIGGER reject_find BEFORE UPDATE OF company_phone ON leads
    BEGIN SELECT RAISE(ABORT,'private@example.org'); END`);
  await f.tick();
  assert.equal(f.task(retry).status, 'QUEUED');
  await f.tick();
  assert.equal(f.task(retry).attempts, 1);
  f.advance(60_000);
  await f.tick();
  assert.equal(f.task(retry).attempts, 2);
  assert.equal(f.task(retry).status, 'FAILED');
  assert.equal(f.lead(retry).contact_status, 'NEEDS_AI');
  assert.doesNotMatch(f.task(retry).reason, /@/);
  assert.equal(f.requests.length, 1);
});

test('changing the domain or erasing a contact in flight discards the old reading', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  const erased = f.add('erase.org');
  f.pages.set('/', contact);
  f.stub.before = async (url) => {
    if (url.hostname === host) {
      f.db
        .prepare(
          "UPDATE leads SET website='https://newwidgets.org/',website_key='newwidgets.org' WHERE project_id=1 AND id=?",
        )
        .run(id);
    } else if (url.hostname === 'erase.org') {
      await f.admin
        .delete(root + '/' + erased + '/contact')
        .set(f.auth)
        .expect(200);
    }
  };
  await f.tick();
  assert.equal(f.task(id).status, 'QUEUED');
  assert.equal(f.lead(id).company_phone, '');
  assert.equal(f.task(erased), undefined);
  assert.equal(f.lead(erased).company_phone, '');
  const previous = f.add(host, 2);
  f.pages.set('/', '<a href="mailto:help@newwidgets.org">Write</a>');
  await f.tick();
  assert.equal(f.lead(id).company_email, 'help@newwidgets.org');
  assert.equal(f.lead(previous, 2).company_email, '');
  assert.equal(f.requests.length, 3);
});

test('upgrades the history constraint without changing existing rows or their IDs', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  const schema = String(
    f.db.prepare("SELECT sql FROM sqlite_master WHERE name='lead_field_history'").pluck().get(),
  );
  f.db.exec('DROP TABLE lead_field_history;' + schema.replace(",'website'", ''));
  f.db
    .prepare(
      `INSERT INTO lead_field_history(id,project_id,lead_id,field,previous_value,new_value,origin,changed_at,changed_by)
    VALUES(77,1,?,'country','','UK','person',?,'Manager')`,
    )
    .run(id, f.stamp);
  installFieldHistorySchema(f.db);
  await f.tick();
  assert.equal(f.task(id).status, 'FOUND');
  assert.equal(
    f.db
      .prepare(
        'SELECT new_value FROM lead_field_history WHERE project_id=1 AND lead_id=? AND id=77',
      )
      .pluck()
      .get(id),
    'UK',
  );
});

test('a DNA check saves every person published with their own address, once, and never brings an erased one back', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  const page = (path: string, kind: string, html: string) =>
    f.db
      .prepare(
        `INSERT INTO dna_sources(project_id,lead_id,kind,url,page_kind,html_gz,text,content_hash,fetched_at)
      VALUES(1,?,'website',?,?,?,?,'hash',?)`,
      )
      .run(id, 'https://' + host + path, kind, gzipSync(html), path, f.stamp);
  // Claire's address is on the home page too, without her name, and her name elsewhere without it.
  page('/about', 'about', team.replace(/<a [^>]*mailto:[^>]*>.*?<\/a>/g, ''));
  page('/', 'home', home + '<a href="mailto:claire.bennett@acmewidgets.co.uk">Write to us</a>');
  // The main contact is on the company already.
  f.db.prepare('UPDATE leads SET contact_name=?,contact_email=? WHERE id=?').run('Mona Reyes', 'mona.reyes@' + host, id);
  page(
    '/team',
    'about',
    team +
      '<h3>Mona Reyes</h3><p>Managing Director</p><a href="mailto:mona.reyes@acmewidgets.co.uk">Write to Mona</a>' +
      '<h3>Peter Lawson</h3><p>Sales Director</p><a href="mailto:p.lawson@acmewidgets.co.uk">Write to Peter</a>' +
      '<h3>Nora Whitfield</h3><p>Operations Manager</p><a href="mailto:info@acmewidgets.co.uk">Office</a>' +
      '<h3>Owen Fletcher</h3><p>Finance Director</p><a href="mailto:owen.fletcher@gmail.com">Write to Owen</a>',
  );
  const saved = () =>
    f.db.prepare('SELECT * FROM lead_contacts WHERE lead_id=? ORDER BY id').all(id) as LeadContact[];
  assert.equal(saveSitePeople(f.db, 1, id), 2);
  assert.deepEqual(
    saved().map((c) => [c.name, c.email, c.source_kind, c.source_url]),
    [
      ['Claire Bennett', 'claire.bennett@' + host, 'website', 'https://' + host + '/team'],
      ['Peter Lawson', 'p.lawson@' + host, 'website', 'https://' + host + '/team'],
    ],
  );
  assert.equal(saveSitePeople(f.db, 1, id), 0);

  // The main contact comes first, then the most senior. Never more than three, never one address twice.
  const [claire, peter] = saved();
  assert.deepEqual(
    defaultRecipients([claire, peter], 'P.Lawson@' + host).map((c) => c.name),
    ['Peter Lawson', 'Claire Bennett'],
  );
  const many = [1, 2, 3, 4].map((n) => ({ ...peter, id: 10 + n, email: 'p' + n + '@' + host }));
  assert.equal(defaultRecipients([claire, { ...claire, id: 9 }, ...many]).length, 3);
  // A main contact who is not in the list is never swapped for someone else.
  assert.deepEqual(defaultRecipients([claire, peter], 'alice@' + host), []);

  await f.admin
    .delete(root + '/' + id + '/contacts/' + peter.id)
    .set(f.auth)
    .expect(200);
  // Erasing the main contact takes the same person off the list as well.
  f.db.prepare("UPDATE leads SET contact_email=upper(?) WHERE id=?").run(claire.email, id);
  await f.admin.delete(root + '/' + id + '/contact').set(f.auth).expect(200);
  assert.equal(saved().length, 0);
  // Not even after the company gets another name.
  f.db.prepare("UPDATE leads SET name='Acme UK',name_key='acme uk' WHERE id=?").run(id);
  assert.equal(saveSitePeople(f.db, 1, id), 0);
  assert.equal(saved().length, 0);
});

test('review: after a contact is erased the website search still finds the company, never its people', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  const add = () =>
    Number(
      f.db
        .prepare(
          `INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,email,source_url,evidence,created_at,created_by)
          VALUES(1,?,'Claire Bennett','clairebennett','','other','','','',?,'QA')`,
        )
        .run(id, f.stamp).lastInsertRowid,
    );
  const erase = (contactId: number) =>
    f.admin.delete(`${root}/${id}/contacts/${contactId}`).set(f.auth).expect(200);
  await erase(add());
  await f.tick();
  const lead = f.lead(id);
  assert.deepEqual([lead.contact_name, lead.contact_role, lead.contact_email, lead.company_email], ['', '', '', '']);
  assert.equal(lead.company_phone, '+442079460123');
  assert.match(lead.company_linkedin, /acme-widgets/);
  assert.doesNotMatch(f.task(id).found_json, /Claire|claire/);
  // A finished search kept from before an erasure goes with the person.
  f.db
    .prepare('UPDATE contact_find_tasks SET found_json=? WHERE lead_id=?')
    .run('{"contact_name":{"value":"Claire Bennett","page":"/team"}}', id);
  await erase(add());
  assert.equal(f.task(id), undefined);
});
