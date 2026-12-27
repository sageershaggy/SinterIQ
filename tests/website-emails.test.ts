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
import { visibleText } from '../server/visible-text';
import { recordCompanyCheck } from '../server/record-company-check';
import { saveSiteCompanyEmail } from '../server/contact-owner';
import { safePage } from '../server/enrich';
import { recordFieldChanges } from '../server/field-history';
import { saveSiteDetails, siteDetails } from '../server/website-details';
import { emailRecipient } from '../server/email-recipient';
import { outreachAddresses } from '../server/outreach-address';
import {
  currentWebsiteEmails,
  saveCrawledWebsiteEmails,
  saveStoredWebsiteEmails,
  saveWebsiteEmails,
  websiteEmails,
} from '../server/website-emails';
import type { Lead } from '../shared/types';
import { CompanyContactPanel } from '../src/CompanyContact';

const host = 'kestrel-widgets.co.uk';
const at = '2026-12-01T08:00:00.000Z';

async function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'imt-website-emails-'));
  const { app, db } = createApp({ dataDir, runJobs: false });
  t.after(() => {
    if (db.open) db.close();
    rmSync(dataDir, { force: true, recursive: true });
  });
  const admin = request.agent(app);
  const headers = { 'X-Requested-With': 'Innovista' };
  const setup = await admin
    .post('/api/auth/setup')
    .set(headers)
    .send({ name: 'Admin', username: 'admin', password: 'Strong-test-password-2026' });
  const auth = { ...headers, 'X-CSRF-Token': setup.body.csrf_token };
  db.prepare("INSERT INTO projects(name,created_at,updated_at) VALUES('Test',?,?)").run(at, at);
  let count = 0;
  const add = (fields: Partial<Lead> = {}) => {
    const row = {
      project_id: 1,
      name: 'Kestrel ' + ++count,
      name_key: 'kestrel ' + count,
      website: 'https://' + host + '/',
      website_key: websiteKey(fields.website ?? 'https://' + host + '/'),
      country: 'Germany',
      created_at: at,
      updated_at: at,
      ...fields,
    };
    const keys = Object.keys(row);
    return Number(
      db
        .prepare(`INSERT INTO leads(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
        .run(...Object.values(row)).lastInsertRowid,
    );
  };
  const lead = (id: number) => db.prepare('SELECT * FROM leads WHERE id=?').get(id) as Lead;
  const list = (id: number) => websiteEmails(db, lead(id)).map((item) => item.email);
  const target = (id: number) => outreachAddresses(db, lead(id)).target?.email ?? null;
  const save = (id: number, html: string, url = 'https://' + host + '/contact') =>
    saveWebsiteEmails(db, 1, id, [{ url, html }]);
  const contact = (id: number, name: string, email: string, kind = 'manual') =>
    Number(
      db
        .prepare(
          `INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,email,source_url,evidence,source_kind,created_at,created_by)
          VALUES(1,?,?,?,'Buyer','other',?,'','',?,?,'QA')`,
        )
        .run(id, name, name.toLowerCase(), email, kind, at).lastInsertRowid,
    );
  const block = (email: string) =>
    db
      .prepare("INSERT INTO email_suppressions(recipient,reason,created_at) VALUES(?,'Email bounced',?)")
      .run(email, at);
  const check = (id: number) => {
    const company = lead(id);
    const recipients = db.prepare(`SELECT email FROM lead_website_emails WHERE project_id=1 AND lead_id=?
      UNION SELECT email FROM address_confirmations WHERE project_id=1 AND lead_id=?`).pluck().all(id, id) as string[];
    recordCompanyCheck(db, {
      project_id: 1, lead_id: id, method: 'person', result: 'checked', checked_by: 1, recipients,
      evidence: [
        { field: 'website', url: company.website, quote: company.name },
        { field: 'country', url: company.website, quote: company.country },
      ],
    });
  };
  return { db, admin, auth, add, lead, list, target, save, contact, block, check };
}

const protect = (email: string) => {
  const mask = 0x2a;
  return Buffer.from([mask, ...[...email].map((c) => c.charCodeAt(0) ^ mask)]).toString('hex');
};

test('hidden page code cannot supply an address, including fake links and invalid JSON-LD', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  const hidden = 'secret@' + host;
  f.save(id, `<script>window.settings={"email":"${hidden}"}</script>
    <script type="application/ld+json">{"email":"bad@${host}",}</script>
    <script type="application/json">{"email":"private@${host}"}</script>
    <script>let html='<span data-cfemail="${protect('code@' + host)}"></span>';</script>
    <div data-template='<a href="mailto:fake@${host}">'>Contact</div>
    <template><template></template><a href="mailto:inside@${host}">email</a>
      <script type="application/ld+json">{"email":"template@${host}"}</script></template>
    <!-- comment@${host} --><p hidden>hidden@${host}</p><span style="display:none">css@${host}</span>
    <script type="application/ld+json">{"@graph":[{"email":"real@${host}"}]}</script>`);
  assert.deepEqual(f.list(id), ['real@' + host]);
});

test('every published address is saved once, whatever way the page writes it, and nothing else changes', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  const before = f.lead(id);
  const html = `<a href="mailto:Info@${host}">Write</a> quotes@${host} <p>service [at] ${host}</p>
    <a class="__cf_email__" data-cfemail="${protect('projects@' + host)}">[email&#160;protected]</a>
    <script type="application/ld+json">{"@type":"Organization","email":"mailto:hello@${host}","x":{"email":"r&d@${host}"}}</script>
    <p>careers@${host} agency@kestrel-studio.co.uk logo@2x.png</p>`;
  assert.equal(f.save(id, html), 8);
  assert.equal(f.save(id, html), 0);
  assert.deepEqual(f.list(id).sort(), [
    'agency@kestrel-studio.co.uk',
    ...['careers', 'hello', 'info', 'projects', 'quotes', 'r&d', 'service'].map((n) => n + '@' + host),
  ]);
  assert.deepEqual(f.lead(id), before);
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_contacts').pluck().get(), 0);
  // Only the company's own site counts, an archived company is left alone, and the list has an end.
  assert.equal(f.save(id, 'other@' + host, 'https://kestrel-elsewhere.co.uk/'), 0);
  const archived = f.add({ archived_at: at } as Partial<Lead>);
  assert.equal(f.save(archived, html), 0);
  const big = f.add();
  assert.equal(
    f.save(big, Array.from({ length: 260 }, (_, n) => `<p>desk${n}@${host}</p>`).join('')),
    200,
  );
});

test('withdrawals free capacity and a restoration still needs a free slot', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  const fullPage = Array.from({ length: 200 }, (_, n) => `<p>desk${n}@${host}</p>`).join('');
  assert.equal(f.save(id, fullPage), 200);
  f.save(id, 'Contact us by phone');
  assert.deepEqual(f.list(id), []);
  assert.equal(f.save(id, 'new@' + host, 'https://' + host + '/team'), 1);
  f.save(id, fullPage);
  assert.equal(f.list(id).length, 200);
  assert.ok(f.list(id).includes('new@' + host));
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_website_emails WHERE project_id=1 AND lead_id=?')
    .pluck().get(id), 201);
});

test('rediscovery on a new site refreshes proof even at the address limit', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  const email = 'desk0@' + host;
  assert.equal(f.save(id, Array.from({ length: 200 }, (_, n) => `<p>desk${n}@${host}</p>`).join('')), 200);
  const url = 'https://kestrel-elsewhere.co.uk/team';
  f.db.prepare('UPDATE leads SET website=? WHERE project_id=1 AND id=?').run(url, id);
  assert.deepEqual(currentWebsiteEmails(f.db, f.lead(id)), []);
  assert.equal(saveWebsiteEmails(f.db, 1, id, [{ url, html: email }], at), 0);
  assert.deepEqual(currentWebsiteEmails(f.db, f.lead(id)), [{ email, source_url: url }]);
  assert.equal(f.db.prepare(
    'SELECT found_at FROM lead_website_emails WHERE project_id=1 AND lead_id=? AND email=?',
  ).pluck().get(id, email), at);
  assert.equal(f.list(id).length, 200);
});

test('the pages IMT already keeps are read as well', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  f.db
    .prepare(
      `INSERT INTO dna_sources(project_id,lead_id,kind,url,page_kind,html_gz,text,content_hash,fetched_at)
      VALUES(1,?,'website',?,'services',?,'Services','hash',?)`,
    )
    .run(id, `https://www.${host}/services`, gzipSync(`<a href="mailto:info@${host}">x</a>`), at);
  assert.equal(saveStoredWebsiteEmails(f.db, 1, id), 1);
  assert.equal(websiteEmails(f.db, f.lead(id))[0].source_url, `https://${host}/services`);
});

test('DNA can read a script-hidden page but flattened text is never address proof', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  const url = f.lead(id).website;
  const content = visibleText(`Hi<div hidden>Welcome to our workshop. Contact secret@${host}</div>`);
  assert.match(content, /Welcome to our workshop/);
  f.db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
    VALUES(1,?,'website',?,?,'hash',?)`).run(id, url, content, new Date().toISOString());
  assert.equal(saveStoredWebsiteEmails(f.db, 1, id), 0);
  f.db.prepare("UPDATE dna_sources SET html_gz=x'00' WHERE project_id=1 AND lead_id=?").run(id);
  saveCrawledWebsiteEmails(f.db, 1, id, [{
    category: 'home', storedUrls: [url], page: { url, content, truncated: false },
  }]);
  saveCrawledWebsiteEmails(f.db, 1, id, [{ category: 'home', page: { url, content, truncated: false } }]);
  assert.deepEqual(f.list(id), []);
});

test('a cached reading uses the saved HTML before template text was flattened', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  const url = `https://${host}/contact`;
  const content = `Contact secret@${host}`;
  const html = `<template>${content}</template><a href="mailto:desk@${host}">Contact</a>`;
  f.db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,page_kind,html_gz,text,content_hash,fetched_at)
    VALUES(1,?,'website',?,'contact',?,?,'hash',?)`).run(id, url, gzipSync(html), content, at);
  saveCrawledWebsiteEmails(f.db, 1, id, [{
    category: 'contact', storedUrls: [url], page: { url, content, truncated: false },
  }]);
  assert.deepEqual(f.list(id), ['desk@' + host]);
  assert.equal(f.db.prepare('SELECT last_seen_at FROM lead_website_emails WHERE project_id=1 AND lead_id=?')
    .pluck().get(id), at);
});

test('a website address is written to only when nothing saved can be, general mailboxes first', async (t) => {
  const f = await fixture(t);
  const page = `quotes@${host} careers@${host} info@${host} agency@kestrel-studio.co.uk`;
  const empty = f.add();
  f.save(empty, page);
  f.check(empty);
  assert.equal(f.target(empty), 'info@' + host);
  assert.equal(emailRecipient(f.db, f.lead(empty), 'info@' + host).saved, true);
  assert.equal(emailRecipient(f.db, f.lead(empty), 'info@' + host).contact_name, '');
  f.block('info@' + host);
  assert.equal(f.target(empty), 'quotes@' + host);
  f.block('quotes@' + host);
  assert.equal(f.target(empty), null, 'careers@ and another domain are never chosen');

  // An unconfirmed imported address was never chosen before. The website's comes first now.
  const imported = f.add({ website: 'https://merlin-widgets.co.uk/' });
  f.contact(imported, 'Ann Poe', 'ann@merlin-widgets.co.uk', 'import');
  assert.equal(f.target(imported), null);
  f.save(imported, 'office@merlin-widgets.co.uk', 'https://merlin-widgets.co.uk/');
  f.check(imported);
  assert.equal(f.target(imported), 'office@merlin-widgets.co.uk');
  // The company moved to another website: the old address is shown, not used.
  f.db.prepare("UPDATE leads SET website='https://heron-widgets.co.uk/' WHERE id=?").run(imported);
  assert.equal(f.target(imported), null);
  assert.equal(websiteEmails(f.db, f.lead(imported))[0].own_domain, false);
});

test('saved pages fill missing recipients without displacing a confirmed decision maker', async (t) => {
  const f = await fixture(t);
  let seed = 7;
  const pick = <T,>(items: T[]) => items[(seed = (seed * 48271) % 2147483647) % items.length];
  const ids: number[] = [];
  f.db.transaction(() => {
    for (let n = 0; n < 2000; n++) {
      const site = `kestrel-widgets${n}.co.uk`;
      const id = f.add({
        website: `https://${site}/`,
        contact_email: pick(['', '', 'lee@' + site, 'info@' + site]),
        contact_name: pick(['', 'Lee Moss']),
        company_email: pick(['', 'office@' + site, 'hr@' + site]),
        created_via: pick(['manual', 'import', 'extension']),
      } as Partial<Lead>);
      if (pick([true, false]))
        f.contact(id, 'Sam Ode', 'sam@' + site, pick(['manual', 'website', 'import']));
      if (pick([true, false, false])) f.block(pick(['lee@', 'sam@', 'office@', 'info@']) + site);
      if (n % 5 === 0) {
        f.contact(id, 'Senior Buyer', 'director@' + site);
        f.db
          .prepare(
            "UPDATE lead_contacts SET role='Director',buying_role='Decision maker' WHERE project_id=1 AND lead_id=? AND name='Senior Buyer'",
          )
          .run(id);
        f.db
          .prepare(
            "INSERT INTO address_confirmations(project_id,lead_id,email,confirmed_at,confirmed_by,note) VALUES(1,?,?,?,1,'By phone')",
          )
          .run(id, 'director@' + site, at);
        f.check(id);
      }
      ids.push(id);
    }
  })();
  const before = ids.map((id) => outreachAddresses(f.db, f.lead(id)));
  let gained = 0;
  f.db.transaction(() =>
    ids.forEach((id) => {
      const { website } = f.lead(id);
      const site = new URL(website).hostname;
      f.save(id, `info@${site} sales@${site} sam@${site} hr@${site}`, website);
      f.check(id);
    }),
  )();
  ids.forEach((id, index) => {
    const after = outreachAddresses(f.db, f.lead(id));
    // Only an address nobody confirmed gives way to one on the website.
    if (before[index].target?.confirmed) assert.deepEqual(after.target, before[index].target);
    else if (before[index].target) assert.equal(after.target?.confirmed, true);
    else if (after.target) gained++;
  });
  assert.ok(gained > 100, String(gained));
});

test('erasing people removes their website addresses for good and stops what was due to them', async (t) => {
  const f = await fixture(t);
  const queue = (id: number, email: string) =>
    f.db
      .prepare(
        `INSERT INTO scheduled_emails(project_id,lead_id,account_id,created_by,to_email,subject,lead_revision,scheduled_for,created_at,updated_at)
        VALUES(1,?,1,'QA',?,'Hello',1,1,?,?)`,
      )
      .run(id, email, at, at).lastInsertRowid;
  const waiting = (id: number | bigint) =>
    f.db.prepare("SELECT count(*) FROM scheduled_emails WHERE id=? AND status='SCHEDULED'").pluck().get(id);
  const page = `info@${host} jo.finch@${host} amy.stone@${host} kx7@${host}`;
  const id = f.add();
  const jo = f.contact(id, 'Jo Finch', 'jo@finch-widgets.co.uk');
  const amy = f.contact(id, 'Amy Stone', 'amy@stone-widgets.co.uk');
  f.save(id, page);
  const theirs = queue(id, 'jo.finch@' + host);
  const general = queue(id, 'info@' + host);
  const amys = queue(id, 'amy.stone@' + host);
  await f.admin.delete(`/api/projects/1/leads/${id}/contacts/${jo}`).set(f.auth).expect(200);
  assert.deepEqual([waiting(theirs), waiting(general), waiting(amys)], [0, 1, 1]);
  // An address that may be anyone's goes too. The other person's stays until they are erased.
  assert.deepEqual(f.list(id), ['info@' + host, 'amy.stone@' + host]);
  assert.equal(emailRecipient(f.db, f.lead(id), 'info@' + host).saved, true);
  assert.equal(f.save(id, page), 0);
  await f.admin.delete(`/api/projects/1/leads/${id}/contacts/${amy}`).set(f.auth).expect(200);
  assert.deepEqual([waiting(general), waiting(amys)], [1, 0]);
  assert.deepEqual(f.list(id), ['info@' + host]);

  // Whose an address is follows from who it is saved for, not from a name that also fits.
  const mixed = f.add();
  const robert = f.contact(mixed, 'Robert Finch', 'bob@' + host);
  f.contact(mixed, 'Bob Stone', 'stone@' + host);
  f.contact(mixed, 'Jane Finch', 'rfinch@' + host);
  f.save(mixed, `bob@${host} rfinch@${host}`);
  const [bobs, janes] = [queue(mixed, 'bob@' + host), queue(mixed, 'rfinch@' + host)];
  await f.admin.delete(`/api/projects/1/leads/${mixed}/contacts/${robert}`).set(f.auth).expect(200);
  assert.deepEqual([waiting(bobs), waiting(janes)], [0, 1]);
  assert.deepEqual(f.list(mixed), ['rfinch@' + host]);

  // Erased while the pages were being read.
  const race = f.add();
  const pages = [{
    url: 'https://' + host + '/',
    get html() {
      f.db.prepare('UPDATE leads SET contacts_erased_at=? WHERE id=?').run(at, race);
      return page;
    },
  }];
  assert.equal(saveWebsiteEmails(f.db, 1, race, pages), 0);

  const second = f.add({ contact_email: 'max@' + host, contact_name: 'Max Roe' });
  f.save(second, page);
  const all = queue(second, 'info@' + host);
  await f.admin.delete(`/api/projects/1/leads/${second}/contact`).set(f.auth).expect(200);
  assert.equal(waiting(all), 0);
  assert.deepEqual(f.list(second), []);
});

test('a merge keeps both lists, unless one company had contacts erased', async (t) => {
  const f = await fixture(t);
  const merge = (keep_id: number, drop_id: number) =>
    f.admin
      .post('/api/projects/1/duplicates/merge')
      .set(f.auth)
      .send({ keep_id, drop_id, confirm: true })
      .expect(200);
  const [keep, drop, erased] = [f.add(), f.add(), f.add()];
  f.save(keep, `info@${host} quotes@${host}`);
  f.save(drop, `info@${host} parts@${host}`);
  await merge(keep, drop);
  assert.deepEqual(f.list(keep).sort(), ['info', 'parts', 'quotes'].map((n) => n + '@' + host));
  f.db.prepare('UPDATE leads SET contacts_erased_at=? WHERE id=?').run(at, erased);
  await merge(keep, erased);
  assert.deepEqual(f.list(keep), []);

  // A number the website gave the duplicate still leaves with the person it belongs to.
  const country = 'United Kingdom';
  const [stays, goes] = [f.add({ country }), f.add({ country })];
  const html = '<a href="tel:+442079460111">Call</a>';
  saveSiteDetails(f.db, 1, goes, [{ url: 'https://' + host + '/', html }]);
  const jo = f.contact(goes, 'Jo Finch', 'jo.finch@' + host);
  f.db.prepare("UPDATE lead_contacts SET phone='020 7946 0111' WHERE id=?").run(jo);
  await merge(stays, goes);
  assert.match(f.lead(stays).company_phone!, /0111/);
  const kept = f.db.prepare('SELECT id FROM lead_contacts WHERE lead_id=?').pluck().get(stays);
  await f.admin.delete(`/api/projects/1/leads/${stays}/contacts/${kept}`).set(f.auth).expect(200);
  assert.equal(f.lead(stays).company_phone, '');
});

test('the company page lists the addresses, to a Manager before the check too', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  f.save(id, `info@${host} careers@${host} agency@kestrel-studio.co.uk`);
  const profile = async () =>
    (await f.admin.get(`/api/projects/1/leads/${id}/research-profile`).expect(200)).body;
  assert.equal((await profile()).website_emails.length, 3);
  f.db
    .prepare(
      "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(1,?,'NEW','QUALIFIED','QA',?)",
    )
    .run(id, at);
  const { website_emails } = await profile();
  assert.equal(website_emails.length, 3);
  const html = renderToStaticMarkup(
    createElement(CompanyContactPanel, { lead: f.lead(id), websiteEmails: website_emails }),
  );
  assert.match(html, /Website addresses/);
  assert.equal(html.match(/On another domain/g)?.length, 1);
  assert.equal(html.match(/Not used for sales/g)?.length, 1);
  const locked = { ...f.lead(id), contact_locked: true } as Lead;
  assert.doesNotMatch(
    renderToStaticMarkup(createElement(CompanyContactPanel, { lead: locked, websiteEmails: website_emails })),
    /Website addresses/,
  );
  assert.doesNotMatch(
    renderToStaticMarkup(createElement(CompanyContactPanel, { lead: f.lead(id) })),
    /Website addresses/,
  );
});

test('a blank company email is filled with the general mailbox a website protects from robots', async (t) => {
  const f = await fixture(t);
  const hidden = (email: string) =>
    '<a data-cfemail="5a' +
    [...email].map((c) => (c.charCodeAt(0) ^ 0x5a).toString(16).padStart(2, '0')).join('') +
    '">[email protected]</a>';
  const fill = (id: number) => saveSiteCompanyEmail(f.db, 1, id, []);
  const id = f.add();
  f.save(id, hidden('jo.finch@' + host) + hidden('careers@' + host) + hidden('info@' + host));
  assert.equal(fill(id), true);
  assert.equal(f.lead(id).company_email, 'info@' + host);
  assert.equal(fill(id), false);

  // Never a person's, another company's or one that is not for sales. Never over a saved one.
  const none = f.add();
  f.save(none, hidden('jo.finch@' + host) + hidden('careers@' + host) + hidden('info@kestrel-studio.co.uk'));
  assert.equal(fill(none), false);
  const own = f.add({ company_email: 'desk@' + host });
  f.save(own, hidden('info@' + host));
  assert.equal(fill(own), false);
  assert.equal(f.lead(own).company_email, 'desk@' + host);
  const commented = f.add();
  f.save(commented, `<p>${'\u0130'.repeat(50)}</p><!-- {"email":"sales@${host}"} -->`);
  assert.equal(fill(commented), false);
});

test('the website fills blanks, never over a saved value or one a person emptied', async (t) => {
  const f = await fixture(t);
  const home = 'https://' + host + '/';
  const html = `<title>Kestrel Widgets | Pumps</title>
    <script type="application/ld+json">{"@graph":[{"@type":"Organization","name":"Kestrel Widgets","url":"${home}",
      "address":{"streetAddress":"4 Mill Lane","addressLocality":"Leeds","postalCode":"LS1 4AB","addressCountry":"GB"}}]}</script>
    <a href="tel:+1 415 555 2671">US</a> <a href="tel:+44 113 496 0000">Call</a>
    <a href="https://www.linkedin.com/company/kestrel-widgets">in</a>`;
  const run = (id: number, url = home) => saveSiteDetails(f.db, 1, id, [{ url, html }]);
  const country = 'United Kingdom';
  const blank = f.add({ country });
  const before = f.lead(blank);
  assert.deepEqual(run(blank, home + 'contact/+44-20-7946-0111'), [
    'company_phone',
    'company_linkedin',
    'address',
  ]);
  const filled = f.lead(blank);
  assert.match(filled.company_phone!, /113 496 0000/);
  assert.match(filled.company_linkedin!, /kestrel-widgets/);
  assert.equal(filled.address, '4 Mill Lane, Leeds, LS1 4AB, GB');
  assert.equal(filled.revision, before.revision);
  assert.equal(filled.name, before.name);
  assert.deepEqual(run(blank), []);
  const history = f.db.prepare('SELECT DISTINCT origin,source_url FROM lead_field_history WHERE lead_id=?');
  assert.deepEqual(history.all(blank), [{ origin: 'website', source_url: '/' }]);

  // A form that was open meanwhile does not empty them again. A person who empties one does.
  const shown = { company_phone: '', company_linkedin: '', address: '' };
  const form = {
    ...{ name: before.name, website: home, country, city: '', industry: '', employee_count: '' },
    ...{ contact_name: '', contact_role: '', contact_email: '', contact_phone: '' },
    ...shown,
  };
  const put = (body: object) =>
    f.admin
      .put('/api/projects/1/leads/' + blank)
      .set(f.auth)
      .send({ ...form, revision: f.lead(blank).revision, ...body })
      .expect(200);
  f.db
    .prepare(
      "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(1,?,'ASSIGNED','QUALIFIED','QA',?)",
    )
    .run(blank, at);
  await put({ notes: 'Call in May', shown });
  assert.equal(f.lead(blank).company_phone, filled.company_phone);
  await put({ shown: { ...shown, company_phone: filled.company_phone } });
  assert.equal(f.lead(blank).company_phone, '');
  assert.deepEqual(run(blank), []);

  const saved = {
    company_phone: '+44 20 7946 0999',
    company_linkedin: 'https://www.linkedin.com/company/brightwater',
    address: 'Old street 1',
  };
  const listed = f.add({ name: 'Brightwater Tools', country, ...saved });
  assert.deepEqual(run(listed), []);
  // The number of a saved person never becomes the company's, and leaves with them if it did.
  const direct = f.add({ country, contact_status: 'NEEDS_AI' } as Partial<Lead>);
  const jo = f.contact(direct, 'Jo Finch', 'jo.finch@' + host);
  const phoneOf = f.db.prepare('UPDATE lead_contacts SET phone=? WHERE id=?');
  phoneOf.run('0113 496 0000', jo);
  assert.deepEqual(run(direct), ['company_linkedin', 'address']);
  phoneOf.run('', jo);
  assert.deepEqual(run(direct), ['company_phone']);
  assert.equal((f.lead(direct) as Lead & { contact_status: string }).contact_status, '');
  const other = f.contact(direct, 'Al Marsh', 'al.marsh@' + host);
  phoneOf.run('+44 213 496 0000', other);
  await f.admin.delete(`/api/projects/1/leads/${direct}/contacts/${other}`).set(f.auth).expect(200);
  assert.notEqual(f.lead(direct).company_phone, '');
  phoneOf.run('+44 (0)113 4960000 x12', jo);
  const open = f.lead(direct).revision;
  await f.admin.delete(`/api/projects/1/leads/${direct}/contacts/${jo}`).set(f.auth).expect(200);
  assert.equal(f.lead(direct).company_phone, '');
  assert.ok(f.lead(direct).revision > open);

  // Another website: what the wrong one filled goes, and the right one may fill it.
  const wrong = f.add({ country });
  run(wrong);
  const site = 'https://marlow-studio.co.uk/';
  await f.admin
    .put('/api/projects/1/leads/' + wrong)
    .set(f.auth)
    .send({ ...form, name: 'Marlow', website: site, revision: f.lead(wrong).revision, shown })
    .expect(200);
  assert.equal(f.lead(wrong).company_linkedin, '');
  // Hidden details the form knew of are not blank ones: they stay.
  const hidden = f.add({ country });
  const unseen = { company_phone: null, company_linkedin: null, address: null, company_email: null };
  run(hidden);
  await f.admin
    .put('/api/projects/1/leads/' + hidden)
    .set(f.auth)
    .send({ ...form, name: 'Hidden', website: 'https://marlow-two.co.uk/', revision: f.lead(hidden).revision, shown: unseen })
    .expect(200);
  assert.match(f.lead(hidden).company_linkedin!, /kestrel/);
  // Also when the company was qualified while the form was open.
  f.db
    .prepare(
      "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(1,?,'ASSIGNED','QUALIFIED','QA',?)",
    )
    .run(hidden, at);
  await f.admin
    .put('/api/projects/1/leads/' + hidden)
    .set(f.auth)
    .send({ ...form, name: 'Hidden', website: 'https://marlow-two.co.uk/', notes: 'x', revision: f.lead(hidden).revision, shown: unseen })
    .expect(200);
  assert.match(f.lead(hidden).company_linkedin!, /kestrel/);

  // Number formats of other countries, and one a person only wrote differently.
  const typedNumber = '+43 1 2345999';
  for (const [land, link, person, stays] of [
    ['Italy', '+390612345678', '06 12345678', false],
    ['Germany', '+4930123456', '030 123456', false],
    ['Germany', '+4949211234567', '+49 211 234567', true],
    // Another number a person typed over it is theirs, and stays.
    ['Austria', '+4312345678', typedNumber, true],
  ] as const) {
    const id = f.add({ country: land });
    saveSiteDetails(f.db, 1, id, [{ url: home, html: `<a href="tel:${link}">Call</a>` }]);
    assert.ok(f.lead(id).company_phone, land);
    const edit = (company_phone: string) =>
      f.admin
        .put('/api/projects/1/leads/' + id)
        .set(f.auth)
        .send({ ...form, name: land + id, website: `https://${land}-${id}.co.uk/`, country: land, company_phone, revision: f.lead(id).revision })
        .expect(200);
    await edit(link.replace(/^(\+\d{2})/, '$1 '));
    if (person === typedNumber) await edit(typedNumber);
    const who = f.contact(id, 'Jo Finch', 'jo.finch@' + host);
    phoneOf.run(person, who);
    await f.admin.delete(`/api/projects/1/leads/${id}/contacts/${who}`).set(f.auth).expect(200);
    assert.equal(!!f.lead(id).company_phone, stays, land + person);
  }
  const call = '<a href="tel:+44 20 7946 0222">Call</a>';
  assert.deepEqual(saveSiteDetails(f.db, 1, wrong, [{ url: site, html: call }]), ['company_phone']);

  const erased = f.add({ name: 'Kestrel Widgets Ltd', country });
  f.db.prepare('UPDATE leads SET contacts_erased_at=? WHERE id=?').run(at, erased);
  assert.deepEqual(run(erased), []);
});

test('only what the site itself links and declares counts, and no page makes it slow', () => {
  const read = (html: string, country = 'United Kingdom') =>
    siteDetails([{ url: 'https://' + host + '/', html }], { name: 'Kestrel', website: 'https://' + host, country });
  const tel = (number: string) => `<a href="tel:${number}">Call</a>`;
  assert.equal(read(tel('+1 416 555 0123'), 'USA').company_phone, undefined);
  assert.ok(read(tel('+1 416 555 0123'), 'Canada').company_phone);
  assert.ok(read(tel('+1 212 555 0123'), 'USA').company_phone);
  assert.deepEqual(read('<div data-href="tel:+44 20 7946 0111"></div> https://www.linkedin.com/company/supplier'), {});
  for (const [number, country] of [
    ['+49 30 123456', 'USA'],
    ['+1 242 555 0123', 'USA'],
  ])
    assert.deepEqual(read(tel(number), country), {}, number);
  assert.deepEqual(read(`<a title='see href="tel:+442079460111"' href="/home">Home</a>`), {});
  assert.ok(read('<a class=x href=tel:+442079460111>Call</a>').company_phone);
  const linkedin = (link: string) => read(`<a href="${link}">in</a>`).company_linkedin?.value;
  assert.ok(linkedin('//www.linkedin.com/company/kestrel-widgets'));
  assert.equal(linkedin('https://www.linkedin.com/company/partner'), undefined);
  for (const inert of [
    '<script>const a=\'' + tel('+442079460111') + '\';</script>',
    '<textarea>' + tel('+442079460111') + '</textarea>',
    `<div data-template='${tel('+442079460111')}'></div>`,
    tel('03012345678;phone-context=+49'),
    tel('03012345678;phone-context&#61;+49'),
    '<a-button href="tel:+442079460111">Call</a-button>',
    `<template><template></template>${tel('+442079460111')}</template>`,
    `<textarea><script type="application/ld+json">{"@type":"Organization","name":"Kestrel",
      "address":{"streetAddress":"1 Quay Street","addressLocality":"Hull"}}</script></textarea>`,
  ])
    assert.deepEqual(read(inert), {}, inert);
  assert.deepEqual(read('<!-- ' + tel('+44 20 7946 0111') + ' -->'), {});
  const partner = (own: string) =>
    `<script type="application/ld+json">{"@type":"Organization","@id":"https://${host}/#supplier","name":"Partner","url":"${own}",
      "address":{"streetAddress":"1 Quay","addressLocality":"Hull"}}</script>`;
  assert.equal(read(partner('https://partner-firm.co.uk')).address, undefined);
  assert.equal(read(partner('https://' + host + '/partners/dockside')).address, undefined);
  const ownEntry = (name: string) => partner('https://' + host + '/').replace('"Partner"', `"${name}"`);
  assert.equal(read(ownEntry('Dockside')).address, undefined);
  assert.equal(read('<!-- İ -->' + ownEntry('Kestrel Widgets Ltd')).address?.value, '1 Quay, Hull');
  assert.match(read(tel('&#43;442079460111') + tel('+442079460222')).company_phone!.value, /0111/);
  const shop = 'https://shop.brightwater-tools.co.uk/';
  const profile = (slug: string) => `<a href="https://www.linkedin.com/company/${slug}">in</a>`;
  assert.match(
    siteDetails([{ url: shop, html: profile('shopfront-studio') + profile('brightwater-tools') }], {
      ...{ name: 'BT', website: shop, country: 'United Kingdom' },
    }).company_linkedin!.value,
    /brightwater-tools$/,
  );
  const pine = 'https://pine.engineering/';
  const entry = (name: string, street: string) =>
    `<script type="application/ld+json">{"@type":"Organization","name":"${name}","url":"${pine}",
      "address":{"streetAddress":"${street}","addressLocality":"Hull"}}</script>`;
  const found = siteDetails(
    [
      {
        url: pine,
        html:
          profile('engineering-network') +
          profile('pine-manufacturing') +
          entry('Engineering Network', '9 Dock Street') +
          entry('Pine Precision', '4 Mill Lane'),
      },
    ],
    { name: 'Pine Manufacturing', website: pine, country: 'United Kingdom' },
  );
  assert.match(found.company_linkedin!.value, /pine-manufacturing$/);
  assert.equal(found.address!.value, '4 Mill Lane, Hull');

  // A company on its parent's website.
  const branch = 'https://brightwater-tools.oriongroup.com/';
  const orion = (name: string, street: string) => entry(name, street).replace(pine, branch);
  const child = siteDetails(
    [
      {
        url: branch,
        html:
          profile('oriongroup') +
          profile('brightwater-tools') +
          orion('Orion Group', '9 Dock Street') +
          orion('Brightwater Tools', '4 Mill Lane'),
      },
    ],
    { name: 'Brightwater Tools', website: branch, country: 'United Kingdom' },
  );
  assert.match(child.company_linkedin!.value, /brightwater-tools$/);
  assert.equal(child.address!.value, '4 Mill Lane, Hull');
  // And a parent company whose website shows a branch, in either order.
  const group = 'https://bw-holdings.co.uk/';
  const own = profile('bw-holdings') + entry('BW Holdings', '4 Mill Lane').replace(pine, group);
  const other =
    profile('brightwater-holdings-uk') +
    entry('Brightwater Holdings UK', '9 Dock Street').replace(pine, group);
  for (const html of [own + other, other + own]) {
    const parent = siteDetails([{ url: group, html }], {
      ...{ name: 'Brightwater Holdings', website: group, country: 'United Kingdom' },
    });
    assert.match(parent.company_linkedin!.value, /bw-holdings$/);
    assert.equal(parent.address!.value, '4 Mill Lane, Hull');
  }
  assert.equal(read(partner('').replace('"Partner"', '"Kestrel Supplier"')).address, undefined);

  const started = performance.now();
  for (const html of [
    '<'.repeat(200_000),
    '<title'.repeat(40_000),
    '<a '.repeat(80_000),
    '<script type="application/ld+json">'.repeat(8_000),
    `<script type="application/ld+json">{"@type":"${'Bank'.repeat(50_000)}!","address":"${'<'.repeat(50_000)}"}</script>`,
    `<script type="application/ld+json">{"@type":"Bank","name":"Kestrel","address":"${'<'.repeat(200_000)}"}</script>`,
    '<!--'.repeat(60_000),
    '<a x="'.repeat(60_000),
    tel('+44 20 7946 0111').repeat(51_000),
    '<template>'.repeat(60_000),
    Array.from({ length: 51_000 }, (_, i) => tel('+44 20 79' + (100000 + i))).join(''),
    '<script>' + 'aB'.repeat(900_000) + '</script>',
    `<a href="https://www.linkedin.com/company/${'.'.repeat(1950)}x">in</a>`.repeat(900),
    `<a href="https://www.linkedin.com/company/a${'/'.repeat(400)}x">in</a>`.repeat(3000),
  ])
    read(html);
  assert.ok(performance.now() - started < 3000, 'took ' + Math.round(performance.now() - started) + ' ms');
});

test('a contact in a page address never reaches the history, and only a saveable email is filled in', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  f.save(id, 'jo.finch@' + host);
  const long = 'info@' + ('a'.repeat(60) + '.').repeat(3) + host;
  f.db
    .prepare('INSERT INTO lead_website_emails(project_id,lead_id,email,source_url,found_at) VALUES(1,?,?,?,?)')
    .run(id, long, 'https://' + host + '/', at);
  f.save(id, 'sales@' + host, `https://${host}/contact/sales@${host}`);
  assert.equal(saveSiteCompanyEmail(f.db, 1, id, []), true);
  assert.equal(f.lead(id).company_email, 'sales@' + host);
  const paths = f.db.prepare('SELECT source_url FROM lead_field_history WHERE lead_id=?').pluck().all(id);
  assert.deepEqual(paths, ['/']);
  for (const path of ['/contact/020%20-%207946%20-%200111', '/contact/０２０７９４６０１１１', '/%zz', '//x', '/team/jane-finch', '/contact-jane'])
    assert.equal(safePage(path), '/', path);
  assert.equal(safePage('/contact-us/'), '/contact-us/');
});

test('an address on the website goes before an unconfirmed one, in the export too', async (t) => {
  const f = await fixture(t);
  const listed = (name: string) =>
    f.add({ name, name_key: name.toLowerCase(), created_via: 'import', contact_name: 'Dana Prakash', contact_role: 'Managing Director', contact_email: 'dana@' + host } as Partial<Lead>);
  const qualify = (id: number) =>
    f.db
      .prepare(
        "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES(1,?,'ASSIGNED','QUALIFIED',1,'x',?,'person','')",
      )
      .run(id, at);
  const old = listed('Alder');
  assert.equal(f.target(old),null,'An imported decision maker still needs confirmation.');
  f.save(old, 'hello@' + host);
  f.check(old);
  assert.equal(f.target(old), 'hello@' + host);
  // The same person's address on their own website is confirmed.
  const shown = listed('Birch');
  f.save(shown, 'hello@' + host + ' dana@' + host);
  f.check(shown);
  const both = outreachAddresses(f.db, f.lead(shown)).target!;
  assert.deepEqual([both.email, both.rank, both.confirmed], ['dana@' + host, 1, true]);
  // Also when that address is a saved contact's, and the unconfirmed one is a general mailbox.
  const buyer = f.add({ created_via: 'import', contact_email: 'info@' + host } as Partial<Lead>);
  f.contact(buyer, 'Lee Moss', 'lee@' + host, 'import');
  assert.equal(f.target(buyer), null);
  f.save(buyer, 'lee@' + host);
  f.check(buyer);
  assert.equal(f.target(buyer), 'lee@' + host);
  assert.equal(outreachAddresses(f.db, f.lead(buyer)).target!.name, 'Lee Moss');
  // Typing an address alone cannot take priority over a published address.
  const typed = f.add({ name: 'Cedar', name_key: 'cedar', created_via: 'manual', contact_name: 'Sam Reed', contact_role: 'Director', contact_email: 'sam@' + host } as Partial<Lead>);
  f.save(typed, 'hello@' + host);
  f.check(typed);
  assert.equal(f.target(typed), 'hello@' + host);
  const none = f.add({ name: 'Dogwood', name_key: 'dogwood' } as Partial<Lead>);
  [old, shown, typed, none].forEach(qualify);
  const hidden = listed('Elm');
  f.save(hidden, 'hello@' + host);

  for (const mode of ['', '&mode=contacts']) {
    const { text, status } = await f.admin.get('/api/projects/1/leads/export?sort=name_asc' + mode);
    assert.equal(status, 200, text);
    const [head, ...lines] = text.replace(/^\uFEFF/, '').split('\r\n').map((line) => line.replace(/^"|"$/g, '').split(/"?,"?/));
    const column = head.indexOf('best_email');
    const best = new Map(lines.map((line) => [line[0], line.slice(column, column + 2).join(' | ')]));
    assert.equal(best.get('Alder'), `hello@${host} | Found on the company’s website`);
    assert.equal(best.get('Birch'), `dana@${host} | Found on the company’s website`);
    assert.equal(best.get('Cedar'),best.get('Alder'));
    assert.equal(best.get('Dogwood'), ' | No usable address');
    assert.equal(best.get('Elm'), ' | Shown once the company is Qualified');
  }
});
