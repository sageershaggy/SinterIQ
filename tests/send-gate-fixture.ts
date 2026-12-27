import { checkedCompany, mailScore } from './company-check-fixture';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { deliveryApproval } from '../server/send-gate';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';
import type { MailDomain } from '../server/mail-domain';

const ORIGIN = 'https://c4-later.example.com';
const HOST = 'c4-later.example.com';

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

export async function createFixture(initialNowMs = Date.parse('2026-12-16T08:00:00.000Z')) {
  let nowMs = initialNowMs;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c4-later-'));
  const hooks: { before?: () => Promise<void>; accepted?: () => ReturnType<Send>; domain?: MailDomain } = {};
  const sent: Parameters<Send>[1][] = [];
  const fakeAi: Generate = async () => ({
    subject: 'Quick note for {{company}}',
    html: '<p>Hello {{contact_first_name|there}}, quick question for {{company}}.</p>',
    notes: 'Short draft',
  });
  const instance = createApp({
    dataDir: dir,
    origin: ORIGIN,
    runJobs: false,
    clock: () => nowMs,
    generate: fakeAi,
    mailDomain: async () => hooks.domain ?? 'unknown',
    sendMail: async (_cfg, msg) => {
      await hooks.before?.();
      msg.beforeSend?.();
      sent.push(msg);
      return hooks.accepted?.();
    },
  });

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', HOST)
    .set('Origin', ORIGIN)
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Manager', username: 'mgr', password: 'StrongPassword!1234' });
  assert.equal(setup.status, 201);
  const admin = makeCaller(adminAgent, setup.body.csrf_token);
  const adminId = setup.body.user.id as number;

  instance.db
    .prepare(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('provider','openai_compatible'),('model','fake'),('api_key',?)",
    )
    .run(instance.secrets.encrypt('sk-fake-key'));

  const proj = (await admin('post', '/projects', { name: 'Outbox Project' })).body;
  const bdaRes = await admin('post', '/users', {
    name: 'BDA Sender',
    username: 'bdasend',
    password: 'StrongPassword!1234',
    role: 'researcher',
  });
  const bdaId = bdaRes.body.id as number;
  await admin('put', `/users/${bdaId}/projects`, { project_ids: [proj.id] });
  const bdaAgent = request.agent(instance.app);
  const bdaLogin = await bdaAgent
    .post('/api/auth/login')
    .set('Host', HOST)
    .set('Origin', ORIGIN)
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'bdasend', password: 'StrongPassword!1234' });
  const bda = makeCaller(bdaAgent, bdaLogin.body.csrf_token);

  const salesRes = await admin('post', '/users', {
    name: 'Sales User',
    username: 'salesu',
    password: 'StrongPassword!1234',
    role: 'sales',
  });
  await admin('put', `/users/${salesRes.body.id}/projects`, { project_ids: [proj.id] });
  const salesAgent = request.agent(instance.app);
  const salesLogin = await salesAgent
    .post('/api/auth/login')
    .set('Host', HOST)
    .set('Origin', ORIGIN)
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'salesu', password: 'StrongPassword!1234' });
  const sales = makeCaller(salesAgent, salesLogin.body.csrf_token);

  const brands = (await admin('get', '/brands')).body as Array<{ id: number; name: string }>;
  const brand1 = brands[0];
  const brand2 = brands[1];

  // Configure mailbox for brand1.
  const mb = await admin('put', `/projects/${proj.id}/mailbox/email`, {
    host: '8.8.8.8',
    port: 587,
    username: 'outreach@example.com',
    password: 'fake-password',
    from_email: 'outreach@example.com',
    from_name: 'Outreach Team',
    signature: 'Best',
    copy_to: 'copy@example.com',
  });
  assert.equal(mb.status, 200, mb.text);
  const mailboxId = (
    instance.db
      .prepare('SELECT id FROM mailboxes WHERE project_id=? ORDER BY id LIMIT 1')
      .get(proj.id) as {
      id: number;
    }
  ).id;

  let seq = 0;
  async function createQualifiedLead(name: string, country = 'Germany') {
    seq++;
    const email = `alex-${seq}@company.example`;
    const lead = (
      await admin('post', `/projects/${proj.id}/leads`, {
        name,
        website: `https://workshop-${seq}.example`,
        country,
        contact_name: 'Alex Weber',
        contact_email: email,
      })
    ).body;
    instance.db.prepare('UPDATE leads SET score=80,brand_id=? WHERE id=?').run(brand1.id, lead.id);
    instance.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'NEW','QUALIFIED',NULL,'Test',?,'person','')`,
      )
      .run(proj.id, lead.id, new Date(nowMs).toISOString());
    await admin('post', '/projects/' + proj.id + '/leads/' + lead.id + '/send-gate', {
      action: 'address',
      email,
      note: 'Confirmed by phone.',
    }).expect(200);
    checkedCompany(instance.db,proj.id,lead.id,email);
    mailScore(instance.db,proj.id,lead.id);
    return { ...lead, contact_email: email };
  }

  return {
    ...instance,
    hooks,
    dir,
    admin,
    adminId,
    bda,
    bdaId,
    sales,
    proj,
    brand1,
    brand2,
    mailboxId,
    sent,
    getNow: () => nowMs,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    createQualifiedLead,
    dispose() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

type DB = import('../server/database').DB;

type Delivery = Parameters<
  ReturnType<typeof import('../server/outreach').createOutreach>['send']
>[0];

/** For tests which call the final transport directly, outside the composer. */
export function approvedDelivery(db: DB, message: Delivery) {
  return { ...message, approval: deliveryApproval(db, message, message.config) };
}

/** Seed the same evidence as the Manager's phone confirmation on a disposable company. */
export function confirmAddress(db: DB, project: number, lead: number, email?: string) {
  db.prepare(
    `INSERT OR IGNORE INTO address_confirmations(project_id,lead_id,email,confirmed_at,confirmed_by,note)
    SELECT project_id,id,lower(trim(coalesce(?,contact_email))),max(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')),1,'Confirmed by phone'
    FROM leads WHERE project_id=? AND id=? AND trim(coalesce(?,contact_email))<>''`,
  ).run(email ?? null, new Date().toISOString(), project, lead, email ?? null);
  checkedCompany(db,project,lead,email);
  mailScore(db,project,lead);
}

export function readyForMail(db: DB, project: number, lead: number, email?: string) {
  db.prepare('UPDATE leads SET score=coalesce(score,85) WHERE project_id=? AND id=?').run(
    project,
    lead,
  );
  confirmAddress(db, project, lead, email);
}

type Post = (method: 'post', path: string, body: object) => PromiseLike<request.Response>;

/** Review the current email of each eligible enrollment. Paused, blocked and
 * non-email steps have no preview. The real worker still evaluates them. */
export async function approveSteps(db: DB, post: Post, renew = false) {
  const queued = db
    .prepare(
      `SELECT id,project_id,funnel_id FROM funnel_enrollments
    WHERE status='QUEUED' AND (? OR approved_step IS NOT next_step OR delivery_approval IS NULL)
    AND EXISTS (SELECT 1 FROM funnels f WHERE f.id=funnel_enrollments.funnel_id AND f.project_id=funnel_enrollments.project_id
      AND f.status='ACTIVE' AND json_extract(f.steps_json,'$[' || next_step || ']') IS NOT NULL
      AND coalesce(json_extract(f.steps_json,'$[' || next_step || '].channel'),'email')='email')`,
    )
    .all(Number(renew)) as { id: number; project_id: number; funnel_id: number }[];
  for (const row of queued) {
    const url =
      '/projects/' +
      row.project_id +
      '/funnels/' +
      row.funnel_id +
      '/enrollments/' +
      row.id +
      '/approve';
    const preview = await post('post', url, {});
    if (!preview.body.approval) continue;
    const approved = await post('post', url, { approval: preview.body.approval });
    assert.equal(approved.status, 200, approved.text);
  }
}

export function reviewedWorker<T extends { tick: (time?: number) => Promise<void> }>(
  db: DB,
  post: Post,
  worker: T,
) {
  return {
    ...worker,
    async tick(time?: number) {
      await approveSteps(db, post);
      await worker.tick(time);
      await approveSteps(db, post);
    },
  };
}

export async function previewMessage(post: Post, path: string, document: object) {
  const input = Object.fromEntries(
    Object.entries(document).filter(([key]) =>
      [
        'to',
        'contact_id',
        'contacts',
        'reply_to_message_id',
        'subject',
        'preview_text',
        'html',
        'body',
        'blocks',
        'attachment_ids',
      ].includes(key),
    ),
  );
  const preview = await post('post', path + '/preview', input);
  assert.equal(preview.status, 200, preview.text);
  const { reviewed, other_previews = [] } = preview.body;
  assert.ok(reviewed);
  return [reviewed, ...other_previews.map((other: { reviewed: string }) => other.reviewed)];
}
