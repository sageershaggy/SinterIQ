import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { applyMerge, type MergeContext } from '../server/email-blocks';
import { cleanSearchName, researchMissing } from '../server/enrich';
import { inferCountryFromCity, parseWorkbookWithSheets } from '../server/import';
import type { PlaceResult } from '../server/google-places';
import type { ImportPreview, ImportRowsResult } from '../shared/lead-import';
import type { LeadContact } from '../shared/research';
import type { Lead, Project } from '../shared/types';

const password = 'Disposable-automation-2026';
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

/** Minimal stored-entry ZIP writer for multi-sheet XLSX fixture. */
function zipArchive(files: Record<string, string>) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buffer: Buffer) => {
    let crc = 0xffffffff;
    for (const byte of buffer) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const entries: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of Object.entries(files)) {
    const filename = Buffer.from(name);
    const data = Buffer.from(value);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    const entry = Buffer.concat([local, filename, data]);
    entries.push(entry);
    centrals.push(Buffer.concat([central, filename]));
    offset += entry.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, directory, end]);
}

function inlineSheet(rows: string[][]) {
  const col = (i: number) => String.fromCharCode(65 + i);
  const body = rows
    .map(
      (cells, rIdx) =>
        `<row r="${rIdx + 1}">` +
        cells
          .map(
            (val, cIdx) =>
              `<c r="${col(cIdx)}${rIdx + 1}" t="inlineStr"><is><t>${val}</t></is></c>`,
          )
          .join('') +
        '</row>',
    )
    .join('');
  return `<?xml version="1.0"?><worksheet><sheetData>${body}</sheetData></worksheet>`;
}

test('Apollo CSV import: First+Last name, Category, Designation, LinkedIn, UAE country, multi-contact grouping & filters', async (t: TestContext) => {
  assert.equal(inferCountryFromCity('Dubai'), 'United Arab Emirates');
  assert.equal(inferCountryFromCity('London'), '');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-apollo-'));
  const app = createApp({ dataDir, runJobs: false });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Admin User',
    username: 'admin-apollo',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const project = (await admin('post', '/projects').send({ name: 'Dubai Trading' })).body as Project;

  const apolloCsv = [
    'Company Name,Website,City,Category,# Employees,First Name,Last Name,Designation,Email,Mobile Phone,Person Linkedin Url',
    'Al Noor Trading LLC,https://alnoortrading.example.ae,Dubai,Building Materials Trading,45,Tariq,Hassan,Sales Coordinator,tariq@alnoortrading.example.ae,+971501112222,https://www.linkedin.com/in/tariq-hassan',
    'Al Noor Trading LLC,https://alnoortrading.example.ae,Dubai,Building Materials Trading,45,Ahmed,Al Maktoum,Managing Director,ahmed@alnoortrading.example.ae,+971509998888,https://www.linkedin.com/in/ahmed-almaktoum',
    'Desert Star General Trading,https://desertstar.example.ae,Sharjah,General Trading,25,Sara,Khan,General Manager,sara@desertstar.example.ae,+971521234567,https://www.linkedin.com/in/sara-khan',
    'Berlin Software GmbH,https://berlinsoft.example.de,Berlin,Software,80,Max,Weber,CTO,max@berlinsoft.example.de,+4930123456,https://www.linkedin.com/in/max-weber',
  ].join('\n');

  // Filter to Dubai + trading on preview (excludes Berlin Software GmbH and Sharjah row)
  const previewRes = await admin('post', `/projects/${project.id}/leads/import/preview`)
    .field('filter_city', 'Dubai')
    .field('filter_industry', 'trading')
    .attach('file', Buffer.from(apolloCsv), 'apollo-uae.csv');
  assert.equal(previewRes.status, 200, previewRes.text);
  const preview = previewRes.body as ImportPreview;

  assert.equal(preview.total_in_file, 4);
  assert.equal(preview.matched_count, 2);
  assert.equal(preview.grouped_contacts, 1);

  const primaryRow = preview.rows[0];
  assert.equal(primaryRow.repeat_of, null);
  assert.equal(preview.rows[1].repeat_of, primaryRow.row);
  // Seniority ranking promoted Managing Director Ahmed over Sales Coordinator Tariq
  assert.equal(primaryRow.lead.contact_name, 'Ahmed Al Maktoum');
  assert.equal(primaryRow.lead.contact_role, 'Managing Director');
  assert.equal(primaryRow.lead.country, 'United Arab Emirates');
  assert.equal(primaryRow.lead.industry, 'Building Materials Trading');
  assert.equal(primaryRow.lead.extra_contacts?.length, 1);
  assert.equal(primaryRow.lead.extra_contacts?.[0].name, 'Tariq Hassan');

  // Import the primary row
  const importRes = await admin('post', `/projects/${project.id}/leads/import/rows`).send({
    list_name: 'Apollo Test List',
    leads: [primaryRow.lead],
    on_duplicate: 'skip',
  });
  assert.equal(importRes.status, 200, importRes.text);
  const imported = importRes.body as ImportRowsResult;
  assert.equal(imported.created, 1);
  assert.equal(imported.contacts_added, 2);

  const leadId = imported.created_ids[0];
  const contactsRes = await admin('get', `/projects/${project.id}/leads/${leadId}/contacts`);
  assert.equal(contactsRes.status, 200);
  const contacts = contactsRes.body as LeadContact[];
  assert.equal(contacts.length, 2);
  assert.ok(contacts.every((c) => c.source_kind === 'import'));
  assert.ok(contacts.some((c) => c.profile_url === 'https://www.linkedin.com/in/ahmed-almaktoum'));
  assert.ok(contacts.some((c) => c.profile_url === 'https://www.linkedin.com/in/tariq-hassan'));

  // Duplicate update with a 3rd decision-maker appends contact without duplicating lead
  const updateRes = await admin('post', `/projects/${project.id}/leads/import/rows`).send({
    list_name: 'Apollo Test List',
    leads: [
      {
        ...primaryRow.lead,
        contact_name: 'Nadia Patel',
        contact_role: 'Procurement Head',
        contact_email: 'nadia@alnoortrading.example.ae',
        contact_phone: '+971551112233',
        contact_linkedin: 'https://www.linkedin.com/in/nadia-patel',
        extra_contacts: [],
      },
    ],
    on_duplicate: 'update',
  });
  assert.equal(updateRes.status, 200, updateRes.text);
  assert.equal(updateRes.body.created, 0);
  assert.equal(updateRes.body.contacts_added, 1);

  const afterContacts = (await admin('get', `/projects/${project.id}/leads/${leadId}/contacts`))
    .body as LeadContact[];
  assert.equal(afterContacts.length, 3);

  // One-row-per-contact export includes all 3 contacts with LinkedIn URLs and formula safety
  const exportRes = await admin('get', `/projects/${project.id}/leads/export?mode=contacts`);
  assert.equal(exportRes.status, 200);
  const lines = exportRes.text.replace(/^\uFEFF/, '').split('\r\n');
  assert.equal(lines.length, 4); // header + 3 contacts
  assert.ok(lines[0].includes('company_name') && lines[0].includes('linkedin_url'));
  assert.ok(exportRes.text.includes('https://www.linkedin.com/in/nadia-patel'));
});

test('Multi-sheet XLSX workbook lists all worksheets and reads requested sheet', async () => {
  const archive = zipArchive({
    '[Content_Types].xml': '<?xml version="1.0"?><Types/>',
    'xl/workbook.xml':
      '<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      '<sheet name="D1-1472" sheetId="1" r:id="rId1"/>' +
      '<sheet name="D2-1402" sheetId="2" r:id="rId2"/>' +
      '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
      '</Relationships>',
    'xl/worksheets/sheet1.xml': inlineSheet([
      ['COMPANY', 'CITY'],
      ['Sheet One Trading', 'Dubai'],
    ]),
    'xl/worksheets/sheet2.xml': inlineSheet([
      ['COMPANY', 'CITY'],
      ['Sheet Two Materials', 'Abu Dhabi'],
    ]),
  });

  const second = await parseWorkbookWithSheets(archive, { sheet: 'D2-1402' });
  assert.deepEqual(second.sheets, ['D1-1472', 'D2-1402']);
  assert.equal(second.activeSheet, 'D2-1402');
  assert.deepEqual(second.rows, [{ company: 'Sheet Two Materials', city: 'Abu Dhabi' }]);
});

test('UAE website discovery strips legal suffixes and runs broader fallback query on 0 hits', async () => {
  assert.equal(
    cleanSearchName('ABDULAZIZ ABDULLA BUILDING MATERIALS (L.L.C)'),
    'ABDULAZIZ ABDULLA BUILDING MATERIALS',
  );
  assert.equal(cleanSearchName('AL NOOR GENERAL TRADING EST.'), 'AL NOOR GENERAL TRADING');

  const queries: string[] = [];
  const lead = {
    id: 1,
    project_id: 1,
    name: 'AL NOOR BUILDING MATERIALS (L.L.C)',
    website: '',
    country: 'United Arab Emirates',
    city: 'Dubai',
    industry: '',
    employee_count: '',
    contact_name: '',
    contact_role: '',
    contact_email: '',
    contact_phone: '',
    notes: '',
    status: 'UNREVIEWED',
    score: null,
    confidence: '',
    revision: 1,
    latest_run_id: null,
    training_version: null,
    qualified_revision: null,
    reviewed: false,
    created_at: '',
    updated_at: '',
  } as unknown as Lead;

  const outcome = await researchMissing({
    lead,
    config: {
      provider: 'openai_compatible',
      preset: 'openai',
      source: 'saved',
      api_key: 'test',
      base_url: 'https://example.invalid',
      model: 'test',
    },
    generate: async () => ({ fields: [], contacts: [], facts: [], opportunities: [], notes: [] }),
    search: async (query) => {
      queries.push(query);
      if (query.includes('official website')) return [];
      return [{ url: 'https://alnoorbuilding.example.ae/', title: 'Al Noor Building Materials' }];
    },
    fetchPage: async (url) => ({
      url,
      content: 'Al Noor Building Materials supplies construction materials in Dubai, UAE.',
      truncated: false,
      links: [],
    }),
  });

  assert.equal(queries.length, 2);
  assert.equal(queries[0], 'AL NOOR BUILDING MATERIALS Dubai United Arab Emirates official website');
  assert.equal(queries[1], '"AL NOOR BUILDING MATERIALS" Dubai United Arab Emirates');
  assert.equal(outcome.website, 'https://alnoorbuilding.example.ae');
  assert.equal(outcome.discovered, true);
});

test('Merge field fallbacks resolve empty fields without marking them missing', () => {
  const ctx: MergeContext = {
    greeting: 'Hello',
    company: 'Al Noor Trading',
    company_short: 'Al Noor Trading',
    contact_name: '',
    contact_first_name: '',
    contact_role: '',
    contact_email: '',
    city: 'Dubai',
    country: 'UAE',
    industry: 'Trading',
    website: '',
    sender_name: 'Shahmin',
    signal_title: '',
    signal_source: '',
    signal_date: '',
    signal_quote: '',
    why_qualified: '',
    best_service: '',
    service_reason: '',
    opportunity: '',
    site_health_issue: '',
    meeting_line: '',
    booking_link: '',
  };
  const ok = applyMerge('Dear {{contact_first_name|Team}} at {{company}}, from {{sender_name}}', ctx);
  assert.equal(ok.merged, 'Dear Team at Al Noor Trading, from Shahmin');
  assert.deepEqual(ok.missing, []);

  const unknown = applyMerge('Hello {{made_up_field|fallback}}', ctx);
  assert.deepEqual(unknown.missing, ['made_up_field']);
});

test('Batch AI email drafts save non-PII evidence drafts, multi-zone discovery deduplicates, and Chrome contact clipper saves extension contacts', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-batch-'));
  const aiPrompts: unknown[] = [];
  const zonesCalled: string[] = [];

  const app = createApp({
    dataDir,
    runJobs: false,
    generate: async (_cfg, _sys, input) => {
      aiPrompts.push(input);
      const company = (input as { company?: { name?: string } }).company?.name || 'your company';
      return {
        subject: `Collaboration opportunity with ${company}`,
        html: `<p>Dear {{contact_first_name|Team}}, we noticed ${company} in Dubai.</p>`,
        notes: 'Used company name and Dubai trading profile.',
      };
    },
    googlePlacesSearch: async ({ location }) => {
      zonesCalled.push(location);
      const shared: PlaceResult = {
        id: 'shared_place',
        displayName: { text: 'Emirates Timber Trading' },
        formattedAddress: 'Deira, Dubai, UAE',
        addressComponents: [
          { longText: 'Dubai', types: ['locality'] },
          { longText: 'United Arab Emirates', types: ['country'] },
        ],
        websiteUri: 'https://emiratestimb.example.ae',
        internationalPhoneNumber: '+971 4 222 3333',
        primaryTypeDisplayName: { text: 'Wholesaler' },
        businessStatus: 'OPERATIONAL',
      };
      const unique: PlaceResult = {
        id: 'place_' + location,
        displayName: { text: `Gulf Metals ${location}` },
        formattedAddress: location,
        businessStatus: 'OPERATIONAL',
      };
      return [shared, unique];
    },
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  app.db
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_provider', 'openai_compatible')")
    .run();
  app.db
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_api_key', 'test-dummy-key')")
    .run();

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Ops Admin',
    username: 'ops-admin',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const keyRes = await admin('put', '/settings/google-places').send({
    api_key: 'AIzaSyTestMultiZoneKey123456',
  });
  assert.equal(keyRes.status, 200, keyRes.text);

  const project = (await admin('post', '/projects').send({ name: 'Innovista Digital' }))
    .body as Project;

  // 1. Multi-zone Google Places discovery deduplicates across zones
  const discRes = await admin('post', `/projects/${project.id}/leads/discover`).send({
    query: 'trading companies',
    locations: ['Deira, Dubai', 'Al Quoz, Dubai'],
    max_results: 20,
    check_site_health: false,
  });
  assert.equal(discRes.status, 200, discRes.text);
  assert.deepEqual(zonesCalled, ['Deira, Dubai', 'Al Quoz, Dubai']);
  assert.equal(discRes.body.candidates.length, 3); // 1 shared deduplicated + 2 unique
  assert.deepEqual(discRes.body.zones_searched, ['Deira, Dubai', 'Al Quoz, Dubai']);

  // 2. Create lead and attach decision-maker via Chrome Extension Contact Clipper
  const leadRes = await admin('post', `/projects/${project.id}/leads`).send({
    name: 'Emirates Timber Trading',
    website: 'https://emiratestimb.example.ae',
    city: 'Dubai',
    country: 'United Arab Emirates',
    contact_name: 'Faisal Al Qasimi',
    contact_email: 'faisal@emiratestimb.example.ae',
    contact_phone: '+971501234567',
  });
  assert.equal(leadRes.status, 201);
  const leadId = leadRes.body.id as number;

  const clipRes = await admin('post', `/projects/${project.id}/leads/${leadId}/contacts`)
    .set('X-Innovista-Capture', 'chrome')
    .send({
      name: 'Huda Mansoor',
      role: 'Commercial Director',
      email: 'huda@emiratestimb.example.ae',
      phone: '+971559876543',
      profile_url: 'https://www.linkedin.com/in/huda-mansoor',
      source_url: 'https://www.linkedin.com/in/huda-mansoor',
      source_kind: 'extension',
    });
  assert.equal(clipRes.status, 201, clipRes.text);
  assert.equal(clipRes.body.contact.source_kind, 'extension');
  assert.equal(clipRes.body.contact.role_category, 'management');

  // 3. Batch AI email draft generation (verifying PII stays out of AI payload!)
  app.db
    .prepare(
      "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','QUALIFIED',1,'Ops Admin',?,'person','')",
    )
    .run(project.id, leadId, new Date().toISOString());
  const batchRes = await admin('post', `/projects/${project.id}/email/draft-ai/batch`).send({
    lead_ids: [leadId],
    angle: 'intro',
    custom_instruction: 'Highlight Innovista Digital Solutions automation services.',
  });
  assert.equal(batchRes.status, 200, batchRes.text);
  assert.equal(batchRes.body.drafts.length, 1);
  assert.equal(batchRes.body.drafts[0].status, 'generated');
  assert.equal(batchRes.body.drafts[0].contacts.length, 1);
  assert.equal(batchRes.body.drafts[0].contacts[0].email, 'huda@emiratestimb.example.ae');

  // Ensure no PII leaked into AI prompt
  const serializedPrompt = JSON.stringify(aiPrompts[0]);
  assert.ok(!serializedPrompt.includes('Faisal'), 'Primary contact name must not reach AI');
  assert.ok(!serializedPrompt.includes('faisal@'), 'Primary contact email must not reach AI');
  assert.ok(!serializedPrompt.includes('+971501234567'), 'Phone must not reach AI');

  // Calling again without overwrite returns 'existing' draft instead of calling AI again
  const secondBatch = await admin('post', `/projects/${project.id}/email/draft-ai/batch`).send({
    lead_ids: [leadId],
    angle: 'intro',
    overwrite_existing: false,
  });
  assert.equal(secondBatch.status, 200);
  assert.equal(secondBatch.body.drafts[0].status, 'existing');
  assert.equal(aiPrompts.length, 1);
});
