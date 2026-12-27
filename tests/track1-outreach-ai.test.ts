import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { draftFor } from '../server/email';
import { mergeContext, mergeFields } from '../server/email-blocks';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

async function fixture(options?: {
  onGenerate?: (system: string, input: unknown) => unknown;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track1-outreach-'));
  const generateCalls: Array<{ system: string; input: unknown }> = [];
  const instance = createApp({
    dataDir: dir,
    origin: 'https://research.example.com',
    sendMail: async (_config, message) => {
      message.beforeSend?.();
    },
    generate: async (_config, system, input) => {
      generateCalls.push({ system, input });
      if (options?.onGenerate) {
        const custom = options.onGenerate(system, input);
        if (custom !== undefined) return custom;
      }
      const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
      if (!snapshot) return {};
      return {
        decision: 'QUALIFIED',
        score: 100,
        confidence: 95,
        summary: 'Acme Industrial manufactures custom hydraulic valves and needs modern web presence.',
        opportunity: {
          summary: 'Their site lacks mobile support and they are hiring a digital marketing lead.',
          source_ids: ['E2'],
        },
        criteria: snapshot.rubric.criteria.map((criterion) => ({
          criterion,
          outcome: 'MATCH',
          evidence: 'Website confirms industrial valve manufacturing.',
          source_ids: ['E2'],
        })),
        exclusions: snapshot.rubric.exclusions.map((criterion) => ({
          criterion,
          outcome: 'NO_MATCH',
          evidence: 'No retail-only operation.',
          source_ids: ['E2'],
        })),
        service_fit: [
          {
            category: 'Web Redesign',
            fit: 'GOOD',
            reason: 'Home page lacks mobile viewport and uses an outdated copyright year.',
            source_ids: ['E2'],
          },
          {
            category: 'SEO Audit',
            fit: 'POSSIBLE',
            reason: 'Limited organic visibility.',
            source_ids: ['E2'],
          },
        ],
        outreach: {
          why_qualified: 'Acme Industrial manufactures custom valves and runs an outdated HTTP-only website.',
          call_script: 'Hi, we saw your hydraulic valve line and noticed your site is not mobile friendly.',
          contact_name: 'Nadia Khan',
          contact_role: 'Head of Operations',
        },
        gaps: [],
        next_steps: ['Offer a quick 15-minute review.'],
      };
    },
    fetchWebsite: async (url) => ({
      url: url.replace(/^https:/, 'http:'),
      content: 'Acme Industrial manufactures custom hydraulic valves. Copyright 2019 Acme Industrial.',
      truncated: false,
      health: {
        viewport: false,
        socialLink: false,
        bytes: 120_000,
        durationMs: 300,
        copyrightYear: 2019,
      },
    }),
  });
  const agent = request.agent(instance.app);
  const host = 'research.example.com';
  let csrf = '';
  const req = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
    const call = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? call : call.send(body);
  };
  const setup = await req('post', '/auth/setup', {
    name: 'Admin User',
    username: 'admin-t1',
    password: 'Disposable-t1-password-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  csrf = setup.body.csrf_token;

  const projectRes = await req('post', '/projects', {
    name: 'Digital Services',
    description: 'B2B web redesign and SEO for industrial manufacturers.',
    website: 'https://agency.example.com',
    weak_site_opportunity: true,
  });
  assert.equal(projectRes.status, 201, projectRes.text);
  const project = projectRes.body as Project;

  const source = await req('post', `/projects/${project.id}/sources`, {
    revision: project.revision,
    title: 'Services guide',
    content: 'We redesign websites and run SEO audits for industrial manufacturers.',
  });
  assert.equal(source.status, 201, source.text);
  const pAfterNote = (await req('get', `/projects/${project.id}`)).body.project as Project;
  const websiteSource = await req('post', `/projects/${project.id}/sources/website`, {
    revision: pAfterNote.revision,
    url: 'https://agency.example.com',
  });
  assert.equal(websiteSource.status, 201, websiteSource.text);
  const pAfterSource = (await req('get', `/projects/${project.id}`)).body.project as Project;
  const rubric = await req('put', `/projects/${project.id}/training/rubric`, {
    revision: pAfterSource.revision,
    rubric: {
      summary: 'Target B2B industrial manufacturers needing web redesign or SEO.',
      criteria: ['Manufactures industrial equipment'],
      exclusions: ['Retail-only business'],
      questions: [],
      categories: [
        { name: 'Web Redesign', description: 'Modern responsive industrial websites' },
        { name: 'SEO Audit', description: 'Technical search optimization' },
      ],
    },
  });
  assert.equal(rubric.status, 200, rubric.text);
  const published = await req('post', `/projects/${project.id}/training/publish`, {
    revision: rubric.body.revision,
  });
  assert.equal(published.status, 200, published.text);

  return {
    instance,
    req,
    host,
    project: published.body as Project,
    generateCalls,
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('booking_link saves valid https URL, rejects invalid/http/private URLs, and returns 403 for researcher', async () => {
  const f = await fixture();
  try {
    const baseMailbox = {
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: 'sales@agency.example.com',
      password: 'fake-password',
      from_name: 'Agency Team',
      from_email: 'sales@agency.example.com',
      reply_to: 'sales@agency.example.com',
      copy_to: 'ops@agency.example.com',
      signature: 'Agency Team',
    };

    // Valid https booking link
    const ok = await f.req('put', `/projects/${f.project.id}/mailbox/email`, {
      ...baseMailbox,
      booking_link: 'https://cal.com/innovista/intro',
    });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.booking_link, 'https://cal.com/innovista/intro');

    const fetched = await f.req('get', `/projects/${f.project.id}/mailbox/email`);
    assert.equal(fetched.status, 200, fetched.text);
    assert.equal(fetched.body.booking_link, 'https://cal.com/innovista/intro');

    // Invalid booking links rejected with 400
    for (const bad of [
      'http://cal.com/innovista/intro',
      'http://127.0.0.1/book',
      'https://127.0.0.1/book',
      'https://localhost/book',
      'https://intranet/book',
      'https://intranet./book',
      'javascript:alert(1)',
    ]) {
      const res = await f.req('put', `/projects/${f.project.id}/mailbox/email`, {
        ...baseMailbox,
        booking_link: bad,
      });
      assert.equal(res.status, 400, `Expected 400 for booking_link=${bad}, got ${res.status}: ${res.text}`);
    }

    // Researcher gets 403
    const member = await f.req('post', '/users', {
      name: 'Researcher One',
      username: 'researcher-t1',
      password: 'Researcher-password-2026',
      role: 'researcher',
    });
    assert.equal(member.status, 201, member.text);
    const assign = await f.req('put', `/users/${member.body.id}/projects`, {
      project_ids: [f.project.id],
    });
    assert.equal(assign.status, 200, assign.text);

    const rAgent = request.agent(f.instance.app);
    const login = await rAgent
      .post('/api/auth/login')
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .send({
        username: 'researcher-t1',
        password: 'Researcher-password-2026',
      });
    assert.equal(login.status, 200, login.text);
    const forbidden = await rAgent
      .put(`/api/projects/${f.project.id}/mailbox/email`)
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', login.body.csrf_token)
      .send({ ...baseMailbox, booking_link: 'https://cal.com/innovista/intro' });
    assert.equal(forbidden.status, 403, forbidden.text);
  } finally {
    f.dispose();
  }
});

test('mergeFields has 23 fields and mergeContext resolves rich evidence while gating stale qualifications', async () => {
  const f = await fixture();
  try {
    assert.equal(mergeFields.length, 23);
    for (const key of [
      'website',
      'why_qualified',
      'best_service',
      'site_health_issue',
      'signal_quote',
      'booking_link',
    ] as const) {
      assert.ok(mergeFields.includes(key), `Missing merge field ${key}`);
    }

    // Configure booking link
    const saved = await f.req('put', `/projects/${f.project.id}/mailbox/email`, {
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: 'sales@agency.example.com',
      password: 'fake-password',
      from_name: 'Agency Team',
      from_email: 'sales@agency.example.com',
      booking_link: 'https://cal.com/innovista/intro',
    });
    assert.equal(saved.status, 200, saved.text);

    // Create & qualify a lead
    const created = await f.req('post', `/projects/${f.project.id}/leads`, {
      name: 'Acme Industrial',
      website: 'https://acme-industrial.example',
      country: 'UAE',
      city: 'Dubai',
      industry: 'Industrial Valves',
      contact_name: 'Nadia Khan',
      contact_role: 'Head of Operations',
      contact_email: 'nadia@acme-industrial.example',
      contact_phone: '+971501234567',
    });
    assert.equal(created.status, 201, created.text);
    const leadId = created.body.id as number;
    const qual = await f.req('post', `/projects/${f.project.id}/leads/${leadId}/qualify`, {});
    assert.equal(qual.status, 200, qual.text);
    checkedCompany(f.instance.db,f.project.id,leadId);
    const marked = await f.req('post', `/projects/${f.project.id}/leads/decision`, {
      ids: [leadId],
      decision: 'QUALIFIED',
    });
    assert.equal(marked.status, 200, marked.text);

    // Attach an accepted signal with a quote directly
    f.instance.db
      .prepare(
        `INSERT INTO signals
          (project_id,source,url,title,posted_at,captured_at,text,company_name,company_website,matched_category,quote,status,lead_id,created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        f.project.id,
        'linkedin',
        'https://www.linkedin.com/jobs/view/123',
        'Hiring Digital Marketing Lead',
        '2026-12-01',
        '2026-12-02T09:00:00.000Z',
        'Acme Industrial is hiring a Digital Marketing Lead to modernize our website.',
        'Acme Industrial',
        'https://acme-industrial.example',
        'Web Redesign',
        'Looking to modernize our industrial website in Q1.',
        'ACCEPTED',
        leadId,
        'Admin User',
      );

    const lead = (await f.req('get', `/projects/${f.project.id}/leads/${leadId}`)).body as Lead;
    const ctx = mergeContext(f.instance.db, lead, 'Agency Team');
    assert.equal(ctx.website, 'https://acme-industrial.example');
    assert.match(ctx.why_qualified, /custom valves/i);
    assert.equal(ctx.best_service, 'Web Redesign');
    assert.equal(ctx.greeting, 'Hello Nadia');
    assert.equal(ctx.company_short, 'Acme Industrial');
    assert.ok(ctx.service_reason, 'Expected the reason for the best service');
    // Empty until a Manager saves the sender details; then the country picks the line.
    assert.equal(ctx.meeting_line, '');
    f.instance.db
      .prepare("INSERT INTO video_sender(project_id,facts_json,meeting_uae,meeting_other) VALUES(?,'[]','In person.','By video.')")
      .run(f.project.id);
    assert.equal(mergeContext(f.instance.db, lead, '').meeting_line, 'In person.');
    assert.equal(mergeContext(f.instance.db, { ...lead, country: 'Oman' }, '').meeting_line, 'By video.');
    assert.ok(ctx.site_health_issue.length > 0, 'Expected site_health_issue to be populated');
    assert.equal(ctx.signal_quote, 'Looking to modernize our industrial website in Q1.');
    assert.equal(ctx.booking_link, 'https://cal.com/innovista/intro');

    // Stale case 1: lead.qualified_revision !== lead.revision
    const staleLeadRev = { ...lead, revision: lead.revision + 1 };
    const ctxStaleRev = mergeContext(f.instance.db, staleLeadRev, 'Agency Team');
    assert.equal(ctxStaleRev.why_qualified, '');
    assert.equal(ctxStaleRev.best_service, '');
    assert.equal(ctxStaleRev.service_reason, '');
    assert.equal(ctxStaleRev.opportunity, '');
    assert.equal(ctxStaleRev.site_health_issue, '');
    assert.equal(ctxStaleRev.signal_quote, 'Looking to modernize our industrial website in Q1.');
    assert.equal(ctxStaleRev.booking_link, 'https://cal.com/innovista/intro');

    // Stale case 2: lead.training_version !== project.active_version
    const staleTrainVer = { ...lead, training_version: (lead.training_version || 1) + 99 };
    const ctxStaleVer = mergeContext(f.instance.db, staleTrainVer, 'Agency Team');
    assert.equal(ctxStaleVer.why_qualified, '');
    assert.equal(ctxStaleVer.best_service, '');
    assert.equal(ctxStaleVer.site_health_issue, '');

    // Stale case 3: project.trained_revision !== project.revision
    f.instance.db
      .prepare('UPDATE projects SET revision=revision+1 WHERE id=?')
      .run(f.project.id);
    const ctxStaleProject = mergeContext(f.instance.db, lead, 'Agency Team');
    assert.equal(ctxStaleProject.why_qualified, '');
    assert.equal(ctxStaleProject.best_service, '');
    assert.equal(ctxStaleProject.site_health_issue, '');
  } finally {
    f.dispose();
  }
});

test('draftFor incorporates rich evidence extras cleanly and falls back when absent', () => {
  const lead = {
    id: 1,
    project_id: 1,
    name: 'Acme Industrial',
    website: 'https://acme.example',
    country: 'UAE',
    city: 'Dubai',
    industry: 'Manufacturing',
    employee_count: '50',
    contact_name: 'Nadia Khan',
    contact_role: 'Operations',
    contact_email: 'nadia@acme.example',
    contact_phone: '',
    notes: '',
  } as Lead;

  const rich = draftFor(lead, 'Strong manufacturing fit.', '', {
    bestService: 'Web Redesign',
    siteHealthIssue: 'The home page was served over HTTP.',
    signalQuote: 'Modernizing our corporate website in Q1.',
    bookingLink: 'https://cal.com/innovista/intro',
  });
  assert.match(rich.body, /Hello Nadia/);
  assert.match(rich.body, /Strong manufacturing fit\./);
  assert.match(rich.body, /HTTP/);
  assert.match(rich.body, /Modernizing our corporate website in Q1\./);
  assert.match(rich.body, /https:\/\/cal\.com\/innovista\/intro/);

  const fallback = draftFor(lead, '', '');
  assert.match(fallback.body, /Hello Nadia/);
  assert.match(fallback.body, /Acme Industrial/);
  assert.doesNotMatch(fallback.body, /undefined/);
});

test('POST .../email/draft-ai and /improve pass non-PII verified evidence, sanitize HTML, and enforce project scope', async () => {
  const f = await fixture({
    onGenerate: (system, input) => {
      const payload = input as Record<string, unknown>;
      if ('angle' in payload) {
        return {
          subject: 'Quick note for {{company}}\r\nInjected',
          html: '<p>Hi {{contact_first_name}},</p><script>alert(1)</script><p>We noticed your site issue and can help with {{best_service}}.</p><p><a href="https://cal.com/innovista/intro">Book a call</a> <a href="javascript:alert(2)">Bad</a></p>',
          notes: 'Grounded in site health and booking link.',
        };
      }
      if ('html' in payload && /Improve/i.test(system)) {
        return {
          subject: 'Improved subject for {{company}}',
          html: '<p>Sharper message grounded in {{why_qualified}}.</p><iframe src="https://evil.test"></iframe>',
          notes: 'Sharpened with verified qualification context.',
        };
      }
      return undefined;
    },
  });
  try {
    const saved = await f.req('put', `/projects/${f.project.id}/mailbox/email`, {
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: 'sales@agency.example.com',
      password: 'fake-password',
      from_name: 'Agency Team',
      from_email: 'sales@agency.example.com',
      booking_link: 'https://cal.com/innovista/intro',
    });
    assert.equal(saved.status, 200, saved.text);

    const created = await f.req('post', `/projects/${f.project.id}/leads`, {
      name: 'Acme Industrial',
      website: 'https://acme-industrial.example',
      country: 'UAE',
      city: 'Dubai',
      industry: 'Industrial Valves',
      contact_name: 'Nadia Khan',
      contact_role: 'Head of Operations',
      contact_email: 'nadia-secret@acme-industrial.example',
      contact_phone: '+971509876543',
    });
    assert.equal(created.status, 201, created.text);
    const leadId = created.body.id as number;
    const qual = await f.req('post', `/projects/${f.project.id}/leads/${leadId}/qualify`, {});
    checkedCompany(f.instance.db,f.project.id,leadId);
    assert.equal(qual.status, 200, qual.text);
    const marked = await f.req('post', `/projects/${f.project.id}/leads/decision`, {
      ids: [leadId],
      decision: 'QUALIFIED',
    });
    assert.equal(marked.status, 200, marked.text);

    f.instance.db
      .prepare(
        `INSERT INTO signals
          (project_id,source,url,title,posted_at,captured_at,text,company_name,company_website,matched_category,quote,status,lead_id,created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        f.project.id,
        'linkedin',
        'https://www.linkedin.com/jobs/view/456',
        'Hiring Web Manager',
        '2026-12-03',
        '2026-12-04T09:00:00.000Z',
        'Acme Industrial is hiring a Web Manager.',
        'Acme Industrial',
        'https://acme-industrial.example',
        'Web Redesign',
        'Rebuilding our corporate website next quarter.',
        'ACCEPTED',
        leadId,
        'Admin User',
      );

    f.generateCalls.length = 0;

    const db = f.instance.db;
    const source = db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at)
      VALUES(?,?,'website','https://acme-industrial.example','Factory expansion','hash',?)`).run(f.project.id,leadId,new Date().toISOString());
    const dna = db.prepare(`INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at)
      VALUES(?,?,?,'[]','stub','stub','Test',?)`).run(f.project.id,leadId,JSON.stringify([Number(source.lastInsertRowid)]),new Date().toISOString());
    const reply = db.prepare(`INSERT INTO dna_sources(project_id,lead_id,kind,text,content_hash,fetched_at)
      VALUES(?,?,'reply','Private correspondence','reply-hash',?)`).run(f.project.id, leadId, new Date().toISOString());
    db.prepare(`INSERT INTO dna_answers(run_id,question_id,question_key,answer,found,evidence_json)
      VALUES(?,9,'service','Confidential reply detail',1,?)`).run(dna.lastInsertRowid, JSON.stringify([
        { source_id: Number(source.lastInsertRowid), quote: 'Factory expansion' },
        { source_id: Number(reply.lastInsertRowid), quote: 'Private correspondence' },
      ]));
    for (let i=0;i<8;i++) {
      db.prepare(`INSERT INTO dna_answers(run_id,question_id,question_key,answer,found,evidence_json)
        VALUES(?,?,?,?,1,?)`).run(dna.lastInsertRowid,i+1,i===7?'needs':'detail'+i,
        (i===7?'Factory expansion Nadia Khan hidden%40private.example +971509876543 ':'')+'detail '.repeat(80),
        JSON.stringify([{source_id:Number(source.lastInsertRowid),quote:'Factory expansion'}]));
    }

    // 1. Call POST .../email/draft-ai
    const drafted = await f.req('post', `/projects/${f.project.id}/leads/${leadId}/email/draft-ai`, {
      angle: 'weak_website',
      template_id: 'first-contact',
    });
    assert.equal(drafted.status, 200, drafted.text);
    assert.equal(drafted.body.subject, 'Quick note for {{company}} Injected');
    assert.doesNotMatch(drafted.body.html, /<script/i);
    assert.doesNotMatch(drafted.body.html, /javascript:/i);
    assert.match(drafted.body.html, /https:\/\/cal\.com\/innovista\/intro/);
    assert.equal(drafted.body.notes, 'Grounded in site health and booking link.');

    const draftCall = f.generateCalls[0];
    assert.ok(draftCall, 'Expected generate to be called for draft-ai');
    const draftJson = JSON.stringify(draftCall.input);
    const personal = draftCall.input as { profile: string; base_template: {purpose:string} };
    assert.equal(personal.base_template.purpose, 'first_email');
    assert.doesNotMatch(draftJson, /Confidential reply detail|Private correspondence/);
    assert.match(personal.profile, /Factory expansion/);
    assert.match(personal.profile, /Check:/);
    assert.match(personal.profile, /custom hydraulic valves/);
    assert.match(personal.profile, /Home page lacks mobile viewport/);
    assert.doesNotMatch(personal.profile, /Nadia|Khan|private|971509876543/);
    assert.ok(personal.profile.length <= 1500);
    assert.match(draftJson, /custom valves/i);
    assert.match(draftJson, /Web Redesign/);
    assert.match(draftJson, /HTTP|viewport|copyright/i);
    assert.match(draftJson, /Rebuilding our corporate website next quarter/);
    assert.match(draftJson, /https:\/\/cal\.com\/innovista\/intro/);
    assert.doesNotMatch(draftJson, /nadia-secret@acme-industrial\.example/);
    assert.doesNotMatch(draftJson, /\+971509876543/);

    // 2. Call POST .../email/improve
    f.generateCalls.length = 0;
    const improved = await f.req('post', `/projects/${f.project.id}/leads/${leadId}/email/improve`, {
      subject: 'Hello Acme',
      html: '<p>We build industrial websites and would like to chat.</p>',
    });
    assert.equal(improved.status, 200, improved.text);
    assert.doesNotMatch(improved.body.html, /<iframe/i);
    assert.match(improved.body.html, /Sharper message/);

    const improveCall = f.generateCalls[0];
    assert.ok(improveCall, 'Expected generate to be called for improve');
    const improveJson = JSON.stringify(improveCall.input);
    assert.match(improveJson, /custom valves/i);
    assert.match(improveJson, /Web Redesign/);
    assert.match(improveJson, /HTTP|viewport|copyright/i);
    assert.match(improveJson, /Rebuilding our corporate website next quarter/);
    assert.match(improveJson, /https:\/\/cal\.com\/innovista\/intro/);
    assert.doesNotMatch(improveJson, /nadia-secret@acme-industrial\.example/);
    assert.doesNotMatch(improveJson, /\+971509876543/);
    assert.match(improveJson, /Factory expansion/);

    const templates = '/projects/' + f.project.id + '/templates';
    const template = await f.req('post', templates, {
      name: 'Demo request', purpose: 'meeting', subject: 'Plant walkthrough',
      html: '<p>Could we show you our inspection workflow?</p>',
    });
    assert.equal(template.status, 201, template.text);
    const requestDraft = (revision: number) => f.req('post', '/projects/' + f.project.id + '/leads/' + leadId + '/email/draft-ai', {
      template_id: 'project:' + template.body.id, template_revision: revision, angle: 'intro',
    });
    assert.equal((await requestDraft(1)).status, 404);
    const approved = await f.req('post', templates + '/' + template.body.id + '/approve', {});
    assert.equal(approved.status, 200, approved.text);
    assert.equal((await requestDraft(2)).status, 404);
    assert.equal((await requestDraft(1)).status, 200);
    const chosen = f.generateCalls.at(-1)!.input as { angle: string; base_template: { purpose: string; html: string } };
    assert.equal(chosen.angle, 'meeting');
    assert.equal(chosen.base_template.purpose, 'meeting');
    assert.match(chosen.base_template.html, /inspection workflow/);

    db.prepare('UPDATE leads SET revision=revision+1 WHERE project_id=? AND id=?').run(f.project.id,leadId);
    f.generateCalls.length = 0;
    const stale = await f.req('post', '/projects/'+f.project.id+'/leads/'+leadId+'/email/draft-ai', {});
    assert.equal(stale.status,200,stale.text);
    const context = f.generateCalls[0].input as { profile:string; why_qualified:string; service_fit:unknown[] };
    assert.match(context.profile,/Factory expansion/);
    assert.doesNotMatch(context.profile,/Check:/);
    assert.equal(context.why_qualified,'');
    assert.deepEqual(context.service_fit,[]);

    // 3. Unassigned researcher receives 404 on draft-ai and improve
    const outsider = await f.req('post', '/users', {
      name: 'Unassigned Researcher',
      username: 'outsider-t1',
      password: 'Outsider-password-2026',
      role: 'researcher',
    });
    assert.equal(outsider.status, 201, outsider.text);
    const oAgent = request.agent(f.instance.app);
    const login = await oAgent
      .post('/api/auth/login')
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'outsider-t1', password: 'Outsider-password-2026' });
    assert.equal(login.status, 200, login.text);
    const oDraft = await oAgent
      .post(`/api/projects/${f.project.id}/leads/${leadId}/email/draft-ai`)
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', login.body.csrf_token)
      .send({ angle: 'intro' });
    assert.equal(oDraft.status, 404, oDraft.text);
  } finally {
    f.dispose();
  }
});

test('AI drafts get the team proof and the outreach structure, and warn when nothing specific is known', async () => {
  const f = await fixture({
    onGenerate: (_system, input) =>
      'angle' in (input as Record<string, unknown>)
        ? { subject: 'Your booking page', html: '<p>Hi there,</p>', notes: 'Used site health.' }
        : undefined,
  });
  try {
    const proof = 'Dubai dental clinic: rebuilt booking page, online bookings up 40% in 8 weeks.';
    const saved = await f.req('put', `/projects/${f.project.id}/mailbox/email`, {
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: 'sales@agency.example.com',
      password: 'fake-password',
      from_name: 'Agency Team',
      from_email: 'sales@agency.example.com',
      outreach_proof: proof,
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.body.outreach_proof, proof);
    const fetched = await f.req('get', `/projects/${f.project.id}/mailbox/email`);
    assert.equal(fetched.body.outreach_proof, proof);

    const make = async (name: string) => {
      const created = await f.req('post', `/projects/${f.project.id}/leads`, {
        name,
        website: 'https://' + name.toLowerCase().replace(/\W+/g, '-') + '.example',
        country: 'UAE',
      });
      assert.equal(created.status, 201, created.text);
      return created.body.id as number;
    };

    // A qualified lead has verified, company-specific evidence: no warning.
    const known = await make('Acme Industrial');
    const qual = await f.req('post', `/projects/${f.project.id}/leads/${known}/qualify`, {});
    assert.equal(qual.status, 200, qual.text);
    checkedCompany(f.instance.db,f.project.id,known);
    const markedKnown = await f.req('post', `/projects/${f.project.id}/leads/decision`, {
      ids: [known],
      decision: 'QUALIFIED',
    });
    assert.equal(markedKnown.status, 200, markedKnown.text);
    f.generateCalls.length = 0;
    const good = await f.req('post', `/projects/${f.project.id}/leads/${known}/email/draft-ai`, {
      angle: 'intro',
    });
    assert.equal(good.status, 200, good.text);
    assert.equal(good.body.warning, '');
    const call = f.generateCalls[0]!;
    const input = call.input as Record<string, unknown>;
    assert.equal(input.sender_proof, proof);
    assert.equal(input.specific_evidence, true);
    assert.match(call.system, /sender_proof/);
    assert.match(call.system, /specific observation/);
    assert.doesNotMatch(call.system, /under 140 words/);

    // A lead with nothing researched gets an honest warning to research first.
    const unknown = await make('Blank Trading');
    f.instance.db
      .prepare(
        "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','QUALIFIED',1,'Admin User',?,'person','')",
      )
      .run(f.project.id, unknown, new Date().toISOString());
    f.generateCalls.length = 0;
    const thin = await f.req('post', `/projects/${f.project.id}/leads/${unknown}/email/draft-ai`, {
      angle: 'intro',
    });
    assert.equal(thin.status, 200, thin.text);
    assert.match(thin.body.warning, /Run research/);
    assert.equal((f.generateCalls[0]!.input as Record<string, unknown>).specific_evidence, false);

    const batch = await f.req('post', `/projects/${f.project.id}/email/draft-ai/batch`, {
      lead_ids: [known, unknown],
    });
    assert.equal(batch.status, 200, batch.text);
    const byId = new Map(
      (batch.body.drafts as Array<{ lead_id: number; warning?: string }>).map((d) => [d.lead_id, d]),
    );
    assert.equal(byId.get(known)?.warning, undefined);
    assert.match(byId.get(unknown)?.warning || '', /Run research/);
  } finally {
    f.dispose();
  }
});
