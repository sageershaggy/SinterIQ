import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { LeadContact } from '../shared/research';

const adminPassword = 'Disposable-contacts-admin-2026';
const bdaPassword = 'Disposable-contacts-bda-2026';
const salesPassword = 'Disposable-contacts-sales-2026';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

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

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-contacts-manual-'));
  const origin = 'https://contacts.example.com';
  const host = new URL(origin).host;
  const { app, db } = createApp({ dataDir: dir, origin, generate: noAi });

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

  const p1 = (await admin('post', '/projects', { name: 'Contacts Project', description: 'One' })).body;
  for (const member of [bda, sales]) {
    assert.equal((await admin('put', `/users/${member.id}/projects`, { project_ids: [p1.id] })).status, 200);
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

  return { app, db, admin, bda, outsiderBda, sales, p1, seedLead, dispose };
}

test('1. Manual contacts: add with buying role, marked "Added by <person>", edit, remove, and no personal data in audit log', async () => {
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
    assert.equal(updated.phone, '+971 50 123 4567'); // untouched field preserved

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

test('2. Scraped contacts get optional buying role via PATCH; locked lead edit never erases hidden email/phone', async () => {
  const f = await createFixture();
  try {
    const lockedLead = f.seedLead('ASSIGNED');
    const contactId = Number(
      f.db
        .prepare(
          `INSERT INTO lead_contacts
            (project_id, lead_id, name, name_key, role, role_category, email, phone, profile_url, source_url, source_kind, evidence, created_at, created_by)
           VALUES (?, ?, 'Tariq Engineer', 'tariqengineer', 'Head of Engineering', 'engineering', 'tariq@acme.example.com', '+971 55 999 8888', '', 'https://acme.example.com/team', 'website', 'Tariq Engineer, Head of Engineering.', ?, 'Research')`,
        )
        .run(f.p1.id, lockedLead.id, new Date().toISOString()).lastInsertRowid,
    );

    // Locked GET redacts email and phone, buying_role is null initially.
    const before = (await f.bda.call('get', `/projects/${f.p1.id}/leads/${lockedLead.id}/contacts`)).body as LeadContact[];
    assert.equal(before[0].email, '');
    assert.equal(before[0].phone, '');
    assert.equal(before[0].locked, true);
    assert.equal(before[0].buying_role, null);

    // Tagging buying_role and sending blank email/phone (as a locked UI form would) preserves hidden values!
    const patched = await f.bda.call('patch', `/projects/${f.p1.id}/leads/${lockedLead.id}/contacts/${contactId}`, {
      buying_role: 'Technical',
      email: '',
      phone: '',
    });
    assert.equal(patched.status, 200, patched.text);
    assert.equal((patched.body.contact as LeadContact).buying_role, 'Technical');
    assert.equal((patched.body.contact as LeadContact).email, ''); // still redacted in response

    const raw = f.db
      .prepare('SELECT email, phone, buying_role FROM lead_contacts WHERE id = ?')
      .get(contactId) as { email: string; phone: string; buying_role: string | null };
    assert.equal(raw.email, 'tariq@acme.example.com');
    assert.equal(raw.phone, '+971 55 999 8888');
    assert.equal(raw.buying_role, 'Technical');
  } finally {
    f.dispose();
  }
});

test('3. Contacts validation, role access, View as (403) and archived project (409)', async () => {
  const f = await createFixture();
  try {
    const lead = f.seedLead('QUALIFIED');

    // Validation: bad email, bad phone, bad buying role -> 400.
    const badEmail = await f.bda.call('post', `/projects/${f.p1.id}/leads/${lead.id}/contacts`, {
      name: 'Bad Email',
      email: 'not-an-email',
    });
    assert.equal(badEmail.status, 400, badEmail.text);

    const badPhone = await f.bda.call('post', `/projects/${f.p1.id}/leads/${lead.id}/contacts`, {
      name: 'Bad Phone',
      phone: '123',
    });
    assert.equal(badPhone.status, 400, badPhone.text);

    const badRole = await f.bda.call('post', `/projects/${f.p1.id}/leads/${lead.id}/contacts`, {
      name: 'Bad Role',
      buying_role: 'Boss',
    });
    assert.equal(badRole.status, 400, badRole.text);

    // Valid add for subsequent checks.
    const ok = await f.bda.call('post', `/projects/${f.p1.id}/leads/${lead.id}/contacts`, {
      name: 'Omar Champion',
      buying_role: 'Champion',
    });
    assert.equal(ok.status, 201, ok.text);
    const contactId = (ok.body.contact as LeadContact).id;

    // Outsider BDA gets 404.
    const outsider = await f.outsiderBda.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/contacts/${contactId}`, {
      buying_role: 'Gatekeeper',
    });
    assert.equal(outsider.status, 404, outsider.text);

    // Sales cannot mutate contacts (existing salesGuard rule: 403), can GET (200).
    assert.equal((await f.sales.call('get', `/projects/${f.p1.id}/leads/${lead.id}/contacts`)).status, 200);
    assert.equal(
      (await f.sales.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/contacts/${contactId}`, { buying_role: 'Other' })).status,
      403,
    );

    // View as blocks POST/PATCH/DELETE with 403.
    await f.admin('post', '/admin/view-as', { account_id: f.bda.id }).expect(200);
    assert.equal(
      (await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/contacts/${contactId}`, { buying_role: 'Other' })).status,
      403,
    );
    await f.admin('delete', '/admin/view-as').expect(200);

    // Archived project blocks POST/PATCH/DELETE with 409.
    await f.admin('post', `/projects/${f.p1.id}/archive`, {}).expect(200);
    assert.equal(
      (await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/contacts/${contactId}`, { buying_role: 'Other' })).status,
      409,
    );
  } finally {
    f.dispose();
  }
});
