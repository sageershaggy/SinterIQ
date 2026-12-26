import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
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
  const hooks: { before?: () => Promise<void>; domain?: MailDomain } = {};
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
