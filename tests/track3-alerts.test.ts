import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { issueOpenToken } from '../server/funnel-opens';
import type { Generate } from '../server/ai';
import type { ReadInbox, ReceivedMail } from '../server/imap';
import type { UpworkGraphqlRequest, UpworkTokenExchange } from '../server/upwork';
import type { AlertWebhookPayload, ProjectAlertSettings } from '../shared/alerts';
import type { Lead, Project } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

const noAi: Generate = async () => {
  throw new Error('This test must not call an AI provider.');
};

type Agent = ReturnType<typeof request.agent>;
type Session = { id?: number; agent: Agent; csrf: string; host: string };

function apiReq(
  session: Session,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  url: string,
  body?: object,
) {
  const call = session.agent[method]('/api' + url)
    .set('Host', session.host)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', session.csrf);
  return body === undefined ? call : call.send(body);
}

async function createAlertsFixture(options?: {
  webhookFail?: boolean;
  readInbox?: ReadInbox;
  upworkGraphql?: UpworkGraphqlRequest;
  upworkTokenExchange?: UpworkTokenExchange;
  generate?: Generate;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track3-alerts-'));
  const deliveries: Array<{ url: string; payload: AlertWebhookPayload }> = [];
  const host = 'research.example.com';

  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    runJobs: false,
    generate: options?.generate ?? noAi,
    readInbox: options?.readInbox,
    upworkGraphql: options?.upworkGraphql,
    upworkTokenExchange: options?.upworkTokenExchange,
    sendWebhook: async (url, payload) => {
      if (options?.webhookFail) {
        throw new Error('ECONNREFUSED secret-internal-host-details');
      }
      deliveries.push({ url, payload });
    },
  });

  const admin: Session = { agent: request.agent(instance.app), csrf: '', host };
  const setup = await apiReq(admin, 'post', '/auth/setup', {
    name: 'Alerts Admin',
    username: 'alerts-admin',
    password: 'Disposable-alerts-admin-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  admin.csrf = setup.body.csrf_token;

  const p1Res = await apiReq(admin, 'post', '/projects', { name: 'Alpha Project' });
  assert.equal(p1Res.status, 201, p1Res.text);
  const alpha = p1Res.body as Project;

  const p2Res = await apiReq(admin, 'post', '/projects', { name: 'Beta Project' });
  assert.equal(p2Res.status, 201, p2Res.text);
  const beta = p2Res.body as Project;

  async function makeResearcher(username: string, name: string, projectIds: number[]) {
    const created = await apiReq(admin, 'post', '/users', {
      name,
      username,
      password: 'Disposable-researcher-2026',
      role: 'researcher',
    });
    assert.equal(created.status, 201, created.text);
    const granted = await apiReq(admin, 'put', `/users/${created.body.id}/projects`, {
      project_ids: projectIds,
    });
    assert.equal(granted.status, 200, granted.text);
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .send({ username, password: 'Disposable-researcher-2026' });
    assert.equal(login.status, 200, login.text);
    return {
      id: created.body.id as number,
      agent,
      csrf: login.body.csrf_token as string,
      host,
    };
  }

  const assigned = await makeResearcher('assigned-user', 'Assigned Researcher', [alpha.id]);
  const outsider = await makeResearcher('outsider-user', 'Outsider Researcher', [beta.id]);

  return {
    ...instance,
    dir,
    host,
    admin,
    alpha,
    beta,
    assigned,
    outsider,
    deliveries,
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('admin can configure, preview-mask, test, and clear per-project alert webhooks; URL is encrypted at rest', async () => {
  const f = await createAlertsFixture();
  try {
    const pathBase = `/projects/${f.alpha.id}/alerts`;
    const secretWebhook = 'https://hooks.slack.com/services/T000111/B222333/SuperSecretTokenXYZ';

    // Initial defaults
    const initial = await apiReq(f.admin, 'get', pathBase);
    assert.equal(initial.status, 200, initial.text);
    const initBody = initial.body as ProjectAlertSettings;
    assert.equal(initBody.project_id, f.alpha.id);
    assert.equal(initBody.enabled, false);
    assert.equal(initBody.has_webhook_url, false);
    assert.equal(initBody.webhook_preview, '');
    assert.equal(initBody.on_reply, true);
    assert.equal(initBody.on_hot_open, true);
    assert.equal(initBody.on_high_upwork, true);
    assert.equal(initBody.min_upwork_score, 75);

    // Save webhook and settings
    const saved = await apiReq(f.admin, 'put', pathBase, {
      webhook_url: secretWebhook,
      enabled: true,
      on_reply: true,
      on_hot_open: true,
      on_high_upwork: true,
      min_upwork_score: 80,
    });
    assert.equal(saved.status, 200, saved.text);
    const savedBody = saved.body as ProjectAlertSettings;
    assert.equal(savedBody.enabled, true);
    assert.equal(savedBody.has_webhook_url, true);
    assert.equal(savedBody.webhook_preview, 'https://hooks.slack.com/…');
    assert.equal(savedBody.min_upwork_score, 80);
    // Secret path/token must NEVER be returned
    assert.ok(!saved.text.includes('SuperSecretTokenXYZ'));
    assert.ok(!saved.text.includes('T000111'));

    // GET also masks and never leaks secret path/token
    const fetched = await apiReq(f.admin, 'get', pathBase);
    assert.equal(fetched.status, 200, fetched.text);
    assert.equal(fetched.body.webhook_preview, 'https://hooks.slack.com/…');
    assert.ok(!fetched.text.includes('SuperSecretTokenXYZ'));

    // Stored value in SQLite must be encrypted (not plaintext)
    const dbRow = f.db
      .prepare('SELECT webhook_url FROM project_alert_webhooks WHERE project_id=?')
      .get(f.alpha.id) as { webhook_url: string };
    assert.ok(dbRow.webhook_url.length > 0);
    assert.ok(!dbRow.webhook_url.includes('hooks.slack.com'));
    assert.ok(!dbRow.webhook_url.includes('SuperSecretTokenXYZ'));

    // Updating toggles without webhook_url preserves existing encrypted URL
    const toggled = await apiReq(f.admin, 'put', pathBase, {
      enabled: true,
      on_hot_open: false,
    });
    assert.equal(toggled.status, 200, toggled.text);
    assert.equal(toggled.body.has_webhook_url, true);
    assert.equal(toggled.body.on_hot_open, false);

    // Send test alert
    const tested = await apiReq(f.admin, 'post', pathBase + '/test', {});
    assert.equal(tested.status, 200, tested.text);
    assert.equal(tested.body.ok, true);
    assert.ok(tested.body.settings.last_sent_at);
    assert.equal(tested.body.settings.last_error, '');
    assert.equal(f.deliveries.length, 1);
    assert.equal(f.deliveries[0].url, secretWebhook);
    assert.equal(f.deliveries[0].payload.event, 'test');
    assert.equal(f.deliveries[0].payload.project_id, f.alpha.id);
    assert.equal(f.deliveries[0].payload.project_name, 'Alpha Project');
    assert.ok(f.deliveries[0].payload.text.includes('Alpha Project'));

    // Clear webhook URL
    const cleared = await apiReq(f.admin, 'put', pathBase, { clear_webhook_url: true });
    assert.equal(cleared.status, 200, cleared.text);
    assert.equal(cleared.body.has_webhook_url, false);
    assert.equal(cleared.body.webhook_preview, '');
    assert.equal(cleared.body.enabled, false);

    // Test after clear returns 400
    const testAfterClear = await apiReq(f.admin, 'post', pathBase + '/test', {});
    assert.equal(testAfterClear.status, 400);
  } finally {
    f.dispose();
  }
});

test('webhook URL validation rejects http://, private IPs, localhost, and single-label hosts with 400', async () => {
  const f = await createAlertsFixture();
  try {
    const pathBase = `/projects/${f.alpha.id}/alerts`;
    const invalidUrls = [
      'http://hooks.slack.com/services/a/b/c',
      'https://127.0.0.1/hook',
      'https://10.0.0.5/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/hook',
      'https://localhost/hook',
      'https://localhost./hook',
      'https://intranet/hook',
      'https://service.local/hook',
      'https://hooks.slack.com./services/a/b/c',
      'https://service.local./hook',
      'https://metadata.google.internal./hook',
      'https://foo.localhost./hook',
      'https://hooks.slack.com:80/services/a/b/c',
      'https://user:pass@hooks.slack.com/services/a/b/c',
      'https://hooks.slack.com:8443/services/a/b/c',
      'not-a-url',
    ];
    for (const url of invalidUrls) {
      const res = await apiReq(f.admin, 'put', pathBase, {
        webhook_url: url,
        enabled: true,
      });
      assert.equal(res.status, 400, `Expected 400 for ${url}, got ${res.status}: ${res.text}`);
    }

    // Enabling without any webhook URL returns 400
    const noUrl = await apiReq(f.admin, 'put', pathBase, { enabled: true });
    assert.equal(noUrl.status, 400);
  } finally {
    f.dispose();
  }
});

test('project alert routes enforce 404 for unassigned researcher and 403 for assigned researcher', async () => {
  const f = await createAlertsFixture();
  try {
    const pathBase = `/projects/${f.alpha.id}/alerts`;

    // Unassigned researcher gets 404 on every route (cannot probe project IDs)
    assert.equal((await apiReq(f.outsider, 'get', pathBase)).status, 404);
    assert.equal((await apiReq(f.outsider, 'put', pathBase, { enabled: false })).status, 404);
    assert.equal((await apiReq(f.outsider, 'post', pathBase + '/test', {})).status, 404);

    // Assigned researcher gets 403 on admin-only alert routes
    assert.equal((await apiReq(f.assigned, 'get', pathBase)).status, 403);
    assert.equal((await apiReq(f.assigned, 'put', pathBase, { enabled: false })).status, 403);
    assert.equal((await apiReq(f.assigned, 'post', pathBase + '/test', {})).status, 403);
  } finally {
    f.dispose();
  }
});

test('test webhook failure records sanitized error and never leaks raw transport details', async () => {
  const f = await createAlertsFixture({ webhookFail: true });
  try {
    const pathBase = `/projects/${f.alpha.id}/alerts`;
    const save = await apiReq(f.admin, 'put', pathBase, {
      webhook_url: 'https://hooks.slack.com/services/T1/B2/SecretPart',
      enabled: true,
    });
    assert.equal(save.status, 200, save.text);

    const res = await apiReq(f.admin, 'post', pathBase + '/test', {});
    assert.equal(res.status, 502);
    assert.ok(!res.text.includes('secret-internal-host-details'));
    assert.ok(!res.text.includes('SecretPart'));

    const fetched = await apiReq(f.admin, 'get', pathBase);
    assert.equal(fetched.status, 200);
    assert.ok(fetched.body.last_error.length > 0);
    assert.ok(!fetched.body.last_error.includes('secret-internal-host-details'));
  } finally {
    f.dispose();
  }
});

test('human reply fires reply alert without PII while OOO reply does not fire reply alert', async () => {
  let inboxQueue: ReceivedMail[] = [];
  const f = await createAlertsFixture({
    readInbox: async () => {
      const batch = inboxQueue;
      inboxQueue = [];
      return {
        uid_validity: 'uv-alerts',
        last_uid: batch.reduce((max, m) => Math.max(max, m.uid), 1),
        messages: batch,
      };
    },
  });
  try {
    // Enable alerts for Alpha
    const webhookUrl = 'https://hooks.slack.com/services/T11/B22/ReplySecret';
    const enabled = await apiReq(f.admin, 'put', `/projects/${f.alpha.id}/alerts`, {
      webhook_url: webhookUrl,
      enabled: true,
      on_reply: true,
    });
    assert.equal(enabled.status, 200, enabled.text);

    // Enable IMAP on Alpha
    const imap = await apiReq(f.admin, 'put', `/projects/${f.alpha.id}/mailbox/settings`, {
      revision: 0,
      host: '8.8.8.8',
      username: 'outreach@alpha.example',
      folder: 'INBOX',
      password: 'imap-password-test',
      enabled: true,
    });
    assert.equal(imap.status, 200, imap.text);

    // Create a lead with email and phone (to confirm PII is never included in alert payload)
    const leadRes = await apiReq(f.admin, 'post', `/projects/${f.alpha.id}/leads`, {
      name: 'Acme Precision GmbH',
      contact_name: 'Hanna Becker',
      contact_email: 'hanna.becker@acmeprecision.example',
      contact_phone: '+49 711 9876543',
    });
    assert.equal(leadRes.status, 201, leadRes.text);
    const lead = leadRes.body as Lead;

    // Seed a sent outgoing message so IMAP sync matches references
    const sentId = '<msg-alert-test-1@alpha.example>';
    f.db
      .prepare(
        `INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,internet_message_id)
         VALUES (?,?,?,?,?,'SENT','',?,?,?)`,
      )
      .run(
        f.alpha.id,
        lead.id,
        'hanna.becker@acmeprecision.example',
        'Intro to Acme Precision',
        'Hello',
        'Alerts Admin',
        '2026-12-06T09:00:00.000Z',
        sentId,
      );

    // 1. OOO reply arrives first -> must NOT fire 'reply' alert
    inboxQueue.push({
      uid: 10,
      message_id: '<ooo-1@acmeprecision.example>',
      references: [sentId],
      from_email: 'hanna.becker@acmeprecision.example',
      from_name: 'Hanna Becker',
      to_email: 'outreach@alpha.example',
      subject: 'Automatic reply: Intro to Acme Precision',
      body: 'Thank you for your email. I am out of the office until 2026-12-18.',
      received_at: '2026-12-07T08:00:00.000Z',
      attachment_count: 0,
      notice: '',
    });
    const syncOoo = await apiReq(f.admin, 'post', `/projects/${f.alpha.id}/mailbox/sync`, {});
    assert.equal(syncOoo.status, 200, syncOoo.text);
    await new Promise((r) => setImmediate(r));
    assert.equal(f.deliveries.length, 0, 'OOO reply must not trigger a reply alert');

    // 2. Human reply arrives -> MUST fire 'reply' alert without PII
    inboxQueue.push({
      uid: 11,
      message_id: '<human-1@acmeprecision.example>',
      references: [sentId],
      from_email: 'hanna.becker@acmeprecision.example',
      from_name: 'Hanna Becker',
      to_email: 'outreach@alpha.example',
      subject: 'Re: Intro to Acme Precision',
      body: 'Hi, call me at +49 711 9876543 or email hanna.becker@acmeprecision.example — interested in discussing next week.',
      received_at: '2026-12-07T09:00:00.000Z',
      attachment_count: 0,
      notice: '',
    });
    const syncHuman = await apiReq(f.admin, 'post', `/projects/${f.alpha.id}/mailbox/sync`, {});
    assert.equal(syncHuman.status, 200, syncHuman.text);
    await new Promise((r) => setImmediate(r));

    assert.equal(f.deliveries.length, 1);
    const alert = f.deliveries[0];
    assert.equal(alert.url, webhookUrl);
    assert.equal(alert.payload.event, 'reply');
    assert.equal(alert.payload.project_id, f.alpha.id);
    assert.equal(alert.payload.lead_id, lead.id);
    assert.equal(alert.payload.lead_name, 'Acme Precision GmbH');
    const serialized = JSON.stringify(alert.payload);
    assert.ok(!serialized.includes('hanna.becker@acmeprecision.example'), 'Must not include email');
    assert.ok(!serialized.includes('9876543'), 'Must not include phone');
  } finally {
    f.dispose();
  }
});

test('hot-open fires once when open_count transitions 1 -> 2 and returns 200 GIF immediately', async () => {
  const f = await createAlertsFixture();
  try {
    const webhookUrl = 'https://hooks.slack.com/services/T11/B22/OpenSecret';
    const enabled = await apiReq(f.admin, 'put', `/projects/${f.alpha.id}/alerts`, {
      webhook_url: webhookUrl,
      enabled: true,
      on_hot_open: true,
    });
    assert.equal(enabled.status, 200, enabled.text);

    const leadRes = await apiReq(f.admin, 'post', `/projects/${f.alpha.id}/leads`, {
      name: 'Nordic Bearings AB',
      contact_email: 'sven@nordic.example',
      contact_phone: '+46 8 555 1234',
    });
    assert.equal(leadRes.status, 201, leadRes.text);
    const lead = leadRes.body as Lead;

    const issued = issueOpenToken(f.db, 'https://' + f.host, {
      projectId: f.alpha.id,
      leadId: lead.id,
      enrollmentId: 99,
      step: 0,
    });
    const pixelPath = new URL(issued.url).pathname;

    // HEAD does not count as open
    const headRes = await request(f.app).head(pixelPath).set('Host', f.host);
    assert.equal(headRes.status, 200);
    await new Promise((r) => setImmediate(r));
    assert.equal(f.deliveries.length, 0);

    // 1st GET -> open_count becomes 1, no hot_open alert
    const first = await request(f.app).get(pixelPath).set('Host', f.host);
    assert.equal(first.status, 200);
    assert.equal(first.headers['content-type'], 'image/gif');
    await new Promise((r) => setImmediate(r));
    assert.equal(f.deliveries.length, 0);

    // 2nd GET -> open_count becomes 2, fires 'hot_open' ONCE
    const second = await request(f.app).get(pixelPath).set('Host', f.host);
    assert.equal(second.status, 200);
    assert.equal(second.headers['content-type'], 'image/gif');
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(f.deliveries.length, 1);
    assert.equal(f.deliveries[0].payload.event, 'hot_open');
    assert.equal(f.deliveries[0].payload.lead_id, lead.id);
    assert.equal(f.deliveries[0].payload.lead_name, 'Nordic Bearings AB');
    assert.equal(f.deliveries[0].payload.details.open_count, 2);
    const serialized = JSON.stringify(f.deliveries[0].payload);
    assert.ok(!serialized.includes('sven@nordic.example'));
    assert.ok(!serialized.includes('555 1234'));

    // 3rd GET -> open_count becomes 3, must NOT fire again
    const third = await request(f.app).get(pixelPath).set('Host', f.host);
    assert.equal(third.status, 200);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(f.deliveries.length, 1, '3rd open must not spam hot_open alert again');
  } finally {
    f.dispose();
  }
});

test('high-winability Upwork signal pull fires high_upwork alert while low-score does not', async () => {
  const nowIso = new Date().toISOString();
  const oldIso = '2026-01-01T08:00:00Z';
  const f = await createAlertsFixture({
    generate: async () => ({
      company_name: '',
      company_website: '',
      matched_category: 'AI Automation',
      quote: 'We need an experienced AI automation team for our workflow pipelines.',
      posted_at: null,
    }),
    upworkTokenExchange: async () => ({
      access_token: 'tok-test',
      refresh_token: 'ref-test',
      expires_in: 3600,
    }),
    upworkGraphql: async () => ({
      data: {
        marketplaceJobPostingsSearch: {
          totalCount: 2,
          edges: [
            {
              node: {
                id: '5001',
                ciphertext: '~01highwinscore',
                title: 'Senior AI Automation Pipeline Architect',
                description:
                  'We need an experienced AI automation team for our workflow pipelines. Long-term contract.',
                createdDateTime: nowIso,
                publishedDateTime: nowIso,
                experienceLevel: 'EXPERT',
                durationLabel: '3 to 6 months',
                totalApplicants: 3,
                amount: { rawValue: '6000', currency: 'USD' },
                skills: [{ name: 'AI Automation' }],
                client: {
                  location: { country: 'United States' },
                  verificationStatus: 'VERIFIED',
                  totalSpent: { rawValue: '55000' },
                  totalHires: 20,
                  totalFeedback: 4.95,
                },
              },
            },
            {
              node: {
                id: '5002',
                ciphertext: '~01lowwinscore',
                title: 'Tiny $25 data entry fix',
                description:
                  'We need an experienced AI automation team for our workflow pipelines. Small one-off fix.',
                createdDateTime: oldIso,
                publishedDateTime: oldIso,
                experienceLevel: 'ENTRY',
                totalApplicants: 45,
                amount: { rawValue: '25', currency: 'USD' },
                skills: [{ name: 'Excel' }],
                client: {
                  location: { country: 'Unknown' },
                  verificationStatus: 'UNVERIFIED',
                  totalSpent: { rawValue: '0' },
                  totalHires: 0,
                },
              },
            },
          ],
        },
      },
    }),
  });
  try {
    // Enable alerts with min_upwork_score = 75
    const webhookUrl = 'https://hooks.slack.com/services/T11/B22/UpworkSecret';
    const enabled = await apiReq(f.admin, 'put', `/projects/${f.alpha.id}/alerts`, {
      webhook_url: webhookUrl,
      enabled: true,
      on_high_upwork: true,
      min_upwork_score: 75,
    });
    assert.equal(enabled.status, 200, enabled.text);

    // Connect Upwork via settings + OAuth callback (offline mocked)
    const upworkSave = await apiReq(f.admin, 'put', '/settings/upwork', {
      client_id: 'upwork_client_alert_test',
      client_secret: 'upwork_secret_alert_test',
      default_interval_minutes: 30,
    });
    assert.equal(upworkSave.status, 200, upworkSave.text);
    const oauthStart = await apiReq(f.admin, 'post', '/settings/upwork/oauth/start', {});
    assert.equal(oauthStart.status, 200, oauthStart.text);
    const state = new URL(oauthStart.body.authorize_url).searchParams.get('state');
    assert.ok(state);
    const cb = await f.admin.agent
      .get('/api/integrations/upwork/callback')
      .set('Host', f.host)
      .query({ code: 'auth-code-alerts', state });
    assert.equal(cb.status, 302);

    // Add published service category
    f.db
      .prepare(
        `INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by)
         VALUES (?,1,1,?,?,?)`,
      )
      .run(
        f.alpha.id,
        JSON.stringify({
          project: { name: f.alpha.name, description: '', website: '' },
          rubric: {
            summary: 'AI agency',
            criteria: ['Needs AI automation'],
            exclusions: [],
            questions: [],
            categories: [{ name: 'AI Automation', description: 'Workflows' }],
          },
          sources: [],
        }),
        nowIso,
        'Alerts Admin',
      );
    f.db.prepare('UPDATE projects SET active_version=1, trained_revision=revision WHERE id=?').run(f.alpha.id);

    // Create Upwork query and run it
    const qRes = await apiReq(f.admin, 'post', `/projects/${f.alpha.id}/signals/queries`, {
      source: 'upwork',
      query: 'AI Automation',
      enabled: true,
    });
    assert.equal(qRes.status, 201, qRes.text);

    const runRes = await apiReq(
      f.admin,
      'post',
      `/projects/${f.alpha.id}/signals/queries/${qRes.body.query.id}/run`,
      {},
    );
    assert.equal(runRes.status, 200, runRes.text);
    assert.equal(runRes.body.created, 2);

    await new Promise((r) => setTimeout(r, 25));
    assert.equal(f.deliveries.length, 1, 'Only the high-winability Upwork job should fire an alert');
    assert.equal(f.deliveries[0].url, webhookUrl);
    assert.equal(f.deliveries[0].payload.event, 'high_upwork');
    assert.equal(f.deliveries[0].payload.project_id, f.alpha.id);
    assert.ok(f.deliveries[0].payload.signal_id);
    assert.ok(Number(f.deliveries[0].payload.details.winability_score) >= 75);
    assert.ok(f.deliveries[0].payload.text.includes('Senior AI Automation Pipeline Architect'));
  } finally {
    f.dispose();
  }
});
