import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import type { AiConfig } from '../server/ai';
import { createApp } from '../server/app';
import { installAssistantSchema } from '../server/assistant/schema';
import { configKey, saveAssistantSettings } from '../server/assistant/settings';
import { hash } from '../server/database';

const base = '/api/projects/1/assistant';
const denied = 'Your Manager has not given you access to the Assistant for this project.';
const question = {
  thread_id: null,
  text: 'Please prepare the next step',
  context: { view: 'calls', company_id: 1 },
  tz: 'UTC',
};

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-members-'));
  const config: AiConfig = {
    provider: 'openai_compatible',
    preset: 'openrouter',
    model: 'test',
    base_url: 'https://example.org/v1',
    api_key: 'unused',
    source: 'environment',
  };
  process.env.IMT_ASSISTANT_CHAT = '1';
  process.env.IMT_ASSISTANT_TESTED = configKey(config);
  const model = { calls: 0, failConfig: false, onCall: () => {} };
  const { app, db } = createApp({
    dataDir: dir,
    runJobs: false,
    assistantConfig: () => {
      if (model.failConfig) throw new Error('Unavailable configuration');
      return config;
    },
    converse: async (_, input) => {
      model.calls++;
      model.onCall();
      if (input.messages.some((m) => m.role === 'tool'))
        return { content: 'Ready for review.', tool_calls: [], usage: null };
      return {
        content: '',
        tool_calls: [
          {
            id: 'step',
            name: 'propose_next_step',
            arguments: JSON.stringify({ step: 'Arrange a demo' }),
          },
        ],
        usage: null,
      };
    },
  });
  t.after(() => {
    delete process.env.IMT_ASSISTANT_CHAT;
    delete process.env.IMT_ASSISTANT_TESTED;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  saveAssistantSettings(db, { enabled: true, monthly_tokens: 5000000, revision: 1 }, 'Manager');
  const at = new Date().toISOString();
  for (const [i, role] of ['admin', 'researcher', 'sales', 'researcher', 'sales'].entries()) {
    const id = i + 1;
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,active,created_at)
      VALUES(?,?,?,?,'unused',1,?,?)`,
    ).run(id, role + id, 'Person ' + id, role, id === 5 ? 0 : 1, at);
    db.prepare(
      'INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,?,?)',
    ).run(hash(String(id).repeat(64)), id, 'csrf', Date.now() + 120000);
  }
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at) VALUES
      (1,'First','${at}','${at}'),(2,'Second','${at}','${at}');
    INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES
      (1,2,'Manager','${at}'),(1,3,'Manager','${at}'),(1,5,'Manager','${at}'),
      (2,2,'Manager','${at}'),(2,4,'Manager','${at}');
    INSERT INTO leads(id,project_id,name,name_key,assigned_to,created_at,updated_at)
      VALUES(1,1,'Acme','acme',2,'${at}','${at}');
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
      VALUES(1,1,'NEW','QUALIFIED','Manager','${at}');
  `);
  const headers = (id: number) => ({
    Cookie: 'innovista_session=' + String(id).repeat(64),
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': 'csrf',
  });
  const get = (id: number, suffix: string, project = 1) =>
    request(app).get(`/api/projects/${project}/assistant/${suffix}`).set(headers(id));
  const post = (id: number, suffix: string, body = {}) =>
    request(app)
      .post(base + '/' + suffix)
      .set(headers(id))
      .send(body);
  const rev = async (project = 1) =>
    (await get(1, 'members', project).expect(200)).body.revision as string;
  const put = (account_ids: number[], revision?: string, id = 1) =>
    request(app)
      .put(base + '/members')
      .set(headers(id))
      .send(revision === undefined ? { account_ids } : { account_ids, revision });
  return { app, db, get, rev, put, post, headers, model };
}

test('existing projects start with Managers only, status handles denial and unavailable config', async (t) => {
  const { db, get, put, post, model } = fixture(t);
  db.exec('DROP TABLE assistant_members');
  installAssistantSchema(db);
  const initial = (await get(1, 'members').expect(200)).body;
  assert.deepEqual(initial.members, [
    { id: 1, name: 'Person 1', role: 'admin', allowed: true },
    { id: 2, name: 'Person 2', role: 'researcher', allowed: false },
    { id: 3, name: 'Person 3', role: 'sales', allowed: false },
  ]);
  assert.equal(typeof initial.revision, 'string');
  assert.ok(initial.revision.length > 0);
  await get(1, 'status').expect(200, { ready: true, reason: null });
  await get(1, 'brief').expect(200);
  model.failConfig = true;
  assert.equal((await get(1, 'status').expect(200)).body.ready, false);
  for (const id of [2, 3]) {
    await get(id, 'status').expect(200, {
      ready: false,
      allowed: false,
      reason: 'not_allowed',
      message: denied,
    });
    for (const path of ['brief', 'suggestions', 'threads', 'actions'])
      await get(id, path).expect(403, { error: denied });
    await post(id, 'messages', question).expect(403, { error: denied });
  }
  assert.equal(model.calls, 0);
  model.failConfig = false;
  const granted = (await put([1, 2, 3], initial.revision).expect(200)).body;
  assert.notEqual(granted.revision, initial.revision);
  installAssistantSchema(db);
  for (const id of [2, 3]) {
    await get(id, 'status').expect(200, { ready: true });
    await get(id, 'brief').expect(200);
    await get(id, 'threads').expect(200);
  }
  assert.equal((await get(2, 'status', 2).expect(200)).body.allowed, false);
  await get(4, 'status').expect(404);
  await put([], granted.revision).expect(200);
  await get(1, 'status').expect(200, { ready: true, reason: null });
});

test('only Managers can replace access, rejecting outsiders and inactive accounts atomically', async (t) => {
  const { db, get, rev, put } = fixture(t);
  const afterTwo = (await put([2], await rev()).expect(200)).body;
  for (const id of [2, 3]) {
    await get(id, 'members').expect(403);
    await put([3], afterTwo.revision, id).expect(403);
  }
  for (const id of [4, 5, 99]) await put([3, id], afterTwo.revision).expect(400);
  assert.deepEqual(
    db.prepare('SELECT account_id,added_by FROM assistant_members WHERE project_id=1').all(),
    [{ account_id: 2, added_by: 'Person 1' }],
  );
  assert.equal(
    db
      .prepare(
        "SELECT count(*) FROM audit_events WHERE project_id=1 AND action='assistant.members'",
      )
      .pluck()
      .get(),
    1,
  );
  await put([3], afterTwo.revision).expect(200);
  await get(2, 'threads').expect(403);
  await get(3, 'threads').expect(200);
});

test('members PUT requires a matching revision and returns 409 without restoring revoked access', async (t) => {
  const { db, get, put } = fixture(t);
  await put([2]).expect(400);
  await put([2], '').expect(400);

  const initial = (await get(1, 'members').expect(200)).body;
  const withTwo = (await put([2], initial.revision).expect(200)).body;
  assert.notEqual(withTwo.revision, initial.revision);

  // Two Managers both read the same snapshot while Person 2 has access.
  const managerA = (await get(1, 'members').expect(200)).body;
  const managerB = (await get(1, 'members').expect(200)).body;
  assert.equal(managerA.revision, withTwo.revision);
  assert.equal(managerB.revision, withTwo.revision);

  // Manager B revokes Person 2.
  const afterRevoke = (await put([], managerB.revision).expect(200)).body;
  assert.notEqual(afterRevoke.revision, managerA.revision);
  const auditsBeforeConflict = db
    .prepare("SELECT count(*) FROM audit_events WHERE project_id=1 AND action='assistant.members'")
    .pluck()
    .get();

  // Manager A submits their stale checklist attempting to grant Person 3 (still including Person 2).
  await put([2, 3], managerA.revision).expect(409, {
    error: 'Someone else changed this list. Reload and try again.',
  });
  await put([3], 'wrong-revision').expect(409, {
    error: 'Someone else changed this list. Reload and try again.',
  });

  // Person 2 remains revoked and no audit entry was recorded for the rejected writes.
  assert.deepEqual(
    db.prepare('SELECT account_id FROM assistant_members WHERE project_id=1').all(),
    [],
  );
  assert.equal(
    db
      .prepare("SELECT count(*) FROM audit_events WHERE project_id=1 AND action='assistant.members'")
      .pluck()
      .get(),
    auditsBeforeConflict,
  );
  await get(2, 'threads').expect(403);

  // Reloading gives the current revision so Manager A can grant Person 3 without restoring Person 2.
  const reloaded = (await get(1, 'members').expect(200)).body;
  assert.equal(reloaded.revision, afterRevoke.revision);
  assert.equal(reloaded.members.find((m: { id: number }) => m.id === 2).allowed, false);
  const final = (await put([3], reloaded.revision).expect(200)).body;
  assert.notEqual(final.revision, reloaded.revision);
  assert.deepEqual(
    db.prepare('SELECT account_id FROM assistant_members WHERE project_id=1').all(),
    [{ account_id: 3 }],
  );
  await get(2, 'threads').expect(403);
  await get(3, 'threads').expect(200);
});

test('removal blocks the next message, private history, feedback, Confirm and Cancel', async (t) => {
  const { app, db, headers, get, rev, put, post, model } = fixture(t);
  const afterGrant = (await put([2], await rev()).expect(200)).body;
  const { thread_id, message } = (await post(2, 'messages', question).expect(200)).body;
  const action = 'actions/' + message.action.id;
  await get(2, action).expect(200);
  await put([], afterGrant.revision).expect(200);
  await post(2, 'messages', { ...question, thread_id }).expect(403);
  await post(2, 'messages/' + message.id + '/feedback', { rating: 'up' }).expect(403);
  await get(2, 'threads/' + thread_id).expect(403);
  await request(app)
    .delete(base + '/threads/' + thread_id)
    .set(headers(2))
    .expect(403);
  await get(2, action).expect(403);
  for (const verb of ['confirm', 'cancel']) await post(2, action + '/' + verb).expect(403);
  assert.equal(model.calls, 2);
  assert.equal(
    db.prepare('SELECT status FROM assistant_actions WHERE project_id=1').pluck().get(),
    'waiting',
  );
});

test('revocation during a model call stops the next tool and saves no turn', async (t) => {
  const { db, rev, put, post, model } = fixture(t);
  await put([2], await rev()).expect(200);
  model.onCall = () => db.exec('DELETE FROM assistant_members WHERE project_id=1 AND account_id=2');
  await post(2, 'messages', question).expect(409, {
    error: 'Your access changed. Reload the page.',
  });
  assert.equal(model.calls, 1);
  assert.equal(
    db.prepare('SELECT count(*) FROM assistant_threads WHERE project_id=1').pluck().get(),
    0,
  );
});

test('View as cannot confer access or use the viewed account to chat', async (t) => {
  const { db, get, rev, post, put } = fixture(t);
  const revision = (await put([3], await rev()).expect(200)).body.revision as string;
  for (const id of [2, 3]) {
    db.prepare('UPDATE sessions SET view_as_account_id=? WHERE account_id=1').run(id);
    await get(1, 'status').expect(403);
    await get(1, 'members').expect(403);
    await put([2], revision).expect(403);
    await post(1, 'messages', question).expect(403);
    await get(1, 'brief').expect(id === 2 ? 403 : 200);
    await get(1, 'suggestions?view=calls').expect(id === 2 ? 403 : 200);
  }
});

test('deleting a project removes only its own Assistant permissions', async (t) => {
  const { app, headers, db, rev, put } = fixture(t);
  await put([2, 3], await rev()).expect(200);
  const project2Rev = await rev(2);
  await request(app)
    .put('/api/projects/2/assistant/members')
    .set(headers(1))
    .send({ account_ids: [2], revision: project2Rev })
    .expect(200);
  await request(app)
    .delete('/api/projects/1')
    .set(headers(1))
    .send({ confirm_name: 'First' })
    .expect(200);
  assert.deepEqual(db.prepare('SELECT project_id,account_id FROM assistant_members').all(), [
    { project_id: 2, account_id: 2 },
  ]);
});
