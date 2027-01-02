import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { parse } from 'csv-parse/sync';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import request from 'supertest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CompanyContactInputs, CompanyContactPanel } from '../src/CompanyContact';
import { createApp } from '../server/app';
import { now, openDatabase } from '../server/database';
import { contactRedactListForLead, scrubContactDetails } from '../server/dna-sources';
import { providerPrivacy, providerScreen } from '../server/email-projection';
import { checkImportLead } from '../server/lead-import';
import { leadSchema } from '../server/validation';
import { exportAll } from '../server/workspace-export';
import { companyContactFields } from '../shared/company-contact';
import type { Lead } from '../shared/types';

const company = {
  company_email: 'office@orchid-industrial.ae',
  company_phone: '971 456 321 009',
  company_linkedin: 'https://www.linkedin.com/company/orchid-industrial',
  address: '815 Orchid Avenue',
};
const blank = { company_email: '', company_phone: '', company_linkedin: '', address: '' };
const name = 'Orchid Industrial';

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-company-contact-'));
  const { db, app } = createApp({
    dataDir: dir,
    runJobs: false,
    generate: async () => assert.fail('Unexpected provider call'),
  });
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = request.agent(app);
  const headers = { 'X-Requested-With': 'Innovista' };
  const setup = await agent
    .post('/api/auth/setup')
    .set(headers)
    .send({
      username: 'contact-manager',
      name: 'Contact Manager',
      password: 'Disposable-contact-admin-2026!',
    })
    .expect(201);
  const token = { ...headers, 'X-CSRF-Token': setup.body.csrf_token };
  const project = await agent
    .post('/api/projects')
    .set(token)
    .send({ name: 'Contacts' })
    .expect(201);
  const pid = project.body.id;
  const base = '/api/projects/' + pid;
  const call = (method: 'get' | 'put' | 'post' | 'delete', suffix: string) =>
    agent[method](base + suffix).set(token);
  const stored = (id: number) =>
    db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(pid, id) as Lead;
  return { db, dir, agent, pid, call, stored };
}

function privateResponse(text: string) {
  for (const secret of Object.values(company)) assert.ok(!text.includes(secret), secret);
}

function shown(lead: Lead) {
  assert.equal(lead.contact_locked, false);
  for (const key of companyContactFields) assert.equal(lead[key], company[key], key);
}

function locked(lead: Lead, present = true) {
  assert.equal(lead.contact_locked, true);
  for (const key of companyContactFields) {
    assert.equal(lead[key], '', key);
    assert.equal(lead[`has_${key}`], present, key);
  }
  privateResponse(JSON.stringify(lead));
}

test('locked company details stay private across edits, lists, campaign, history and both CSV modes', async (t) => {
  const { call, stored, agent, db, pid } = await fixture(t);
  const created = await call('post', '/leads')
    .send({ name, ...company })
    .expect(201);
  shown(created.body);
  for (const key of companyContactFields) assert.equal(created.body[`has_${key}`], true);
  const id = created.body.id;
  const url = '/leads/' + id;
  const brand = (await agent.get('/api/brands').expect(200)).body[0];
  const campaign = await call('post', '/campaigns')
    .send({
      name: 'UAE ads',
      channel: 'LinkedIn ad',
      lane: 'UAE SMEs',
      brand_id: brand.id,
      service: brand.services[0],
      consent_text:
        'I agree that Innovista Digital may contact me about AI Lead Desk by email and phone, using the details I have given here. I can ask to stop at any time.',
    })
    .expect(201);
  const camp = '/campaigns/' + campaign.body.id;
  privateResponse(
    (
      await call('post', camp + '/members')
        .send({ lead_ids: [id] })
        .expect(201)
    ).text,
  );
  for (const route of ['/leads', '/leads?search=Orchid', '/no-person-yet', camp + '/leads', url]) {
    const res = await call('get', route).expect(200);
    // This Manager sees them in the company list and on the company. Nowhere else.
    if (route.startsWith('/leads')) shown(res.body.leads?.[0] ?? res.body);
    else {
      privateResponse(res.text);
      locked(res.body.leads?.[0] ?? res.body);
    }
  }
  const edit = await call('put', url)
    .send({ name, revision: created.body.revision, ...blank })
    .expect(200);
  shown(edit.body);
  const raw = stored(id);
  for (const key of companyContactFields) assert.equal(raw[key], company[key]);
  const cite = db.prepare(
    `INSERT INTO lead_research_citations
     (project_id,lead_id,field,value,evidence,source_url,created_at,created_by)
     VALUES (?,?,?,?,?,'https://orchid.ae/',?,'Contact Manager')`,
  );
  for (const key of companyContactFields) cite.run(pid, id, key, company[key], company[key], now());
  db.prepare(
    `INSERT INTO research_log_passes
     (project_id,lead_id,website,discovered,tried_json,applied_json,notes_json,refused_count,created_at,created_by)
     VALUES (?,?,'https://orchid.ae/',0,'[]',?,'[]',0,?,'Contact Manager')`,
  ).run(pid, id, JSON.stringify(companyContactFields), now());
  privateResponse((await call('get', '/research-log?lead_id=' + id).expect(200)).text);
  const facts = Object.values(company).join(' ');
  privateResponse(scrubContactDetails(facts, contactRedactListForLead(db, pid, raw)));
  privateResponse(providerScreen(providerPrivacy(db, raw))(facts));
  const history = () =>
    db.prepare('SELECT * FROM lead_field_history WHERE project_id=? AND lead_id=?').all(pid, id);
  assert.equal(history().length, 4);
  assert.deepEqual(
    db
      .prepare(
        'SELECT field,origin,previous_value,new_value FROM lead_field_history WHERE project_id=? AND lead_id=? ORDER BY id',
      )
      .all(pid, id),
    companyContactFields.map((field) => ({
      field,
      origin: 'person',
      previous_value: '',
      new_value: '',
    })),
  );
  privateResponse(JSON.stringify(history()));
  assert.match((await call('get', url + '/research-profile').expect(200)).text, new RegExp(company.company_email));
  const csv = async (mode: string) => {
    const result = await call('get', '/leads/export?lead=' + id + mode).expect(200);
    return parse<Record<string, string>>(result.text, { bom: true, columns: true })[0];
  };
  for (const mode of ['', '&mode=contacts']) {
    const row = await csv(mode);
    for (const key of companyContactFields) assert.equal(row[key], '');
  }
  const stage = (from: string, to: string) =>
    db
      .prepare(
        `INSERT INTO lead_status_events
     (project_id,lead_id,from_status,to_status,created_by,created_at,cause,reason)
     VALUES (?,?,?,?,'Contact Manager',?,'person','')`,
      )
      .run(pid, id, from, to, now());
  stage('NEW', 'QUALIFIED');
  for (const row of [
    (await call('get', url).expect(200)).body,
    await csv(''),
    await csv('&mode=contacts'),
  ]) {
    for (const key of companyContactFields) assert.equal(row[key], company[key]);
  }
  stage('QUALIFIED', 'NOT_A_FIT');
  const replaced = await call('put', url)
    .send({
      name,
      revision: edit.body.revision,
      address: 'New confidential address',
    })
    .expect(200);
  assert.equal(replaced.body.address, 'New confidential address');
  assert.equal(stored(id).address, 'New confidential address');
  assert.equal(history().length, 5);
  locked((await call('delete', url + '/contact').expect(200)).body, false);
  for (const key of companyContactFields) assert.equal(stored(id)[key], '');
  assert.equal(
    db
      .prepare('SELECT 1 FROM lead_research_citations WHERE project_id=? AND lead_id=?')
      .get(pid, id),
    undefined,
  );
  const records = JSON.stringify([
    history(),
    db.prepare('SELECT * FROM audit_events WHERE project_id=?').all(pid),
  ]);
  privateResponse(records);
  assert.ok(!records.includes('New confidential address'));
});

test('a form opened before erasure cannot save the old contacts', async (t) => {
  const { call, db, pid, stored } = await fixture(t);
  const details = {
    ...company,
    contact_name: 'Pat Lee',
    contact_role: 'Director',
    contact_email: 'pat@orchid.ae',
    contact_phone: '+971555555555',
  };
  const { id } = (
    await call('post', '/leads')
      .send({ name, ...details })
      .expect(201)
  ).body;
  db.prepare(
    `INSERT INTO lead_status_events
      (project_id,lead_id,from_status,to_status,created_by,created_at,cause,reason)
      VALUES (?,?,'NEW','QUALIFIED','Contact Manager',?,'person','')`,
  ).run(pid, id, now());
  const url = '/leads/' + id;
  const opened = (await call('get', url).expect(200)).body;
  for (const [key, value] of Object.entries(details)) assert.equal(opened[key], value);
  await call('delete', url + '/contact').expect(200);
  await call('put', url)
    .send({ name, revision: opened.revision, ...details })
    .expect(409);
  const erased = stored(id);
  assert.equal(erased.revision, opened.revision + 1);
  for (const key of Object.keys(details) as (keyof typeof details)[]) assert.equal(erased[key], '');
});

test('file imports keep the first company channel and exclude all address aliases from list data', async (t) => {
  const { call, stored } = await fixture(t);
  const csv = [
    'Company,Company Phone,Company Email,Company Address,Street Address,Address,Event',
    ...[';', ','].map(
      (separator, i) =>
        `Orchid ${i},"+442079460123${separator} +442079460124","pat@orchid.ae${separator} lee@orchid.ae",HQ,Branch,Office,Fair`,
    ),
  ].join('\n');
  const result = await call('post', '/leads/import')
    .attach('file', Buffer.from(csv), 'contacts.csv')
    .expect(200);
  assert.equal(result.body.created, 2);
  for (const id of result.body.created_ids) {
    const row = stored(id);
    assert.equal(row.company_phone, '+442079460123');
    assert.equal(row.company_email, 'pat@orchid.ae');
    assert.equal(row.address, 'Office');
    assert.deepEqual(JSON.parse(String(row.list_data)), { Event: 'Fair' });
  }
});

test('the profile and form render presence only when locked and keep status read-only', () => {
  const lead = {
    ...company,
    contact_locked: true,
    contact_status: 'FINDING',
    has_company_email: true,
    has_company_phone: true,
    has_company_linkedin: true,
    has_address: true,
  } as Lead;
  const panel = renderToStaticMarkup(createElement(CompanyContactPanel, { lead }));
  const inputs = renderToStaticMarkup(createElement(CompanyContactInputs, { lead }));
  privateResponse(panel + inputs);
  assert.equal(panel.match(/Saved · hidden until qualified/g)?.length, 4);
  assert.equal(inputs.match(/placeholder="Saved · hidden until qualified"/g)?.length, 4);
  assert.match(panel, /Finding contact/);
  assert.doesNotMatch(panel, /Edit details/);
  assert.doesNotMatch(inputs, /contact_status/);
  const open = { ...lead, contact_locked: false };
  const visible = renderToStaticMarkup(
    createElement(CompanyContactPanel, { lead: open, onEdit: () => {} }),
  );
  const editable = renderToStaticMarkup(createElement(CompanyContactInputs, { lead: open }));
  assert.match(visible, /Edit details/);
  for (const value of Object.values(company)) {
    assert.ok(visible.includes(value));
    assert.ok(editable.includes(value));
  }
});

test('company details use the same checks for the form and imported rows', () => {
  for (const change of [
    { company_email: 'bad' },
    { company_email: 'first,last@orchid.ae' },
    { company_email: 'test@orchid.ae' },
    { company_phone: '123456' },
    { company_phone: '1234567890123456' },
    { company_linkedin: 'https://linkedin.com.wrong.example/fake' },
    { company_linkedin: 'https://notlinkedin.com/company/x' },
    { company_linkedin: 'https://someone@linkedin.com' },
    { company_linkedin: 'javascript:alert(1)' },
    { company_linkedin: 'https:linkedin.com' },
    { address: '<b>HTML</b>' },
    { address: 'x'.repeat(301) },
    { contact_status: 'FINDING' },
  ]) {
    const row = { name, ...change };
    assert.equal(leadSchema.safeParse(row).success, false);
    assert.equal(checkImportLead(row).ok, false);
  }
  assert.ok(checkImportLead({ name, ...company, address: 'x'.repeat(300) }).ok);
});

test('CSV and XLSX map company contacts separately, reject bad rows and respect edited fields on reimport', async (t) => {
  const { call, stored, db, pid } = await fixture(t);
  const headers = [
    'Company Name',
    'Company Email',
    'Company Phone',
    'Company LinkedIn URL',
    'Address',
  ];
  const rows = [
    headers,
    [name, ...Object.values(company)],
    ['Invalid', 'test@orchid.ae', '', '', ''],
  ];
  const xml = rows
    .map(
      (row, n) =>
        '<row r="' +
        (n + 1) +
        '">' +
        row
          .map(
            (value, i) =>
              '<c r="' + 'ABCDE'[i] + (n + 1) + '" t="inlineStr"><is><t>' + value + '</t></is></c>',
          )
          .join('') +
        '</row>',
    )
    .join('');
  const workbook = zipSync({
    'xl/worksheets/sheet1.xml': strToU8(
      '<worksheet><sheetData>' + xml + '</sheetData></worksheet>',
    ),
  });
  const preview = await call('post', '/leads/import/preview')
    .attach('file', Buffer.from(workbook), 'data.xlsx')
    .expect(200);
  assert.equal(preview.body.rows.length, 1);
  assert.match(preview.body.problems[0].reason, /Company email/);
  const mapped = preview.body.rows[0].lead;
  for (const key of companyContactFields) assert.equal(mapped[key], company[key]);
  const direct = [headers, [name, company.company_email, '', '', ''], ...rows.slice(1)];
  const upload = await call('post', '/leads/import')
    .attach('file', Buffer.from(direct.map((row) => row.join(',')).join('\n')), 'data.csv')
    .expect(200);
  assert.equal(upload.body.invalid, 1);
  assert.equal(upload.body.created, 1);
  const id = upload.body.created_ids[0];
  const lead = stored(id);
  for (const key of companyContactFields) assert.equal(lead[key], company[key]);
  assert.equal(lead.contact_email, '');
  assert.equal(lead.contact_phone, '');
  privateResponse(JSON.stringify([lead.list_data, lead.notes]));
  await call('put', '/leads/' + id)
    .send({ name, revision: lead.revision, address: 'Team edit' })
    .expect(200);
  await call('post', '/leads/import/rows')
    .send({
      list_name: 'New list',
      on_duplicate: 'update',
      leads: [{ name, ...company, company_phone: '971 456 123 000' }],
    })
    .expect(200);
  assert.equal(stored(id).address, 'Team edit');
  assert.equal(stored(id).company_phone, '971 456 123 000');
  privateResponse(
    JSON.stringify(
      db.prepare('SELECT * FROM lead_field_history WHERE project_id=? AND lead_id=?').all(pid, id),
    ),
  );
});

test('merge masks both sides and keeps, fills or explicitly selects company details', async (t) => {
  const { call, stored } = await fixture(t);
  const keep = (
    await call('post', '/leads')
      .send({
        name,
        company_email: company.company_email,
        address: 'Original office',
        contact_phone: '971 555 5555',
      })
      .expect(201)
  ).body;
  const drop = (
    await call('post', '/leads')
      .send({
        name: 'Other Orchid',
        ...company,
        company_email: 'alternate@orchid.ae',
        contact_phone: '971 555 5555',
      })
      .expect(201)
  ).body;
  const list = await call('get', '/duplicates').expect(200);
  assert.ok(list.body.pairs.length);
  const preview = await call(
    'get',
    '/duplicates/merge-preview?keep_id=' + keep.id + '&drop_id=' + drop.id,
  ).expect(200);
  for (const res of [list, preview]) {
    privateResponse(res.text);
    assert.doesNotMatch(res.text, /Original office|alternate@orchid/);
  }
  locked(preview.body.drop);
  for (const key of companyContactFields) {
    const choice = preview.body.fields.find((item: { field: string }) => item.field === key);
    assert.equal(choice.locked, true);
    assert.equal(choice.drop_value, '');
    assert.match(choice.drop_display, /on file/);
  }
  const merged = await call('post', '/duplicates/merge')
    .send({
      keep_id: keep.id,
      drop_id: drop.id,
      confirm: true,
      field_choices: { address: 'drop' },
    })
    .expect(200);
  privateResponse(merged.text);
  for (const key of companyContactFields) assert.equal(stored(keep.id)[key], company[key]);
  shown((await call('get', '/leads/' + keep.id).expect(200)).body);
});

test('fresh and upgraded lead columns default empty, survive reopen and appear in the workspace ZIP', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-contact-upgrade-'));
  let { db } = openDatabase(dir);
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const stamp = now();
  const pid = db
    .prepare('INSERT INTO projects(name,created_at,updated_at) VALUES(?,?,?)')
    .run('Upgrade', stamp, stamp).lastInsertRowid;
  const id = db
    .prepare('INSERT INTO leads(project_id,name,name_key,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run(pid, name, 'orchid', stamp, stamp).lastInsertRowid;
  const read = () =>
    db
      .prepare(
        'SELECT name,company_email,company_phone,company_linkedin,address,contact_status FROM leads WHERE project_id=? AND id=?',
      )
      .get(pid, id);
  assert.deepEqual(read(), { name, ...blank, contact_status: '' });
  // Recreate the pre-contact schema, including the absence of phase 7 queue triggers.
  db.exec(
    'DROP TRIGGER confirmed_saved_change; DROP TRIGGER contact_find_added; DROP TRIGGER contact_find_requested; DROP TRIGGER contact_find_cancelled',
  );
  // Indexes added later than these columns would block dropping them.
  db.exec('DROP INDEX test_address_v2_leads_contact_email; DROP INDEX test_address_v2_leads_company_email');
  for (const key of [...companyContactFields, 'contact_status'])
    db.exec('ALTER TABLE leads DROP COLUMN ' + key);
  db.prepare("DELETE FROM meta WHERE key='list_addresses_v1'").run();
  const legacyId = db
    .prepare(
      'INSERT INTO leads(project_id,name,name_key,list_data,created_at,updated_at) VALUES(?,?,?,?,?,?)',
    )
    .run(
      pid,
      'Old CSV',
      'oldcsv',
      '{"Address":"14 South Street","Event":"Trade Fair"}',
      stamp,
      stamp,
    ).lastInsertRowid;
  db.close();
  db = openDatabase(dir).db;
  assert.deepEqual(read(), { name, ...blank, contact_status: '' });
  assert.deepEqual(
    db
      .prepare('SELECT address,list_data FROM leads WHERE project_id=? AND id=?')
      .get(pid, legacyId),
    { address: '14 South Street', list_data: '{"Event":"Trade Fair"}' },
  );
  assert.throws(() =>
    db
      .prepare("UPDATE leads SET contact_status='UNKNOWN' WHERE project_id=? AND id=?")
      .run(pid, id),
  );
  db.prepare(
    "UPDATE leads SET company_email=?,company_phone=?,company_linkedin=?,address=?,contact_status='NEEDS_AI' WHERE project_id=? AND id=?",
  ).run(...Object.values(company), pid, id);
  db.close();
  db = createApp({ dataDir: dir, runJobs: false }).db;
  assert.deepEqual(read(), { name, ...company, contact_status: 'NEEDS_AI' });
  const exported = () => {
    const zip = exportAll(db, dir);
    const data = unzipSync(fs.readFileSync(path.join(dir, 'exports', zip.file_name)));
    return parse<Record<string, string>>(strFromU8(data['leads.csv']), { bom: true, columns: true })[0];
  };
  // The address stays hidden in the export until the company is Qualified.
  assert.equal(exported().company_email, '[redacted]');
  db.prepare(
    "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(?,?,'NEW','QUALIFIED','Tester',?)",
  ).run(pid, id, stamp);
  const row = exported();
  for (const key of companyContactFields) assert.equal(row[key], company[key]);
  assert.equal(row.contact_status, 'NEEDS_AI');
});

// A person renaming a company to one that already exists must learn which company it clashes with.
test('an edit that clashes with another company names it and says whether name or website clashes', async (t) => {
  const { call } = await fixture(t);
  await call('post', '/leads')
    .send({ name: 'Harbor Trading Group', website: 'https://harbor-trading.example/' })
    .expect(201);
  const other = await call('post', '/leads')
    .send({ name: 'Cedar Logging Establishment', website: 'https://www.cedar-logs.example/' })
    .expect(201);
  const url = '/leads/' + other.body.id;
  const byName = await call('put', url)
    .send({ name: 'HARBOR TRADING GROUP', website: 'https://www.cedar-logs.example/', revision: other.body.revision })
    .expect(409);
  assert.equal(
    byName.body.error,
    'Another company in this project already has this name: Harbor Trading Group. Use a different name, or merge the two companies.',
  );
  const bySite = await call('put', url)
    .send({ name: 'Cedar Logging Establishment', website: 'https://harbor-trading.example/', revision: other.body.revision })
    .expect(409);
  assert.equal(
    bySite.body.error,
    'Another company in this project already has this website: Harbor Trading Group. Check the website, or merge the two companies.',
  );
});
