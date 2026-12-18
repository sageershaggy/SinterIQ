import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { ConversionAnalytics } from '../shared/analytics';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

async function setupFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track4-analytics-'));
  let scoreNext = 90;
  let serviceFitNext: Array<{ category: string; fit: 'GOOD' | 'POSSIBLE' | 'NONE'; reason: string; source_ids: string[] }> = [];
  const instance = createApp({
    dataDir: dir,
    origin: 'https://research.example.com',
    sendMail: async (_config, message) => {
      message.beforeSend?.();
    },
    fetchWebsite: async (url) => ({
      url,
      content:
        'Industrial pumps and ceramics engineering with CNC machining and custom automation systems. Contact: sales@acme.example.',
      truncated: false,
    }),
    generate: async (_config, _system, input) => {
      const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
      if (!snapshot) return {};
      const criteria = snapshot.rubric.criteria;
      const needed = scoreNext >= 80 ? criteria.length : Math.floor((scoreNext / 100) * criteria.length);
      return {
        decision: scoreNext >= 50 ? 'QUALIFIED' : 'DISQUALIFIED',
        score: scoreNext,
        confidence: 92,
        summary: 'Matches industrial target profile.',
        criteria: criteria.map((criterion, i) => ({
          criterion,
          outcome: i < needed ? 'MATCH' : 'NO_MATCH',
          evidence: 'Confirmed on official company website.',
          source_ids: ['E2'],
        })),
        exclusions: snapshot.rubric.exclusions.map((criterion) => ({
          criterion,
          outcome: 'NO_MATCH',
          evidence: 'Not a competitor.',
          source_ids: ['E2'],
        })),
        service_fit: serviceFitNext,
        gaps: [],
        next_steps: ['Reach out to engineering.'],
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
      setCsrf: (token: string) => {
        csrf = token;
      },
    };
  };

  const admin = makeAgent();
  const setup = await admin.req('post', '/auth/setup', {
    name: 'Analytics Admin',
    username: 'analytics-admin',
    password: 'Disposable-track4-password-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  admin.setCsrf(setup.body.csrf_token);
  const adminAccountId = setup.body.user.id as number;

  const projectRes = await admin.req('post', '/projects', {
    name: 'Track 4 Project',
    website: 'https://example.org',
  });
  assert.equal(projectRes.status, 201, projectRes.text);
  const project = projectRes.body as Project;

  // Add source, rubric with service categories, and publish training
  const sourceRes = await admin.req('post', `/projects/${project.id}/sources`, {
    revision: project.revision,
    title: 'Qualification guide',
    content: 'We sell Ceramic Bearings and Industrial Automation to pump manufacturers.',
  });
  assert.equal(sourceRes.status, 201, sourceRes.text);

  const afterNote = (await admin.req('get', `/projects/${project.id}`)).body.project as Project;
  const webRes = await admin.req('post', `/projects/${project.id}/sources/website`, {
    revision: afterNote.revision,
    url: 'https://example.org',
  });
  assert.equal(webRes.status, 201, webRes.text);

  const projRefresh = (await admin.req('get', `/projects/${project.id}`)).body.project as Project;
  const rubricRes = await admin.req('put', `/projects/${project.id}/training/rubric`, {
    revision: projRefresh.revision,
    rubric: {
      summary: 'Target pump manufacturers.',
      criteria: ['Manufactures industrial pumps', 'Has internal engineering team'],
      exclusions: ['Bearing competitor'],
      questions: [],
      categories: [
        { name: 'Ceramic Bearings', description: 'High-speed ceramic bearings' },
        { name: 'Custom Automation', description: 'Industrial automation systems' },
      ],
    },
  });
  assert.equal(rubricRes.status, 200, rubricRes.text);

  const pubRes = await admin.req('post', `/projects/${project.id}/training/publish`, {
    revision: rubricRes.body.revision,
  });
  assert.equal(pubRes.status, 200, pubRes.text);

  // Configure AI + project mailbox so qualification and emails work
  const aiRes = await admin.req('put', '/settings/llm', {
    provider: 'openai_compatible',
    preset: 'openai',
    model: 'gpt-4o-mini',
    api_key: 'sk-disposable-track4-test-key',
  });
  assert.equal(aiRes.status, 200, aiRes.text);

  const mailRes = await admin.req('put', `/projects/${project.id}/mailbox/email`, {
    host: '8.8.8.8',
    port: 587,
    secure: false,
    username: 'sender@example.com',
    password: 'smtp-password-1234',
    from_name: 'Analytics Team',
    from_email: 'sender@example.com',
    reply_to: 'sender@example.com',
    copy_to: 'copy@example.com',
    signature: 'Regards',
  });
  assert.equal(mailRes.status, 200, mailRes.text);

  const cleanup = () => {
    instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    instance,
    admin,
    adminAccountId,
    makeAgent,
    project,
    setScore: (s: number) => {
      scoreNext = s;
    },
    setServiceFit: (
      fit: Array<{ category: string; fit: 'GOOD' | 'POSSIBLE' | 'NONE'; reason: string; source_ids: string[] }>,
    ) => {
      serviceFitNext = fit;
    },
    cleanup,
  };
}

test('Track 4 analytics: funnel counts, archived & stale exclusions, actions_today, by_source, by_service, and 404 isolation', async () => {
  const fx = await setupFixture();
  try {
    const { instance, admin, adminAccountId, makeAgent, project } = fx;
    const db = instance.db;

    // Create a researcher NOT assigned to the project
    const createUser = await admin.req('post', '/users', {
      name: 'Unassigned Researcher',
      username: 'unassigned-res',
      password: 'Disposable-researcher-2026',
      role: 'researcher',
    });
    assert.equal(createUser.status, 201, createUser.text);

    const researcher = makeAgent();
    const loginRes = await researcher.req('post', '/auth/login', {
      username: 'unassigned-res',
      password: 'Disposable-researcher-2026',
      portal: 'guest',
    });
    assert.equal(loginRes.status, 200, loginRes.text);
    researcher.setCsrf(loginRes.body.csrf_token);

    // Review Focus #5: unassigned researcher gets 404 on conversion analytics
    const denied = await researcher.req('get', `/projects/${project.id}/analytics/conversion`);
    assert.equal(denied.status, 404, denied.text);

    // Assign researcher and verify they CAN read conversion analytics
    const assignMember = await admin.req('put', `/users/${createUser.body.id}/projects`, {
      project_ids: [project.id],
    });
    assert.equal(assignMember.status, 200, assignMember.text);
    const allowedEmpty = await researcher.req('get', `/projects/${project.id}/analytics/conversion`);
    assert.equal(allowedEmpty.status, 200, allowedEmpty.text);
    const emptyBody = allowedEmpty.body as ConversionAnalytics;
    assert.equal(emptyBody.funnel.total, 0);
    assert.equal(emptyBody.funnel.qualified, 0);

    // Helper to create and optionally qualify a lead
    async function addLead(data: Record<string, unknown>, qualify = false) {
      const created = await admin.req('post', `/projects/${project.id}/leads`, data);
      assert.equal(created.status, 201, created.text);
      let lead = created.body as Lead;
      if (qualify) {
        const q = await admin.req('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {});
        assert.equal(q.status, 200, q.text);
        const detail = await admin.req('get', `/projects/${project.id}/leads/${lead.id}`);
        assert.equal(detail.status, 200, detail.text);
        lead = (detail.body.lead ?? detail.body) as Lead;
      }
      return lead;
    }

    // Stale leads: qualified on training v1, then training is updated & republished to v2
    // Must NOT appear in uncontacted_high_fit, missing_contacts, or by_service!
    fx.setScore(100);
    fx.setServiceFit([
      {
        category: 'Stale Only Service',
        fit: 'GOOD',
        reason: 'Only on a stale lead.',
        source_ids: ['E2'],
      },
    ]);
    await addLead(
      {
        name: 'Zeta Stale GmbH',
        website: 'https://zeta-stale.example',
        contact_email: 'stale@zeta-stale.example',
      },
      true,
    );
    fx.setScore(100);
    fx.setServiceFit([]);
    await addLead(
      {
        name: 'Eta Stale NoContact GmbH',
        website: 'https://eta-stale.example',
      },
      true,
    );

    // Update rubric and publish training v2 so Zeta & Eta become stale
    const beforeV2 = (await admin.req('get', `/projects/${project.id}`)).body.project as Project;
    const rubricV2 = await admin.req('put', `/projects/${project.id}/training/rubric`, {
      revision: beforeV2.revision,
      rubric: {
        summary: 'Target pump manufacturers (v2).',
        criteria: ['Manufactures industrial pumps', 'Has internal engineering team'],
        exclusions: ['Bearing competitor'],
        questions: [],
        categories: [
          { name: 'Ceramic Bearings', description: 'High-speed ceramic bearings' },
          { name: 'Custom Automation', description: 'Industrial automation systems' },
        ],
      },
    });
    assert.equal(rubricV2.status, 200, rubricV2.text);
    const pubV2 = await admin.req('post', `/projects/${project.id}/training/publish`, {
      revision: rubricV2.body.revision,
    });
    assert.equal(pubV2.status, 200, pubV2.text);

    // Lead 1: Current QUALIFIED (score 100), reachable, NOT_CONTACTED -> uncontacted_high_fit, service Ceramic Bearings (GOOD)
    fx.setScore(100);
    fx.setServiceFit([
      {
        category: 'Ceramic Bearings',
        fit: 'GOOD',
        reason: 'Builds high-speed pumps.',
        source_ids: ['E2'],
      },
    ]);
    const leadHighFit = await addLead(
      {
        name: 'Alpha Pumps GmbH',
        website: 'https://alpha-pumps.example',
        country: 'Germany',
        contact_email: 'info@alpha-pumps.example',
      },
      true,
    );

    // Lead 2: Current QUALIFIED (score 100), NO contact info -> missing_contacts, service Custom Automation (POSSIBLE)
    fx.setScore(100);
    fx.setServiceFit([
      {
        category: 'Custom Automation',
        fit: 'POSSIBLE',
        reason: 'Mentions custom automation.',
        source_ids: ['E2'],
      },
    ]);
    const leadMissingContact = await addLead(
      {
        name: 'Beta Robotics AG',
        website: 'https://beta-robotics.example',
        country: 'Germany',
      },
      true,
    );

    // Lead 3: Qualified, contacted, opened, replied (non-OOO), interested, converted (WON), from Signals (upwork)
    fx.setScore(100);
    fx.setServiceFit([
      {
        category: 'Ceramic Bearings',
        fit: 'GOOD',
        reason: 'Uses precision bearings.',
        source_ids: ['E2'],
      },
    ]);
    const leadConverted = await addLead(
      {
        name: 'Gamma Motion Inc',
        website: 'https://gamma-motion.example',
        country: 'USA',
        contact_email: 'vp@gamma-motion.example',
      },
      true,
    );
    // Attach accepted upwork signal to Lead 3
    db.prepare(
      `INSERT INTO signals (project_id,source,url,title,captured_at,text,company_name,company_website,quote,status,lead_id,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      project.id,
      'upwork',
      'https://www.upwork.com/jobs/~01gamma',
      'Need ceramic bearing consultant',
      '2026-12-01T10:00:00.000Z',
      'Looking for ceramic bearing help.',
      'Gamma Motion Inc',
      'https://gamma-motion.example',
      'ceramic bearing help',
      'ACCEPTED',
      leadConverted.id,
      'Analytics Admin',
    );
    // Record sent email, open, non-OOO incoming reply (earlier than a later outbound reply -> NOT unanswered!), and WON pipeline status
    db.prepare(
      `INSERT INTO email_deliveries (delivery_key,project_id,lead_id,recipient,status,started_at)
       VALUES (?,?,?,?,?,?)`,
    ).run('track4:lead3:1', project.id, leadConverted.id, 'vp@gamma-motion.example', 'SENT', Date.now() - 10_000);
    db.prepare(
      `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,created_by,created_at,from_email)
       VALUES (?,?,?,?,?,'SENT',?,?,?)`,
    ).run(
      project.id,
      leadConverted.id,
      'vp@gamma-motion.example',
      'Initial intro',
      'Hello Gamma',
      'Analytics Admin',
      '2026-12-05T10:00:00.000Z',
      'sender@example.com',
    );
    db.prepare(
      `INSERT INTO funnel_message_opens (token_hash,project_id,lead_id,enrollment_id,step,created_at,first_opened_at,open_count)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(
      'hash-gamma-open',
      project.id,
      leadConverted.id,
      99,
      0,
      '2026-12-05T10:00:00.000Z',
      '2026-12-05T11:00:00.000Z',
      2,
    );
    db.prepare(
      `INSERT INTO incoming_messages
        (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at,reply_category)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      project.id,
      'acct-1',
      '1',
      1,
      '<reply-gamma@gamma-motion.example>',
      '[]',
      'vp@gamma-motion.example',
      'VP Gamma',
      'sender@example.com',
      'Re: Initial intro',
      'Sounds great, let us talk!',
      '2026-12-05T12:00:00.000Z',
      project.id,
      leadConverted.id,
      '2026-12-05T12:00:00.000Z',
      'INTERESTED',
    );
    // Seed stage WON (WON is set from Sales leads rather than the general status route).
    db.prepare(
      `INSERT INTO lead_status_events
        (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
       VALUES (?,?,'PROPOSAL','WON',NULL,'IMT',?,'system','')`,
    ).run(project.id, leadConverted.id, '2026-12-05T13:00:00.000Z');
    // Mark outreach status INTERESTED
    db.prepare("UPDATE leads SET outreach_status='INTERESTED' WHERE id=?").run(leadConverted.id);

    // Lead 4: Unanswered reply check (has OOO reply -> must NOT appear; plus another lead with real reply -> MUST appear)
    fx.setScore(100);
    fx.setServiceFit([]);
    const leadOoo = await addLead(
      {
        name: 'Delta Vacation Ltd',
        website: 'https://delta-vacation.example',
        contact_email: 'ceo@delta-vacation.example',
      },
      true,
    );
    db.prepare(
      `INSERT INTO incoming_messages
        (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at,reply_category)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      project.id,
      'acct-1',
      '1',
      2,
      '<ooo-delta@delta-vacation.example>',
      '[]',
      'ceo@delta-vacation.example',
      'CEO Delta',
      'sender@example.com',
      'Automatic reply: Out of office',
      'I am out of office until Monday.',
      '2026-12-06T09:00:00.000Z',
      project.id,
      leadOoo.id,
      '2026-12-06T09:00:00.000Z',
      'OUT_OF_OFFICE',
    );

    // Lead 5: Google Places origin + overdue callback + latest call INTERESTED
    fx.setScore(100);
    fx.setServiceFit([]);
    const leadPlaces = await addLead(
      {
        name: 'Epsilon Local Works',
        website: 'https://epsilon-works.example',
        contact_phone: '+49 89 123456',
      },
      true,
    );
    db.prepare("UPDATE leads SET list_data=? WHERE id=?").run(
      JSON.stringify({ 'Google rating': '4.8', 'Google maps': 'https://maps.google.com/?cid=1' }),
      leadPlaces.id,
    );
    // Assign to admin and log a CALLBACK with next_action_at in the past (overdue!)
    db.prepare('UPDATE leads SET assigned_to=?, assigned_at=? WHERE id=?').run(
      adminAccountId,
      '2026-12-01T00:00:00.000Z',
      leadPlaces.id,
    );
    db.prepare(
      `INSERT INTO call_logs (project_id,lead_id,outcome,notes,next_action_at,created_by,created_at)
       VALUES (?,?,?,?,?,?,?)`,
    ).run(
      project.id,
      leadPlaces.id,
      'CALLBACK',
      'Ask for engineering lead tomorrow',
      '2020-01-15',
      'Analytics Admin',
      '2026-12-02T10:00:00.000Z',
    );

    // Lead 7: Archived lead (qualified, high fit, overdue callback, unanswered reply)
    // Must NEVER appear in funnel counts or actions_today!
    fx.setScore(100);
    fx.setServiceFit([
      {
        category: 'Archived Only Service',
        fit: 'GOOD',
        reason: 'Only on an archived lead.',
        source_ids: ['E2'],
      },
    ]);
    const leadArchived = await addLead(
      {
        name: 'Omega Archived Corp',
        website: 'https://omega-archived.example',
        contact_email: 'bye@omega-archived.example',
      },
      true,
    );
    db.prepare('UPDATE leads SET assigned_to=?, assigned_at=? WHERE id=?').run(
      adminAccountId,
      '2026-12-01T00:00:00.000Z',
      leadArchived.id,
    );
    db.prepare(
      `INSERT INTO call_logs (project_id,lead_id,outcome,notes,next_action_at,created_by,created_at)
       VALUES (?,?,?,?,?,?,?)`,
    ).run(
      project.id,
      leadArchived.id,
      'CALLBACK',
      'Overdue but archived',
      '2020-01-10',
      'Analytics Admin',
      '2026-12-02T10:00:00.000Z',
    );
    db.prepare(
      `INSERT INTO incoming_messages
        (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at,reply_category)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      project.id,
      'acct-1',
      '1',
      3,
      '<reply-omega@omega-archived.example>',
      '[]',
      'bye@omega-archived.example',
      'Bye Omega',
      'sender@example.com',
      'Re: Hello',
      'Replying before archive',
      '2026-12-06T12:00:00.000Z',
      project.id,
      leadArchived.id,
      '2026-12-06T12:00:00.000Z',
      'QUESTION',
    );
    const archiveRes = await admin.req('post', `/projects/${project.id}/leads/${leadArchived.id}/archive`, {
      reason: 'COMPANY_CLOSED',
    });
    assert.equal(archiveRes.status, 200, archiveRes.text);

    // Fetch analytics now
    const res1 = await admin.req('get', `/projects/${project.id}/analytics/conversion`);
    assert.equal(res1.status, 200, res1.text);
    const data = res1.body as ConversionAnalytics;

    // 7 non-archived leads (2 stale + 5 current; archived lead excluded!)
    assert.equal(data.funnel.total, 7);
    assert.equal(data.funnel.qualified, 7);
    // Reachable: Zeta (email), Alpha (email), Gamma (email), Delta (email), Epsilon (phone) = 5 (Eta and Beta have none)
    assert.equal(data.funnel.reachable, 5);
    // Contacted: Lead 3 (email + INTERESTED), Lead 5 (call_logs) = 2
    assert.equal(data.funnel.contacted, 2);
    // Opened: Lead 3 = 1
    assert.equal(data.funnel.opened, 1);
    // Replied: Lead 3 = 1 (Lead 4 is OOO so NOT replied!)
    assert.equal(data.funnel.replied, 1);
    // Interested: Lead 3 = 1
    assert.equal(data.funnel.interested, 1);
    // Converted: Lead 3 (WON) = 1
    assert.equal(data.funnel.converted, 1);

    // actions_today:
    // 1. unanswered_replies: Lead 3 ONLY (Lead 4 is OOO, Lead 7 is archived)
    assert.equal(data.actions_today.unanswered_replies.total, 1);
    assert.deepEqual(
      data.actions_today.unanswered_replies.items.map((i) => i.lead_id),
      [leadConverted.id],
    );

    // 2. overdue_callbacks: Lead 5 ONLY (Lead 7 is archived)
    assert.equal(data.actions_today.overdue_callbacks.total, 1);
    assert.deepEqual(
      data.actions_today.overdue_callbacks.items.map((i) => i.lead_id),
      [leadPlaces.id],
    );

    // 3. uncontacted_high_fit: Lead 1, Lead 4, Lead 5 (Lead 2 missing contact, Lead 3 contacted/INTERESTED, Lead 6 stale, Lead 7 archived)
    const highFitIds = data.actions_today.uncontacted_high_fit.items.map((i) => i.lead_id).sort((a, b) => a - b);
    assert.deepEqual(
      highFitIds,
      [leadHighFit.id, leadOoo.id, leadPlaces.id].sort((a, b) => a - b),
    );

    // 4. missing_contacts: Lead 2 ONLY (Lead 6 stale, Lead 7 archived)
    assert.equal(data.actions_today.missing_contacts.total, 1);
    assert.deepEqual(
      data.actions_today.missing_contacts.items.map((i) => i.lead_id),
      [leadMissingContact.id],
    );

    // Review Focus #2: Once team sends an outbound SENT email AFTER the incoming message timestamp,
    const reply = data.actions_today.unanswered_replies.items[0];
    assert.equal(reply.contact_locked, false);
    assert.equal(reply.from_email, 'vp@gamma-motion.example');
    // Reassign the incoming reply to a locked company, then restore the fixture.
    const locked = await addLead({ name: 'Locked Buyer' }, false);
    const moveReply = db.prepare("UPDATE incoming_messages SET lead_id=? WHERE project_id=? AND internet_message_id='<reply-gamma@gamma-motion.example>'");
    moveReply.run(locked.id, project.id);
    const lockedReport = await admin.req('get', '/projects/' + project.id + '/analytics/conversion');
    const masked = lockedReport.body.actions_today.unanswered_replies.items[0];
    assert.equal(masked.contact_locked, true);
    assert.equal(masked.from_email, '');
    moveReply.run(leadConverted.id, project.id);
    db.prepare("UPDATE leads SET archived_at=? WHERE id=? AND project_id=?").run(new Date().toISOString(), locked.id, project.id);
    // Lead 3 must disappear from unanswered_replies!
    db.prepare(
      `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,created_by,created_at,from_email)
       VALUES (?,?,?,?,?,'SENT',?,?,?)`,
    ).run(
      project.id,
      leadConverted.id,
      'vp@gamma-motion.example',
      'Re: Initial intro',
      'Thanks for replying, let us meet Thursday.',
      'Analytics Admin',
      '2026-12-05T14:00:00.000Z',
      'sender@example.com',
    );
    const res2 = await admin.req('get', `/projects/${project.id}/analytics/conversion`);
    assert.equal(res2.status, 200, res2.text);
    const data2 = res2.body as ConversionAnalytics;
    assert.equal(data2.actions_today.unanswered_replies.total, 0);
    assert.equal(data2.actions_today.unanswered_replies.items.length, 0);

    // by_source: Signals (upwork) = 1, Google Places = 1, Imported / Manual = 5
    const bySource = new Map(data2.by_source.map((row) => [row.source, row]));
    assert.equal(bySource.get('Signals (upwork)')?.total, 1);
    assert.equal(bySource.get('Signals (upwork)')?.replied, 1);
    assert.equal(bySource.get('Signals (upwork)')?.converted, 1);
    assert.equal(bySource.get('Google Places')?.total, 1);
    assert.equal(bySource.get('Google Places')?.contacted, 1);
    assert.equal(bySource.get('Imported / Manual')?.total, 5);

    // by_service: Ceramic Bearings (Lead 1 + Lead 3), Custom Automation (Lead 2).
    // Stale lead #6's "Stale Only Service" and archived lead #7's "Archived Only Service" MUST be absent!
    const byService = new Map(data2.by_service.map((row) => [row.category, row]));
    assert.equal(byService.get('Ceramic Bearings')?.qualified, 2);
    assert.equal(byService.get('Ceramic Bearings')?.contacted, 1);
    assert.equal(byService.get('Ceramic Bearings')?.replied, 1);
    assert.equal(byService.get('Ceramic Bearings')?.converted, 1);
    assert.equal(byService.get('Custom Automation')?.qualified, 1);
    assert.equal(byService.has('Stale Only Service'), false);
    assert.equal(byService.has('Archived Only Service'), false);
  } finally {
    fx.cleanup();
  }
});
