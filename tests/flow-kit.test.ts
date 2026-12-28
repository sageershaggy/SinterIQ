import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../server/app';
import { companyMovies, fileDirectory } from '../server/intro-video-render';
import { canDo } from '../server/worker-pool';
import { captionTiming } from '../shared/flow-timing';
import { FlowValidationError, shotIds, uploadLimit, type FlowAssembly } from '../shared/flow-kit';

const story = {
  story: 'A visitor asks about a guided tour and a coordinator reviews the request.',
  customerScene: 'Visitor in a blue shirt looking at a brochure.',
  advisorScene: 'Coordinator in a grey shirt glancing at a tablet.',
  customer: ['I would like a tour.', 'What details should I send?'],
  narration: ['This demo collects the details', 'for the team to review.'],
  advisor: ['I have the date and group size.', 'I’ll check the schedule next.'],
  closing: 'Innovista made this tour example.',
  ask: 'Which date and how many visitors?',
  sample: 'Friday for three visitors.',
  next: 'Check the tour schedule.',
};
const mp4 = Buffer.concat([
  Buffer.from('000000186674797069736F6D0000000069736F6D6D703432', 'hex'),
  Buffer.from('moovvidesounmdat'),
]);
const wav = Buffer.concat([
  Buffer.from('RIFF0000WAVEfmt '),
  Buffer.alloc(24),
  Buffer.from('data'),
  Buffer.alloc(100),
]);
const mp3 = Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(414)]);

test('caption marks follow the trimmed recording, including a quiet lead-in and a pause', () => {
  const pcm = new Int16Array(48000 * 5);
  pcm.fill(2000, 48000, 96000);
  pcm.fill(-1700, 144000, 192000);
  const t = {
    id: 's1' as const,
    in: 0.4,
    gain: -1.5,
    format: 'mp4',
    data: '',
    captions: ['A tour', 'for three'],
  };
  const cues = captionTiming(t, pcm, 150);
  assert.deepEqual(
    cues.map((c) => c.start),
    [0.95, 2.95],
  );
  assert.equal(cues[0].end, cues[1].start);
  assert.equal(cues[1].end, 4.45);
  assert.ok(
    Math.abs(captionTiming({ ...t, starts: [1.19, 2.86], last: 4.44 }, pcm, 150)[0].start - 0.74) <
      0.0001,
  );
  assert.throws(() => captionTiming({ ...t, starts: [0, 1] }, pcm, 150), FlowValidationError);
  assert.throws(() => captionTiming(t, new Int16Array(48000), 30), FlowValidationError);
});

test('one explicit script call, project and video gates, four private takes, worker input, sharing and replacement', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-kit-'));
  const calls: unknown[] = [];
  let answer = story;
  let duringWrite: (() => void) | undefined;
  const { app, db, secrets } = createApp({
    dataDir,
    origin: 'https://flow.example',
    runJobs: false,
    generate: async (_config, system, input, options) => {
      assert.equal(_config.provider, 'agy');
      assert.equal(options.op, 'video_kit');
      calls.push({ system, input, options });
      duringWrite?.();
      return answer;
    },
  });
  const keys = [
    'IMT_VIDEO_URL',
    'IMT_VIDEO_TOKEN',
    'AGY_BRIDGE_URL',
    'AGY_BRIDGE_TOKEN',
    'IMT_AGY_PROJECTS',
  ];
  const env = keys.map((k) => process.env[k]);
  t.after(() => {
    keys.forEach((k, i) => {
      if (env[i] === undefined) delete process.env[k];
      else process.env[k] = env[i];
    });
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const password = 'Temporary-Flow-Only-2026!';
  type Method = 'get' | 'post' | 'put' | 'delete';
  async function login(username: string, setup = false) {
    const agent = request.agent(app);
    let csrf = '';
    const call = (m: Method, url: string, body?: object) => {
      const q = agent[m]('/api' + url)
        .set('Host', 'flow.example')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body ? q.send(body) : q;
    };
    csrf = (
      await call('post', setup ? '/auth/setup' : '/auth/login', {
        username,
        password,
        ...(setup ? { name: 'Manager' } : {}),
      }).expect(setup ? 201 : 200)
    ).body.csrf_token;
    return call;
  }
  const admin = await login('kit-manager', true);
  const p = (await admin('post', '/projects', { name: 'Tours' }).expect(201)).body.id;
  const project = '/projects/' + p;
  const id = (
    await admin('post', project + '/leads', {
      name: 'Island Tours',
      contact_email: 'private@island.test',
      contact_name: 'Tammy Winters',
      notes: 'Private note',
    }).expect(201)
  ).body.id;
  const root = project + '/leads/' + id + '/flow-kit';
  const routes: [Method, string][] = [
    ['get', ''],
    ['post', ''],
    ['post', '/upload'],
    ['post', '/assemble'],
    ['get', '/file'],
    ['put', '/share'],
  ];
  const stage = (s: string) =>
    db
      .prepare(
        "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(?,?,'NEW',?,'Fixture',?)",
      )
      .run(p, id, s, new Date().toISOString());
  db.prepare('UPDATE leads SET score=90 WHERE project_id=? AND id=?').run(p, id);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('api_key',?)").run(
    secrets.encrypt('test-only'),
  );
  const add =
    db.prepare(`INSERT INTO intro_videos(project_id,lead_id,brand_id,service,state,facts_json,created_by,created_at,updated_at)
 VALUES(?,?,(SELECT min(id) FROM brands),?,'SCRIPT','[]',1,'then','then')`);
  add.run(p, id, 'One');
  add.run(p, id, 'Two');
  const originals = () =>
    db
      .prepare('SELECT * FROM intro_videos WHERE project_id=? AND lead_id=? AND id IN (1,2)')
      .all(p, id);
  const saved = originals();
  assert.equal(saved.length, 2);
  for (const [method, suffix] of routes) {
    await request(app)
      [method]('/api' + root + suffix)
      .set('Host', 'flow.example')
      .set('X-Requested-With', 'Innovista')
      .expect(401);
    await admin(method, root + suffix).expect(409);
  }
  stage('QUALIFIED');
  const member = async (role: string) => {
    const username = 'kit-' + role;
    const user = (
      await admin('post', '/users', { username, name: username, role, password }).expect(201)
    ).body;
    const call = await login(username);
    for (const [method, suffix] of routes) await call(method, root + suffix).expect(404);
    await admin('put', '/users/' + user.id + '/projects', { project_ids: [p] }).expect(200);
    return { call, user };
  };
  const { call: bda, user } = await member('researcher');
  const { call: sales } = await member('sales');
  for (const [method, suffix] of routes) await sales(method, root + suffix).expect(403);
  stage('REPLIED');
  db.prepare(
    "INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at) VALUES(?,?,'Request','NOTE','Tester',?)",
  ).run(p, id, new Date().toISOString());
  await admin('post', '/admin/view-as', { account_id: user.id }).expect(200);
  for (const [method, suffix] of routes)
    if (method !== 'get') await admin(method, root + suffix).expect(403);
  await admin('delete', '/admin/view-as').expect(200);
  assert.equal((await sales('get', root).expect(200)).body.kit, null);
  assert.equal(calls.length, 0);
  // Even with a workspace key, never dispatch a kit to a paid provider.
  assert.equal((await admin('get', root)).body.canMake, false);
  await bda('post', root, {}).expect(409);
  db.prepare("INSERT OR REPLACE INTO project_ai_settings(project_id,source) VALUES(?,'agy')").run(
    p,
  );
  process.env.IMT_AGY_PROJECTS = String(
    db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(p),
  );
  await bda('post', root, {}).expect(409);
  assert.equal(calls.length, 0);
  process.env.AGY_BRIDGE_URL = 'http://imt-agy:8790';
  process.env.AGY_BRIDGE_TOKEN = 'fixture-token-only';
  assert.equal(canDo('agy', 'video_kit'), true);
  assert.equal(canDo('codex', 'video_kit'), false);
  assert.equal(canDo('claude-1', 'video_kit'), false);
  assert.equal((await admin('get', root)).body.canMake, true);
  duringWrite = () => {
    db.prepare("UPDATE leads SET notes='Updated',revision=revision+1 WHERE project_id=? AND id=?")
      .run(p, id);
  };
  const first = (await bda('post', root, {}).expect(201)).body.kit;
  duringWrite = undefined;
  assert.equal(first.story, story.story);
  assert.deepEqual(Object.keys(first.shots), shotIds);
  assert.match(first.shots.s1.prompt, /What details/);
  assert.match(first.shots.s5.captions.join(' '), /Humaira’s email/);
  assert.doesNotMatch(JSON.stringify([calls, first]), /Tammy|Winters|private@|Private note/);
  assert.equal(calls.length, 1);
  await bda('post', root, {}).expect(409);
  assert.equal(calls.length, 1);
  await sales('post', root + '/assemble', { revision: 1 }).expect(409);
  let revision = 1;
  function upload(
    shot: string,
    buffer: Buffer,
    contentType: string,
    edit: object = { in: 0, gain: 0 },
  ) {
    return sales('post', root + '/upload')
      .field('revision', String(revision))
      .field('shot', shot)
      .field('edit', JSON.stringify(edit))
      .attach('file', buffer, { filename: 'take', contentType });
  }
  await upload('s1', wav, 'video/mp4').expect(400);
  await upload('s1', mp4, 'audio/wav').expect(400);
  await upload('s5', mp4, 'video/mp4').expect(400);
  assert.equal(uploadLimit, 50_000_000);
  const large = Buffer.alloc(uploadLimit + 1);
  mp4.copy(large);
  const oversized = await upload('s4', large, 'video/mp4').expect(400);
  assert.match(oversized.body.error, /50 MB/);
  await upload('s1', mp4, 'video/mp4', { in: 0.4, gain: 0, starts: [0.2, 1] }).expect(400);
  const edit = { in: 0.46, gain: -2, frames: 150, starts: [1.19, 2.86], last: 4.44 };
  for (const shot of shotIds) {
    const q =
      shot === 's3'
        ? upload(shot, wav, 'audio/wav')
        : shot === 's5'
          ? upload(shot, mp3, 'audio/mpeg')
          : upload(shot, shot === 's4' ? large.subarray(0, uploadLimit) : mp4, 'video/mp4', edit);
    revision = (await q.expect(200)).body.kit.revision;
  }
  process.env.IMT_VIDEO_URL = 'http://worker.invalid';
  process.env.IMT_VIDEO_TOKEN = 'fake-token';
  let assembly: FlowAssembly | undefined;
  let finish!: (status?: number) => void;
  const real = http.request;
  t.mock.method(
    http,
    'request',
    function (url: string, opts: unknown, callback: (stream: Readable) => void) {
      if (typeof url !== 'string' || !url.startsWith('http://worker.invalid/'))
        return Reflect.apply(real, http, arguments);
      assert.equal(url, 'http://worker.invalid/flow');
      return new Writable({
        write(chunk, _encoding, done) {
          assembly = JSON.parse(chunk.toString());
          finish = (statusCode = 200) =>
            callback(
              Object.assign(Readable.from([statusCode === 200 ? mp4 : 'private worker details']), {
                statusCode,
                headers: { 'content-type': 'video/mp4', 'x-seconds': '38.6' },
              }),
            );
          done();
        },
      });
    },
  );
  const starter = await login('kit-researcher');
  const job = await starter('post', root + '/assemble', { revision }).expect(202);
  assert.equal(job.body.kit.state, 'ASSEMBLING');
  await starter('post', '/auth/logout').expect(200);
  await starter('get', root).expect(401);
  finish();
  async function settledKit() {
    for (let i = 0; i < 100; i++) {
      const kit = (await sales('get', root).expect(200)).body.kit;
      if (kit.state !== 'ASSEMBLING') return kit;
      await delay(10);
    }
    assert.fail('The background assembly did not finish');
  }
  const result = await settledKit();
  assert.equal(result.state, 'READY', result.error);
  assert.ok(assembly);
  assert.equal(Buffer.byteLength(assembly.takes[2].data, 'base64'), uploadLimit);
  assert.deepEqual(
    assembly.takes.map((t) => t.format),
    ['mp4', 'wav', 'mp4', 'mp3'],
  );
  assert.deepEqual(assembly.takes[0], {
    id: 's1',
    ...edit,
    captions: story.customer,
    format: 'mp4',
    data: mp4.toString('base64'),
  });
  assert.equal(calls.length, 1);
  await sales('get', root + '/file').expect(200);
  const shared = (
    await sales('put', root + '/share', { revision: result.revision, on: true }).expect(200)
  ).body;
  const watch = new URL(shared.url).pathname;
  await request(app).get(watch).set('Host', 'flow.example').expect(200);
  await request(app)
    .get(watch + '/video')
    .set('Host', 'flow.example')
    .expect(200);
  await upload('s5', wav, 'audio/wav').expect(409);
  revision = shared.kit.revision;
  revision = (await upload('s5', wav, 'audio/wav').expect(200)).body.kit.revision;
  await request(app).get(watch).set('Host', 'flow.example').expect(404);
  await bda('get', root + '/file').expect(404);
  revision = (await upload('s4', mp4, 'video/mp4').expect(200)).body.kit.revision;
  await admin('post', root + '/assemble', { revision }).expect(202);
  await admin('post', '/admin/view-as', { account_id: user.id }).expect(200);
  finish();
  const viewed = await settledKit();
  assert.equal(viewed.state, 'READY', viewed.error);
  await admin('delete', '/admin/view-as').expect(200);
  revision = viewed.revision;
  await admin('post', root + '/assemble', { revision }).expect(202);
  finish(500);
  const failed = await settledKit();
  assert.equal(failed.state, 'FAILED');
  assert.equal(
    failed.error,
    'The video could not be assembled. Try again; if it fails again, tell the Manager.',
  );
  revision = failed.revision;
  for (const field of ['website', 'name']) {
    duringWrite = () => {
      db.prepare(`UPDATE leads SET ${field}=?,revision=revision+1 WHERE project_id=? AND id=?`)
        .run(field === 'website' ? 'https://island.test' : 'Island Adventures', p, id);
    };
    await sales('post', root, { revision }).expect(409);
    assert.equal((await bda('get', root)).body.kit.revision, revision);
  }
  const replaceKit = () => {
    db.prepare("UPDATE flow_kits SET revision=revision+1,state='DRAFT' WHERE project_id=? AND lead_id=?")
      .run(p, id);
  };
  duringWrite = replaceKit;
  await sales('post', root, { revision }).expect(409);
  duringWrite = undefined;
  revision++;
  answer = { ...story, story: 'Tammy Winters has an appointment.' };
  await sales('post', root, { revision }).expect(422);
  assert.equal((await bda('get', root)).body.kit.revision, revision);
  await admin('post', root + '/assemble', { revision }).expect(202);
  replaceKit();
  finish();
  assert.equal((await settledKit()).state, 'DRAFT');
  db.prepare("UPDATE projects SET archived_at='archived' WHERE id=?").run(p);
  for (const [method, suffix] of routes) await admin(method, root + suffix).expect(409);
  const stored = () => fs.readdirSync(fileDirectory(db)).filter((name) => name.startsWith('flow-'));
  assert.equal(stored().length, 4);
  companyMovies(db, p, [id + 1])();
  companyMovies(db, p + 1)();
  assert.equal(stored().length, 4);
  companyMovies(db, p, [id])();
  assert.deepEqual(stored(), []);
  assert.deepEqual(originals(), saved);
});
