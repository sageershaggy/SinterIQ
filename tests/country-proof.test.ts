import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createApp } from '../server/app';
import type { ResearchProfile } from '../shared/research';
import { citationSupports } from '../server/enrich';
import { researchMayReplace } from '../server/field-history';
import {
  countriesInQuote,
  isGamblingOrHackedText,
  provesCompanyLocation,
  sameCountry,
} from '../server/country-proof.mjs';
import type { Generate } from '../server/ai';
import type {
  DetailConflict,
  Evidence,
  Lead,
  Project,
  Qualification,
  ResearchOutcome,
  Run,
} from '../shared/types';
import type { QualificationJobState } from '../shared/qualification-jobs';

const rubric = {
  summary: 'Find industrial valve manufacturers.',
  criteria: ['Manufactures industrial valves'],
  exclusions: ['Is a government agency'],
  questions: [],
};
const trainingSite = 'Example Research evaluates industrial valve manufacturers.';

type Detail = Lead & { runs: Run[] };

function createFixture(options: {
  pages: Record<string, string>;
  conflictsFor?: (
    lead: { name: string; city: string; country: string },
    pageId: string,
  ) => DetailConflict[];
  extractFor?: (company: string) => unknown;
  onExtract?: () => Promise<void>;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-country-proof-'));
  const systems = { extract: [] as string[], qualify: [] as string[] };
  const generate: Generate = async (_config, system, input) => {
    if (system.includes('proposed qualification rubric')) return rubric;
    if (system.includes('candidate official website domains')) return { domains: [] };
    if (system.includes('extract company facts')) {
      systems.extract.push(system);
      const hook = options.onExtract;
      options.onExtract = undefined;
      await hook?.();
      const company = String((input as { company?: string }).company ?? '');
      return options.extractFor?.(company) ?? { fields: [], notes: [] };
    }
    systems.qualify.push(system);
    const typed = input as {
      lead: { name: string; city: string; country: string };
      evidence: Evidence[];
    };
    const pageId = typed.evidence.find((item) => item.kind === 'website')?.id ?? 'E1';
    return {
      decision: 'QUALIFIED',
      score: 100,
      confidence: 85,
      summary: 'Manufactures industrial valves.',
      criteria: [
        {
          criterion: rubric.criteria[0],
          outcome: 'MATCH',
          evidence: 'Manufactures industrial valves.',
          source_ids: [pageId],
        },
      ],
      exclusions: [
        {
          criterion: rubric.exclusions[0],
          outcome: 'NO_MATCH',
          evidence: 'Private industrial business.',
          source_ids: [pageId],
        },
      ],
      gaps: [],
      next_steps: [],
      conflicts: options.conflictsFor?.(typed.lead, pageId) ?? [],
    };
  };

  const { app, db, qualificationJobs } = createApp({
    dataDir: dir,
    generate,
    runJobs: false,
    fetchWebsite: async (url) => {
      const text = url.startsWith('https://example.org') ? trainingSite : options.pages[url];
      if (text === undefined) throw new Error('Page unavailable: ' + url);
      return { url, content: text, truncated: false, links: [] };
    },
  });

  const agent = request.agent(app);
  let csrf = '';
  const send = (method: 'post' | 'put' | 'delete', url: string, body: object = {}) =>
    agent[method]('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf)
      .send(body);

  return {
    db,
    dir,
    systems,
    jobs: qualificationJobs,
    post: (url: string, body: object = {}) => send('post', url, body),
    put: (url: string, body: object) => send('put', url, body),
    get: (url: string) => agent.get('/api' + url),
    async setup() {
      const res = await send('post', '/auth/setup', {
        name: 'Country Proof Admin',
        username: 'country-proof-admin',
        password: 'A-long-country-proof-password-2026',
      });
      assert.equal(res.status, 201, res.text);
      csrf = res.body.csrf_token;
    },
    async readyProject() {
      const created = await send('post', '/projects', {
        name: 'Valve Project',
        website: 'https://example.org',
      });
      assert.equal(created.status, 201, created.text);
      const id = created.body.id as number;
      let project: Project = (await agent.get('/api/projects/' + id)).body.project;
      const s1 = await send('post', '/projects/' + id + '/sources', {
        revision: project.revision,
        title: 'Brief',
        content:
          'Target industrial valve manufacturers with their own production facilities and exclude government agencies.',
      });
      assert.equal(s1.status, 201, s1.text);
      project = (await agent.get('/api/projects/' + id)).body.project;
      const s2 = await send('post', '/projects/' + id + '/sources/website', {
        revision: project.revision,
        url: 'https://example.org',
      });
      assert.equal(s2.status, 201, s2.text);
      project = (await agent.get('/api/projects/' + id)).body.project;
      const saved = await send('put', '/projects/' + id + '/training/rubric', {
        revision: project.revision,
        rubric,
      });
      assert.equal(saved.status, 200, saved.text);
      const published = await send('post', '/projects/' + id + '/training/publish', {
        revision: saved.body.revision,
      });
      assert.equal(published.status, 200, published.text);
      return published.body as Project;
    },
    dispose() {
      if (db.open) db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('provesCompanyLocation requires head-office or postal-address proof in one country and rejects weak mentions', () => {
  // Positive: explicit head office, registered office, headquartered, based in, or postal address
  for (const [field, value, quote] of [
    ['country', 'Germany', 'Nordic Valve GmbH is headquartered in Munich, Germany.'],
    ['city', 'Munich', 'Nordic Valve GmbH is headquartered in Munich, Germany.'],
    ['country', 'Austria', 'Our head office is in Salzburg, Austria.'],
    ['city', 'Salzburg', 'Our head office is in Salzburg, Austria.'],
    [
      'country',
      'United Kingdom',
      'Registered office: 42 Holland Street, London SE1 9NY, United Kingdom.',
    ],
    ['city', 'London', 'Registered office: 42 Holland Street, London SE1 9NY, United Kingdom.'],
    ['country', 'Netherlands', 'Fjord Controls B.V. is based in Rotterdam, Netherlands.'],
    ['country', 'Germany', 'Nordic Valve GmbH, Musterstraße 18, 80331 Munich, Germany.'],
    ['city', 'Munich', 'Nordic Valve GmbH, Musterstraße 18, 80331 Munich, Germany.'],
    [
      'country',
      'United States',
      '1400 Harbor Boulevard, Suite 200, Boston, MA 02210, United States.',
    ],
    ['city', 'Boston', '1400 Harbor Boulevard, Suite 200, Boston, MA 02210, United States.'],
    [
      'country',
      'United Arab Emirates',
      'P.O. Box 41200, Industrial Area, Dubai, United Arab Emirates.',
    ],
    [
      'country',
      'United Kingdom',
      'Unit 4, Severn Industrial Estate, Bristol BS10 7TE, United Kingdom.',
    ],
    ['country', 'United States', 'Headquartered in Albuquerque, New Mexico, United States.'],
    [
      'country',
      'Australia',
      'Head office: 200 George Street, Sydney, New South Wales 2000, Australia.',
    ],
    [
      'country',
      'United Arab Emirates',
      'Office 1204, Sample Tower, Sheikh Zayed Road, Dubai, United Arab Emirates',
    ],
    ['country', 'UAE', 'Our head office is in Dubai, UAE.'],
    ['country', 'Pakistan', 'Our Address 3rd Floor, Sample Plaza, The Mall, Rawalpindi, Pakistan'],
    ['country', 'France', 'We are a family company based in Lyon, France.'],
    [
      'country',
      'India',
      'Head Office: 4th Floor, Sample Plaza, MG Road, Pune 411001, Maharashtra, India',
    ],
    ['country', 'Singapore', '10 Anson Road, #20-01, Singapore 079903'],
  ] as const) {
    assert.equal(provesCompanyLocation(field, value, quote), true, `${field}=${value}: ${quote}`);
  }

  // Negative: every non-proof category named in the specification
  for (const [field, value, quote] of [
    // Gambling / hacked footer
    ['country', 'Indonesia', 'LUCKY4D Indonesia 2026 - Situs Slot Gacor & Togel Online Resmi.'],
    ['country', 'Indonesia', 'LUCKY4D Indonesia 2026.'],
    // Customer
    ['country', 'Indonesia', 'Our customer based in Indonesia ordered four compressor skids.'],
    ['country', 'Indonesia', 'Customer site: Jl. Sudirman 10, Jakarta 10220, Indonesia.'],
    // Project
    ['country', 'Indonesia', 'Completed a turnkey desalination project in Jakarta, Indonesia.'],
    ['city', 'Jakarta', 'Project site: Jl. Thamrin 12, Jakarta 10230, Indonesia.'],
    // Distributor
    [
      'country',
      'Indonesia',
      'Authorized distributor: Maju Valves, Jl. Sudirman 45, Jakarta 10210, Indonesia.',
    ],
    ['country', 'Austria', 'Our regional distributor is based in Vienna, Austria.'],
    // Branch
    ['country', 'Austria', 'Branch office: Mariahilfer Straße 12, 1070 Vienna, Austria.'],
    ['city', 'Vienna', 'Branch office: Mariahilfer Straße 12, 1070 Vienna, Austria.'],
    // Shipping destination
    ['country', 'Indonesia', 'Fast worldwide shipping to Indonesia within five business days.'],
    // Phone code
    ['country', 'Indonesia', 'International support line: +62 21 555 0144 (Indonesia).'],
    // Language choice
    ['country', 'Indonesia', 'Language: Bahasa Indonesia | English.'],
    ['country', 'Indonesia', 'Choose your country or region: Indonesia.'],
    // News item
    ['country', 'Indonesia', 'News: Nordic Valve exhibits in Jakarta, Indonesia this October.'],
    ['country', 'Indonesia', 'Press release: Nordic Valve announces new contract in Indonesia.'],
    // Copyright line
    ['country', 'Indonesia', '© 2026 Nordic Valve Indonesia. All rights reserved.'],
    ['country', 'Indonesia', 'Copyright 2026 Nordic Valve Indonesia.'],
    // Bare country name / casual mention
    ['country', 'Indonesia', 'Indonesia'],
    ['country', 'Indonesia', 'Nordic Valve Indonesia 2026'],
    ['country', 'Indonesia', 'Industrial valves for harsh environments in Indonesia.'],
    // Several countries in one quote
    ['country', 'Austria', 'Headquartered in Vienna, Austria, serving Germany and Switzerland.'],
    ['city', 'Vienna', 'Headquartered in Vienna, Austria, with offices in France and Spain.'],
    // Someone else's head office, a part of the company, or one region only
    ['country', 'France', 'Our engineers are based in France and ready to help you.'],
    ['country', 'Italy', 'We work with brands based in Italy.'],
    ['country', 'India', 'Our development team is based in India.'],
    ['country', 'Germany', 'Our supplier is headquartered in Germany.'],
    ['country', 'France', 'The parent group is headquartered in France.'],
    ['country', 'Japan', 'He previously worked for a company based in Japan.'],
    ['country', 'Ireland', 'Our European headquarters is in Dublin, Ireland.'],
    ['country', 'Belgium', 'Our retail shop is based in Bruges, Belgium.'],
    ['country', 'Spain', 'Upcoming events: 14 Gran Via Street, Madrid, Spain.'],
    ['country', 'Austria', 'Head office of our supplier: Salzburg, Austria.'],
    ['country', 'Ireland', 'Approved suppliers: 14 Harbor Road, Cork, Ireland.'],
    ['country', 'Ireland', 'Engineering team: 14 Harbor Street, Dublin, Ireland.'],
    ['country', 'Germany', 'European office: Musterstraße 18, 80331 Munich, Germany.'],
    ['country', 'Canada', 'Our North American division is based in Toronto, Canada.'],
    ['country', 'Norway', 'Headquartered in Zurich. Built for harsh winters in Norway.'],
    ['city', 'Augsburg', 'Headquartered in Munich, while our test lab is in Augsburg, Germany.'],
    // Not the name of a country
    ['country', 'Florida', 'Head office: 78 Sample Street, Miami, Florida 33130'],
    ['country', 'Philadelphia, PA 19104', '34 Sample Street, Philadelphia, PA 19104'],
    // The value is a name, or comes before the head-office words
    ['country', 'Jordan', 'Michael Jordan is based in Chicago since 1990.'],
    ['country', 'Chad', 'Contact Chad at our head office today.'],
    // A shop, an event, a factory or a property
    ['country', 'France', 'Visit our store at 12 Main Street, Paris, France.'],
    ['country', 'Spain', 'Join us at the congress, 14 Gran Via Street, Madrid, Spain.'],
    ['country', 'Kenya', 'Factory: 22 Mombasa Road, Nairobi, Kenya'],
    ['country', 'Oman', 'Property for sale: 45 Palm Street, Muscat, Oman'],
    ['country', 'Turkey', 'Hotels in Turkey, 25 Beach Road, Bodrum, Turkey'],
    // Secondary office in multi-city quote
    ['city', 'Hamburg', 'Headquartered in Munich with offices in Hamburg, Germany.'],
  ] as const) {
    assert.equal(provesCompanyLocation(field, value, quote), false, `${field}=${value}: ${quote}`);
  }
});

test('gambling names and words from hacked pages are recognised, software and lotteries are not', () => {
  for (const text of [
    'SAMPLEKING4D Indonesia 2026 © SAMPLEKING4D.ID. ALL RIGHTS RESERVED.',
    'Sampleconcrete Situs Perjudian Online Indonesia Dengan Game Paling Lengkap, Terbaik',
  ]) {
    assert.equal(isGamblingOrHackedText(text), true, text);
    assert.equal(citationSupports('country', 'Indonesia', text), false, text);
  }
  for (const text of [
    'We teach Cinema4D and motion design in Jakarta, Indonesia.',
    'Players must be within the state to play Lottery games that need a location.',
    'Our clinic offers 4D ultrasound in Indonesia.',
    'Owned by local engineers, our field crew installs industrial roofs across Canada.',
    'Mega-3D Printing GmbH manufactures metal prototypes in Munich, Germany.',
    'Selamat datang di situs resmi PT Sample Teknika Indonesia — daftar sekarang untuk katalog industri.',
    'PT Sample Survey uses Earth4D drone mapping in Surabaya, Indonesia.',
    'Sample Harbor Hotel & Casino features a luxury spa, sportsbook lounge, and jackpot slots in United States.',
  ])
    assert.equal(isGamblingOrHackedText(text), false, text);
});

test('very long text is refused quickly', () => {
  const started = performance.now();
  for (const text of [
    'a'.repeat(99_966) + ' Headquartered in Munich, Germany.',
    'a-'.repeat(49_993) + ' 80331 Germany',
  ]) {
    assert.equal(provesCompanyLocation('country', 'Germany', text), false);
    countriesInQuote(text);
    isGamblingOrHackedText(text);
  }
  assert.ok(performance.now() - started < 2_000);
});

test('a merged duplicate never turns a typed country into an imported one', () => {
  const db = new Database(':memory:');
  db.exec(
    'CREATE TABLE lead_field_history(id INTEGER PRIMARY KEY,project_id,lead_id,field,new_value,origin); CREATE TABLE lead_research_citations(project_id,lead_id,field,value)',
  );
  const add = db.prepare(
    "INSERT INTO lead_field_history(project_id,lead_id,field,new_value,origin) VALUES(1,1,'country',?,?)",
  );
  add.run('Sweden', 'person');
  add.run('Belgium', 'import'); // came over from the discarded record
  assert.equal(researchMayReplace(db, 1, 1, 'country', 'Sweden'), false);
  assert.equal(researchMayReplace(db, 1, 1, 'country', 'Belgium'), true);
  db.close();
});

test('two spellings of one country are never a disagreement', () => {
  for (const [a, b] of [
    ['USA', 'United States'],
    ['UAE', 'United Arab Emirates'],
    ['UK', 'United Kingdom'],
    ['The Netherlands', 'Holland'],
  ])
    assert.equal(sameCountry(a, b), true, a + ' and ' + b);
  assert.equal(sameCountry('Austria', 'Australia'), false);
  assert.equal(sameCountry('', ''), false);
});

test('empty country still fills from ordinary text and real casinos/hotels, never from gambling or hacked text', () => {
  // Real casino & hotel companies must NOT be punished
  for (const quote of [
    'Grand Fjord Hotel & Casino Resort offers luxury suites, dining and casino entertainment in Monaco.',
    'Fjord Resort & Casino operates a licensed hotel, poker room, roulette tables and slot machines in Switzerland.',
    'Harbor Valve Co manufactures marine valves in Norway.',
    'Lucky Harbor Logistics Ltd handles freight forwarding in Singapore.',
    'Book a service time slot online with our engineers in Denmark.',
    'Reserve production with a 10% deposit and loyalty bonus in Finland.',
  ]) {
    assert.equal(isGamblingOrHackedText(quote), false, quote);
  }
  assert.equal(
    citationSupports(
      'country',
      'Monaco',
      'Grand Fjord Hotel & Casino Resort offers luxury suites, dining and casino entertainment in Monaco.',
    ),
    true,
  );
  assert.equal(
    citationSupports('country', 'Norway', 'Harbor Valve Co manufactures marine valves in Norway.'),
    true,
  );

  // Hacked / gambling spam text must be rejected even for empty country
  for (const quote of [
    'LUCKY4D Indonesia 2026 - Situs Slot Gacor Hari Ini & Togel Online Resmi.',
    'Copyright 2026 LUCKY4D Indonesia | Daftar Login Link Alternatif.',
    'LUCKY4D Indonesia 2026',
    'Play online slots, sportsbook betting, free spins and welcome deposit bonus in Indonesia.',
    'Bandar togel online deposit pulsa tanpa potongan resmi di Indonesia.',
    'Hacked by CyberDeface Crew Indonesia 2026.',
  ]) {
    assert.equal(isGamblingOrHackedText(quote), true, quote);
    assert.equal(citationSupports('country', 'Indonesia', quote), false, quote);
  }
});

test('single and bulk qualification keep filled country/city as unapplied conflicts on weak quotes, drop hacked gambling footers, and replace only on head-office proof', async () => {
  const hackedUrl = 'https://hacked-valves.example.com';
  const branchUrl = 'https://branch-valves.example.com';
  const hqUrl = 'https://hq-valves.example.com';
  const emptyHackedUrl = 'https://empty-hacked.example.com';
  const casinoUrl = 'https://grand-casino-hotel.example.com';

  const hackedQuote = 'Footer: LUCKY4D Indonesia 2026 - Situs Slot Gacor & Togel Online Resmi.';
  const branchQuote = 'Branch office: Mariahilfer Straße 12, 1070 Vienna, Austria.';
  const hqQuote = 'HQ Valves GmbH is headquartered at Musterstraße 18, 80331 Munich, Germany.';
  const casinoQuote =
    'Grand Fjord Hotel & Casino Resort operates a luxury hotel and casino in Monaco.';

  const f = createFixture({
    pages: {
      [hackedUrl]: 'Hacked Valves manufactures industrial valves. ' + hackedQuote,
      [branchUrl]: 'Branch Valves manufactures industrial valves. ' + branchQuote,
      [hqUrl]: 'HQ Valves manufactures industrial valves. ' + hqQuote,
      [emptyHackedUrl]: 'Empty Hacked Valves manufactures industrial valves. ' + hackedQuote,
      [casinoUrl]: 'Grand Fjord Hotel & Casino manufactures hospitality systems. ' + casinoQuote,
    },
    extractFor(company) {
      if (company.includes('Empty Hacked'))
        return {
          fields: [
            {
              field: 'country',
              value: 'Indonesia',
              evidence: hackedQuote,
              page_url: emptyHackedUrl,
            },
          ],
          notes: [],
        };
      if (company.includes('Grand Fjord'))
        return {
          fields: [
            { field: 'country', value: 'Monaco', evidence: casinoQuote, page_url: casinoUrl },
          ],
          notes: [],
        };
      return { fields: [], notes: [] };
    },
    conflictsFor(lead, pageId) {
      if (lead.name === 'Hacked Valves')
        return [
          {
            field: 'country',
            record_value: lead.country,
            found_value: 'Indonesia',
            quote: hackedQuote,
            source_ids: [pageId],
          },
        ];
      if (lead.name === 'Branch Valves')
        return [
          {
            field: 'city',
            record_value: lead.city,
            found_value: 'Vienna',
            quote: branchQuote,
            source_ids: [pageId],
          },
          {
            field: 'country',
            record_value: lead.country,
            found_value: 'Austria',
            quote: branchQuote,
            source_ids: [pageId],
          },
        ];
      if (lead.name === 'HQ Valves')
        return [
          {
            field: 'city',
            record_value: lead.city,
            found_value: 'Munich',
            quote: hqQuote,
            source_ids: [pageId],
          },
          {
            field: 'country',
            record_value: lead.country,
            found_value: 'Germany',
            quote: hqQuote,
            source_ids: [pageId],
          },
        ];
      return [];
    },
  });

  try {
    await f.setup();
    const project = await f.readyProject();
    const baseRow = {
      industry: 'Industrial valves',
      employee_count: '80',
      contact_name: 'Pat Example',
      contact_role: 'Director',
      contact_email: 'pat@valves.example.com',
      contact_phone: '+49 40 555 0100',
    };
    const imported = await f.post('/projects/' + project.id + '/leads/import/rows', {
      list_name: 'Synthetic Valve Import',
      leads: [
        {
          ...baseRow,
          name: 'Hacked Valves',
          website: hackedUrl,
          city: 'Hamburg',
          country: 'Germany',
        },
        {
          ...baseRow,
          name: 'Branch Valves',
          website: branchUrl,
          city: 'Hamburg',
          country: 'Germany',
        },
        { ...baseRow, name: 'HQ Valves', website: hqUrl, city: ' Zurich', country: 'Switzerland' },
        { ...baseRow, name: 'Empty Hacked Valves', website: emptyHackedUrl, city: '', country: '' },
        {
          ...baseRow,
          name: 'Grand Fjord Hotel & Casino',
          website: casinoUrl,
          city: '',
          country: '',
        },
      ],
    });
    assert.equal(imported.status, 200, imported.text);
    const [hackedId, branchId, hqId, emptyHackedId, casinoId] = imported.body
      .created_ids as number[];

    // 1. Single check on Hacked Valves: country stays Germany, gambling footer dropped
    const hackedRes = await f.post(`/projects/${project.id}/leads/${hackedId}/qualify`);
    assert.equal(hackedRes.status, 200, hackedRes.text);
    const hackedLead = (await f.get(`/projects/${project.id}/leads/${hackedId}`)).body as Detail;
    assert.equal(hackedLead.country, 'Germany');
    assert.deepEqual(hackedLead.runs[0].result.conflicts, []);

    // 2. Single check on Branch Valves: filled city/country stay, difference shown as unapplied conflict
    const branchRes = await f.post(`/projects/${project.id}/leads/${branchId}/qualify`);
    assert.equal(branchRes.status, 200, branchRes.text);
    const branchLead = (await f.get(`/projects/${project.id}/leads/${branchId}`)).body as Detail;
    assert.equal(branchLead.city, 'Hamburg');
    assert.equal(branchLead.country, 'Germany');
    assert.deepEqual(
      branchLead.runs[0].result.conflicts?.map((c) => [c.field, c.found_value, Boolean(c.applied)]),
      [
        ['city', 'Vienna', false],
        ['country', 'Austria', false],
      ],
    );
    const branchProfile = (
      await f.get(`/projects/${project.id}/leads/${branchId}/research-profile`)
    ).body as ResearchProfile;
    const hooks = registerHooks({
      load(url, ctx, next) {
        return url.endsWith('.css')
          ? { format: 'module', source: '', shortCircuit: true }
          : next(url, ctx);
      },
    });
    let cardHtml = '';
    try {
      const { CompanyDetailsCard } = await import('../src/CompanyOverview');
      cardHtml = renderToStaticMarkup(
        createElement(CompanyDetailsCard, {
          base: `/projects/${project.id}/leads/${branchId}`,
          lead: branchLead,
          profile: branchProfile,
          research: {
            missing: [],
            outcome: null,
            running: false,
            busy: false,
            ready: true,
            onRun: () => {},
            onQualify: () => {},
          },
          readOnly: false,
          onOpenQualification: () => {},
        }),
      );
    } finally {
      hooks.deregister();
    }
    assert.match(cardHtml, /Hamburg, Germany/);
    assert.match(cardHtml, /different city.*Vienna/);
    assert.match(cardHtml, /different country.*Austria/);
    assert.match(cardHtml, /not clear proof of where the company has its head office/);
    assert.match(cardHtml, /Use website value/);
    // Person can still deliberately apply the shown conflict via existing route
    const manualApply = await f.post(`/projects/${project.id}/leads/${branchId}/conflicts/apply`, {
      run_id: branchLead.latest_run_id,
      field: 'country',
      revision: branchLead.revision,
    });
    assert.equal(manualApply.status, 200, manualApply.text);
    assert.equal(
      ((await f.get(`/projects/${project.id}/leads/${branchId}`)).body as Lead).country,
      'Austria',
    );

    // 3. Bulk qualification job shares the exact same rules for HQ Valves, Empty Hacked Valves, and Casino
    // Run one by one via ids scope (single-lead ids needs no email confirmation code)
    for (const id of [hqId, emptyHackedId, casinoId]) {
      const jobRes = await f.post(`/projects/${project.id}/qualification-jobs`, {
        scope: 'ids',
        lead_ids: [id],
      });
      assert.equal(jobRes.status, 201, jobRes.text);
      await f.jobs.drain(project.id);
      const state = (await f.get(`/projects/${project.id}/qualification-jobs/current`))
        .body as QualificationJobState;
      assert.equal(state.job?.failed, 0);
    }

    const hqLead = (await f.get(`/projects/${project.id}/leads/${hqId}`)).body as Detail;
    assert.equal(hqLead.city, 'Munich');
    assert.equal(hqLead.country, 'Germany');
    assert.ok(hqLead.runs[0].result.conflicts?.every((c) => c.applied === true));

    const emptyHackedLead = (await f.get(`/projects/${project.id}/leads/${emptyHackedId}`))
      .body as Detail;
    assert.equal(emptyHackedLead.country, '');

    const casinoLead = (await f.get(`/projects/${project.id}/leads/${casinoId}`)).body as Detail;
    assert.equal(casinoLead.country, 'Monaco');

    // 4. Prompts tell the AI the head-office / single-country / non-gambling rule
    assert.match(f.systems.qualify[0], /head office|headquartered|registered/i);
    assert.match(f.systems.qualify[0], /branch|distributor|copyright|several countries/i);
    assert.match(f.systems.extract[0], /head office|headquarters|registered/i);
    assert.match(f.systems.extract[0], /branch|distributor|copyright|several countries|gambling/i);
  } finally {
    f.dispose();
  }
});

test('person-typed country and city are never replaced, even by head-office proof or concurrent research', async () => {
  const site1 = 'https://typed-form.example.com';
  const site2 = 'https://edited-import.example.com';
  const site3 = 'https://concurrent-import.example.com';
  const hqQuote = 'Our head office is at Musterstraße 18, 80331 Munich, Germany.';
  const weakQuote = 'We delivered a valve project in Indonesia.';

  let concurrentHook: (() => Promise<void>) | undefined;
  let nextExtract: unknown = { fields: [], notes: [] };
  const f = createFixture({
    pages: {
      [site1]: 'Typed Form Valves manufactures industrial valves. ' + hqQuote,
      [site2]: 'Edited Import Valves manufactures industrial valves. ' + hqQuote,
      [site3]: 'Concurrent Import Valves manufactures industrial valves. ' + weakQuote,
    },
    extractFor: () => nextExtract,
    conflictsFor(lead, pageId) {
      return [
        {
          field: 'city',
          record_value: lead.city,
          found_value: 'Munich',
          quote: hqQuote,
          source_ids: [pageId],
        },
        {
          field: 'country',
          record_value: lead.country,
          found_value: 'Germany',
          quote: hqQuote,
          source_ids: [pageId],
        },
      ];
    },
  });

  try {
    await f.setup();
    const project = await f.readyProject();

    // 1. Lead typed directly on the form
    const created = await f.post(`/projects/${project.id}/leads`, {
      name: 'Typed Form Valves',
      website: site1,
      city: 'Gothenburg',
      country: 'Sweden',
      industry: 'Industrial valves',
      employee_count: '45',
    });
    assert.equal(created.status, 201, created.text);
    const typedBase = `/projects/${project.id}/leads/${created.body.id}`;
    assert.equal((await f.post(typedBase + '/qualify')).status, 200);
    const typedAfter = (await f.get(typedBase)).body as Detail;
    assert.equal(typedAfter.city, 'Gothenburg');
    assert.equal(typedAfter.country, 'Sweden');
    assert.ok(typedAfter.runs[0].result.conflicts?.every((c) => !c.applied));

    // 2. Imported lead whose country is later edited by a person
    const imported = await f.post(`/projects/${project.id}/leads/import/rows`, {
      list_name: 'Synthetic List',
      leads: [
        { name: 'Edited Import Valves', website: site2, city: 'Antwerp', country: 'Belgium' },
        { name: 'Concurrent Import Valves', website: site3, city: 'Antwerp', country: '' },
      ],
    });
    assert.equal(imported.status, 200, imported.text);
    const [editedId, concurrentId] = imported.body.created_ids as number[];
    const editedBase = `/projects/${project.id}/leads/${editedId}`;
    const current = (await f.get(editedBase)).body as Lead;
    const saved = await f.put(editedBase, {
      revision: current.revision,
      name: 'Edited Import Valves',
      website: site2,
      city: 'Rotterdam',
      country: 'Netherlands',
      industry: '',
      employee_count: '',
      contact_name: '',
      contact_role: '',
      contact_email: '',
      contact_phone: '',
      notes: '',
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal((await f.post(editedBase + '/qualify')).status, 200);
    const editedAfter = (await f.get(editedBase)).body as Detail;
    assert.equal(editedAfter.city, 'Rotterdam');
    assert.equal(editedAfter.country, 'Netherlands');

    // Re-importing duplicate with update also preserves person-typed country
    await f.post(`/projects/${project.id}/leads/import/rows`, {
      list_name: 'Synthetic List 2',
      on_duplicate: 'update',
      leads: [{ name: 'Edited Import Valves', website: site2, country: 'Belgium' }],
    });
    assert.equal(((await f.get(editedBase)).body as Lead).country, 'Netherlands');

    // 3. Lead-research write-back refuses a weak quote when an import filled country mid-pass
    nextExtract = {
      fields: [{ field: 'country', value: 'Indonesia', evidence: weakQuote, page_url: site3 }],
      notes: [],
    };
    const concurrentBase = `/projects/${project.id}/leads/${concurrentId}`;
    concurrentHook = async () => {
      await f.post(`/projects/${project.id}/leads/import/rows`, {
        list_name: 'Mid-flight Import',
        on_duplicate: 'update',
        leads: [{ name: 'Concurrent Import Valves', website: site3, country: 'Belgium' }],
      });
    };
    // Trigger concurrent import right before research runs write-back by pre-updating via hook:
    await concurrentHook();
    // Simulate researchMissing proposal arriving on a lead whose country is now filled as 'Belgium'
    // by running /research when country was blank before import — let's test direct mid-flight too:
    f.db.prepare("UPDATE leads SET country='' WHERE id=?").run(concurrentId);
    f.db
      .prepare("DELETE FROM lead_field_history WHERE lead_id=? AND field='country'")
      .run(concurrentId);
    const f2 = createFixture({
      pages: { [site3]: 'Concurrent Import Valves manufactures industrial valves. ' + weakQuote },
      extractFor: () => nextExtract,
      onExtract: async () => {
        await f2.post(`/projects/1/leads/import/rows`, {
          list_name: 'Mid-flight Import',
          on_duplicate: 'update',
          leads: [{ name: 'Concurrent Import Valves', website: site3, country: 'Belgium' }],
        });
      },
    });
    try {
      await f2.setup();
      const p2 = await f2.readyProject();
      const imp2 = await f2.post(`/projects/${p2.id}/leads/import/rows`, {
        list_name: 'Initial',
        leads: [{ name: 'Concurrent Import Valves', website: site3, country: '' }],
      });
      const cid2 = imp2.body.created_ids[0] as number;
      const res2 = await f2.post(`/projects/${p2.id}/leads/${cid2}/research`);
      assert.equal(res2.status, 200, res2.text);
      const outcome2 = res2.body as ResearchOutcome;
      assert.ok(!outcome2.applied?.includes('country'));
      assert.equal(
        ((await f2.get(`/projects/${p2.id}/leads/${cid2}`)).body as Lead).country,
        'Belgium',
      );
    } finally {
      f2.dispose();
    }
    assert.equal(((await f.get(concurrentBase)).body as Lead).country, '');
  } finally {
    f.dispose();
  }
});

test('scripts/country-report.mjs reads history and audit events read-only, prints totals, and writes ids only with --out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-country-report-'));
  const dbPath = path.join(dir, 'synthetic.db');
  const outPath = path.join(dir, 'affected-ids.txt');
  const scriptPath = path.resolve('scripts/country-report.mjs');

  try {
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE leads (
        id INTEGER PRIMARY KEY,
        project_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        country TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE lead_field_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        lead_id INTEGER NOT NULL,
        field TEXT NOT NULL,
        previous_value TEXT NOT NULL,
        new_value TEXT NOT NULL,
        origin TEXT NOT NULL,
        evidence TEXT NOT NULL DEFAULT '',
        source_url TEXT NOT NULL DEFAULT '',
        changed_at TEXT NOT NULL,
        changed_by TEXT NOT NULL
      );
      CREATE TABLE lead_research_citations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        lead_id INTEGER NOT NULL,
        field TEXT NOT NULL,
        value TEXT NOT NULL,
        evidence TEXT NOT NULL,
        source_url TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_by TEXT NOT NULL
      );
      CREATE TABLE audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      INSERT INTO projects (id, name) VALUES (1, 'Synthetic Project');
      INSERT INTO leads (id, project_id, name, country) VALUES
        (10, 1, 'Alpha Valves', 'Indonesia'),
        (20, 1, 'Bravo Pumps', 'Germany'),
        (30, 1, 'Charlie Controls', 'France'),
        (40, 1, 'Delta Actuators', 'Italy'),
        (50, 1, 'Echo Marine', 'Norway'),
        (60, 1, 'Foxtrot Seals', 'Canada');

      -- Lead 10: filled Germany -> Indonesia from hacked gambling quote (fails new rule, not edited later)
      INSERT INTO lead_field_history (project_id, lead_id, field, previous_value, new_value, origin, evidence, source_url, changed_at, changed_by)
      VALUES
        (1, 10, 'country', '', 'Germany', 'import', '', '', '2026-11-01T00:00:00Z', 'Admin'),
        (1, 10, 'country', 'Germany', 'Indonesia', 'research', 'LUCKY4D Indonesia 2026 - Situs Slot Gacor.', 'https://alpha.example', '2026-11-02T00:00:00Z', 'Admin');

      -- Lead 20: filled United States -> Germany from valid head-office quote (passes new rule, not edited later)
      INSERT INTO lead_field_history (project_id, lead_id, field, previous_value, new_value, origin, evidence, source_url, changed_at, changed_by)
      VALUES
        (1, 20, 'country', '', 'United States', 'import', '', '', '2026-11-01T00:00:00Z', 'Admin'),
        (1, 20, 'country', 'United States', 'Germany', 'research', 'Bravo Pumps GmbH is headquartered in Munich, Germany.', 'https://bravo.example', '2026-11-02T00:00:00Z', 'Admin');
      INSERT INTO audit_events (project_id, actor, action, detail, created_at)
      VALUES (1, 'Admin', 'lead.research_applied', 'Bravo Pumps: Country changed from "United States" to "Germany", as the company website states (https://bravo.example); the imported value was replaced by the qualification.', '2026-11-02T00:00:00Z');

      -- Lead 30: filled France -> Austria from weak project quote, then edited back by a person
      INSERT INTO lead_field_history (project_id, lead_id, field, previous_value, new_value, origin, evidence, source_url, changed_at, changed_by)
      VALUES
        (1, 30, 'country', '', 'France', 'import', '', '', '2026-11-01T00:00:00Z', 'Admin'),
        (1, 30, 'country', 'France', 'Austria', 'research', 'Completed a pipeline project in Austria.', 'https://charlie.example', '2026-11-02T00:00:00Z', 'Admin'),
        (1, 30, 'country', 'Austria', 'France', 'person', '', '', '2026-11-03T00:00:00Z', 'Admin');

      -- Lead 40: recorded only via audit_events + lead_research_citations (no history row)
      INSERT INTO lead_research_citations (project_id, lead_id, field, value, evidence, source_url, created_at, created_by)
      VALUES (1, 40, 'country', 'Italy', '© 2026 Delta Actuators Italy. All rights reserved.', 'https://delta.example', '2026-11-02T00:00:00Z', 'Admin');
      INSERT INTO audit_events (project_id, actor, action, detail, created_at)
      VALUES (1, 'Admin', 'lead.research_applied', 'Delta Actuators: Country changed from "Spain" to "Italy", as the company website states (https://delta.example); the imported value was replaced by the qualification.', '2026-11-02T00:00:00Z');

      -- Lead 50: EMPTY country filled by research (must NOT be listed)
      INSERT INTO lead_field_history (project_id, lead_id, field, previous_value, new_value, origin, evidence, source_url, changed_at, changed_by)
      VALUES (1, 50, 'country', '', 'Norway', 'research', 'Echo Marine operates in Norway.', 'https://echo.example', '2026-11-02T00:00:00Z', 'Admin');

      -- Lead 60: imported only, never replaced (must NOT be listed)
      INSERT INTO lead_field_history (project_id, lead_id, field, previous_value, new_value, origin, evidence, source_url, changed_at, changed_by)
      VALUES (1, 60, 'country', '', 'Canada', 'import', '', '', '2026-11-01T00:00:00Z', 'Admin');
    `);
    db.close();

    const shaBefore = crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');

    // Run without --out: no file written, stdout shows rows and totals
    const stdout1 = execFileSync(process.execPath, [scriptPath, dbPath], { encoding: 'utf8' });
    assert.equal(fs.existsSync(outPath), false);
    assert.match(stdout1, /10\tGermany\tIndonesia\tno\tno/);
    assert.match(stdout1, /20\tUnited States\tGermany\tyes\tno/);
    assert.match(stdout1, /30\tFrance\tAustria\tno\tyes/);
    assert.match(stdout1, /40\tSpain\tItaly\tno\tno/);
    assert.doesNotMatch(stdout1, /\b50\t/);
    assert.doesNotMatch(stdout1, /\b60\t/);
    assert.match(stdout1, /replaced=4/);
    assert.match(stdout1, /passes_new_rule=1/);
    assert.match(stdout1, /fails_new_rule=3/);
    assert.match(stdout1, /person_edited_later=1/);

    // Run with --out: writes file with lead ids only, still never writes to the database
    const stdout2 = execFileSync(process.execPath, [scriptPath, dbPath, '--out', outPath], {
      encoding: 'utf8',
    });
    assert.equal(stdout2, stdout1);
    assert.equal(fs.readFileSync(outPath, 'utf8').trim(), '10\n20\n30\n40');

    const shaAfter = crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');
    assert.equal(shaAfter, shaBefore, 'database bytes must remain untouched');
    assert.equal(fs.existsSync(dbPath + '-wal'), false);
    assert.equal(fs.existsSync(dbPath + '-shm'), false);

    // Missing database fails cleanly without creating one
    const missing = spawnSync(process.execPath, [scriptPath, path.join(dir, 'missing.db')], {
      encoding: 'utf8',
    });
    assert.notEqual(missing.status, 0);
    assert.equal(fs.existsSync(path.join(dir, 'missing.db')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
