import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import {
  companyBrand,
  companyLogo,
  mergeCompanyBrands,
  refreshCompanyBrand,
  removeCompanyLogo,
  startBrandCheck,
} from '../server/company-brand-store';
import type { BrandRequest } from '../server/company-brand';
import { leadEmailEvidence } from '../server/compose';
import { companyTone } from '../server/dna';
import { installDnaSchema } from '../server/dna-schema';
import { hash, now, type DB } from '../server/database';
import type { WebsitePage } from '../server/network';
import type { Lead, Project } from '../shared/types';

const svg = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="40" height="40" fill="${fill}"/><circle cx="60" cy="20" r="12" fill="${fill}"/></svg>`;
const page = (logo: string) =>
  `<html><head><style>body{background:#fff;font-family:Inter} a{color:#176358}</style></head><body><header><a href="/">${logo}</a></header><p>We keep pumps running, plain and simple.</p></body></html>`;
const quote = 'We keep pumps running, plain and simple.';
const site = 'https://acme.example/';
const none: BrandRequest = async () => null;

async function workspace(t: TestContext, home: () => string) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-brand-'));
  const inputs: { system: string; input: Record<string, unknown> }[] = [];
  const generate: Generate = async (_config, system, input) => {
    inputs.push({ system, input: input as Record<string, unknown> });
    const { questions, sources } = input as { questions?: { key: string }[]; sources?: string };
    if (!questions) return {};
    const id = Number(/<source id="(\d+)" kind="website"/.exec(sources ?? '')?.[1]);
    return {
      answers: questions.map(({ key }) => ({
        key,
        answer: key === 'tone' ? 'Plain and friendly. Call Hannah Weber on 02079460999 or t.me/hannahw' : 'They service pumps.',
        found: true,
        evidence: [{ source_id: id, quote }],
      })),
    };
  };
  const { app, db, secrets } = createApp({
    dataDir,
    runJobs: false,
    generate,
    fetchWebsite: async (url: string) =>
      ({ url, title: 'Acme', content: quote, truncated: false, html: home(), status: 200 }) satisfies WebsitePage,
    fetchText: async () => '',
  });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const agent = request.agent(app);
  let csrf = '';
  const call = (method: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) => {
    const r = agent[method]('/api' + url).set('X-Requested-With', 'Innovista').set('X-CSRF-Token', csrf);
    return body ? r.send(body) : r;
  };
  csrf = (
    await call('post', '/auth/setup', { username: 'brand-admin', name: 'Admin', password: 'Disposable-Brand-2026!' }).expect(201)
  ).body.csrf_token;
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('api_key',?)").run(secrets.encrypt('offline'));
  const projectId = (await call('post', '/projects', { name: 'Brand test' }).expect(201)).body.id as number;
  const leadId = (
    await call('post', `/projects/${projectId}/leads`, {
      name: 'Acme Pumps', website: site, contact_name: 'Hannah Weber', contact_email: 'hannah@acme.example',
    }).expect(201)
  ).body.id as number;
  const lead = () => db.prepare('SELECT * FROM leads WHERE id=?').get(leadId) as Lead;
  return { db, call, inputs, projectId, leadId, lead, base: `/projects/${projectId}/leads/${leadId}` };
}

/** Stores a home page the way the DNA check does. */
function storeHome(db: DB, project: number, lead: number, html: string, url = site) {
  db.prepare("UPDATE dna_sources SET superseded_at=? WHERE lead_id=? AND kind='website'").run(now(), lead);
  db.prepare(
    `INSERT INTO dna_sources(project_id,lead_id,kind,url,title,page_kind,html_gz,text,content_hash,fetched_at)
     VALUES(?,?,'website',?,'Home','home',?,?,?,?)`,
  ).run(project, lead, url, zlib.gzipSync(html), quote, hash(html + url), now());
}

test('one DNA check saves the brand and tone, and a wrong logo can be removed for good', async (t) => {
  let logo = svg('#176358');
  const w = await workspace(t, () => page(logo));
  const run = await w.call('post', w.base + '/dna', {}).expect(200);
  assert.equal(w.inputs.length, 1, 'tone must not cost a separate AI call');
  const { brand } = run.body;
  assert.deepEqual([brand.logo.width, brand.logo.light, brand.theme, brand.fonts.body], [320, false, 'light', 'Inter']);
  assert.deepEqual(brand.colours, ['#176358']);

  const image = await w.call('get', w.base + '/dna/logo').expect(200);
  assert.equal(image.headers['content-type'], 'image/png');
  assert.equal(image.headers['x-content-type-options'], 'nosniff');
  assert.match(image.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(image.body.subarray(1, 4).toString(), 'PNG');

  // A page left open must not remove a logo it never showed.
  await w.call('delete', w.base + '/dna/logo?v=aaaaaaaaaaaa').expect(409);
  const removed = await w.call('delete', w.base + '/dna/logo?v=' + brand.logo.version).expect(200);
  assert.equal(removed.body.brand.logo, null);
  assert.equal(removed.body.brand.logo_removed, true);
  await w.call('get', w.base + '/dna/logo').expect(404);
  await w.call('delete', w.base + '/dna/logo').expect(404);
  assert.equal(
    w.db.prepare("SELECT COUNT(*) FROM audit_events WHERE action='lead.logo_removed'").pluck().get(), 1,
  );

  // The next check finds the same picture again and leaves it out.
  assert.equal((await w.call('post', w.base + '/dna', {}).expect(200)).body.brand.logo, null);
  logo = svg('#1d4ed8');
  assert.equal((await w.call('post', w.base + '/dna', {}).expect(200)).body.brand.logo.width, 320);
  assert.ok((await w.call('get', w.base + '/dna').expect(200)).body.brand.logo);
});

test('tone goes to the email separately, without contact details, and never as a fact', async (t) => {
  const w = await workspace(t, () => page(svg('#176358')));
  await w.call('post', w.base + '/dna', {}).expect(200);
  const tone = companyTone(w.db, w.lead());
  assert.match(tone, /Plain and friendly/);
  assert.doesNotMatch(tone, /Hannah|Weber|0207|t\.me/);
  const project = w.db.prepare('SELECT * FROM projects WHERE id=?').get(w.projectId) as Project;
  const evidence = leadEmailEvidence(w.db, project, w.lead());
  assert.equal(evidence.recipient_tone, tone);
  assert.doesNotMatch(JSON.stringify(evidence.profile), /Plain and friendly/);
  // The answers and the tone share one read of the company's pages.
  const prepare = w.db.prepare;
  let reads = 0;
  w.db.prepare = function (this: DB, sql: string) {
    if (/\bFROM\s+dna_sources\b/i.test(sql) && /\bkind\s*=\s*'website'/i.test(sql)) reads++;
    return prepare.call(this, sql);
  } as typeof prepare;
  leadEmailEvidence(w.db, project, w.lead());
  w.db.prepare = prepare;
  assert.equal(reads, 1);
  const age = w.db.prepare("UPDATE dna_sources SET fetched_at=? WHERE kind='website' AND superseded_at IS NULL");
  age.run(new Date(Date.now() - 45 * 86_400_000).toISOString());
  assert.equal(companyTone(w.db, w.lead()), '', 'a page read long ago');
  age.run(now());
  assert.equal(companyTone(w.db, { ...w.lead(), website: 'https://new.example/' }), '');
  w.db.prepare("UPDATE dna_answers SET found=0 WHERE question_key='tone'").run();
  assert.equal(companyTone(w.db, w.lead()), '');
  assert.doesNotMatch(JSON.stringify(evidence), /page_url/);
  assert.ok(!('recipient_tone' in leadEmailEvidence(w.db, project, w.lead())));
});

test('a brand that cannot be read never fails the DNA check', async (t) => {
  const w = await workspace(t, () => page(svg('#176358')));
  w.db.exec('DROP TABLE company_brands');
  const error = t.mock.method(console, 'error', () => undefined);
  await refreshCompanyBrand(w.db, w.projectId, w.leadId, none);
  storeHome(w.db, w.projectId, w.leadId, page(svg('#176358')));
  await refreshCompanyBrand(w.db, w.projectId, w.leadId, none);
  assert.equal(error.mock.callCount(), 1);
});

test('a failed download keeps the saved logo, a changed website drops it', async (t) => {
  const w = await workspace(t, () => '');
  const html = page('<img class="logo" src="/logo.png">');
  storeHome(w.db, w.projectId, w.leadId, html);
  const refresh = (get: BrandRequest) => refreshCompanyBrand(w.db, w.projectId, w.leadId, get);
  await refresh(async (_url, kind) => (kind === 'image' ? Buffer.from(svg('#176358')) : null));
  assert.ok(companyLogo(w.db, w.lead()));
  await refresh(none);
  assert.ok(companyLogo(w.db, w.lead()));
  await refresh(async () => {
    throw new Error('offline');
  });
  assert.ok(companyLogo(w.db, w.lead()));

  // Removed while a check is running: the finished check must not bring it back.
  await refresh(async (_url, kind) => {
    if (kind !== 'image') return null;
    if (companyLogo(w.db, w.lead())) removeCompanyLogo(w.db, w.lead(), 'Admin', companyBrand(w.db, w.lead())!.logo!.version);
    return Buffer.from(svg('#176358'));
  });
  assert.equal(companyLogo(w.db, w.lead()), null);

  // A slow check that started earlier must not replace the result of a newer one.
  await refresh(async (_url, kind) => {
    if (kind !== 'image') return null;
    await new Promise((done) => setTimeout(done, 20));
    await refresh(async (_u, k) => (k === 'image' ? Buffer.from(svg('#1d4ed8')) : null));
    return Buffer.from(svg('#e63946'));
  });
  assert.ok(companyBrand(w.db, w.lead())!.colours.every((hex) => !hex.startsWith('#e')));
  assert.ok(companyLogo(w.db, w.lead()));
  w.db.prepare("UPDATE leads SET website='https://new.example/' WHERE id=?").run(w.leadId);
  assert.equal(companyBrand(w.db, w.lead()), null);
  // The stored page still belongs to the earlier website.
  await refresh(none);
  assert.equal(companyBrand(w.db, w.lead()), null);
  storeHome(w.db, w.projectId, w.leadId, html, 'https://new.example/');
  await refresh(none);
  assert.equal(companyBrand(w.db, w.lead())?.logo, null);
  assert.equal(companyBrand(w.db, w.lead())?.logo_removed, false);

  await w.call('delete', w.base).expect(200);
  assert.equal(w.db.prepare('SELECT COUNT(*) FROM company_brands').pluck().get(), 0);
});

test('a new logo retires images of the old one, and a merge keeps removed logos', async (t) => {
  const w = await workspace(t, () => '');
  const html = page('<img class="logo" src="/logo.png">');
  const get = (fill: string): BrandRequest => async (_url, kind) => (kind === 'image' ? Buffer.from(svg(fill)) : null);
  storeHome(w.db, w.projectId, w.leadId, html);
  await refreshCompanyBrand(w.db, w.projectId, w.leadId, get('#176358'));
  const first = companyLogo(w.db, w.lead())!;
  const brandId = w.db.prepare('SELECT id FROM brands LIMIT 1').pluck().get();
  const file = w.db
    .prepare(
      "INSERT INTO email_files(project_id,kind,filename,content_type,size,sha256,data,width,height,account_id,created_by,created_at,generated) VALUES(?,'image','a.png','image/png',1,'x',x'00',1,1,1,'Admin',?,1)",
    )
    .run(w.projectId, now()).lastInsertRowid;
  w.db
    .prepare(
      "INSERT INTO company_images(project_id,lead_id,file_id,brand_id,template,facts_json,facts_hash,lead_revision,created_by,created_at,company_logo) VALUES(?,?,?,?,'grid','{}','x',1,'Admin',?,?)",
    )
    .run(w.projectId, w.leadId, file, brandId, now(), first.sha);
  const live = () => w.db.prepare('SELECT COUNT(*) FROM company_images WHERE superseded_at IS NULL').pluck().get();
  await refreshCompanyBrand(w.db, w.projectId, w.leadId, none);
  assert.equal(live(), 1);
  await refreshCompanyBrand(w.db, w.projectId, w.leadId, get('#1d4ed8'));
  assert.equal(live(), 0);

  const other = (await w.call('post', `/projects/${w.projectId}/leads`, { name: 'Acme Two', website: 'https://acme-two.example/' }).expect(201)).body.id as number;
  w.db.prepare('UPDATE leads SET website=? WHERE id=?').run(site, other);
  storeHome(w.db, w.projectId, other, html);
  await refreshCompanyBrand(w.db, w.projectId, other, get('#1d4ed8'));
  const second = w.db.prepare('SELECT * FROM leads WHERE id=?').get(other) as Lead;
  removeCompanyLogo(w.db, second, 'Admin', companyBrand(w.db, second)!.logo!.version);
  w.db.prepare('UPDATE company_images SET superseded_at=NULL,company_logo=?').run(companyLogo(w.db, w.lead())!.sha);
  mergeCompanyBrands(w.db, w.projectId, w.leadId, other, site);
  assert.equal(live(), 0);
  assert.equal(companyBrand(w.db, w.lead())?.logo, null);
  assert.equal(companyBrand(w.db, w.lead())?.logo_removed, true);
  assert.equal(w.db.prepare('SELECT COUNT(*) FROM company_brands').pluck().get(), 1);

  // An image with a logo the merged company does not use can no longer be sent. One without a logo can.
  const image = (logo: string) => w.db.prepare('UPDATE company_images SET superseded_at=NULL,company_logo=?').run(logo);
  image('discarded');
  mergeCompanyBrands(w.db, w.projectId, w.leadId, other, site);
  assert.equal(live(), 0);
  image('');
  mergeCompanyBrands(w.db, w.projectId, w.leadId, other, site);
  assert.equal(live(), 1);

  // The merge form can choose the other company's website: its details are the ones to keep.
  storeHome(w.db, w.projectId, other, html);
  await refreshCompanyBrand(w.db, w.projectId, other, get('#e63946'));
  mergeCompanyBrands(w.db, w.projectId, w.leadId, other, 'https://elsewhere.example/');
  assert.equal(w.db.prepare('SELECT lead_id FROM company_brands').pluck().get(), w.leadId);
  storeHome(w.db, w.projectId, other, html);
  await refreshCompanyBrand(w.db, w.projectId, other, get('#e63946'));
  w.db.prepare("UPDATE company_brands SET website_key='old.example' WHERE lead_id=?").run(w.leadId);
  mergeCompanyBrands(w.db, w.projectId, w.leadId, other, site);
  assert.equal(w.db.prepare('SELECT lead_id FROM company_brands').pluck().get(), other);
});

test('the check that started last wins, on the newest page of the present website', async (t) => {
  const w = await workspace(t, () => '');
  storeHome(w.db, w.projectId, w.leadId, page('<img class="logo" src="/logo.png">'));
  storeHome(w.db, w.projectId, w.leadId, page('<img class="logo" src="/logo.png">'), 'https://elsewhere.example/');
  w.db.prepare('UPDATE dna_sources SET superseded_at=NULL WHERE lead_id=?').run(w.leadId);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const get = (fill: string, wait?: Promise<void>): BrandRequest => async (_url, kind) => {
    await wait;
    return kind === 'image' ? Buffer.from(svg(fill)) : null;
  };
  const early = refreshCompanyBrand(w.db, w.projectId, w.leadId, get('#176358', held));
  let releaseLate = () => {};
  const late = refreshCompanyBrand(w.db, w.projectId, w.leadId, get('#1d4ed8', new Promise<void>((r) => (releaseLate = r))));
  release();
  await early;
  assert.equal(companyLogo(w.db, w.lead()), null);
  releaseLate();
  await late;
  const saved = companyLogo(w.db, w.lead())?.sha;
  assert.ok(saved);

  // One that ran out of time while reading the website wakes up after its retry has finished.
  const expired = startBrandCheck(w.db, w.projectId, w.leadId);
  await refreshCompanyBrand(w.db, w.projectId, w.leadId, get('#1d4ed8'));
  await refreshCompanyBrand(w.db, w.projectId, w.leadId, get('#e63946'), expired);
  assert.equal(companyLogo(w.db, w.lead())?.sha, saved);
});

test('an existing workspace gets the tone question once, last, and off when it is full', async (t) => {
  const { db } = await workspace(t, () => '');
  const tone = () =>
    db.prepare("SELECT active,position,(SELECT MAX(position) FROM dna_questions) last FROM dna_questions WHERE key='tone'").get() as
      { active: number; position: number; last: number } | undefined;
  assert.equal(tone()?.active, 1);
  const upgrade = () => {
    db.prepare("DELETE FROM dna_questions WHERE key='tone'").run();
    db.prepare("DELETE FROM meta WHERE key='dna_question_tone_seeded_v1'").run();
    installDnaSchema(db);
  };
  const add = db.prepare(
    `INSERT INTO dna_questions(project_id,key,question,guidance,built_in,position,active,created_by,created_at,updated_at)
     VALUES(NULL,?,'Extra?','',0,?,1,'Admin',?,?)`,
  );
  add.run('extra_1', 40, now(), now());
  upgrade();
  assert.deepEqual(tone(), { active: 1, position: 41, last: 41 });
  // A second start changes nothing, even after a manager turned it off.
  db.prepare("UPDATE dna_questions SET active=0 WHERE key='tone'").run();
  installDnaSchema(db);
  assert.equal(tone()?.active, 0);
  for (let i = 2; i <= 10; i++) add.run('extra_' + i, 40 + i, now(), now());
  upgrade();
  assert.equal(tone()?.active, 0);
});
