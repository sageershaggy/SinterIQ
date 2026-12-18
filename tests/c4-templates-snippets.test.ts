import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';

const ORIGIN = 'https://c4-tpl.example.com';
const HOST = 'c4-tpl.example.com';

const noAi: Generate = async () => {
  throw new Error('This test must not call AI.');
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c4-tpl-'));
  const instance = createApp({ dataDir: dir, origin: ORIGIN, runJobs: false, generate: noAi });
  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', HOST)
    .set('Origin', ORIGIN)
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Manager', username: 'mgr', password: 'StrongPassword!1234' });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token);

  async function addUser(name: string, username: string, role: 'researcher' | 'sales', projectIds: number[]) {
    const res = await admin('post', '/users', {
      name,
      username,
      password: 'StrongPassword!1234',
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (projectIds.length) {
      const p = await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(p.status, 200, p.text);
    }
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .send({ username, password: 'StrongPassword!1234' });
    assert.equal(login.status, 200, login.text);
    return { id, call: makeCaller(agent, login.body.csrf_token) };
  }

  const p1 = (await admin('post', '/projects', { name: 'Template Project' })).body;
  const p2 = (await admin('post', '/projects', { name: 'Other Project' })).body;
  const brands = (await admin('get', '/brands')).body as Array<{ id: number; name: string; services: string[] }>;
  const brand = brands[0];

  const bda1 = await addUser('BDA One', 'bda1', 'researcher', [p1.id]);
  const bda2 = await addUser('BDA Two', 'bda2', 'researcher', [p1.id]);
  const outsiderBda = await addUser('Outsider', 'outbda', 'researcher', [p2.id]);
  const sales = await addUser('Sales One', 'sales1', 'sales', [p1.id]);

  const lead = (
    await admin('post', `/projects/${p1.id}/leads`, {
      name: 'Kestrel Pumps GmbH',
      country: 'Germany',
      city: 'Munich',
      industry: 'Industrial Pumps',
      contact_name: 'Clara Becker',
      contact_email: 'clara@kestrel.example',
      contact_phone: '+49 89 5551234',
    })
  ).body;

  return {
    ...instance,
    dir,
    admin,
    bda1,
    bda2,
    outsiderBda,
    sales,
    p1,
    p2,
    brand,
    lead,
    qualifyLead: (leadId: number) => {
      instance.db
        .prepare(
          `INSERT INTO lead_status_events
            (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
           VALUES (?,?,'NEW','QUALIFIED',NULL,'Test','2026-12-01T10:00:00.000Z','person','')`,
        )
        .run(p1.id, leadId);
    },
    dispose() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('template library: metadata, Draft->Approved->Retired workflow, revisions kept readable, availability me/project, role boundaries', async () => {
  const fx = await createFixture();
  try {
    // BDA creates a Draft template available to 'me' (private).
    const bdaPrivate = await fx.bda1.call('post', `/projects/${fx.p1.id}/templates`, {
      name: 'BDA Private Opener',
      brand_id: fx.brand.id,
      purpose: 'first_email',
      service: fx.brand.services[0],
      description: 'Short intro for pump makers',
      subject: 'Question for {{company}}',
      html: '<p>Hello {{contact_first_name|there}}, quick question about {{company}}.</p>',
      availability: 'me',
    });
    assert.equal(bdaPrivate.status, 201, bdaPrivate.text);
    assert.equal(bdaPrivate.body.status, 'DRAFT');
    assert.equal(bdaPrivate.body.revision, 1);
    assert.equal(bdaPrivate.body.availability, 'me');
    assert.equal(bdaPrivate.body.brand_id, fx.brand.id);
    assert.equal(bdaPrivate.body.purpose, 'first_email');
    assert.equal(bdaPrivate.body.service, fx.brand.services[0]);
    assert.equal(bdaPrivate.body.owner_id, fx.bda1.id);

    // Another BDA cannot see bda1's private ('me') template; Sales cannot see Drafts.
    const bda2List = await fx.bda2.call('get', `/projects/${fx.p1.id}/templates`);
    assert.equal(bda2List.status, 200);
    assert.ok(!bda2List.body.templates.some((t: { id: number }) => t.id === bdaPrivate.body.id));

    // BDA creates a project-wide Draft template.
    const projDraft = await fx.bda1.call('post', `/projects/${fx.p1.id}/templates`, {
      name: 'Team First Contact',
      brand_id: fx.brand.id,
      purpose: 'first_email',
      service: fx.brand.services[0],
      subject: 'Note for {{company}}',
      html: '<p>Hi {{contact_first_name|there}}, saw {{company}} in {{city}}.</p>',
      availability: 'project',
    });
    assert.equal(projDraft.status, 201, projDraft.text);
    const tplId = projDraft.body.id as number;

    // BDA cannot approve or retire -> 403. Sales cannot create/approve/retire -> 403.
    assert.equal(
      (await fx.bda1.call('post', `/projects/${fx.p1.id}/templates/${tplId}/approve`)).status,
      403,
    );
    assert.equal(
      (await fx.bda1.call('post', `/projects/${fx.p1.id}/templates/${tplId}/retire`)).status,
      403,
    );
    assert.equal(
      (
        await fx.sales.call('post', `/projects/${fx.p1.id}/templates`, {
          name: 'Sales Attempt',
          purpose: 'reply',
          subject: 'Hi',
          html: '<p>Hello there</p>',
        })
      ).status,
      403,
    );

    // While DRAFT, it does NOT appear in the composer for BDA or Sales.
    const bdaComposerBefore = await fx.bda1.call('get', `/projects/${fx.p1.id}/templates?composer=1`);
    assert.equal(bdaComposerBefore.status, 200);
    assert.ok(!bdaComposerBefore.body.templates.some((t: { id: number }) => t.id === tplId));

    const salesListBefore = await fx.sales.call('get', `/projects/${fx.p1.id}/templates`);
    assert.equal(salesListBefore.status, 200);
    assert.ok(!salesListBefore.body.templates.some((t: { id: number }) => t.id === tplId));

    // Outsider BDA gets 404.
    assert.equal(
      (await fx.outsiderBda.call('get', `/projects/${fx.p1.id}/templates`)).status,
      404,
    );

    // Manager approves the template.
    const approved = await fx.admin('post', `/projects/${fx.p1.id}/templates/${tplId}/approve`);
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.body.status, 'APPROVED');
    assert.equal(approved.body.revision, 1);

    // Now it appears in composer for BDA and Sales!
    const bdaComposerAfter = await fx.bda1.call('get', `/projects/${fx.p1.id}/templates?composer=1`);
    assert.ok(bdaComposerAfter.body.templates.some((t: { id: number }) => t.id === tplId));
    const salesListAfter = await fx.sales.call('get', `/projects/${fx.p1.id}/templates`);
    assert.ok(salesListAfter.body.templates.some((t: { id: number }) => t.id === tplId));

    // BDA cannot edit an Approved template (403).
    assert.equal(
      (
        await fx.bda1.call('put', `/projects/${fx.p1.id}/templates/${tplId}`, {
          name: 'Tampered',
          purpose: 'first_email',
          subject: 'Changed',
          html: '<p>Changed body</p>',
        })
      ).status,
      403,
    );

    // Manager saves an edit to the Approved template -> creates revision 2; revision 1 stays readable!
    const savedV2 = await fx.admin('put', `/projects/${fx.p1.id}/templates/${tplId}`, {
      name: 'Team First Contact v2',
      brand_id: fx.brand.id,
      purpose: 'first_email',
      service: fx.brand.services[0],
      subject: 'Updated note for {{company}}',
      html: '<p>Hello {{contact_first_name|there}}, updated note for {{company}} in {{city}}.</p>',
      availability: 'project',
    });
    assert.equal(savedV2.status, 200, savedV2.text);
    assert.equal(savedV2.body.revision, 2);
    assert.equal(savedV2.body.status, 'APPROVED');

    const revisions = await fx.admin('get', `/projects/${fx.p1.id}/templates/${tplId}/revisions`);
    assert.equal(revisions.status, 200, revisions.text);
    assert.equal(revisions.body.revisions.length, 2);
    const rev1 = revisions.body.revisions.find((r: { revision: number }) => r.revision === 1);
    const rev2 = revisions.body.revisions.find((r: { revision: number }) => r.revision === 2);
    assert.equal(rev1.subject, 'Note for {{company}}');
    assert.equal(rev2.subject, 'Updated note for {{company}}');

    // Manager retires the template -> disappears from composer for BDA and Sales.
    const retired = await fx.admin('post', `/projects/${fx.p1.id}/templates/${tplId}/retire`);
    assert.equal(retired.status, 200, retired.text);
    assert.equal(retired.body.status, 'RETIRED');

    const bdaAfterRetire = await fx.bda1.call('get', `/projects/${fx.p1.id}/templates?composer=1`);
    assert.ok(!bdaAfterRetire.body.templates.some((t: { id: number }) => t.id === tplId));
    const salesAfterRetire = await fx.sales.call('get', `/projects/${fx.p1.id}/templates`);
    assert.ok(!salesAfterRetire.body.templates.some((t: { id: number }) => t.id === tplId));

    // View as is read-only: Manager in View as gets 403 on creating/approving templates.
    const va = await fx.admin('post', '/admin/view-as', { account_id: fx.bda1.id });
    assert.equal(va.status, 200);
    assert.equal(
      (
        await fx.admin('post', `/projects/${fx.p1.id}/templates`, {
          name: 'Blocked in View As',
          purpose: 'first_email',
          subject: 'Hi',
          html: '<p>Hello</p>',
        })
      ).status,
      403,
    );
    await fx.admin('delete', '/admin/view-as');

    // Archived project refuses writes with 409.
    await fx.admin('post', `/projects/${fx.p1.id}/archive`);
    assert.equal(
      (
        await fx.admin('post', `/projects/${fx.p1.id}/templates`, {
          name: 'Blocked Archived',
          purpose: 'first_email',
          subject: 'Hi',
          html: '<p>Hello</p>',
        })
      ).status,
      409,
    );
  } finally {
    fx.dispose();
  }
});

test('template preview: merges chosen company fields, redacts locked contact, and reports exact first-email rule blocks', async () => {
  const fx = await createFixture();
  try {
    // Create and approve a template with a link and > 80 words (violates first-email rules).
    const longWords = Array.from({ length: 85 }, (_, i) => `word${i}`).join(' ');
    const created = await fx.admin('post', `/projects/${fx.p1.id}/templates`, {
      name: 'Rich Follow-up',
      purpose: 'follow_up',
      subject: 'Ideas for {{company}}',
      html: `<p>Hello {{contact_first_name}}, ${longWords} <a href="https://example.org">see case study</a></p>`,
      availability: 'project',
    });
    assert.equal(created.status, 201, created.text);
    const tplId = created.body.id as number;
    await fx.admin('post', `/projects/${fx.p1.id}/templates/${tplId}/approve`);

    // Library list marks first_email_blocked and lists the blocking rules.
    const list = await fx.bda1.call('get', `/projects/${fx.p1.id}/templates?composer=1`);
    const found = list.body.templates.find((t: { id: number }) => t.id === tplId);
    assert.ok(found);
    assert.equal(found.first_email_blocked, true);
    const codes = found.first_email_problems.map((p: { code: string }) => p.code);
    assert.ok(codes.includes('TOO_LONG'), `expected TOO_LONG in ${codes}`);
    assert.ok(codes.includes('LINKS'), `expected LINKS in ${codes}`);

    // Preview on locked (NEW) company: merges company name, redacts contact_email, reports first-email blocks!
    const lockedPreview = await fx.bda1.call(
      'get',
      `/projects/${fx.p1.id}/templates/${tplId}/preview?lead_id=${fx.lead.id}`,
    );
    assert.equal(lockedPreview.status, 200, lockedPreview.text);
    assert.equal(lockedPreview.body.contact_locked, true);
    assert.equal(lockedPreview.body.subject, 'Ideas for Kestrel Pumps GmbH');
    assert.ok(lockedPreview.body.text.includes('Clara'));
    assert.ok(!lockedPreview.body.text.includes('clara@kestrel.example'));
    assert.equal(lockedPreview.body.is_first_email, true);
    assert.equal(lockedPreview.body.first_email_blocked, true);
    assert.ok(lockedPreview.body.first_email_problems.some((p: { code: string }) => p.code === 'LINKS'));
    assert.ok(lockedPreview.body.first_email_problems.some((p: { code: string }) => p.code === 'TOO_LONG'));

    // Qualify the company and check contact_locked becomes false.
    fx.qualifyLead(fx.lead.id);
    const openPreview = await fx.sales.call(
      'get',
      `/projects/${fx.p1.id}/templates/${tplId}/preview?lead_id=${fx.lead.id}`,
    );
    assert.equal(openPreview.status, 200, openPreview.text);
    assert.equal(openPreview.body.contact_locked, false);
  } finally {
    fx.dispose();
  }
});

test('snippets: create, list, edit, delete, private vs project scope, Sales read-only', async () => {
  const fx = await createFixture();
  try {
    // Manager creates a project snippet.
    const s1 = await fx.admin('post', `/projects/${fx.p1.id}/snippets`, {
      shortcut: 'intro',
      title: 'Quick intro',
      body: 'We work with engineering-led teams across Europe.',
      availability: 'project',
    });
    assert.equal(s1.status, 201, s1.text);

    // BDA creates a private snippet ('me').
    const s2 = await fx.bda1.call('post', `/projects/${fx.p1.id}/snippets`, {
      shortcut: 'cal',
      title: 'My quick close',
      body: 'Happy to send a two-minute note if helpful.',
      availability: 'me',
    });
    assert.equal(s2.status, 201, s2.text);

    // BDA1 sees both; BDA2 and Sales see only the project snippet.
    const list1 = await fx.bda1.call('get', `/projects/${fx.p1.id}/snippets`);
    assert.equal(list1.body.snippets.length, 2);
    const list2 = await fx.bda2.call('get', `/projects/${fx.p1.id}/snippets`);
    assert.equal(list2.body.snippets.length, 1);
    assert.equal(list2.body.snippets[0].shortcut, 'intro');
    const listSales = await fx.sales.call('get', `/projects/${fx.p1.id}/snippets`);
    assert.equal(listSales.status, 200);
    assert.equal(listSales.body.snippets.length, 1);

    // Sales cannot create or delete snippets -> 403.
    assert.equal(
      (
        await fx.sales.call('post', `/projects/${fx.p1.id}/snippets`, {
          shortcut: 'nope',
          title: 'Nope',
          body: 'Blocked',
        })
      ).status,
      403,
    );

    // BDA2 cannot edit or delete BDA1's snippet -> 403/404.
    assert.equal(
      (await fx.bda2.call('delete', `/projects/${fx.p1.id}/snippets/${s2.body.id}`)).status,
      403,
    );

    // BDA1 deletes own snippet -> 200.
    assert.equal(
      (await fx.bda1.call('delete', `/projects/${fx.p1.id}/snippets/${s2.body.id}`)).status,
      200,
    );
  } finally {
    fx.dispose();
  }
});

test('3 · legacy templates respect privacy, approval and revision visibility', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const base = '/projects/' + fx.p1.id;
  const doc = {
    name: 'Private example',
    subject: 'Private subject',
    html: '<p>Private proof</p>',
    availability: 'me',
  };
  const tpl = await fx.admin('post', base + '/templates', doc).expect(201);
  await fx.admin('post', base + '/templates/' + tpl.body.id + '/approve').expect(200);
  const bda = fx.bda1.call;
  assert.doesNotMatch((await bda('get', base + '/email/templates')).text, /Private proof/);
  await bda('post', base + '/email/draft-ai/batch', {
    template_id: 'project:' + tpl.body.id,
    lead_ids: [1],
  }).expect(404);
  await fx
    .admin('put', base + '/templates/' + tpl.body.id, {
      ...doc,
      availability: 'project',
      html: '<p>Public claim</p>',
    })
    .expect(200);
  const history = await bda('get', base + '/templates/' + tpl.body.id + '/revisions').expect(200);
  assert.deepEqual(
    history.body.revisions.map((r: { revision: number }) => r.revision),
    [2],
  );
  const legacy = await bda('post', base + '/email/templates', {
    ...doc,
    category: 'outreach',
    availability: 'project',
  }).expect(201);
  assert.equal(legacy.body.status, 'DRAFT');
  assert.doesNotMatch((await bda('get', base + '/templates?composer=1')).text, /Private proof/);
});
