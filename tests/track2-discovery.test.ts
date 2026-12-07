import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import type { PlaceResult } from '../server/google-places';
import type { Project } from '../shared/types';

const password = 'Disposable-track2-disc-2026';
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

const samplePlaces: PlaceResult[] = [
  {
    id: 'place_1',
    displayName: { text: 'Oasis Dental Clinic' },
    formattedAddress: '123 Jumeirah Rd, Dubai, UAE',
    addressComponents: [
      { longText: 'Dubai', types: ['locality'] },
      { longText: 'United Arab Emirates', types: ['country'] },
    ],
    websiteUri: '',
    internationalPhoneNumber: '+971 4 555 0101',
    primaryTypeDisplayName: { text: 'Dental clinic' },
    rating: 4.8,
    userRatingCount: 142,
    businessStatus: 'OPERATIONAL',
    googleMapsUri: 'https://maps.google.com/?cid=10281119596374313554',
  },
  {
    id: 'place_2',
    displayName: { text: 'Legacy Smiles Clinic' },
    formattedAddress: '45 Sheikh Zayed Rd, Dubai, UAE',
    addressComponents: [
      { longText: 'Dubai', types: ['locality'] },
      { longText: 'United Arab Emirates', types: ['country'] },
    ],
    websiteUri: 'http://legacy-smiles.example',
    internationalPhoneNumber: '+971 4 555 0102',
    primaryTypeDisplayName: { text: 'Dental clinic' },
    rating: 4.4,
    userRatingCount: 55,
    businessStatus: 'OPERATIONAL',
    googleMapsUri: 'https://maps.google.com/?cid=20281119596374313555',
  },
  {
    id: 'place_3',
    displayName: { text: 'Closed Forever Dental' },
    formattedAddress: 'Old Rd, Dubai, UAE',
    businessStatus: 'CLOSED_PERMANENTLY',
    googleMapsUri: 'https://maps.google.com/?cid=30281119596374313556',
  },
];

async function fixture(t: TestContext, opts: { publishTraining?: boolean } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track2-disc-'));
  let searchCalls = 0;
  const app = createApp({
    dataDir,
    runJobs: false,
    generate: async () => ({}),
    googlePlacesSearch: async () => {
      searchCalls++;
      return samplePlaces;
    },
    fetchWebsite: async (url) => {
      if (url.includes('legacy-smiles.example')) {
        return {
          url: 'http://legacy-smiles.example/',
          content: 'Legacy Smiles Clinic Copyright 2018',
          truncated: false,
          health: {
            viewport: false,
            socialLink: false,
            bytes: 12_000,
            durationMs: 300,
            copyrightYear: 2018,
          },
        };
      }
      throw new Error('Unreachable');
    },
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  app.db
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_provider', 'openai')")
    .run();
  app.db
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_api_key', 'test-dummy-key')")
    .run();

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Discovery Admin',
    username: 'disc-admin',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const p1 = (await admin('post', '/projects').send({ name: 'Dubai Clinics' })).body as Project;
  const p2 = (await admin('post', '/projects').send({ name: 'Private Project' })).body as Project;

  if (opts.publishTraining !== false) {
    app.db
      .prepare(
        `INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by)
         VALUES (?,1,?,?,?,?)`,
      )
      .run(
        p1.id,
        p1.revision,
        JSON.stringify({
          project: p1,
          sources: [],
          rubric: {
            summary: 'Local clinics',
            criteria: ['Needs website'],
            exclusions: [],
            questions: [],
            categories: [],
          },
        }),
        new Date().toISOString(),
        'Discovery Admin',
      );
    app.db
      .prepare('UPDATE projects SET active_version=1, trained_revision=revision WHERE id=?')
      .run(p1.id);
  }

  return { ...app, admin, p1, p2, getSearchCalls: () => searchCalls };
}

test('Google Places settings are admin-only, encrypted at rest, testable, and clearable', async (t) => {
  const f = await fixture(t);

  // Create researcher
  const resUser = await f.admin('post', '/users').send({
    name: 'Researcher',
    username: 'disc-researcher',
    password,
    role: 'researcher',
  });
  assert.equal(resUser.status, 201);
  await f.admin('put', `/users/${resUser.body.id}/projects`).send({ project_ids: [f.p1.id] });
  const researcher = request.agent(f.app);
  const login = await call(researcher, 'post', '/auth/login', '').send({
    username: 'disc-researcher',
    password,
    portal: 'guest',
  });
  assert.equal(login.status, 200);

  // Researcher gets 403 on settings
  assert.equal(
    (await call(researcher, 'get', '/settings/google-places', login.body.csrf_token)).status,
    403,
  );
  assert.equal(
    (
      await call(researcher, 'put', '/settings/google-places', login.body.csrf_token).send({
        api_key: 'AIzaSyFakeKey1234567890',
      })
    ).status,
    403,
  );

  // Admin saves key -> encrypted in DB, masked in response
  const saved = await f.admin('put', '/settings/google-places').send({
    api_key: 'AIzaSyTestSecretKey9876',
  });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.body.has_key, true);
  assert.equal(saved.body.key_preview, '••••9876');
  assert.equal(saved.body.source, 'saved');
  assert.doesNotMatch(saved.text, /AIzaSyTestSecretKey9876/);

  const rawDb = f.db
    .prepare("SELECT value FROM settings WHERE key='google_places_api_key'")
    .get() as { value: string };
  assert.ok(rawDb.value && !rawDb.value.includes('AIzaSyTestSecretKey9876'));

  // Test connection succeeds with injected search stub
  const tested = await f.admin('post', '/settings/google-places/test').send({});
  assert.equal(tested.status, 200, tested.text);
  assert.equal(tested.body.status?.ok, true);

  // Clear key
  const cleared = await f.admin('put', '/settings/google-places').send({ clear_api_key: true });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.body.has_key, false);
  assert.equal(cleared.body.source, 'none');
});

test('POST /leads/discover previews places, filters closed, flags duplicates, checks site health, and respects project scope', async (t) => {
  const f = await fixture(t);

  // Configure Google Places key
  await f.admin('put', '/settings/google-places').send({ api_key: 'AIzaSyTestSecretKey1234' });

  // Pre-seed Legacy Smiles Clinic as an existing lead in p1
  const existing = await f.admin('post', `/projects/${f.p1.id}/leads`).send({
    name: 'Legacy Smiles Clinic',
    website: 'http://legacy-smiles.example',
  });
  assert.equal(existing.status, 201);

  // Discover with site health check enabled
  const preview = await f.admin('post', `/projects/${f.p1.id}/leads/discover`).send({
    query: 'dental clinics',
    location: 'Dubai, UAE',
    max_results: 20,
    check_site_health: true,
  });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.candidates.length, 2); // CLOSED_PERMANENTLY filtered out

  const oasis = preview.body.candidates.find(
    (c: { name: string }) => c.name === 'Oasis Dental Clinic',
  );
  const legacy = preview.body.candidates.find(
    (c: { name: string }) => c.name === 'Legacy Smiles Clinic',
  );

  assert.equal(oasis.existing_lead_id, null);
  assert.equal(oasis.city, 'Dubai');
  assert.equal(oasis.country, 'United Arab Emirates');
  assert.equal(oasis.phone, '+971 4 555 0101');
  assert.deepEqual(oasis.site_health_findings, ['No website']);

  assert.equal(legacy.existing_lead_id, existing.body.id);
  assert.ok(legacy.site_health_findings.includes('HTTP only'));
  assert.ok(legacy.site_health_findings.includes('No mobile viewport'));
  assert.ok(legacy.site_health_findings.includes('Old copyright'));

  // Preview wrote nothing to DB (still only 1 lead)
  const count = f.db
    .prepare('SELECT COUNT(*) FROM leads WHERE project_id=?')
    .pluck()
    .get(f.p1.id);
  assert.equal(count, 1);

  // Unassigned researcher gets 404 on both discover and discover/import
  const resUser = await f.admin('post', '/users').send({
    name: 'Other Res',
    username: 'disc-unassigned',
    password,
    role: 'researcher',
  });
  assert.equal(resUser.status, 201);
  const resAgent = request.agent(f.app);
  const login = await call(resAgent, 'post', '/auth/login', '').send({
    username: 'disc-unassigned',
    password,
    portal: 'guest',
  });
  assert.equal(
    (
      await call(
        resAgent,
        'post',
        `/projects/${f.p2.id}/leads/discover`,
        login.body.csrf_token,
      ).send({ query: 'dental', location: 'Dubai' })
    ).status,
    404,
  );
  assert.equal(
    (
      await call(
        resAgent,
        'post',
        `/projects/${f.p2.id}/leads/discover/import`,
        login.body.csrf_token,
      ).send({ leads: [{ place_id: 'x', name: 'Test Co' }] })
    ).status,
    404,
  );
});

test('POST /leads/discover/import stores phone citation, non-PII list_data, skips duplicates, and handles qualify job conflicts cleanly', async (t) => {
  const f = await fixture(t, { publishTraining: true });

  // Import Oasis Dental Clinic + qualify: true
  const imp1 = await f.admin('post', `/projects/${f.p1.id}/leads/discover/import`).send({
    leads: [
      {
        place_id: 'place_1',
        name: 'Oasis Dental Clinic',
        website: '',
        phone: '+971 4 555 0101',
        city: 'Dubai',
        country: 'United Arab Emirates',
        industry: 'Dental clinic',
        rating: 4.8,
        review_count: 142,
        google_maps_url: 'https://maps.google.com/?cid=10281119596374313554',
      },
    ],
    qualify: true,
  });
  assert.equal(imp1.status, 200, imp1.text);
  assert.equal(imp1.body.created_ids.length, 1);
  assert.equal(imp1.body.skipped_count, 0);
  assert.ok(imp1.body.job_id > 0);
  assert.equal(imp1.body.qualify_warning, '');

  const leadId = imp1.body.created_ids[0] as number;

  // Verify phone citation stored with source_kind = 'google_places'
  const citation = f.db
    .prepare(
      'SELECT field, value, evidence, source_url, source_kind FROM lead_research_citations WHERE lead_id=?',
    )
    .get(leadId) as Record<string, string>;
  assert.deepEqual(citation, {
    field: 'contact_phone',
    value: '+971 4 555 0101',
    evidence: 'Listed business phone on Google Places',
    source_url: 'https://maps.google.com/?cid=10281119596374313554',
    source_kind: 'google_places',
  });

  // Verify list_data stored Google Maps URL, rating, reviews, category
  const rawListData = f.db
    .prepare('SELECT list_data FROM leads WHERE id=?')
    .pluck()
    .get(leadId) as string;
  const parsedList = JSON.parse(rawListData) as Record<string, string>;
  assert.equal(parsedList['Google maps'], 'https://maps.google.com/?cid=10281119596374313554');
  assert.equal(parsedList['Google rating'], '4.8');
  assert.equal(parsedList['Google reviews'], '142');
  assert.equal(parsedList['Google category'], 'Dental clinic');

  // While job from imp1 is still RUNNING, import a second batch (1 dup + 1 new) with qualify: true
  // -> must commit the new lead, skip the duplicate, and return job_id: null + qualify_warning
  const imp2 = await f.admin('post', `/projects/${f.p1.id}/leads/discover/import`).send({
    leads: [
      {
        place_id: 'place_1',
        name: 'Oasis Dental Clinic',
        phone: '+971 4 555 0101',
      },
      {
        place_id: 'place_2',
        name: 'Legacy Smiles Clinic',
        website: 'http://legacy-smiles.example',
        phone: '+971 4 555 0102',
        city: 'Dubai',
        country: 'United Arab Emirates',
      },
    ],
    qualify: true,
  });
  assert.equal(imp2.status, 200, imp2.text);
  assert.equal(imp2.body.created_ids.length, 1);
  assert.equal(imp2.body.skipped_count, 1);
  assert.equal(imp2.body.job_id, null);
  assert.ok(imp2.body.qualify_warning.length > 0);

  // discover/import refuses private/localhost/internal website URLs with 400
  for (const badSite of [
    'http://127.0.0.1:8080',
    'http://localhost/admin',
    'https://db.internal',
    'https://intranet',
  ]) {
    const refused = await f.admin('post', `/projects/${f.p1.id}/leads/discover/import`).send({
      leads: [{ place_id: 'bad_1', name: 'Bad Site Co', website: badSite }],
      qualify: false,
    });
    assert.equal(
      refused.status,
      400,
      `Expected 400 for ${badSite}, got ${refused.status}: ${refused.text}`,
    );
  }
});

test('POST /leads/discover blanks private/unusable websiteUri from Places preview and never fetches it', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track2-disc-ssrf-'));
  const fetchedUrls: string[] = [];
  const app = createApp({
    dataDir,
    runJobs: false,
    googlePlacesSearch: async () => [
      {
        id: 'place_local',
        displayName: { text: 'Internal Host Clinic' },
        websiteUri: 'http://127.0.0.1:8080/secret',
        businessStatus: 'OPERATIONAL',
      },
    ],
    fetchWebsite: async (url) => {
      fetchedUrls.push(url);
      throw new Error('Should not be called');
    },
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Admin',
    username: 'ssrf-admin',
    password,
  });
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);
  await admin('put', '/settings/google-places').send({ api_key: 'AIzaSyTestSecretKey1234' });
  const proj = (await admin('post', '/projects').send({ name: 'SSRF Guard' })).body as Project;

  const preview = await admin('post', `/projects/${proj.id}/leads/discover`).send({
    query: 'clinics',
    location: 'Dubai',
    max_results: 20,
    check_site_health: true,
  });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.candidates.length, 1);
  assert.equal(preview.body.candidates[0].website, '');
  assert.deepEqual(preview.body.candidates[0].site_health_findings, ['No website']);
  assert.deepEqual(fetchedUrls, []);
});
