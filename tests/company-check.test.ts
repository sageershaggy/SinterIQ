import { addressBatch } from '../server/confirmed-address';
import { gzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { DNA_MAX_HTML_BYTES } from '../shared/dna';
import { outreachAddresses } from '../server/outreach-address';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { recordGeneration } from '../server/draft-review';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixture, previewMessage } from './send-gate-fixture';
import { companyCheckedSql, currentCheck, provenAddress } from '../server/company-check';
import { recordCompanyCheck } from '../server/record-company-check';
import { installCompanyChecks } from '../server/company-check-schema';
import { collectSources } from '../server/dna-sources';
import { answersForEmail } from '../server/dna';
import { firstEmailFacts } from '../server/first-email-drafts';
import { dnaFacts } from '../server/assistant/company-sources';
import { currentOwnPages, quoteFinder, quoteMatchesSource } from '../server/dna-proof';
import { visibleText } from '../server/visible-text';
import {
  saveCrawledWebsiteEmails,
  saveWebsiteEmails,
  saveStoredWebsiteEmails,
  currentWebsiteEmails,
  eraseWebsiteEmails,
} from '../server/website-emails';
import { currentStage, markQualified, moveStage } from '../server/stages';
import { defaultSendLaterSlot } from '../shared/send-later';
import { assertAddress } from '../server/email';
import { addressProof } from '../server/send-gate';
import type { DB } from '../server/database';

const url = 'https://workshop-tools.de/';
const email = 'desk@workshop-tools.de';
const page = 'Example Workshop makes tools. Our headquarters are in France. We ship to France.';
const evidence = [
  { field: 'website', url, quote: 'Example Workshop makes tools' },
  { field: 'country', url, quote: 'Our headquarters are in France.' },
] as const;
async function fixture(t: import('node:test').TestContext) {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { db, proj, admin } = fx;
  const path = '/projects/' + proj.id + '/leads';
  const lead = (
    await admin('post', path, {
      name: 'Example Workshop',
      website: url,
      country: 'France',
      contact_email: email,
    }).expect(201)
  ).body;
  const id = lead.id as number;
  const p = proj.id as number;
  const input = {
    project_id: p,
    lead_id: id,
    result: 'checked' as const,
    method: 'person' as const,
    checked_by: fx.adminId,
    evidence: [...evidence],
    recipients: [email],
  };
  const read = () => currentCheck(db, lead);
  const save = (html: string, at?: string) => saveWebsiteEmails(db, p, id, [{ url, html }], at);
  return { ...fx, p, id, lead, input, read, path, save };
}

test('upgrade recovers a missing or changed citation from a current alternate original', async (t) => {
  const { db, p, id, lead } = await fixture(t);
  const at = new Date().toISOString();
  const earlier = new Date(Date.now() - 60000).toISOString();
  const team = 'team@workshop-tools.de';
  const expired = 'expired@workshop-tools.de';
  const stale = new Date(Date.now() - 31 * 86400000).toISOString();
  const absent = 'absent@workshop-tools.de';
  const redirected = 'redirected@workshop-tools.de';
  const withdrawn = 'withdrawn@workshop-tools.de';
  const queried = 'queried@workshop-tools.de';
  const save = db.prepare(`INSERT INTO lead_website_emails
    (project_id,lead_id,email,source_url,found_at,not_seen_at) VALUES(?,?,?,?,?,?)`);
  save.run(p, id, email, url + 'contact', at, null);
  save.run(p, id, team, url + 'old', at, ''); // already retired by the previous upgrade
  save.run(p, id, expired, url + 'obsolete', stale, null);
  save.run(p, id, absent, url + 'contact', at, null);
  save.run(p, id, redirected, 'https://external.example/contact', at, null);
  save.run(p, id, withdrawn, url + 'old', earlier, at);
  save.run(p, id, queried, url + 'portal?id=2', at, null);
  const add = db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,
    fetched_at,html_gz,accepted_for_host) VALUES(?,?,'website',?,'Contact','hash',?,?,?)`);
  add.run(p, id, url + 'old', at, gzipSync('Call us'), '');
  add.run(p, id, url + 'about', earlier, gzipSync('<a href="mailto:' + email + '">Contact</a>'), '');
  add.run(p, id, url + 'obsolete', stale, gzipSync(expired + ' ' + absent), '');
  add.run(p, id, url + 'team', earlier, gzipSync([team, expired, withdrawn, queried, redirected].join(' ')), '');
  add.run(p, id, url + 'hidden', at, gzipSync('<div style="clip-path:circle(0)">' + absent + '</div>'), '');
  add.run(p, id, url + 'previous', earlier, gzipSync(absent), '');
  add.run(p, id, url + 'previous', at, gzipSync('Call us'), '');
  add.run(p, id, 'https://external.example/team', at, gzipSync(absent + ' ' + redirected), 'workshop-tools.de');
  // A normal crawl can save many unrelated pages after the positive one.
  for (let i = 0; i < 12; i++) add.run(p, id, url + 'product/' + i, at, gzipSync('Pumps'), '');
  db.exec("DELETE FROM meta WHERE key GLOB 'website_publication_*'");
  installCompanyChecks(db);
  const batch = addressBatch(db);
  while (batch.immediate()) { /* drain */ }
  assert.deepEqual(db.prepare(`SELECT email,source_url,last_seen_at FROM lead_website_emails
    WHERE project_id=? AND lead_id=? AND not_seen_at IS NULL ORDER BY id`).all(p, id), [
    { email, source_url: url + 'about', last_seen_at: earlier },
    { email: team, source_url: url + 'team', last_seen_at: earlier },
    { email: expired, source_url: url + 'team', last_seen_at: earlier },
  ]);
  assert.ok(db.prepare('SELECT 1 FROM confirmed_address_leads WHERE project_id=? AND lead_id=?').get(p, id));
  assert.ok(provenAddress(db, lead, email));
  assert.ok(provenAddress(db, lead, team));
  assert.ok(provenAddress(db, lead, expired));
  assert.equal(provenAddress(db, lead, absent), false);
});

test('upgrade continues past 32 alternate pages with or without archived originals', async (t) => {
  const { db, p, id, lead } = await fixture(t);
  const at = new Date().toISOString();
  const add = db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz)
    VALUES(?,?,'website',?,'Contact','hash',?,?)`);
  const team = url + 'team';
  const html = '<a href="mailto:' + email + '">Contact</a>';
  add.run(p, id, team, at, gzipSync(html));
  for (let i = 0; i < 32; i++) add.run(p, id, url + 'product/' + i, at, gzipSync('Pumps'));
  for (const missing of [false, true]) {
    if (missing) db.prepare('UPDATE dna_sources SET html_gz=NULL WHERE project_id=? AND lead_id=? AND url<>?')
      .run(p, id, team);
    saveWebsiteEmails(db, p, id, [{ url: url + 'contact', html }], at);
    db.exec("DELETE FROM meta WHERE key='website_publication_v4'");
    installCompanyChecks(db);
    const batch = addressBatch(db);
    const first = batch.next();
    assert.ok(typeof first !== 'boolean' && !first.page);
    first.finish(new Set());
    for (let i = 0; i < 100 && batch.immediate(); i++) { /* drain */ }
    assert.deepEqual(db.prepare(`SELECT source_url,publication_pending,last_seen_at FROM lead_website_emails
      WHERE project_id=? AND lead_id=? AND email=?`).get(p, id, email),
      { source_url: team, publication_pending: null, last_seen_at: at });
    assert.ok(db.prepare('SELECT 1 FROM confirmed_address_leads WHERE project_id=? AND lead_id=?').get(p, id));
    assert.ok(provenAddress(db, lead, email));
  }
});

test('zero-area clips invalidate cached reader proof and never restore a website address', async (t) => {
  const { db, p, id, lead, input, save, read } = await fixture(t);
  const hidden = 'hidden@workshop-tools.de';
  save(hidden);
  db.prepare("INSERT INTO address_confirmations VALUES (?,?,?,?,1,'Phone')")
    .run(p, id, email, new Date().toISOString());
  const html = evidence[0].quote + '. <div style="clip-path:circle(0)">' + evidence[1].quote + ' ' + hidden + '</div>';
  db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz,content_type)
    VALUES(?,?,'website',?,?,'hash',?,?,'text/html')`)
    .run(p, id, url, page + ' ' + hidden, new Date().toISOString(), gzipSync(html));
  const reader = { ...input, method: 'reader' as const };
  assert.ok(recordCompanyCheck(db, reader).checked);
  db.exec("DELETE FROM meta WHERE key='website_publication_v4'");
  installCompanyChecks(db);
  assert.equal(read().checked, false);
  assert.throws(() => recordCompanyCheck(db, reader), /quote/i);
  assert.equal(provenAddress(db, lead, hidden), false);
  saveStoredWebsiteEmails(db, p, id);
  assert.equal(provenAddress(db, lead, hidden), false);
});

test('upgrade checks the actual publication URL and never swaps two explicit queries', async (t) => {
  const { db, p, id, lead } = await fixture(t);
  const at = new Date().toISOString();
  const earlier = new Date(Date.now() - 60000).toISOString();
  const saved = 'https://www.workshop-tools.de/contact/?id=2';
  const other = 'other@workshop-tools.de';
  const hidden = 'hidden@workshop-tools.de';
  saveWebsiteEmails(db, p, id, [
    { url: url + 'contact', html: email + ' ' + hidden },
    { url: url + 'contact?id=1', html: other },
  ], at);
  const add = db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz)
    VALUES(?,?,'website',?,'Contact','hash',?,?)`);
  add.run(p, id, saved, earlier, gzipSync(`<a href="mailto:${email}">Email</a> ${other} <div style="scale:0">${hidden}</div>`));
  add.run(p, id, url + 'contact?id=1', at, gzipSync('Call us instead'));
  add.run(p, id, 'https://elsewhere.de/contact', at, gzipSync(hidden));
  db.exec("DELETE FROM meta WHERE key GLOB 'website_publication_*'");
  installCompanyChecks(db);
  const batch = addressBatch(db);
  while (batch.immediate()) { /* drain */ }
  assert.deepEqual(currentWebsiteEmails(db, lead), [{ email, source_url: saved }]);
  assert.equal(db.prepare(`SELECT last_seen_at FROM lead_website_emails
    WHERE project_id=? AND lead_id=? AND email=?`).pluck().get(p, id, email), earlier);
  assert.ok(provenAddress(db, lead, email));
  assert.equal(provenAddress(db, lead, hidden), false);
});

test('the queue resumes a long URL search and ignores older copies of the same query', async (t) => {
  const { db, p, id, lead, save } = await fixture(t);
  const at = new Date().toISOString();
  const earlier = new Date(Date.now() - 60000).toISOString();
  const removed = 'removed@workshop-tools.de';
  save(email + ' ' + removed);
  const add = db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz)
    VALUES(?,?,'website',?,'Contact','hash',?,?)`);
  add.run(p, id, url + '?a', earlier, gzipSync(removed));
  for (let i = 0; i < 40; i++) add.run(p, id, url + 'other' + i, at, gzipSync(removed));
  add.run(p, id, url + '?a', at, gzipSync('Call us instead'));
  add.run(p, id, url + '?b', earlier, gzipSync(email));
  db.exec("DELETE FROM meta WHERE key='website_publication_v3'");
  installCompanyChecks(db);
  const batch = addressBatch(db);
  const first = batch.next();
  assert.ok(typeof first !== 'boolean' && !first.page);
  first.finish(new Set());
  for (let i = 0; i < 10 && batch.immediate(); i++) { /* drain */ }
  assert.equal(db.prepare('SELECT 1 FROM confirmed_address_queue WHERE project_id=? AND lead_id=?')
    .get(p, id), undefined);
  assert.deepEqual(currentWebsiteEmails(db, lead), [{ email, source_url: url + '?b' }]);
});

test('migration quarantine never dates a withdrawal, but a real later absence blocks stale proof', async (t) => {
  const { db, p, id, lead, save } = await fixture(t);
  const older = new Date(Date.now() - 60000).toISOString();
  const later = new Date(Date.now() - 30000).toISOString();
  save(email);
  db.exec("DELETE FROM meta WHERE key GLOB 'website_publication_*'");
  installCompanyChecks(db);
  assert.equal(provenAddress(db, lead, email), false);
  save(email, older);
  assert.ok(provenAddress(db, lead, email));
  save('Call us instead', later);
  db.exec("DELETE FROM meta WHERE key='website_publication_v3'");
  installCompanyChecks(db);
  save(email, older);
  assert.equal(provenAddress(db, lead, email), false);
  save(email);
  assert.ok(provenAddress(db, lead, email));
});

test('one queue tick cannot parse all the pages of a large company', async (t) => {
  const { db, p, id, lead } = await fixture(t);
  const at = new Date().toISOString();
  const add = db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz)
    VALUES(?,?,'website',?,'Contact','hash',?,?)`);
  for (let i = 0; i < 4; i++) {
    const source = url + i;
    const address = 'team' + i + '@workshop-tools.de';
    saveWebsiteEmails(db, p, id, [{ url: source, html: address }]);
    add.run(p, id, source, at, gzipSync('<p>Industrial pumps</p>'.repeat(40000) + address));
  }
  db.exec("DELETE FROM meta WHERE key GLOB 'website_publication_*'");
  installCompanyChecks(db);
  const batch = addressBatch(db);
  batch.immediate();
  const left = db.prepare(`SELECT count(*) FROM lead_website_emails
    WHERE project_id=? AND lead_id=? AND publication_pending=1`).pluck();
  assert.ok(Number(left.get(p, id)) >= 3);
  assert.ok(db.prepare('SELECT 1 FROM confirmed_address_queue WHERE project_id=? AND lead_id=?').get(p, id));
  for (let i = 0; i < 12 && batch.immediate(); i++) { /* drain */ }
  assert.equal(left.get(p, id), 0);
  assert.equal(currentWebsiteEmails(db, lead).length, 4);
  assert.ok(db.prepare('SELECT 1 FROM confirmed_address_leads WHERE project_id=? AND lead_id=?').get(p, id));
});

test('the background worker checks bounded originals and discards results for replaced HTML', async (t) => {
  const { db, p, id, lead, save } = await fixture(t);
  const at = new Date().toISOString();
  const large = 'large@workshop-tools.de';
  const oversized = 'oversized@workshop-tools.de';
  save(email);
  const add = db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz)
    VALUES(?,?,'website',?,'Contact','hash',?,?)`);
  add.run(p, id, url, at, gzipSync(email));
  for (const [value, size] of [[large, 200000], [oversized, DNA_MAX_HTML_BYTES]] as const) {
    const source = url + value.split('@')[0];
    saveWebsiteEmails(db, p, id, [{ url: source, html: value }]);
    add.run(p, id, source, at, gzipSync(' '.repeat(size) + value));
  }
  db.exec("DELETE FROM meta WHERE key='website_publication_v3'");
  installCompanyChecks(db);
  const job = addressBatch(db).next();
  assert.ok(typeof job !== 'boolean' && job.page?.url === url);
  assert.equal(db.inTransaction, false);
  db.prepare('UPDATE dna_sources SET html_gz=? WHERE project_id=? AND lead_id=? AND url=?')
    .run(gzipSync('<div style="scale:0">' + email + '</div>'), p, id, url);
  job.finish(new Set([email]));
  const active = db.prepare(`SELECT email FROM lead_website_emails
    WHERE project_id=? AND lead_id=? AND not_seen_at IS NULL`).pluck();
  assert.deepEqual(active.all(p, id), []);
  assert.deepEqual(currentWebsiteEmails(db, lead), []);
  const queued = db.prepare('SELECT 1 FROM confirmed_address_queue WHERE project_id=? AND lead_id=?');
  for (let i = 0; i < 500 && queued.get(p, id); i++) await delay(20);
  assert.equal(queued.get(p, id), undefined);
  assert.deepEqual(active.all(p, id), [large]);
  assert.ok(provenAddress(db, lead, large));
});

test('upgrade verifies each old address against the original and preserves high-id reader citations', async (t) => {
  const { db, p, id, input, lead, save, read } = await fixture(t);
  const other = 'visible@workshop-tools.de';
  const plain = 'plain@workshop-tools.de';
  const fetched = new Date(Date.now() - 86400000).toISOString();
  save(email + ' ' + other);
  saveWebsiteEmails(db, p, id, [{ url: url + 'plain', html: plain }]);
  recordCompanyCheck(db, input);
  db.prepare('UPDATE lead_website_emails SET last_seen_at=NULL WHERE project_id=? AND lead_id=? AND email<>?')
    .run(p, id, email);
  const insert = db.prepare(`INSERT INTO dna_sources(id,project_id,lead_id,kind,url,text,html_gz,content_type,content_hash,fetched_at)
    VALUES(?,?,?,'website',?,?,?,?,'hash',?)`);
  insert.run(42, p, id, url, email + ' ' + other, gzipSync(`<p hidden>${email}</p>${other}`), null, fetched);
  insert.run(43, p, id, url + 'plain', plain, null, 'text/plain', fetched);
  db.exec("DELETE FROM meta WHERE key GLOB 'website_publication_*'");
  installCompanyChecks(db);
  assert.equal(provenAddress(db, lead, email), false);
  assert.equal(read().checked, false);
  assert.equal(addressProof(db, lead)(email), null);
  assert.deepEqual(currentWebsiteEmails(db, lead).map(row => row.email), [other, plain]);
  assert.ok(provenAddress(db, lead, other));
  assert.ok(provenAddress(db, lead, plain));
  assert.deepEqual(db.prepare(`SELECT last_seen_at FROM lead_website_emails
    WHERE project_id=? AND lead_id=? AND not_seen_at IS NULL`).pluck().all(p, id), [fetched, fetched]);
  const source = 10_000_042;
  insert.run(source, p, id, url, page, gzipSync(page), null, fetched);
  const reader = { ...input, method: 'reader' as const, recipients: [other],
    evidence: evidence.map(e => ({ ...e, source_id: source })) };
  assert.ok(recordCompanyCheck(db, reader).checked);
  installCompanyChecks(db);
  assert.ok(read().checked);
});

test('upgrade restores addresses published as email links or Cloudflare codes, not hidden ones', async (t) => {
  const { db, p, id, lead, save } = await fixture(t);
  const linked = 'sales@workshop-tools.de';
  const coded = 'office@workshop-tools.de';
  const hidden = 'secret@workshop-tools.de';
  save(email + ' ' + linked + ' ' + coded + ' ' + hidden);
  const mask = 0x42;
  const hex = Buffer.from([mask, ...Buffer.from(coded).map(c => c ^ mask)]).toString('hex');
  const html = `<p>Contact us</p><a href="mailto:${linked}">Email our sales team</a>
    <a href="/cdn-cgi/l/email-protection#${hex}">[email protected]</a>
    <p style="display:none">${hidden}</p><p>${email}</p>`;
  const fetched = new Date(Date.now() - 86400000).toISOString();
  db.prepare(`INSERT INTO dna_sources(id,project_id,lead_id,kind,url,text,html_gz,content_type,content_hash,fetched_at)
    VALUES(44,?,?,'website',?,?,?,NULL,'hash',?)`).run(p, id, url, 'Contact us', gzipSync(html), fetched);
  db.exec("DELETE FROM meta WHERE key GLOB 'website_publication_*'");
  installCompanyChecks(db);
  assert.deepEqual(currentWebsiteEmails(db, lead).map(row => row.email).sort(), [coded, email, linked].sort());
  assert.ok(provenAddress(db, lead, linked));
  assert.ok(provenAddress(db, lead, coded));
  assert.equal(provenAddress(db, lead, hidden), false);
});

test('a cached classification and a past reader check cannot preserve zero-size evidence', async (t) => {
  const { db, p, id, input, lead, read } = await fixture(t);
  db.prepare("INSERT INTO address_confirmations VALUES (?,?,?,?,1,'Phone')")
    .run(p, id, email, new Date().toISOString());
  db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz,content_type)
    VALUES(?,?,'website',?,?,'hash',?,?,'text/html')`)
    .run(p, id, url, page, new Date().toISOString(), gzipSync(`<p style="font-size:0">${page}</p>`));
  const reader = { ...input, method: 'reader' as const };
  assert.ok(recordCompanyCheck(db, reader).checked);
  db.exec("DELETE FROM meta WHERE key='website_publication_v2'");
  installCompanyChecks(db);
  assert.equal(read().checked, false);
  assert.equal([...currentOwnPages(db, lead).values()][0].text, '');
  assert.throws(() => recordCompanyCheck(db, reader), /quote/i);
});

test('a visible company name cannot prove a country hidden by scale on the same page', async (t) => {
  const { db, p, id, input, save } = await fixture(t);
  save(email);
  const html = evidence[0].quote + '<div style="scale:0">' + evidence[1].quote + '</div>';
  db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz)
    VALUES(?,?,'website',?,?,'hash',?,?)`).run(p, id, url, page, new Date().toISOString(), gzipSync(html));
  assert.throws(() => recordCompanyCheck(db, { ...input, method: 'reader' }), /quote/i);
});

test('a reader cannot clip a denial or a sales destination out of a website sentence', async (t) => {
  const { db, p, id, input, save } = await fixture(t);
  save(email);
  const text = 'Example Workshop makes tools. We have no offices in France. We distribute to France from Paris.';
  db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz)
    VALUES(?,?,'website',?,?,'hash',?,?)`).run(p, id, url, text, new Date().toISOString(), gzipSync(text));
  for (const quote of ['offices in France', 'France', 'We distribute to France from Paris.']) {
    assert.throws(() => recordCompanyCheck(db, {
      ...input, method: 'reader', evidence: [evidence[0], { ...evidence[1], quote }],
    }), /country/, quote);
  }
});

test('upgrade retires untraceable website sightings once and leaves personal proof intact', async (t) => {
  const { db, p, id, input, lead, save, read } = await fixture(t);
  const personal = 'confirmed@workshop-tools.de';
  save(email + ' ' + personal);
  db.prepare("INSERT INTO address_confirmations VALUES (?,?,?,?,1,'Phone')").run(
    p,
    id,
    personal,
    new Date().toISOString(),
  );
  db.prepare(
    `INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
    VALUES(?,?,'website',?,?,'hash',?)`,
  ).run(p, id, url, visibleText('Hi<div hidden>' + email + '</div>'), new Date().toISOString());
  recordCompanyCheck(db, input);
  db.prepare("DELETE FROM meta WHERE key='website_publication_v1'").run();
  installCompanyChecks(db);
  assert.equal(saveStoredWebsiteEmails(db, p, id), 0);
  assert.equal(provenAddress(db, lead, email), false);
  assert.equal(addressProof(db, lead)(email), null);
  assert.equal([...currentOwnPages(db, lead).values()][0].text, '');
  assert.equal(read().checked, false);
  assert.ok(provenAddress(db, lead, personal));
  assert.ok(recordCompanyCheck(db, { ...input, recipients: [personal] }).checked);
  save(email);
  installCompanyChecks(db);
  assert.ok(provenAddress(db, lead, email));
});

test('fallback words remain readable but cannot prove a reader check or an email fact', async (t) => {
  const { db, p, id, lead, save, input } = await fixture(t);
  const html = 'Welcome<div hidden>' + page + '</div>';
  await collectSources(db, p, id, {
    fetchWebsite: async () => ({ url, content: visibleText(html), html, truncated: false }),
  });
  const source = db
    .prepare("SELECT id,text FROM dna_sources WHERE project_id=? AND lead_id=? AND kind='website'")
    .get(p, id) as { id: number; text: string };
  assert.match(source.text, /makes tools/);
  save(email);
  const reader = { ...input, method: 'reader' as const };
  assert.throws(() => recordCompanyCheck(db, reader), /quote/i);
  const dna = toolsAnswer(db, p, id, source.id);
  assert.deepEqual(answersForEmail(db, lead), []);
  assert.deepEqual(firstEmailFacts(db, lead), []);
  assert.deepEqual(
    dnaFacts(db, lead, (text) => text),
    [],
  );
  assert.equal(currentOwnPages(db, lead).get(source.id)?.text, 'Welcome');
  db.prepare(
    'UPDATE dna_sources SET proof_text=NULL,content_type=NULL WHERE project_id=? AND lead_id=? AND id=?',
  ).run(p, id, source.id);
  assert.equal(currentOwnPages(db, lead).get(source.id)?.text, 'Welcome');
  assert.throws(() => recordCompanyCheck(db, { ...input, ...dna }), /quote/);
  const visible = 'Welcome ' + page;
  const collect = (html: string) =>
    collectSources(db, p, id, {
      fetchWebsite: async () => ({ url, content: visibleText(html), html, truncated: false }),
    });
  await collect(visible);
  assert.ok(recordCompanyCheck(db, { ...reader, ...dna }).checked);
  assert.equal(firstEmailFacts(db, lead).length, 1);
  assert.equal(dnaFacts(db, lead, (text) => text).length, 1);
  await collect(html);
  assert.equal(currentCheck(db, lead).checked, false);
  assert.equal(firstEmailFacts(db, lead).length, 0);
});

test('plain text MIME type allows live and stored website addresses without trusting flattened HTML', async (t) => {
  const { db, p, id } = await fixture(t);
  const plain = {
    url,
    content: page + ' ' + email,
    contentType: 'text/plain',
    truncated: false,
    status: 200,
  };
  const live = saveCrawledWebsiteEmails(db, p, id, [{ category: 'home', page: plain }]);
  db.prepare('DELETE FROM lead_website_emails WHERE project_id=? AND lead_id=?').run(p, id);
  await collectSources(db, p, id, { fetchWebsite: async () => plain });
  assert.deepEqual([live, saveStoredWebsiteEmails(db, p, id)], [1, 1]);
  db.prepare('DELETE FROM lead_website_emails WHERE project_id=? AND lead_id=?').run(p, id);
  await collectSources(db, p, id, {
    fetchWebsite: async () => ({ ...plain, contentType: 'text/html' }),
  });
  assert.equal(saveStoredWebsiteEmails(db, p, id), 0);
});

test('manual redirect proof expires on the accepted fetch even for a confirmed recipient', async (t) => {
  const { db, p, id, input, read } = await fixture(t);
  const landing = 'https://de.workshop-tools.de/contact';
  const old = new Date(Date.now() - 29 * 86400000).toISOString();
  db.prepare("INSERT INTO address_confirmations VALUES (?,?,?,?,1,'Phone')").run(
    p,
    id,
    email,
    new Date().toISOString(),
  );
  db.prepare(
    `INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,accepted_for_host)
    VALUES(?,?,'website',?,?,'hash',?,'workshop-tools.de')`,
  ).run(p, id, landing, page, old);
  const redirected = { ...input, evidence: evidence.map((e) => ({ ...e, url: landing })) };
  assert.ok(recordCompanyCheck(db, redirected).checked);
  assert.equal(
    db
      .prepare('SELECT oldest_page_at FROM company_checks WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(p, id),
    old,
  );
  db.prepare(
    "UPDATE dna_sources SET fetched_at=datetime('now','-31 days') WHERE project_id=? AND lead_id=?",
  ).run(p, id);
  assert.throws(() => recordCompanyCheck(db, redirected), /own website/);
  assert.equal(read().checked, false);
});

test('revalidating identical cited text renews the oldest page without renewing the check', async (t) => {
  const { db, p, id, input, save, read } = await fixture(t);
  save(email);
  const collect = () =>
    collectSources(db, p, id, {
      fetchWebsite: async () => ({ url, html: page, content: page, truncated: false }),
    });
  await collect();
  const old = new Date(Date.now() - 29 * 86400000).toISOString();
  db.prepare(
    "UPDATE dna_sources SET fetched_at=? WHERE project_id=? AND lead_id=? AND kind='website'",
  ).run(old, p, id);
  const checked = recordCompanyCheck(db, { ...input, method: 'reader' });
  const oldest = () =>
    db
      .prepare('SELECT oldest_page_at FROM company_checks WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(p, id);
  assert.equal(oldest(), old);
  await collect();
  assert.equal(
    oldest(),
    db
      .prepare(
        "SELECT fetched_at FROM dna_sources WHERE project_id=? AND lead_id=? AND kind='website'",
      )
      .pluck()
      .get(p, id),
  );
  assert.equal(read().checked_at, checked.checked_at);
  assert.ok(read().checked);
});

test('bounce recovery only offers replacements covered by the current check', async (t) => {
  const { db, p, path, createQualifiedLead, admin } = await fixture(t);
  const lead = await createQualifiedLead('Replacement');
  const alt = 'office@company.example';
  db.prepare('UPDATE leads SET company_email=? WHERE project_id=? AND id=?').run(alt, p, lead.id);
  db.prepare("INSERT INTO address_confirmations VALUES (?,?,?,?,1,'Phone')").run(
    p,
    lead.id,
    alt,
    new Date().toISOString(),
  );
  db.prepare(
    "INSERT INTO email_bounces(project_id,lead_id,recipient,source,created_at) VALUES (?,?,?,'SMTP',datetime('now'))",
  ).run(p, lead.id, lead.contact_email);
  db.prepare(
    "INSERT INTO email_suppressions(recipient,reason,created_at) VALUES (?,'Email bounced',datetime('now'))",
  ).run(lead.contact_email);
  const draft = async () =>
    (await admin('get', path + '/' + lead.id + '/email/draft').expect(200)).body;
  const offer = await draft();
  assert.equal(offer.to, '');
  assert.deepEqual(offer.next_addresses, []);
  recordCompanyCheck(db, {
    project_id: p,
    lead_id: lead.id,
    method: 'person',
    checked_by: 1,
    result: 'checked',
    recipients: [alt],
    evidence: evidence.map((e) => ({ ...e, url: lead.website })),
  });
  assert.equal((await draft()).next_addresses[0].email, alt);
});

test('a reader can document a trade name and must quote that name on the page', async (t) => {
  const { db, p, id, input, save } = await fixture(t);
  save(email);
  const quote = 'Oak Tools makes tools';
  db.prepare(
    `INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
    VALUES(?,?,'website',?,?,'hash',?)`,
  ).run(p, id, url, quote + '. ' + evidence[1].quote, new Date().toISOString());
  const check = (name: string, why: string) =>
    recordCompanyCheck(db, {
      ...input,
      method: 'reader',
      evidence: [{ ...evidence[0], quote, other_name: { name, why } }, evidence[1]],
    });
  const why = 'The workshop trades as Oak Tools on its catalogue and invoices.';
  assert.throws(() => check('Oak Tools', ''));
  assert.throws(() => check('Pine Tools', why), /identifies/);
  // A quote cannot turn the end of one token into a standalone trade name.
  assert.throws(() => recordCompanyCheck(db, {
    ...input, method: 'reader',
    evidence: [{ ...evidence[0], quote: 'ak Tools makes tools', other_name: { name: 'Ak Tools', why } }, evidence[1]],
  }), /quote|identifies/);
  assert.deepEqual(check('Oak Tools', why).evidence[0].other_name, { name: 'Oak Tools', why });
});

test('recipient syntax cannot change the delivery mailbox', () => {
  for (const local of ['desk(team)', 'team:desk', 'desk\\team', '"desk"', 'desk\0team'])
    assert.throws(() => assertAddress(local + '@example.org', 'Recipient'), /valid email/);
  assert.equal(assertAddress('desk+team@example.org', 'Recipient'), 'desk+team@example.org');
});

test('an erased address cannot be confirmed by an old composer or reused as proof', async (t) => {
  const { db, admin, createQualifiedLead, path, p } = await fixture(t);
  const company = await createQualifiedLead('Old form');
  const base = path + '/' + company.id;
  const address = company.contact_email;
  await admin('delete', base + '/contact').expect(200);
  await admin('post', base + '/send-gate', {
    action: 'address', email: address, note: 'Old confirmation',
  }).expect(409);
  db.prepare(`INSERT INTO address_confirmations VALUES (?,?,?,datetime('now'),1,'Old writer')`)
    .run(p, company.id, address);
  assert.equal(addressProof(db, company)(address), null);
  db.prepare(`INSERT OR REPLACE INTO lead_website_emails
    (project_id,lead_id,email,source_url,found_at,last_seen_at)
    VALUES(?,?,?,?,datetime('now'),datetime('now'))`).run(p, company.id, address, company.website);
  assert.equal(addressProof(db, company)(address), null);
  const input = {
    project_id: p, lead_id: company.id, checked_by: 1, result: 'checked', method: 'person',
    evidence: evidence.map(e => ({ ...e, url: company.website })), recipients: [address],
  } as const;
  assert.throws(() => recordCompanyCheck(db, { ...input, recipients: [address] }), /address/);
});

test('partial erasure clears shared notes on retained confirmations', async (t) => {
  const { db, p, id } = await fixture(t);
  const gone = 'lee@workshop-tools.de';
  for (const recipient of [gone, email])
    db.prepare(`INSERT INTO address_confirmations VALUES (?,?,?,datetime('now'),1,?)`)
      .run(p, id, recipient, gone + ' and ' + email);
  eraseWebsiteEmails(db, p, id, [{ id: 1, name: 'Lee', email: gone }]);
  const rows = db.prepare('SELECT email,note FROM address_confirmations WHERE project_id=? AND lead_id=?')
    .all(p, id) as { email: string }[];
  assert.deepEqual(rows.map(row => row.email), [email]);
  assert.doesNotMatch(JSON.stringify(rows), /lee@/);
});

test('a later legacy edit in the same second cancels address confirmation', async (t) => {
  const { db, p, id, input } = await fixture(t);
  db.prepare('DELETE FROM lead_field_history WHERE project_id=? AND lead_id=?').run(p, id);
  db.prepare(`INSERT INTO address_confirmations VALUES (?,?,?,'2026-12-01T12:00:00.100Z',1,'Phone')`)
    .run(p, id, email);
  db.prepare(`INSERT INTO lead_field_history
    (project_id,lead_id,field,previous_value,new_value,origin,evidence,source_url,changed_at,changed_by)
    VALUES(?,?,'name','Before','Example Workshop','person','','','2026-12-01T12:00:00.999Z','Manager')`)
    .run(p, id);
  assert.throws(() => recordCompanyCheck(db, input), /address/);
});

test('a cached sighting cannot outweigh withdrawal on a newer page', async (t) => {
  const { db, p, id, input, save, read, lead } = await fixture(t);
  const cached = new Date(Date.now() - 86400000).toISOString();
  save(email);
  recordCompanyCheck(db, input);
  saveWebsiteEmails(db, p, id, [
    { url: url + 'about', html: email, fetched_at: cached }, { url, html: page },
  ]);
  assert.deepEqual(currentWebsiteEmails(db, lead), []);
  assert.equal(read().checked, false);
});

test('newer copies of the same page supersede older copies in a single read', async (t) => {
  const { db, p, id, lead } = await fixture(t);
  saveWebsiteEmails(db, p, id, [
    { url, html: email, fetched_at: new Date(Date.now() - 86400000).toISOString() },
    { url, html: page },
  ]);
  assert.deepEqual(currentWebsiteEmails(db, lead), []);
});

test('check and list require a surviving recipient, even on expiry or deletion', async (t) => {
  const { db, p, id, input, save, read } = await fixture(t);
  const second = 'second@workshop-tools.de';
  save(email + ' ' + second);
  recordCompanyCheck(db, { ...input, recipients: [email, second] });
  const check = (expected: boolean) => {
    assert.equal(read().checked, expected);
    assert.equal(db.prepare('SELECT ' + companyCheckedSql + ' FROM leads l WHERE l.project_id=? AND l.id=?')
      .pluck().get(p, id), Number(expected));
  };
  const expire = db.prepare(`UPDATE lead_website_emails SET last_seen_at=datetime('now','-31 days')
    WHERE project_id=? AND lead_id=? AND email=?`);
  expire.run(p, id, email);
  check(true);
  expire.run(p, id, second);
  check(false);
  save(email + ' ' + second);
  check(true);
  save(second);
  check(true);
  db.prepare('DELETE FROM lead_website_emails WHERE project_id=? AND lead_id=?').run(p, id);
  check(false);
});

test('newest check alone decides with the same indexed SQL for lists, hand-out and detail', async (t) => {
  const { db, p, id, input, read, save, admin, path } = await fixture(t);
  const query = 'SELECT ' + companyCheckedSql + ' FROM leads l WHERE l.project_id=? AND l.id=?';
  const check = async (expected: boolean) => {
    assert.equal(read().checked, expected, read().reason);
    assert.equal(db.prepare(query).pluck().get(p, id), Number(expected));
    for (const filter of ['yes', 'no']) {
      const list = (await admin('get', path + '?company_checked=' + filter).expect(200)).body;
      assert.equal(
        (list.leads ?? list).some((l: { id: number }) => l.id === id),
        expected === (filter === 'yes'),
      );
    }
  };
  await check(false);
  save(email);
  recordCompanyCheck(db, input);
  await check(true);
  recordCompanyCheck(db, input);
  db.prepare(`UPDATE company_checks SET voided_at='today' WHERE project_id=? AND lead_id=?
    AND id=(SELECT max(id) FROM company_checks WHERE project_id=? AND lead_id=?)`).run(p, id, p, id);
  await check(false);
  recordCompanyCheck(db, input);
  db.prepare("UPDATE leads SET name='  EXAMPLE   workshop  ' WHERE project_id=? AND id=?").run(
    p,
    id,
  );
  await check(true);
  const change = (sql: string) =>
    db.prepare('UPDATE company_checks SET ' + sql + ' WHERE project_id=? AND lead_id=?').run(p, id);
  for (const sql of [
    "name='Other'",
    "website_key='other.example'",
    "country='Spain'",
    "checked_at=datetime('now','-31 days')",
    "checked_at='invalid'",
    "voided_at='today'",
  ]) {
    change(sql);
    await check(false);
    recordCompanyCheck(db, input);
    await check(true);
  }
  const run = Number(
    db
      .prepare(
        `INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at)
    VALUES(?,?,'[]','[]','fake','fake','Reader',datetime('now'))`,
      )
      .run(p, id).lastInsertRowid,
  );
  await check(false);
  assert.throws(() => recordCompanyCheck(db, input), /DNA/);
  recordCompanyCheck(db, { ...input, dna_run_id: run, dna_confirmed: true });
  await check(true);
  for (const result of ['failed', 'unclear'] as const) {
    recordCompanyCheck(db, { ...input, result, reason: 'Site unclear.' });
    await check(false);
  }
  assert.match(
    JSON.stringify(db.prepare('EXPLAIN QUERY PLAN ' + query).all(p, id)),
    /company_checks_latest/,
  );
});

test('reader requires fresh, current, same-company website quotes and fresh recipients', async (t) => {
  const { db, p, id, input, save, read } = await fixture(t);
  assert.throws(() => recordCompanyCheck(db, input), /address/);
  save(email, new Date(Date.now() - 31 * 86400000).toISOString());
  assert.throws(() => recordCompanyCheck(db, input), /address/);
  save(email);
  for (const evidence of [
    [],
    input.evidence.slice(1),
    [{ ...input.evidence[0], url: 'https://wrong.example' }, input.evidence[1]],
  ])
    assert.throws(() => recordCompanyCheck(db, { ...input, evidence }));
  const source = Number(
    db
      .prepare(
        `INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
    VALUES(?,?,'website',?,?,'hash',?)`,
      )
      .run(p, id, url, page, new Date().toISOString()).lastInsertRowid,
  );
  const reader = {
    ...input,
    method: 'reader' as const,
    evidence: evidence.map((e) => ({ ...e, source_id: source })),
  };
  assert.throws(
    () =>
      recordCompanyCheck(db, {
        ...reader,
        evidence: [reader.evidence[0], { ...reader.evidence[1], quote: 'We ship to France.' }],
      }),
    /country/,
  );
  recordCompanyCheck(db, reader);
  assert.equal(read().checked, true);
  const dna = db
    .prepare(
      `INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at)
    VALUES(?,?,'[]','[]','fake','fake','Reader',datetime('now'))`,
    )
    .run(p, id);
  const dna_run_id = Number(dna.lastInsertRowid);
  const answers =
    db.prepare(`INSERT INTO dna_answers(run_id,question_id,question_key,answer,found,evidence_json)
    VALUES(?,1,'work','Tools',1,?)`);
  answers.run(dna_run_id, JSON.stringify([{ source_id: source, quote: 'unsubstantiated' }]));
  const reviewed = { ...reader, dna_run_id, dna_confirmed: true };
  assert.throws(() => recordCompanyCheck(db, reviewed), /quote/);
  db.prepare('UPDATE dna_answers SET evidence_json=? WHERE run_id=?').run(
    JSON.stringify([{ source_id: source, quote: 'makes tools' }]),
    dna_run_id,
  );
  // A list may stand beside a website quote, but proves nothing alone.
  const list = Number(
    db
      .prepare(
        `INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
    VALUES(?,?,'list','','Activity: tools','list',?)`,
      )
      .run(p, id, new Date().toISOString()).lastInsertRowid,
  );
  const cite = (...items: { source_id: number; quote: string }[]) =>
    db.prepare('UPDATE dna_answers SET evidence_json=? WHERE run_id=?').run(JSON.stringify(items), dna_run_id);
  const listed = { source_id: list, quote: 'Activity: tools' };
  cite(listed);
  assert.throws(() => recordCompanyCheck(db, reviewed), /DNA sources/);
  cite(listed, { source_id: source, quote: 'not on the page' });
  assert.throws(() => recordCompanyCheck(db, reviewed), /quote/);
  cite(listed, { source_id: source, quote: 'makes tools' });
  recordCompanyCheck(db, reviewed);
  assert.equal(read().checked, true);
  assert.throws(() =>
    recordCompanyCheck(db, {
      ...reviewed,
      evidence: reader.evidence.map((e) => ({ ...e, quote: 'Missing quote' })),
    }),
  );
  for (const sql of [
    "kind='capture'",
    "kind='website',superseded_at='now'",
    "superseded_at=NULL,fetched_at=datetime('now','-32 days')",
  ]) {
    db.prepare('UPDATE dna_sources SET ' + sql + ' WHERE project_id=? AND lead_id=? AND id=?').run(
      p,
      id,
      source,
    );
    assert.throws(() => recordCompanyCheck(db, reviewed));
    assert.equal(read().checked, false);
  }
});

// Older DNA quoted pages before HTML codes were decoded (P&#038;I) or while hidden text was kept.
// A person's check must accept the same words and say plainly when the DNA needs a new run.
test('a person check accepts DNA quotes with HTML codes and says when the DNA must run again', async (t) => {
  const { db, p, id, input, save, read } = await fixture(t);
  save(email);
  const source = Number(
    db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
      VALUES(?,?,'website',?,?,'hash',?)`)
      .run(p, id, url, page + ' Marine Hull and P&I cover. We’re excited to help.', new Date().toISOString())
      .lastInsertRowid,
  );
  const reviewed = { ...input, ...toolsAnswer(db, p, id, source) };
  const cite = (quote: string) =>
    db.prepare('UPDATE dna_answers SET evidence_json=? WHERE run_id=?')
      .run(JSON.stringify([{ source_id: source, quote }]), reviewed.dna_run_id);
  cite('Marine Hull and P&#038;I cover. We&rsquo;re excited');
  recordCompanyCheck(db, reviewed);
  assert.equal(read().checked, true);
  cite('Your browser does not support the video tag.');
  assert.throws(
    () => recordCompanyCheck(db, reviewed),
    /The latest DNA quotes words that are not on a page of the website read in the last 30 days\. Run the DNA again/,
  );
});

test('a reader check says its quote must be copied from a current page', async (t) => {
  const { db, p, id, input, save } = await fixture(t);
  save(email);
  const source = Number(
    db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
      VALUES(?,?,'website',?,?,'hash',?)`).run(p, id, url, page, new Date().toISOString()).lastInsertRowid,
  );
  const reader = {
    ...input,
    method: 'reader' as const,
    evidence: evidence.map((e) => ({ ...e, source_id: source })),
  };
  const notCurrent = /That quote is not on a page of the company’s website read in the last 30 days/;
  assert.throws(
    () => recordCompanyCheck(db, {
      ...reader,
      evidence: [{ ...reader.evidence[0], quote: 'https://workshop-tools.de/contact/' }, reader.evidence[1]],
    }),
    notCurrent,
  );
  db.prepare("UPDATE dna_sources SET fetched_at=datetime('now','-40 days') WHERE id=?").run(source);
  assert.throws(() => recordCompanyCheck(db, reader), notCurrent);
});

test('only a failing quote is decoded: page text, inherited names and encoded marks prove nothing new', async (t) => {
  // The shared matcher keeps its exact rule for every other caller.
  assert.equal(quoteMatchesSource('P&#038;I Specialty', 'Marine Hull and P&I Specialty Lines'), false);
  // A page that shows the characters "&#57;" does not say "9".
  assert.equal(quoteMatchesSource('ISO 9001 certified', 'We are ISO &#57;001 certified'), false);
  assert.equal(quoteMatchesSource('function Object', '&constructor;'), false);
  assert.equal(quoteMatchesSource('&constructor; page', 'A &constructor; page'), true);
  const { db, p, id } = await fixture(t);
  db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
    VALUES(?,?,'website',?,?,'hash',?)`)
    .run(p, id, url, page + ' Write to desk@workshop-tools.de or sales@workshop-tools.de today. Marine Hull and P&I cover. Our P&#038;I desk is literal.', new Date().toISOString());
  const lead = db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(p, id) as import('../shared/types').Lead;
  const find = quoteFinder(db, lead);
  // Marks written as HTML codes are still marks, and marks alone are no evidence.
  assert.equal(find('[redacted] &#91;redacted&#93;'), undefined);
  assert.equal(find('&#91;email&#93; &#91;email&#93;'), undefined);
  assert.ok(find('Example Workshop makes tools'));
  assert.ok(find('Marine Hull and P&#038;I cover'));
  // A page that really shows the codes still matches a quote of them as written.
  assert.ok(find('Our P&#038;I desk is literal'));
  assert.equal(find('ISO &#57;001 certified'), undefined);
});

function toolsAnswer(db: DB, p: number, id: number, source: number) {
  const run = Number(db.prepare(`INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at)
    VALUES(?,?,'[]','[]','fake','fake','Reader',datetime('now'))`).run(p, id).lastInsertRowid);
  db.prepare(`INSERT INTO dna_answers(run_id,question_id,question_key,answer,found,evidence_json)
    VALUES(?,1,'work','Tools',1,?)`).run(run, JSON.stringify([{ source_id: source, quote: 'makes tools' }]));
  return { dna_run_id: run, dna_confirmed: true };
}

test('the reader and manual DNA check expire with the oldest page actually used', async (t) => {
  const { db, p, id, save, input, read } = await fixture(t);
  save(email);
  const old = new Date(Date.now() - 29 * 86400000).toISOString();
  const insert = db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
    VALUES(?,?,'website',?,?,'hash',?)`);
  const source = Number(insert.run(p, id, url, evidence[0].quote, old).lastInsertRowid);
  const country = Number(insert.run(p, id, url + 'office', evidence[1].quote, new Date().toISOString()).lastInsertRowid);
  const checkExpiry = () => {
    const oldest = db.prepare(`SELECT oldest_page_at FROM company_checks
      WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1`).pluck().get(p, id);
    assert.equal(oldest, old);
    assert.ok(read().checked);
    db.prepare(`UPDATE company_checks SET oldest_page_at=datetime('now','-31 days')
      WHERE project_id=? AND lead_id=?`).run(p, id);
    assert.equal(read().checked, false);
    assert.equal(db.prepare('SELECT ' + companyCheckedSql + ' FROM leads l WHERE l.project_id=? AND l.id=?')
      .pluck().get(p, id), 0);
  };
  const reader = recordCompanyCheck(db, {
    ...input, method: 'reader', evidence: [evidence[0], { ...evidence[1], url: url + 'office' }],
  });
  assert.deepEqual(reader.evidence.map(e => e.source_id), [source, country]);
  checkExpiry();
  assert.ok(recordCompanyCheck(db, input).checked);
  assert.equal(db.prepare(`SELECT oldest_page_at FROM company_checks
    WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1`).pluck().get(p, id), null);
  const reviewed = { ...input, ...toolsAnswer(db, p, id, source) };
  recordCompanyCheck(db, reviewed);
  checkExpiry();
  db.prepare("UPDATE dna_sources SET superseded_at='retired' WHERE project_id=? AND lead_id=? AND id=?")
    .run(p, id, source);
  const replacement = insert.run(p, id, url + 'new', page, new Date().toISOString()).lastInsertRowid;
  assert.ok(recordCompanyCheck(db, reviewed).checked);
  assert.deepEqual(JSON.parse(db.prepare(`SELECT dna_page_ids_json FROM company_checks
    WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1`).pluck().get(p, id) as string), [replacement]);
  db.prepare('DELETE FROM dna_sources WHERE project_id=? AND lead_id=? AND id=?').run(p, id, replacement);
  assert.equal(read().checked, false);
});

test('only a stored accepted redirect supplies both page and address proof', async (t) => {
  const { db, p, id, input, read, lead } = await fixture(t);
  const landing = 'https://de.workshop-tools.de/contact';
  const source = Number(db.prepare(`INSERT INTO dna_sources
    (project_id,lead_id,kind,url,html_gz,text,content_hash,fetched_at,accepted_for_host)
    VALUES(?,?,'website',?,?,?,'hash',?,'other.de')`)
    .run(p, id, landing, gzipSync(page + ' ' + email), page, new Date().toISOString()).lastInsertRowid);
  const redirected = { ...input, evidence: evidence.map(e => ({ ...e, url: landing, source_id: source })) };
  assert.equal(saveStoredWebsiteEmails(db, p, id), 0);
  assert.throws(() => recordCompanyCheck(db, redirected), /own website/);
  db.prepare("UPDATE dna_sources SET accepted_for_host='workshop-tools.de' WHERE project_id=? AND lead_id=? AND id=?")
    .run(p, id, source);
  assert.equal(saveStoredWebsiteEmails(db, p, id), 1);
  assert.ok(provenAddress(db, lead, email));
  const reviewed = { ...redirected, ...toolsAnswer(db, p, id, source) };
  assert.ok(recordCompanyCheck(db, reviewed).checked);
  assert.ok(recordCompanyCheck(db, { ...reviewed, method: 'reader' }).checked);
  assert.equal(outreachAddresses(db, lead).target?.email, email);
  db.prepare("UPDATE dna_sources SET accepted_for_host='' WHERE project_id=? AND lead_id=? AND id=?")
    .run(p, id, source);
  assert.equal(provenAddress(db, lead, email), false);
  assert.equal(read().checked, false);
});

test('the composer only suggests a still-proven address in the latest valid check', async (t) => {
  const { db, p, id, save, lead, input } = await fixture(t);
  const second = 'info@workshop-tools.de';
  const target = () => outreachAddresses(db, lead).target?.email;
  save(email + ' ' + second);
  assert.equal(target(), undefined);
  recordCompanyCheck(db, { ...input, recipients: [second] });
  assert.equal(target(), second);
  recordCompanyCheck(db, { ...input, recipients: [email, second] });
  for (const stamp of [null, new Date(Date.now() - 31 * 86400000).toISOString()]) {
    db.prepare('UPDATE lead_website_emails SET last_seen_at=? WHERE project_id=? AND lead_id=? AND email=?')
      .run(stamp, p, id, email);
    assert.equal(target(), second);
    assert.equal(outreachAddresses(db, lead).usable.find(item => item.email === email)?.confirmed, false);
  }
  recordCompanyCheck(db, { ...input, result: 'unclear' });
  assert.equal(target(), undefined);
});

test('only a successful reread of the source page can withdraw website proof', async (t) => {
  const { db, p, id, lead, input, save, read } = await fixture(t);
  const active = () => currentWebsiteEmails(db, lead).map((r) => r.email);
  const batch = addressBatch(db);
  const available = (expected: boolean) => {
    while (batch()) {
      /* drain the fixture queue */
    }
    const confirmed = !!db
      .prepare('SELECT 1 FROM confirmed_address_leads WHERE project_id=? AND lead_id=?')
      .get(p, id);
    assert.equal(confirmed, expected);
    assert.equal(outreachAddresses(db, lead).target?.email, expected ? email : undefined);
  };
  const cached = new Date(Date.now() - 32 * 86400000).toISOString();
  saveWebsiteEmails(db, p, id, [{ url: url + '?contact', html: email, fetched_at: cached }]);
  assert.throws(() => recordCompanyCheck(db, input), /address/);
  save(email);
  recordCompanyCheck(db, input);
  available(true);
  save('');
  save('<html><head></head><body>  </body></html>');
  save('<!-- nothing here -->');
  saveWebsiteEmails(db, p, id, [{ url, html: page, status: 503 }]);
  saveWebsiteEmails(db, p, id, [{ url: url + 'news', html: page }]);
  assert.deepEqual(active(), [email]);
  saveWebsiteEmails(db, p, id, [
    { url, html: page },
    { url: url + 'team', html: email },
  ]);
  assert.deepEqual(active(), [email]);
  saveWebsiteEmails(db, p, id, [{ url: url + 'team', html: page }]);
  assert.deepEqual(active(), []);
  available(false);
  assert.equal(read().checked, false);
  save(email);
  assert.equal(outreachAddresses(db, lead).target, null);
  assert.deepEqual(active(), [email]);
  recordCompanyCheck(db, input);
  available(true);
  eraseWebsiteEmails(db, p, id);
  assert.doesNotMatch(
    JSON.stringify(
      db.prepare('SELECT * FROM company_checks WHERE project_id=? AND lead_id=?').all(p, id),
    ),
    /@workshop/,
  );
  assert.equal(read().checked, false);
});

test('person checks require live membership, matching identity and explicit confirmation. Locked Sales sees no address', async (t) => {
  const { admin, bda, sales, path, id, lead, read, db, p } = await fixture(t);
  const base = path + '/' + id;
  const input = {
    revision: lead.revision,
    name: lead.name,
    website: lead.website,
    country: lead.country,
    dna_run_id: null,
    evidence,
    recipients: [email],
    note: 'Confirmed by phone.',
  };
  await sales('post', base + '/company-check', input).expect(403);
  await bda('post', base + '/company-check', { ...input, name: 'Another' }).expect(409);
  await bda('post', base + '/company-check', input).expect(201);
  assert.equal(read().checked, true);
  assert.doesNotMatch(
    JSON.stringify((await sales('get', base).expect(200)).body.company_check),
    /@workshop/,
  );
  assert.match(
    JSON.stringify((await admin('get', base).expect(200)).body.company_check),
    /@workshop/,
  );
  db.prepare("UPDATE leads SET name='Replacement' WHERE project_id=? AND id=?").run(p, id);
  assert.equal(read().checked, false);
  assert.equal(
    db
      .prepare('SELECT count(*) FROM address_confirmations WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(p, id),
    0,
  );
  assert.equal(
    db
      .prepare('SELECT count(*) FROM address_confirmation_history WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(p, id),
    1,
  );
  eraseWebsiteEmails(db, p, id);
  assert.equal(
    db
      .prepare('SELECT count(*) FROM address_confirmation_history WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(p, id),
    0,
  );
  db.prepare('UPDATE leads SET contacts_erased_at=? WHERE project_id=? AND id=?').run(
    new Date().toISOString(),
    p,
    id,
  );
  await bda('post', base + '/company-check', {
    ...input,
    name: 'Replacement',
    recipients: ['gone@workshop-tools.de'],
  }).expect(409);
  assert.equal(
    db
      .prepare('SELECT count(*) FROM address_confirmations WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(p, id),
    0,
  );
});

test('a settled score survives an ordinary edit but expires with a changed identity', async (t) => {
  const { db, p, id, admin, lead, path, save, input, read } = await fixture(t);
  db.prepare(
    "UPDATE leads SET status='QUALIFIED',score=87,qualified_revision=revision,reviewed=1 WHERE project_id=? AND id=?",
  ).run(p, id);
  save(email);
  recordCompanyCheck(db, input);
  const edit = (country: string, revision: number) =>
    admin('put', path + '/' + id, {
      name: lead.name,
      website: lead.website,
      contact_email: email,
      country,
      notes: 'Updated notes',
      revision,
    }).expect(200);
  const load = () =>
    db
      .prepare('SELECT qualified_revision,revision,reviewed FROM leads WHERE project_id=? AND id=?')
      .get(p, id) as { qualified_revision: number | null; revision: number; reviewed: number };
  await edit(lead.country, lead.revision);
  assert.equal(read().checked, true);
  assert.equal(load().qualified_revision, load().revision);
  await edit('Germany', load().revision);
  assert.equal(read().checked, false);
  assert.equal(load().qualified_revision, null);
  assert.equal(load().reviewed, 0);
});

test('both stage writers accept a current qualification without a company check', async (t) => {
  const { db, p, id, adminId, read } = await fixture(t);
  db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(p);
  db.prepare(
    "UPDATE leads SET status='QUALIFIED',latest_run_id=1,training_version=1,qualified_revision=revision,score=90 WHERE project_id=? AND id=?",
  ).run(p, id);
  const opts = {
    projectId: p,
    leadId: id,
    user: { id: adminId, name: 'Manager', role: 'admin' as const },
  };
  assert.equal(read().checked, false);
  assert.ok(markQualified(db, opts));
  assert.equal(currentStage(db, p, id), 'QUALIFIED');
  assert.equal(markQualified(db, opts), false);
  moveStage(db, { ...opts, from: 'QUALIFIED', to: 'CONTACTED' });
  assert.equal(markQualified(db, opts), false);
  assert.equal(currentStage(db, p, id), 'CONTACTED');
  moveStage(db, { ...opts, from: 'CONTACTED', to: 'NEW' });
  moveStage(db, { ...opts, from: 'NEW', to: 'QUALIFIED' });
  assert.equal(currentStage(db, p, id), 'QUALIFIED');
  assert.equal(read().checked, false);
});

test('composer and scheduled mail recheck approval, score and recipient even with a Manager exception', async (t) => {
  const f = await createFixture();
  t.after(f.dispose);
  const l = await f.createQualifiedLead('Scheduled Workshop');
  const p = f.proj.id,
    id = l.id;
  const mail = '/projects/' + p + '/leads/' + id + '/email';
  const doc = { to: l.contact_email, subject: 'Tooling', html: '<p>May we talk?</p>' };
  const update = (sql: string) =>
    f.db.prepare('UPDATE leads SET ' + sql + ' WHERE project_id=? AND id=?').run(p, id);
  const [reviewed] = await previewMessage(f.admin, mail, doc);
  const slot = defaultSendLaterSlot(f.getNow(), 'Germany');
  await f
    .admin('post', mail + '/schedule', { ...doc, reviewed: [reviewed], scheduled_for: slot.iso })
    .expect(201);
  update('qualified_revision=NULL');
  assert.match(
    (await f.admin('post', mail, { ...doc, reviewed }).expect(409)).body.error,
    /score/i,
  );
  update("country='Spain'");
  update('market_score_exception=1');
  assert.match(
    (await f.admin('post', mail, { ...doc, reviewed }).expect(409)).body.error,
    /check|confirm/i,
  );
  assert.equal(
    f.db
      .prepare('SELECT delivery_approval FROM scheduled_emails WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(p, id),
    null,
  );
  assert.equal(f.sent.length, 0);
});

test('changing identity drops untouched generated mail, keeps edits for review and clears sequence approval', async (t) => {
  const f = await createFixture();
  t.after(f.dispose);
  const {
    db,
    admin,
    adminId,
    proj: { id: p },
  } = f;
  const company = await f.createQualifiedLead('Draft Workshop');
  const id = company.id;
  const doc = {
    subject: 'Sample',
    html: '<p>How are you?</p>',
    to: company.contact_email,
    preview_text: '',
  };
  const save = (revision: number, subject = doc.subject) =>
    admin('put', '/projects/' + p + '/leads/' + id + '/email/draft', {
      ...doc,
      subject,
      revision,
    }).expect(200);
  const draft = () =>
    db
      .prepare('SELECT * FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?')
      .get(p, id, adminId) as
      { document_json: string; ai_unapproved: number; approval_hash: string | null } | undefined;
  const change = (name: string) =>
    db.prepare('UPDATE leads SET name=? WHERE project_id=? AND id=?').run(name, p, id);
  const funnel = db
    .prepare(
      "INSERT INTO funnels(project_id,name,steps_json,created_at,created_by) VALUES(?,'Sequence','[]','now','Manager')",
    )
    .run(p);
  db.prepare(
    `INSERT INTO funnel_enrollments(project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,
    next_send_at,created_at,updated_at,delivery_approval,approved_step) VALUES(?,?,?,?,1,1,?,'Manager',1,'now','now','token',0)`,
  ).run(p, funnel.lastInsertRowid, id, doc.to, adminId);
  recordGeneration(db, p, id, adminId, 'draft-ai', doc, {
    removed_banned_phrases: [],
    flagged_numbers: [],
  });
  await save(0);
  change('First change');
  assert.equal(draft(), undefined);
  await admin('put', '/projects/' + p + '/leads/' + id + '/email/draft', {
    ...doc, preview_text: 'A hand-written preview', revision: 0,
  }).expect(200);
  change('Preview only');
  assert.match(draft()!.document_json, /hand-written preview/);
  db.prepare('DELETE FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?').run(p, id, adminId);
  assert.deepEqual(
    db
      .prepare(
        'SELECT delivery_approval,approved_step FROM funnel_enrollments WHERE project_id=? AND lead_id=?',
      )
      .get(p, id),
    { delivery_approval: null, approved_step: null },
  );
  await save(0, 'Edited subject');
  db.prepare(
    "UPDATE email_drafts SET ai_unapproved=0,approval_hash='ok',ai_approved_at='now' WHERE project_id=? AND lead_id=?",
  ).run(p, id);
  change('Second change');
  assert.match(draft()!.document_json, /Edited subject/);
  assert.equal(draft()!.ai_unapproved, 1);
  assert.equal(draft()!.approval_hash, null);
});

test('check history is scoped, never copied with company fields, safe in archives and removed with the company', async (t) => {
  const { db, dir, p, id, admin, adminId, read, save } = await fixture(t);
  save(email);
  const address = 'only-in-proof@workshop-tools.de';
  const other = (await admin('post', '/projects', { name: 'Other workspace' }).expect(201)).body;
  const lead = (
    await admin('post', '/projects/' + other.id + '/leads', {
      name: 'Example Workshop',
      country: 'France',
      website: url,
    }).expect(201)
  ).body;
  db.prepare(
    `INSERT INTO address_confirmations(project_id,lead_id,email,confirmed_at,confirmed_by,note)
    VALUES(?,?,?,?,?,'By phone')`,
  ).run(p, id, address, new Date().toISOString(), adminId);
  recordCompanyCheck(db, {
    project_id: p,
    lead_id: id,
    result: 'checked',
    method: 'person',
    checked_by: adminId,
    recipients: [address, email],
    evidence: [...evidence, { field: 'address', url, quote: address }],
  });
  assert.equal(read().checked, true);
  assert.equal(currentCheck(db, lead).checked, false);
  assert.throws(() => currentCheck(db, { project_id: other.id, id }), /not found/);
  db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
    VALUES(?,?,'website',?,?,'hash',datetime('now'))`).run(p, id, url, page + ' ' + email);
  db.prepare(`INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by)
    VALUES(?,1,1,'{}',datetime('now'),'Manager')`).run(p);
  db.prepare(`INSERT INTO qualification_runs(project_id,lead_id,training_version,lead_revision,
    result_json,evidence_json,provider,model,created_at,created_by)
    VALUES(?,?,1,1,?,?,'fake','fake',datetime('now'),'Manager')`)
    .run(p, id, JSON.stringify({ summary: email }), JSON.stringify([{ content: email }]));
  const { exportAll } = await import('../server/workspace-export');
  const zip = unzipSync(fs.readFileSync(path.join(dir, 'exports', exportAll(db, dir).file_name)));
  assert.match(strFromU8(zip['company_checks.csv']), /checked/);
  for (const bytes of Object.values(zip))
    assert.doesNotMatch(strFromU8(bytes), /only-in-proof|desk@workshop-tools/);
  assert.match(strFromU8(zip['dna_sources.csv']), /Example Workshop makes tools/);
  assert.equal(db.prepare('SELECT text FROM dna_sources WHERE project_id=? AND lead_id=?').pluck().get(p, id),
    page + ' ' + email);
  db.prepare(`INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause)
    VALUES(?,?,'NEW','QUALIFIED','QA',datetime('now'),'person')`).run(p, id);
  const open = unzipSync(fs.readFileSync(path.join(dir, 'exports', exportAll(db, dir).file_name)));
  for (const name of ['dna_sources.csv', 'qualification_runs.csv'])
    assert.match(strFromU8(open[name]), /desk@workshop-tools/);
  db.prepare('DELETE FROM qualification_runs WHERE project_id=? AND lead_id=?').run(p, id);
  db.prepare('DELETE FROM leads WHERE project_id=? AND id=?').run(p, id);
  assert.equal(
    db.prepare('SELECT 1 FROM company_checks WHERE project_id=? AND lead_id=?').get(p, id),
    undefined,
  );
});

test('a corrected name or country keeps the pages of the same website, a new website does not', async (t) => {
  const { db, p, id, save, input, read } = await fixture(t);
  save(email);
  const source = Number(
    db
      .prepare(
        `INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
    VALUES(?,?,'website',?,?,'hash',?)`,
      )
      .run(p, id, url, page.replaceAll('France', 'Germany'), new Date().toISOString())
      .lastInsertRowid,
  );
  recordCompanyCheck(db, input);
  db.prepare("UPDATE leads SET country='Germany' WHERE project_id=? AND id=?").run(p, id);
  assert.equal(read().checked, false);
  recordCompanyCheck(db, {
    ...input,
    method: 'reader',
    checked_by: undefined,
    evidence: [
      { ...evidence[0], source_id: source },
      { field: 'country', url, quote: 'Our headquarters are in Germany.', source_id: source },
    ],
  });
  assert.equal(read().checked, true, read().reason);
  db.prepare(
    "UPDATE leads SET website='https://other-tools.de/',website_key='other-tools.de' WHERE project_id=? AND id=?",
  ).run(p, id);
  const kept = db.prepare('SELECT superseded_at FROM dna_sources WHERE id=?').pluck().get(source);
  assert.ok(kept);
  assert.equal(read().checked, false);
});
