import { confirmAddress, approveSteps } from './send-gate-fixture';
import { confirmedBatch } from './qualification-mail';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { openDatabase } from '../server/database';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';
import type { ReadInbox } from '../server/imap';
import { isAdChannel } from '../shared/campaigns';
import type { Funnel } from '../shared/funnels';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import { VIEW_AS_READ_ONLY_ERROR } from '../shared/view-as';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;

const ORIGIN = 'https://archive.example.com';
const HOST = new URL(ORIGIN).host;

const qualifyAi: Generate = async (_config, system, input) => {
  if (system.includes('candidate official website domains')) return { domains: [] };
  if (system.includes('extract company facts')) return { fields: [], notes: [] };
  const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
  if (!snapshot) return {};
  return {
    decision: 'QUALIFIED',
    score: 90,
    confidence: 90,
    summary: 'Manufactures industrial pumps with an engineering team.',
    criteria: snapshot.rubric.criteria.map((criterion) => ({
      criterion,
      outcome: 'MATCH',
      evidence: 'The website confirms industrial pump manufacturing.',
      source_ids: ['E2'],
    })),
    exclusions: snapshot.rubric.exclusions.map((criterion) => ({
      criterion,
      outcome: 'NO_MATCH',
      evidence: 'The website confirms it buys third-party bearings.',
      source_ids: ['E2'],
    })),
    gaps: [],
    next_steps: ['Reach out to engineering.'],
  };
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', HOST)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

async function createFixture(options?: {
  clock?: () => number;
  readInbox?: ReadInbox;
  fetchWebsite?: (url: string) => Promise<{ url: string; content: string; truncated: boolean }>;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-project-archive-'));
  let nowMs = Date.UTC(2026, 6, 15, 10, 0, 0);
  const messages: Parameters<Send>[1][] = [];
  const polls: string[] = [];
  const fetches: string[] = [];
  const instance = createApp({
    dataDir: dir,
    origin: ORIGIN,
    runJobs: false,
    haltPollMs: 15,
    stopGraceMs: 2000,
    clock: options?.clock ?? (() => nowMs),
    generate: qualifyAi,
    fetchWebsite:
      options?.fetchWebsite ??
      (async (url) => {
        fetches.push(url);
        return {
          url,
          content:
            'Industrial pump manufacturer with in-house engineering team. Buys third-party bearings.',
          truncated: false,
        };
      }),
    sendMail: async (_config, message) => {
      message.beforeSend?.();
      messages.push(message);
    },
    readInbox:
      options?.readInbox ??
      (async (config) => {
        polls.push(config.username);
        return { uid_validity: '1', last_uid: 0, messages: [] };
      }),
  });

  const adminAgent = request.agent(instance.app);
  const setup = await makeCaller(adminAgent, '')('post', '/auth/setup', {
    name: 'Archive Manager',
    username: 'archive-manager',
    password: 'Disposable-archive-admin-2026!',
  });
  assert.equal(setup.status, 201, setup.text);
  const adminCsrf = setup.body.csrf_token as string;
  const admin = makeCaller(adminAgent, adminCsrf);

  async function createUser(
    name: string,
    username: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[] = [],
  ) {
    const password = `Disposable-${username}-2026!`;
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (projectIds.length) {
      const assigned = await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(assigned.status, 200, assigned.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCaller(agent, '')('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id,
      username,
      role,
      call: makeCaller(agent, login.body.csrf_token as string),
    };
  }

  async function publishProject(name: string) {
    const created = await admin('post', '/projects', {
      name,
      description: 'Pump research project.',
      website: 'https://example.org',
    });
    assert.equal(created.status, 201, created.text);
    let project = created.body as Project;
    const note = await admin('post', `/projects/${project.id}/sources`, {
      revision: project.revision,
      title: 'Training brief',
      content: 'Find industrial pump manufacturers with engineering teams. Exclude bearing makers.',
    });
    assert.equal(note.status, 201, note.text);
    project = (await admin('get', `/projects/${project.id}`)).body.project as Project;
    const site = await admin('post', `/projects/${project.id}/sources/website`, {
      revision: project.revision,
      url: 'https://example.org',
    });
    assert.equal(site.status, 201, site.text);
    project = (await admin('get', `/projects/${project.id}`)).body.project as Project;
    const saved = await admin('put', `/projects/${project.id}/training/rubric`, {
      revision: project.revision,
      rubric: {
        summary: 'Find industrial pump manufacturers with engineering teams.',
        criteria: ['Manufactures industrial pumps'],
        exclusions: ['Manufactures bearings'],
        questions: [],
      },
    });
    assert.equal(saved.status, 200, saved.text);
    const published = await admin('post', `/projects/${project.id}/training/publish`, {
      revision: saved.body.revision,
    });
    assert.equal(published.status, 200, published.text);
    return published.body as Project;
  }

  async function configureMailbox(projectId: number) {
    const saved = await admin('put', `/projects/${projectId}/mailbox/email`, {
      host: '8.8.8.8',
      port: 587,
      username: 'outreach@example.com',
      password: 'fake-smtp-password',
      from_email: 'outreach@example.com',
      from_name: 'IMT Outreach',
      signature: 'IMT Outreach\nOffice 12, Dubai Media City, Dubai',
      copy_to: 'copy@example.com',
    });
    assert.equal(saved.status, 200, saved.text);
  }

  async function addQualifiedLead(projectId: number, name: string, email: string) {
    const created = await admin('post', `/projects/${projectId}/leads`, {
      name,
      website: 'https://pumps.example',
      contact_email: email,
    });
    assert.equal(created.status, 201, created.text);
    const leadId = created.body.id as number;
    confirmAddress(instance.db, projectId, leadId);
    const qual = await admin('post', `/projects/${projectId}/leads/${leadId}/qualify`, {});
    assert.equal(qual.status, 200, qual.text);
    const decided = await admin('post', `/projects/${projectId}/leads/decision`, {
      ids: [leadId],
      decision: 'QUALIFIED',
    });
    assert.equal(decided.status, 200, decided.text);
    return (await admin('get', `/projects/${projectId}/leads/${leadId}`)).body as Lead;
  }

  return {
    ...instance,
    dir,
    admin,
    adminAgent,
    messages,
    polls,
    fetches,
    advance(ms: number) {
      nowMs += ms;
    },
    createUser,
    publishProject,
    configureMailbox,
    addQualifiedLead,
    dispose() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('1. Manager archives a project: hidden from GET /api/projects, returned with include_archived=1 for Manager only', async () => {
  const f = await createFixture();
  try {
    const project = (await f.admin('post', '/projects', { name: 'Legacy Line' })).body as Project;
    const active = (await f.admin('post', '/projects', { name: 'Active Line' })).body as Project;
    const bda = await f.createUser('Archive BDA', 'arch-bda', 'researcher', [project.id, active.id]);
    const sales = await f.createUser('Archive Sales', 'arch-sales', 'sales', [project.id, active.id]);

    const archived = await f.admin('post', `/projects/${project.id}/archive`, {});
    assert.equal(archived.status, 200, archived.text);
    assert.ok(archived.body.archived_at, 'archived_at is populated');
    assert.equal(archived.body.archived_by, 'Archive Manager');

    // Numeric spellings accepted by project routes must share the same archive guard.
    const write = await f.admin('post', '/projects/0' + project.id + '/leads', { name: 'Archived test' });
    assert.equal(write.status, 409, write.text);
    assert.equal(write.body.error, 'This project is archived. Restore it first.');

    // Duplicate archive is refused with 409; missing project is 404.
    assert.equal((await f.admin('post', `/projects/${project.id}/archive`, {})).status, 409);
    assert.equal((await f.admin('post', '/projects/999999/archive', {})).status, 404);

    // Audit event recorded.
    const auditRow = f.db
      .prepare("SELECT action, actor FROM audit_events WHERE project_id=? AND action='project.archived'")
      .get(project.id) as { action: string; actor: string } | undefined;
    assert.deepEqual(auditRow, { action: 'project.archived', actor: 'Archive Manager' });

    // Default list hides archived project.
    const defaultList = (await f.admin('get', '/projects')).body as Project[];
    assert.deepEqual(
      defaultList.map((p) => p.id),
      [active.id],
    );

    // Manager with include_archived=1 sees it with archived_at.
    const withArchived = (await f.admin('get', '/projects?include_archived=1')).body as Project[];
    assert.deepEqual(
      withArchived.map((p) => p.id),
      [project.id, active.id],
    );
    const archivedItem = withArchived.find((p) => p.id === project.id);
    assert.ok(archivedItem?.archived_at);

    const other = await f.createUser('Other BDA', 'other-bda', 'researcher', []);
    assert.deepEqual((await other.call('get', '/projects?archived_only=1')).body, []);
    const assigned = await f.admin('put', '/users/' + other.id + '/projects', { project_ids: [project.id] });
    assert.equal(assigned.status, 200);
    assert.ok((await other.call('get', '/projects/' + project.id)).body.project.archived_at);

    // Non-managers asking for include_archived=1 still only see active assigned projects.
    for (const member of [bda, sales]) {
      const library = await member.call('get', '/projects?archived_only=1');
      assert.deepEqual(library.body.map((p: Project) => p.id), [project.id]);
      const detail = await member.call('get', '/projects/' + project.id);
      assert.ok(detail.body.project.archived_at);
      const list = (await member.call('get', '/projects?include_archived=1')).body as Project[];
      assert.deepEqual(
        list.map((p) => p.id),
        [active.id],
      );
    }
  } finally {
    f.dispose();
  }
});

test('2. BDA, Sales, and Manager in View as get 403 on archive and restore', async () => {
  const f = await createFixture();
  try {
    const project = (await f.admin('post', '/projects', { name: 'Guarded Project' })).body as Project;
    const bda = await f.createUser('Guarded BDA', 'guard-bda', 'researcher', [project.id]);
    const sales = await f.createUser('Guarded Sales', 'guard-sales', 'sales', [project.id]);

    assert.equal((await bda.call('post', `/projects/${project.id}/archive`, {})).status, 403);
    assert.equal((await sales.call('post', `/projects/${project.id}/archive`, {})).status, 403);
    assert.equal((await bda.call('post', `/projects/${project.id}/restore`, {})).status, 403);
    assert.equal((await sales.call('post', `/projects/${project.id}/restore`, {})).status, 403);

    // Manager in View as mode is read-only (403 on archive and restore).
    const startViewAs = await f.admin('post', '/admin/view-as', { account_id: bda.id });
    assert.equal(startViewAs.status, 200, startViewAs.text);
    assert.equal(startViewAs.body.view_as?.id, bda.id);
    const viewAsArchive = await f.admin('post', `/projects/${project.id}/archive`, {});
    assert.equal(viewAsArchive.status, 403, viewAsArchive.text);
    assert.equal(viewAsArchive.body.error, VIEW_AS_READ_ONLY_ERROR);
    const viewAsRestore = await f.admin('post', `/projects/${project.id}/restore`, {});
    assert.equal(viewAsRestore.status, 403, viewAsRestore.text);
    assert.equal(viewAsRestore.body.error, VIEW_AS_READ_ONLY_ERROR);
    const endViewAs = await f.admin('delete', '/admin/view-as');
    assert.equal(endViewAs.status, 200, endViewAs.text);
    assert.equal(endViewAs.body.view_as, null);

    // After Manager archives, assigned BDA and Sales still get 403 on restore.
    assert.equal((await f.admin('post', `/projects/${project.id}/archive`, {})).status, 200);
    assert.equal((await bda.call('post', `/projects/${project.id}/restore`, {})).status, 403);
    assert.equal((await sales.call('post', `/projects/${project.id}/restore`, {})).status, 403);
  } finally {
    f.dispose();
  }
});

test('3. Unassigned BDA gets 404 on archive, restore, and writes (archive state is never revealed)', async () => {
  const f = await createFixture();
  try {
    const assignedProject = (await f.admin('post', '/projects', { name: 'Assigned Project' }))
      .body as Project;
    const hiddenProject = (await f.admin('post', '/projects', { name: 'Hidden Project' }))
      .body as Project;
    const bda = await f.createUser('Scoped BDA', 'scoped-bda', 'researcher', [assignedProject.id]);

    assert.equal((await bda.call('post', `/projects/${hiddenProject.id}/archive`, {})).status, 404);
    assert.equal((await bda.call('post', `/projects/${hiddenProject.id}/restore`, {})).status, 404);

    // Archive the hidden project as Manager: unassigned BDA must still get 404, never 409.
    assert.equal((await f.admin('post', `/projects/${hiddenProject.id}/archive`, {})).status, 200);
    assert.equal((await bda.call('post', `/projects/${hiddenProject.id}/archive`, {})).status, 404);
    assert.equal((await bda.call('post', `/projects/${hiddenProject.id}/restore`, {})).status, 404);
    assert.equal(
      (await bda.call('post', `/projects/${hiddenProject.id}/leads`, { name: 'Probe Co' })).status,
      404,
    );
    assert.equal((await bda.call('get', `/projects/${hiddenProject.id}/leads`)).status, 404);
  } finally {
    f.dispose();
  }
});

test('4. Archived project blocks all project writes with 409 while GET and export keep working', async () => {
  const f = await createFixture();
  try {
    const project = await f.publishProject('Readonly Project');
    await f.configureMailbox(project.id);
    const bda = await f.createUser('Assigned BDA', 'ro-bda', 'researcher', [project.id]);
    const lead = await f.addQualifiedLead(project.id, 'Valve Works', 'buyer@valves.example');
    const funnelRes = await f.admin('post', `/projects/${project.id}/funnels`, {
      name: 'Intro Sequence',
      audience: 'Pump makers',
      skip_weekends: false,
      steps: [
        {
          delay_days: 0,
          subject: 'Hello {{company}}',
          body: 'Hello, quick question about your pump line.',
        },
      ],
    });
    assert.equal(funnelRes.status, 201, funnelRes.text);
    const funnel = funnelRes.body as Funnel;
    const missingSequence = await f.admin('get', '/projects/' + project.id + '/funnels/999999/enrollments');
    assert.equal(missingSequence.status, 404);
    assert.equal(missingSequence.body.error, 'Sequence not found in this project.');

    assert.equal((await f.admin('post', `/projects/${project.id}/archive`, {})).status, 200);

    const expected = 'This project is archived. Restore it first.';
    const base = '/projects/' + project.id + '/leads/' + lead.id;
    const video = await f.admin('get', base + '/video');
    assert.equal(video.body.eligible, false);
    assert.equal(video.body.reason, expected);
    const whatsapp = await f.admin('get', base + '/whatsapp');
    assert.equal(whatsapp.body.can_open, false);
    const mailboxes = await f.admin('get', '/mailboxes');
    const mailbox = mailboxes.body.items.find((m: { project_id: number }) => m.project_id === project.id);
    assert.ok(mailbox.project_archived_at);
    const writes = [
      await f.admin('post', base + '/video/script', {}),
      await f.admin('post', base + '/whatsapp/opt-in', {}),
      await f.admin('post', base + '/whatsapp/link', {}),
      await f.admin('post', `/projects/${project.id}/leads`, { name: 'Blocked Co' }),
      await f.admin('put', `/projects/${project.id}/leads/${lead.id}`, {
        revision: lead.revision,
        name: 'Renamed Valve Works',
      }),
      await f.admin('post', `/projects/${project.id}/leads/${lead.id}/email`, {
        to: 'buyer@valves.example',
        subject: 'Checking in',
        body: 'Quick note about industrial pumps.',
      }),
      await f.admin('post', `/projects/${project.id}/leads/${lead.id}/calls`, {
        outcome: 'CONNECTED',
        notes: 'Spoke briefly.',
      }),
      await f.admin('post', `/projects/${project.id}/funnels/${funnel.id}/enrollments`, {
        lead_ids: [lead.id],
      }),
      await f.admin('put', `/projects/${project.id}`, {
        revision: project.revision,
        name: 'Edited Archived Name',
      }),
      await bda.call('post', `/projects/${project.id}/leads`, { name: 'BDA Blocked Co' }),
    ];
    for (const res of writes) {
      assert.equal(res.status, 409, res.text);
      assert.equal(res.body.error, expected);
    }

    // Reads and exports stay 200.
    const detail = await f.admin('get', `/projects/${project.id}`);
    assert.equal(detail.status, 200, detail.text);
    assert.ok(detail.body.project.archived_at);
    assert.equal((await f.admin('get', `/projects/${project.id}/leads`)).status, 200);
    assert.equal((await f.admin('get', `/projects/${project.id}/leads/export`)).status, 200);
    assert.equal((await bda.call('get', `/projects/${project.id}/leads`)).status, 200);
    assert.equal((await bda.call('get', `/projects/${project.id}/leads/export`)).status, 200);
  } finally {
    f.dispose();
  }
});

test('5. Restore returns project to active lists, audits project.restored, and re-enables writes', async () => {
  const f = await createFixture();
  try {
    const project = (await f.admin('post', '/projects', { name: 'Restorable' })).body as Project;

    // Restoring an active project returns 409.
    assert.equal((await f.admin('post', `/projects/${project.id}/restore`, {})).status, 409);

    assert.equal((await f.admin('post', `/projects/${project.id}/archive`, {})).status, 200);
    assert.equal((await f.admin('post', `/projects/${project.id}/leads`, { name: 'Wait' })).status, 409);

    const restored = await f.admin('post', `/projects/${project.id}/restore`, {});
    assert.equal(restored.status, 200, restored.text);
    assert.equal(restored.body.archived_at, null);
    assert.equal(restored.body.archived_by, '');

    const auditRow = f.db
      .prepare("SELECT action, actor FROM audit_events WHERE project_id=? AND action='project.restored'")
      .get(project.id) as { action: string; actor: string } | undefined;
    assert.deepEqual(auditRow, { action: 'project.restored', actor: 'Archive Manager' });

    const list = (await f.admin('get', '/projects')).body as Project[];
    assert.deepEqual(
      list.map((p) => p.id),
      [project.id],
    );

    const createdLead = await f.admin('post', `/projects/${project.id}/leads`, { name: 'Back Online' });
    assert.equal(createdLead.status, 201, createdLead.text);
  } finally {
    f.dispose();
  }
});

test('6. Delete still works on an archived project with snapshot first', async () => {
  const f = await createFixture();
  try {
    const project = (await f.admin('post', '/projects', { name: 'Archive Then Delete' }))
      .body as Project;
    assert.equal((await f.admin('post', `/projects/${project.id}/leads`, { name: 'Lead A' })).status, 201);
    assert.equal((await f.admin('post', `/projects/${project.id}/archive`, {})).status, 200);

    const summary = await f.admin('get', `/projects/${project.id}/deletion-summary`);
    assert.equal(summary.status, 200, summary.text);

    const deleted = await f.admin('delete', `/projects/${project.id}`, {
      confirm_name: project.name,
    });
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(deleted.body.deleted, true);
    assert.match(
      deleted.body.snapshot,
      new RegExp(`^backups/before-delete-project-${project.id}-\\d{8}T\\d{9}Z\\.db$`),
    );
    assert.ok(
      fs.existsSync(path.join(f.dir, deleted.body.snapshot)),
      'snapshot file exists under dataDir/backups',
    );

    assert.equal((await f.admin('get', `/projects/${project.id}`)).status, 404);
  } finally {
    f.dispose();
  }
});

test('7. Background workers (funnel tick, IMAP polling, qualification jobs, campaign forms) skip archived projects and resume on restore', async () => {
  const f = await createFixture();
  try {
    const project = await f.publishProject('Background Worker Project');
    await f.configureMailbox(project.id);

    // Enable incoming IMAP polling on the project's mailbox.
    const imap = await f.admin('put', `/projects/${project.id}/mailbox/settings`, {
      revision: 0,
      host: '8.8.8.8',
      username: 'inbox@example.com',
      folder: 'INBOX',
      password: 'fake-imap-password',
      enabled: true,
    });
    assert.equal(imap.status, 200, imap.text);

    // Create an active campaign to test public form availability.
    const brands = (await f.admin('get', '/brands')).body as Array<{
      id: number;
      services: string[];
    }>;
    const lists = (await f.admin('get', '/settings/imt-lists')).body as {
      lanes: string[];
      channels: string[];
    };
    const adChannel = lists.channels.find(isAdChannel);
    assert.ok(adChannel, 'workspace channels include an ad channel');
    const campRes = await f.admin('post', `/projects/${project.id}/campaigns`, {
      name: 'Archived Form Test',
      brand_id: brands[0].id,
      service: brands[0].services[0],
      lane: lists.lanes[0],
      channel: adChannel,
      headline: 'Talk to us',
      intro: 'Leave your details.',
      consent_text:
        'I agree that Innovista Digital may contact me by email and phone using the details I have given here.',
    });
    assert.equal(campRes.status, 201, campRes.text);
    const startedCamp = await f.admin(
      'post',
      `/projects/${project.id}/campaigns/${campRes.body.id}/status`,
      { status: 'LIVE' },
    );
    assert.equal(startedCamp.status, 200, startedCamp.text);
    const linkRes = await f.admin('get', `/projects/${project.id}/campaigns/${campRes.body.id}/link`);
    assert.equal(linkRes.status, 200, linkRes.text);
    const formUrl = new URL(linkRes.body.url as string).pathname;

    const formBefore = await request(f.app).get(formUrl).set('Host', HOST);
    assert.equal(formBefore.status, 200, formBefore.text);

    // Create a qualified lead and enroll it in an active funnel.
    const lead = await f.addQualifiedLead(project.id, 'Kestrel Pumps', 'ops@kestrel.example');
    const funnelRes = await f.admin('post', `/projects/${project.id}/funnels`, {
      name: 'Pump Intro',
      audience: 'Pump manufacturers',
      skip_weekends: false,
      steps: [
        {
          delay_days: 0,
          subject: 'Hello {{company}}',
          body: 'Hello, quick question about industrial pumps at {{company}}.',
        },
        {
          delay_days: 2,
          subject: 'Second note',
          body: 'Sharing one extra note about ceramic bearings.',
        },
      ],
    });
    assert.equal(funnelRes.status, 201, funnelRes.text);
    const funnel = funnelRes.body as Funnel;
    const activated = await f.admin('patch', `/projects/${project.id}/funnels/${funnel.id}`, {
      status: 'ACTIVE',
      revision: funnel.revision,
    });
    assert.equal(activated.status, 200, activated.text);
    const enrolled = await f.admin('post', `/projects/${project.id}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead.id],
    });
    assert.equal(enrolled.status, 201, enrolled.text);
    await approveSteps(f.db, f.admin);

    // Archive the project before the tick runs.
    assert.equal((await f.admin('post', `/projects/${project.id}/archive`, {})).status, 200);

    // Advance clock past due time and tick: nothing sent, enrollment remains QUEUED.
    f.advance(5 * 60_000);
    await f.funnels.tick();
    assert.equal(f.messages.length, 0, 'no funnel email sent while project is archived');
    const queuedRow = f.db
      .prepare('SELECT status FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
      .get(project.id, lead.id) as { status: string };
    assert.equal(queuedRow.status, 'QUEUED', 'enrollment stays QUEUED while archived');

    // IMAP syncAll skips archived project.
    const syncArchived = await f.mailbox.syncAll();
    assert.equal(syncArchived.failures.length, 0);
    assert.equal(f.polls.length, 0, 'IMAP polling skipped archived project');

    // Public campaign form returns 404 while archived.
    const formWhileArchived = await request(f.app).get(formUrl).set('Host', HOST);
    assert.equal(formWhileArchived.status, 404);

    // Starting a qualification job is refused while archived.
    const blockedJob = await f.admin('post', `/projects/${project.id}/qualification-jobs`, {
      scope: 'raw',
    });
    assert.equal(blockedJob.status, 409);

    // Restore the project: queued sequence now sends, IMAP polls again, campaign form returns 200.
    assert.equal((await f.admin('post', `/projects/${project.id}/restore`, {})).status, 200);
    f.advance(2 * 60_000);
    await f.funnels.tick();
    assert.equal(f.messages.length, 1, 'queued funnel email sent after restore');
    assert.equal(f.messages[0].to, 'ops@kestrel.example');

    const syncRestored = await f.mailbox.syncAll();
    assert.equal(syncRestored.failures.length, 0);
    assert.deepEqual(f.polls, ['inbox@example.com']);

    const formAfterRestore = await request(f.app).get(formUrl).set('Host', HOST);
    assert.equal(formAfterRestore.status, 200);
  } finally {
    f.dispose();
  }
});

test('7b. A running qualification job stops itself cleanly when its project is archived', async () => {
  const f = await createFixture();
  try {
    const project = await f.publishProject('Job Halt Project');
    const l1 = await f.admin('post', `/projects/${project.id}/leads`, {
      name: 'First Lead',
      website: 'https://first-lead.example',
    });
    const l2 = await f.admin('post', `/projects/${project.id}/leads`, {
      name: 'Second Lead',
      website: 'https://second-lead.example',
    });
    assert.equal(l1.status, 201);
    assert.equal(l2.status, 201);

    const started = await f.admin('post', `/projects/${project.id}/qualification-jobs`,
      await confirmedBatch(f, f.messages, f.admin, project.id, 2, { scope: 'raw' }),
    );
    assert.equal(started.status, 201, started.text);
    const jobId = started.body.job.id as number;

    // First step runs one lead; then Manager archives the project; next step halts the job.
    assert.equal(await f.qualificationJobs.runNext(project.id), 'next');
    assert.equal((await f.admin('post', `/projects/${project.id}/archive`, {})).status, 200);
    assert.equal(await f.qualificationJobs.runNext(project.id), 'finished');

    const job = f.db
      .prepare('SELECT status, last_error, done FROM qualification_jobs WHERE id=?')
      .get(jobId) as { status: string; last_error: string; done: number };
    assert.equal(job.status, 'STOPPED');
    assert.match(job.last_error, /archived/i);
    assert.equal(job.done, 1);
  } finally {
    f.dispose();
  }
});

test('8. Fresh install starts with zero projects and performs no website fetch at boot', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-fresh-install-'));
  let fetchCount = 0;
  const instance = createApp({
    dataDir: dir,
    origin: ORIGIN,
    runJobs: false,
    fetchWebsite: async (url) => {
      fetchCount++;
      return { url, content: 'Unexpected fetch', truncated: false };
    },
  });
  try {
    const count = (
      instance.db.prepare('SELECT COUNT(*) n FROM projects').get() as { n: number }
    ).n;
    assert.equal(count, 0, 'fresh install seeds no projects');
    assert.equal(fetchCount, 0, 'fresh install fetches no website at boot');
    const initialized = instance.db
      .prepare("SELECT value FROM meta WHERE key='initialized'")
      .get() as { value: string } | undefined;
    assert.ok(initialized?.value, 'meta.initialized is recorded');
    const starter = instance.db
      .prepare("SELECT value FROM meta WHERE key='starter_project_id'")
      .get();
    assert.equal(starter, undefined, 'no starter_project_id is recorded');

    const agent = request.agent(instance.app);
    const setup = await makeCaller(agent, '')('post', '/auth/setup', {
      name: 'Fresh Admin',
      username: 'fresh-admin',
      password: 'Disposable-fresh-admin-2026!',
    });
    assert.equal(setup.status, 201, setup.text);
    const list = await makeCaller(agent, setup.body.csrf_token as string)('get', '/projects');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body, []);
  } finally {
    instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('9. Existing install with meta.initialized and a Sintertechnik project keeps it unchanged after upgrade', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-existing-upgrade-'));
  try {
    const first = openDatabase(dir);
    const stamp = '2026-01-01T00:00:00.000Z';
    const projectId = Number(
      first.db
        .prepare(
          'INSERT INTO projects (name,description,website,created_at,updated_at) VALUES (?,?,?,?,?)',
        )
        .run(
          'Sintertechnik',
          'Precision ceramics and hybrid bearings.',
          'https://www.sintertechnik.com/',
          stamp,
          stamp,
        ).lastInsertRowid,
    );
    first.db
      .prepare(
        'INSERT INTO leads (project_id,name,name_key,created_at,updated_at) VALUES (?,?,?,?,?)',
      )
      .run(projectId, 'Existing Customer GmbH', 'existing customer', stamp, stamp);
    first.db.close();

    // Reopen through createApp as an upgraded installation.
    let fetchCount = 0;
    const upgraded = createApp({
      dataDir: dir,
      origin: ORIGIN,
      runJobs: false,
      fetchWebsite: async (url) => {
        fetchCount++;
        return { url, content: 'Unexpected fetch', truncated: false };
      },
    });
    try {
      assert.equal(fetchCount, 0);
      const project = upgraded.db
        .prepare('SELECT id, name, archived_at, archived_by FROM projects WHERE id=?')
        .get(projectId) as {
        id: number;
        name: string;
        archived_at: string | null;
        archived_by: string;
      };
      assert.deepEqual(project, {
        id: projectId,
        name: 'Sintertechnik',
        archived_at: null,
        archived_by: '',
      });
      const leads = upgraded.db
        .prepare('SELECT name FROM leads WHERE project_id=?')
        .all(projectId) as Array<{ name: string }>;
      assert.deepEqual(leads, [{ name: 'Existing Customer GmbH' }]);
    } finally {
      upgraded.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
