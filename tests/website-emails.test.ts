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
import { emailRecipient } from '../server/email-recipient';
import { outreachAddresses } from '../server/outreach-address';
import {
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
      website_key: websiteKey('https://' + host + '/'),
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
  return { db, admin, auth, add, lead, list, target, save, contact, block };
}

const protect = (email: string) => {
  const mask = 0x2a;
  return Buffer.from([mask, ...[...email].map((c) => c.charCodeAt(0) ^ mask)]).toString('hex');
};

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

test('a website address is written to only when nothing saved can be, general mailboxes first', async (t) => {
  const f = await fixture(t);
  const page = `quotes@${host} careers@${host} info@${host} agency@kestrel-studio.co.uk`;
  const empty = f.add();
  f.save(empty, page);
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
  assert.equal(f.target(imported), 'office@merlin-widgets.co.uk');
  // The company moved to another website: the old address is shown, not used.
  f.db.prepare("UPDATE leads SET website='https://heron-widgets.co.uk/' WHERE id=?").run(imported);
  assert.equal(f.target(imported), null);
  assert.equal(websiteEmails(f.db, f.lead(imported))[0].own_domain, false);
});

test('a company that already had a recipient keeps exactly the same one', async (t) => {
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
    }),
  )();
  ids.forEach((id, index) => {
    const after = outreachAddresses(f.db, f.lead(id));
    if (before[index].target) assert.deepEqual(after.target, before[index].target);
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
});

test('the company page lists the addresses, and hides them while the contacts are locked', async (t) => {
  const f = await fixture(t);
  const id = f.add();
  f.save(id, `info@${host} careers@${host} agency@kestrel-studio.co.uk`);
  const profile = async () =>
    (await f.admin.get(`/api/projects/1/leads/${id}/research-profile`).expect(200)).body;
  assert.deepEqual((await profile()).website_emails, []);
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
