import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';

test('Video from verified facts, approval, reply restrictions and accepted delivery', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-video-'));
  const prompts: string[] = [];
  let smtpCalls = 0;
  let delivery = 'ok';
  const { app, db, secrets } = createApp({
    dataDir,
    origin: 'https://video.example.com',
    runJobs: false,
    generate: async (_, system, input) => {
      prompts.push(system + JSON.stringify(input));
      return {
        scenes: ['Hi {{contact_first_name|there}}', 'Save 11 hours', 'Try a demo', 'Ready?'].map(
          (text, i) => ({ text, at: '0:0' + i }),
        ),
      };
    },
    sendMail: async (_, msg) => {
      msg.beforeSend?.();
      smtpCalls++;
      if (delivery === 'unknown') throw Error('unconfirmed');
    },
  });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const session = async (username: string, setup = false) => {
    const agent = request.agent(app);
    let csrf = '';
    const call = (method: 'post' | 'get' | 'put' | 'delete', url: string, body?: object) => {
      const r = agent[method]('/api' + url)
        .set('Host', 'video.example.com')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body ? r.send(body) : r;
    };
    const res = await call('post', setup ? '/auth/setup' : '/auth/login', {
      username,
      password: 'Disposable-Video-Only-2026!',
      ...(setup ? { name: 'Video Manager' } : {}),
    }).expect(setup ? 201 : 200);
    csrf = res.body.csrf_token;
    return call;
  };
  const admin = await session('video-admin', true);
  const project = (await admin('post', '/projects', { name: 'Video test' }).expect(201)).body.id;
  const p = '/projects/' + project;
  const email = 'hannah@kestrel.example';
  const id = (
    await admin('post', p + '/leads', {
      name: 'Kestrel Pumps',
      contact_name: 'Hannah Weber',
      contact_email: email,
      contact_phone: '+49 89 5550192',
    }).expect(201)
  ).body.id;
  const base = p + '/leads/' + id;
  const v = base + '/video';
  async function member(role: 'researcher' | 'sales') {
    const username = 'video-' + role;
    const user = (
      await admin('post', '/users', {
        name: username,
        username,
        password: 'Disposable-Video-Only-2026!',
        role,
      }).expect(201)
    ).body;
    const call = await session(username);
    await call('get', v).expect(404);
    await admin('put', '/users/' + user.id + '/projects', { project_ids: [project] }).expect(200);
    await call('put', '/settings/video-hosts', { hosts: ['example.com'] }).expect(403);
    return call;
  }
  const sales = await member('sales');
  const bda = await member('researcher');
  await admin('post', v + '/script', {}).expect(409);
  await admin('put', '/settings/video-hosts', { hosts: ['https://loom.com'] }).expect(400);
  await admin('put', '/settings/video-hosts', { hosts: ['loom.com'] }).expect(200);
  const stage = (to: string) =>
    db
      .prepare(
        "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES (?,?,'NEW',?,'Tester',?)",
      )
      .run(project, id, to, new Date().toISOString());
  stage('QUALIFIED');
  db.prepare('UPDATE projects SET revision=1,trained_revision=1,active_version=1 WHERE id=?').run(
    project,
  );
  const stamp = new Date().toISOString();
  db.prepare(
    "INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,1,'{}',?,'Tester')",
  ).run(project, stamp);
  const result = {
    service_fit: [
      { category: 'Catalog', fit: 'GOOD', reason: 'Simplify quote requests', source_ids: ['E1'] },
    ],
  };
  const evidence = [
    {
      id: 'E1',
      kind: 'site_health',
      title: 'Website health',
      url: 'https://kestrel.example',
      content: 'Slow mobile catalog',
      captured_at: stamp,
    },
  ];
  const run = db
    .prepare(
      "INSERT INTO qualification_runs(project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by) VALUES(?,?,1,1,?,?,'test','test',?,'Tester')",
    )
    .run(project, id, JSON.stringify(result), JSON.stringify(evidence), stamp);
  db.prepare(
    "UPDATE leads SET status='QUALIFIED',score=70,latest_run_id=?,training_version=1,qualified_revision=revision WHERE project_id=? AND id=?",
  ).run(run.lastInsertRowid, project, id);
  await bda('post', v + '/script', {}).expect(409);
  db.prepare('UPDATE leads SET score=85 WHERE project_id=? AND id=?').run(project, id);
  await sales('post', v + '/script', {}).expect(403);
  const template = await bda('post', v + '/script', {});
  assert.equal(template.status, 201, template.text);
  assert.equal(template.body.video.script_source, 'TEMPLATE');
  assert.equal(prompts.length, 0);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('api_key',?)").run(
    secrets.encrypt('offline-test'),
  );
  const draft = (await bda('post', v + '/script', {}).expect(201)).body.video;
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /11/);
  assert.match(prompts[0], /Slow mobile catalog/);
  assert.doesNotMatch(prompts.join(''), /Hannah|Weber|5550192|@kestrel/i);
  assert.equal(draft.script_source, 'TEMPLATE');
  assert.equal(
    db
      .prepare(
        "SELECT 1 FROM ai_usage_events WHERE feature='video_script' AND project_id=? AND lead_id=?",
      )
      .all(project, id).length,
    2,
  );
  await bda('put', v + '/script', { script: draft.script, expected_updated_at: 'stale' }).expect(
    409,
  );
  await bda('put', v + '/script', {
    script: draft.script,
    expected_updated_at: draft.updated_at,
  }).expect(200);
  await bda('get', v + '/prefill').expect(409);
  await bda('put', v + '/link', { url: 'http://loom.com/bad' }).expect(400);
  await bda('put', v + '/link', { url: 'https://loom.com/secretvideo?a=1&b=2' }).expect(200);
  await bda('get', v + '/prefill').expect(409);
  assert.doesNotMatch(
    JSON.stringify(db.prepare('SELECT detail FROM audit_events WHERE project_id=?').all(project)),
    /secretvideo/,
  );
  await admin('put', p + '/mailbox/email', {
    host: '8.8.8.8',
    port: 465,
    username: 'sender@imt.example',
    password: 'Disposable-smtp-2026',
    from_email: 'sender@imt.example',
    from_name: 'IMT',
    reply_to: 'sender@imt.example',
    copy_to: 'copy@imt.example',
    signature: 'IMT',
  }).expect(200);
  await admin('post', base + '/email', {
    to: email,
    subject: 'Hello there',
    body: 'Hello there, can we show you our short video?',
  }).expect(201);
  const prefill = (await admin('get', v + '/prefill').expect(200)).body;
  await admin('post', base + '/email', { ...prefill, html: '<p>No video here.</p>' }).expect(400);
  await admin('post', base + '/email', { ...prefill, video_id: draft.id + 1 }).expect(409);
  await sales('post', base + '/email', prefill).expect(403);
  stage('REPLIED');
  await sales('post', base + '/email', prefill).expect(403);
  db.prepare(
    "INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at) VALUES(?,?,'Interested','NOTE','Tester',?)",
  ).run(project, id, stamp);
  await sales('post', base + '/email', { ...prefill, video_id: undefined }).expect(403);
  await sales('post', base + '/email', { ...prefill, to: 'other@example.com' }).expect(403);
  await sales('post', base + '/email', {
    ...prefill,
    html: prefill.html + '<p>More content</p>',
  }).expect(403);
  const salesReply = (await sales('get', v + '/prefill').expect(200)).body;
  const usage = async () => (await sales('get', '/audits/week').expect(200)).body.used;
  await admin('put', '/settings/audits', { weekly_cap: 0, stage_enabled: true }).expect(200);
  const before = smtpCalls;
  await sales('post', base + '/email', salesReply).expect(409);
  assert.equal(smtpCalls, before);
  await admin('put', '/settings/audits', { weekly_cap: 10, stage_enabled: true }).expect(200);
  db.prepare("INSERT INTO email_suppressions VALUES (?,'Opted out',?)").run(email, stamp);
  await sales('post', base + '/email', salesReply).expect(409);
  assert.equal(await usage(), 0);
  const refused = (await admin('get', v).expect(200)).body.video;
  assert.equal(refused.status, 'READY');
  assert.equal(refused.pending, false);
  db.prepare('DELETE FROM email_suppressions WHERE recipient=?').run(email);
  const accepted = await sales('post', base + '/email', salesReply);
  assert.equal(accepted.status, 201, accepted.text);
  assert.equal(await usage(), 1);
  assert.equal((await admin('get', base)).body.stage, 'AUDIT_SENT');
  const sent = (await admin('get', v)).body.video;
  assert.equal(sent.status, 'SENT');
  assert.equal(sent.sent_message_id, accepted.body.id);
  await admin('put', v + '/link', { url: 'https://loom.com/new' }).expect(409);
  await admin('post', v + '/script', {}).expect(201);
  await admin('put', v + '/link', { url: 'https://loom.com/new' }).expect(200);
  const next = (await admin('get', v + '/prefill').expect(200)).body;
  delivery = 'unknown';
  await admin('post', base + '/email', next).expect(502);
  assert.equal(await usage(), 1);
  await admin('post', base + '/email', next).expect(409);
  await admin('delete', base).expect(200);
  await admin('delete', p, { confirm_name: 'Video test' }).expect(200);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});
