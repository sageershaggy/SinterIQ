import { checkedCompany } from './company-check-fixture';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Evidence, Project, Qualification } from '../shared/types';

const criterion = 'Needs to integrate a CRM';
const category = 'CRM integration';
const quote = 'We need help integrating our CRM.';
const password = 'Disposable-signal-evidence-user';

async function fixture(t: TestContext, options: { name?: string; website?: string } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-signal-evidence-'));
  const postedAt = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
  let evaluated: Evidence[] = [];
  const { app, db } = createApp({
    dataDir: directory,
    runJobs: false,
    webSearch: async () => [],
    fetchWebsite: async () => {
      throw new Error('Website could not be reached');
    },
    generate: async (_config, system, input) => {
      if (system.includes('Extract a buying signal'))
        return {
          company_name: options.name ?? 'Acme Services',
          company_website: options.website ?? '',
          matched_category: category,
          quote,
          posted_at: postedAt,
        };
      if (system.includes('candidate official website domains')) return { domains: [] };
      if (system.includes('extract company facts')) return { fields: [] };
      assert.match(system, /Evaluate this lead/);
      evaluated = (input as { evidence: Evidence[] }).evidence;
      const source_ids = [evaluated.find((item) => item.kind === 'job_posting')?.id ?? 'E1'];
      return {
        decision: 'QUALIFIED',
        score: 100,
        confidence: 90,
        summary: quote,
        criteria: [{ criterion, outcome: 'MATCH', evidence: quote, source_ids }],
        exclusions: [],
        service_fit: [{ category, fit: 'GOOD', reason: quote, source_ids }],
        opportunity: { summary: quote, source_ids },
        outreach: { contact_name: 'Example Contact', contact_source_ids: source_ids },
        gaps: [],
        next_steps: [],
      };
    },
  });
  t.after(() => {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const agent = request.agent(app);
  const post = (url: string, body?: object, csrf = '') => {
    const pending = agent
      .post('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? pending : pending.send(body);
  };
  const setup = await post('/auth/setup', {
    name: 'Signals QA',
    username: 'signal-evidence-qa',
    password,
  });
  assert.equal(setup.status, 201, setup.text);
  const authenticated = (url: string, body?: object) => post(url, body, setup.body.csrf_token);
  async function project(name: string) {
    const created = await authenticated('/projects', { name });
    assert.equal(created.status, 201, created.text);
    const project = created.body as Project;
    db.prepare(
      'INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,?,?,?,?)',
    ).run(
      project.id,
      project.revision,
      JSON.stringify({
        project,
        sources: [],
        rubric: {
          summary: 'Find CRM projects',
          criteria: [criterion],
          exclusions: [],
          questions: [],
          categories: [{ name: category, description: 'Integrate CRM systems' }],
        },
      }),
      new Date().toISOString(),
      'Signals QA',
    );
    db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(
      project.id,
    );
    return '/projects/' + project.id;
  }
  const base = await project('CRM signals');
  async function signal(number: number, title: string, text = quote) {
    const url = `https://boards.greenhouse.io/acme/jobs/${number}`;
    const created = await authenticated(base + '/signals', { url, title, text });
    assert.equal(created.status, 201, created.text);
    return created.body.signal as { id: number; url: string; captured_at: string };
  }
  return { authenticated, post, project, base, signal, postedAt, db, evidence: () => evaluated };
}

test('accept links one company lead, qualifies from its posts and resolves signal fields', async (t) => {
  const f = await fixture(t);
  const original = await f.signal(1, 'CRM integration at Acme Services');
  const accept = `/signals/${original.id}/accept`;
  assert.equal((await f.post(f.base + accept)).status, 403);
  const other = await f.project('Independent project');
  assert.equal((await f.authenticated(other + accept)).status, 404);
  const first = await f.authenticated(f.base + accept);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.body.signal.status, 'ACCEPTED');
  assert.equal(first.body.created, true);
  const lead = `${f.base}/leads/${first.body.lead_id}`;
  assert.equal(f.evidence().length, 0);
  const repeat = await f.authenticated(f.base + accept);
  assert.equal(repeat.status, 200, repeat.text);
  assert.equal(repeat.body.created, false);
  assert.equal(repeat.body.lead_id, first.body.lead_id);

  const followup = await f.signal(2, 'CRM < upgrade at Acme Services');
  const accepted = await f.authenticated(`${f.base}/signals/${followup.id}/accept`);
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal(accepted.body.created, false);
  assert.equal(accepted.body.lead_id, first.body.lead_id);
  const qualified = await f.authenticated(lead + '/qualify');
  assert.equal(qualified.status, 200, qualified.text);
  const posts = f.evidence().filter((item) => item.kind === 'job_posting');
  assert.deepEqual(
    posts.map(({ url }) => url),
    [followup.url, original.url],
  );
  assert.deepEqual(posts[0], {
    id: 'E2',
    kind: 'job_posting',
    title: `Job posting (${f.postedAt}) (older than 90 days)`,
    url: followup.url,
    content: quote,
    captured_at: followup.captured_at,
  });
  const result = qualified.body.result as Qualification;
  assert.equal(result.criteria[0].outcome, 'MATCH');
  assert.equal(result.service_fit?.[0].fit, 'GOOD');
  assert.equal(result.outreach.contact_name, '');
  assert.equal(result.decision, 'QUALIFIED');
  assert.ok(result.gaps.some((gap) => gap.startsWith('No public website evidence')));

  checkedCompany(f.db,Number(f.base.split('/').at(-1)),first.body.lead_id);
  const marked = await f.authenticated(f.base + '/leads/decision', {
    ids: [first.body.lead_id],
    decision: 'QUALIFIED',
  });
  assert.equal(marked.status, 200, marked.text);

  const draft = { html: '<p>{{signal_title}} | {{signal_source}} | {{signal_date}}</p>' };
  const preview = await f.authenticated(lead + '/email/preview', draft);
  assert.equal(preview.status, 200, preview.text);
  assert.match(preview.body.html, /CRM &lt; upgrade/);
  assert.match(preview.body.text, new RegExp(`greenhouse \\| ${f.postedAt}`));
  assert.deepEqual(preview.body.missing_merge_fields, []);

  const otherLead = await f.authenticated(other + '/leads', { name: 'Acme Services' });
  assert.equal(otherLead.status, 201, otherLead.text);
  const otherProjectId = Number(other.split('/').at(-1));
  f.db
    .prepare(
      "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','QUALIFIED',1,'Signals QA',?,'person','')",
    )
    .run(otherProjectId, otherLead.body.id, new Date().toISOString());
  const withoutSignal = await f.authenticated(
    `${other}/leads/${otherLead.body.id}/email/preview`,
    draft,
  );
  assert.equal(withoutSignal.status, 200, withoutSignal.text);
  assert.deepEqual(withoutSignal.body.missing_merge_fields, [
    'signal_title',
    'signal_source',
    'signal_date',
  ]);
});

test('a job post never stands in for an unreadable company website', async (t) => {
  const f = await fixture(t, { website: 'https://unread-acme.example.com' });
  const saved = await f.signal(1, 'CRM project at Acme Services (https://unread-acme.example.com)');
  const accepted = await f.authenticated(`${f.base}/signals/${saved.id}/accept`);
  assert.equal(accepted.status, 200, accepted.text);
  const qualified = await f.authenticated(`${f.base}/leads/${accepted.body.lead_id}/qualify`);
  assert.equal(qualified.status, 200, qualified.text);
  const result = qualified.body.result as Qualification;
  assert.equal(result.criteria[0].outcome, 'MATCH');
  assert.equal(result.decision, 'NEEDS_REVIEW');
  assert.match(result.blockers?.[0] ?? '', /website on record .* could not be read/);
});

test('accept cannot link or create a lead from unsupported company identity', async (t) => {
  const invented = 'https://unrelated.example.com';
  const f = await fixture(t, { website: invented });
  const unrelated = await f.authenticated(f.base + '/leads', {
    name: 'Unrelated Company',
    website: invented,
  });
  assert.equal(unrelated.status, 201, unrelated.text);

  const unsupported = await f.signal(1, 'CRM project');
  const identity = f.db.prepare(
    'SELECT company_name,company_website,status,lead_id FROM signals WHERE project_id=? AND id=?',
  );
  const projectId = Number(f.base.split('/').at(-1));
  assert.deepEqual(identity.get(projectId, unsupported.id), {
    company_name: '',
    company_website: '',
    status: 'NEW',
    lead_id: null,
  });

  const legacyIdentity = f.db.prepare(
    'UPDATE signals SET company_name=?,company_website=? WHERE project_id=? AND id=?',
  );
  legacyIdentity.run('Acme Services', invented, projectId, unsupported.id);
  const refused = await f.authenticated(`${f.base}/signals/${unsupported.id}/accept`);
  assert.equal(refused.status, 409, refused.text);

  const named = await f.signal(2, 'CRM project at Acme Services');
  legacyIdentity.run('Acme Services', invented, projectId, named.id);
  const accepted = await f.authenticated(`${f.base}/signals/${named.id}/accept`);
  assert.equal(accepted.status, 200, accepted.text);
  assert.notEqual(accepted.body.lead_id, unrelated.body.id);
  assert.equal(accepted.body.signal.company_website, '');
  assert.equal(accepted.body.created, true);

  legacyIdentity.run('', invented, projectId, named.id);
  const repeated = await f.authenticated(`${f.base}/signals/${named.id}/accept`);
  assert.equal(repeated.status, 200, repeated.text);
  assert.equal(repeated.body.lead_id, accepted.body.lead_id);
  assert.equal(repeated.body.created, false);
});
