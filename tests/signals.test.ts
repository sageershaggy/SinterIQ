import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { stripPersonal } from '../server/signals';

const quote = 'We need help integrating our CRM.';
const post = { url: 'https://www.linkedin.com/jobs/view/1', title: 'CRM project', text: quote };
const password = 'Disposable-signals-user-2026';
type Agent = ReturnType<typeof request.agent>;
const call = (agent: Agent, method: 'post' | 'get' | 'delete', url: string, csrf: string, body?: object) => {
  const pending = agent[method]('/api' + url)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', csrf);
  return body === undefined ? pending : pending.send(body);
};

async function fixture(t: TestContext, returnedQuote = quote) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-signals-'));
  const inputs: unknown[] = [];
  const { app, db } = createApp({
    dataDir: directory,
    generate: async (_config, _system, input) => {
      inputs.push(input);
      return {
        company_name: 'Acme',
        company_website: 'ftp://acme.com',
        matched_category: 'CRM integration',
        quote: returnedQuote,
        posted_at: null,
      };
    },
  });
  t.after(() => {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const agent = request.agent(app);
  const setup = await call(agent, 'post', '/auth/setup', '', {
    name: 'Signals QA',
    username: 'signals-qa',
    password,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = (method: 'post' | 'get' | 'delete', url: string, body?: object) =>
    call(agent, method, url, setup.body.csrf_token, body);
  async function project(name: string) {
    const created = await admin('post', '/projects', { name });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    db.prepare(
      'INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,1,?,?,?)',
    ).run(
      id,
      JSON.stringify({ rubric: { categories: [{ name: 'CRM integration' }] } }),
      new Date().toISOString(),
      'Signals QA',
    );
    db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(id);
    return '/projects/' + id + '/signals';
  }
  return { app, db, admin, inputs, project, url: await project('Signals project') };
}

test('strips personal details before storing', async (t) => {
  const f = await fixture(t);
  const details = ['jane@acme.com', '+971 50 123 4567', 'https://linkedin.com/in/jane'];
  const result = await f.admin('post', f.url, { ...post, text: [quote, ...details].join('\n') });
  assert.equal(result.status, 201, result.text);
  const stored = f.db.prepare('SELECT text FROM signals').pluck().get() as string;
  assert.equal(stored.trim(), quote);
  assert.deepEqual(f.inputs, [{ title: post.title, text: quote, categories: ['CRM integration'] }]);
});

test('refuses LinkedIn profile URLs before extraction, including encoded profile paths', async (t) => {
  const f = await fixture(t);
  for (const url of [
    'https://www.linkedin.com/in/jane',
    'https://linkedin.com/pub/jane',
    'https://www.linkedin.com/%69n%2Fjane',
    'https://linkedin.com/profile/view?id=jane',
  ]) {
    const response = await f.admin('post', f.url, { ...post, url });
    assert.equal(response.status, 400, response.text);
  }
  assert.deepEqual(f.inputs, []);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM signals').pluck().get(), 0);
});

test('preserves numeric evidence while stripping phone numbers', async (t) => {
  for (const evidence of [
    'Posted 2026-11-30',
    'Posted 30.11.2026',
    'Founded 2015. 250 staff',
    'Budget 10 000 - 20 000 EUR',
    'Ref 12345\n67 roles',
  ]) {
    await t.test(evidence, () => {
      assert.equal(stripPersonal(evidence + '\n+971 50 123 4567'), evidence);
    });
  }
  assert.equal(stripPersonal('Call (212) 555-0123 or 212.555.0123'), 'Call  or');
});

test('keeps a match only with a real quote', async (t) => {
  const real = await fixture(t);
  const kept = await real.admin('post', real.url, {
    ...post,
    text: quote.replace('need help', 'need\n help'),
  });
  assert.equal(kept.status, 201, kept.text);
  assert.equal(kept.body.signal.matched_category, 'CRM integration');
  assert.equal(kept.body.signal.quote, quote);
  assert.equal(kept.body.signal.company_website, '');

  const invented = await fixture(t, 'The company said something else.');
  const dropped = await invented.admin('post', invented.url, post);
  assert.equal(dropped.status, 201, dropped.text);
  assert.equal(dropped.body.signal.matched_category, null);
  assert.equal(dropped.body.signal.quote, '');
});

test('deduplicates by url within project', async (t) => {
  const f = await fixture(t);
  const saved = await f.admin('post', f.url, post);
  assert.equal(saved.status, 201, saved.text);
  const duplicate = await f.admin('post', f.url, { ...post, title: 'Another title' });
  assert.equal(duplicate.status, 200, duplicate.text);
  assert.deepEqual(duplicate.body, {
    signal: saved.body.signal,
    duplicate: true,
    message: 'Already saved',
  });
  const listed = await f.admin(
    'get',
    f.url + '?status=NEW&source=linkedin&category=CRM%20integration',
  );
  assert.deepEqual(listed.body, { signals: [saved.body.signal], source_queries: true });
  assert.equal('text' in listed.body.signals[0], false);
  assert.equal(f.inputs.length, 1);
  const other = await f.project('Another project');
  assert.equal((await f.admin('post', other, post)).status, 201);
  const dismissal = '/' + saved.body.signal.id + '/dismiss';
  assert.equal((await f.admin('post', other + dismissal)).status, 404);
  const dismissed = await f.admin('post', f.url + dismissal);
  assert.equal(dismissed.body.signal.status, 'DISMISSED');
  assert.deepEqual((await f.admin('get', f.url + '?status=NEW')).body, {
    signals: [],
    source_queries: true,
  });
});

test('scopes to the project', async (t) => {
  const f = await fixture(t);
  const user = await f.admin('post', '/users', {
    name: 'Researcher',
    username: 'signals-reader',
    password,
    role: 'researcher',
  });
  assert.equal(user.status, 201, user.text);
  const researcher = request.agent(f.app);
  const signedIn = await call(researcher, 'post', '/auth/login', '', {
    username: 'signals-reader',
    password,
  });
  assert.equal(signedIn.status, 200, signedIn.text);
  const csrf = signedIn.body.csrf_token;
  assert.equal((await call(researcher, 'post', f.url, csrf, post)).status, 404);
  assert.equal((await call(researcher, 'get', f.url, csrf)).status, 404);
  assert.equal((await call(researcher, 'post', f.url + '/1/dismiss', csrf)).status, 404);
});

test('sourceFromUrl', async () => {
  const { sourceFromUrl } = await import('../shared/signals');
  assert.equal(sourceFromUrl(post.url), 'linkedin');
  assert.equal(sourceFromUrl('https://boards.greenhouse.io/x/jobs/1'), 'greenhouse');
  assert.equal(sourceFromUrl('https://example.com'), 'other');
  assert.equal(sourceFromUrl('https://linkedin.com.example.com'), 'other');
});

test('deleting a lead returns its accepted signal to New so it can be accepted again', async (t) => {
  const f = await fixture(t);
  const created = await f.admin('post', f.url, {
    ...post,
    url: 'https://www.linkedin.com/jobs/view/42',
    title: 'Acme CRM project',
    text: 'Acme is hiring. ' + quote,
  });
  assert.equal(created.status, 201, created.text);
  const signalId = created.body.signal.id as number;
  const accepted = await f.admin('post', f.url + '/' + signalId + '/accept');
  assert.equal(accepted.status, 200, accepted.text);
  const leadId = accepted.body.lead_id as number;
  const projectPath = f.url.replace(/\/signals$/, '');

  const removed = await f.admin('delete', projectPath + '/leads/' + leadId);
  assert.ok(removed.status < 300, removed.text);

  const row = f.db.prepare('SELECT status, lead_id FROM signals WHERE id=?').get(signalId) as {
    status: string;
    lead_id: number | null;
  };
  assert.deepEqual(row, { status: 'NEW', lead_id: null });

  const again = await f.admin('post', f.url + '/' + signalId + '/accept');
  assert.equal(again.status, 200, again.text);
  assert.equal(
    f.db.prepare('SELECT COUNT(*) FROM leads WHERE id=?').pluck().get(again.body.lead_id),
    1,
  );
});
