import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { AlertWebhookPayload, ProjectAlertSettings } from '../shared/alerts';
import type { Project } from '../shared/types';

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
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track3-alerts-'));
  const deliveries: Array<{ url: string; payload: AlertWebhookPayload }> = [];
  const host = 'research.example.com';

  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    generate: noAi,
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
