import { confirmAddress, approveSteps } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Send } from '../server/email';
import type { Enrollment, Funnel } from '../shared/funnels';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import type { ConversionAnalytics } from '../shared/analytics';

delete process.env.INNOVISTA_SETUP_TOKEN;

async function setupAbFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track4-ab-'));
  const sentMessages: Parameters<Send>[1][] = [];
  const instance = createApp({
    dataDir: dir,
    origin: 'https://research.example.com',
    sendMail: async (_config, message) => {
      message.beforeSend?.();
      sentMessages.push(message);
    },
    fetchWebsite: async (url) => ({
      url,
      content:
        'Precision industrial pump manufacturer with internal engineering. Contact: contact@pumps.example.',
      truncated: false,
    }),
    generate: async (_config, _system, input) => {
      const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
      if (!snapshot) return {};
      return {
        decision: 'QUALIFIED',
        score: 95,
        confidence: 95,
        summary: 'Manufactures industrial pumps.',
        criteria: snapshot.rubric.criteria.map((criterion) => ({
          criterion,
          outcome: 'MATCH',
          evidence: 'Confirmed on official website.',
          source_ids: ['E2'],
        })),
        exclusions: snapshot.rubric.exclusions.map((criterion) => ({
          criterion,
          outcome: 'NO_MATCH',
          evidence: 'Not a competitor.',
          source_ids: ['E2'],
        })),
        gaps: [],
        next_steps: ['Email engineering team.'],
      };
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
      agent,
      setCsrf: (token: string) => {
        csrf = token;
      },
    };
  };

  const admin = makeAgent();
  const setup = await admin.req('post', '/auth/setup', {
    name: 'AB Admin',
    username: 'ab-admin',
    password: 'Disposable-ab-password-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  admin.setCsrf(setup.body.csrf_token);

  const projectRes = await admin.req('post', '/projects', {
    name: 'AB Test Project',
    website: 'https://example.org',
  });
  assert.equal(projectRes.status, 201, projectRes.text);
  const project = projectRes.body as Project;

  const src = await admin.req('post', `/projects/${project.id}/sources`, {
    revision: project.revision,
    title: 'Guide',
    content: 'Target industrial pump manufacturers with engineering teams. Exclude bearing competitors.',
  });
  assert.equal(src.status, 201, src.text);

  const afterNote = (await admin.req('get', `/projects/${project.id}`)).body.project as Project;
  const web = await admin.req('post', `/projects/${project.id}/sources/website`, {
    revision: afterNote.revision,
    url: 'https://example.org',
  });
  assert.equal(web.status, 201, web.text);

  const current = (await admin.req('get', `/projects/${project.id}`)).body.project as Project;
  const rubric = await admin.req('put', `/projects/${project.id}/training/rubric`, {
    revision: current.revision,
    rubric: {
      summary: 'Target pump makers.',
      criteria: ['Manufactures industrial pumps'],
      exclusions: ['Bearing competitor'],
      questions: [],
    },
  });
  assert.equal(rubric.status, 200, rubric.text);

  const pub = await admin.req('post', `/projects/${project.id}/training/publish`, {
    revision: rubric.body.revision,
  });
  assert.equal(pub.status, 200, pub.text);

  const aiRes = await admin.req('put', '/settings/llm', {
    provider: 'openai_compatible',
    preset: 'openai',
    model: 'gpt-4o-mini',
    api_key: 'sk-disposable-ab-test-key',
  });
  assert.equal(aiRes.status, 200, aiRes.text);

  const mailRes = await admin.req('put', `/projects/${project.id}/mailbox/email`, {
    host: '8.8.8.8',
    port: 587,
    secure: false,
    username: 'sender@example.com',
    password: 'smtp-password-1234',
    from_name: 'AB Team',
    from_email: 'sender@example.com',
    reply_to: 'sender@example.com',
    copy_to: 'copy@example.com',
    signature: 'Best regards',
  });
  assert.equal(mailRes.status, 200, mailRes.text);

  async function addQualifiedLead(name: string, email: string, extra: Record<string, unknown> = {}) {
    const created = await admin.req('post', `/projects/${project.id}/leads`, {
      name,
      website: `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example`,
      country: 'Germany',
      contact_email: email,
      ...extra,
    });
    assert.equal(created.status, 201, created.text);
    const lead = created.body as Lead;
    confirmAddress(instance.db, project.id, lead.id);
    const q = await admin.req('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {});
    assert.equal(q.status, 200, q.text);
    const marked = await admin.req('post', `/projects/${project.id}/leads/decision`, {
      ids: [lead.id],
      decision: 'QUALIFIED',
    });
    assert.equal(marked.status, 200, marked.text);
    return (await admin.req('get', `/projects/${project.id}/leads/${lead.id}`)).body as Lead;
  }

  return {
    instance,
    admin,
    makeAgent,
    project,
    host,
    sentMessages,
    addQualifiedLead,
    cleanup: () => {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('Track 4 A/B funnels: validation, HTML sanitization, admin-only, merge-field checks on Variant B, deterministic 50/50 split, delivery, and per-variant metrics', async () => {
  const fx = await setupAbFixture();
  try {
    const { instance, admin, makeAgent, project, host, sentMessages, addQualifiedLead } = fx;
    const base = `/projects/${project.id}/funnels`;

    // 1. Researcher gets 403 when trying to create an A/B funnel
    const createRes = await admin.req('post', '/users', {
      name: 'Assigned Researcher',
      username: 'ab-researcher',
      password: 'Disposable-researcher-2026',
      role: 'researcher',
    });
    assert.equal(createRes.status, 201, createRes.text);
    await admin.req('put', `/users/${createRes.body.id}/projects`, { project_ids: [project.id] });

    const researcher = makeAgent();
    const login = await researcher.req('post', '/auth/login', {
      username: 'ab-researcher',
      password: 'Disposable-researcher-2026',
      portal: 'guest',
    });
    assert.equal(login.status, 200, login.text);
    researcher.setCsrf(login.body.csrf_token);

    const forbidden = await researcher.req('post', base, {
      name: 'Researcher AB Attempt',
      steps: [
        {
          delay_days: 0,
          subject: 'Variant A {{company}}',
          body: 'Hello {{company}}, let us discuss our precision bearings.',
          subject_b: 'Variant B {{company}}',
          body_b: 'Quick note for {{company}} regarding ceramic bearings.',
        },
      ],
    });
    assert.equal(forbidden.status, 403, forbidden.text);

    // 2. Reject CR/LF in subject_b
    const crlfReject = await admin.req('post', base, {
      name: 'Bad Subject B',
      steps: [
        {
          delay_days: 0,
          subject: 'Safe Subject A',
          body: 'Hello {{company}}, let us discuss precision bearings.',
          subject_b: 'Injected\r\nBcc: evil@example.com',
          body_b: 'Hello {{company}}, testing header injection.',
        },
      ],
    });
    assert.equal(crlfReject.status, 400, crlfReject.text);

    // 3. Create A/B funnel with unsafe HTML in html_b -> sanitized via sanitizeEmailHtml
    const createdFunnelRes = await admin.req('post', base, {
      name: 'Pump Outreach AB Test',
      audience: 'Pump manufacturers',
      skip_weekends: false,
      steps: [
        {
          delay_days: 0,
          subject: 'Variant A for {{company}}',
          html: '<p>Hello {{company}}, this is Variant A message content.</p>',
          subject_b: 'Variant B for {{company}}',
          html_b:
            '<p>Hi {{company}}, this is Variant B message content.</p><script>alert("xss")</script><a href="javascript:alert(1)">bad</a>',
        },
        {
          delay_days: 2,
          subject: 'Follow-up for {{company}}',
          body: 'Following up with {{company}} on our first note. Happy to share specs.',
          // No Variant B on step 2 -> should cleanly fall back to Variant A
        },
      ],
    });
    assert.equal(createdFunnelRes.status, 201, createdFunnelRes.text);
    const funnel = createdFunnelRes.body as Funnel;
    assert.equal(funnel.steps[0].subject_b, 'Variant B for {{company}}');
    assert.ok(funnel.steps[0].html_b?.includes('Variant B message content'));
    assert.equal(funnel.steps[0].html_b?.includes('<script'), false);
    assert.equal(funnel.steps[0].html_b?.includes('javascript:'), false);

    // 4. Create an A/B funnel whose Variant B uses {{contact_role}} (missing on a lead) -> must refuse enrollment!
    const mergeCheckFunnelRes = await admin.req('post', base, {
      name: 'Merge Check AB Funnel',
      skip_weekends: false,
      steps: [
        {
          delay_days: 0,
          subject: 'Hello {{company}}',
          body: 'Hello {{company}}, this Variant A does not need contact_role.',
          subject_b: 'For the {{contact_role}} at {{company}}',
          body_b: 'As {{contact_role}}, Variant B requires contact_role to be filled.',
        },
      ],
    });
    assert.equal(mergeCheckFunnelRes.status, 201, mergeCheckFunnelRes.text);
    const mergeFunnel = mergeCheckFunnelRes.body as Funnel;

    const leadNoRole = await addQualifiedLead('NoName Pumps GmbH', 'info@noname.example');
    const refusedEnroll = await admin.req('post', `${base}/${mergeFunnel.id}/enrollments`, {
      lead_ids: [leadNoRole.id],
    });
    assert.equal(refusedEnroll.status, 409, refusedEnroll.text);
    assert.match(refusedEnroll.body.error, /contact_role/i);

    // 5. Activate the main A/B funnel
    const actRes = await admin.req('patch', `${base}/${funnel.id}`, {
      revision: funnel.revision,
      status: 'ACTIVE',
    });
    assert.equal(actRes.status, 200, actRes.text);

    // 6. Create 4 qualified leads and enroll them -> deterministic A, B, A, B
    const l1 = await addQualifiedLead('Alpha One GmbH', 'one@alpha1.example');
    const l2 = await addQualifiedLead('Beta Two GmbH', 'two@beta2.example');
    const l3 = await addQualifiedLead('Gamma Three GmbH', 'three@gamma3.example');
    const l4 = await addQualifiedLead('Delta Four GmbH', 'four@delta4.example');

    const enrollRes = await admin.req('post', `${base}/${funnel.id}/enrollments`, {
      lead_ids: [l1.id, l2.id, l3.id, l4.id],
    });
    assert.equal(enrollRes.status, 201, enrollRes.text);
    assert.equal(enrollRes.body.enrolled, 4);

    const enrollmentsRes = await admin.req('get', `${base}/${funnel.id}/enrollments`);
    assert.equal(enrollmentsRes.status, 200, enrollmentsRes.text);
    const enrollments = (enrollmentsRes.body.enrollments as Enrollment[]).sort((a, b) => a.id - b.id);
    assert.equal(enrollments.length, 4);
    assert.deepEqual(
      enrollments.map((e) => e.variant),
      ['A', 'B', 'A', 'B'],
    );

    await approveSteps(instance.db, admin.req);
    // 7. Deliver step 0 for all 4 leads (advancing clock by > 1 min between ticks)
    let t = Date.now() + 5 * 60_000;
    for (let i = 0; i < 4; i++) {
      await instance.funnels.tick(t);
      t += 2 * 60_000;
    }
    assert.equal(sentMessages.length, 4);

    const byTo = new Map(sentMessages.map((m) => [m.to, m]));
    assert.equal(byTo.get('one@alpha1.example')?.subject, 'Variant A for Alpha One GmbH');
    assert.ok(byTo.get('one@alpha1.example')?.html?.includes('Variant A message content'));
    assert.equal(byTo.get('two@beta2.example')?.subject, 'Variant B for Beta Two GmbH');
    assert.ok(byTo.get('two@beta2.example')?.html?.includes('Variant B message content'));
    assert.equal(byTo.get('three@gamma3.example')?.subject, 'Variant A for Gamma Three GmbH');
    assert.equal(byTo.get('four@delta4.example')?.subject, 'Variant B for Delta Four GmbH');

    // 8. Step 0 (first email) carries no open pixel; deliver step 1 follow-ups so open tracking applies.
    assert.equal(byTo.get('one@alpha1.example')!.html!.match(/\/e\/o\//), null);
    await approveSteps(instance.db, admin.req);
    const afterStep0 = (await admin.req('get', `${base}/${funnel.id}/enrollments`)).body
      .enrollments as Enrollment[];
    let tFollow = Math.max(...afterStep0.map((e) => e.next_send_at)) + 2 * 60_000;
    for (let i = 0; i < 4; i++) {
      await instance.funnels.tick(tFollow);
      tFollow += 2 * 60_000;
    }
    assert.equal(sentMessages.length, 8);
    const followByTo = new Map(sentMessages.slice(4).map((m) => [m.to, m]));

    // Simulate opens & replies:
    // Variant A (l1, l3): 1 open (l1), 0 replies -> open_rate 0.5, reply_rate 0
    // Variant B (l2, l4): 2 opens (l2, l4), 1 reply (l2) -> open_rate 1.0, reply_rate 0.5
    const l1Open = followByTo.get('one@alpha1.example')!.html!.match(/\/e\/o\/([a-f0-9]+)\.gif/);
    const l2Open = followByTo.get('two@beta2.example')!.html!.match(/\/e\/o\/([a-f0-9]+)\.gif/);
    const l4Open = followByTo.get('four@delta4.example')!.html!.match(/\/e\/o\/([a-f0-9]+)\.gif/);
    assert.ok(l1Open && l2Open && l4Open, 'Expected open pixel URLs in follow-up HTML');

    for (const token of [l1Open[1], l2Open[1], l4Open[1]]) {
      const gif = await request(instance.app).get(`/e/o/${token}.gif`).set('Host', host);
      assert.equal(gif.status, 200);
    }

    const replyRes = await admin.req('post', `/projects/${project.id}/leads/${l2.id}/outreach-events`, {
      outcome: 'REPLIED',
      notes: 'Lead replied asking for a technical call.',
    });
    assert.equal(replyRes.status, 201, replyRes.text);

    // 9. Verify FunnelCounts.variants on GET /funnels AND top_funnels on GET /analytics/conversion
    const listRes = await admin.req('get', base);
    assert.equal(listRes.status, 200, listRes.text);
    const listed = (listRes.body.funnels as Funnel[]).find((f) => f.id === funnel.id);
    assert.ok(listed?.counts?.variants, 'Expected per-variant counts on A/B funnel');
    assert.deepEqual(listed.counts.variants.A, {
      enrolled: 2,
      sent: 2,
      opened: 1,
      replied: 0,
      open_rate: 0.5,
      reply_rate: 0,
    });
    assert.deepEqual(listed.counts.variants.B, {
      enrolled: 2,
      sent: 2,
      opened: 2,
      replied: 1,
      open_rate: 1,
      reply_rate: 0.5,
    });

    const analyticsRes = await admin.req('get', `/projects/${project.id}/analytics/conversion`);
    assert.equal(analyticsRes.status, 200, analyticsRes.text);
    const analytics = analyticsRes.body as ConversionAnalytics;
    const topAb = analytics.top_funnels.find((f) => f.id === funnel.id);
    assert.ok(topAb?.variants, 'Expected top_funnels to carry A/B variants');
    assert.equal(topAb.variants.B.reply_rate, 0.5);
  } finally {
    fx.cleanup();
  }
});
