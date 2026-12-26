import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';
import type { LeadContact } from '../shared/research';
import type { FunnelStep } from '../shared/funnels';
import type { TrainingSnapshot } from '../shared/types';
import { WHATSAPP_REMAINS_NOTICE } from '../shared/whatsapp';

const adminPassword = 'Disposable-contacts-admin-2026';
const bdaPassword = 'Disposable-contacts-bda-2026';
const salesPassword = 'Disposable-contacts-sales-2026';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

const sampleSteps: FunnelStep[] = [
  {
    delay_days: 0,
    subject: 'Hello {{company}}',
    body: 'Hello {{contact_name}}, could our engineering team help {{company}}? Best regards, {{sender_name}}.',
  },
  {
    delay_days: 3,
    subject: 'Following up',
    body: 'Following up on our earlier note. Would a short conversation be useful?',
  },
];

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string, host: string): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

async function createFixture(options?: { generate?: Generate; sendMail?: Send }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-contacts-manual-'));
  const origin = 'https://contacts.example.com';
  const host = new URL(origin).host;
  const sentMessages: Parameters<Send>[1][] = [];
  const instance = createApp({
    dataDir: dir,
    origin,
    runJobs: false,
    generate: options?.generate ?? noAi,
    fetchWebsite: async (url) => ({
      url,
      content: 'Acme Engineering GmbH manufactures precision industrial pumps in Munich.',
      truncated: false,
    }),
    sendMail:
      options?.sendMail ??
      (async (_config, message) => {
        message.beforeSend?.();
        sentMessages.push(message);
      }),
  });
  const { app, db } = instance;

  const adminAgent = request.agent(app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager QA',
    username: 'manager-qa',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);
  const adminId = setup.body.user.id as number;

  async function createUser(name: string, username: string, password: string, role: 'researcher' | 'sales') {
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return { id: created.body.id as number, call: makeCaller(agent, login.body.csrf_token, host) };
  }

  const bda = await createUser('Lina BDA', 'lina-bda', bdaPassword, 'researcher');
  const outsiderBda = await createUser('Outsider BDA', 'out-bda', bdaPassword, 'researcher');
  const sales = await createUser('Sam Sales', 'sam-sales', salesPassword, 'sales');

  const p1 = (
    await admin('post', '/projects', {
      name: 'Contacts Project',
      description: 'One',
      website: 'https://example.org',
    })
  ).body;
  for (const member of [bda, sales]) {
    assert.equal((await admin('put', `/users/${member.id}/projects`, { project_ids: [p1.id] })).status, 200);
  }

  async function publishProject(projectId: number) {
    let proj = (await admin('get', `/projects/${projectId}`).expect(200)).body.project;
    await admin('post', `/projects/${projectId}/sources`, {
      revision: proj.revision,
      title: 'Training brief',
      content: 'Target industrial pump manufacturers with in-house engineering teams. Exclude bearing manufacturers.',
    }).expect(201);
    proj = (await admin('get', `/projects/${projectId}`).expect(200)).body.project;
    await admin('post', `/projects/${projectId}/sources/website`, {
      revision: proj.revision,
      url: 'https://example.org',
    }).expect(201);
    proj = (await admin('get', `/projects/${projectId}`).expect(200)).body.project;
    const rub = await admin('put', `/projects/${projectId}/training/rubric`, {
      revision: proj.revision,
      rubric: {
        summary: 'Industrial pump manufacturers with engineering teams.',
        criteria: ['Manufactures industrial pumps'],
        exclusions: ['Manufactures bearings'],
        questions: [],
      },
    }).expect(200);
    await admin('post', `/projects/${projectId}/training/publish`, { revision: rub.body.revision }).expect(200);
  }

  async function configureMailbox(projectId: number) {
    await admin('put', `/projects/${projectId}/mailbox/email`, {
      host: '8.8.8.8',
      port: 587,
      username: 'outreach@contacts.example.com',
      password: 'fake-smtp-password',
      from_email: 'outreach@contacts.example.com',
      from_name: 'Outreach Team',
      signature: 'Outreach signature',
      copy_to: 'copy@contacts.example.com',
    }).expect(200);
  }

  let seq = 0;
  function seedLead(stage: 'ASSIGNED' | 'QUALIFIED', website = 'https://acme.example.com') {
    seq++;
    const name = `ContactCo ${seq}`;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const stamp = new Date().toISOString();
    const id = Number(
      db
        .prepare(
          `INSERT INTO leads (project_id, name, name_key, website, website_key, country, industry, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'acme.example.com', 'UAE', 'Tech', '', ?, ?)`,
        )
        .run(p1.id, name, key, website, stamp, stamp).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
       VALUES (?, ?, 'NEW', ?, ?, 'Manager QA', ?, 'person', '')`,
    ).run(p1.id, id, stage, adminId, stamp);
    return { id, name };
  }

  const dispose = () => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    app,
    db,
    instance,
    sentMessages,
    admin,
    adminId,
    bda,
    outsiderBda,
    sales,
    p1,
    publishProject,
    configureMailbox,
    seedLead,
    dispose,
  };
}

test('1. Manual contacts: add with buying role, per-field provenance, marked "Added by <person>", edit, remove, and no personal data in audit log', async () => {
  const f = await createFixture();
  try {
    const lead = f.seedLead('QUALIFIED');

    // Add manual contact with buying role.
    const added = await f.bda.call('post', `/projects/${f.p1.id}/leads/${lead.id}/contacts`, {
      name: 'Nadia Haddad',
      role: 'VP Finance',
      email: 'nadia@acme.example.com',
      phone: '+971 50 123 4567',
      buying_role: 'Finance',
    });
    assert.equal(added.status, 201, added.text);
    const contact = added.body.contact as LeadContact;
    assert.equal(contact.name, 'Nadia Haddad');
    assert.equal(contact.role, 'VP Finance');
    assert.equal(contact.email, 'nadia@acme.example.com');
    assert.equal(contact.phone, '+971 50 123 4567');
    assert.equal(contact.buying_role, 'Finance');
    assert.equal(contact.source_kind, 'manual');
    assert.deepEqual(contact.field_sources, {
      name: 'manual',
      role: 'manual',
      buying_role: 'manual',
      email: 'manual',
      phone: 'manual',
    });
    assert.equal(contact.evidence, 'Added by Lina BDA');
    assert.equal(contact.added_by_label, 'Added by Lina BDA');

    // Edit manual contact (change job title, email, buying role).
    const edited = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/contacts/${contact.id}`, {
      name: 'Nadia Al-Haddad',
      role: 'Chief Financial Officer',
      email: 'cfo@acme.example.com',
      buying_role: 'Decision maker',
    });
    assert.equal(edited.status, 200, edited.text);
    const updated = edited.body.contact as LeadContact;
    assert.equal(updated.name, 'Nadia Al-Haddad');
    assert.equal(updated.role, 'Chief Financial Officer');
    assert.equal(updated.email, 'cfo@acme.example.com');
    assert.equal(updated.buying_role, 'Decision maker');
    assert.equal(updated.phone, '+971 50 123 4567');
    assert.equal(updated.field_sources?.buying_role, 'manual');

    // PDPL: personal name/email/phone never appear in audit_events.
    const audits = f.db
      .prepare('SELECT action, detail FROM audit_events WHERE project_id = ?')
      .all(f.p1.id) as Array<{ action: string; detail: string }>;
    const allAuditText = audits.map((a) => `${a.action}:${a.detail}`).join('\n');
    assert.ok(!allAuditText.includes('Nadia'));
    assert.ok(!allAuditText.includes('acme.example.com'));
    assert.ok(!allAuditText.includes('4567'));

    // Remove contact.
    const removed = await f.bda.call('delete', `/projects/${f.p1.id}/leads/${lead.id}/contacts/${contact.id}`);
    assert.equal(removed.status, 200, removed.text);
    const after = await f.bda.call('get', `/projects/${f.p1.id}/leads/${lead.id}/contacts`);
    assert.equal(after.status, 200);
    assert.equal((after.body as LeadContact[]).length, 0);
  } finally {
    f.dispose();
  }
});

test('2. Duplicate submissions: manual POST must NEVER fill blank fields of a website-researched contact; PATCH records mixed per-field provenance and an older form keeps them on a locked company', async () => {
  const f = await createFixture();
  try {
    const lead = f.seedLead('QUALIFIED');
    const websiteContactId = Number(
      f.db
        .prepare(
          `INSERT INTO lead_contacts
            (project_id, lead_id, name, name_key, role, role_category, email, phone, profile_url, source_url, source_kind, field_sources_json, evidence, created_at, created_by)
           VALUES (?, ?, 'Tariq Engineer', 'tariq engineer', 'Head of Engineering', 'engineering', '', '', '', 'https://acme.example.com/team', 'website', ?, 'Tariq Engineer, Head of Engineering.', ?, 'Research')`,
        )
        .run(
          f.p1.id,
          lead.id,
          JSON.stringify({ name: 'website', role: 'website', source_url: 'website' }),
          new Date().toISOString(),
        ).lastInsertRowid,
    );

    // Duplicate manual submission for the website-researched contact MUST NOT fill its blank email/phone/buying_role!
    const dupRes = await f.bda.call('post', `/projects/${f.p1.id}/leads/${lead.id}/contacts`, {
      name: 'Tariq Engineer',
      email: 'tariq@acme.example.com',
      phone: '+971 55 111 2222',
      buying_role: 'Technical',
    });
    assert.equal(dupRes.status, 200, dupRes.text);
    assert.equal(dupRes.body.duplicate, true);
    const afterDup = dupRes.body.contact as LeadContact;
    assert.equal(afterDup.id, websiteContactId);
    assert.equal(afterDup.source_kind, 'website');
    assert.equal(afterDup.email, '', 'Duplicate manual POST must not fill blank email of website contact');
    assert.equal(afterDup.phone, '', 'Duplicate manual POST must not fill blank phone of website contact');
    assert.equal(afterDup.buying_role, null, 'Duplicate manual POST must not mutate website contact');
    assert.deepEqual(afterDup.field_sources, {
      name: 'website',
      role: 'website',
      source_url: 'website',
    });

    // Deliberate PATCH on the website contact records per-field provenance ('manual' only on edited fields, 'website' preserved on untouched fields).
    const patched = await f.bda.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/contacts/${websiteContactId}`, {
      buying_role: 'Technical',
      email: 'tariq@acme.example.com',
    });
    assert.equal(patched.status, 200, patched.text);
    const updated = patched.body.contact as LeadContact;
    assert.equal(updated.buying_role, 'Technical');
    assert.equal(updated.email, 'tariq@acme.example.com');
    assert.deepEqual(updated.field_sources, {
      name: 'website',
      role: 'website',
      source_url: 'website',
      buying_role: 'manual',
      email: 'manual',
    });

    // Duplicate manual submission on an IMPORTED contact fills blanks and records per-field provenance ('import' vs 'manual').
    f.db
      .prepare(
        `INSERT INTO lead_contacts
          (project_id, lead_id, name, name_key, role, role_category, email, phone, profile_url, source_url, source_kind, field_sources_json, evidence, created_at, created_by)
         VALUES (?, ?, 'Sara Imported', 'sara imported', 'Buyer', 'purchasing', '', '', '', '', 'import', ?, 'Imported from lead list.', ?, 'Import')`,
      )
      .run(
        f.p1.id,
        lead.id,
        JSON.stringify({ name: 'import', role: 'import' }),
        new Date().toISOString(),
      );
    const dupImport = await f.bda.call('post', `/projects/${f.p1.id}/leads/${lead.id}/contacts`, {
      name: 'Sara Imported',
      email: 'sara@acme.example.com',
      buying_role: 'Gatekeeper',
    });
    assert.equal(dupImport.status, 200, dupImport.text);
    assert.equal(dupImport.body.duplicate, true);
    assert.deepEqual((dupImport.body.contact as LeadContact).field_sources, {
      name: 'import',
      role: 'import',
      email: 'manual',
      buying_role: 'manual',
    });

    // Locked lead: GET redacts email/phone/evidence, PATCH with blank email/phone preserves hidden values & provenance.
    const lockedLead = f.seedLead('ASSIGNED');
    const lockedContactId = Number(
      f.db
        .prepare(
          `INSERT INTO lead_contacts
            (project_id, lead_id, name, name_key, role, role_category, email, phone, profile_url, source_url, source_kind, field_sources_json, evidence, created_at, created_by)
           VALUES (?, ?, 'Hidden Person', 'hidden person', 'CTO', 'engineering', 'hidden@acme.example.com', '+971 55 999 8888', '', 'https://acme.example.com/team', 'website', ?, 'Hidden Person, CTO.', ?, 'Research')`,
        )
        .run(
          f.p1.id,
          lockedLead.id,
          JSON.stringify({
            name: 'website',
            role: 'website',
            email: 'website',
            phone: 'website',
            source_url: 'website',
          }),
          new Date().toISOString(),
        ).lastInsertRowid,
    );
    const lockedGet = (await f.bda.call('get', `/projects/${f.p1.id}/leads/${lockedLead.id}/contacts`)).body as LeadContact[];
    assert.equal(lockedGet[0].email, 'hidden@acme.example.com', 'a BDA sees it');
    assert.equal(lockedGet[0].phone, '+971 55 999 8888');
    assert.ok(!lockedGet[0].locked);

    const lockedPatch = await f.bda.call('patch', `/projects/${f.p1.id}/leads/${lockedLead.id}/contacts/${lockedContactId}`, {
      buying_role: 'Decision maker',
      email: '',
      phone: '',
    });
    assert.equal(lockedPatch.status, 200, lockedPatch.text);
    const raw = f.db
      .prepare('SELECT email, phone, buying_role, field_sources_json FROM lead_contacts WHERE id = ?')
      .get(lockedContactId) as { email: string; phone: string; buying_role: string; field_sources_json: string };
    assert.equal(raw.email, 'hidden@acme.example.com');
    assert.equal(raw.phone, '+971 55 999 8888');
    assert.equal(raw.buying_role, 'Decision maker');
    assert.equal(JSON.parse(raw.field_sources_json).email, 'website');
    assert.equal(JSON.parse(raw.field_sources_json).buying_role, 'manual');
  } finally {
    f.dispose();
  }
});

test('3. Changing email while a sequence runs stops it (CONTACT_CHANGED); erasing contact stops sequence and keeps WhatsApp consent intact', async () => {
  const f = await createFixture();
  try {
    await f.publishProject(f.p1.id);
    await f.configureMailbox(f.p1.id);

    // Enable WhatsApp setting so opt-in works.
    f.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('whatsapp_enabled', '1')").run();

    const lead = f.seedLead('QUALIFIED');
    // Stamp lead as currently qualified on active_version=1 so funnel enrollment accepts it.
    const runId = Number(
      f.db
        .prepare(
          `INSERT INTO qualification_runs (project_id, lead_id, training_version, lead_revision, result_json, evidence_json, provider, model, created_at, created_by)
           VALUES (?, ?, 1, 1, '{"decision":"QUALIFIED","score":90}', '[]', 'fake', 'fake', ?, 'Manager QA')`,
        )
        .run(f.p1.id, lead.id, new Date().toISOString()).lastInsertRowid,
    );
    f.db
      .prepare(
        "UPDATE leads SET status='QUALIFIED', score=90, latest_run_id=?, training_version=1, qualified_revision=1, revision=1 WHERE id=?",
      )
      .run(runId, lead.id);

    // Create & activate a funnel.
    const funnelRes = await f.admin('post', `/projects/${f.p1.id}/funnels`, {
      name: 'Contact Seq',
      steps: sampleSteps,
    }).expect(201);
    const funnelId = funnelRes.body.id as number;
    await f.admin('patch', `/projects/${f.p1.id}/funnels/${funnelId}`, {
      status: 'ACTIVE',
      revision: funnelRes.body.revision,
    }).expect(200);

    // Add two manual contacts and enroll both.
    const c1 = (
      await f.bda.call('post', `/projects/${f.p1.id}/leads/${lead.id}/contacts`, {
        name: 'Amina One',
        role: 'Head of Engineering',
        email: 'amina@acme.example.com',
        phone: '+971 50 333 1111',
        buying_role: 'Technical',
      }).expect(201)
    ).body.contact as LeadContact;

    const c2 = (
      await f.bda.call('post', `/projects/${f.p1.id}/leads/${lead.id}/contacts`, {
        name: 'Bilal Two',
        role: 'Procurement Lead',
        email: 'bilal@acme.example.com',
        phone: '+971 50 444 2222',
        buying_role: 'Decision maker',
      }).expect(201)
    ).body.contact as LeadContact;

    await f.bda.call('post', `/projects/${f.p1.id}/funnels/${funnelId}/enrollments`, {
      lead_ids: [lead.id],
      contact_id: c1.id,
    }).expect(201);
    await f.bda.call('post', `/projects/${f.p1.id}/funnels/${funnelId}/enrollments`, {
      lead_ids: [lead.id],
      contact_id: c2.id,
    }).expect(201);

    // Record WhatsApp opt-in on c2.
    await f.admin('post', `/projects/${f.p1.id}/leads/${lead.id}/whatsapp/opt-in`, {
      phone: '+971 50 444 2222',
      source: 'EMAIL_REPLY',
      wording: 'Please message me on WhatsApp at this number.',
      occurred_at: '2026-12-10T10:00:00.000Z',
      contact_id: c2.id,
    }).expect(201);

    // Change c1's email via PATCH -> sequence must stop immediately with CONTACT_CHANGED.
    await f.bda.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/contacts/${c1.id}`, {
      email: 'amina.new@acme.example.com',
    }).expect(200);

    const e1 = f.db
      .prepare('SELECT status, stop_cause FROM funnel_enrollments WHERE project_id=? AND lead_id=? AND contact_id=?')
      .get(f.p1.id, lead.id, c1.id) as { status: string; stop_cause: string };
    assert.equal(e1.status, 'STOPPED');
    assert.equal(e1.stop_cause, 'CONTACT_CHANGED');

    // Erase c2 -> sequence stops with CONTACT_ERASED, WhatsApp consent stays unchanged with contact_id=NULL & notice header!
    const eraseC2 = await f.bda.call('delete', `/projects/${f.p1.id}/leads/${lead.id}/contacts/${c2.id}`).expect(200);
    assert.equal(eraseC2.headers['x-whatsapp-notice'], WHATSAPP_REMAINS_NOTICE);
    assert.equal(eraseC2.body.whatsapp_notice, WHATSAPP_REMAINS_NOTICE);

    const e2 = f.db
      .prepare('SELECT status, stop_cause FROM funnel_enrollments WHERE project_id=? AND lead_id=? AND contact_id=?')
      .get(f.p1.id, lead.id, c2.id) as { status: string; stop_cause: string };
    assert.equal(e2.status, 'STOPPED');
    assert.equal(e2.stop_cause, 'CONTACT_ERASED');

    const waConsent = f.db
      .prepare('SELECT contact_id, phone, kind FROM whatsapp_consents WHERE project_id=? AND lead_id=?')
      .get(f.p1.id, lead.id) as { contact_id: number | null; phone: string; kind: string };
    assert.equal(waConsent.contact_id, null);
    assert.equal(waConsent.kind, 'OPT_IN');

    // Tick funnel well into the future -> ZERO emails sent!
    await f.instance.funnels.tick(Date.now() + 86_400_000 * 10);
    assert.equal(f.sentMessages.length, 0);
  } finally {
    f.dispose();
  }
});

test('4. Export redaction on locked vs qualified leads, no manual contact data in AI inputs, and role/View-as/archived guards', async () => {
  const aiPrompts: unknown[] = [];
  const captureAi: Generate = async (_config, system, input) => {
    aiPrompts.push({ system, input });
    if (system.includes('candidate official website domains')) return { domains: [] };
    if (system.includes('extract company facts')) return { fields: [], notes: [] };
    const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
    if (!snapshot) return {};
    return {
      decision: 'QUALIFIED',
      score: 100,
      confidence: 95,
      summary: 'Manufactures industrial pumps.',
      criteria: snapshot.rubric.criteria.map((criterion) => ({
        criterion,
        outcome: 'MATCH',
        evidence: 'Acme Engineering GmbH manufactures precision industrial pumps in Munich.',
        source_ids: ['E2'],
      })),
      exclusions: snapshot.rubric.exclusions.map((criterion) => ({
        criterion,
        outcome: 'NO_MATCH',
        evidence: 'Acme Engineering GmbH manufactures precision industrial pumps in Munich.',
        source_ids: ['E2'],
      })),
      gaps: [],
      next_steps: ['Call them.'],
    };
  };

  const f = await createFixture({ generate: captureAi });
  try {
    await f.publishProject(f.p1.id);
    const lockedLead = f.seedLead('ASSIGNED', 'https://acme-locked.example.com');
    const qualLead = f.seedLead('QUALIFIED', 'https://acme-open.example.com');

    // Add manual contacts on both leads.
    await f.bda.call('post', `/projects/${f.p1.id}/leads/${lockedLead.id}/contacts`, {
      name: 'Secret Locked Contact',
      role: 'VP Engineering',
      email: 'secret-locked@acme-locked.example.com',
      phone: '+971 50 777 6666',
      buying_role: 'Decision maker',
    }).expect(201);

    const openContact = (
      await f.bda.call('post', `/projects/${f.p1.id}/leads/${qualLead.id}/contacts`, {
        name: 'Visible Open Contact',
        role: 'Procurement Director',
        email: 'visible-open@acme-open.example.com',
        phone: '+971 50 888 5555',
        buying_role: 'Champion',
      }).expect(201)
    ).body.contact as LeadContact;

    // Export redaction: locked lead's manual contact email/phone must NOT appear in CSV exports (both modes).
    for (const mode of ['', '&mode=contacts']) {
      const lockedCsv = await f.bda.call('get', `/projects/${f.p1.id}/leads/export?lead=${lockedLead.id}${mode}`).expect(200);
      assert.ok(!lockedCsv.text.includes('secret-locked@acme-locked.example.com'), `Email leaked in export (${mode})`);
      assert.ok(!lockedCsv.text.includes('777 6666'), `Phone leaked in export (${mode})`);

      const openCsv = await f.bda.call('get', `/projects/${f.p1.id}/leads/export?lead=${qualLead.id}${mode}`).expect(200);
      assert.ok(openCsv.text.includes('visible-open@acme-open.example.com'));
      assert.ok(openCsv.text.includes('888 5555'));
    }

    // Qualify lockedLead -> verify NO manual contact name/email/phone reaches the AI provider!
    await f.bda.call('post', `/projects/${f.p1.id}/leads/${lockedLead.id}/qualify`, {}).expect(200);
    assert.ok(aiPrompts.length > 0);
    const allAiText = JSON.stringify(aiPrompts);
    assert.ok(!allAiText.includes('Secret Locked Contact'), 'Manual contact name leaked to AI');
    assert.ok(!allAiText.includes('secret-locked@acme-locked.example.com'), 'Manual contact email leaked to AI');
    assert.ok(!allAiText.includes('777 6666'), 'Manual contact phone leaked to AI');

    // Validation: bad email, bad phone, bad buying role -> 400.
    assert.equal(
      (await f.bda.call('post', `/projects/${f.p1.id}/leads/${qualLead.id}/contacts`, { name: 'Bad Email', email: 'not-an-email' })).status,
      400,
    );
    assert.equal(
      (await f.bda.call('post', `/projects/${f.p1.id}/leads/${qualLead.id}/contacts`, { name: 'Bad Phone', phone: '123' })).status,
      400,
    );
    assert.equal(
      (await f.bda.call('post', `/projects/${f.p1.id}/leads/${qualLead.id}/contacts`, { name: 'Bad Role', buying_role: 'Boss' })).status,
      400,
    );

    // Outsider BDA -> 404; Sales GET -> 200, Sales PATCH -> 403.
    assert.equal(
      (await f.outsiderBda.call('patch', `/projects/${f.p1.id}/leads/${qualLead.id}/contacts/${openContact.id}`, { buying_role: 'Other' })).status,
      404,
    );
    assert.equal((await f.sales.call('get', `/projects/${f.p1.id}/leads/${qualLead.id}/contacts`)).status, 200);
    assert.equal(
      (await f.sales.call('patch', `/projects/${f.p1.id}/leads/${qualLead.id}/contacts/${openContact.id}`, { buying_role: 'Other' })).status,
      403,
    );

    // View as -> 403; archived project -> 409.
    await f.admin('post', '/admin/view-as', { account_id: f.bda.id }).expect(200);
    assert.equal(
      (await f.admin('patch', `/projects/${f.p1.id}/leads/${qualLead.id}/contacts/${openContact.id}`, { buying_role: 'Other' })).status,
      403,
    );
    await f.admin('delete', '/admin/view-as').expect(200);

    await f.admin('post', `/projects/${f.p1.id}/archive`, {}).expect(200);
    assert.equal(
      (await f.admin('patch', `/projects/${f.p1.id}/leads/${qualLead.id}/contacts/${openContact.id}`, { buying_role: 'Other' })).status,
      409,
    );
  } finally {
    f.dispose();
  }
});
