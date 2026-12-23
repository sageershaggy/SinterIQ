import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import request from 'supertest';
import { createApp } from '../server/app';
import { installAiCostSchema } from '../server/ai-cost';
import { scriptProblems } from '../server/intro-video-script';
import { videoLook, type RenderInput } from '../server/intro-video-render';
import { exportedTables } from '../server/export-projections';
import { openDatabase } from '../server/database';

const meeting = 'We can meet on a video call in your business hours.';
const reply = 'Reply with a time that works for you.';
const quote = 'We manufacture pumps for farms.';
const script = {
  angle: 'Faster pump quotes',
  scenes: [
    {
      name: 'Their moment',
      voice:
        'Kestrel Pumps makes pumps for farms. How does your team handle a new request for a pump when the measurements are missing?',
      facts: ['F1'],
    },
    {
      name: 'Who we are',
      voice:
        'We are Innovista Digital. We build tools that help your sales team prepare a clear response to each request.',
      facts: [],
    },
    {
      name: 'The service at work',
      voice:
        'Imagine a farmer sends a message. The tool collects the details in one place. It checks for missing measurements. You see a draft asking the farmer for the pipe size.',
      facts: [],
    },
    {
      name: 'The hard case',
      voice:
        'What if the farmer gives two different measurements? The tool flags both for a person to check. You choose which question to ask before anything goes out.',
      facts: [],
    },
    {
      name: 'The call',
      voice:
        'You receive a working example, a checklist and a short guide. Could we show you on a five to ten minute call? ' +
        meeting +
        ' ' +
        reply,
      facts: [],
    },
  ],
};
const facts = [{ id: 'F1', text: 'Makes pumps.', quote, url: 'https://kestrel.example/' }];
const sender = {
  facts: ['We build tools.'],
  person: 'Alex',
  title: 'Director',
  website: 'example.com',
  email: 'alex@example.com',
  reply,
  also: 'Service design',
  say: 'Shahmin = Shah-meen',
  logo: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
};
const demo = (block: object) => ({ kind: 'demo', shots: [{ layout: '1', blocks: [block] }] });
const plan = (text = quote) => ({
  scenes: [
    demo({ type: 'prepared' }),
    {
      kind: 'who',
      steps: ['Read', 'Check', 'Ask'].map((title) => ({ title, text: 'Service step' })),
    },
    demo({ type: 'quote', text }),
    demo({ type: 'decision', title: 'Ask for size?', options: ['Ask'], chosen: 1, chosen_at: 2 }),
    { kind: 'call', items: ['Example', 'Checklist', 'Guide'] },
  ],
});
const service = 'Growth Desk';
const mp4 = Buffer.from('000000186674797069736F6D0000000069736F6D6D703432', 'hex');

test('script problems are actionable and apply to spoken lines and citations', () => {
  const input = { company: 'Kestrel Pumps', facts, meeting, reply };
  assert.deepEqual(scriptProblems(script, input), []);
  assert.ok(scriptProblems({}, input).length);
  const bad = structuredClone(script);
  bad.scenes[0] = { name: 'Other', voice: 'Visit example.org for $50 or 50%.', facts: ['fake'] };
  bad.scenes[4].voice = 'Call me at +49 123 444444.';
  const errors = scriptProblems(bad, input).join(' ');
  for (const match of [
    /company name/,
    /sentences/,
    /unknown fact/,
    /prices/,
    /phone/,
    /meeting line/,
    /130/,
  ])
    assert.match(errors, match);
});

test('readable company colours, including dark and very pale brands', () => {
  const l = (hex: string) =>
    [0.2126, 0.7152, 0.0722].reduce((sum, w, i) => {
      const c = Number('0x' + hex.substring(1 + i * 2, 3 + i * 2)) / 255;
      return sum + w * (c < 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    }, 0.05);
  const ratio = (a: string, b: string) => Math.max(l(a), l(b)) / Math.min(l(a), l(b));
  for (const colours of [
    [],
    ['#101020', '#777777'],
    ['#414141'],
    ['#ffffff', '#eeeeee'],
    ['#000000', '#ff0000'],
    ['invalid'],
  ]) {
    const look = videoLook({ colours });
    assert.ok(ratio(look.ink, look.accent) >= 3);
    assert.ok(ratio(look.accent, look.on_accent) >= 4.5);
  }
  assert.deepEqual(videoLook(null), videoLook({ colours: [] }));
});

test('usage migration retains existing charges and trace IDs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intro-cost-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const sql = db
    .prepare("SELECT sql FROM sqlite_master WHERE name='ai_usage_events'")
    .pluck()
    .get() as string;
  db.exec('DROP TABLE ai_usage_events');
  db.exec(sql.replace(/'intro_video_\w+',/g, ''));
  db.exec(
    "INSERT INTO ai_usage_events(month,feature,created_at,cost_micros,trace_id) VALUES('2026-12','video_script','today',123,'saved')",
  );
  installAiCostSchema(db);
  installAiCostSchema(db);
  assert.equal(
    db.prepare("SELECT cost_micros FROM ai_usage_events WHERE trace_id='saved'").pluck().get(),
    123,
  );
  db.exec(
    "INSERT INTO ai_usage_events(month,feature,created_at) VALUES('2026-12','intro_video_script','today')",
  );
});

async function fixture(t: TestContext) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'intro-videos-'));
  const modes = {
    scripts: [] as unknown[],
    boards: [] as unknown[],
    busy: false,
    checkProblem: false,
    rejectRender: false,
    redirect: false,
    oversized: false,
    badMovie: false,
    wait: undefined as undefined | (() => Promise<void>),
  };
  const ai: { system: string; input: unknown }[] = [],
    jobs: RenderInput[] = [];
  const server = http.createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer local-fake');
    let data = '';
    for await (const chunk of req) data += chunk;
    jobs.push(JSON.parse(data));
    if (modes.busy) {
      modes.busy = false;
      res.writeHead(429, { 'Retry-After': '1' }).end();
      return;
    }
    if (req.url === '/check') {
      const problem = modes.checkProblem;
      modes.checkProblem = false;
      res
        .writeHead(problem ? 409 : 200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ problems: problem ? ['A caption does not fit.'] : [], seconds: 75 }));
      return;
    }
    assert.equal(req.url, '/render');
    if (modes.redirect) {
      res.writeHead(307, { Location: '/check' }).end();
      return;
    }
    if (modes.oversized) {
      res
        .writeHead(200, {
          'Content-Type': 'video/mp4',
          'Content-Length': 40 * 1024 * 1024 + 1,
          'x-seconds': 80,
        })
        .end(mp4);
      return;
    }
    if (modes.rejectRender) {
      modes.rejectRender = false;
      res
        .writeHead(409, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ problems: ['Shorten the labels.'] }));
      return;
    }
    await modes.wait?.();
    res
      .writeHead(200, { 'Content-Type': 'video/mp4', 'x-seconds': '75' })
      .end(modes.badMovie ? Buffer.alloc(50) : mp4);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  const previous = [process.env.IMT_VIDEO_URL, process.env.IMT_VIDEO_TOKEN];
  process.env.IMT_VIDEO_URL = url;
  process.env.IMT_VIDEO_TOKEN = 'local-fake';
  const config = {
    dataDir,
    origin: 'https://video.example.com',
    runJobs: false,
    generate: async (_: unknown, system: string, input: unknown) => {
      ai.push({ system, input });
      return system.startsWith('You design')
        ? (modes.boards.shift() ?? plan())
        : (modes.scripts.shift() ?? script);
    },
  };
  const appState = createApp(config);
  const { app, db, secrets } = appState;
  t.after(() => {
    for (const [i, key] of ['IMT_VIDEO_URL', 'IMT_VIDEO_TOKEN'].entries()) {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    }
    server.closeAllConnections();
    server.close();
    if (db.open) db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const session = async (username: string, setup = false) => {
    const agent = request.agent(app);
    let csrf = '';
    const call = (method: 'post' | 'get' | 'put' | 'delete', url: string, body?: object) => {
      const q = agent[method]('/api' + url)
        .set('Host', 'video.example.com')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body ? q.send(body) : q;
    };
    const auth = await call('post', setup ? '/auth/setup' : '/auth/login', {
      username,
      password: 'Disposable-Video-Only-2026!',
      ...(setup ? { name: 'Manager' } : {}),
    }).expect(setup ? 201 : 200);
    csrf = auth.body.csrf_token;
    return call;
  };
  const admin = await session('intro-admin', true);
  const p = (await admin('post', '/projects', { name: 'Intro test' }).expect(201)).body.id;
  const project = '/projects/' + p;
  const id = (
    await admin('post', project + '/leads', {
      name: 'Kestrel Pumps',
      contact_name: 'Hannah Weber',
      contact_email: 'hannah@kestrel.example',
      country: 'Germany',
    }).expect(201)
  ).body.id;
  const lead = project + '/leads/' + id,
    root = lead + '/intro-videos';
  const stamp = new Date().toISOString();
  const stage = (to: string) =>
    db
      .prepare(
        "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(?,?,'NEW',?,'Tester',?)",
      )
      .run(p, id, to, stamp);
  db.prepare('UPDATE leads SET score=85 WHERE project_id=? AND id=?').run(p, id);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('api_key',?)").run(
    secrets.encrypt('offline-test'),
  );
  const dna = () => {
    const source_id = Number(
      db
        .prepare(
          "INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at) VALUES(?,?,'website','https://kestrel.example/',?,'test',?)",
        )
        .run(p, id, quote, stamp).lastInsertRowid,
    );
    const run = db
      .prepare(
        "INSERT INTO dna_runs(project_id,lead_id,source_ids_json,questions_json,provider,model,created_by,created_at) VALUES(?,?,?,'[]','test','test','tester',?)",
      )
      .run(p, id, JSON.stringify([source_id]), stamp);
    db.prepare(
      "INSERT INTO dna_answers(run_id,question_id,question_key,answer,found,evidence_json) VALUES(?,1,'products','Makes pumps.',1,?)",
    ).run(run.lastInsertRowid, JSON.stringify([{ source_id, quote }]));
  };
  const start = async () => {
    stage('QUALIFIED');
    dna();
    await admin('put', project + '/video-sender', sender).expect(200);
    return (await admin('post', root, { service }).expect(201)).body.video;
  };
  const list = async () => (await admin('get', root).expect(200)).body.videos;
  const done = async () => {
    await appState.introVideos.resume();
    return (await list())[0];
  };
  return {
    admin,
    app,
    db,
    p,
    id,
    root,
    project,
    lead,
    stage,
    session,
    dna,
    ai,
    jobs,
    modes,
    url,
    start,
    done,
    list,
    config,
    dir: path.join(dataDir, 'intro-videos'),
  };
}

test('setup, permissions, current DNA, script repair and person edits', async (t) => {
  const { admin, session, stage, root, project, p, id, db, dna, ai, modes, url } = await fixture(t);
  const settings = project + '/video-sender';
  await admin('post', root, { service }).expect(409);
  stage('QUALIFIED');
  delete process.env.IMT_VIDEO_URL;
  await admin('post', root, { service }).expect(503, {
    error: 'Video making is not set up on this server',
  });
  // Production keeps the address in a private file. A broken file means not set up.
  const folder = fs.mkdtempSync(path.join(tmpdir(), 'imt-video-config-'));
  const before = process.env.INNOVISTA_DATA_DIR;
  process.env.INNOVISTA_DATA_DIR = folder;
  t.after(() => {
    if (before === undefined) delete process.env.INNOVISTA_DATA_DIR;
    else process.env.INNOVISTA_DATA_DIR = before;
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const file = path.join(folder, 'video-service.json');
  const token = process.env.IMT_VIDEO_TOKEN;
  fs.writeFileSync(file, '{');
  await admin('post', root, { service }).expect(503);
  fs.writeFileSync(file, JSON.stringify({ url, token }));
  delete process.env.IMT_VIDEO_TOKEN;
  await admin('post', root, { service }).expect(409, { error: 'Fill in the sender details first' });
  process.env.IMT_VIDEO_TOKEN = token;
  process.env.IMT_VIDEO_URL = url;
  await admin('post', root, { service }).expect(409, { error: 'Fill in the sender details first' });
  await admin('put', settings, { ...sender, logo: sender.logo.slice(0, -8) }).expect(400);
  await admin('put', settings, { ...sender, say: 'no pair' }).expect(400);
  await admin('put', settings, sender).expect(200);
  await admin('post', root, { service }).expect(409, { error: 'Run Company DNA first' });
  dna();
  const member = async (role: string) => {
    const username = 'intro-' + role;
    const user = (
      await admin('post', '/users', {
        username,
        role,
        name: username,
        password: 'Disposable-Video-Only-2026!',
      }).expect(201)
    ).body;
    const call = await session(username);
    await call('get', root).expect(404);
    await admin('put', '/users/' + user.id + '/projects', { project_ids: [p] }).expect(200);
    await call('put', settings, sender).expect(403);
    return { call, user };
  };
  const sales = await member('sales'),
    bda = await member('researcher');
  await sales.call('get', root).expect(403);
  await admin('post', '/admin/view-as', { account_id: bda.user.id }).expect(200);
  await admin('get', root).expect(200);
  await admin('post', root, { service }).expect(403);
  await admin('delete', '/admin/view-as').expect(200);
  modes.scripts.push({}, {}, {});
  const failed = (await bda.call('post', root, { service }).expect(201)).body.video;
  assert.equal(failed.state, 'FAILED');
  const item = root + '/' + failed.id;
  const draft = (await bda.call('post', item + '/retry').expect(200)).body.video;
  assert.equal(draft.state, 'SCRIPT');
  assert.equal(ai.length, 4);
  assert.match(ai[0].system, /Video rules/);
  assert.match(JSON.stringify(ai[1].input), /problems/);
  assert.doesNotMatch(JSON.stringify(ai), /Hannah|Weber|@kestrel|alex@/);
  await admin('put', item + '/script', { ...script, revision: 1 }).expect(409);
  const invalid = await admin('put', item + '/script', {
    ...script,
    revision: draft.revision,
    angle: 'Call +49 12345678',
  }).expect(400);
  assert.match(invalid.body.problems.join(), /phone/);
  await admin('put', item + '/script', {
    ...script,
    revision: draft.revision,
    angle: 'Meet Hannah Weber',
  }).expect(400);
  const edited = (
    await admin('put', item + '/script', { ...script, revision: draft.revision }).expect(200)
  ).body.video;
  assert.equal(edited.script_source, 'PERSON');
  await admin('post', item + '/approve', { revision: draft.revision }).expect(409);
  stage('REPLIED');
  await sales.call('get', root).expect(403);
  db.prepare(
    "INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at) VALUES(?,?,'Interested','NOTE','Tester',?)",
  ).run(p, id, new Date().toISOString());
  await sales.call('get', root).expect(200);
  db.prepare('UPDATE dna_sources SET superseded_at=? WHERE project_id=? AND lead_id=?').run(
    new Date().toISOString(),
    p,
    id,
  );
  await admin('post', item + '/approve', { revision: edited.revision }).expect(409);
  assert.equal(
    db
      .prepare("SELECT count(*) FROM ai_usage_events WHERE feature='intro_video_script'")
      .pluck()
      .get(),
    4,
  );
  assert.doesNotMatch(
    JSON.stringify(db.prepare('SELECT detail FROM audit_events').all()),
    /pipe size/,
  );
});

test('approve, remote 409 repair and busy retry, private streaming and email prefill, archive and deletion', async (t) => {
  const { admin, app, db, p, id, lead, root, start, modes, ai, jobs, done, list, dir } =
    await fixture(t);
  const draft = await start();
  const item = root + '/' + draft.id;
  modes.busy = true;
  modes.checkProblem = true;
  const queued = (await admin('post', item + '/approve', { revision: draft.revision }).expect(202))
    .body.video;
  assert.equal(queued.state, 'QUEUED');
  const ready = await done();
  assert.equal(ready.state, 'READY', ready.error);
  assert.equal(ready.seconds, 75);
  assert.equal(ready.bytes, mp4.length);
  assert.equal(jobs.length, 4);
  assert.equal(jobs[0].sender.meeting, meeting);
  assert.equal(jobs[0].script.scenes[4].sentences.length, 4);
  assert.deepEqual(jobs[0].script.say, { Shahmin: 'Shah-meen' });
  assert.match(JSON.stringify(ai[2].input), /last_plan.*caption does not fit/);
  assert.doesNotMatch(JSON.stringify(ai), /data:image|alex@/);
  await admin('get', item + '/file')
    .set('Range', 'bytes=4-7')
    .expect(206)
    .expect('Content-Range', 'bytes 4-7/24')
    .expect('Cache-Control', /no-store/);
  await admin('get', item + '/file')
    .set('Range', 'bytes=100-')
    .expect(416);
  await admin('post', item + '/use').expect(409);
  const revision = () =>
    db.prepare('SELECT revision FROM intro_videos WHERE id=?').pluck().get(ready.id) as number;
  const enable = async () =>
    new URL(
      (await admin('put', item + '/share', { on: true, revision: revision() }).expect(200)).body.url,
    );
  const watch = (url: string) => request(app).get(url).set('Host', 'video.example.com');
  const first = await enable();
  assert.match(first.pathname, /^\/v\/[a-f0-9]{64}$/);
  const page = await watch(first.pathname)
    .expect(200)
    .expect('Content-Security-Policy', /default-src 'none'/)
    .expect('Cache-Control', /no-store/);
  assert.match(page.text, /Kestrel Pumps/);
  assert.doesNotMatch(page.text, /<script/);
  assert.equal(page.headers['set-cookie'], undefined);
  await watch(first.pathname + '/video')
    .set('Range', 'bytes=-4')
    .expect(206)
    .expect('Content-Range', 'bytes 20-23/24');
  await admin('post', item + '/use').expect(200);
  await admin('get', lead + '/video/prefill').expect(409);
  db.prepare(
    "INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at) VALUES(?,?,'hannah@kestrel.example','First','Hi','SENT','Tester',?)",
  ).run(p, id, new Date().toISOString());
  const prefill = (await admin('get', lead + '/video/prefill').expect(200)).body;
  assert.ok(prefill.html.includes(first.href));
  const stored = JSON.stringify([
    await list(),
    db.prepare('SELECT * FROM intro_videos').all(),
    db.prepare('SELECT * FROM lead_videos').all(),
    db.prepare('SELECT * FROM audit_events').all(),
  ]);
  assert.ok(!stored.includes(first.pathname.slice(3)));
  assert.doesNotMatch(exportedTables.intro_videos, /share_hash|encrypted/);
  const second = await enable();
  await admin('get', lead + '/video/prefill').expect(409);
  const miss = (await watch('/v/' + 'a'.repeat(64)).expect(404)).text;
  const missing = async (url: URL) => {
    for (const suffix of ['', '/video'])
      assert.equal((await watch(url.pathname + suffix).expect(404)).text, miss);
  };
  await missing(first);
  // An old screen cannot share, stop sharing, replace or delete a newer version.
  const old = revision() - 1;
  await admin('put', item + '/share', { on: false, revision: old }).expect(409);
  await admin('put', item + '/share', { on: true, revision: old }).expect(409);
  await admin('delete', item, { revision: old }).expect(409);
  await admin('post', root, { service, revision: old }).expect(409);
  await admin('post', root, { service }).expect(409);
  await watch(second.pathname).expect(200);
  await admin('put', item + '/share', { on: false, revision: revision() }).expect(200);
  await missing(second);
  const third = await enable();
  db.prepare("UPDATE projects SET archived_at='now' WHERE id=?").run(p);
  await admin('get', root).expect(409);
  await missing(third);
  db.prepare('UPDATE projects SET archived_at=NULL WHERE id=?').run(p);
  await admin('delete', item, { revision: revision() }).expect(200);
  await missing(third);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('reject invented quotes, repair once, ignore a late render, retain previous MP4 until replacement, clean up on company deletion', async (t) => {
  const { admin, root, start, modes, done, jobs, dir, lead, list } = await fixture(t);
  const draft = await start();
  const item = root + '/' + draft.id;
  const approve = async (revision: number) =>
    admin('post', item + '/approve', { revision }).expect(202);
  const edit = async (revision: number) =>
    (await admin('put', item + '/script', { revision, ...script }).expect(200)).body.video;
  modes.boards.push(plan('Invented.'), plan('Invented again.'));
  await approve(draft.revision);
  const rejected = await done();
  assert.equal(rejected.state, 'FAILED');
  assert.match(rejected.error, /exact quote/);
  assert.equal(jobs.length, 0);
  modes.badMovie = true;
  await admin('post', item + '/retry').expect(202);
  const broken = await done();
  assert.equal(broken.state, 'FAILED');
  assert.deepEqual(fs.readdirSync(dir), []);
  modes.badMovie = false;
  modes.rejectRender = true;
  await admin('post', item + '/retry').expect(202);
  const ready = await done();
  assert.equal(ready.state, 'READY', ready.error);
  const files = fs.readdirSync(dir);
  assert.deepEqual(files, [draft.id + '-' + ready.revision + '.mp4']);
  const revised = await edit(ready.revision);
  let release!: () => void, started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  modes.wait = () => {
    started();
    return hold;
  };
  await approve(revised.revision);
  await waiting;
  const making = (await list())[0];
  assert.equal(making.state, 'RENDERING');
  const cancelled = await edit(making.revision);
  release();
  assert.equal((await done()).state, 'SCRIPT');
  assert.deepEqual(fs.readdirSync(dir), files);
  await approve(cancelled.revision);
  const replacement = await done();
  assert.equal(replacement.state, 'READY');
  assert.deepEqual(fs.readdirSync(dir), [draft.id + '-' + replacement.revision + '.mp4']);
  await admin('delete', lead).expect(200);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('restart resumes planning and rendering in order, and project deletion removes movies', async (t) => {
  const { admin, root, project, start, db, dir, config } = await fixture(t);
  const first = await start();
  const second = (await admin('post', root, { service: 'Build Desk' }).expect(201)).body.video;
  db.prepare(
    "UPDATE intro_videos SET state=CASE WHEN id=? THEN 'PLANNING' ELSE 'RENDERING' END,script_approved_by=created_by,script_approved_at=created_at",
  ).run(first.id);
  db.close();
  const restarted = createApp(config);
  try {
    await restarted.introVideos.resume();
    const rows = restarted.db.prepare('SELECT id,state FROM intro_videos ORDER BY id').all();
    assert.deepEqual(rows, [
      { id: first.id, state: 'READY' },
      { id: second.id, state: 'READY' },
    ]);
    assert.equal(fs.readdirSync(dir).length, 2);
    const agent = request.agent(restarted.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', 'video.example.com')
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'intro-admin', password: 'Disposable-Video-Only-2026!' })
      .expect(200);
    await agent
      .delete('/api' + project)
      .set('Host', 'video.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', login.body.csrf_token)
      .send({ confirm_name: 'Intro test' })
      .expect(200);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    restarted.db.close();
  }
});

test('service ranking, UAE meeting line and renderer bounds', async (t) => {
  const { db, admin, p, id, start, root, modes, ai, jobs, done } = await fixture(t);
  const stamp = new Date().toISOString();
  db.prepare('UPDATE projects SET revision=1,trained_revision=1,active_version=1 WHERE id=?').run(
    p,
  );
  db.prepare(
    "INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,1,'{}',?,'Tester')",
  ).run(p, stamp);
  const result = {
    service_fit: [
      { category: service, fit: 'GOOD', reason: 'Prepare pump quotes.', source_ids: [] },
    ],
  };
  const run = db
    .prepare(
      "INSERT INTO qualification_runs(project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by) VALUES(?,?,1,1,?,'[]','test','test',?,'Tester')",
    )
    .run(p, id, JSON.stringify(result), stamp);
  db.prepare(
    "UPDATE leads SET country='UAE',latest_run_id=?,training_version=1,qualified_revision=revision WHERE project_id=? AND id=?",
  ).run(run.lastInsertRowid, p, id);
  const uae = "We're based in the UAE and happy to meet you in person.";
  const local = structuredClone(script);
  local.scenes[4].voice = local.scenes[4].voice.replace(meeting, uae);
  modes.scripts.push(local);
  const draft = await start();
  assert.equal(draft.state, 'SCRIPT', draft.error);
  assert.ok(JSON.stringify(ai[0].input).includes(uae));
  const best = (await admin('get', root).expect(200)).body.services[0];
  assert.equal(best.name, service);
  assert.equal(best.fit, 'GOOD');
  assert.equal(best.reason, 'Prepare pump quotes.');
  const item = root + '/' + draft.id;
  modes.redirect = true;
  await admin('post', item + '/approve', { revision: draft.revision }).expect(202);
  assert.equal((await done()).state, 'FAILED');
  assert.equal(jobs.length, 2);
  modes.redirect = false;
  modes.oversized = true;
  await admin('post', item + '/retry').expect(202);
  assert.equal((await done()).state, 'FAILED');
});
