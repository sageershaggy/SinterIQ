import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../server/app';
import { getLead, getProject, leadFilter, leadQuerySchema } from '../server/lead-query';
import { addedRange, leadFacetShape, leadOrder } from '../server/lead-filters';
import { backfillPotentialPartners, competitorOnly } from '../server/potential-partners';
import { previewAssignmentRules } from '../server/assign-rules';
import { assertStageOpen } from '../server/gate';
import { parse } from 'csv-parse/sync';
import { HttpError } from '../server/validation';
import { type Generate } from '../server/ai';
import {
  AI_QUALIFIED,
  AI_SAID_QUALIFIED,
  facetParams,
  emptyFacets,
  qualificationFilters,
  qualificationStates,
  type LeadFacetOptions,
} from '../shared/lead-filters';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;

const rubric = {
  summary: 'Find pump manufacturers with engineering teams.',
  criteria: ['Manufactures pumps'],
  exclusions: ['Manufactures bearings'],
  questions: [],
};
const generated: Generate = async (_config, system, input) => {
  if (system.includes('proposed qualification rubric')) return rubric;
  // Qualification researches a record with blank fields first; this model finds nothing.
  if (system.includes('candidate official website domains')) return { domains: [] };
  if (system.includes('extract company facts')) return { fields: [], notes: [] };
  const snapshot = (input as { approved_training: TrainingSnapshot }).approved_training;
  // A bearing maker meets the exclusion on its own page, so the run itself says Not a target.
  const bearings = (input as { lead: { name: string } }).lead.name.includes('Bearings');
  return {
    decision: 'QUALIFIED',
    score: 99,
    confidence: 90,
    summary: 'This company manufactures pumps with its own engineering team.',
    criteria: snapshot.rubric.criteria.map((criterion) => ({
      criterion,
      outcome: 'MATCH',
      evidence: 'The company describes its pump manufacturing.',
      source_ids: ['E2'],
    })),
    exclusions: snapshot.rubric.exclusions.map((criterion) => ({
      criterion,
      outcome: bearings ? 'MATCH' : 'NO_MATCH',
      ...(bearings ? { trigger_quote: 'The company makes ball bearings.' } : {}),
      evidence: bearings ? 'The company makes ball bearings.' : 'The company buys its bearings.',
      source_ids: ['E2'],
    })),
    gaps: [],
    next_steps: [],
    outreach: {
      contact_name: '',
      contact_role: '',
      contact_source_ids: [],
      why_qualified: '',
      call_script: '',
    },
  };
};

function fixture(generate: Generate = generated) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-filters-'));
  const { app, db } = createApp({
    dataDir: dir,
    generate,
    fetchWebsite: async (url) => ({
      url,
      content:
        (url.includes('bearings-works') ? 'The company makes ball bearings. ' : '') +
        'Example company designs and manufactures industrial pumps with its own engineering team. ' +
        url,
      truncated: false,
      links: [],
    }),
  });
  const agent = request.agent(app);
  let csrf = '';
  const send = (method: 'post' | 'put', url: string, body: object) =>
    agent[method]('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf)
      .send(body);
  return {
    app,
    db,
    agent,
    post: (url: string, body: object) => send('post', url, body),
    put: (url: string, body: object) => send('put', url, body),
    async setup() {
      const response = await send('post', '/auth/setup', {
        name: 'Test Administrator',
        username: 'test-admin',
        password: 'A-long-test-password-2026',
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      csrf = response.body.csrf_token;
    },
    dispose() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
type Fixture = ReturnType<typeof fixture>;

async function readyProject(f: Fixture, name = 'Pump Research', training = rubric) {
  const created = await f.post('/projects', { name, website: 'https://example.org' });
  assert.equal(created.status, 201);
  const id = created.body.id as number;
  let project: Project = (await f.agent.get('/api/projects/' + id)).body.project;
  const source = await f.post('/projects/' + id + '/sources', {
    revision: project.revision,
    title: 'Training brief',
    content: 'Target pump manufacturers with their own engineering teams.',
  });
  assert.equal(source.status, 201);
  project = (await f.agent.get('/api/projects/' + id)).body.project;
  const site = await f.post('/projects/' + id + '/sources/website', {
    revision: project.revision,
    url: 'https://example.org',
  });
  assert.equal(site.status, 201, JSON.stringify(site.body));
  project = (await f.agent.get('/api/projects/' + id)).body.project;
  const saved = await f.put('/projects/' + id + '/training/rubric', {
    revision: project.revision,
    rubric: training,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const published = await f.post('/projects/' + id + '/training/publish', {
    revision: saved.body.revision,
  });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  return published.body as Project;
}

const day = 24 * 60 * 60_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Seven leads that between them occupy every value of every facet, plus one lead in another
 * project that must never show up. Set directly in the database where the API would need a
 * model run, a call history or a week of waiting.
 */
async function seeded(f: Fixture) {
  await f.setup();
  const project = await readyProject(f);
  const base = '/projects/' + project.id + '/leads';
  const now = Date.now();
  const adminId = (
    f.db.prepare("SELECT id FROM accounts WHERE username='test-admin'").get() as { id: number }
  ).id;
  const specs = [
    {
      name: 'Alpha Pumps',
      industry: 'Pump manufacturing',
      country: 'Germany',
      city: 'Berlin',
      website: 'https://alpha.example.com',
      run: { status: 'QUALIFIED', score: 92 },
      assigned: true,
      calls: ['CONNECTED'],
      outreach: 'CONTACTED',
      created: new Date(now).toISOString(),
    },
    {
      name: 'Beta Law',
      industry: 'law firm',
      country: 'Germany',
      city: 'Munich',
      website: 'https://beta.example.com',
      run: { status: 'QUALIFIED', score: 65 },
      assigned: true,
      calls: [],
      outreach: 'REPLIED',
      created: new Date(now - 3 * day).toISOString(),
    },
    {
      name: 'Gamma Legal',
      industry: 'Law Firm',
      country: 'France',
      city: 'Paris',
      website: 'https://gamma.example.com',
      run: { status: 'NEEDS_REVIEW', score: 55 },
      assigned: false,
      // The most recent call decides: a callback request followed by an unanswered call.
      calls: ['CALLBACK', 'NO_ANSWER'],
      outreach: 'NOT_CONTACTED',
      created: new Date(now - 10 * day).toISOString(),
    },
    {
      name: 'Delta Trading',
      industry: '',
      country: '',
      city: '',
      website: '',
      run: null,
      assigned: false,
      calls: [],
      outreach: 'NOT_CONTACTED',
      created: new Date(now - 45 * day).toISOString(),
    },
    {
      name: 'Epsilon Works',
      industry: 'Pump manufacturing',
      country: 'France',
      city: '',
      website: 'https://epsilon.example.com',
      run: { status: 'NOT_A_TARGET', score: 30 },
      assigned: false,
      calls: ['CALLBACK'],
      outreach: 'NOT_CONTACTED',
      created: new Date(now - 20 * day).toISOString(),
    },
    {
      name: 'Zeta Stale',
      industry: 'Maintenance',
      country: 'UAE',
      city: 'Dubai',
      website: 'https://zeta.example.com',
      run: { status: 'QUALIFIED', score: 85, stale: true },
      assigned: false,
      calls: ['WRONG_CONTACT'],
      outreach: 'NOT_CONTACTED',
      // The legacy migration kept the old system's "YYYY-MM-DD HH:MM:SS" timestamps.
      created: '2020-01-01 10:00:00',
    },
    {
      name: 'Eta Raw Researched',
      industry: '',
      country: 'UAE',
      city: '',
      website: 'https://eta.example.com',
      run: null,
      assigned: false,
      calls: [],
      outreach: 'NOT_CONTACTED',
      created: new Date(now - 1000).toISOString(),
      cited: true,
    },
  ];
  const ids: Record<string, number> = {};
  for (const [index, spec] of specs.entries()) {
    const response = await f.post(base, {
      name: spec.name,
      industry: spec.industry,
      country: spec.country,
      city: spec.city,
      website: spec.website,
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const id = response.body.id as number;
    ids[spec.name] = id;
    f.db
      .prepare('UPDATE leads SET created_at=?,updated_at=?,outreach_status=? WHERE id=?')
      .run(spec.created, new Date(now - index * 60_000).toISOString(), spec.outreach, id);
    if (spec.run)
      f.db
        .prepare(
          'UPDATE leads SET status=?,score=?,confidence=80,latest_run_id=?,training_version=?,qualified_revision=revision-? WHERE id=?',
        )
        .run(
          spec.run.status,
          spec.run.score,
          9000 + index,
          project.active_version,
          'stale' in spec.run ? 1 : 0,
          id,
        );
    if (spec.assigned)
      f.db
        .prepare('UPDATE leads SET assigned_to=?,assigned_at=? WHERE id=?')
        .run(adminId, new Date(now).toISOString(), id);
    for (const outcome of spec.calls)
      f.db
        .prepare(
          'INSERT INTO call_logs (project_id,lead_id,outcome,notes,created_by,created_at) VALUES (?,?,?,?,?,?)',
        )
        .run(project.id, id, outcome, 'Logged in the test.', 'Test Administrator', spec.created);
    if ('cited' in spec)
      f.db
        .prepare(
          `INSERT INTO lead_research_citations
            (project_id,lead_id,field,value,evidence,source_url,created_at,created_by)
          VALUES (?,?,?,?,?,?,?,?)`,
        )
        .run(
          project.id,
          id,
          'country',
          'UAE',
          'Our workshop is in the UAE.',
          'https://eta.example.com',
          spec.created,
          'Test Administrator',
        );
  }
  // Another project's lead shares an industry and a country with this one and must never leak.
  const other = await f.post('/projects', { name: 'Other Project' });
  assert.equal(other.status, 201);
  const leaked = await f.post('/projects/' + other.body.id + '/leads', {
    name: 'Other Project Pumps',
    industry: 'Pump manufacturing',
    country: 'Germany',
  });
  assert.equal(leaked.status, 201);
  const list = (query: string) => f.agent.get('/api' + base + '?page_size=100&' + query);
  const names = async (query: string) => {
    const response = await list(query);
    assert.equal(response.status, 200, query + ' → ' + JSON.stringify(response.body));
    return (response.body.leads as Lead[]).map((lead) => lead.name).sort();
  };
  const exportNames = async (query: string) => {
    const response = await f.agent.get('/api' + base + '/export?' + query);
    assert.equal(response.status, 200, query + ' → ' + response.text);
    return response.text
      .replace(/^﻿/, '')
      .split('\r\n')
      .slice(1)
      .filter(Boolean)
      .map((line) => /^"((?:[^"]|"")*)"/.exec(line)![1].replace(/""/g, '"'));
  };
  return { project, base, adminId, ids, now, list, names, exportNames };
}

test('every Filters facet narrows the lead list on the server', async () => {
  const f = fixture();
  try {
    const { names, adminId, list, ids, project } = await seeded(f);
    const all = [
      'Alpha Pumps',
      'Beta Law',
      'Delta Trading',
      'Epsilon Works',
      'Eta Raw Researched',
      'Gamma Legal',
      'Zeta Stale',
    ];
    assert.deepEqual(await names(''), all);

    // Qualification: a partition that matches the badge the table shows.
    assert.deepEqual(await names('qualification=RAW'), ['Delta Trading', 'Eta Raw Researched']);
    // Beta has a legacy Qualified verdict at 65. Both views must follow today's badge.
    const beta = (await list('search=Beta')).body.leads[0];
    assert.equal(beta.status, 'NEEDS_REVIEW');
    assert.equal(beta.next_step, 'REVIEW_WITH_CLIENT');
    assert.deepEqual(await names('qualification=QUALIFIED'), ['Alpha Pumps']);
    assert.deepEqual(await names('qualification=NEEDS_REVIEW'), ['Beta Law', 'Gamma Legal']);
    assert.deepEqual(await names('status=NEEDS_REVIEW'), ['Beta Law', 'Gamma Legal']);
    assert.deepEqual(await names('qualification=NOT_QUALIFIED'), ['Epsilon Works']);
    assert.deepEqual(await names('qualification=REQUALIFY'), ['Zeta Stale']);
    assert.deepEqual(await names('qualification=RAW&qualification=QUALIFIED'), [
      'Alpha Pumps',
      'Delta Trading',
      'Eta Raw Researched',
    ]);
    // "AI qualified" is every analysed lead whatever the result, ORed with any state beside it.
    const analysed = ['Alpha Pumps', 'Beta Law', 'Epsilon Works', 'Gamma Legal', 'Zeta Stale'];
    assert.deepEqual(await names('qualification=AI_QUALIFIED'), analysed);
    assert.deepEqual(await names('qualification=AI_QUALIFIED&qualification=RAW'), all);
    assert.deepEqual(await names('qualification=AI_QUALIFIED&qualification=QUALIFIED'), analysed);
    // Its parameters stay in placeholder order beside the other facets'.
    assert.deepEqual(await names('qualification=RAW&qualification=AI_QUALIFIED&country=UAE'), [
      'Eta Raw Researched',
      'Zeta Stale',
    ]);
    assert.deepEqual(await names('qualification=AI_QUALIFIED&score=80_100&search=a'), [
      'Alpha Pumps',
      'Zeta Stale',
    ]);
    const stale = (await list('qualification=REQUALIFY')).body.leads as Lead[];
    assert.ok(stale.every((lead) => lead.stale));
    const current = (await list('qualification=QUALIFIED')).body.leads as Lead[];
    assert.ok(current.every((lead) => !lead.stale && lead.status === 'QUALIFIED'));

    // Fit score: the owner's ranges; an unscored lead is in none of them.
    assert.deepEqual(await names('score=80_100'), ['Alpha Pumps', 'Zeta Stale']);
    assert.deepEqual(await names('score=60_79'), ['Beta Law']);
    assert.deepEqual(await names('score=50_59'), ['Gamma Legal']);
    assert.deepEqual(await names('score=BELOW_50'), ['Epsilon Works']);
    assert.deepEqual(await names('score=80_100&score=BELOW_50'), [
      'Alpha Pumps',
      'Epsilon Works',
      'Zeta Stale',
    ]);

    // Call status, from the assignment and the most recent logged call.
    assert.deepEqual(await names('call=ASSIGNED'), ['Beta Law']);
    assert.deepEqual(await names('call=PENDING'), ['Gamma Legal']);
    assert.deepEqual(await names('call=COMPLETED'), ['Alpha Pumps']);
    assert.deepEqual(await names('call=FOLLOW_UP'), ['Epsilon Works', 'Zeta Stale']);
    assert.deepEqual(await names('call=NONE'), ['Delta Trading', 'Eta Raw Researched']);

    // Industry and location: case-insensitive, and an empty value selects the blank ones.
    assert.deepEqual(await names('industry=LAW%20FIRM'), ['Beta Law', 'Gamma Legal']);
    assert.deepEqual(await names('industry=Pump%20manufacturing'), [
      'Alpha Pumps',
      'Epsilon Works',
    ]);
    assert.deepEqual(await names('industry='), ['Delta Trading', 'Eta Raw Researched']);
    assert.deepEqual(await names('industry=maintenance&industry='), [
      'Delta Trading',
      'Eta Raw Researched',
      'Zeta Stale',
    ]);
    assert.deepEqual(await names('country=germany'), ['Alpha Pumps', 'Beta Law']);
    assert.deepEqual(await names('country=UAE&city=Dubai'), ['Zeta Stale']);
    assert.deepEqual(await names('country=United+Arab+Emirates&city=Dubai'), ['Zeta Stale']);
    for (const [stored, query] of [['USA', 'United States'], ['US', 'usa'], ['United Kingdom', 'uk'], ['KSA', 'Saudi Arabia']]) {
      f.db.prepare("UPDATE leads SET country=? WHERE project_id=? AND name='Alpha Pumps'").run(stored, project.id);
      assert.deepEqual(await names('country=' + encodeURIComponent(query)), ['Alpha Pumps']);
    }
    f.db.prepare("UPDATE leads SET country='Germany' WHERE project_id=? AND name='Alpha Pumps'").run(project.id);
    assert.deepEqual(await names('city=Paris&city=Munich'), ['Beta Law', 'Gamma Legal']);
    assert.deepEqual(await names('city='), [
      'Delta Trading',
      'Epsilon Works',
      'Eta Raw Researched',
    ]);

    // Assigned to: an account, nobody, or either.
    assert.deepEqual(await names('assignee=' + adminId), ['Alpha Pumps', 'Beta Law']);
    assert.deepEqual(await names('assignee=none'), [
      'Delta Trading',
      'Epsilon Works',
      'Eta Raw Researched',
      'Gamma Legal',
      'Zeta Stale',
    ]);
    assert.deepEqual(await names('assignee=none&assignee=' + adminId), all);
    assert.deepEqual(await names('assignee=999'), []);

    // Email status is the outreach status the mail and funnel code keeps.
    assert.deepEqual(await names('email_status=REPLIED'), ['Beta Law']);
    assert.deepEqual(await names('email_status=CONTACTED&email_status=REPLIED'), [
      'Alpha Pumps',
      'Beta Law',
    ]);

    // Lead status is the manual CRM status: New until someone moves it, then the latest move.
    const move = f.db.prepare(
      'INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at) VALUES (?,?,?,?,?,?,?)',
    );
    const at = new Date().toISOString();
    move.run(project.id, ids['Beta Law'], 'NEW', 'CONTACTED', adminId, 'Test Administrator', at);
    move.run(project.id, ids['Beta Law'], 'CONTACTED', 'REPLIED', adminId, 'Test Administrator', at);
    move.run(project.id, ids['Gamma Legal'], 'NEW', 'CONTACTED', adminId, 'Test Administrator', at);
    assert.deepEqual(await names('lead_status=REPLIED'), ['Beta Law']);
    // Legacy URL parameter maps INTERESTED to REPLIED so old links still work.
    assert.deepEqual(await names('lead_status=INTERESTED'), ['Beta Law']);
    assert.deepEqual(await names('lead_status=CONTACTED'), ['Gamma Legal']);
    assert.deepEqual(
      await names('lead_status=NEW'),
      all.filter((name) => name !== 'Beta Law' && name !== 'Gamma Legal'),
    );

    // Research status. "Missing details" overlaps the others on purpose.
    assert.deepEqual(await names('research=NOT_RESEARCHED'), ['Delta Trading']);
    assert.deepEqual(
      await names('research=RESEARCHED'),
      all.filter((name) => name !== 'Delta Trading'),
    );
    assert.deepEqual(await names('research=MISSING_DETAILS'), [
      'Delta Trading',
      'Eta Raw Researched',
    ]);

    // Date added, in the viewer's day; legacy timestamps are read too.
    assert.deepEqual(await names('added=TODAY&tz=0'), ['Alpha Pumps', 'Eta Raw Researched']);
    assert.deepEqual(await names('added=7D&tz=0'), [
      'Alpha Pumps',
      'Beta Law',
      'Eta Raw Researched',
    ]);
    assert.deepEqual(await names('added=30D&tz=0'), [
      'Alpha Pumps',
      'Beta Law',
      'Epsilon Works',
      'Eta Raw Researched',
      'Gamma Legal',
    ]);
    const now = Date.now();
    assert.deepEqual(
      await names(
        'added=CUSTOM&tz=0&added_from=' +
          isoDay(now - 12 * day) +
          '&added_to=' +
          isoDay(now - 8 * day),
      ),
      ['Gamma Legal'],
    );
    assert.deepEqual(await names('added=CUSTOM&added_to=2020-01-01'), ['Zeta Stale']);

    // Facets AND with each other, with the status view and with the search box.
    assert.deepEqual(await names('qualification=NEEDS_REVIEW&country=Germany&search=Beta'), [
      'Beta Law',
    ]);
    assert.deepEqual(await names('status=NOT_A_TARGET&score=BELOW_50'), ['Epsilon Works']);
    assert.deepEqual(await names('industry=Pump%20manufacturing&call=COMPLETED'), ['Alpha Pumps']);
    assert.deepEqual(await names('status=ASSIGNED&assigned_to=me&score=60_79'), ['Beta Law']);

    // Unknown values are refused rather than silently ignored.
    for (const bad of [
      'qualification=BOGUS',
      'score=90',
      'call=MAYBE',
      'assignee=someone',
      'lead_status=BOGUS',
      'email_status=WON',
      'research=HALF',
      'next_step=NONE',
      'assignee=everyone',
      'added=YESTERDAY',
      'added=CUSTOM',
      'added=CUSTOM&added_from=2026-02-30',
      'added=CUSTOM&added_from=2026-09-20&added_to=2026-09-01',
      'tz=900&added=TODAY',
      'sort=random',
    ])
      assert.equal((await list(bad)).status, 400, bad);
  } finally {
    f.dispose();
  }
});

test('the filter bar reaches every view the old status dropdown offered', async () => {
  const f = fixture();
  try {
    const { names, list, exportNames, ids, project } = await seeded(f);
    // A second member holding a lead of their own, so "me" means the viewer, not "anyone".
    const account = await f.post('/users', {
      name: 'Second Researcher',
      username: 'second-researcher',
      password: 'A-long-researcher-password-2026',
      role: 'researcher',
    });
    assert.equal(account.status, 201, JSON.stringify(account.body));
    const member = await f.put('/users/' + account.body.id + '/projects', {
      project_ids: [project.id],
    });
    assert.equal(member.status, 200, JSON.stringify(member.body));
    f.db
      .prepare('UPDATE leads SET assigned_to=?,assigned_at=? WHERE id=?')
      .run(account.body.id, new Date().toISOString(), ids['Gamma Legal']);

    /** The facet finds exactly the rows the old status view found. */
    const same = async (facet: string, view: string) => {
      const expected = await names(view);
      assert.deepEqual(await names(facet), expected, facet + ' against ' + view);
      return expected;
    };
    assert.deepEqual(await same('assignee=me', 'status=ASSIGNED&assigned_to=me'), [
      'Alpha Pumps',
      'Beta Law',
    ]);
    assert.deepEqual(await same('assignee=any', 'status=ASSIGNED'), [
      'Alpha Pumps',
      'Beta Law',
      'Gamma Legal',
    ]);
    assert.deepEqual(await same('research=MISSING_DETAILS', 'status=NEEDS_RESEARCH'), [
      'Delta Trading',
      'Eta Raw Researched',
    ]);
    assert.deepEqual(await same('research=NO_WEBSITE', 'status=NO_WEBSITE'), ['Delta Trading']);
    assert.deepEqual(await same('qualification=REQUALIFY', 'status=STALE'), ['Zeta Stale']);
    // A superseded result (Zeta, 85) has no outreach step, exactly as the band views said.
    assert.deepEqual(await same('next_step=CALL_READY', 'status=CALL_READY'), ['Alpha Pumps']);
    assert.deepEqual(await same('next_step=SEND_EMAIL', 'status=SEND_EMAIL'), []);
    assert.deepEqual(await same('next_step=REVIEW_WITH_CLIENT', 'status=REVIEW_WITH_CLIENT'), [
      'Beta Law',
      'Gamma Legal',
    ]);
    // Moving Beta into the email band moves it between the step filters.
    f.db.prepare('UPDATE leads SET score=75 WHERE id=?').run(ids['Beta Law']);
    assert.deepEqual(await same('next_step=SEND_EMAIL', 'status=SEND_EMAIL'), ['Beta Law']);
    assert.deepEqual(await names('next_step=SEND_EMAIL&next_step=CALL_READY'), [
      'Alpha Pumps',
      'Beta Law',
    ]);
    // The filter and each row's own next step are one rule.
    const everyone = (await list('')).body.leads as Lead[];
    for (const step of ['CALL_READY', 'SEND_EMAIL', 'REVIEW_WITH_CLIENT'])
      assert.deepEqual(
        await names('next_step=' + step),
        everyone
          .filter((lead) => lead.next_step === step)
          .map((lead) => lead.name)
          .sort(),
        step,
      );
    // "Me" in someone else's session is their own leads.
    const researcher = request.agent(f.app);
    const login = await researcher
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'second-researcher', password: 'A-long-researcher-password-2026' });
    assert.equal(login.status, 200);
    const theirs = await researcher.get(
      '/api/projects/' + project.id + '/leads?page_size=100&assignee=me',
    );
    assert.equal(theirs.status, 200, JSON.stringify(theirs.body));
    assert.deepEqual(
      (theirs.body.leads as Lead[]).map((lead) => lead.name),
      ['Gamma Legal'],
    );
    // The Review queue's own view still ANDs with the facets.
    assert.deepEqual(await names('status=REVIEW_QUEUE&assignee=me'), ['Alpha Pumps', 'Beta Law']);
    // The browser builds the list and the export from one function; the new values agree too.
    const params = new URLSearchParams(
      facetParams(
        { ...emptyFacets, next_step: ['REVIEW_WITH_CLIENT'], assignee: ['any'], sort: 'name_asc' },
        0,
      ),
    ).toString();
    const shown = ((await list(params)).body.leads as Lead[]).map((lead) => lead.name);
    assert.deepEqual(shown, ['Gamma Legal']);
    assert.deepEqual(await exportNames(params), shown);
  } finally {
    f.dispose();
  }
});

test('sorting orders the list and the export the same way', async () => {
  const f = fixture();
  try {
    const { list, exportNames } = await seeded(f);
    const ordered = async (sort: string) =>
      ((await list(sort ? 'sort=' + sort : '')).body.leads as Lead[]).map((lead) => lead.name);
    const expected: Record<string, string[]> = {
      updated: [
        'Alpha Pumps',
        'Beta Law',
        'Gamma Legal',
        'Delta Trading',
        'Epsilon Works',
        'Zeta Stale',
        'Eta Raw Researched',
      ],
      added_desc: [
        'Alpha Pumps',
        'Eta Raw Researched',
        'Beta Law',
        'Gamma Legal',
        'Epsilon Works',
        'Delta Trading',
        'Zeta Stale',
      ],
      name_asc: [
        'Alpha Pumps',
        'Beta Law',
        'Delta Trading',
        'Epsilon Works',
        'Eta Raw Researched',
        'Gamma Legal',
        'Zeta Stale',
      ],
      // Unscored leads last in both directions.
      score_desc: [
        'Alpha Pumps',
        'Zeta Stale',
        'Beta Law',
        'Gamma Legal',
        'Epsilon Works',
        'Delta Trading',
        'Eta Raw Researched',
      ],
      score_asc: [
        'Epsilon Works',
        'Gamma Legal',
        'Beta Law',
        'Zeta Stale',
        'Alpha Pumps',
        'Delta Trading',
        'Eta Raw Researched',
      ],
      // Case-insensitive; blank industries last in both directions.
      industry_asc: [
        'Beta Law',
        'Gamma Legal',
        'Zeta Stale',
        'Alpha Pumps',
        'Epsilon Works',
        'Delta Trading',
        'Eta Raw Researched',
      ],
      industry_desc: [
        'Alpha Pumps',
        'Epsilon Works',
        'Zeta Stale',
        'Beta Law',
        'Gamma Legal',
        'Delta Trading',
        'Eta Raw Researched',
      ],
    };
    expected.added_asc = [...expected.added_desc].reverse();
    expected.name_desc = [...expected.name_asc].reverse();
    for (const [sort, names] of Object.entries(expected)) {
      assert.deepEqual(await ordered(sort), names, sort);
      assert.deepEqual(await exportNames('sort=' + sort), names, 'export ' + sort);
    }
    // No sort given is "recently updated".
    assert.deepEqual(await ordered(''), expected.updated);
  } finally {
    f.dispose();
  }
});

test('the CSV export selects exactly the rows the list shows, in the same order', async () => {
  const f = fixture();
  try {
    const { base, list, exportNames, adminId } = await seeded(f);
    const queries = [
      '',
      'qualification=RAW&qualification=REQUALIFY',
      'score=80_100&sort=score_asc',
      'call=FOLLOW_UP&sort=name_desc',
      'industry=law%20firm&country=France',
      'assignee=none&email_status=NOT_CONTACTED&lead_status=NEW&sort=industry_asc',
      'assignee=' + adminId,
      'research=MISSING_DETAILS&research=NOT_RESEARCHED',
      'added=30D&tz=240&sort=added_asc',
      'status=REVIEW_QUEUE&score=50_59',
      'search=a&qualification=QUALIFIED&sort=name_asc',
      'assignee=me&next_step=CALL_READY',
      'assignee=any&research=NO_WEBSITE',
      'research=NO_WEBSITE&research=RESEARCHED&sort=name_desc',
      'next_step=REVIEW_WITH_CLIENT&sort=score_desc',
      'qualification=AI_QUALIFIED&sort=industry_desc',
      'qualification=AI_QUALIFIED&qualification=RAW&country=UAE',
    ];
    for (const query of queries) {
      const shown = ((await list(query)).body.leads as Lead[]).map((lead) => lead.name);
      assert.deepEqual(await exportNames(query), shown, query);
    }
    // The browser builds both links from one function, so they carry identical facets.
    const params = new URLSearchParams(
      facetParams(
        {
          ...emptyFacets,
          qualification: ['QUALIFIED', 'NEEDS_REVIEW'],
          industry: ['', 'Law Firm'],
          added: 'CUSTOM',
          added_from: '2020-01-01',
          sort: 'score_desc',
        },
        0,
      ),
    ).toString();
    const shown = ((await list(params)).body.leads as Lead[]).map((lead) => lead.name);
    assert.deepEqual(shown, ['Beta Law', 'Gamma Legal']);
    assert.deepEqual(await exportNames(params), shown);
    // The same holds for "AI qualified", which is not one of the partition's states.
    const analysed = new URLSearchParams(
      facetParams({ ...emptyFacets, qualification: ['AI_QUALIFIED'], sort: 'score_asc' }, 0),
    ).toString();
    const analysedShown = ((await list(analysed)).body.leads as Lead[]).map((lead) => lead.name);
    assert.deepEqual(analysedShown, [
      'Epsilon Works',
      'Gamma Legal',
      'Beta Law',
      'Zeta Stale',
      'Alpha Pumps',
    ]);
    assert.deepEqual(await exportNames(analysed), analysedShown);
    // A bad facet is refused by the export too, not answered with everything.
    assert.equal((await f.agent.get('/api' + base + '/export?score=100')).status, 400);
  } finally {
    f.dispose();
  }
});

test('pagination reports the page count and never runs past the last page', async () => {
  const f = fixture();
  try {
    const { base, list } = await seeded(f);
    const page = (n: number | string, extra = '') =>
      f.agent.get('/api' + base + '?page_size=3&sort=name_asc&page=' + n + extra);
    const first = await page(1);
    assert.equal(first.status, 200);
    assert.deepEqual([first.body.total, first.body.pages, first.body.page], [7, 3, 1]);
    const seen = new Set<string>();
    for (const n of [1, 2, 3]) {
      const body = (await page(n)).body;
      assert.equal(body.leads.length, n === 3 ? 1 : 3);
      for (const lead of body.leads as Lead[]) {
        assert.ok(!seen.has(lead.name), 'pages overlap at ' + lead.name);
        seen.add(lead.name);
      }
    }
    assert.equal(seen.size, 7);
    // Past the end answers with the last page, and says which page that is.
    const beyond = await page(40);
    assert.equal(beyond.body.page, 3);
    assert.deepEqual(
      (beyond.body.leads as Lead[]).map((lead) => lead.name),
      ['Zeta Stale'],
    );
    // An empty result still has one (empty) page.
    const empty = await page(5, '&industry=Nothing%20like%20this');
    assert.deepEqual([empty.body.total, empty.body.pages, empty.body.page], [0, 1, 1]);
    assert.deepEqual(empty.body.leads, []);
    for (const bad of ['page=0', 'page=-1', 'page=abc', 'page_size=0', 'page_size=101'])
      assert.equal((await list(bad)).status, 400, bad);
  } finally {
    f.dispose();
  }
});

test('the counts above the table cover the whole project and each one is a working filter', async () => {
  const f = fixture();
  try {
    const { list } = await seeded(f);
    const expected = {
      total: 7,
      raw: 2,
      qualified: 1,
      needs_review: 2,
      not_qualified: 1,
      potential_partners: 0,
      requalify: 1,
    };
    assert.deepEqual((await list('')).body.summary, expected);
    // The counts describe the project, not the current filter, the search or the page.
    assert.deepEqual((await list('qualification=RAW&search=Delta&page=2')).body.summary, expected);
    // Clicking a count applies that qualification facet: it must find exactly that many.
    for (const [state, key] of [
      ['RAW', 'raw'],
      ['QUALIFIED', 'qualified'],
      ['NOT_QUALIFIED', 'not_qualified'],
      ['POTENTIAL_PARTNER', 'potential_partners'],
      ['NEEDS_REVIEW', 'needs_review'],
      ['REQUALIFY', 'requalify'],
    ] as const)
      assert.equal((await list('qualification=' + state)).body.total, expected[key], state);
    // "AI qualified" and "Qualified by AI" are offered beside the partition, not inside it: the
    // counts keep their six states, and "AI qualified" finds exactly the leads outside Raw.
    assert.deepEqual(
      qualificationFilters.filter((value) => value !== AI_QUALIFIED && value !== AI_SAID_QUALIFIED),
      [...qualificationStates],
    );
    const analysed = await list('qualification=AI_QUALIFIED');
    assert.deepEqual(analysed.body.summary, expected);
    assert.equal(analysed.body.total, expected.total - expected.raw);
  } finally {
    f.dispose();
  }
});

test('only supported competitor exclusions identify potential partners', () => {
  const evidence = [{ id: 'E2', kind: 'website' }];
  const rule = (criterion: string, outcome = 'MATCH', id = 'E2') =>
    ({ criterion, outcome, source_ids: [id] });
  for (const label of [
    'Competitor', ' DIRECT  competitor: the company itself sells digital services',
    'The company is a direct competitor.', 'Sells the same or similar services',
    'Company provides similar services to ours', 'Offers the same services as us',
    'Exclude direct competitors', 'Companies that sell the same or similar services',
    'Exclude if the company itself sells the same services',
    'Direct competitors of the client.',
  ]) {
    const result = { exclusions: [rule(label), rule('Government', 'NO_MATCH')] };
    assert.equal(competitorOnly(result, evidence), true, label);
    assert.equal(competitorOnly(result, [{ id: 'E2', kind: 'provided_list' }]), true);
    assert.equal(competitorOnly(result, [{ id: 'E2', kind: 'job_posting' }]), true);
    assert.equal(competitorOnly(result, [{ id: 'E2', kind: 'site_health' }]), false);
    assert.equal(competitorOnly(result, [{ id: 'E2', kind: 'dna_capture' }]), false);
  }
  for (const label of [
    'Not a competitor', 'Competitor research', 'Competitor of a customer',
    'The company is not a direct competitor', 'Companies that buy similar services',
    'Buys similar services', 'Does not sell the same or similar services',
    'Sells similar products', 'Closed', 'Government', 'Non-competitor', 'Competitor-led research',
  ]) assert.equal(competitorOnly({ exclusions: [rule(label)] }, evidence), false, label);
  for (const exclusions of [
    [], [rule('Competitor', 'UNKNOWN')], [rule('Competitor', 'NO_MATCH')],
    [rule('Competitor', 'MATCH', 'E9')], [rule('Competitor'), rule('Closed')],
    [rule('Restricted sector'), rule('Competitor')], [null],
  ]) assert.equal(competitorOnly({ exclusions }, evidence), false);
});

test('current partners have their own count, export and access checks, with no sales hand-out', async (t) => {
  let competitor = true;
  const f = fixture(async (...args) => {
    const result = await generated(...args);
    if (!competitor && result && typeof result === 'object' && 'exclusions' in result)
      result.exclusions = [{ criterion: 'Direct competitor', outcome: 'NO_MATCH',
        source_ids: ['E2'], evidence: 'Only manufactures pumps.' }];
    return result;
  });
  t.after(() => f.dispose());
  await f.setup();
  const project = await readyProject(f, 'Bearings', { ...rubric, exclusions: ['Direct competitor'] });
  const root = '/projects/' + project.id;
  const base = root + '/leads';
  const created = await f.post(base, {
    name: 'Bearings Works', website: 'https://bearings-works.example.com',
    country: 'Germany', industry: 'Bearings',
  }).expect(201);
  const id = created.body.id;
  const item = base + '/' + id;
  const detail = async () => (await f.agent.get('/api' + item).expect(200)).body as Lead;
  const query = '?qualification=POTENTIAL_PARTNER';
  const list = async (suffix = query) => (await f.agent.get('/api' + base + suffix).expect(200)).body;
  await f.post(item + '/qualify', {}).expect(200);
  const first = await detail();
  assert.equal(first.status, 'NOT_A_TARGET');
  assert.equal(first.score, 0);
  assert.equal(first.potential_partner, true);
  assert.equal(first.next_step, 'NONE');
  assert.equal(first.contact_locked, false, 'shown to a Manager');

  // Simulate an upgrade with the historical check and no cached marker.
  f.db.prepare('UPDATE leads SET partner_run_id=NULL WHERE project_id=? AND id=?').run(project.id, id);
  f.db.prepare("DELETE FROM meta WHERE key='potential_partners_v1'").run();
  backfillPotentialPartners(f.db);
  backfillPotentialPartners(f.db);
  assert.equal((await detail()).latest_run_id, first.latest_run_id);
  const page = await list();
  assert.deepEqual(page.summary, { total: 1, raw: 0, needs_review: 0, qualified: 0,
    not_qualified: 0, potential_partners: 1, requalify: 0 });
  assert.equal(page.leads[0].potential_partner, true);
  assert.equal((await list('?status=POTENTIAL_PARTNER')).total, 1);
  for (const suffix of ['?qualification=NOT_QUALIFIED', '?status=NOT_A_TARGET',
    '?status=UNASSIGNED', '?status=REVIEW_QUEUE', query + '&country=India'])
    assert.equal((await list(suffix)).total, 0, suffix);
  const csv = await f.agent.get('/api' + base + '/export' + query).expect(200);
  const exported = parse<Record<string, string>>(csv.text, { columns: true, bom: true });
  assert.equal(exported.length, 1);
  assert.equal(exported[0].potential_partner, 'true');
  assert.equal(exported[0].decision, 'NOT_A_TARGET');
  assert.equal(exported[0].score, '0');
  assert.equal(previewAssignmentRules(f.db, project.id).total_unassigned, 0);
  assert.equal((await f.agent.get('/api' + root + '/no-person-yet')).body.total, 0);
  await f.post(base + '/qualify-many', { ids: [id] }).expect(409);

  const other = await readyProject(f, 'Other');
  assert.equal((await f.agent.get('/api/projects/' + other.id + '/leads' + query)).body.total, 0);
  const credentials = { username: 'partner-bda', password: 'A-long-researcher-password-2026' };
  const member = await f.post('/users', { ...credentials, name: 'Partner BDA', role: 'researcher' }).expect(201);
  const bda = request.agent(f.app);
  await bda.post('/api/auth/login').set('X-Requested-With', 'Innovista').send(credentials).expect(200);
  for (const path of [base, base + '/export']) {
    await request(f.app).get('/api' + path + query).expect(401);
    await bda.get('/api' + path + query).expect(404);
  }
  await f.put('/users/' + member.body.id + '/projects', { project_ids: [project.id] }).expect(200);
  assert.equal((await bda.get('/api' + base + query).expect(200)).body.total, 1);
  await bda.get('/api' + base + '/export' + query).expect(200);
  await f.post(base + '/assign', { ids: [id], mode: 'even' }).expect(404);
  await f.post(item + '/check-decision', {
    from_stage: 'NEW', run_id: first.latest_run_id, decision: 'NOT_A_FIT',
    reason: 'Other', reason_text: 'They provide our services.',
  }).expect(200);
  assert.equal((await list()).total, 1);
  assert.equal((await list()).summary.not_qualified, 0);
  await f.post(item + '/reopen', { from_stage: 'NOT_A_FIT' }).expect(200);
  f.db.prepare('UPDATE leads SET revision=revision+1 WHERE project_id=? AND id=?').run(project.id, id);
  assert.equal((await list()).summary.requalify, 1);
  assert.equal((await detail()).potential_partner, false);
  competitor = false;
  await f.post(item + '/qualify', {}).expect(200);
  assert.equal((await detail()).potential_partner, false);
  competitor = true;
  await f.post(item + '/qualify', {}).expect(200);
  const rechecked = await detail();
  assert.equal(rechecked.potential_partner, true);
  checkedCompany(f.db,project.id,id);
  await f.post(item + '/review', { run_id: rechecked.latest_run_id, decision: 'QUALIFIED',
    notes: 'The team confirmed a separate buying department.' }).expect(200);
  assert.equal((await detail()).potential_partner, false);
  assert.equal((await list()).summary.qualified, 1);
  await f.post(item + '/qualify', {}).expect(200);
  assert.equal((await detail()).stage, 'QUALIFIED');
  assert.throws(() => assertStageOpen(f.db, project.id, id), /potential partner/);
  const batch = await f.post(root + '/email/draft-ai/batch', { lead_ids: [id] }).expect(200);
  assert.equal(batch.body.drafts[0].status, 'skipped');
  assert.deepEqual(batch.body.drafts[0].contacts, []);
});

test('partner list uses project indexes without reading qualification history at 10,000 companies', async (t) => {
  const f = fixture();
  t.after(() => f.dispose());
  await f.setup();
  const project = await readyProject(f);
  f.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10000)
    INSERT INTO leads(project_id,name,name_key,created_at,updated_at,status,score,training_version,
      qualified_revision,latest_run_id,partner_run_id)
    SELECT ?, 'Company '||i, 'company '||i, '2026-01-01','2026-01-01','NOT_A_TARGET',0,?,1,i,
      CASE WHEN i%10=0 THEN i END FROM n`).run(project.id, project.active_version);
  const input = leadQuerySchema.parse({ qualification: 'POTENTIAL_PARTNER' });
  const { where, params } = leadFilter(project, input, 1);
  const sql = 'SELECT l.id FROM leads l WHERE ' + where + ' ORDER BY ' + leadOrder(input.sort) + ' LIMIT 50';
  const plan = f.db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params) as { detail: string }[];
  t.diagnostic(plan.map((row) => row.detail).join(' / '));
  assert.ok(plan.some((row) => /SEARCH l USING INDEX leads_partner_list/.test(row.detail)));
  assert.ok(plan.every((row) => !row.detail.includes('TEMP B-TREE FOR ORDER BY')));
  assert.ok(plan.every((row) => !/qualification_runs|json_each|SCAN l\b/.test(row.detail)));
  const response = await f.agent.get('/api/projects/' + project.id + '/leads?qualification=POTENTIAL_PARTNER').expect(200);
  assert.equal(response.body.total, 1000);
  assert.equal(response.body.summary.not_qualified, 9000);
});

test('company detail reports first email eligibility from the delivery ledger', async (t) => {
  const f = fixture();
  t.after(() => f.dispose());
  await f.setup();
  const project = await readyProject(f);
  const base = '/projects/' + project.id + '/leads';
  const { id } = (await f.post(base, { name: 'Ledger Pumps' })).body;
  const detail = async () => (await f.agent.get('/api' + base + '/' + id).expect(200)).body;
  assert.equal((await detail()).is_first_email, true);
  for (const status of ['FAILED', 'BLOCKED', 'UNKNOWN', 'SENDING', 'SENT']) {
    f.db.prepare(
      `INSERT OR REPLACE INTO email_deliveries
       (delivery_key,project_id,lead_id,recipient,status,started_at) VALUES (?,?,?,?,?,?)`,
    ).run('first', project.id, id, 'buyer@example.org', status, Date.now());
    assert.equal((await detail()).is_first_email, status === 'FAILED' || status === 'BLOCKED', status);
  }
});

test('a real qualification lands in Qualified, and editing the lead leaves it Qualified', async () => {
  const f = fixture();
  try {
    await f.setup();
    const project = await readyProject(f);
    const base = '/projects/' + project.id + '/leads';
    const created = await f.post(base, {
      name: 'Real Run Pumps',
      website: 'https://realrun.example.com',
      industry: 'Pumps',
      country: 'Germany',
    });
    assert.equal(created.status, 201);
    const id = created.body.id as number;
    const names = async (query: string) =>
      ((await f.agent.get('/api' + base + '?' + query)).body.leads as Lead[]).map((l) => l.name);
    assert.deepEqual(await names('qualification=RAW&research=NOT_RESEARCHED'), ['Real Run Pumps']);
    assert.equal((await f.post(base + '/' + id + '/qualify', {})).status, 200);
    assert.deepEqual(await names('qualification=QUALIFIED&score=80_100&research=RESEARCHED'), [
      'Real Run Pumps',
    ]);
    assert.equal((await f.agent.get('/api' + base)).body.summary.qualified, 1);
    const lead = (await f.agent.get('/api' + base + '/' + id)).body as Lead;
    const edited = await f.put(base + '/' + id, {
      revision: lead.revision,
      name: lead.name,
      website: lead.website,
      industry: 'Pump manufacturing',
      country: 'Germany',
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    // Correcting a settled lead's details is not a reason to take its decision away: it stays
    // Qualified, out of the review queue, and nothing asks to be re-qualified on its own.
    assert.deepEqual(await names('qualification=QUALIFIED'), ['Real Run Pumps']);
    assert.deepEqual(await names('qualification=REQUALIFY'), []);
    const summary = (await f.agent.get('/api' + base)).body.summary;
    assert.deepEqual([summary.qualified, summary.requalify], [1, 0]);
    // The edit was saved exactly as it was typed: capitalising is for the text a list brings
    // in, never for what a person wrote. The CSV still presents it capitalised.
    assert.equal(
      ((await f.agent.get('/api' + base + '/' + id)).body as Lead).industry,
      'Pump manufacturing',
    );
    const csv = await f.agent.get('/api' + base + '/export?status=QUALIFIED');
    assert.equal(csv.status, 200);
    assert.match(csv.text, /Pump Manufacturing/);
  } finally {
    f.dispose();
  }
});

test('"Qualified by AI" is the AI’s own current verdict, whatever a reviewer decided since', async () => {
  const f = fixture();
  try {
    await f.setup();
    const project = await readyProject(f);
    const base = '/projects/' + project.id + '/leads';
    const ids: Record<string, number> = {};
    for (const name of [
      'Said Pumps',
      'Overruled Pumps',
      'Bearings Works',
      'Edited Pumps',
      'Raw Pumps',
    ]) {
      const created = await f.post(base, {
        name,
        website: 'https://' + name.toLowerCase().replace(' ', '-') + '.example.com',
        industry: 'Pumps',
        country: 'Germany',
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      ids[name] = created.body.id;
      if (name === 'Raw Pumps') continue;
      const run = await f.post(base + '/' + created.body.id + '/qualify', {});
      assert.equal(run.status, 200, JSON.stringify(run.body));
    }
    const read = async (name: string) =>
      (await f.agent.get('/api' + base + '/' + ids[name])).body as Lead;
    // A reviewer overrules the AI on one lead; another is edited after its run.
    const overruled = await read('Overruled Pumps');
    const review = await f.post(base + '/' + overruled.id + '/review', {
      run_id: overruled.latest_run_id,
      decision: 'NOT_A_TARGET',
      notes: 'The client already works with this company.',
    });
    assert.equal(review.status, 200, JSON.stringify(review.body));
    const edited = await read('Edited Pumps');
    const saved = await f.put(base + '/' + edited.id, {
      revision: edited.revision,
      name: edited.name,
      website: edited.website,
      industry: 'Pump manufacturing',
      country: 'Germany',
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));

    const names = async (query: string) => {
      const response = await f.agent.get('/api' + base + '?' + query);
      assert.equal(response.status, 200, query + ' → ' + JSON.stringify(response.body));
      return (response.body.leads as Lead[]).map((lead) => lead.name).sort();
    };
    // Alone: every lead whose current run said Qualified, the overruled one included. The edited
    // lead is there too — correcting a settled lead's details leaves its verdict current.
    assert.deepEqual(await names('qualification=AI_SAID_QUALIFIED'), [
      'Edited Pumps',
      'Overruled Pumps',
      'Said Pumps',
    ]);
    // The status follows the reviewer instead.
    assert.deepEqual(await names('qualification=QUALIFIED'), ['Edited Pumps', 'Said Pumps']);
    assert.deepEqual(await names('qualification=NOT_QUALIFIED'), [
      'Bearings Works',
      'Overruled Pumps',
    ]);
    // ORed with any other value chosen beside it, ANDed with the other facets and the search.
    assert.deepEqual(await names('qualification=AI_SAID_QUALIFIED&qualification=RAW'), [
      'Edited Pumps',
      'Overruled Pumps',
      'Raw Pumps',
      'Said Pumps',
    ]);
    assert.deepEqual(await names('qualification=AI_SAID_QUALIFIED&qualification=AI_QUALIFIED'), [
      'Bearings Works',
      'Edited Pumps',
      'Overruled Pumps',
      'Said Pumps',
    ]);
    // Nothing needs requalifying: the edit kept the lead current.
    assert.deepEqual(await names('qualification=REQUALIFY'), []);
    assert.deepEqual(await names('qualification=REQUALIFY&qualification=AI_SAID_QUALIFIED'), [
      'Edited Pumps',
      'Overruled Pumps',
      'Said Pumps',
    ]);
    assert.deepEqual(await names('qualification=AI_SAID_QUALIFIED&search=over'), [
      'Overruled Pumps',
    ]);
    // The export asks the same question.
    const exported = await f.agent.get('/api' + base + '/export?qualification=AI_SAID_QUALIFIED');
    assert.equal(exported.status, 200, exported.text);
    assert.deepEqual(
      exported.text
        .replace(/^﻿/, '')
        .split('\r\n')
        .slice(1)
        .filter(Boolean)
        .map((line) => /^"((?:[^"]|"")*)"/.exec(line)![1])
        .sort(),
      ['Edited Pumps', 'Overruled Pumps', 'Said Pumps'],
    );
    // Once the training changes, no verdict is current.
    const current = (await f.agent.get('/api/projects/' + project.id)).body.project as Project;
    const added = await f.post('/projects/' + project.id + '/sources', {
      revision: current.revision,
      title: 'Later brief',
      content: 'Also consider valve manufacturers with their own engineering team.',
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.deepEqual(await names('qualification=AI_SAID_QUALIFIED'), []);
  } finally {
    f.dispose();
  }
});

test('facet options list the project’s own values with counts, and stay inside the project', async () => {
  const f = fixture();
  try {
    const { project, adminId } = await seeded(f);
    const response = await f.agent.get('/api/projects/' + project.id + '/lead-facets');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const options = response.body as LeadFacetOptions;
    // Grouped case-insensitively; the other project's pump lead is not counted.
    assert.deepEqual(options.industry, [
      { value: '', count: 2 },
      { value: 'Law Firm', count: 2 },
      { value: 'Maintenance', count: 1 },
      { value: 'Pump manufacturing', count: 2 },
    ]);
    assert.deepEqual(
      options.country.map((option) => [option.value, option.count]),
      [
        ['', 1],
        ['France', 2],
        ['Germany', 2],
        ['UAE', 2],
      ],
    );
    assert.ok(options.city.some((option) => option.value === 'Dubai' && option.count === 1));
    assert.deepEqual(options.assignee, [
      { value: 'none', label: 'Unassigned', count: 5 },
      { value: String(adminId), label: 'Test Administrator', count: 2 },
    ]);
    // A researcher without the project gets the same 404 as every project-scoped route.
    const account = await f.post('/users', {
      name: 'Outside Researcher',
      username: 'outside-researcher',
      password: 'A-long-researcher-password-2026',
      role: 'researcher',
    });
    assert.equal(account.status, 201, JSON.stringify(account.body));
    const researcher = request.agent(f.app);
    const login = await researcher
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'outside-researcher', password: 'A-long-researcher-password-2026' });
    assert.equal(login.status, 200);
    assert.equal(
      (await researcher.get('/api/projects/' + project.id + '/lead-facets')).status,
      404,
    );
    assert.equal(
      (await request(f.app).get('/api/projects/' + project.id + '/lead-facets')).status,
      401,
    );
  } finally {
    f.dispose();
  }
});

test('date-added presets count whole days in the viewer’s time zone', () => {
  const parse = (input: object) => z.object(leadFacetShape).parse(input);
  // 01:30 UTC on 24 September: still the 23rd in New York, already mid-morning in Dubai.
  const now = Date.UTC(2026, 8, 24, 1, 30);
  assert.deepEqual(addedRange(parse({}), now), {});
  assert.deepEqual(addedRange(parse({ added: 'TODAY' }), now), {
    from: '2026-09-24T00:00:00.000Z',
  });
  assert.deepEqual(addedRange(parse({ added: 'TODAY', tz: '240' }), now), {
    from: '2026-09-23T20:00:00.000Z',
  });
  assert.deepEqual(addedRange(parse({ added: 'TODAY', tz: '-240' }), now), {
    from: '2026-09-23T04:00:00.000Z',
  });
  assert.deepEqual(addedRange(parse({ added: '7D' }), now), { from: '2026-09-18T00:00:00.000Z' });
  assert.deepEqual(addedRange(parse({ added: '30D' }), now), { from: '2026-08-26T00:00:00.000Z' });
  // Both ends included; the range ends at the start of the following local day.
  assert.deepEqual(
    addedRange(
      parse({ added: 'CUSTOM', added_from: '2026-08-31', added_to: '2026-09-30', tz: '240' }),
      now,
    ),
    { from: '2026-08-30T20:00:00.000Z', to: '2026-09-30T20:00:00.000Z' },
  );
  assert.throws(
    () =>
      addedRange(parse({ added: 'CUSTOM', added_from: '2026-09-02', added_to: '2026-09-01' }), now),
    (error: unknown) => error instanceof HttpError && error.status === 400,
  );
});

test('a person moves leads to Qualified or Disqualified, and the decision stands on its own', async () => {
  const f = fixture();
  try {
    await f.setup();
    const project = await readyProject(f);
    const base = '/projects/' + project.id + '/leads';
    const add = async (name: string) => {
      const created = await f.post(base, {
        name,
        website: 'https://' + name.toLowerCase().replace(/\s+/g, '-') + '.example.com',
        industry: 'Pumps',
        country: 'Germany',
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      return created.body.id as number;
    };
    const kept = await add('Kept Pumps');
    const dropped = await add('Dropped Pumps');
    const names = async (query: string) =>
      ((await f.agent.get('/api' + base + '?' + query)).body.leads as Lead[])
        .map((lead) => lead.name)
        .sort();

    // Neither has been analysed: both are waiting in the queue.
    assert.deepEqual(await names('status=REVIEW_QUEUE'), ['Dropped Pumps', 'Kept Pumps']);

    const moved = await f.post(base + '/decision', { ids: [dropped], decision: 'DISQUALIFIED' });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.deepEqual(moved.body, { moved: 1, skipped: 0 });
    const after = (await f.agent.get('/api' + base + '/' + dropped)).body as Lead;
    assert.equal(after.status, 'DISQUALIFIED');
    assert.equal(after.reviewed, true);
    // Status only: no run was written, no score invented, and the revision did not move, so
    // nothing went stale and nothing asks to be qualified again.
    assert.equal(after.latest_run_id, null);
    assert.equal(after.score, null);
    assert.equal(after.revision, 1);
    assert.equal(after.stale, false);
    assert.equal(after.next_step, 'NONE');

    // The decision takes it out of the queue, and it is Not qualified for the facets.
    assert.deepEqual(await names('status=REVIEW_QUEUE'), ['Kept Pumps']);
    assert.deepEqual(await names('qualification=NOT_QUALIFIED'), ['Dropped Pumps']);
    assert.deepEqual(await names('status=DISQUALIFIED'), ['Dropped Pumps']);
    assert.equal((await f.agent.get('/api/projects/' + project.id)).body.project.review_count, 1);

    // Moving a lead where it already is changes nothing and is counted in skipped.
    const again = await f.post(base + '/decision', { ids: [dropped], decision: 'DISQUALIFIED' });
    assert.equal(again.status, 200);
    assert.deepEqual(again.body, { moved: 0, skipped: 1 });

    // Qualifying by hand requires a current check run: an unchecked lead is skipped with status unchanged.
    const unchecked = await f.post(base + '/decision', {
      ids: [kept],
      decision: 'QUALIFIED',
    });
    assert.equal(unchecked.status, 200, JSON.stringify(unchecked.body));
    assert.deepEqual(unchecked.body, { moved: 0, skipped: 1 });
    assert.equal(((await f.agent.get('/api' + base + '/' + kept)).body as Lead).status, 'UNREVIEWED');
    // Give `kept` a current check run, then qualify it by hand.
    const runId = Number(
      f.db
        .prepare(
          "INSERT INTO qualification_runs (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by) VALUES (?,?,1,1,?,'[]','fixture','fixture',?,'Test Administrator')",
        )
        .run(project.id, kept, JSON.stringify({ decision: 'QUALIFIED' }), new Date().toISOString()).lastInsertRowid,
    );
    f.db
      .prepare('UPDATE leads SET latest_run_id=?,training_version=1,qualified_revision=revision WHERE project_id=? AND id=?')
      .run(runId, project.id, kept);
    // A conflicting bulk decision must go through individual review.
    const conflict = await f.post(base + '/decision', { ids: [kept], decision: 'DISQUALIFIED' });
    assert.deepEqual(conflict.body, { moved: 0, skipped: 1 });
    const unproven = await f.post(base + '/decision', {ids:[kept],decision:'QUALIFIED'});
    assert.deepEqual(unproven.body,{moved:0,skipped:1});
    checkedCompany(f.db,project.id,kept);
    const up = await f.post(base + '/decision', {
      ids: [kept],
      decision: 'QUALIFIED',
    });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.deepEqual(up.body, { moved: 1, skipped: 0 });
    assert.deepEqual(await names('status=QUALIFIED'), ['Kept Pumps']);
    const exported = await f.agent.get('/api' + base + '/export?status=QUALIFIED');
    assert.equal(exported.status, 200);
    const lines = exported.text.replace(/^\ufeff/, '').split('\r\n').filter(Boolean);
    assert.equal(lines.length, 2, 'a header and the qualified lead');
    const header = lines[0].split(',').map((cell) => cell.replace(/"/g, ''));
    const row = lines[1].split(',').map((cell) => cell.replace(/"/g, ''));
    assert.equal(row[header.indexOf('decision')], 'QUALIFIED');
    assert.equal(row[header.indexOf('stage')], 'QUALIFIED');
    assert.equal(row[header.indexOf('ai_decision')], 'QUALIFIED');

    // A lead nobody may touch in this project is refused, not silently skipped.
    const other = await f.post('/projects', { name: 'Another project' });
    assert.equal(other.status, 201);
    const outside = await f.post('/projects/' + other.body.id + '/leads/decision', {
      ids: [kept],
      decision: 'QUALIFIED',
    });
    assert.equal(outside.status, 404, JSON.stringify(outside.body));
  } finally {
    f.dispose();
  }
});

test('creator filter narrows the list', async () => {
  const f = fixture();
  try {
    await f.setup();
    const project = await readyProject(f);
    const base = '/projects/' + project.id + '/leads';
    const adminId = (
      f.db.prepare("SELECT id FROM accounts WHERE username='test-admin'").get() as { id: number }
    ).id;
    const member = await f.post('/users', {
      name: 'Creator Researcher',
      username: 'creator-researcher',
      password: 'A-long-researcher-password-2026',
      role: 'researcher',
    });
    assert.equal(member.status, 201, JSON.stringify(member.body));
    const memberId = member.body.id as number;
    assert.equal(
      (await f.put('/users/' + memberId + '/projects', { project_ids: [project.id] })).status,
      200,
    );
    const researcher = request.agent(f.app);
    const login = await researcher
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'creator-researcher', password: 'A-long-researcher-password-2026' });
    assert.equal(login.status, 200, JSON.stringify(login.body));

    const adminLead = await f.post(base, { name: 'Admin Created Co' });
    assert.equal(adminLead.status, 201, JSON.stringify(adminLead.body));
    const memberLead = await researcher
      .post('/api' + base)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', login.body.csrf_token)
      .send({ name: 'Member Created Co' });
    assert.equal(memberLead.status, 201, JSON.stringify(memberLead.body));
    const legacyLead = await f.post(base, { name: 'Legacy Untracked Co' });
    assert.equal(legacyLead.status, 201, JSON.stringify(legacyLead.body));
    f.db
      .prepare('UPDATE leads SET created_by=NULL, created_via=NULL WHERE id=?')
      .run(legacyLead.body.id);

    const names = async (query: string, agent = f.agent) => {
      const response = await agent.get('/api' + base + '?page_size=100&' + query);
      assert.equal(response.status, 200, query + ' -> ' + JSON.stringify(response.body));
      return (response.body.leads as Lead[]).map((lead) => lead.name).sort();
    };

    assert.deepEqual(await names('creator=' + adminId), ['Admin Created Co']);
    assert.deepEqual(await names('creator=' + memberId), ['Member Created Co']);
    assert.deepEqual(await names('creator=' + adminId + '&creator=' + memberId), [
      'Admin Created Co',
      'Member Created Co',
    ]);
    assert.deepEqual(await names('creator=me'), ['Admin Created Co']);
    assert.deepEqual(await names('creator=me', researcher), ['Member Created Co']);
    assert.deepEqual(await names('creator=none'), ['Legacy Untracked Co']);

    // Shared filter codec URL round-trip agrees between list and CSV export.
    const codecFacets = { ...emptyFacets, creator: [String(memberId)] };
    const encoded = new URLSearchParams(facetParams(codecFacets, 0)).toString();
    assert.ok(encoded.includes('creator=' + memberId), encoded);
    assert.deepEqual(await names(encoded), ['Member Created Co']);
    const exported = await f.agent.get('/api' + base + '/export?' + encoded);
    assert.equal(exported.status, 200, exported.text);
    assert.ok(exported.text.includes('Member Created Co'));
    assert.ok(!exported.text.includes('Admin Created Co'));

    // Invalid creator value is refused with 400.
    assert.equal((await f.agent.get('/api' + base + '?creator=someone')).status, 400);
  } finally {
    f.dispose();
  }
});

test('leadFilter searchContacts=false excludes contact_name matches', async () => {
  const f = fixture();
  try {
    await f.setup();
    const project = await readyProject(f);
    const adminId = (
      f.db.prepare("SELECT id FROM accounts WHERE username='test-admin'").get() as { id: number }
    ).id;
    const created = await f.post('/projects/' + project.id + '/leads', {
      name: 'Quiet Valve Co',
      contact_name: 'Zebulon Contactonly',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const loadedProject = getProject(f.db, project.id);
    const loadedLead = getLead(f.db, loadedProject, created.body.id as number);
    assert.equal(loadedLead.name, 'Quiet Valve Co');

    const run = (search: string, searchContacts?: boolean) => {
      const input = leadQuerySchema.parse({ search });
      const { where, params } =
        searchContacts === undefined
          ? leadFilter(loadedProject, input, adminId)
          : leadFilter(loadedProject, input, adminId, searchContacts);
      return (
        f.db.prepare('SELECT l.name FROM leads l WHERE ' + where).all(...params) as {
          name: string;
        }[]
      ).map((row) => row.name);
    };

    assert.deepEqual(run('Zebulon'), ['Quiet Valve Co']);
    assert.deepEqual(run('Zebulon', false), []);
    assert.deepEqual(run('Quiet Valve', false), ['Quiet Valve Co']);
  } finally {
    f.dispose();
  }
});
