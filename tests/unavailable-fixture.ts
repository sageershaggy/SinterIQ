import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash, now } from '../server/database';
import { AiUnavailable } from '../server/ai-dispatch';

export const refusal = new AiUnavailable('busy', 'AI is busy. Try again soon.');
export const refuse = async () => {
  throw refusal;
};
export const rubric = {
  summary: 'Pumps',
  criteria: ['Manufactures pumps'],
  exclusions: [],
  questions: [],
  categories: [{ name: 'CRM integration', description: 'Integrate CRM systems.' }],
};
export const website = 'https://pumps.example.org';
export const original =
  'Pump Works manufactures pumps for marine vessels. Our plant runs automated CNC machining lines. We serve shipyards across Northern Europe.';
export const row = {
  name: 'Pump Works',
  website: '',
  country: '',
  city: '',
  industry: '',
  employee_count: '',
  contact_name: '',
  contact_role: '',
  contact_email: '',
  contact_phone: '',
  notes: '',
};

export function fixture(t: TestContext, overrides: Partial<Parameters<typeof createApp>[0]> = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-unavailable-'));
  const options = {
    dataDir,
    runJobs: false,
    generate: refuse,
    createDecision: refuse,
    fetchWebsite: async (url: string) => ({
      url,
      content:
        original + ' Pump Works launched a dedicated subsea actuator repair division in Rotterdam.',
      truncated: false,
      links: [],
    }),
    fetchText: async () => 'User-agent: *\nAllow: /',
    webSearch: refuse,
    tavilySearch: refuse,
    googlePlacesSearch: refuse,
    converse: refuse,
    ...overrides,
  };
  let state = createApp(options);
  t.after(() => {
    state.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const { db, secrets } = state;
  db.prepare(
    "INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at) VALUES(1,'manager','Manager','admin','unused',1,?)",
  ).run(now());
  db.prepare(
    "INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,1,'csrf',?)",
  ).run(hash('1'.repeat(64)), Date.now() + 3600000);
  const key = (name: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)')
      .run(name, secrets.encrypt('offline-test-key'));
  key('api_key');
  for (const id of [1, 2]) {
    db.prepare(
      'INSERT INTO projects(id,name,active_version,trained_revision,created_at,updated_at) VALUES(?,?,1,1,?,?)',
    ).run(id, 'Project ' + id, now(), now());
    db.prepare(
      "INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES(?,1,1,?,?,'Manager')",
    ).run(id, JSON.stringify({ project: { name: 'Project ' + id }, rubric, sources: [] }), now());
  }
  const post = (route: string, data: object = {}, project = 1) =>
    request(state.app)
      .post('/api/projects/' + project + '/' + route)
      .set({
        Cookie: 'innovista_session=' + '1'.repeat(64),
        'X-Requested-With': 'Innovista',
        'X-CSRF-Token': 'csrf',
      })
      .send(data);
  const lead = async (fields: object = {}, project = 1) =>
    (await post('leads', { name: 'Pump Works', ...fields }, project).expect(201)).body.id as number;
  async function qualified(project = 1, host = website) {
    const id = await lead(
      {
        name: host === website ? 'Pump Works' : 'Valve Works',
        website: host,
        contact_email: 'buyer@' + new URL(host).hostname,
      },
      project,
    );
    db.prepare(
      "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES (?,?,'NEW','QUALIFIED','Tester',?)",
    ).run(project, id, now());
    const evidence = [
      {
        id: 'E1',
        kind: 'site_health',
        title: 'Website health',
        url: host,
        content: 'Slow mobile catalog',
        captured_at: now(),
      },
    ];
    const result = {
      service_fit: [
        { category: 'Catalog', fit: 'GOOD', reason: 'Simplify quote requests', source_ids: ['E1'] },
      ],
    };
    const run = db
      .prepare(
        "INSERT INTO qualification_runs(project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by) VALUES(?,?,1,1,?,?,'test','test',?,'Tester')",
      )
      .run(project, id, JSON.stringify(result), JSON.stringify(evidence), now());
    db.prepare(
      "UPDATE leads SET status='QUALIFIED',score=90,latest_run_id=?,training_version=1,qualified_revision=revision WHERE project_id=? AND id=?",
    ).run(run.lastInsertRowid, project, id);
    return id;
  }
  return {
    ...state,
    post,
    lead,
    qualified,
    key,
    restart(runJobs = false) {
      state.db.close();
      state = createApp({ ...options, runJobs });
      return state;
    },
  };
}
