import { checkedCompany } from './company-check-fixture';
import { configureCodeMail, latestCode, priceTestModel, type TestMessage } from './qualification-mail';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { qualificationStateSql } from '../server/lead-filters';
import { quickVerdictSql, readQuickSummary } from '../server/quick-decision';
import { createSignal, updateSignalCompany } from '../server/signals';
import { costByFeature, qualificationSpendMicros, recordAiUsage, saveAiPriceTable } from '../server/ai-cost';
import { HttpError, providerFailure } from '../server/validation';
import type { Generate } from '../server/ai';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import type { QualificationJobState, RunningAnalyses } from '../shared/qualification-jobs';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;

const adminPassword = 'Disposable-jobs-admin-2026';
const researcherPassword = 'Disposable-jobs-researcher-2026';
const rubric = {
  summary: 'Find pump manufacturers with engineering teams. Bearing makers are competitors.',
  criteria: ['Manufactures pumps', 'Employs engineers'],
  exclusions: ['Manufactures bearings'],
  questions: [],
};

type Agent = ReturnType<typeof request.agent>;
interface Session {
  agent: Agent;
  csrf: string;
}
const send = (
  who: Session,
  method: 'get' | 'post' | 'put' | 'delete',
  url: string,
  body?: object,
) => {
  const pending = who.agent[method]('/api' + url)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', who.csrf);
  return body === undefined ? pending : pending.send(body);
};

/**
 * A deterministic model. Research finds nothing; a lead named "…Bearings…" meets the exclusion,
 * "Broken…" gets an unusable answer, and everyone else meets every rule. It records which leads
 * it judged, in order, and how many judgements ever overlapped. `hold` pauses one lead's
 * judgement until the test releases it; `fail` makes a lead's judgement throw.
 */
function model() {
  const ai = {
    calls: [] as string[],
    research: 0,
    partial: false,
    names: undefined as { contact_name: string; contact_role: string } | undefined,
    onResearch: undefined as (() => Promise<unknown>) | undefined,
    inputs: [] as unknown[],
    active: 0,
    peak: 0,
    fail: undefined as ((name: string) => Error | undefined) | undefined,
    holds: new Map<string, { enter: () => void; released: Promise<void> }>(),
    hold(name: string) {
      let enter!: () => void, release!: () => void;
      const entered = new Promise<void>((resolve) => (enter = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      ai.holds.set(name, { enter, released });
      return { entered, release };
    },
    usage: undefined as { input_tokens: number; output_tokens: number } | undefined,
    generate: (async (_config, system, input, options) => {
      if (system.includes('candidate official website domains')) {
        ai.research++;
        return { domains: [] };
      }
      if (system.includes('extract company facts')) {
        ai.research++;
        if (ai.onResearch) return ai.onResearch();
        return { fields: [], notes: [] };
      }
      const { approved_training: snapshot, lead } = input as {
        approved_training: TrainingSnapshot;
        lead: { name: string };
      };
      ai.active++;
      ai.peak = Math.max(ai.peak, ai.active);
      try {
        ai.inputs.push(input);
        ai.calls.push(lead.name);
        const held = ai.holds.get(lead.name);
        if (held) {
          ai.holds.delete(lead.name);
          held.enter();
          await held.released;
        }
        if (ai.usage) options?.onUsage?.(ai.usage);
        const failure = ai.fail?.(lead.name);
        if (failure) throw failure;
        if (lead.name.startsWith('Broken')) return {};
        const bearing = /bearings/i.test(lead.name);
        return {
          decision: bearing ? 'NOT_A_TARGET' : 'QUALIFIED',
          score: bearing ? 0 : 95,
          confidence: 92,
          summary: bearing
            ? 'The company manufactures bearings, so it is a competitor.'
            : 'The company manufactures pumps with its own engineering team.',
          criteria: snapshot.rubric.criteria.map((criterion, i) => ({
            criterion,
            outcome: ai.partial && i === 1 ? 'NO_MATCH' : 'MATCH',
            evidence: 'The website describes pump manufacturing and an engineering team.',
            source_ids: ['E2'],
          })),
          exclusions: snapshot.rubric.exclusions.map((criterion) => ({
            criterion,
            outcome: bearing ? 'MATCH' : 'NO_MATCH',
            ...(bearing ? { trigger_quote: 'The company manufactures bearings.' } : {}),
            evidence: bearing
              ? 'The website says the company manufactures bearings.'
              : 'The website says it buys third-party bearings.',
            source_ids: ['E2'],
          })),
          gaps: [],
          next_steps: ['Confirm the pump applications.'],
          outreach: {
            contact_name: ai.names?.contact_name ?? '',
            contact_role: ai.names?.contact_role ?? '',
            contact_source_ids: ai.names ? ['E2'] : [],
            why_qualified: bearing ? '' : 'Builds pumps in house.',
            call_script: bearing ? '' : 'Ask which pump lines use third-party bearings.',
          },
        };
      } finally {
        ai.active--;
      }
    }) as Generate,
  };
  return ai;
}

async function fixture(options: { provider?: boolean; poolDeadlineMs?: number } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-jobs-'));
  const ai = model();
  const messages: TestMessage[] = [];
  const mail = { fail: false, prepare: () => {} };
  const config = (runJobs: boolean): Parameters<typeof createApp>[0] => ({
    dataDir: dir,
    sendMail: async (_config, message) => {
      await Promise.resolve();
      mail.prepare();
      message.beforeSend?.();
      messages.push(message);
      if (mail.fail) throw new Error('Raw failure ' + message.text);
    },
    // The runner is stepped by hand here, except where a test is about the background loop.
    runJobs,
    generate: options.provider === false ? undefined : ai.generate,
    // Short enough to keep the suite quick, long enough that a lead released straight after a
    // stop is still finished and kept (production: 2s poll, 30s grace).
    haltPollMs: 20,
    stopGraceMs: 2000,
    // Production is 15 minutes; a test that is about the deadline sets its own.
    ...(options.poolDeadlineMs === undefined ? {} : { poolDeadlineMs: options.poolDeadlineMs }),
    fetchWebsite: async (url) => ({
      url,
      content:
        (url.includes('bearings') ? 'The company manufactures bearings. ' : '') +
        'The company designs and manufactures industrial pumps with its own engineering team. ' +
        (url.includes('harbourpumps') ? 'Write to info@harbourpumps.co.uk or call us. ' : '') +
        url,
      truncated: false,
      links: [],
    }),
  });
  let instance = createApp(config(false));
  priceTestModel(instance);
  const admin: Session = { agent: request.agent(instance.app), csrf: '' };
  const setup = await send(admin, 'post', '/auth/setup', {
    name: 'Jobs Admin',
    username: 'jobs-admin',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  admin.csrf = setup.body.csrf_token;
  const login = async (username: string, password: string) => {
    const agent = request.agent(instance.app);
    const response = await agent
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send({ username, password });
    assert.equal(response.status, 200, response.text);
    return { agent, csrf: response.body.csrf_token as string };
  };
  let leadCount = 0;
  const f = {
    ai,
    admin,
    mail,
    messages,
    configureMail() { configureCodeMail(instance); },
    async code(who: Session, project: Project, confirmation_token: string, selection: object) {
      configureCodeMail(instance);
      // Simulate elapsed time between jobs in tests that exercise several scopes in succession.
      instance.db.prepare('UPDATE qualification_codes SET requested_at=requested_at-3600000').run();
      instance.db.prepare('UPDATE qualification_code_requests SET requested_at=requested_at-3600000').run();
      const response = await send(who, 'post', '/projects/' + project.id + '/qualification-jobs/code', { confirmation_token, selection });
      // Negative start tests also send malformed selections and exceed BDA limits.
      if (response.status === 400 || response.status === 403) return undefined;
      assert.equal(response.status, 200, response.text);
      return latestCode(messages);
    },
    get db() {
      return instance.db;
    },
    get jobs() {
      return instance.qualificationJobs;
    },
    get app() {
      return instance.app;
    },
    /** A project whose training is published, so its leads can be qualified. */
    async project(name = 'Pump Research') {
      const created = await send(admin, 'post', '/projects', {
        name,
        description: 'Research pump manufacturers',
        website: 'https://example.org',
      });
      assert.equal(created.status, 201, created.text);
      const id = created.body.id as number;
      const current = async () =>
        (await send(admin, 'get', '/projects/' + id)).body.project as Project;
      let added = await send(admin, 'post', '/projects/' + id + '/sources', {
        revision: (await current()).revision,
        title: 'Training brief',
        content:
          'Target pump manufacturers with their own engineering teams. Exclude bearing manufacturers.',
      });
      assert.equal(added.status, 201, added.text);
      added = await send(admin, 'post', '/projects/' + id + '/sources/website', {
        revision: (await current()).revision,
        url: 'https://example.org',
      });
      assert.equal(added.status, 201, added.text);
      const saved = await send(admin, 'put', '/projects/' + id + '/training/rubric', {
        revision: (await current()).revision,
        rubric,
      });
      assert.equal(saved.status, 200, saved.text);
      const published = await send(admin, 'post', '/projects/' + id + '/training/publish', {
        revision: saved.body.revision,
      });
      assert.equal(published.status, 200, published.text);
      return published.body as Project;
    },
    async lead(project: Project, name: string) {
      const created = await send(admin, 'post', '/projects/' + project.id + '/leads', {
        name,
        website:
          'https://' + (/bearings/i.test(name) ? 'bearings' : 'company') + ++leadCount + '.example',
      });
      assert.equal(created.status, 201, created.text);
      return created.body as Lead;
    },
    async qualify(project: Project, lead: Lead) {
      const result = await send(
        admin,
        'post',
        '/projects/' + project.id + '/leads/' + lead.id + '/qualify',
        {},
      );
      assert.equal(result.status, 200, result.text);
    },
    async researcher(username: string, projectIds: number[]) {
      const created = await send(admin, 'post', '/users', {
        name: 'Researcher ' + username,
        username,
        password: researcherPassword,
        role: 'researcher',
      });
      assert.equal(created.status, 201, created.text);
      const granted = await send(admin, 'put', '/users/' + created.body.id + '/projects', {
        project_ids: projectIds,
      });
      assert.equal(granted.status, 200, granted.text);
      return { id: created.body.id as number, ...(await login(username, researcherPassword)) };
    },
    async start(project: Project, body: object, who: Session = admin) {
      const path = '/projects/' + project.id + '/qualification-jobs';
      const estimate = await send(who, 'post', path + '/estimate', { selection: body });
      const confirmation_token = estimate.body.count > 1 ? estimate.body.confirmation_token : undefined;
      const verification_code = confirmation_token ? await f.code(who, project, confirmation_token, body) : undefined;
      return send(who, 'post', path, { ...body, confirmation_token, verification_code });
    },
    stop(project: Project, jobId: number, who: Session = admin) {
      return send(
        who,
        'post',
        '/projects/' + project.id + '/qualification-jobs/' + jobId + '/stop',
        {},
      );
    },
    async state(project: Project, who: Session = admin) {
      const response = await send(
        who,
        'get',
        '/projects/' + project.id + '/qualification-jobs/current',
      );
      assert.equal(response.status, 200, response.text);
      return response.body as QualificationJobState;
    },
    items(jobId: number) {
      return instance.db
        .prepare(
          'SELECT i.lead_id,l.name,i.status,i.decision,i.error,i.attempts FROM qualification_job_items i JOIN leads l ON l.id=i.lead_id WHERE i.job_id=? ORDER BY i.id',
        )
        .all(jobId) as Array<{
        lead_id: number;
        name: string;
        status: string;
        decision: string | null;
        error: string;
        attempts: number;
      }>;
    },
    status(lead: Lead) {
      return instance.db
        .prepare('SELECT status FROM leads WHERE id=? AND project_id=?')
        .get(lead.id, lead.project_id) as { status: string };
    },
    updates(project: Project) {
      return (
        instance.db
          .prepare(
            "SELECT DISTINCT title FROM project_notifications WHERE project_id=? AND kind IN ('qualification_job','qualification_budget') ORDER BY id",
          )
          .all(project.id) as Array<{ title: string }>
      ).map((row) => row.title);
    },
    /** The server stops and starts again on the same data directory. */
    async restart(runJobs = false) {
      instance.db.close();
      instance = createApp(config(runJobs));
      Object.assign(admin, await login('jobs-admin', adminPassword));
    },
    dispose() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
  return f;
}
const names = (items: Array<{ name: string }>) => items.map((item) => item.name);

test('qualification excludes private notes and researched contacts while retaining company citations', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const project = await f.project();
  const lead = await f.lead(project, 'Rotor Pumps');
  f.db.prepare(`UPDATE leads SET notes='Private memo buyer@rotor.example', contact_name='Mira Winter',
    contact_phone='5551234', contact_email='mira@rotor.example', contact_role='Purchasing', city='Bonn'
    WHERE project_id=? AND id=?`).run(project.id, lead.id);
  const cite = f.db.prepare(`INSERT INTO lead_research_citations
    (project_id,lead_id,field,value,evidence,source_url,created_at,created_by)
    VALUES(?,?,?,?,?,?,'2026','QA')`);
  for (const [field, value] of Object.entries({
    contact_name: 'Mira Winter', contact_phone: '5551234',
    contact_email: 'mira@rotor.example', contact_role: 'Purchasing', city: 'Bonn',
  })) cite.run(project.id, lead.id, field, value, field === 'city' ? 'Company evidence' : 'Private quote', lead.website);
  await f.qualify(project, lead);
  const prompts = JSON.stringify(f.ai.inputs);
  assert.match(prompts, /Company evidence/);
  assert.doesNotMatch(prompts, /Private memo|Private quote|buyer@|mira@|Mira Winter|5551234|Purchasing/);
});

test('a review saved during pre-qualification research survives even when research finds a field', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const project = await f.project();
  const lead = await f.lead(project, 'Reviewed Pumps');
  await f.qualify(project, lead);
  const key = [project.id, lead.id];
  const read = () => f.db.prepare(
    'SELECT latest_run_id,reviewed,status,industry FROM leads WHERE project_id=? AND id=?',
  ).get(...key) as Pick<Lead, 'latest_run_id' | 'reviewed' | 'status' | 'industry'>;
  const run = read().latest_run_id;
  // Force a fresh pass on a current check.
  f.db.prepare('DELETE FROM lead_research_runs WHERE project_id=? AND lead_id=?').run(...key);
  const base = '/projects/' + project.id + '/leads/' + lead.id;
  f.ai.onResearch = async () => {
    const review = await send(f.admin, 'post', base + '/review', {
      run_id: run, decision: 'NEEDS_REVIEW', notes: 'Check the engineering team again.',
    });
    assert.equal(review.status, 200, review.text);
    return { fields: [{ field: 'industry', value: 'industrial pumps',
      evidence: 'The company designs and manufactures industrial pumps with its own engineering team.' }] };
  };
  const result = await send(f.admin, 'post', base + '/qualify', {});
  assert.equal(result.status, 409, result.text);
  assert.deepEqual(read(), { latest_run_id: run, reviewed: 1, status: 'NEEDS_REVIEW', industry: '' });
  assert.equal(f.ai.calls.length, 1);
});

test('project-wide requalification is for administrators; members may queue their own leads, capped, and only in reach', async () => {
  const f = await fixture();
  try {
    const project = await f.project();
    const other = await f.project('Other Research');
    const a = await f.lead(project, 'Alpha Pumps');
    const b = await f.lead(project, 'Beta Pumps');
    const foreign = await f.lead(other, 'Foreign Pumps');
    const member = await f.researcher('member', [project.id]);
    const colleague = await f.researcher('colleague', [project.id]);

    for (const scope of ['stale', 'raw', 'stale_and_raw', 'all']) {
      const refused = await f.start(project, { scope }, member);
      assert.equal(refused.status, 403, scope + ': ' + refused.text);
    }
    const state = await f.state(project, member);
    assert.equal(state.can_start_project_wide, false);
    assert.equal(state.job, null);
    assert.equal(state.counts.raw, 2);

    // A list is required for 'ids' and refused anywhere else; it is capped at 500.
    assert.equal((await f.start(project, { scope: 'ids' }, member)).status, 400);
    assert.equal((await f.start(project, { scope: 'raw', lead_ids: [a.id] })).status, 400);
    const tooMany = Array.from({ length: 501 }, (_, i) => i + 1);
    assert.equal((await f.start(project, { scope: 'ids', lead_ids: tooMany }, member)).status, 400);
    // Another project's lead is not this project's to queue.
    assert.equal(
      (await f.start(project, { scope: 'ids', lead_ids: [foreign.id] }, member)).status,
      404,
    );
    // A project the member cannot reach answers as if it did not exist.
    assert.equal(
      (await f.start(other, { scope: 'ids', lead_ids: [foreign.id] }, member)).status,
      404,
    );
    assert.equal(
      (await send(member, 'get', '/projects/' + other.id + '/qualification-jobs/current')).status,
      404,
    );

    const started = await f.start(
      project,
      { scope: 'ids', lead_ids: [a.id, b.id, foreign.id, a.id] },
      member,
    );
    assert.equal(started.status, 201, started.text);
    const job = (started.body as QualificationJobState).job!;
    assert.equal(job.status, 'RUNNING');
    assert.equal(job.total, 2);
    assert.equal(job.created_by, 'Researcher member');
    assert.equal(job.can_stop, true);
    assert.deepEqual(names(f.items(job.id)).sort(), ['Alpha Pumps', 'Beta Pumps']);
    // Everyone on the project sees it; only its starter or an administrator stops it.
    assert.equal((await f.state(project, colleague)).job?.can_stop, false);
    assert.equal((await f.stop(project, job.id, colleague)).status, 403);
    assert.equal((await f.stop(other, job.id)).status, 404);

    // The job spends on its starter's behalf, so it ends with their access.
    assert.equal(await f.jobs.runNext(project.id), 'next');
    const revoked = await send(f.admin, 'put', '/users/' + member.id + '/projects', {
      project_ids: [],
    });
    assert.equal(revoked.status, 200, revoked.text);
    assert.equal(await f.jobs.runNext(project.id), 'finished');
    const ended = (await f.state(project)).job!;
    assert.equal(ended.status, 'STOPPED');
    assert.equal(ended.done, 1);
    assert.match(ended.stop_reason, /no longer has access/);
  } finally {
    f.dispose();
  }
});

test('scopes pick their leads, never archived ones; one job runs per project and only on current training with a provider', async () => {
  const f = await fixture();
  try {
    const project = await f.project();
    const raw = await f.lead(project, 'Raw Pumps');
    const archivedRaw = await f.lead(project, 'Archived Raw Pumps');
    const current = await f.lead(project, 'Current Pumps');
    const stale = await f.lead(project, 'Stale Pumps');
    const archivedStale = await f.lead(project, 'Archived Stale Pumps');
    for (const lead of [current, stale, archivedStale]) await f.qualify(project, lead);
    // An edit after the analysis makes it stale; archiving takes a lead out of every job.
    for (const lead of [stale, archivedStale])
      f.db.prepare('UPDATE leads SET revision=revision+1 WHERE id=?').run(lead.id);
    for (const lead of [archivedRaw, archivedStale]) {
      const archived = await send(
        f.admin,
        'post',
        '/projects/' + project.id + '/leads/' + lead.id + '/archive',
        { reason: 'COMPANY_CLOSED' },
      );
      assert.equal(archived.status, 200, archived.text);
    }
    const state = await f.state(project);
    assert.deepEqual(state.counts, { requalify: 1, raw: 1, total: 3, qualified: 1 });
    assert.equal(state.ready, true);
    assert.equal(state.can_start_project_wide, true);

    // Every lead means every lead that is not already Qualified on this training, unless the
    // qualified ones are asked for explicitly (Phase 3 R7: no repeat work on a current result).
    const expected: Record<string, [object, string[]]> = {
      stale: [{ scope: 'stale' }, ['Stale Pumps']],
      raw: [{ scope: 'raw' }, ['Raw Pumps']],
      stale_and_raw: [{ scope: 'stale_and_raw' }, ['Raw Pumps', 'Stale Pumps']],
      all: [{ scope: 'all' }, ['Raw Pumps', 'Stale Pumps']],
      all_with_qualified: [
        { scope: 'all', include_qualified: true },
        ['Current Pumps', 'Raw Pumps', 'Stale Pumps'],
      ],
    };
    for (const [scope, [body, leads]] of Object.entries(expected)) {
      const started = await f.start(project, body);
      assert.equal(started.status, 201, scope + ': ' + started.text);
      const job = (started.body as QualificationJobState).job!;
      assert.deepEqual(names(f.items(job.id)).sort(), leads, scope);
      // One running job per project.
      const second = await f.start(project, { scope: 'all' });
      assert.equal(second.status, 409);
      assert.equal(second.body.error, 'Another run is in progress; try again when it ends');
      // Nothing in progress, so Stop is immediate.
      const stopped = await f.stop(project, job.id);
      assert.equal(stopped.status, 200, stopped.text);
      assert.equal((stopped.body as QualificationJobState).job?.status, 'STOPPED');
      assert.equal((await f.stop(project, job.id)).status, 409);
    }
    assert.equal(
      (await f.start(project, { scope: 'ids', lead_ids: [archivedRaw.id] })).status,
      404,
      'an archived lead is never queued',
    );

    // Unpublished changes to the training: nothing may run until it is published again.
    const latest = (await send(f.admin, 'get', '/projects/' + project.id)).body.project as Project;
    const saved = await send(f.admin, 'put', '/projects/' + project.id + '/training/rubric', {
      revision: latest.revision,
      rubric,
    });
    assert.equal(saved.status, 200, saved.text);
    const unpublished = await f.start(project, { scope: 'all' });
    assert.equal(unpublished.status, 409);
    assert.match(unpublished.body.error, /Publish the current project training/);
    assert.equal((await f.state(project)).ready, false);
  } finally {
    f.dispose();
  }
  const bare = await fixture({ provider: false });
  try {
    const project = await bare.project();
    await bare.lead(project, 'Raw Pumps');
    const refused = await bare.start(project, { scope: 'raw' });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /Configure an AI provider/);
  } finally {
    bare.dispose();
  }
});

test('a job qualifies one lead at a time through the ordinary path, skips leads already current and reports what it found', async () => {
  const f = await fixture();
  try {
    const project = await f.project();
    const leads = [
      await f.lead(project, 'Alpha Pumps'),
      await f.lead(project, 'Northern Bearings'),
      await f.lead(project, 'Gamma Pumps'),
      await f.lead(project, 'Delta Pumps'),
    ];
    const started = await f.start(project, { scope: 'raw' });
    assert.equal(started.status, 201, started.text);
    const job = (started.body as QualificationJobState).job!;
    assert.equal(job.total, 4);
    assert.equal(job.training_version, 1);
    // Someone qualifies one of them by hand before the job reaches it.
    await f.qualify(project, leads[3]);
    f.ai.calls.length = 0;

    assert.equal(await f.jobs.runNext(project.id), 'next');
    assert.equal(f.ai.calls.length, 1, 'one lead per step');
    let progress = (await f.state(project)).job!;
    assert.equal(progress.done, 1);
    assert.equal(progress.current_lead, null);

    assert.equal(await f.jobs.drain(project.id), 'finished');
    assert.equal(f.ai.peak, 1, 'never two judgements at once');
    assert.deepEqual(f.ai.calls.sort(), ['Alpha Pumps', 'Gamma Pumps', 'Northern Bearings']);
    progress = (await f.state(project)).job!;
    assert.equal(progress.status, 'DONE');
    assert.equal(progress.done, 3);
    assert.equal(progress.skipped, 1);
    assert.equal(progress.failed, 0);
    assert.equal(progress.total, 4);
    assert.ok(progress.finished_at);
    assert.equal(progress.can_stop, false);
    const skipped = f.items(job.id).find((item) => item.status === 'SKIPPED')!;
    assert.equal(skipped.name, 'Delta Pumps');
    assert.match(skipped.error, /Already qualified on training v1/);

    // The job's outcomes are the decisions the leads now carry, and its runs are ordinary runs.
    const tally = { QUALIFIED: 0, NOT_A_TARGET: 0, NEEDS_REVIEW: 0 };
    for (const lead of leads.slice(0, 3)) tally[f.status(lead).status as keyof typeof tally]++;
    assert.deepEqual(progress.outcomes, tally);
    assert.equal(f.status(leads[1]).status, 'NOT_A_TARGET');
    const runs = f.db
      .prepare(
        'SELECT COUNT(*) n FROM qualification_runs WHERE project_id=? AND created_by=? AND training_version=1',
      )
      .get(project.id, 'Jobs Admin') as { n: number };
    assert.equal(runs.n, 4);
    assert.equal((await f.state(project)).counts.raw, 0);

    assert.deepEqual(f.updates(project), [
      'Qualification finished on training v1: ' +
        tally.QUALIFIED +
        ' qualified, ' +
        tally.NOT_A_TARGET +
        ' not a target, ' +
        tally.NEEDS_REVIEW +
        ' need review (4 leads, 1 skipped)',
    ]);
    const audit = f.db
      .prepare(
        "SELECT action FROM audit_events WHERE project_id=? AND action LIKE 'qualification_job.%' ORDER BY id",
      )
      .all(project.id) as Array<{ action: string }>;
    assert.deepEqual(
      audit.map((row) => row.action),
      ['qualification_job.started', 'qualification_job.finished'],
    );
    assert.equal(await f.jobs.runNext(project.id), 'idle');
  } finally {
    f.dispose();
  }
});

test('requalifying every lead redoes current results once, skipping only leads qualified since it started', async () => {
  const f = await fixture();
  try {
    const project = await f.project();
    const first = await f.lead(project, 'First Pumps');
    const second = await f.lead(project, 'Second Pumps');
    await f.qualify(project, first);
    await f.qualify(project, second);
    // Both are Qualified on this training, so "every lead" leaves them alone unless asked.
    const nothing = await f.start(project, { scope: 'all' });
    assert.equal(nothing.status, 409, nothing.text);
    assert.match(nothing.body.error, /already Qualified on this training/);
    const started = await f.start(project, { scope: 'all', include_qualified: true });
    assert.equal(started.status, 201, started.text);
    const job = (started.body as QualificationJobState).job!;
    // Qualified by hand after the job started: already on the rules this job is applying.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await f.qualify(project, second);
    f.ai.calls.length = 0;
    assert.equal(await f.jobs.drain(project.id), 'finished');
    assert.deepEqual(f.ai.calls, ['First Pumps']);
    const items = f.items(job.id);
    assert.deepEqual(
      items.map((item) => [item.name, item.status]),
      [
        ['First Pumps', 'DONE'],
        ['Second Pumps', 'SKIPPED'],
      ],
    );
  } finally {
    f.dispose();
  }
});

test('a lead that stops responding does not hold the stop open', async () => {
  // Production: a job hung on one lead and sat "stopping after this lead in progress" for 69
  // minutes, because the stop flag was only read between leads. Stop still finishes a lead that
  // is going to finish (the test below), but a lead that has stopped responding is left behind.
  const f = await fixture();
  let held: { entered: Promise<void>; release: () => void } | undefined;
  try {
    const project = await f.project();
    for (const name of ['Alpha Pumps', 'Beta Pumps', 'Gamma Pumps']) await f.lead(project, name);
    const job = ((await f.start(project, { scope: 'raw' })).body as QualificationJobState).job!;
    const first = f.items(job.id)[0].name;
    held = f.ai.hold(first);
    const step = f.jobs.runNext(project.id);
    await held.entered;

    const stopping = await f.stop(project, job.id);
    assert.equal(stopping.status, 200, stopping.text);
    // Deliberately never released: this lead is the one that has stopped responding.
    assert.equal(await step, 'finished', 'the stop did not wait for the hung lead');

    const stopped = (await f.state(project)).job!;
    assert.equal(stopped.status, 'STOPPED');
    assert.equal(stopped.done, 0, 'the hung lead was not counted as done');
    assert.match(stopped.stop_reason, /stopped responding and was left for a later job/);
    // Its item stays PENDING, so a later job simply picks it up again.
    assert.deepEqual(
      f.items(job.id).map((item) => item.status),
      ['PENDING', 'PENDING', 'PENDING'],
    );
    assert.equal(await f.jobs.runNext(project.id), 'idle');
  } finally {
    held?.release();
    f.dispose();
  }
});

test('stop takes effect once the lead in progress is finished', async () => {
  const f = await fixture();
  try {
    const project = await f.project();
    for (const name of ['Alpha Pumps', 'Beta Pumps', 'Gamma Pumps']) await f.lead(project, name);
    const job = ((await f.start(project, { scope: 'raw' })).body as QualificationJobState).job!;
    const first = f.items(job.id)[0].name;
    const held = f.ai.hold(first);
    const step = f.jobs.runNext(project.id);
    await held.entered;
    const progress = (await f.state(project)).job!;
    assert.equal(progress.current_lead?.name, first);

    const stopping = await f.stop(project, job.id);
    assert.equal(stopping.status, 200, stopping.text);
    const asked = (stopping.body as QualificationJobState).job!;
    assert.equal(asked.status, 'RUNNING');
    assert.equal(asked.stopping, true);

    held.release();
    assert.equal(await step, 'finished');
    const stopped = (await f.state(project)).job!;
    assert.equal(stopped.status, 'STOPPED');
    assert.equal(stopped.done, 1, 'the lead in progress was finished and kept');
    assert.equal(stopped.total, 3);
    assert.equal(stopped.stop_reason, 'Stopped by Jobs Admin.');
    assert.deepEqual(
      f.items(job.id).map((item) => item.status),
      ['DONE', 'PENDING', 'PENDING'],
    );
    assert.equal(await f.jobs.runNext(project.id), 'idle');
    assert.deepEqual(f.ai.calls, [first]);
    assert.match(
      f.updates(project)[0],
      /^Qualification stopped on training v1 after 1 of 3 leads: .*\. Stopped by Jobs Admin\.$/,
    );
  } finally {
    f.dispose();
  }
});

test('the header feed lists running jobs only in projects the viewer can reach, with progress and starter, and shows a stop', async () => {
  const f = await fixture();
  try {
    const alpha = await f.project('Alpha Research');
    const beta = await f.project('Beta Research');
    for (const name of ['Alpha Pumps', 'Beta Pumps', 'Gamma Pumps']) await f.lead(alpha, name);
    await f.lead(beta, 'Foreign Pumps');
    const member = await f.researcher('watcher', [alpha.id]);
    const outsider = await f.researcher('outsider', []);
    const feed = async (who: Session) => {
      const response = await send(who, 'get', '/analysis/running');
      assert.equal(response.status, 200, response.text);
      return response.body as RunningAnalyses;
    };

    // Signed out, there is nothing to see.
    const anonymous = await request(f.app).get('/api/analysis/running');
    assert.equal(anonymous.status, 401);
    assert.deepEqual(await feed(f.admin), { running: [], recent: [] });

    const ids = f.db
      .prepare('SELECT id FROM leads WHERE project_id=? ORDER BY id')
      .all(alpha.id)
      .map((row) => (row as { id: number }).id);
    const mine = await f.start(alpha, { scope: 'ids', lead_ids: ids }, member);
    assert.equal(mine.status, 201, mine.text);
    const job = (mine.body as QualificationJobState).job!;
    const other = await f.start(beta, { scope: 'raw' });
    assert.equal(other.status, 201, other.text);

    // The researcher sees the job in their project, never the one in a project they are not on.
    let seen = await feed(member);
    assert.deepEqual(
      seen.running.map((item) => [item.id, item.project_id, item.project_name]),
      [[job.id, alpha.id, 'Alpha Research']],
    );
    assert.equal(seen.running[0].created_by, 'Researcher watcher');
    assert.equal(seen.running[0].mine, true);
    assert.equal(seen.running[0].can_stop, true);
    assert.equal(seen.running[0].total, 3);
    assert.equal(seen.running[0].done, 0);
    assert.deepEqual(seen.recent, []);
    assert.ok(!JSON.stringify(seen).includes('Beta Research'));
    assert.deepEqual(await feed(outsider), { running: [], recent: [] });
    // An administrator sees both, and may stop the one someone else started.
    const all = await feed(f.admin);
    assert.deepEqual(all.running.map((item) => item.project_name).sort(), [
      'Alpha Research',
      'Beta Research',
    ]);
    const watched = all.running.find((item) => item.id === job.id)!;
    assert.equal(watched.mine, false);
    assert.equal(watched.can_stop, true);

    // Progress follows the runner, including the lead in progress.
    assert.equal(await f.jobs.runNext(alpha.id), 'next');
    assert.equal((await feed(member)).running[0].done, 1);
    const held = f.ai.hold(f.items(job.id)[1].name);
    const step = f.jobs.runNext(alpha.id);
    await held.entered;
    seen = await feed(member);
    assert.equal(seen.running[0].current_lead?.name, f.items(job.id)[1].name);

    // Stop through the existing route: "stopping" first, then it moves to the recent summaries.
    assert.equal((await f.stop(alpha, job.id, member)).status, 200);
    assert.equal((await feed(member)).running[0].stopping, true);
    held.release();
    assert.equal(await step, 'finished');
    seen = await feed(member);
    assert.deepEqual(seen.running, []);
    assert.equal(seen.recent.length, 1);
    assert.equal(seen.recent[0].id, job.id);
    assert.equal(seen.recent[0].status, 'STOPPED');
    assert.equal(seen.recent[0].done, 2);
    assert.equal(seen.recent[0].total, 3);
    assert.equal(seen.recent[0].stop_reason, 'Stopped by Researcher watcher.');
    assert.equal(seen.recent[0].can_stop, false);
    assert.deepEqual(
      (await feed(f.admin)).running.map((item) => item.project_name),
      ['Beta Research'],
    );

    // A job that ended long ago is history, not news.
    f.db
      .prepare('UPDATE qualification_jobs SET finished_at=? WHERE id=?')
      .run(new Date(Date.now() - 3 * 60 * 60_000).toISOString(), job.id);
    assert.deepEqual((await feed(member)).recent, []);
  } finally {
    f.dispose();
  }
});

test('a training change stops the job, including in the middle of a lead', async () => {
  const f = await fixture();
  try {
    const project = await f.project();
    for (const name of ['Alpha Pumps', 'Beta Pumps', 'Gamma Pumps']) await f.lead(project, name);
    const job = ((await f.start(project, { scope: 'raw' })).body as QualificationJobState).job!;
    assert.equal(await f.jobs.runNext(project.id), 'next');
    // The rules are edited while the second lead is being judged.
    const held = f.ai.hold(f.items(job.id)[1].name);
    const step = f.jobs.runNext(project.id);
    await held.entered;
    const latest = (await send(f.admin, 'get', '/projects/' + project.id)).body.project as Project;
    const saved = await send(f.admin, 'put', '/projects/' + project.id + '/training/rubric', {
      revision: latest.revision,
      rubric,
    });
    assert.equal(saved.status, 200, saved.text);
    held.release();
    assert.equal(await step, 'finished');
    const stopped = (await f.state(project)).job!;
    assert.equal(stopped.status, 'STOPPED');
    assert.equal(stopped.stop_reason, 'Training changed — start again on the new version.');
    assert.equal(stopped.done, 1);
    assert.equal(stopped.failed, 0, 'the interrupted lead is not counted as a failure');
    assert.deepEqual(
      f.items(job.id).map((item) => item.status),
      ['DONE', 'PENDING', 'PENDING'],
    );
  } finally {
    f.dispose();
  }
});

test('a running job carries on after the server restarts', async () => {
  const f = await fixture();
  try {
    const project = await f.project();
    for (const name of ['Alpha Pumps', 'Beta Pumps', 'Gamma Pumps', 'Delta Pumps'])
      await f.lead(project, name);
    const job = ((await f.start(project, { scope: 'raw' })).body as QualificationJobState).job!;
    assert.equal(await f.jobs.runNext(project.id), 'next');

    await f.restart();
    let progress = (await f.state(project)).job!;
    assert.equal(progress.id, job.id);
    assert.equal(progress.status, 'RUNNING');
    assert.equal(progress.done, 1);
    assert.equal(await f.jobs.runNext(project.id), 'next');

    // With the background runner on, starting the app is enough to pick the job up again.
    await f.restart(true);
    await f.jobs.idle();
    progress = (await f.state(project)).job!;
    assert.equal(progress.status, 'DONE');
    assert.equal(progress.done, 4);
    assert.equal(new Set(f.ai.calls).size, 4, 'no lead was judged twice');
    assert.equal(f.ai.calls.length, 4);
  } finally {
    f.dispose();
  }
});

test('failures are recorded per lead; three provider failures in a row stop the job without repeating the provider', async () => {
  const f = await fixture();
  try {
    const project = await f.project();
    for (const name of ['Alpha Pumps', 'Broken Pumps', 'Gamma Pumps']) await f.lead(project, name);
    let job = ((await f.start(project, { scope: 'raw' })).body as QualificationJobState).job!;
    // An unusable answer fails that lead only.
    assert.equal(await f.jobs.drain(project.id), 'finished');
    let progress = (await f.state(project)).job!;
    assert.equal(progress.status, 'DONE');
    assert.equal(progress.done, 2);
    assert.equal(progress.failed, 1);
    assert.deepEqual(
      progress.failures.map((failure) => failure.lead_name),
      ['Broken Pumps'],
    );
    assert.equal(
      progress.failures[0].error,
      'The AI returned an incomplete answer after one retry. No qualification was saved. Please try again.',
    );
    assert.equal(f.ai.calls.filter(name => name === 'Broken Pumps').length, 2);

    for (const name of ['Delta Pumps', 'Epsilon Pumps', 'Zeta Pumps', 'Eta Pumps', 'Theta Pumps'])
      await f.lead(project, name);
    const callsBeforeOutage = f.ai.calls.length;
    f.ai.fail = () =>
      new HttpError(
        502,
        'AI provider authentication failed (HTTP 401: key sk-live-SECRET-1234 was revoked). Check your API key in Settings.',
      );
    job = ((await f.start(project, { scope: 'raw' })).body as QualificationJobState).job!;
    assert.equal(job.total, 6, 'the broken lead is still unanalysed');
    assert.equal(await f.jobs.drain(project.id), 'finished');
    assert.equal(f.ai.calls.length - callsBeforeOutage, 3, 'stops calling provider after three failures');
    const response = await send(
      f.admin,
      'get',
      '/projects/' + project.id + '/qualification-jobs/current',
    );
    progress = (response.body as QualificationJobState).job!;
    assert.equal(progress.status, 'STOPPED');
    assert.equal(progress.failed, 3);
    assert.equal(progress.done, 0);
    assert.equal(progress.total, 6);
    assert.equal(
      progress.stop_reason,
      'Stopped after 3 failures in a row: The AI provider refused the API key. Fix it in Settings, then start again.',
    );
    assert.equal(progress.failures[0].error, 'The AI provider refused the API key.');
    assert.ok(!response.text.includes('SECRET'), 'the provider’s own words never reach the panel');
    assert.ok(!f.updates(project).join(' ').includes('SECRET'));
    assert.equal(f.items(job.id).filter((item) => item.status === 'PENDING').length, 3);
  } finally {
    f.dispose();
  }
});

test('a lead already being analysed makes the job wait, not fail', async () => {
  const f = await fixture();
  try {
    const project = await f.project();
    const lead = await f.lead(project, 'Busy Pumps');
    const job = ((await f.start(project, { scope: 'raw' })).body as QualificationJobState).job!;
    const member = await f.researcher('other-checker', [project.id]);
    // A different person runs the same lead by hand; the job meets the busy slot.
    const held = f.ai.hold('Busy Pumps');
    const manual = send(
      member,
      'post',
      '/projects/' + project.id + '/leads/' + lead.id + '/qualify',
      {},
    ).then((response) => response);
    await held.entered;
    assert.equal(await f.jobs.runNext(project.id), 'wait');
    assert.deepEqual(
      f.items(job.id).map((item) => item.status),
      ['PENDING'],
    );
    assert.equal((await f.state(project)).job!.failed, 0);
    held.release();
    assert.equal((await manual).status, 200);
    // By its turn the lead is current, so the job has nothing left to spend.
    assert.equal(await f.jobs.drain(project.id), 'finished');
    const done = (await f.state(project)).job!;
    assert.equal(done.status, 'DONE');
    assert.equal(done.skipped, 1);
  } finally {
    f.dispose();
  }
});

test('deleting a project ends its job cleanly, even with a lead in progress', async () => {
  const f = await fixture();
  try {
    const project = await f.project('Doomed Research');
    for (const name of ['Alpha Pumps', 'Beta Pumps']) await f.lead(project, name);
    const job = ((await f.start(project, { scope: 'raw' })).body as QualificationJobState).job!;
    const held = f.ai.hold(f.items(job.id)[0].name);
    const step = f.jobs.runNext(project.id);
    await held.entered;
    const deleted = await send(f.admin, 'delete', '/projects/' + project.id, {
      confirm_name: 'Doomed Research',
    });
    assert.equal(deleted.status, 200, deleted.text);
    assert.ok(deleted.body.removed.qualification_jobs >= 1);
    held.release();
    assert.equal(await step, 'finished');
    for (const table of ['qualification_jobs', 'qualification_job_items'])
      assert.equal(
        (
          f.db
            .prepare('SELECT COUNT(*) n FROM ' + table + ' WHERE project_id=?')
            .get(project.id) as { n: number }
        ).n,
        0,
      );
    assert.equal(await f.jobs.runNext(project.id), 'idle');
    assert.deepEqual(f.db.pragma('foreign_key_check'), []);
  } finally {
    f.dispose();
  }
});

test('a research pass says when the lead is ready for qualification, and qualifying next reuses it', async () => {
  const f = await fixture();
  try {
    const project = await f.project();
    const lead = await f.lead(project, 'Raw Pumps');
    const research = () =>
      send(f.admin, 'post', '/projects/' + project.id + '/leads/' + lead.id + '/research', {});
    const titles = () =>
      (
        f.db
          .prepare(
            "SELECT title FROM notifications WHERE lead_id=? AND kind='research' ORDER BY id",
          )
          .all(lead.id) as Array<{ title: string }>
      ).map((row) => row.title);
    assert.equal((await research()).status, 200);
    assert.deepEqual(
      [...new Set(titles())],
      ['Raw Pumps: research completed — nothing new found · ready for qualification'],
    );
    // The qualification that follows uses that pass instead of paying for another.
    const passes = f.ai.research;
    await f.qualify(project, lead);
    assert.equal(f.ai.research, passes);
    // A lead whose qualification is current is not "ready" for another one.
    assert.equal((await research()).status, 200);
    assert.equal(titles().at(-1), 'Raw Pumps: research completed — nothing new found');
  } finally {
    f.dispose();
  }
});

test('a lead abandoned on the deadline is tried again, not written off', async () => {
  /*
   * Production, job 12 on 9 October: 78 leads, of which 14 were recorded as failed and left
   * unqualified while the job reported itself finished. The timings showed the cause — leads
   * took 20 to 90 seconds each, and every failure sat at almost exactly 300 seconds, the pool
   * deadline. Nothing was wrong with those leads; the slowest honest runs simply outlasted a
   * ceiling set too low. The deadline now allows for the work, and a lead that still reaches it
   * is put back once rather than written off.
   */
  const f = await fixture({ poolDeadlineMs: 150 });
  let held: { entered: Promise<void>; release: () => void } | undefined;
  try {
    const project = await f.project();
    for (const name of ['Alpha Pumps', 'Beta Pumps']) await f.lead(project, name);
    const job = ((await f.start(project, { scope: 'raw' })).body as QualificationJobState).job!;
    const first = f.items(job.id)[0].name;

    // The first lead outlasts the deadline and is abandoned to free the slot.
    held = f.ai.hold(first);
    const step = f.jobs.runNext(project.id);
    await held.entered;
    await step;
    // Deliberately left hanging: the abandoned attempt is one that never comes back. (Where it
    // does come back the lead is qualified by it, and the retry skips it as already current.)

    // Put back, not failed: still queued, counted as one go, and nothing recorded against it.
    const after = f.items(job.id).find((item) => item.name === first)!;
    assert.equal(after.status, 'PENDING');
    assert.equal(after.attempts, 1);
    assert.match(after.error, /Trying once more/);
    const progress = (await f.state(project)).job!;
    assert.equal(progress.failed, 0, 'an abandoned lead is not a failure');
    assert.equal(progress.done, 0);

    // The queue moves on to the untried lead rather than retrying the slow one straight away.
    assert.equal(await f.jobs.runNext(project.id), 'next');
    assert.equal(f.items(job.id).find((item) => item.name !== first)!.status, 'DONE');

    // Then it comes back to it, and this time it finishes.
    assert.equal(await f.jobs.drain(project.id), 'finished');
    const items = f.items(job.id);
    assert.deepEqual(
      items.map((item) => item.status).sort(),
      ['DONE', 'DONE'],
      'both leads end up qualified',
    );
    const finished = (await f.state(project)).job!;
    assert.equal(finished.status, 'DONE');
    assert.equal(finished.done, 2);
    assert.equal(finished.failed, 0);
  } finally {
    held?.release();
    f.dispose();
  }
});

const limitsPath = '/settings/qualification-limits';
const defaults = { email_code_required: true, bda_batch_size: 10, bda_hourly_cap: 30, monthly_limit_usd: null };

test('bulk estimate uses the effective task price and measured tokens without running AI', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const path = '/projects/' + p.id + '/qualification-jobs/estimate?count=11';
  const tasks = (await send(f.admin, 'get', '/settings/ai-tasks')).body;
  const initial = (await send(f.admin, 'get', path).expect(200)).body;
  assert.equal(initial.model, tasks.default_model);
  assert.equal(initial.cost_usd, (26135 * 11) / 1e6);
  assert.equal(initial.remaining_usd, null);
  await send(f.admin, 'put', '/settings/ai-tasks', {
    revision: tasks.revision,
    tasks: { ...tasks.tasks, qualification: 'judge-2' },
  }).expect(200);
  saveAiPriceTable(f.db, { 'judge-2': { in_per_m: 1, out_per_m: 4 } });
  const member = await f.researcher('estimates', [p.id]);
  const estimate = (await send(member, 'get', path).expect(200)).body;
  assert.equal(estimate.confirmation_token, '');
  assert.deepEqual(estimate, {
    count: 11,
    code_required: true,
    confirmation_token: estimate.confirmation_token,
    model: 'judge-2',
    tokens: 26135 * 11,
    cost_usd: ((23387 + 2748 * 4) * 11) / 1e6,
    remaining_usd: null,
    batch_limit: 10,
  });
  assert.equal(f.ai.calls.length, 0);
  assert.equal(f.ai.research, 0);
});

test('qualification limits are Manager settings and protect the server job even for a direct POST', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const bda = await f.researcher('batch', [p.id]);
  const ids = [];
  for (let i = 0; i < 11; i++) ids.push((await f.lead(p, 'Pump works ' + i)).id);
  const body = { scope: 'ids', lead_ids: ids };
  assert.deepEqual((await send(f.admin, 'get', limitsPath).expect(200)).body, defaults);
  await send(bda, 'get', limitsPath).expect(403);
  await send(bda, 'put', limitsPath, defaults).expect(403);
  for (const bad of [
    { bda_batch_size: 0 },
    { bda_batch_size: 501 },
    { bda_hourly_cap: 1.1 },
    { monthly_limit_usd: -1 },
    { monthly_limit_usd: 0.001 },
    { monthly_limit_usd: '2' },
    { extra: true },
  ]) {
    await send(f.admin, 'put', limitsPath, { ...defaults, ...bad }).expect(400);
  }
  assert.equal((await f.start(p, body, bda)).status, 403);
  assert.equal((await f.state(p)).job, null);
  assert.equal((await f.start(p, { scope: 'all', confirmed_count: 10 })).status, 409);
  const started = await f.start(p, body);
  assert.equal(started.status, 201);
  assert.equal(started.body.job.total, 11);
  await f.stop(p, started.body.job.id).expect(200);
  await send(f.admin, 'put', limitsPath, { ...defaults, bda_batch_size: 11 }).expect(200);
  assert.equal((await f.start(p, body, bda)).status, 201);
});

test('single checks share a rolling hour across projects, DNA and one-company jobs', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const other = await f.project('Other');
  const member = await f.researcher('singles', [p.id, other.id]);
  const a = await f.lead(p, 'Alpha Pumps');
  const b = await f.lead(other, 'Beta Pumps');
  const path = '/projects/' + other.id + '/leads/' + b.id;
  await send(f.admin, 'put', limitsPath, { ...defaults, bda_hourly_cap: 1 }).expect(200);
  await send(member, 'post', '/projects/' + p.id + '/leads/' + a.id + '/qualify', {}).expect(200);
  await send(member, 'post', path + '/qualify', { include_dna: true }).expect(403);
  f.db
    .prepare('UPDATE leads SET assigned_to=? WHERE project_id=? AND id=?')
    .run(member.id, other.id, b.id);
  await send(member, 'post', path + '/check', {}).expect(429);
  assert.equal((await f.start(other, { scope: 'ids', lead_ids: [b.id] }, member)).status, 429);
  assert.equal(f.ai.calls.length, 1);
  await f.qualify(other, b);
  f.db
    .prepare('UPDATE qualification_starts SET started_at=started_at-3600001 WHERE account_id=?')
    .run(member.id);
  await send(member, 'post', path + '/qualify', {}).expect(200);
});

test('monthly ledger stops after the charged lead, refuses new checks and notifies Managers once', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const other = await f.project('Second project');
  await f.researcher('observer', [p.id]);
  await f.lead(p, 'Alpha Pumps');
  const b = await f.lead(p, 'Beta Pumps');
  const path = '/projects/' + p.id;
  const estimate = async () =>
    (await send(f.admin, 'get', path + '/qualification-jobs/estimate')).body;
  const model = (await estimate()).model;
  saveAiPriceTable(f.db, { [model]: { in_per_m: 1, out_per_m: 1 } });
  await send(f.admin, 'put', limitsPath, { ...defaults, monthly_limit_usd: 1 }).expect(200);
  const event = {
    feature: 'qualification' as const,
    projectId: other.id,
    model,
    inputTokens: 500000,
    outputTokens: 0,
  };
  recordAiUsage(f.db, { ...event, month: '2001-01' });
  recordAiUsage(f.db, { ...event, model: 'unpriced', inputTokens: 9999999 });
  recordAiUsage(f.db, { ...event, feature: 'drafts' });
  recordAiUsage(f.db, event);
  assert.equal((await estimate()).remaining_usd, 0.5);
  f.ai.usage = { input_tokens: 400000, output_tokens: 100000 };
  assert.equal((await f.start(p, { scope: 'all' })).status, 201);
  await f.jobs.drain(p.id);
  const job = (await f.state(p)).job!;
  assert.equal(job.status, 'STOPPED');
  assert.equal(job.done, 1);
  assert.equal(job.failed, 0);
  assert.match(job.stop_reason, /Monthly qualification limit of \$1\.00/);
  assert.equal((await estimate()).remaining_usd, 0);
  const month = new Date().toISOString().slice(0, 7);
  const reported = costByFeature(f.db, null, month).find((row) => row.feature === 'qualification');
  assert.equal(qualificationSpendMicros(f.db, month) / 1e6, reported?.cost_usd);
  const refused = await f.start(p, { scope: 'all' });
  assert.equal(refused.status, 409);
  assert.match(refused.text, /\$1\.00/);
  await send(f.admin, 'post', path + '/leads/' + b.id + '/qualify', {}).expect(409);
  await send(f.admin, 'post', path + '/leads/' + b.id + '/check', {}).expect(409);
  assert.equal(f.ai.calls.length, 1);
  assert.deepEqual(
    f.db
      .prepare(
        `SELECT a.role FROM project_notifications n JOIN accounts a
    ON a.id=n.account_id WHERE n.title=?`,
      )
      .all(job.stop_reason),
    [{ role: 'admin' }],
  );
  await send(f.admin, 'put', limitsPath, defaults).expect(200);
  await f.qualify(p, b);
});

test('oversized combined actions refuse before leaving imported companies or accepted signals', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const base = '/projects/' + p.id;
  const bda = await f.researcher('combined', [p.id]);
  await send(f.admin, 'put', limitsPath, { ...defaults, bda_batch_size: 1 }).expect(200);
  const leads = [{ name: 'Acme Pumps' }, { name: 'Foundry Pumps' }];
  await send(bda, 'post', base + '/leads/discover/import', { qualify: true, leads }).expect(403);
  const ids = leads.map(
    ({ name }, i) =>
      createSignal(
        f.db,
        p,
        'Admin',
        {
          url: 'https://boards.greenhouse.io/alpha/jobs/' + i,
          title: name + ' role',
          text: name + ' needs pumps.',
        },
        {
          company_name: name,
          company_website: '',
          matched_category: '',
          quote: name + ' needs pumps.',
          posted_at: '2026-12-07',
        },
      ).signal.id,
  );
  await send(bda, 'post', base + '/signals/bulk', { action: 'accept_and_qualify', ids }).expect(
    403,
  );
  assert.equal(
    f.db
      .prepare("SELECT COUNT(*) FROM signals WHERE project_id=? AND status='NEW'")
      .pluck()
      .get(p.id),
    2,
  );
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM leads WHERE project_id=?').pluck().get(p.id), 0);
  assert.equal((await f.state(p)).job, null);
  assert.equal(f.ai.calls.length, 0);
});

test('failed single checks count priced usage and alert without a follow-up request', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const lead = await f.lead(p, 'Cooling Pumps');
  const path = '/projects/' + p.id;
  const model = (await send(f.admin, 'get', path + '/qualification-jobs/estimate')).body.model;
  saveAiPriceTable(f.db, { [model]: { in_per_m: 1, out_per_m: 2 } });
  await send(f.admin, 'put', limitsPath, { ...defaults, monthly_limit_usd: 0.05 }).expect(200);
  f.ai.usage = { input_tokens: 40000, output_tokens: 5000 };
  f.ai.fail = () => new HttpError(502, 'Provider unavailable');
  await send(f.admin, 'post', path + '/leads/' + lead.id + '/qualify', {}).expect(502);
  assert.ok(f.updates(p).some((title) => title.includes('Monthly qualification limit of $0.05')));
  assert.equal((await f.start(p, { scope: 'raw' })).status, 409);
  assert.equal(f.ai.calls.length, 1);
});

test('deleting the charged company and restarting cannot restore the budget', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const lead = await f.lead(p, 'Ledger Pumps');
  const next = await f.lead(p, 'Remaining Pumps');
  const path = '/projects/' + p.id;
  const estimate = async () =>
    (await send(f.admin, 'get', path + '/qualification-jobs/estimate')).body;
  const { model } = await estimate();
  saveAiPriceTable(f.db, { [model]: { in_per_m: 1, out_per_m: 1 } });
  await send(f.admin, 'put', limitsPath, { ...defaults, monthly_limit_usd: 0.03 }).expect(200);
  f.ai.usage = { input_tokens: 29000, output_tokens: 1000 };
  await f.qualify(p, lead);
  await send(f.admin, 'delete', path + '/leads/' + lead.id).expect(200);
  saveAiPriceTable(f.db, {});
  await f.restart();
  assert.match((await estimate()).error, /No price is set/);
  saveAiPriceTable(f.db, { [model]: { in_per_m: 2, out_per_m: 2 } });
  assert.equal((await estimate()).remaining_usd, 0);
  await send(f.admin, 'post', path + '/leads/' + next.id + '/qualify', {}).expect(409);
  assert.equal(f.ai.calls.length, 1);
});

test('concurrent projects reserve each call and an exhausted budget prevents repair', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const other = await f.project('Concurrent');
  const a = await f.lead(p, 'Broken Pumps');
  const b = await f.lead(other, 'Other Pumps');
  const member = await f.researcher('other-budget', [other.id]);
  const path = '/projects/' + p.id + '/qualification-jobs';
  const model = (await send(f.admin, 'get', path + '/estimate')).body.model;
  saveAiPriceTable(f.db, { [model]: { in_per_m: 1, out_per_m: 1 } });
  await send(f.admin, 'put', limitsPath, { ...defaults, monthly_limit_usd: 0.03 }).expect(200);
  f.ai.usage = { input_tokens: 29000, output_tokens: 1000 };
  const hold = f.ai.hold(a.name);
  assert.equal((await f.start(p, { scope: 'raw' })).status, 201);
  const running = f.jobs.drain(p.id);
  try {
    await hold.entered;
    assert.equal((await send(f.admin, 'get', path + '/estimate')).body.remaining_usd, 0.003865);
    await send(member, 'post', '/projects/' + other.id + '/leads/' + b.id + '/qualify', {}).expect(
      409,
    );
    assert.equal(
      f.db
        .prepare("SELECT COUNT(*) FROM project_notifications WHERE kind='qualification_budget'")
        .pluck()
        .get(),
      0,
    );
  } finally {
    hold.release();
    await running;
  }
  assert.deepEqual(f.ai.calls, [a.name]);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM qualification_reservations').pluck().get(), 0);
  assert.equal(qualificationSpendMicros(f.db, new Date().toISOString().slice(0, 7)), 30000);
  assert.match((await f.state(p)).job!.stop_reason, /Monthly qualification limit/);
});

test('hourly slots follow started companies and survive stopping a batch', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const member = await f.researcher('hourly', [p.id]);
  const a = await f.lead(p, 'First Pumps');
  const b = await f.lead(p, 'Second Pumps');
  const body = { scope: 'ids', lead_ids: [a.id, b.id] };
  await send(f.admin, 'put', limitsPath, { ...defaults, bda_hourly_cap: 1 }).expect(200);
  const start = await f.start(p, body, member);
  assert.equal(start.status, 201, start.text);
  const used = () =>
    f.db
      .prepare('SELECT COUNT(*) FROM qualification_starts WHERE account_id=?')
      .pluck()
      .get(member.id);
  assert.equal(used(), 0);
  const hold = f.ai.hold(a.name);
  const running = f.jobs.drain(p.id);
  try {
    await hold.entered;
    assert.equal(used(), 1);
    await f.stop(p, start.body.job.id, member).expect(200);
  } finally {
    hold.release();
    await running;
  }
  assert.equal(used(), 1);
  assert.equal((await f.start(p, body, member)).status, 429);
  await send(f.admin, 'put', limitsPath, { ...defaults, bda_hourly_cap: 2 }).expect(200);
  assert.equal((await f.start(p, body, member)).status, 201);
  await f.jobs.drain(p.id);
  const job = (await f.state(p)).job!;
  assert.equal(job.done, 1);
  assert.equal(job.status, 'STOPPED');
  assert.match(job.stop_reason, /rolling hour/);
  assert.equal(used(), 2);
  assert.deepEqual(f.ai.calls, [a.name, a.name]);
});

test('bulk confirmation expires and binds the viewer, project, count, model and price', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const other = await f.project('Other');
  const member = await f.researcher('confirm', [p.id]);
  const a = await f.lead(p, 'A Pumps');
  const b = await f.lead(p, 'B Pumps');
  const path = '/projects/' + p.id + '/qualification-jobs';
  const c = await f.lead(p, 'C Pumps');
  const quote = async (count = 2, id = p.id) =>
    (await send(f.admin, 'post', '/projects/' + id + '/qualification-jobs/estimate', {
      selection: { scope: 'ids', lead_ids: [a.id, b.id, c.id].slice(0, count) },
    }).expect(200)).body;
  const start = (confirmation_token?: string, user = f.admin) =>
    send(user, 'post', path, {
      scope: 'ids',
      lead_ids: [a.id, b.id],
      confirmed_count: 2,
      confirmation_token,
    });
  const initial = await quote();
  assert.match((await start().expect(409)).text, /estimate/);
  await start('forged').expect(409);
  await start(initial.confirmation_token, member).expect(409);
  await start((await quote(3)).confirmation_token).expect(409);
  await start((await quote(2, other.id)).confirmation_token).expect(409);
  const clock = t.mock.method(
    Date,
    'now',
    () => Number(initial.confirmation_token.split('.')[0]) + 1,
  );
  try {
    await start(initial.confirmation_token).expect(409);
  } finally {
    clock.mock.restore();
  }
  saveAiPriceTable(f.db, {
    [initial.model]: { in_per_m: 1, out_per_m: 2 },
    'judge-2': { in_per_m: 1, out_per_m: 1 },
  });
  await start(initial.confirmation_token).expect(409);
  const priced = await quote();
  const tasks = (await send(f.admin, 'get', '/settings/ai-tasks')).body;
  await send(f.admin, 'put', '/settings/ai-tasks', {
    revision: tasks.revision,
    tasks: { ...tasks.tasks, qualification: 'judge-2' },
  }).expect(200);
  await start(priced.confirmation_token).expect(409);
  const selection = { scope: 'ids', lead_ids: [a.id, b.id] };
  const { confirmation_token } = await quote();
  const verification_code = await f.code(f.admin, p, confirmation_token, selection);
  await send(f.admin, 'post', path, { ...selection, confirmation_token, verification_code }).expect(201);
  saveAiPriceTable(f.db, { 'judge-2': { in_per_m: 1, out_per_m: 2 } });
  await f.jobs.drain(p.id);
  assert.match((await f.state(p)).job!.stop_reason, /estimate/);
  assert.equal(f.ai.research, 0);
});

test('archive during research stops dispatch, archive in flight keeps the charge and Manager alert only', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const a = await f.lead(p, 'Archive Pumps');
  await f.lead(p, 'Next Pumps');
  const archive = () =>
    f.db
      .prepare('UPDATE projects SET archived_at=? WHERE id=?')
      .run(new Date().toISOString(), p.id);
  f.ai.onResearch = async () => {
    archive();
    return { fields: [], notes: [] };
  };
  assert.equal((await f.start(p, { scope: 'raw' })).status, 201);
  await f.jobs.drain(p.id);
  assert.equal(f.ai.calls.length, 0);
  assert.match((await f.state(p)).job!.stop_reason, /archived/);
  f.db.prepare('UPDATE projects SET archived_at=NULL WHERE id=?').run(p.id);
  f.ai.onResearch = undefined;
  const path = '/projects/' + p.id + '/qualification-jobs/estimate';
  const model = (await send(f.admin, 'get', path)).body.model;
  saveAiPriceTable(f.db, { [model]: { in_per_m: 1, out_per_m: 1 } });
  await send(f.admin, 'put', limitsPath, { ...defaults, monthly_limit_usd: 0.03 }).expect(200);
  f.ai.usage = { input_tokens: 29000, output_tokens: 1000 };
  const hold = f.ai.hold(a.name);
  assert.equal((await f.start(p, { scope: 'raw' })).status, 201);
  const running = f.jobs.drain(p.id);
  await hold.entered;
  archive();
  hold.release();
  await running;
  assert.equal(
    f.db.prepare('SELECT COUNT(*) FROM qualification_runs WHERE project_id=?').pluck().get(p.id),
    0,
  );
  assert.deepEqual(f.ai.calls, [a.name]);
  const feed = (await send(f.admin, 'get', '/notifications').expect(200)).body;
  assert.equal(feed.items.length, 1);
  assert.match(feed.items[0].title, /Monthly qualification limit/);
});

test('denied DNA-first checks leave the hourly allowance for permitted work', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const member = await f.researcher('dna-owner', [p.id]);
  const a = await f.lead(p, 'Other Pumps');
  const b = await f.lead(p, 'Owned Pumps');
  f.db
    .prepare('UPDATE leads SET assigned_to=? WHERE project_id=? AND id=?')
    .run(member.id, p.id, b.id);
  await send(f.admin, 'put', limitsPath, { ...defaults, bda_hourly_cap: 1 }).expect(200);
  const base = '/projects/' + p.id + '/leads/';
  await send(member, 'post', base + a.id + '/qualify', { include_dna: true }).expect(403);
  await send(member, 'post', base + a.id + '/check', {}).expect(403);
  await send(member, 'post', base + b.id + '/qualify', {}).expect(200);
  const imported = await send(member, 'post', base + 'discover/import', {
    qualify: true,
    leads: [{ name: 'Discovery Pumps' }],
  }).expect(200);
  assert.equal(imported.body.created_ids.length, 1);
  assert.match(imported.body.qualify_warning, /rolling hour/);
});

test('eleven signals for ten companies use ten checks and require a confirmed estimate', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const bda = await f.researcher('signals', [p.id]);
  const base = '/projects/' + p.id;
  const ids = Array.from({ length: 11 }, (_, i) => {
    const name = 'Pumps Company ' + (i % 10);
    return createSignal(
      f.db,
      p,
      'Admin',
      {
        url: 'https://boards.greenhouse.io/pumps/jobs/' + i,
        title: name + ' role',
        text: name + ' needs pumps.',
      },
      {
        company_name: name,
        company_website: '',
        matched_category: '',
        quote: name + ' needs pumps.',
        posted_at: '2026-12-07',
      },
    ).signal.id;
  });
  const quote = (
    await send(
      bda,
      'get',
      base + '/qualification-jobs/estimate?signal_ids=' + ids.join(','),
    ).expect(200)
  ).body;
  assert.equal(quote.count, 10);
  assert.equal(quote.tokens, 26135 * 10);
  const body = { action: 'accept_and_qualify', ids };
  await send(bda, 'post', base + '/signals/bulk', body).expect(409);
  await send(bda, 'post', base + '/leads/discover/import', {
    qualify: true,
    leads: [{ name: 'New Pumps' }, { name: 'More Pumps' }],
  }).expect(409);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM leads WHERE project_id=?').pluck().get(p.id), 0);
  const signalCode = await f.code(bda, p, quote.confirmation_token, { signal_ids: ids });
  await send(bda, 'post', base + '/signals/bulk', {
    ...body, confirmation_token: quote.confirmation_token, verification_code: wrong(signalCode!),
  }).expect(422);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM leads WHERE project_id=?').pluck().get(p.id), 0);
  assert.equal(f.db.prepare('SELECT attempts FROM qualification_codes').pluck().get(), 1);
  const competitor = await f.lead(p, 'Competing check');
  const job = await f.start(p, { scope: 'ids', lead_ids: [competitor.id] });
  await send(bda, 'post', base + '/signals/bulk', {
    ...body, verification_code: signalCode, confirmation_token: quote.confirmation_token,
  }).expect(409);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM leads WHERE project_id=?').pluck().get(p.id), 1);
  await f.stop(p, job.body.job.id).expect(200);
  const accepted = await send(bda, 'post', base + '/signals/bulk', {
    ...body,
    verification_code: signalCode,
    confirmation_token: quote.confirmation_token,
  }).expect(200);
  assert.equal(accepted.body.succeeded, 11);
  assert.equal((await f.state(p)).job!.total, 10);
  await f.stop(p, accepted.body.job_id, bda).expect(200);
  const leads = [{ name: 'New Pumps' }, { name: 'More Pumps' }, { name: 'Pumps Company 1' }];
  const discovery = (await send(bda, 'post', base + '/qualification-jobs/estimate', {
    selection: { leads },
  }).expect(200)).body;
  const verification_code = await f.code(bda, p, discovery.confirmation_token, { leads });
  const request = { qualify: true, confirmation_token: discovery.confirmation_token, verification_code, leads };
  await send(bda, 'post', base + '/leads/discover/import', {
    ...request, leads: [{ name: 'Changed' }, ...leads.slice(1)],
  }).expect(409);
  await send(bda, 'post', base + '/leads/discover/import', {
    ...request, verification_code: wrong(verification_code!),
  }).expect(422);
  assert.equal(f.db.prepare('SELECT attempts FROM qualification_codes').pluck().get(), 1);
  const imported = await send(bda, 'post', base + '/leads/discover/import', request).expect(200);
  assert.equal(imported.body.created_ids.length, 2);
  assert.equal(imported.body.qualify_warning, '');
  assert.equal((await f.state(p)).job!.total, 2);
});

const wrong = (code: string) => code === '000000' ? '000001' : '000000';

async function bulkFixture(t: import('node:test').TestContext) {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project('Pumps & <Parts>');
  const a = await f.lead(p, 'Alpha Pumps');
  const b = await f.lead(p, 'Bravo Pumps');
  const c = await f.lead(p, 'Charlie Pumps');
  const path = '/projects/' + p.id + '/qualification-jobs';
  const selection = { scope: 'ids', lead_ids: [a.id, b.id] };
  const quote = async (who = f.admin, target: object = selection) =>
    (await send(who, 'post', path + '/estimate', { selection: target }).expect(200)).body;
  const estimate = await quote();
  const { confirmation_token } = estimate;
  const requestCode = (token = confirmation_token, who = f.admin) =>
    send(who, 'post', path + '/code', { confirmation_token: token, selection });
  const start = (verification_code?: string, token = confirmation_token, who = f.admin) =>
    send(who, 'post', path, { ...selection, confirmation_token: token, verification_code });
  return { f, p, path, a, b, c, selection, quote, estimate, confirmation_token, requestCode, start };
}

test('built-in pricing binds bulk estimates and charges the monthly qualification budget', async (t) => {
  const { f, p, quote, requestCode, a } = await bulkFixture(t);
  const tasks = (await send(f.admin, 'get', '/settings/ai-tasks')).body;
  await send(f.admin, 'put', '/settings/ai-tasks', {
    revision: tasks.revision,
    tasks: { ...tasks.tasks, qualification: 'gpt-6-sol' },
  }).expect(200);
  const estimate = await quote();
  assert.equal(estimate.cost_usd, ((23387 * 2 + 2748 * 10) * 2) / 1e6);
  saveAiPriceTable(f.db, { 'gpt-6-sol': { in_per_m: 1, out_per_m: 2 } });
  assert.match((await requestCode(estimate.confirmation_token).expect(409)).body.error, /estimate/);
  saveAiPriceTable(f.db, {});
  await send(f.admin, 'put', limitsPath, { ...defaults, monthly_limit_usd: 0.01 }).expect(200);
  f.ai.usage = { input_tokens: 2500, output_tokens: 500 };
  await f.qualify(p, a);
  assert.equal((await quote()).remaining_usd, 0);
});

test('missing prices block bulk confirmation and limited singles before any provider work', async (t) => {
  const { f, p, path, a, selection, estimate, requestCode, start } = await bulkFixture(t);
  saveAiPriceTable(f.db, {});
  const reason = `No price is set for model ${estimate.model}. Add it in Settings → AI cost before running a bulk check.`;
  const refused = async (request: ReturnType<typeof send>) => {
    assert.equal((await request.expect(409)).body.error, reason);
  };
  await refused(send(f.admin, 'get', path + '/estimate?count=2'));
  await refused(send(f.admin, 'post', path + '/estimate', { selection }));
  await refused(requestCode());
  await refused(start());
  await refused(send(f.admin, 'post', path, selection));
  assert.equal(f.messages.length, 0);
  assert.equal((await f.state(p)).job, null);

  await send(f.admin, 'put', limitsPath, { ...defaults, monthly_limit_usd: 1 }).expect(200);
  const single = '/projects/' + p.id + '/leads/' + a.id;
  await refused(send(f.admin, 'get', path + '/estimate'));
  await refused(send(f.admin, 'post', path, { scope: 'ids', lead_ids: [a.id] }));
  await refused(send(f.admin, 'post', single + '/qualify', {}));
  await refused(send(f.admin, 'post', single + '/qualify', { include_dna: true }));
  await refused(send(f.admin, 'post', single + '/check', {}));
  assert.equal(f.ai.research, 0);
  assert.deepEqual(f.ai.calls, []);
  await send(f.admin, 'put', limitsPath, defaults).expect(200);
  assert.equal((await send(f.admin, 'get', path + '/estimate').expect(200)).body.cost_usd, null);
  await f.qualify(p, a);
  assert.deepEqual(f.ai.calls, [a.name]);
});

test('rate limits pause on the same company and resume after the reset', async t => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  await f.lead(p, 'First Pumps');
  await f.lead(p, 'Second Pumps');
  f.ai.fail = () => providerFailure('AI analysis', 429, 'rate_limit_exceeded');
  assert.equal((await f.start(p, { scope: 'raw' })).status, 201);
  assert.equal(await f.jobs.drain(p.id), 'wait');
  const job = (await f.state(p)).job!;
  assert.equal(job.failed, 0);
  assert.equal(job.done, 0);
  assert.ok(job.provider_reset_at! > Date.now());
  await f.restart();
  assert.equal((await f.state(p)).job!.provider_reset_at, job.provider_reset_at);
  assert.equal(await f.jobs.runNext(p.id), 'wait');
  assert.deepEqual(f.ai.calls, Array(3).fill('First Pumps'));
  f.ai.fail = undefined;
  f.db.prepare('UPDATE qualification_jobs SET provider_reset_at=? WHERE project_id=? AND id=?').run(Date.now()-1,p.id,job.id);
  assert.equal(await f.jobs.drain(p.id), 'finished');
  assert.equal((await f.state(p)).job!.done, 2);
});

test('a recheck keeps the stage and only the owner or Manager can resolve its hold', async t => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const owner = await f.researcher('reviewer', [p.id]);
  const other = await f.researcher('another', [p.id]);
  const lead = await f.lead(p, 'Northern Bearings');
  const base = '/projects/' + p.id + '/leads/' + lead.id;
  await f.qualify(p, lead);
  f.db.prepare('UPDATE leads SET assigned_to=? WHERE project_id=? AND id=?').run(owner.id,p.id,lead.id);
  f.db.prepare("INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause,reason) VALUES(?,?,'NEW','QUALIFIED','Test',?,'person','')").run(p.id,lead.id,new Date().toISOString());
  await f.qualify(p, lead);
  const current = () => f.db.prepare('SELECT latest_run_id AS run_id,outreach_hold,status FROM leads WHERE project_id=? AND id=?').get(p.id,lead.id) as {run_id:number;outreach_hold:string|null;status:string};
  const stage = () => f.db.prepare('SELECT to_status FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1').pluck().get(p.id,lead.id);
  assert.equal(stage(),'QUALIFIED');
  assert.equal(current().outreach_hold,'NOT_A_TARGET');
  const keep = {run_id:current().run_id,action:'keep'};
  await send(other, 'post', base + '/review', {
    run_id: keep.run_id, decision: 'NOT_A_TARGET', notes: 'This must go through the hold.',
  }).expect(409);
  assert.equal(stage(), 'QUALIFIED');
  await send(other,'post',base+'/outreach-hold',keep).expect(403);
  checkedCompany(f.db,p.id,lead.id);
  await send(owner,'post',base+'/outreach-hold',keep).expect(200);
  assert.equal(current().outreach_hold,null);
  assert.equal(current().status,'QUALIFIED');
  assert.equal(f.db.prepare("SELECT COUNT(*) FROM audit_events WHERE project_id=? AND action='lead.outreach_hold_resolved'").pluck().get(p.id), 1);
  await f.qualify(p,lead);
  await send(owner,'post',base+'/outreach-hold',keep).expect(409);
  await send(f.admin,'post',base+'/outreach-hold',{run_id:current().run_id,action:'move'}).expect(200);
  assert.equal(stage(),'NOT_A_FIT');
  assert.equal(current().outreach_hold,null);

  const partial = await f.lead(p, 'Review Pumps');
  await f.qualify(p,partial);
  f.db.prepare('UPDATE leads SET assigned_to=? WHERE project_id=? AND id=?').run(owner.id,p.id,partial.id);
  f.db.prepare("INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause,reason) VALUES(?,?,'QUALIFIED','CONTACTED','Test',?,'person','')").run(p.id,partial.id,new Date().toISOString());
  f.ai.partial = true;
  await f.qualify(p,partial);
  const held = f.db.prepare('SELECT latest_run_id,outreach_hold FROM leads WHERE project_id=? AND id=?').get(p.id,partial.id) as Lead;
  assert.equal(held.outreach_hold,'NEEDS_REVIEW');
  await send(owner,'post','/projects/'+p.id+'/leads/'+partial.id+'/outreach-hold',{run_id:held.latest_run_id,action:'move'}).expect(200);
  assert.equal(f.db.prepare('SELECT to_status FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1').pluck().get(p.id,partial.id),'ASSIGNED');
});

test('only a Manager can mark required criteria and publishing freezes those rules', async t => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  // Simulate a pre-upgrade workspace. The second open must preserve both additions.
  const old = await f.lead(p, 'Legacy Pumps');
  await f.qualify(p, old);
  f.db.prepare("UPDATE leads SET score=60 WHERE project_id=? AND id=?").run(p.id, old.id);
  f.db.prepare("INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause,reason) VALUES(?,?,'NEW','QUALIFIED','Test',?,'person','')")
    .run(p.id, old.id, new Date().toISOString());
  f.db.exec(`DELETE FROM meta WHERE key='outreach_holds_v1';
    DROP INDEX daily_share_candidates;
    ALTER TABLE leads DROP COLUMN outreach_hold;
    ALTER TABLE qualification_jobs DROP COLUMN provider_reset_at`);
  await f.restart();
  const readHold = () => f.db.prepare('SELECT outreach_hold FROM leads WHERE project_id=? AND id=?').pluck().get(p.id,old.id);
  assert.equal(readHold(), 'NEEDS_REVIEW');
  await send(f.admin, 'post', '/projects/' + p.id + '/leads/' + old.id + '/outreach-hold', {
    run_id: f.db.prepare('SELECT latest_run_id FROM leads WHERE project_id=? AND id=?').pluck().get(p.id, old.id),
    action: 'keep',
  }).expect(409);
  assert.equal(readHold(), 'NEEDS_REVIEW');
  checkedCompany(f.db, p.id, old.id);
  await send(f.admin, 'post', '/projects/' + p.id + '/leads/' + old.id + '/outreach-hold', {
    run_id: f.db.prepare('SELECT latest_run_id FROM leads WHERE project_id=? AND id=?').pluck().get(p.id, old.id),
    action: 'keep',
  }).expect(200);
  await f.restart();
  assert.equal(readHold(), null);
  f.db.prepare('SELECT provider_reset_at FROM qualification_jobs WHERE project_id=?').all(p.id);
  const bda = await f.researcher('writer',[p.id]);
  const base = '/projects/'+p.id+'/training';
  const required_criteria = [rubric.criteria[0]];
  const body = {revision:p.revision,rubric:{...rubric,required_criteria}};
  await send(bda,'put',base+'/rubric',body).expect(403);
  const saved = await send(f.admin,'put',base+'/rubric',body).expect(200);
  const revision = saved.body.revision;
  await send(bda,'put',base+'/rubric',{revision,rubric:{...rubric,required_criteria:[]}}).expect(403);
  const published = await send(bda,'post',base+'/publish',{revision}).expect(200);
  const snapshot = f.db.prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?').pluck().get(p.id,published.body.active_version);
  assert.deepEqual(JSON.parse(String(snapshot)).rubric.required_criteria,required_criteria);
});

test('quota stops jobs after three failures with billing advice', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  for (const name of ['Alpha', 'Bravo', 'Charlie', 'Delta']) await f.lead(p, name + ' Pumps');
  for (const code of ['insufficient_quota']) {
    const failure = providerFailure('AI analysis', 429, code);
    f.ai.fail = () => failure;
    assert.equal((await f.start(p, { scope: 'raw' })).status, 201);
    await f.jobs.drain(p.id);
    const job = (await f.state(p)).job!;
    assert.equal(job.status, 'STOPPED');
    assert.equal(job.failed, 3);
    const reason = failure.message.replace('AI analysis failed. ', '');
    assert.equal(job.failures[0].error, reason);
    assert.equal(job.stop_reason, 'Stopped after 3 failures in a row: ' + reason);
  }
});

test('bulk checks require the signed-in person\'s emailed code for exactly one estimate and selection', async (t) => {
  const { f, p, path, a, c, selection, quote, estimate, confirmation_token, requestCode, start } = await bulkFixture(t);
  const member = await f.researcher('code-member', [p.id]);
  f.configureMail();
  await start().expect(409);
  await start('100000').expect(409);
  await send(f.admin, 'post', path + '/code', { selection, confirmation_token, to: 'elsewhere@example.org' }).expect(400);
  await requestCode(confirmation_token, member).expect(409);
  await send(f.admin, 'post', '/admin/view-as', { account_id: member.id }).expect(200);
  await requestCode().expect(403);
  await start().expect(403);
  await send(f.admin, 'delete', '/admin/view-as').expect(200);
  assert.equal(f.messages.length, 0);
  const response = await requestCode().expect(200);
  assert.deepEqual(response.body, { sent: true });
  const code = latestCode(f.messages);
  const message = f.messages[0];
  assert.equal(message.to, f.db.prepare("SELECT email FROM accounts WHERE username='jobs-admin'").pluck().get());
  assert.match(message.subject, /^.+ verification code: run AI checks on 2 companies$/);
  assert.ok(!message.subject.includes(code));
  for (const body of [message.text, message.html]) {
    for (const part of ['Jobs Admin', '2 companies', estimate.model, '52,270 tokens', 'Estimated cost is $0.05',
      code, '10 minutes', 'If you did not start this, tell your Manager.']) assert.ok(body.includes(part));
  }
  assert.ok(message.text.includes(p.name));
  assert.ok(message.html.includes('Pumps &amp; &lt;Parts&gt;'));
  assert.ok(!message.html.includes('<Parts>'));
  const other = (await quote()).confirmation_token;
  assert.notEqual(other, confirmation_token);
  await start(code, other).expect(409);
  await start(code, confirmation_token, member).expect(409);
  await start(code, (await quote(member)).confirmation_token, member).expect(409);
  await send(f.admin, 'post', path, { ...selection, lead_ids: [a.id, c.id], confirmation_token, verification_code: code }).expect(409);
  assert.equal((await f.state(p)).job, null);
  const rejected = await start(wrong(code)).expect(422);
  const clock = t.mock.method(Date, 'now', () => Number(confirmation_token.split('.')[0]) + 30_000);
  await requestCode().expect(409);
  const started = await start(code).expect(201);
  clock.mock.restore();
  await f.stop(p, started.body.job.id).expect(200);
  const replay = await start(code).expect(409);
  const audit = f.db.prepare("SELECT action, detail FROM audit_events WHERE action LIKE 'qualification_code.%' ORDER BY id").all() as { action: string }[];
  assert.deepEqual(audit.map((r) => r.action), ['qualification_code.sent', 'qualification_code.wrong', 'qualification_code.started']);
  const history = f.db.prepare('SELECT route FROM request_history').all();
  for (const value of [response.body, rejected.body, started.body, replay.body, audit, history]) {
    assert.ok(!JSON.stringify(value).includes(code));
    assert.ok(!JSON.stringify(value).includes(confirmation_token));
  }
  assert.equal(f.db.prepare('SELECT code_hash FROM qualification_codes').pluck().get(), null);
});

test('one single-company slot per account covers direct checks, DNA and jobs across projects', async (t) => {
  const { f, p, a, b } = await bulkFixture(t);
  const other = await f.project('Second');
  const lead = await f.lead(other, 'Concurrent Pumps');
  const member = await f.researcher('parallel', [p.id, other.id]);
  const first = '/projects/' + p.id + '/leads/' + a.id + '/qualify';
  const second = '/projects/' + other.id + '/leads/' + lead.id;
  for (const who of [f.admin, member]) {
    const hold = f.ai.hold(a.name);
    const running = send(who, 'post', first, {}).then((r) => r);
    try {
      await hold.entered;
      const denied = await send(who, 'post', second + '/qualify', {}).expect(429);
      assert.equal(denied.body.error, 'One check at a time');
      await send(who, 'post', second + '/qualify', { include_dna: true }).expect(429);
      if (who === f.admin) await send(who, 'post', second + '/check', {}).expect(429);
      const queued = await f.start(other, { scope: 'ids', lead_ids: [lead.id] }, who);
      assert.equal(queued.status, 429);
      await send(who, 'post', '/projects/' + other.id + '/leads/discover/import', {
        qualify: true,
        leads: [{ name: 'Blocked during a check' }],
      }).expect(429);
      await send(who === f.admin ? member : f.admin, 'post', second + '/qualify', {}).expect(200);
    } finally {
      hold.release();
      assert.equal((await running).status, 200);
    }
    const job = await f.start(p, { scope: 'ids', lead_ids: [b.id] }, who);
    assert.equal(job.status, 201);
    await send(who, 'post', first, {}).expect(429);
    await f.stop(p, job.body.job.id, who).expect(200);
  }
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM qualification_starts').pluck().get(), 2);
  assert.equal(f.messages.length, 0);
});

const selectionChanged = 'The selection changed; review the new estimate.';

test('signal name and website edits invalidate the estimate before mail and before acceptance', async (t) => {
  const { f, p, path, quote } = await bulkFixture(t);
  f.configureMail();
  const ids = ['North Pumps', 'South Pumps'].map(
    (name, i) =>
      createSignal(
        f.db,
        p,
        'Admin',
        {
          url: 'https://boards.greenhouse.io/pump/jobs/' + i,
          title: name + ' role',
          text: name + ' needs pumps.',
        },
        {
          company_name: name,
          company_website: '',
          matched_category: '',
          quote: name + ' needs pumps.',
          posted_at: '2026-12-07',
        },
      ).signal.id,
  );
  const selection = { signal_ids: ids };
  const requestCode = (confirmation_token: string) =>
    send(f.admin, 'post', path + '/code', { selection, confirmation_token });
  const initial = await quote(f.admin, selection);
  assert.equal(initial.count, 2);
  updateSignalCompany(f.db, p, ids[0], 'Editor', { company_name: 'East Pumps' });
  assert.equal(
    (await requestCode(initial.confirmation_token).expect(409)).body.error,
    selectionChanged,
  );
  assert.equal(f.messages.length, 0);
  const { confirmation_token } = await quote(f.admin, selection);
  await requestCode(confirmation_token).expect(200);
  updateSignalCompany(f.db, p, ids[0], 'Editor', {
    company_name: 'East Pumps',
    company_website: 'https://east.example',
  });
  const changed = await send(f.admin, 'post', '/projects/' + p.id + '/signals/bulk', {
    action: 'accept_and_qualify',
    ids,
    confirmation_token,
    verification_code: latestCode(f.messages),
  }).expect(409);
  assert.equal(changed.body.error, selectionChanged);
  assert.equal(
    f.db
      .prepare("SELECT COUNT(*) FROM signals WHERE project_id=? AND status='NEW'")
      .pluck()
      .get(p.id),
    2,
  );
  assert.equal((await f.state(p)).job, null);
});

test('equal-size replacements cannot request mail or start even when email verification is disabled', async (t) => {
  const { f, p, a, b, c, path, quote, confirmation_token, selection } = await bulkFixture(t);
  f.configureMail();
  const substitute = { scope: 'ids', lead_ids: [a.id, c.id] };
  const rejected = async (token: string, target: object) => {
    const res = await send(f.admin, 'post', path + '/code', {
      confirmation_token: token,
      selection: target,
    }).expect(409);
    assert.equal(res.body.error, selectionChanged);
  };
  await rejected(confirmation_token, substitute);
  const rows = [{ name: 'North' }, { name: 'South' }];
  const discovery = await quote(f.admin, { leads: rows });
  await rejected(discovery.confirmation_token, { leads: [rows[0], { name: 'West' }] });
  const raw = { scope: 'raw' };
  const archive = (id: number, value: string | null) =>
    f.db.prepare('UPDATE leads SET archived_at=? WHERE project_id=? AND id=?').run(value, p.id, id);
  archive(c.id, 'archived');
  const project = await quote(f.admin, raw);
  archive(b.id, 'archived');
  archive(c.id, null);
  await rejected(project.confirmation_token, raw);
  assert.equal(f.messages.length, 0);
  await send(f.admin, 'put', limitsPath, { ...defaults, email_code_required: false }).expect(200);
  for (const target of [selection, substitute]) {
    const res = await send(f.admin, 'post', path, { ...target, confirmation_token }).expect(409);
    assert.equal(res.body.error, selectionChanged);
  }
  archive(b.id, null);
  await send(f.admin, 'post', path, {
    ...selection,
    lead_ids: [b.id, a.id],
    confirmation_token,
  }).expect(201);
});

test('a recipient change during SMTP preparation cancels delivery and leaves no usable code', async (t) => {
  const { f, requestCode } = await bulkFixture(t);
  f.configureMail();
  f.mail.prepare = () => {
    f.db
      .prepare("UPDATE accounts SET email='updated@example.org' WHERE username='jobs-admin'")
      .run();
  };
  assert.match((await requestCode().expect(409)).body.error, /account email changed/);
  assert.equal(f.messages.length, 0);
  assert.equal(f.db.prepare('SELECT code_hash FROM qualification_codes').pluck().get(), null);
  assert.equal(f.db.prepare('SELECT last_error FROM system_email').pluck().get(), null);
});

test('account resend limits survive project deletion, restart and upgrade', async (t) => {
  const { f, p, requestCode } = await bulkFixture(t);
  const other = await f.project('Remaining');
  await f.lead(other, 'First');
  await f.lead(other, 'Second');
  f.configureMail();
  let at = Date.now();
  t.mock.method(Date, 'now', () => at);
  await requestCode().expect(200);
  // Simulate upgrading a database that only had project-owned code rows.
  f.db.exec('DROP TABLE qualification_code_requests');
  await f.restart();
  await send(f.admin, 'delete', '/projects/' + p.id, { confirm_name: p.name }).expect(200);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM qualification_codes').pluck().get(), 0);
  await f.restart();
  const path = '/projects/' + other.id + '/qualification-jobs';
  const selection = { scope: 'raw' };
  const requestOther = async (expected: number) => {
    const { confirmation_token } = (
      await send(f.admin, 'post', path + '/estimate', { selection }).expect(200)
    ).body;
    return send(f.admin, 'post', path + '/code', { confirmation_token, selection }).expect(
      expected,
    );
  };
  assert.match((await requestOther(429)).body.error, /60 seconds/);
  for (let i = 0; i < 4; i++) {
    at += 60_000;
    await requestOther(200);
  }
  at += 60_000;
  assert.match((await requestOther(429)).body.error, /five codes/);
  assert.equal(f.messages.length, 5);
});

test('a competing job leaves the same estimate and code usable after it ends', async (t) => {
  const { f, p, c, requestCode, start } = await bulkFixture(t);
  const member = await f.researcher('competing', [p.id]);
  f.configureMail();
  await requestCode().expect(200);
  const code = latestCode(f.messages);
  const other = await f.start(p, { scope: 'ids', lead_ids: [c.id] }, member);
  assert.equal(other.status, 201);
  assert.equal(
    (await start(code).expect(409)).body.error,
    'Another run is in progress; try again when it ends',
  );
  await f.stop(p, other.body.job.id, member).expect(200);
  await start(code).expect(201);
  assert.equal(f.messages.length, 1);
});

test('five wrong attempts void the code, including a correct sixth attempt', async (t) => {
  const { f, p, requestCode, start } = await bulkFixture(t);
  f.configureMail();
  await requestCode().expect(200);
  const code = latestCode(f.messages);
  for (let i = 1; i <= 5; i++) await start(wrong(code)).expect(i === 5 ? 409 : 422);
  await start(code).expect(409);
  assert.equal(f.db.prepare('SELECT attempts FROM qualification_codes').pluck().get(), 5);
  assert.equal((await f.state(p)).job, null);
});

test('code lifetime, resend replacement and per-account minute and hour limits', async (t) => {
  const { f, p, requestCode, quote, start } = await bulkFixture(t);
  const member = await f.researcher('resend-user', [p.id]);
  f.configureMail();
  let time = Date.now();
  t.mock.method(Date, 'now', () => time);
  await requestCode().expect(200);
  const first = latestCode(f.messages);
  await requestCode((await quote()).confirmation_token).expect(429);
  const memberToken = (await quote(member)).confirmation_token;
  await requestCode(memberToken, member).expect(200);
  assert.equal(f.messages[1].to, 'tester' + member.id + '@example.org');
  time += 59_999;
  await requestCode().expect(429);
  time++;
  await requestCode().expect(200);
  if (first !== latestCode(f.messages)) await start(first).expect(422);
  for (let i = 0; i < 3; i++) {
    time += 60_000;
    await requestCode().expect(200);
  }
  time += 60_000;
  await requestCode((await quote()).confirmation_token).expect(429);
  assert.equal(f.messages.length, 6);
  time += 9 * 60_000;
  await start(latestCode(f.messages)).expect(409);
  assert.equal((await f.state(p)).job, null);
  time += 60 * 60_000;
  await requestCode((await quote()).confirmation_token).expect(200);
});

test('unconfigured or failed System email refuses verification without exposing transport data', async (t) => {
  const { f, p, requestCode, start } = await bulkFixture(t);
  assert.match((await requestCode().expect(409)).text, /Set up System email in Settings/);
  f.configureMail();
  f.db.prepare('UPDATE accounts SET email=NULL').run();
  assert.match((await requestCode().expect(409)).text, /account email/);
  f.configureMail();
  f.mail.fail = true;
  const failed = await requestCode().expect(502);
  const code = latestCode(f.messages);
  assert.match(failed.text, /SMTP/);
  assert.ok(!failed.text.includes(code));
  assert.ok(!failed.text.includes('Raw failure'));
  await start(code).expect(409);
  assert.equal((await f.state(p)).job, null);
  assert.equal(f.db.prepare('SELECT code_hash FROM qualification_codes').pluck().get(), null);
});

test('single checks skip email and Managers can disable bulk verification without removing estimates', async (t) => {
  const { f, p, path, a, quote, start, selection } = await bulkFixture(t);
  const one = (await send(f.admin, 'get', path + '/estimate?count=1')).body;
  assert.equal(one.code_required, false);
  const job = await send(f.admin, 'post', path, { scope: 'ids', lead_ids: [a.id] }).expect(201);
  await f.stop(p, job.body.job.id).expect(200);
  await send(f.admin, 'put', limitsPath, { ...defaults, email_code_required: false }).expect(200);
  const estimate = await quote();
  assert.equal(estimate.code_required, false);
  await send(f.admin, 'post', path, selection).expect(409);
  await start(undefined, estimate.confirmation_token).expect(201);
  assert.equal(f.messages.length, 0);
});

test('verification rechecks the account email, price and project-wide lead IDs at start', async (t) => {
  const { f, p, a, c, path, estimate, quote } = await bulkFixture(t);
  f.configureMail();
  const archive = (id: number, archived: boolean) =>
    f.db.prepare('UPDATE leads SET archived_at=? WHERE project_id=? AND id=?')
      .run(archived ? new Date().toISOString() : null, p.id, id);
  archive(c.id, true);
  saveAiPriceTable(f.db, { [estimate.model]: { in_per_m: 1, out_per_m: 4 } });
  const selection = { scope: 'raw' };
  const { confirmation_token } = await quote(f.admin, selection);
  await send(f.admin, 'post', path + '/code', { confirmation_token, selection }).expect(200);
  assert.match(f.messages[0].text, /Estimated cost is \$0\.07/);
  const verification_code = latestCode(f.messages);
  const start = () => send(f.admin, 'post', path, { ...selection, confirmation_token, verification_code });
  archive(a.id, true);
  archive(c.id, false);
  await start().expect(409);
  archive(a.id, false);
  archive(c.id, true);
  const update = f.db.prepare("UPDATE accounts SET email=? WHERE username='jobs-admin'");
  update.run('changed@example.org');
  await start().expect(422);
  update.run(f.messages[0].to);
  saveAiPriceTable(f.db, { [estimate.model]: { in_per_m: 2, out_per_m: 4 } });
  await start().expect(409);
  assert.equal((await f.state(p)).job, null);
});

test('a score below 70 from the old rules needs a review before Qualified, and a kept company stays out of new jobs', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const lead = await f.lead(p, 'Legacy Valves');
  await f.qualify(p, lead);
  const base = '/projects/' + p.id + '/leads/' + lead.id;
  const set = (reviewed: number) =>
    f.db.prepare("UPDATE leads SET status='QUALIFIED',score=60,reviewed=? WHERE project_id=? AND id=?").run(reviewed, p.id, lead.id);
  const move = () => send(f.admin, 'put', base + '/pipeline-status', { status: 'QUALIFIED', from: 'NEW' });
  const state = () =>
    f.db.prepare('SELECT ' + qualificationStateSql(f.db.prepare('SELECT * FROM projects WHERE id=?').get(p.id) as Project) + ' FROM leads l WHERE l.id=?').pluck().get(lead.id);
  set(0);
  await move().expect(409);
  assert.equal(state(), 'NEEDS_REVIEW');
  checkedCompany(f.db,p.id,lead.id);
  set(1);
  assert.equal(state(), 'QUALIFIED');
  await move().expect(200);
});

test('a company paused by a provider limit uses one hourly start, not one per attempt', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const member = await f.researcher('patient', [p.id]);
  const a = await f.lead(p, 'Paused Pumps');
  await send(f.admin, 'put', limitsPath, { ...defaults, bda_hourly_cap: 1 }).expect(200);
  f.ai.fail = () => providerFailure('AI analysis', 429, 'rate_limit_exceeded');
  assert.equal((await f.start(p, { scope: 'ids', lead_ids: [a.id] }, member)).status, 201);
  assert.equal(await f.jobs.drain(p.id), 'wait');
  f.ai.fail = undefined;
  f.db.prepare('UPDATE qualification_jobs SET provider_reset_at=?').run(Date.now() - 1);
  assert.equal(await f.jobs.drain(p.id), 'finished');
  const job = (await f.state(p)).job!;
  assert.equal(job.done, 1, job.stop_reason);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM qualification_starts WHERE account_id=?').pluck().get(member.id), 1);
});

test('a quick decision made under the old floor no longer reads as likely qualified', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const project = { active_version: 1, revision: 1, trained_revision: 1 } as Project;
  const read = (score: number) => readQuickSummary('LIKELY_QUALIFIED|' + score + '|1|1', { revision: 1 }, project)?.verdict;
  assert.equal(read(60), 'UNSURE');
  assert.equal(read(70), 'LIKELY_QUALIFIED');
  const p = await f.project();
  const lead = await f.lead(p, 'Quick Pumps');
  const verdict = (score: number) =>
    f.db.prepare(`WITH leads AS (SELECT 1 AS id,1 AS project_id,1 AS revision), lead_quick_decisions AS
      (SELECT 1 AS lead_id,1 AS project_id,1 AS lead_revision,1 AS training_version,'LIKELY_QUALIFIED' AS verdict,? AS score)
      SELECT ${quickVerdictSql(project)} FROM leads l`).pluck().get(score);
  assert.ok(lead.id);
  assert.equal(verdict(60), 'UNSURE');
  assert.equal(verdict(70), 'LIKELY_QUALIFIED');
});

test("a check never puts the name it found on another person's email", async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const p = await f.project();
  const lead = await f.lead(p, 'Harbour Pumps');
  f.db.prepare("UPDATE leads SET website='https://harbourpumps.co.uk',website_key='harbourpumps.co.uk' WHERE id=?").run(lead.id);
  const set = f.db.prepare('UPDATE leads SET contact_name=?,contact_role=?,contact_email=? WHERE id=?');
  const read = () => f.db.prepare('SELECT contact_name,contact_role,contact_email,company_email FROM leads WHERE id=?').get(lead.id);
  const people = () => f.db.prepare('SELECT name,role,email,source_kind FROM lead_contacts WHERE lead_id=? ORDER BY id').all(lead.id);
  f.ai.names = { contact_name: 'Nadia Brandt', contact_role: 'CEO' };

  set.run('Tomas Lind', 'Inspection Engineer', 'tomas@harbourpumps.co.uk', lead.id);
  await f.qualify(p, lead);
  assert.deepEqual(read(), {
    contact_name: 'Tomas Lind', contact_role: 'Inspection Engineer',
    contact_email: 'tomas@harbourpumps.co.uk', company_email: 'info@harbourpumps.co.uk',
  });
  assert.deepEqual(people(), [{ name: 'Nadia Brandt', role: 'CEO', email: '', source_kind: 'website' }]);

  // Checked again: still one entry. The same person gets the newer role.
  await f.qualify(p, lead);
  assert.equal(people().length, 1);
  set.run('Nadia Brandt', 'Manager', 'nadia@harbourpumps.co.uk', lead.id);
  await f.qualify(p, lead);
  assert.equal((read() as Lead).contact_role, 'CEO');

  // With no address or phone on the record, the name found is the main contact, as before.
  set.run('', '', '', lead.id);
  await f.qualify(p, lead);
  assert.equal((read() as Lead).contact_name, 'Nadia Brandt');

  // Once contacts were erased, a new check brings no name back.
  set.run('', '', '', lead.id);
  f.db.prepare("UPDATE leads SET contacts_erased_at='2026-12-24T00:00:00.000Z' WHERE id=?").run(lead.id);
  f.db.prepare('DELETE FROM lead_contacts WHERE lead_id=?').run(lead.id);
  await f.qualify(p, lead);
  assert.equal((read() as Lead).contact_name, '');
  assert.equal(people().length, 0);
  const result = f.db.prepare('SELECT result_json FROM qualification_runs WHERE lead_id=? ORDER BY id DESC').pluck().get(lead.id) as string;
  assert.doesNotMatch(result, /Nadia|Brandt/);
});
