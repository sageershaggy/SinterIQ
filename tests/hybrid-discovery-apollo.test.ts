import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { looksLikeListingPage } from '../server/discovery';
import { buyerEvidenceRank } from '../server/discovery-screen';
import { discoveryPlan } from '../shared/discovery';
import { mentionsMarket, searchPlanCache } from '../server/discovery-plan';
import { createApp } from '../server/app';
import type { PlaceResult } from '../server/google-places';
import type { LeadContact } from '../shared/research';
import type { Project } from '../shared/types';

const password = 'Disposable-hybrid-2026';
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

test('Service-routed hybrid discovery (Tavily B2B vs Google Places No-Website Only), usage tracker & hard monthly caps', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-hybrid-disc-'));
  let tavilyCalls = 0;
  let placesCalls = 0;

  const app = createApp({
    dataDir,
    runJobs: false,
    tavilySearch: async () => {
      tavilyCalls++;
      return [
        {
          url: 'https://www.gulftrading.example.ae/about',
          title: 'Gulf Trading LLC | Building Materials Dubai',
          content: 'Leading building materials trading company in Dubai. Call +971 4 333 4444.',
        },
        {
          url: 'https://www.linkedin.com/company/gulftrading',
          title: 'Gulf Trading | LinkedIn',
          content: 'Directory/social profile that must be filtered out.',
        },
        {
          url: 'https://desertmetals.example.ae/',
          title: 'Desert Metals Trading - Home',
          content: 'Industrial metals supplier in Jebel Ali, Dubai.',
        },
      ];
    },
    googlePlacesSearch: async () => {
      placesCalls++;
      const places: PlaceResult[] = [
        {
          id: 'p_no_site',
          displayName: { text: 'Al Baraka Hardware Trading' },
          formattedAddress: 'Deira, Dubai, UAE',
          addressComponents: [
            { longText: 'Dubai', types: ['locality'] },
            { longText: 'United Arab Emirates', types: ['country'] },
          ],
          websiteUri: '',
          internationalPhoneNumber: '+971 4 222 1111',
          primaryTypeDisplayName: { text: 'Hardware store' },
          rating: 4.6,
          userRatingCount: 84,
          businessStatus: 'OPERATIONAL',
          googleMapsUri: 'https://maps.google.com/?cid=999111222333444',
        },
        {
          id: 'p_has_site',
          displayName: { text: 'Modern Web Co' },
          formattedAddress: 'Business Bay, Dubai, UAE',
          websiteUri: 'https://modernweb.example.ae',
          businessStatus: 'OPERATIONAL',
        },
      ];
      return places;
    },
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Hybrid Admin',
    username: 'hybrid-admin',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const project = (await admin('post', '/projects').send({ name: 'Dubai Hybrid' })).body as Project;

  // Configure Tavily & Google Places keys
  assert.equal(
    (await admin('put', '/settings/tavily').send({ api_key: 'tvly-test-key-123456789' })).status,
    200,
  );
  assert.equal(
    (await admin('put', '/settings/google-places').send({ api_key: 'AIzaSyTestHybrid12345' }))
      .status,
    200,
  );

  // 1. Default / web_services mode -> uses Tavily, strips LinkedIn, records 1 Tavily credit
  const webRes = await admin('post', `/projects/${project.id}/leads/discover`).send({
    mode: 'web_services',
    query: 'building materials trading',
    location: 'Dubai, UAE',
    max_results: 20,
    check_site_health: false,
  });
  assert.equal(webRes.status, 200, webRes.text);
  assert.equal(webRes.body.provider, 'tavily');
  assert.equal(webRes.body.credits_used, 1);
  assert.equal(webRes.body.candidates.length, 2); // LinkedIn filtered out
  assert.equal(tavilyCalls, 1);
  assert.equal(placesCalls, 0);

  // 2. website_design mode -> uses Google Places and returns ONLY businesses with NO website
  const designRes = await admin('post', `/projects/${project.id}/leads/discover`).send({
    mode: 'website_design',
    query: 'hardware trading',
    location: 'Deira, Dubai',
    max_results: 20,
    check_site_health: false,
  });
  assert.equal(designRes.status, 200, designRes.text);
  assert.equal(designRes.body.provider, 'google_places');
  assert.equal(designRes.body.candidates.length, 1);
  assert.equal(designRes.body.candidates[0].name, 'Al Baraka Hardware Trading');
  assert.equal(designRes.body.candidates[0].website, '');
  assert.equal(designRes.body.filtered_out_with_website, 1);
  assert.equal(placesCalls, 1);

  // 3. Usage tracker reports exact monthly consumption & breakdown
  const usageRes = await admin('get', '/settings/api-usage');
  assert.equal(usageRes.status, 200);
  const tavilyCard = usageRes.body.providers.find(
    (p: { provider: string }) => p.provider === 'tavily',
  );
  const placesCard = usageRes.body.providers.find(
    (p: { provider: string }) => p.provider === 'google_places',
  );
  assert.equal(tavilyCard.used, 1);
  assert.equal(placesCard.used, 1);
  assert.equal(usageRes.body.breakdown.length, 2);

  // 4. Hard monthly stop cap blocks further calls with 429 once reached
  assert.equal(
    (await admin('put', '/settings/api-usage/caps').send({ tavily: 1, google_places: 6500 }))
      .status,
    200,
  );
  const blocked = await admin('post', `/projects/${project.id}/leads/discover`).send({
    mode: 'web_services',
    query: 'logistics',
    location: 'Dubai',
    max_results: 10,
  });
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /monthly cap reached/i);
});

test('Local Apollo Contact Index auto-matches newly discovered leads & on-demand matching at $0 API cost', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-apollo-idx-'));
  const app = createApp({ dataDir, runJobs: false });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Index Admin',
    username: 'idx-admin',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const project = (await admin('post', '/projects').send({ name: 'UAE Outreach' })).body as Project;

  // Upload offline Apollo CSV into workspace Local Contact Database once
  const apolloDbCsv = [
    'Company Name,Website,First Name,Last Name,Title,Email,Mobile Phone,Person Linkedin Url',
    'Gulf Trading LLC,https://gulftrading.example.ae,Rashid,Al Nuaimi,Managing Director,rashid@gulftrading.example.ae,+971501234567,https://www.linkedin.com/in/rashid-nuaimi',
    'Gulf Trading LLC,https://gulftrading.example.ae,Priya,Nair,Procurement Head,priya@gulftrading.example.ae,+971551234567,https://www.linkedin.com/in/priya-nair',
    'Al Baraka Hardware Trading,,Omar,Farooq,Owner,omar@albaraka.example.ae,+971521112222,https://www.linkedin.com/in/omar-farooq',
  ].join('\n');

  const uploadRes = await admin('post', '/settings/apollo-index/upload').attach(
    'file',
    Buffer.from(apolloDbCsv),
    'apollo-uae-master.csv',
  );
  assert.equal(uploadRes.status, 201, uploadRes.text);
  assert.equal(uploadRes.body.total_contacts, 3);
  assert.equal(uploadRes.body.total_companies, 2);

  // Import discovered companies (without any contacts in payload) -> auto-matched from local Apollo DB!
  const discImport = await admin('post', `/projects/${project.id}/leads/discover/import`).send({
    leads: [
      {
        place_id: 'tavily:gulftrading.example.ae',
        name: 'Gulf Trading',
        website: 'https://www.gulftrading.example.ae',
        city: 'Dubai',
        country: 'United Arab Emirates',
      },
      {
        place_id: 'p_no_site',
        name: 'Al Baraka Hardware Trading',
        website: '',
        phone: '+971 4 222 1111',
        city: 'Dubai',
        country: 'United Arab Emirates',
        google_maps_url: 'https://maps.google.com/?cid=999111222333444',
      },
    ],
    qualify: false,
  });
  assert.equal(discImport.status, 200, discImport.text);
  assert.equal(discImport.body.created_ids.length, 2);
  assert.equal(discImport.body.apollo_matched_contacts, 3);

  const [gulfId, barakaId] = discImport.body.created_ids as number[];
  // Open the stage so matched contact emails are revealed under the qualified gate.
  app.db
    .prepare(
      "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','QUALIFIED',1,'Index Admin',?,'person','')",
    )
    .run(project.id, gulfId, new Date().toISOString());
  const gulfContacts = (await admin('get', `/projects/${project.id}/leads/${gulfId}/contacts`))
    .body as LeadContact[];
  assert.equal(gulfContacts.length, 2);
  assert.ok(gulfContacts.some((c) => c.email === 'rashid@gulftrading.example.ae'));
  assert.ok(gulfContacts.some((c) => c.profile_url === 'https://www.linkedin.com/in/priya-nair'));

  // Confirmed no-website marker stored on Google Places lead without website
  const barakaLead = (await admin('get', `/projects/${project.id}/leads/${barakaId}`)).body;
  assert.equal(barakaLead.list_data['Website presence'], 'Confirmed no website (Google Places)');

  // Clear index removes contacts cleanly
  const clearRes = await admin('delete', '/settings/apollo-index');
  assert.equal(clearRes.status, 200);
  assert.equal(clearRes.body.total_contacts, 0);
});

test('Tavily-first waterfall powers Lead Research and falls back to OpenRouter when Tavily hits cap', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-waterfall-'));
  let tavilyCalls = 0;
  let openRouterCalls = 0;

  const app = createApp({
    dataDir,
    runJobs: false,
    generate: async () => ({ fields: [], contacts: [], facts: [], opportunities: [], notes: [] }),
    tavilySearch: async () => {
      tavilyCalls++;
      return [
        { url: 'https://kestrel-uae.example.ae/', title: 'Kestrel Trading UAE', content: '' },
      ];
    },
    webSearch: async () => {
      openRouterCalls++;
      return [{ url: 'https://falcon-uae.example.ae/', title: 'Falcon Trading UAE' }];
    },
    fetchWebsite: async (url) => ({
      url,
      content: url.includes('kestrel')
        ? 'Kestrel Trading supplies industrial pumps in Dubai.'
        : 'Falcon Trading supplies pipes in Dubai.',
      truncated: false,
      links: [],
    }),
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  app.db
    .prepare(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_provider', 'openai_compatible')",
    )
    .run();
  app.db
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_api_key', 'test-dummy-key')")
    .run();

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Waterfall Admin',
    username: 'wf-admin',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const project = (await admin('post', '/projects').send({ name: 'Waterfall Project' }))
    .body as Project;

  // Set BOTH Tavily (cap=1) and OpenRouter/Jev key
  await admin('put', '/settings/tavily').send({ api_key: 'tvly-waterfall-123456' });
  await admin('put', '/settings/api-usage/caps').send({ tavily: 1 });
  const jevRes = await admin('put', '/settings/jev').send({
    api_key: 'sk-or-v1-fallbackkey1234567890',
  });
  assert.equal(jevRes.status, 200, jevRes.text);

  // Lead 1 -> uses Tavily (free credit 1 of 1), OpenRouter stays at 0
  const l1 = (
    await admin('post', `/projects/${project.id}/leads`).send({
      name: 'Kestrel Trading',
      city: 'Dubai',
    })
  ).body;
  const r1 = await admin('post', `/projects/${project.id}/leads/${l1.id}/research`);
  assert.equal(r1.status, 200, r1.text);
  assert.equal(tavilyCalls, 1);
  assert.equal(openRouterCalls, 0);

  // Lead 2 -> Tavily is at cap (1/1), so waterfall falls back cleanly to OpenRouter!
  const l2 = (
    await admin('post', `/projects/${project.id}/leads`).send({
      name: 'Falcon Trading',
      city: 'Dubai',
    })
  ).body;
  const r2 = await admin('post', `/projects/${project.id}/leads/${l2.id}/research`);
  assert.equal(r2.status, 200, r2.text);
  assert.equal(tavilyCalls, 1);
  assert.equal(openRouterCalls, 1);
});

test('Tavily discovery drops list articles, directories and job pages, and never calls an unreachable site weak', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-disc-listings-'));
  const app = createApp({
    dataDir,
    runJobs: false,
    tavilySearch: async () => [
      {
        url: 'https://brightsmile.example.ae/',
        title: 'Bright Smile Dental Clinic | Dubai',
        content: 'Family dental clinic in Jumeirah.',
      },
      {
        url: 'https://blockedsite.example.ae/',
        title: 'Pearl Dental Centre',
        content: 'Cosmetic dentistry in Dubai Marina.',
      },
      {
        url: 'https://www.healthguide.example.com/blog/best-dentists-dubai',
        title: 'Top 10 Best Dental Clinics in Dubai (2026)',
        content: 'Our list of the best dentists.',
      },
      {
        url: 'https://www.cliniclist.example.com/dental-clinics/dubai',
        title: 'Dental Clinics in Dubai - Directory of 240 listings',
        content: 'Find a dentist near you.',
      },
      {
        url: 'https://www.naukrigulf.com/dentist-jobs-in-dubai',
        title: 'Dentist Jobs in Dubai - 52 vacancies',
        content: 'Apply now.',
      },
      {
        url: 'https://careers.example.ae/jobs/dental-assistant',
        title: 'Dental Assistant job - Dubai',
        content: 'We are hiring.',
      },
    ],
    fetchPage: async (url: string) => {
      if (url.includes('blockedsite')) throw new Error('403 Forbidden');
      return {
        url,
        title: 'Bright Smile',
        content: 'Bright Smile Dental Clinic',
        html: '<html><head><meta name="viewport" content="width=device-width"></head><body><a href="https://instagram.com/brightsmile">ig</a> © 2026</body></html>',
        bytes: 2000,
        durationMs: 200,
        health: {
          viewport: true,
          socialLink: true,
          bytes: 2000,
          durationMs: 200,
          copyrightYear: 2026,
        },
      } as never;
    },
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Listing Admin',
    username: 'listing-admin',
    password,
  });
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);
  const project = (await admin('post', '/projects').send({ name: 'Dubai Dental' })).body as Project;
  await admin('put', '/settings/tavily').send({ api_key: 'tvly-test-key-123456789' });

  const res = await admin('post', `/projects/${project.id}/leads/discover`).send({
    mode: 'web_services',
    query: 'dental clinics',
    location: 'Dubai, UAE',
    max_results: 20,
    check_site_health: true,
  });
  assert.equal(res.status, 200, res.text);
  const names = res.body.candidates.map((c: { name: string }) => c.name).sort();
  assert.deepEqual(names, ['Bright Smile Dental Clinic', 'Pearl Dental Centre']);
  assert.equal(res.body.filtered_out_listings, 4);

  const blocked = res.body.candidates.find(
    (c: { name: string }) => c.name === 'Pearl Dental Centre',
  );
  assert.equal(blocked.site_unreachable, true);
  assert.deepEqual(blocked.site_health_findings, []);
  assert.equal(blocked.site_health_checked, true);
});

test('Discover uses published project services, buyer queries and one credit per unique zone', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-discovery-services-'));
  const searches: string[] = [];
  let answer: unknown;
  let confirmBuyer = true;
  const prompts: string[] = [];
  const models: string[] = [];
  const app = createApp({
    dataDir,
    runJobs: false,
    generate: async (_config, _system, input, options) => {
      models.push(_config.model);
      prompts.push(JSON.stringify(input));
      options?.onUsage?.({ input_tokens: 400, output_tokens: 50 });
      if (input && typeof input === 'object' && 'proposed' in input)
        return { checks: [{ id: 0, supported: confirmBuyer, reason: 'Checked quote' }] };
      if (!answer) throw new Error('private provider failure');
      return answer;
    },
    tavilySearch: async ({ query }) => {
      searches.push(query);
      return [
        {
          url: 'https://shore.example/',
          title: 'Shore Logistics LLC',
          content: 'Request a quote today.',
        },
        {
          url: 'https://provider.example/',
          title: 'Coast | Digital marketing agency',
          content: 'Opening soon.',
        },
      ];
    },
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Service Admin',
    username: 'service-admin',
    password,
  });
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);
  await admin('put', '/settings/ai-tasks').send({
    revision: 1,
    tasks: { screening: 'quick', qualification: 'judge', writing: 'writer', dna: 'reader', assistant: 'dialogue' },
  }).expect(200);
  const project = (await admin('post', '/projects').send({ name: 'Targeted buyers' }))
    .body as Project;
  const other = (await admin('post', '/projects').send({ name: 'Other project' })).body as Project;
  const base = '/projects/' + project.id + '/leads/discover';
  await admin('put', '/settings/tavily').send({ api_key: 'tvly-test-key-123456789' }).expect(200);
  assert.deepEqual((await admin('get', base + '/status')).body.services, []);
  const names = [
    'Digital Marketing & SEO',
    'AI Workflow Automation & Integration',
    'Warehouse leasing',
  ];
  for (const [id, services] of [
    [project.id, names],
    [other.id, ['Other project service']],
  ] as const) {
    const snapshot = {
      rubric: {
        categories: services.map((name) => ({ name, description: 'Private training text' })),
      },
    };
    app.db
      .prepare(
        "INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES(?,1,1,?,?,'Tester')",
      )
      .run(id, JSON.stringify(snapshot), new Date().toISOString());
    app.db
      .prepare(
        'UPDATE projects SET active_version=1, trained_revision=1,revision=2,rubric_json=? WHERE id=?',
      )
      .run(
        JSON.stringify({
          ...project.rubric,
          categories: [{ name: 'Draft service', description: '' }],
        }),
        id,
      );
  }
  const status = await admin('get', base + '/status').expect(200);
  assert.deepEqual(status.body.services, names);
  assert.equal(status.body.training_version, 1);
  assert.doesNotMatch(status.text, /Private training|Draft service|Other project service/);
  const requestBody = {
    mode: 'web_services',
    training_version: 1,
    services: names.slice(0, 2),
    locations: ['Dubai', 'Sharjah', 'Dubai'],
  };
  for (const invalid of [
    { services: ['Other project service'] },
    { services: ['Draft service'] },
    { training_version: 2 },
  ]) {
    await admin('post', base)
      .send({ ...requestBody, ...invalid })
      .expect(409);
  }
  await admin('post', base)
    .send({
      ...requestBody,
      query: 'a'.repeat(120),
      other_service: 'b'.repeat(120),
      location: '',
      locations: ['c'.repeat(120)],
    })
    .expect(400);
  await admin('post', base)
    .send({ ...requestBody, mode: 'website_design' })
    .expect(400);
  assert.equal(searches.length, 0);
  const result = await admin('post', base).send(requestBody).expect(200);
  assert.equal(result.body.credits_used, 2);
  assert.equal(searches.length, 2);
  assert.match(searches[0], /new branch.*submit the completed form.*Dubai/);
  assert.match(searches[1], /Sharjah$/);
  assert.equal(result.body.candidates.length, 1);
  assert.equal(result.body.filtered_out_providers, 1);
  assert.equal(result.body.candidates[0].industry, '');
  assert.equal(result.body.candidates[0].name, 'Shore Logistics LLC');
  await admin('post', base)
    .send({
      ...requestBody,
      services: [names[2]],
      locations: ['Dubai'],
      query: 'distributors',
      other_service: 'expanding their warehouse',
    })
    .expect(200);
  assert.equal(
    searches[2],
    'distributors (seeking Warehouse leasing OR expanding their warehouse) Dubai',
  );
  await admin('post', base)
    .send({ other_service: 'shops opening soon', location: 'Dubai' })
    .expect(200);
  assert.equal(searches[3], 'businesses (shops opening soon) Dubai');
  const begin = searches.length;
  const focused = { ...requestBody, separate_services: true, buyer_briefs: true };
  const splitResult = await admin('post', base).send(focused).expect(200);
  assert.equal(splitResult.body.credits_used, 4);
  assert.equal(splitResult.body.candidates.length, 1);
  const plan = discoveryPlan(names.slice(0, 2), '', '', ['Dubai', 'Sharjah', 'Dubai'], true, true);
  assert.deepEqual(
    searches.slice(begin),
    plan.map((p) => p.query),
  );
  assert.match(searches[begin], /invites proposals.*digital marketing agency/);
  await admin('post', base)
    .send({ ...focused, services: names, locations: ['A', 'B', 'C', 'D', 'E'] })
    .expect(400);
  assert.equal(searches.length, begin + 4);
  assert.equal(prompts.length, 0);
  const screened = () =>
    admin('post', base)
      .send({ ...requestBody, locations: ['Dubai'], ai_screen: true })
      .expect(200);
  const unavailable = await screened();
  assert.equal(unavailable.body.screening.unavailable, 1);
  assert.equal(unavailable.body.candidates[0].screen.decision, 'review');
  assert.doesNotMatch(unavailable.text, /private provider failure/);
  const row = {
    id: 0,
    decision: 'likely',
    reason: 'Example signal',
    service: names[0],
    quote: 'Request a quote today.',
  };
  answer = { results: [row] };
  const success = await screened();
  assert.equal(success.body.candidates[0].screen.source, 'Tavily snippet');
  assert.equal(success.body.candidates[0].screen.decision, 'likely');
  answer = [row];
  assert.equal((await screened()).body.candidates[0].screen.decision, 'likely');
  confirmBuyer = false;
  assert.equal((await screened()).body.candidates[0].screen.decision, 'review');
  assert.match(prompts[1], /Private training text/);
  assert.doesNotMatch(prompts[1], /Other project service|Draft service|Warehouse leasing/);
  for (const invalid of [
    [row, row],
    [{ ...row, id: 9 }],
    [{ ...row, quote: 'Invented buyer need' }],
    [{ ...row, service: names[2] }],
  ]) {
    answer = { results: invalid };
    assert.equal((await screened()).body.candidates[0].screen.decision, 'review');
  }
  assert.equal(
    app.db.prepare('SELECT count(*) FROM leads WHERE project_id=?').pluck().get(project.id),
    0,
  );
  assert.equal(
    app.db
      .prepare(
        "SELECT sum(input_tokens) FROM ai_usage_events WHERE project_id=? AND feature='other'",
      )
      .pluck()
      .get(project.id),
    4400,
  );

  const history = '/admin/request-history';
  assert.equal((await admin('get', history + '/capture')).body.enabled, false);
  assert.equal(
    app.db
      .prepare('SELECT count(*) FROM inspection_payloads WHERE project_id=?')
      .pluck()
      .get(project.id),
    0,
  );
  await admin('put', history + '/capture')
    .send({ enabled: true })
    .expect(200);
  // Planning is separately metered and never performs a Tavily search.
  const queryCount = searches.length;
  const planRequest = {
    ...requestBody,
    services: [names[1]],
    locations: ['Dubai'],
    prepare_queries: true,
  };
  const suggestion = {
    id: 0,
    industry: 'Wholesale distributors',
    phrase: 'credit application',
    terms: 'email completed form',
    reason: 'Check for manual approvals.',
  };
  answer = {
    queries: [
      suggestion,
      { ...suggestion, id: 4 },
      {
        ...suggestion,
        id: 5,
        industry: 'Insurance',
        phrase: 'claim documents',
        terms: 'automate data entry',
      },
      { ...suggestion, id: 7, phrase: 'invites proposals' },
      {
        ...suggestion,
        id: 9,
        reason: 'private@example.org +971555123456 <script>test</script> sk-private-canary',
      },
      { ...suggestion, id: 8 },
    ],
  };
  const generated = await admin('post', base).send(planRequest).expect(200);
  assert.equal(searches.length, queryCount);
  assert.match(prompts.at(-1)!, /Private training text/);
  assert.doesNotMatch(prompts.at(-1)!, /Other project service|Draft service|Dubai/);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const saved = app.db
    .prepare('SELECT trace_id,ciphertext FROM inspection_payloads WHERE project_id=?')
    .get(project.id) as { trace_id: string; ciphertext: string };
  assert.match(saved.ciphertext, /^enc:v1:/);
  assert.doesNotMatch(saved.ciphertext, /Wholesale distributors|private@example/);
  const inspect = (id: number) => history + '/' + id + '/' + saved.trace_id + '/operations';
  await admin('get', inspect(other.id)).expect(404);
  const details = await admin('get', inspect(project.id)).expect(200);
  assert.match(details.text, /Wholesale distributors/);
  assert.match(details.text, /Plan short public web searches/);
  assert.match(details.text, /redacted/);
  assert.doesNotMatch(
    details.text,
    /private@example|971555|script>|private-canary|Private training text/,
  );
  assert.equal(details.body.items[0].input_tokens, 400);
  assert.equal(details.body.items[0].output_tokens, 50);
  app.db
    .prepare(
      "UPDATE inspection_payloads SET ciphertext='enc:v1:bad' WHERE project_id=? AND trace_id=?",
    )
    .run(project.id, saved.trace_id);
  assert.equal((await admin('get', inspect(project.id))).body.items[0].payload, undefined);
  const calls = prompts.length;
  assert.match(prompts.at(-1)!, /Warehouse leasing/);
  assert.equal((await admin('get', base + '/status')).body.templates_ready, true);
  assert.equal(
    (await admin('get', '/projects/' + other.id + '/leads/discover/status')).body.templates_ready,
    false,
  );
  const reused = await admin('post', base)
    .send({ ...planRequest, query: 'Hospitals', locations: ['India', 'USA'] })
    .expect(200);
  assert.equal(reused.body.queries.length, 2);
  assert.match(reused.body.queries[0].query, /^Hospitals .* India$/);
  assert.doesNotMatch(reused.body.queries[0].query, /credit application|claim documents/);
  const freight = await admin('post', base)
    .send({ ...planRequest, query: 'Freight forwarders' })
    .expect(200);
  assert.match(freight.body.queries[0].query, /bill of lading/);
  const matched = await admin('post', base)
    .send({ ...planRequest, query: 'Insurance agencies' })
    .expect(200);
  assert.equal(matched.body.queries.length, 1);
  assert.match(matched.body.queries[0].query, /claim documents/);
  assert.doesNotMatch(matched.body.queries[0].query, /automate data entry/);
  assert.match(reused.body.queries[1].query, /USA$/);
  const brief = await admin('post', base)
    .send({ ...planRequest, buyer_briefs: true })
    .expect(200);
  assert.match(brief.body.queries[0].query, /invites proposals/);
  assert.equal(prompts.length, calls);
  const proposed = generated.body;
  assert.equal(proposed.queries.length, 2);
  assert.equal(
    proposed.queries[0].query,
    'Wholesale distributors "credit application" email completed form Dubai',
  );
  const chosen = {
    ...planRequest,
    prepare_queries: false,
    search_plan: { id: proposed.id, indices: [1, 1] },
  };
  await admin('post', base)
    .send({ ...chosen, locations: ['India'] })
    .expect(409);
  await admin('post', base)
    .send({ ...chosen, services: [names[0]] })
    .expect(409);
  await admin('post', base)
    .send({ ...chosen, search_plan: { id: proposed.id, indices: [9] } })
    .expect(409);
  await admin('post', base)
    .send({ ...chosen, training_version: 2 })
    .expect(409);
  await admin('post', base)
    .send({ ...chosen, search_plan: { id: proposed.id, indices: [] } })
    .expect(400);
  await admin('post', base)
    .send({ ...chosen, mode: 'website_design' })
    .expect(400);
  const selected = await admin('post', base).send(chosen).expect(200);
  assert.equal(selected.body.credits_used, 1);
  assert.deepEqual(searches.slice(queryCount), [proposed.queries[1].query]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const searchTrace = app.db
    .prepare(
      "SELECT trace_id FROM request_operations WHERE project_id=? AND operation='Tavily search' ORDER BY id DESC LIMIT 1",
    )
    .pluck()
    .get(project.id);
  const url = history + '/' + project.id + '/' + searchTrace + '/operations';
  const searchOps = await admin('get', url).expect(200);
  assert.equal(searchOps.body.items[0].units, 1);
  assert.equal(searchOps.body.items[0].payload.input.query, proposed.queries[1].query);
  assert.match(searchOps.text, /shore.example/);
  app.db
    .prepare('UPDATE inspection_payloads SET expires=0 WHERE project_id=? AND trace_id=?')
    .run(project.id, searchTrace);
  assert.equal((await admin('get', url)).body.items[0].payload, undefined);
  await admin('put', history + '/capture')
    .send({ enabled: false })
    .expect(200);
  assert.equal(
    app.db
      .prepare('SELECT count(*) FROM inspection_payloads WHERE project_id=?')
      .pluck()
      .get(project.id),
    0,
  );
  app.db
    .prepare(
      'INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) SELECT project_id,2,2,snapshot_json,created_at,created_by FROM training_versions WHERE project_id=? AND version=1',
    )
    .run(project.id);
  app.db.prepare('UPDATE projects SET active_version=2 WHERE id=?').run(project.id);
  await admin('post', base).send(chosen).expect(409);
  planRequest.training_version = 2;
  assert.equal((await admin('get', base + '/status')).body.templates_ready, false);
  for (const bad of [
    [suggestion, suggestion],
    [{ ...suggestion, terms: 'name@example.org' }],
    [{ ...suggestion, phrase: 'site:competitor.example' }],
    [],
  ]) {
    answer = bad;
    await admin('post', base).send(planRequest).expect(502);
  }
  answer = undefined;
  const failed = await admin('post', base).send(planRequest).expect(502);
  assert.doesNotMatch(failed.text, /private provider failure/);
  assert.deepEqual([...new Set(models)], ['quick'], 'templates, assessment and verification');
  assert.equal(searches.length, queryCount + 1);
  assert.equal(
    app.db.prepare('SELECT count(*) FROM leads WHERE project_id=?').pluck().get(project.id),
    0,
  );
});

test('Buyer signals favour explicit demand over agency templates and generic calls to action', () => {
  const plan = discoveryPlan(
    ['AI Workflow Automation & Integration'],
    '',
    'insurance',
    ['Mumbai'],
    false,
    false,
  );
  assert.match(plan[0].query, /duly filled.*claim form/);
  assert.equal(
    discoveryPlan(['Digital Marketing & SEO', 'SEO'], '', '', ['Mumbai'], true, false).length,
    1,
  );
  for (const host of ['civiciq.com', 'customer-portal-assets.example.com', 'forms.pdffiller.com']) {
    assert.equal(
      looksLikeListingPage('Request for proposals', new URL('https://' + host + '/brief')),
      true,
    );
  }
  assert.equal(
    looksLikeListingPage('Request for proposals', new URL('https://buyer.example/brief')),
    false,
  );
  const generic = buyerEvidenceRank('Example Ltd', 'Request a quote in Mumbai', 'Mumbai');
  assert.ok(buyerEvidenceRank('Example Ltd', 'Email the completed form', 'Mumbai') > generic);
  assert.ok(buyerEvidenceRank('How to write an RFP template', 'Mumbai', 'Mumbai') < generic);
  assert.ok(buyerEvidenceRank('Company', 'Invites proposals for Mumbai', 'Mumbai') > generic);
});

test('Plans isolate users and projects and match geography independently of the search', () => {
  const cache = searchPlanCache();
  const rows = [
    {
      service: 'Automation',
      zone: 'Dubai',
      industry: 'Insurance',
      query: 'claim forms Dubai',
      reason: 'Test',
    },
  ];
  const p = cache.put('project1-user2', rows);
  assert.throws(() => cache.get('project1-user3', p.id, [0]), /expired/);
  assert.throws(() => cache.get('project2-user2', p.id, [0]), /expired/);
  assert.deepEqual(cache.get('project1-user2', p.id, [0]), rows);
  assert.equal(mentionsMarket('USA', 'Contact us. About Us. Call us today.'), false);
  assert.equal(mentionsMarket('USA', 'Our United States offices'), true);
  assert.equal(mentionsMarket('Dubai, UAE', 'Dubai branch'), true);
  assert.equal(mentionsMarket('India', 'Indianapolis'), false);
});
