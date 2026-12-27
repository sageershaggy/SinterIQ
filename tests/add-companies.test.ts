import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { currentStage } from '../server/stages';
import type { Generate } from '../server/ai';
import type { ImportPreview } from '../shared/lead-import';
import type { Role } from '../shared/roles';
import type { TeamActivityRow } from '../shared/team-activity';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;

const adminPassword = 'Disposable-intake-admin-2026';
const memberPassword = 'Disposable-intake-member-2026';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface Caller {
  id: number;
  name: string;
  call: (method: HttpMethod, url: string, body?: object) => request.Test;
  upload: (url: string, csv: string, fields?: Record<string, string>) => request.Test;
}

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-add-companies-'));
  const instance = createApp({ dataDir: dir, generate: noAi });

  const makeCaller = (
    id: number,
    name: string,
    agent: ReturnType<typeof request.agent>,
    csrf: string,
  ): Caller => ({
    id,
    name,
    call: (method: HttpMethod, url: string, body?: object) => {
      const r = agent[method]('/api' + url)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    },
    upload: (url: string, csv: string, fields: Record<string, string> = {}) => {
      const r = agent
        .post('/api' + url)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      for (const [k, v] of Object.entries(fields)) r.field(k, v);
      return r.attach('file', Buffer.from(csv), 'companies.csv');
    },
  });

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Sageer Manager',
      username: 'intake-admin',
      password: adminPassword,
    });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(
    setup.body.user.id as number,
    'Sageer Manager',
    adminAgent,
    setup.body.csrf_token as string,
  );

  const projectRes = await admin.call('post', '/projects', { name: 'Alpha Project' });
  assert.equal(projectRes.status, 201, projectRes.text);
  const projectId = projectRes.body.id as number;

  const otherProjectRes = await admin.call('post', '/projects', { name: 'Beta Project' });
  assert.equal(otherProjectRes.status, 201, otherProjectRes.text);
  const otherProjectId = otherProjectRes.body.id as number;

  async function createUser(
    username: string,
    name: string,
    role: Role,
    projectIds: number[] = [projectId],
  ): Promise<Caller> {
    const res = await admin.call('post', '/users', {
      name,
      username,
      password: memberPassword,
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (projectIds.length > 0 && role !== 'admin') {
      const grant = await admin.call('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(grant.status, 200, grant.text);
    }
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send({ username, password: memberPassword });
    assert.equal(login.status, 200, login.text);
    return makeCaller(id, name, agent, login.body.csrf_token as string);
  }

  function dispose() {
    instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return {
    ...instance,
    admin,
    projectId,
    otherProjectId,
    createUser,
    dispose,
  };
}

test('1. Upload preview marks missing fields per row and counts new rows only', async () => {
  const f = await createFixture();
  try {
    // Seed an existing lead in the project so row 4 is a duplicate.
    const existing = await f.admin.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Existing Corp',
      website: 'https://existing.example',
    });
    assert.equal(existing.status, 201, existing.text);

    // 5 rows:
    // Row 2: complete new company (also repeated by row 5)
    // Row 3: new company missing email (has phone)
    // Row 4: new company missing phone (has email)
    // Row 5: existing lead (duplicate, also missing email & phone — must NOT count in missing_counts)
    // Row 6: repeat of row 2 (missing email & phone — must NOT count in missing_counts)
    const csv = [
      'name,website,contact_name,contact_email,contact_phone',
      'Kestrel Pumps,https://kestrel.example,Nadia Saleh,nadia@kestrel.example,+971 4 555 0101',
      'Desert Solar,https://desertsolar.example,Omar Ali,,+971 4 555 0102',
      'Harbor Valves,https://harborvalves.example,,info@harborvalves.example,',
      'Existing Corp,https://existing.example,,,',
      'Kestrel Pumps,https://kestrel.example,,,',
    ].join('\n');

    const res = await f.admin.upload(`/projects/${f.projectId}/leads/import/preview`, csv);
    assert.equal(res.status, 200, res.text);
    const preview = res.body as ImportPreview;

    assert.equal(preview.rows.length, 5);
    assert.deepEqual(preview.rows[0].missing, []);
    // Preview shows the uploader's own phone number.
    assert.equal(preview.rows[0].lead.contact_phone, '+971 4 555 0101');
    assert.deepEqual(preview.rows[1].missing, ['contact_email']);
    assert.deepEqual(preview.rows[2].missing, ['contact_name', 'contact_phone']);
    assert.ok(preview.rows[3].duplicate, 'row 5 should match existing lead');
    assert.equal(preview.rows[3].duplicate?.stage, 'NEW');
    assert.equal(preview.rows[4].repeat_of, 2, 'row 6 should repeat row 2');

    // Only new (non-duplicate, non-repeat) rows counted.
    assert.deepEqual(preview.missing_counts, { contact_email: 1, contact_phone: 1 });
  } finally {
    f.dispose();
  }
});

test('2. Importing chosen rows with list_name sets intake on created leads only and preserves duplicates', async () => {
  const f = await createFixture();
  try {
    // Existing lead with a qualification score/status and its own intake values.
    const existing = await f.admin.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Existing Valve Co',
      country: 'UAE',
      contact_phone: '+971 4 555 0199',
      intake: { channel: 'inquiry', way: 'phone', ask: 'Needs quote' },
    });
    assert.equal(existing.status, 201, existing.text);
    const existingId = existing.body.id as number;
    f.db
      .prepare("UPDATE leads SET status='QUALIFIED', score=82 WHERE id=? AND project_id=?")
      .run(existingId, f.projectId);

    const res = await f.admin.call('post', `/projects/${f.projectId}/leads/import/rows`, {
      list_name: 'GCC IT Channel Distributors',
      on_duplicate: 'update',
      leads: [
        { name: 'New Horizon Tech', country: 'UAE', contact_email: 'sales@newhorizon.example' },
        { name: 'Existing Valve Co', industry: 'Industrial Valves' },
      ],
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.created, 1);
    assert.equal(res.body.updated, 1);

    const createdRow = f.db
      .prepare(
        'SELECT created_via, intake_channel, intake_detail FROM leads WHERE id=? AND project_id=?',
      )
      .get(res.body.created_ids[0], f.projectId) as {
      created_via: string;
      intake_channel: string;
      intake_detail: string;
    };
    assert.equal(createdRow.created_via, 'import');
    assert.equal(createdRow.intake_channel, 'database');
    assert.equal(createdRow.intake_detail, 'GCC IT Channel Distributors');

    const dupRow = f.db
      .prepare(
        'SELECT status, score, intake_channel, intake_detail, industry FROM leads WHERE id=? AND project_id=?',
      )
      .get(existingId, f.projectId) as {
      status: string;
      score: number;
      intake_channel: string;
      intake_detail: string;
      industry: string;
    };
    assert.equal(dupRow.status, 'QUALIFIED');
    assert.equal(dupRow.score, 82);
    assert.equal(dupRow.intake_channel, 'inquiry');
    assert.equal(dupRow.intake_detail, 'Phone call');
    assert.equal(dupRow.industry, 'Industrial Valves');
  } finally {
    f.dispose();
  }
});

test('3. Missing or blank list_name on /import/rows returns 400 and imports nothing', async () => {
  const f = await createFixture();
  try {
    const missing = await f.admin.call('post', `/projects/${f.projectId}/leads/import/rows`, {
      leads: [{ name: 'No List Co' }],
    });
    assert.equal(missing.status, 400, missing.text);

    const blank = await f.admin.call('post', `/projects/${f.projectId}/leads/import/rows`, {
      list_name: '  \t\n\x00  ',
      leads: [{ name: 'Blank List Co' }],
    });
    assert.equal(blank.status, 400, blank.text);

    const count = (
      f.db.prepare('SELECT COUNT(*) n FROM leads WHERE project_id=?').get(f.projectId) as {
        n: number;
      }
    ).n;
    assert.equal(count, 0);
  } finally {
    f.dispose();
  }
});

test('4. GET /import/lists returns distinct database names for this project only, newest first', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('shahmin', 'Shahmin', 'researcher', [f.projectId]);

    assert.equal(
      (
        await f.admin.call('post', `/projects/${f.projectId}/leads/import/rows`, {
          list_name: 'First Database',
          leads: [{ name: 'Alpha 1' }],
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await f.admin.call('post', `/projects/${f.projectId}/leads/import/rows`, {
          list_name: 'Second Database',
          leads: [{ name: 'Alpha 2' }],
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await f.admin.call('post', `/projects/${f.projectId}/leads/import/rows`, {
          list_name: 'First Database',
          leads: [{ name: 'Alpha 3' }],
        })
      ).status,
      200,
    );
    // Another project's list name must never leak here.
    assert.equal(
      (
        await f.admin.call('post', `/projects/${f.otherProjectId}/leads/import/rows`, {
          list_name: 'Secret Other Project DB',
          leads: [{ name: 'Beta 1' }],
        })
      ).status,
      200,
    );

    const res = await bda.call('get', `/projects/${f.projectId}/leads/import/lists`);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.lists, ['First Database', 'Second Database']);

    // Unassigned project -> 404 for BDA.
    const other = await bda.call('get', `/projects/${f.otherProjectId}/leads/import/lists`);
    assert.equal(other.status, 404);
  } finally {
    f.dispose();
  }
});

test('5. Manager assigns on upload (one BDA, unassigned, or share evenly) and moves assigned leads to ASSIGNED', async () => {
  const f = await createFixture();
  try {
    const asma = await f.createUser('asma', 'Asma', 'researcher');
    const shahmin = await f.createUser('shahmin', 'Shahmin', 'researcher');

    // Assign to one BDA.
    const assignedRes = await f.admin.call('post', `/projects/${f.projectId}/leads/import/rows`, {
      list_name: 'Gulf List',
      assign_to: shahmin.id,
      leads: [{ name: 'Assigned One' }, { name: 'Assigned Two' }],
    });
    assert.equal(assignedRes.status, 200, assignedRes.text);
    assert.equal(assignedRes.body.created, 2);
    for (const id of assignedRes.body.created_ids as number[]) {
      const row = f.db
        .prepare('SELECT assigned_to FROM leads WHERE id=? AND project_id=?')
        .get(id, f.projectId) as { assigned_to: number | null };
      assert.equal(row.assigned_to, shahmin.id);
      assert.equal(currentStage(f.db, f.projectId, id), 'ASSIGNED');
    }
    assert.deepEqual(assignedRes.body.assigned_by_person, [
      { account_id: shahmin.id, name: 'Shahmin', count: 2 },
    ]);

    // Without assign_to -> stage NEW, no owner.
    const unassignedRes = await f.admin.call('post', `/projects/${f.projectId}/leads/import/rows`, {
      list_name: 'Unassigned List',
      leads: [{ name: 'No Owner Co' }],
    });
    assert.equal(unassignedRes.status, 200, unassignedRes.text);
    const noOwnerId = unassignedRes.body.created_ids[0] as number;
    const noOwnerRow = f.db
      .prepare('SELECT assigned_to FROM leads WHERE id=? AND project_id=?')
      .get(noOwnerId, f.projectId) as { assigned_to: number | null };
    assert.equal(noOwnerRow.assigned_to, null);
    assert.equal(currentStage(f.db, f.projectId, noOwnerId), 'NEW');

    // Share evenly via task 1.5's shareEvenly: Shahmin currently has 2 open ASSIGNED, Asma has 0.
    // Uploading 4 companies should give Asma 3 (loads 0->1, 1->2, tie 2->3) and Shahmin 1 (2->3).
    const evenRes = await f.admin.call('post', `/projects/${f.projectId}/leads/import/rows`, {
      list_name: 'Shared List',
      assign_mode: 'even',
      leads: [
        { name: 'Even Co 1' },
        { name: 'Even Co 2' },
        { name: 'Even Co 3' },
        { name: 'Even Co 4' },
      ],
    });
    assert.equal(evenRes.status, 200, evenRes.text);
    assert.deepEqual(evenRes.body.assigned_by_person, []);
    for (const id of evenRes.body.created_ids as number[]) {
      assert.equal(currentStage(f.db, f.projectId, id), 'NEW');
      assert.equal(f.db.prepare('SELECT assigned_to FROM leads WHERE project_id=? AND id=?')
        .pluck().get(f.projectId, id), null);
    }
    // A Manager can still hand these companies to the team for repair.
    const manual = await f.admin.call('post', `/projects/${f.projectId}/leads/assign`, {
      ids: evenRes.body.created_ids, mode: 'even',
    });
    assert.equal(manual.status, 200, manual.text);
    const owners = (evenRes.body.created_ids as number[]).map((id) => {
      assert.equal(currentStage(f.db, f.projectId, id), 'ASSIGNED');
      return (
        f.db
          .prepare('SELECT assigned_to FROM leads WHERE id=? AND project_id=?')
          .get(id, f.projectId) as { assigned_to: number }
      ).assigned_to;
    });
    assert.equal(owners.filter((id) => id === asma.id).length, 3);
    assert.equal(owners.filter((id) => id === shahmin.id).length, 1);
  } finally {
    f.dispose();
  }
});

test('6. BDA cannot assign on upload (403); Sales cannot call any import route (403)', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('bda-one', 'BDA One', 'researcher');
    const sales = await f.createUser('sales-one', 'Sales One', 'sales');

    const bdaAssign = await bda.call('post', `/projects/${f.projectId}/leads/import/rows`, {
      list_name: 'BDA List',
      assign_to: bda.id,
      leads: [{ name: 'Blocked Co' }],
    });
    assert.equal(bdaAssign.status, 403, bdaAssign.text);

    const bdaEven = await bda.call('post', `/projects/${f.projectId}/leads/import/rows`, {
      list_name: 'BDA List',
      assign_mode: 'even',
      leads: [{ name: 'Blocked Even Co' }],
    });
    assert.equal(bdaEven.status, 403, bdaEven.text);

    // Sales is refused on every import route.
    assert.equal(
      (await sales.upload(`/projects/${f.projectId}/leads/import/preview`, 'name\nTest Co')).status,
      403,
    );
    assert.equal(
      (
        await sales.call('post', `/projects/${f.projectId}/leads/import/screen`, {
          rows: [{ name: 'Test Co' }],
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await sales.call('post', `/projects/${f.projectId}/leads/import/rows`, {
          list_name: 'Sales List',
          leads: [{ name: 'Test Co' }],
        })
      ).status,
      403,
    );
    assert.equal(
      (await sales.upload(`/projects/${f.projectId}/leads/import`, 'name\nTest Co')).status,
      403,
    );
    assert.equal(
      (await sales.call('get', `/projects/${f.projectId}/leads/import/lists`)).status,
      403,
    );
  } finally {
    f.dispose();
  }
});

test('7. Inquiry by a BDA with only a phone saves inquiry metadata, ask as first comment, stage NEW', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('shahmin', 'Shahmin', 'researcher');
    const askText = 'Looking for 200 hybrid ceramic bearings for cleanroom pumps.';

    const res = await bda.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Bayside Clinic',
      contact_name: 'Dr. Leila Farhat',
      contact_phone: '+971 4 555 0141',
      city: 'Dubai',
      intake: { channel: 'inquiry', way: 'phone', ask: askText },
    });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.created_via, 'inquiry');
    assert.equal(res.body.intake_channel, 'inquiry');
    assert.equal(res.body.intake_detail, 'Phone call');
    assert.equal(res.body.stage, 'NEW');
    assert.equal(res.body.assigned_to, null);

    // Ask saved as first comment by the BDA, and NOT in audit_events.
    const crm = await bda.call('get', `/projects/${f.projectId}/leads/${res.body.id}/crm`);
    assert.equal(crm.status, 200, crm.text);
    assert.equal(crm.body.comments.length, 1);
    assert.equal(crm.body.comments[0].body, askText);
    assert.equal(crm.body.comments[0].author, 'Shahmin');

    const leaked = f.db
      .prepare('SELECT COUNT(*) n FROM audit_events WHERE detail LIKE ?')
      .get('%cleanroom pumps%') as { n: number };
    assert.equal(leaked.n, 0, 'comment text must stay out of audit_events');
  } finally {
    f.dispose();
  }
});

test('8. Inquiry with neither phone nor email returns 400 and saves nothing', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('shahmin', 'Shahmin', 'researcher');

    const res = await bda.call('post', `/projects/${f.projectId}/leads`, {
      name: 'No Contact Clinic',
      contact_name: 'Someone',
      intake: { channel: 'inquiry', way: 'email', ask: 'Please reach out' },
    });
    assert.equal(res.status, 400, res.text);
    assert.match(String(res.body.error || ''), /Write a phone number or an email address\./);

    const leadsCount = (f.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n;
    const commentsCount = (
      f.db.prepare('SELECT COUNT(*) n FROM lead_comments').get() as { n: number }
    ).n;
    assert.equal(leadsCount, 0);
    assert.equal(commentsCount, 0);
  } finally {
    f.dispose();
  }
});

test('9. Inquiry by a BDA: assign_to self -> ASSIGNED; assign_to another BDA -> 403 and nothing saved', async () => {
  const f = await createFixture();
  try {
    const shahmin = await f.createUser('shahmin', 'Shahmin', 'researcher');
    const asma = await f.createUser('asma', 'Asma', 'researcher');

    const selfRes = await shahmin.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Self Assigned Co',
      contact_email: 'owner@selfassigned.example',
      intake: { channel: 'inquiry', way: 'email', ask: 'Website redesign' },
      assign_to: shahmin.id,
    });
    assert.equal(selfRes.status, 201, selfRes.text);
    assert.equal(selfRes.body.assigned_to, shahmin.id);
    assert.equal(selfRes.body.stage, 'ASSIGNED');
    assert.equal(selfRes.body.intake_detail, 'Email');

    const otherRes = await shahmin.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Forbidden Assign Co',
      contact_email: 'owner@forbidden.example',
      intake: { channel: 'inquiry', way: 'hand', ask: 'Met at trade show' },
      assign_to: asma.id,
    });
    assert.equal(otherRes.status, 403, otherRes.text);

    const found = f.db
      .prepare('SELECT id FROM leads WHERE name=?')
      .get('Forbidden Assign Co');
    assert.equal(found, undefined, 'refused inquiry must save nothing');
  } finally {
    f.dispose();
  }
});

test('10. Inquiry by Manager: assign_to BDA -> ASSIGNED; assign_to Sales -> 400 and nothing saved', async () => {
  const f = await createFixture();
  try {
    const asma = await f.createUser('asma', 'Asma', 'researcher');
    const omar = await f.createUser('omar', 'Omar', 'sales');

    const okRes = await f.admin.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Manager Inquiry Co',
      contact_phone: '+971 4 555 0188',
      intake: { channel: 'inquiry', way: 'hand', ask: 'Referral from partner' },
      assign_to: asma.id,
    });
    assert.equal(okRes.status, 201, okRes.text);
    assert.equal(okRes.body.assigned_to, asma.id);
    assert.equal(okRes.body.stage, 'ASSIGNED');
    assert.equal(okRes.body.intake_detail, 'By hand');

    const salesTarget = await f.admin.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Bad Sales Owner Co',
      contact_phone: '+971 4 555 0189',
      intake: { channel: 'inquiry', way: 'phone', ask: 'Call back' },
      assign_to: omar.id,
    });
    assert.equal(salesTarget.status, 400, salesTarget.text);

    const found = f.db
      .prepare('SELECT id FROM leads WHERE name=?')
      .get('Bad Sales Owner Co');
    assert.equal(found, undefined, 'refused inquiry must save nothing');
  } finally {
    f.dispose();
  }
});

test('11. Inquiry by Sales -> 201 with no owner and stage NEW; with assign_to -> 403', async () => {
  const f = await createFixture();
  try {
    const asma = await f.createUser('asma', 'Asma', 'researcher');
    const omar = await f.createUser('omar', 'Omar', 'sales');

    const okRes = await omar.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Sales Inquiry Co',
      contact_phone: '+971 4 555 0155',
      intake: { channel: 'inquiry', way: 'phone', ask: 'Asked about lead engine' },
    });
    assert.equal(okRes.status, 201, okRes.text);
    assert.equal(okRes.body.assigned_to, null);
    assert.equal(okRes.body.stage, 'NEW');
    assert.equal(okRes.body.created_via, 'inquiry');

    const forbidden = await omar.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Sales Assign Attempt Co',
      contact_phone: '+971 4 555 0156',
      intake: { channel: 'inquiry', way: 'phone', ask: 'Should fail' },
      assign_to: asma.id,
    });
    assert.equal(forbidden.status, 403, forbidden.text);
    assert.match(String(forbidden.body.error || ''), /Sales cannot assign companies\./);
    assert.equal(
      f.db.prepare('SELECT id FROM leads WHERE name=?').get('Sales Assign Attempt Co'),
      undefined,
    );
  } finally {
    f.dispose();
  }
});

test('12. A New inquiry shows phone and email to the BDA and only presence flags to Sales', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('shahmin', 'Shahmin', 'researcher');
    const res = await bda.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Redacted Inquiry Co',
      contact_name: 'Nadia Saleh',
      contact_phone: '+971 2 555 0178',
      contact_email: 'nadia@redacted.example',
      intake: { channel: 'inquiry', way: 'phone', ask: '' },
    });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.stage, 'NEW');
    assert.equal(res.body.contact_locked, false);
    assert.equal(res.body.contact_phone, '+971 2 555 0178');
    assert.equal(res.body.contact_email, 'nadia@redacted.example');
    assert.equal(res.body.has_contact_phone, true);
    assert.equal(res.body.has_contact_email, true);
    const sales = await f.createUser('omar', 'Omar', 'sales');
    const hidden = await sales.call('get', `/projects/${f.projectId}/leads/${res.body.id}`);
    assert.equal(hidden.status, 200, hidden.text);
    assert.equal(hidden.body.contact_locked, true);
    assert.equal(hidden.body.contact_phone, '');
    assert.equal(hidden.body.contact_email, '');
    assert.equal(hidden.body.has_contact_phone, true);
    assert.equal(hidden.body.has_contact_email, true);
  } finally {
    f.dispose();
  }
});

test('13. Duplicate inquiry returns 409 with existing_id and creates no comment', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('shahmin', 'Shahmin', 'researcher');
    const first = await bda.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Coral Reef Dental',
      contact_phone: '+971 2 555 0178',
    });
    assert.equal(first.status, 201, first.text);

    const dup = await bda.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Coral Reef Dental',
      contact_phone: '+971 2 555 0199',
      intake: { channel: 'inquiry', way: 'phone', ask: 'Duplicate ask must not be saved' },
    });
    assert.equal(dup.status, 409, dup.text);
    assert.equal(dup.body.existing_id, first.body.id);

    const comments = (
      f.db
        .prepare('SELECT COUNT(*) n FROM lead_comments WHERE lead_id=?')
        .get(first.body.id) as { n: number }
    ).n;
    assert.equal(comments, 0);
  } finally {
    f.dispose();
  }
});

test('14. Team activity counts the inquiry under inquiry', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('shahmin', 'Shahmin', 'researcher');
    const created = await bda.call('post', `/projects/${f.projectId}/leads`, {
      name: 'Activity Inquiry Co',
      contact_email: 'hello@activity.example',
      intake: { channel: 'inquiry', way: 'email', ask: 'Need info' },
    });
    assert.equal(created.status, 201, created.text);

    const res = await f.admin.call('get', `/admin/team-activity?project_id=${f.projectId}`);
    assert.equal(res.status, 200, res.text);
    const rows = res.body as TeamActivityRow[];
    const row = rows.find((r) => r.account_id === bda.id);
    assert.ok(row, 'expected BDA row in team activity');
    assert.equal(row.created.inquiry, 1);
    assert.equal(row.created.manual, 0);
  } finally {
    f.dispose();
  }
});

test('15. Unassigned project returns 404 for BDA and Sales on POST /leads', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('shahmin', 'Shahmin', 'researcher', [f.projectId]);
    const sales = await f.createUser('omar', 'Omar', 'sales', [f.projectId]);

    const bdaRes = await bda.call('post', `/projects/${f.otherProjectId}/leads`, {
      name: 'Other Project Co',
      contact_phone: '+971 4 555 0100',
      intake: { channel: 'inquiry', way: 'phone', ask: 'Test' },
    });
    assert.equal(bdaRes.status, 404, bdaRes.text);

    const salesRes = await sales.call('post', `/projects/${f.otherProjectId}/leads`, {
      name: 'Other Project Sales Co',
      contact_phone: '+971 4 555 0101',
      intake: { channel: 'inquiry', way: 'phone', ask: 'Test' },
    });
    assert.equal(salesRes.status, 404, salesRes.text);
  } finally {
    f.dispose();
  }
});
