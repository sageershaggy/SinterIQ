import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { listData } from '../server/import';
import { researchedSql } from '../server/lead-filters';
import { createLeadResearch } from '../server/lead-research';
import type { Lead, Project } from '../shared/types';

const password = 'Disposable-track2-prov-2026';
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

test('listData preserves validated Google Maps CID URLs while still stripping phones, emails, and LinkedIn profiles', () => {
  const result = listData({
    'Google Maps': 'https://maps.google.com/?cid=10281119596374313554',
    'Google Maps Place': 'https://www.google.com/maps/place/?q=place_id:ChIJ123456789012345',
    'Maps With Email': 'https://maps.google.com/?q=alice@example.com',
    'Phone Note': '+971 50 123 4567',
    'Email Note': 'a@b.com',
    'Profile Note': 'https://www.linkedin.com/in/someone',
    'Google Rating': '4.8',
  });

  assert.equal(result['Google maps'], 'https://maps.google.com/?cid=10281119596374313554');
  assert.equal(
    result['Google maps place'],
    'https://www.google.com/maps/place/?q=place_id:ChIJ123456789012345',
  );
  assert.equal(result['Google rating'], '4.8');
  assert.equal(result['Maps with email'], undefined);
  assert.equal(result['Phone note'], undefined);
  assert.equal(result['Email note'], undefined);
  assert.equal(result['Profile note'], undefined);
});

test('google_places citation is isolated from website evidence, researchedSql, and Jev quick-decision, yet visible in research-profile and erased with contact', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track2-prov-'));
  let capturedJevState = '';
  const app = createApp({
    dataDir,
    runJobs: false,
    createDecision: async ({ state }) => {
      capturedJevState = typeof state === 'string' ? state : JSON.stringify(state);
      return {
        model: 'test-jev',
        latency_ms: 10,
        answers: {
          c1: { type: 'choice', choice: 'unknown', probabilities: { unknown: 0.9 } },
          overall: { type: 'score', score: 1 },
        },
      };
    },
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Prov Admin',
    username: 'prov-admin',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  // Set Jev API key
  const jevKey = await admin('put', '/settings/jev').send({
    api_key: 'sk-or-v1-testkey0123456789abcdefghij',
  });
  assert.equal(jevKey.status, 200, jevKey.text);

  const proj = (await admin('post', '/projects').send({ name: 'Local SMB Project' }))
    .body as Project;

  // Publish training so quick-decision can run
  app.db
    .prepare(
      `INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by)
       VALUES (?,1,?,?,?,?)`,
    )
    .run(
      proj.id,
      proj.revision,
      JSON.stringify({
        project: proj,
        sources: [],
        rubric: {
          summary: 'Local clinics needing websites',
          criteria: ['Has no modern website'],
          exclusions: [],
          questions: [],
          categories: [],
        },
      }),
      new Date().toISOString(),
      'Prov Admin',
    );
  app.db
    .prepare('UPDATE projects SET active_version=1, trained_revision=revision WHERE id=?')
    .run(proj.id);

  // Create a no-website lead with a Google Places business phone
  const leadRes = await admin('post', `/projects/${proj.id}/leads`).send({
    name: 'Oasis Dental Clinic',
    website: '',
    city: 'Dubai',
    country: 'UAE',
    contact_phone: '+971 4 555 0199',
  });
  assert.equal(leadRes.status, 201, leadRes.text);
  const leadId = leadRes.body.id as number;

  // Insert google_places phone citation
  app.db
    .prepare(
      `INSERT INTO lead_research_citations
        (project_id, lead_id, field, value, evidence, source_url, source_kind, created_at, created_by)
       VALUES (?, ?, 'contact_phone', ?, 'Listed business phone on Google Places', 'https://maps.google.com/?cid=10281119596374313554', 'google_places', ?, 'Prov Admin')`,
    )
    .run(proj.id, leadId, '+971 4 555 0199', new Date().toISOString());

  // Also insert a website contact_email citation to verify contact_* never leaks to Jev either
  app.db
    .prepare(
      `INSERT INTO lead_research_citations
        (project_id, lead_id, field, value, evidence, source_url, source_kind, created_at, created_by)
       VALUES (?, ?, 'contact_email', 'secret@oasis.example', 'Email secret@oasis.example', 'https://oasis.example/contact', 'website', ?, 'Prov Admin')`,
    )
    .run(proj.id, leadId, new Date().toISOString());

  // 1. qualificationContext must NOT produce kind:'website' evidence from the google_places citation alone
  app.db
    .prepare("DELETE FROM lead_research_citations WHERE project_id=? AND lead_id=? AND source_kind='website'")
    .run(proj.id, leadId);

  const freshProject = app.db.prepare('SELECT * FROM projects WHERE id=?').get(proj.id) as Project;
  const freshLead = app.db.prepare('SELECT * FROM leads WHERE id=?').get(leadId) as Lead;
  const lr = createLeadResearch({
    db: app.db,
    getProject: () => freshProject,
    generate: async () => ({}),
  });
  const ctx = lr.qualificationContext(freshProject, freshLead, null, [], 'E1', []);
  assert.equal(ctx.evidence, null, 'google_places citation must not create kind:website evidence');
  assert.equal(ctx.origin.contact_phone, 'record');

  // 2. researchedSql must NOT mark the lead as researched
  const isResearched = app.db
    .prepare(`SELECT 1 FROM leads l WHERE l.id=? AND ${researchedSql}`)
    .get(leadId);
  assert.equal(isResearched, undefined, 'google_places citation must not match researchedSql');

  // 3. quick-decision must NEVER send google_places citation or any contact_* citation to Jev
  app.db
    .prepare(
      `INSERT INTO lead_research_citations
        (project_id, lead_id, field, value, evidence, source_url, source_kind, created_at, created_by)
       VALUES (?, ?, 'contact_email', 'secret@oasis.example', 'Email secret@oasis.example', 'https://oasis.example/contact', 'website', ?, 'Prov Admin')`,
    )
    .run(proj.id, leadId, new Date().toISOString());

  const qd = await admin('post', `/projects/${proj.id}/leads/${leadId}/quick-decision`).send({});
  assert.equal(qd.status, 200, qd.text);
  assert.doesNotMatch(capturedJevState, /\+971 4 555 0199/);
  assert.doesNotMatch(capturedJevState, /Google Places/);
  assert.doesNotMatch(capturedJevState, /secret@oasis\.example/);

  // 4. research-profile returns the google_places citation with source_kind='google_places' once qualified
  app.db
    .prepare(
      "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','QUALIFIED',1,'Prov Admin',?,'person','')",
    )
    .run(proj.id, leadId, new Date().toISOString());
  const profile = await admin('get', `/projects/${proj.id}/leads/${leadId}/research-profile`);
  assert.equal(profile.status, 200, profile.text);
  const phoneCit = profile.body.citations.find(
    (c: { field: string }) => c.field === 'contact_phone',
  );
  assert.ok(phoneCit, 'Expected contact_phone citation in research-profile');
  assert.equal(phoneCit.source_kind, 'google_places');

  // 5. Erasing the lead's contact deletes the google_places contact_phone citation too
  const erased = await admin('delete', `/projects/${proj.id}/leads/${leadId}/contact`);
  assert.equal(erased.status, 200, erased.text);
  const remaining = app.db
    .prepare("SELECT COUNT(*) FROM lead_research_citations WHERE lead_id=? AND field LIKE 'contact_%'")
    .pluck()
    .get(leadId);
  assert.equal(remaining, 0);
});
