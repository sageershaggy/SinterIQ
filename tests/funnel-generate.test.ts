import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Funnel, GeneratedFunnelDraft } from '../shared/funnels';
import type { Project } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

async function setupFixture(
  onGenerate: (input: Record<string, unknown>) => unknown,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-funnel-gen-'));
  let lastInput: Record<string, unknown> | null = null;
  const instance = createApp({
    dataDir: dir,
    origin: 'https://research.example.com',
    fetchWebsite: async (url) => ({
      url,
      content: 'Innovista Digital Solutions UAE. Web Design, SEO, AI Workflow Automation.',
      truncated: false,
    }),
    generate: async (_config, _system, input) => {
      assert.equal(_config.model, 'writer');
      lastInput = input as Record<string, unknown>;
      return onGenerate(lastInput);
    },
  });

  const host = 'research.example.com';
  const makeAgent = () => {
    const agent = request.agent(instance.app);
    let csrf = '';
    const req = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const call = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? call : call.send(body);
    };
    return {
      req,
      setCsrf: (token: string) => {
        csrf = token;
      },
    };
  };

  const admin = makeAgent();
  const setup = await admin.req('post', '/auth/setup', {
    name: 'Admin User',
    username: 'gen-admin',
    password: 'Disposable-gen-password-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  admin.setCsrf(setup.body.csrf_token);
  await admin.req('put', '/settings/ai-tasks', {
    revision: 1,
    tasks: { screening: 'quick', qualification: 'judge', writing: 'writer', dna: 'reader', assistant: 'dialogue' },
  }).expect(200);

  const projRes = await admin.req('post', '/projects', {
    name: 'Innovista UAE',
    website: 'https://innovista.example',
    description: 'UAE digital solutions and AI workflow agency.',
  });
  assert.equal(projRes.status, 201, projRes.text);
  const project = projRes.body as Project;

  const srcRes = await admin.req('post', `/projects/${project.id}/sources`, {
    revision: project.revision,
    title: 'Services Guide',
    content: 'We deliver Web Design & Development and AI Workflow Automation for UAE SMBs.',
  });
  assert.equal(srcRes.status, 201, srcRes.text);

  const afterNote = (await admin.req('get', `/projects/${project.id}`)).body.project as Project;
  const webRes = await admin.req('post', `/projects/${project.id}/sources/website`, {
    revision: afterNote.revision,
    url: 'https://innovista.example',
  });
  assert.equal(webRes.status, 201, webRes.text);

  const cur = (await admin.req('get', `/projects/${project.id}`)).body.project as Project;
  const rubRes = await admin.req('put', `/projects/${project.id}/training/rubric`, {
    revision: cur.revision,
    rubric: {
      summary: 'UAE commercial SMBs needing web redesign or AI workflow automation.',
      criteria: ['Active UAE business', 'Observable web or workflow gap'],
      exclusions: ['Direct web/marketing agency competitor'],
      categories: [
        {
          name: 'Web Design & Development',
          description: 'Modern responsive redesigns and local SEO.',
        },
        {
          name: 'AI Workflow Automation',
          description: 'Automating inquiry triage, CRM syncing, and document handling.',
        },
      ],
      questions: [],
    },
  });
  assert.equal(rubRes.status, 200, rubRes.text);

  const pubRes = await admin.req('post', `/projects/${project.id}/training/publish`, {
    revision: rubRes.body.revision,
    notes: 'Published v1',
  });
  assert.equal(pubRes.status, 200, pubRes.text);

  return {
    dir,
    instance,
    admin,
    makeAgent,
    project,
    getLastInput: () => lastInput,
    cleanup: () => {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('admin generates a 3-step A/B funnel from published training without auto-saving, and the draft saves cleanly', async () => {
  const fx = await setupFixture(() => ({
    name: 'UAE Web Refresh Pilot',
    audience: 'UAE Real Estate & Construction SMBs',
    notes: 'Opens with verified site-health evidence and A/B tests a question vs observation hook.',
    steps: [
      {
        delay_days: 0,
        send_time: '09:30',
        subject: 'Quick note on {{company}}',
        html: '<p>Hi {{contact_first_name}},</p><p>Noticed {{site_health_issue}} on {{website}}.</p><p>Best,<br>{{sender_name}}</p>',
        subject_b: '{{company}} website observation',
        html_b:
          '<p>Hi {{contact_first_name}},</p><p>Reviewed {{website}} in {{city}} and spotted {{site_health_issue}}.</p><p>Best,<br>{{sender_name}}</p>',
      },
      {
        delay_days: 3,
        send_time: '10:15',
        subject: 'Following up on {{website}}',
        html: '<p>Hi {{contact_first_name}},</p><p>Happy to share a short 2-min walkthrough for {{company}}.</p><p>{{sender_name}}</p>',
      },
      {
        delay_days: 7,
        send_time: '11:00',
        subject: 'Closing the loop for {{company}}',
        html: '<p>Hi {{contact_first_name}},</p><p>Leaving this here in case {{best_service}} comes up later.</p><p>{{sender_name}}</p>',
      },
    ],
  }));

  try {
    const genRes = await fx.admin.req('post', `/projects/${fx.project.id}/funnels/generate`, {
      service_focus: 'Web Design & Development',
      audience: 'UAE Real Estate & Construction SMBs',
      angle: 'web_refresh',
      step_count: 3,
      include_ab_test: true,
      greeting_style: 'named',
      fit_band: 'EMAIL',
    });
    assert.equal(genRes.status, 200, genRes.text);
    const draft = genRes.body as GeneratedFunnelDraft;
    assert.equal(draft.name, 'UAE Web Refresh Pilot');
    assert.equal(draft.fit_band, 'EMAIL');
    assert.equal(draft.steps.length, 3);
    assert.equal(draft.steps[0].delay_days, 0);
    assert.equal(draft.steps[0].subject_b, '{{company}} website observation');
    assert.ok(draft.steps[0].html_b?.includes('{{site_health_issue}}'));
    assert.equal(draft.steps[1].delay_days, 3);
    assert.equal(draft.steps[2].delay_days, 7);

    // Verify context sent to AI included published services and site_health_issue, but NOT booking_link
    const sent = fx.getLastInput() as {
      project: { services: Array<{ name: string }> };
      allowed_merge_fields: string[];
    };
    assert.deepEqual(
      sent.project.services.map((s) => s.name),
      ['Web Design & Development', 'AI Workflow Automation'],
    );
    assert.ok(sent.allowed_merge_fields.includes('site_health_issue'));
    assert.ok(sent.allowed_merge_fields.includes('contact_first_name'));
    assert.ok(!sent.allowed_merge_fields.includes('booking_link'));

    // Generating must NOT persist a funnel automatically
    const listBefore = await fx.admin.req('get', `/projects/${fx.project.id}/funnels`);
    assert.equal(listBefore.status, 200);
    assert.equal(listBefore.body.funnels.length, 0);

    // Saving the returned draft via POST /funnels must succeed as a DRAFT
    const saveRes = await fx.admin.req('post', `/projects/${fx.project.id}/funnels`, {
      name: draft.name,
      audience: draft.audience,
      fit_band: draft.fit_band,
      stop_on_reply: true,
      skip_weekends: true,
      track_opens: true,
      steps: draft.steps,
    });
    assert.equal(saveRes.status, 201, saveRes.text);
    const saved = saveRes.body as Funnel;
    assert.equal(saved.status, 'DRAFT');
    assert.equal(saved.steps.length, 3);
    assert.equal(saved.steps[0].subject_b, '{{company}} website observation');
  } finally {
    fx.cleanup();
  }
});

test('access control enforces 403 for assigned researcher and 404 for unassigned project', async () => {
  const fx = await setupFixture(() => ({
    name: 'Test',
    audience: '',
    notes: '',
    steps: [{ subject: 'Hello {{company}}', html: '<p>Hello {{company}} team, short intro.</p>' }],
  }));

  try {
    // Create two researchers: one assigned, one unassigned
    const r1Create = await fx.admin.req('post', '/users', {
      name: 'Assigned Res',
      username: 'res-assigned',
      password: 'Disposable-res-password-1',
      role: 'researcher',
    });
    assert.equal(r1Create.status, 201, r1Create.text);
    const r2Create = await fx.admin.req('post', '/users', {
      name: 'Unassigned Res',
      username: 'res-unassigned',
      password: 'Disposable-res-password-2',
      role: 'researcher',
    });
    assert.equal(r2Create.status, 201, r2Create.text);

    const assign = await fx.admin.req('put', `/users/${r1Create.body.id}/projects`, {
      project_ids: [fx.project.id],
    });
    assert.equal(assign.status, 200, assign.text);

    const res1 = fx.makeAgent();
    const login1 = await res1.req('post', '/auth/login', {
      username: 'res-assigned',
      password: 'Disposable-res-password-1',
      portal: 'guest',
    });
    assert.equal(login1.status, 200, login1.text);
    res1.setCsrf(login1.body.csrf_token);

    const res2 = fx.makeAgent();
    const login2 = await res2.req('post', '/auth/login', {
      username: 'res-unassigned',
      password: 'Disposable-res-password-2',
      portal: 'guest',
    });
    assert.equal(login2.status, 200, login2.text);
    res2.setCsrf(login2.body.csrf_token);

    // Assigned researcher gets 403 (admin-only)
    const forb = await res1.req('post', `/projects/${fx.project.id}/funnels/generate`, {});
    assert.equal(forb.status, 403, forb.text);

    // Unassigned researcher gets 404 (membership cannot be probed)
    const nf = await res2.req('post', `/projects/${fx.project.id}/funnels/generate`, {});
    assert.equal(nf.status, 404, nf.text);
  } finally {
    fx.cleanup();
  }
});

test('sanitizes unsafe HTML and rejects unsupported or disallowed merge fields', async () => {
  // Case 1: Unsafe HTML is stripped while valid content remains
  const fx1 = await setupFixture(() => ({
    name: 'Team Outreach',
    audience: 'UAE SMBs',
    notes: 'Uses team greeting.',
    steps: [
      {
        delay_days: 0,
        send_time: '09:30',
        subject: 'Hello {{company}}',
        html: '<p>Hello {{company}} team,<script>alert(1)</script> <a href="javascript:alert(2)">bad</a> we can help with {{best_service}}.</p>',
      },
    ],
  }));
  try {
    const res = await fx1.admin.req('post', `/projects/${fx1.project.id}/funnels/generate`, {
      step_count: 1,
      include_ab_test: false,
      greeting_style: 'team',
    });
    assert.equal(res.status, 200, res.text);
    const html = res.body.steps[0].html as string;
    assert.ok(!html.includes('<script'));
    assert.ok(!html.includes('javascript:'));
    assert.ok(html.includes('{{company}}'));
    const sent = fx1.getLastInput() as { allowed_merge_fields: string[] };
    assert.ok(!sent.allowed_merge_fields.includes('contact_first_name'));
  } finally {
    fx1.cleanup();
  }

  // Case 2: Disallowed or invented merge token is rejected with 502
  const fx2 = await setupFixture(() => ({
    name: 'Broken Token Funnel',
    audience: 'UAE SMBs',
    notes: '',
    steps: [
      {
        delay_days: 0,
        subject: 'Hi {{contact_first_name}} at {{company}}',
        html: '<p>Hi {{contact_first_name}}, checking {{invented_metric}}.</p>',
      },
    ],
  }));
  try {
    const res = await fx2.admin.req('post', `/projects/${fx2.project.id}/funnels/generate`, {
      step_count: 1,
      include_ab_test: false,
      greeting_style: 'team',
    });
    assert.equal(res.status, 502, res.text);
    assert.match(res.body.error, /unsupported merge field/i);
  } finally {
    fx2.cleanup();
  }
});
