import { lengthProblem, spokenRange } from '../shared/intro-video-limits';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createApp } from '../server/app';
import { installAiCostSchema } from '../server/ai-cost';
import { scriptProblems } from '../server/intro-video-script';
import { companyMovies, videoLook, type RenderInput } from '../server/intro-video-render';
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
        'We are Alderwing Works. We build tools that help your sales team prepare a clear response to each request.',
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
const shape = (cx: number) =>
  `<svg viewBox="0 0 600 340"><rect width="600" height="340" fill="#eee"/><circle cx="${cx}" cy="80" r="35"/></svg>`;
const plan = (text = quote) => ({
  drawings: { pump: shape(80), pipe: shape(200) },
  scenes: [
    { kind: 'demo', shots: [{ layout: '1:1', blocks: [{ type: 'prepared' }, { type: 'picture', drawing: 'pump', column: 2 }] }] },
    {
      kind: 'who',
      steps: ['Read', 'Check', 'Ask'].map((title) => ({ title, text: 'Service step' })),
    },
    demo({ type: 'quote', text }),
    {
      kind: 'demo',
      shots: [{
        layout: '1:1',
        blocks: [
          { type: 'decision', title: 'Ask for size?', options: ['Ask'], chosen: 1, chosen_at: 2 },
          { type: 'picture', drawing: 'pipe', column: 2 },
        ],
      }],
    },
    { kind: 'call', items: ['Example', 'Checklist', 'Guide'] },
  ],
});
const service = 'Growth Desk';
const mp4 = Buffer.from('000000186674797069736F6D0000000069736F6D6D703432', 'hex');

test('script problems are actionable and apply to spoken lines and citations', () => {
  const input = { company: 'Kestrel Pumps', facts, meeting, reply };
  assert.deepEqual(scriptProblems(script, input), []);
  assert.ok(scriptProblems({}, input).length);
  for (const index of [0, 4]) {
    const long = structuredClone(script);
    long.scenes[index].voice = 'Test. '.repeat(9) + long.scenes[index].voice;
    assert.match(scriptProblems(long, input).join(), /2 to 8 sentences/);
    long.scenes[index].voice = 'x'.repeat(301) + '. ' + script.scenes[index].voice;
    assert.match(scriptProblems(long, input).join(), /300 characters/);
  }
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
    /144 to 216/,
  ])
    assert.match(errors, match);
});

test('we are introduced after the demo, and a script saved in the older order still works', () => {
  const input = { company: 'Kestrel Pumps', facts, meeting, reply };
  const [moment, us, service, hard, call] = script.scenes;
  assert.deepEqual(scriptProblems({ ...script, scenes: [moment, service, hard, us, call] }, input), []);
  assert.deepEqual(scriptProblems(script, input), []);
  assert.match(
    scriptProblems({ ...script, scenes: [moment, service, us, hard, call] }, input).join(' '),
    /Scene 3 must be called The hard case.*Scene 4 must be called Who we are/,
  );
});

test('the length a Manager sets decides how many words a script may have', () => {
  const input = { company: 'Kestrel Pumps', facts, meeting, reply };
  const length = (seconds: [number, number]) => ({ ...input, length: { seconds, words: spokenRange(seconds) } });
  assert.deepEqual(scriptProblems(script, length([50, 70])), []);
  assert.match(scriptProblems(script, length([90, 120])).join(), /Use 216 to 288 spoken words/);
  assert.equal(lengthProblem([45, 120]), '');
  for (const wrong of [[44, 90], [60, 121], [60, 74], [90, 60]] as const) assert.ok(lengthProblem(wrong));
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
    site: {} as Record<string, Buffer>,
    planning: undefined as undefined | (() => void),
    busy: false,
    checkProblem: false,
    checkText: '',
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
        .end(JSON.stringify({ problems: problem ? [modes.checkText || 'A caption does not fit.'] : [], seconds: 75 }));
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
    brandRequest: async (url: string) => modes.site[url] ?? null,
    generate: async (_: unknown, system: string, input: unknown) => {
      ai.push({ system, input });
      if (system.startsWith('You design')) modes.planning?.();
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
  db.prepare("UPDATE leads SET website='https://kestrel.example/' WHERE id=?").run(id);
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
      "INSERT INTO dna_answers(run_id,question_id,question_key,answer,found,evidence_json) VALUES(?,1,'products','Makes pumps. Confidential closure.',1,?)",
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
    resume: appState.introVideos.resume,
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
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-video-config-'));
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
  await admin('put', settings, { ...sender, facts: ['x'.repeat(91)] }).expect(400);
  await admin('put', settings, { ...sender, person: 'x'.repeat(151) }).expect(400);
  await admin('put', settings, {
    ...sender,
    also: '',
    facts: ['x'.repeat(90)],
    person: 'x'.repeat(150),
  }).expect(200);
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
  await admin('put', settings, { ...sender, title: 'Supervisor' }).expect(200);
  await bda
    .call('post', item + '/retry', { revision: failed.revision })
    .expect(409, { error: 'Sender details changed. Write again.' });
  await admin('put', settings, sender).expect(200);
  const draft = (await bda.call('post', item + '/retry', { revision: failed.revision }).expect(200))
    .body.video;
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

test('a company without a saved look gets its logo, colours and own photos before the video', async (t) => {
  const { admin, db, p, id, root, start, modes, ai, jobs, done } = await fixture(t);
  const site = 'https://kestrel.example/';
  db.prepare('UPDATE leads SET website=? WHERE id=?').run(site, id);
  const draft = await start();
  const image = Buffer.alloc(20_000, 7);
  // A JPEG header that says 1200 by 800.
  image.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 3, 0x20, 4, 0xb0, 3]);
  image.set([0xff, 0xda, 0, 12], 21);
  modes.site[site + 'logo.svg'] = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="40" height="40" fill="#f6c80e"/><circle cx="60" cy="20" r="12" fill="#f6c80e"/></svg>',
  );
  modes.site[site + 'bench.jpg'] = image;
  db.prepare("UPDATE dna_sources SET page_kind='home',html_gz=? WHERE project_id=? AND lead_id=?").run(
    zlib.gzipSync(`<style>a{color:#f6c80e}</style><a href="/"><img src="/logo.svg" alt="Kestrel Pumps logo"></a>
      <p>${quote}</p><img src="/bench.jpg" alt="A pump tested on the bench">`),
    p,
    id,
  );
  const withPhoto = JSON.parse(JSON.stringify(plan()).replace('"drawing":"pump"', '"drawing":"photo1"'));
  modes.boards.push(withPhoto);
  await admin('post', root + '/' + draft.id + '/approve', { revision: draft.revision }).expect(202);
  const ready = await done();
  assert.equal(ready.state, 'READY', ready.error);
  const plans = ai.filter((call) => call.system.startsWith('You design'));
  assert.match(JSON.stringify(plans[0].input), /photo1.*A pump tested on the bench/);
  assert.equal(plans.length, 1);
  assert.doesNotMatch(JSON.stringify(plans), /base64/);
  const { company, look } = jobs.at(-1)!;
  assert.match(company.logo ?? '', /^data:image\/png/);
  assert.match(company.photos?.photo1 ?? '', /^data:image\/jpeg/);
  assert.notDeepEqual(look, videoLook(null));
});

test('a plan that shows the name of a real contact is sent back', async (t) => {
  const { admin, db, id, root, start, modes, ai, done } = await fixture(t);
  db.prepare("UPDATE leads SET contact_name='Hannah Weber' WHERE id=?").run(id);
  const draft = await start();
  const named = JSON.parse(JSON.stringify(plan()));
  const block = named.scenes[2].shots[0].blocks[0];
  block['title' in block ? 'title' : 'text'] = 'Ask Hannah Weber';
  modes.boards.push(named, plan());
  await admin('post', root + '/' + draft.id + '/approve', { revision: draft.revision }).expect(202);
  assert.equal((await done()).state, 'READY');
  const plans = ai.filter((call) => call.system.startsWith('You design'));
  assert.equal(plans.length, 2);
  assert.match(JSON.stringify(plans[1].input), /Remove the names/);
  assert.doesNotMatch(JSON.stringify(plans[1].input), /Hannah|Weber/);
});

test('a contact added while the video is planned does not reach the screens', async (t) => {
  const { admin, db, id, root, start, modes, ai, jobs, done } = await fixture(t);
  const draft = await start();
  const named = JSON.parse(JSON.stringify(plan()));
  const block = named.scenes[2].shots[0].blocks[0];
  block['title' in block ? 'title' : 'text'] = 'Ask Hannah Weber';
  modes.boards.push(named, plan());
  modes.planning = () => {
    db.prepare("UPDATE leads SET contact_name='Hannah Weber' WHERE id=?").run(id);
  };
  await admin('post', root + '/' + draft.id + '/approve', { revision: draft.revision }).expect(202);
  await done();
  assert.ok(ai.length > 1);
  assert.doesNotMatch(JSON.stringify(jobs), /Hannah Weber/);
});

test('a photo that cannot be shown is dropped, and names in descriptions are hidden', async (t) => {
  const { admin, db, p, id, root, start, modes, ai, jobs, done } = await fixture(t);
  const site = 'https://kestrel.example/';
  db.prepare('UPDATE leads SET website=? WHERE id=?').run(site, id);
  const draft = await start();
  const image = Buffer.alloc(20_000, 7);
  image.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 3, 0x20, 4, 0xb0, 3]);
  image.set([0xff, 0xda, 0, 12], 21);
  modes.site[site + 'bench.jpg'] = image;
  db.prepare("UPDATE dna_sources SET page_kind='home',html_gz=? WHERE project_id=? AND lead_id=?").run(
    zlib.gzipSync(`<p>${quote}</p><img src="/bench.jpg" alt="Hannah Weber tests a pump">`), p, id,
  );
  modes.checkProblem = true;
  modes.checkText = 'photo1 is too small or cannot be shown. Use another picture.';
  modes.boards.push(JSON.parse(JSON.stringify(plan()).replace('"drawing":"pump"', '"drawing":"photo1"')), plan());
  const approve = async (revision: number) =>
    admin('post', root + '/' + draft.id + '/approve', { revision }).expect(202);
  await approve(draft.revision);
  const ready = await done();
  assert.equal(ready.state, 'READY', ready.error);
  const plans = ai.filter((call) => call.system.startsWith('You design'));
  assert.match(JSON.stringify(plans[0].input), /photo1/);
  assert.doesNotMatch(JSON.stringify(plans), /Hannah|Weber/);
  assert.deepEqual((plans[1].input as { photos: unknown[] }).photos, []);
  assert.equal(jobs.at(-1)!.company.photos, undefined);
});

test('the video stops when the company website changes while it is planned', async (t) => {
  const { admin, db, id, root, start, modes, done } = await fixture(t);
  const draft = await start();
  modes.planning = () =>
    void db.prepare('UPDATE leads SET website=? WHERE id=?').run('https://other.example/', id);
  await admin('post', root + '/' + draft.id + '/approve', { revision: draft.revision }).expect(202);
  const stopped = await done();
  assert.equal(stopped.state, 'FAILED');
  assert.match(stopped.error, /website changed|facts changed/);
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
  assert.doesNotMatch(JSON.stringify(ai), /data:image|alex@|Confidential closure|Makes pumps/);
  for (const call of ai) assert.ok(JSON.stringify(call.input).includes(quote));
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
      (await admin('put', item + '/share', { on: true, revision: revision() }).expect(200)).body
        .url,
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
  db.prepare(
    "INSERT INTO lead_videos(project_id,lead_id,created_by,created_at,updated_at) VALUES(?,?,'QA','today','today')",
  ).run(p, id);
  await admin('post', item + '/use', { revision: revision() }).expect(409, {
    error: 'Send an introduction to this address before sending a video.',
  });
  assert.equal(
    db.prepare('SELECT video_url FROM lead_videos WHERE superseded_at IS NULL').pluck().get(),
    '',
  );
  await admin('get', lead + '/video/prefill').expect(409);
  db.prepare(
    "INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at) VALUES(?,?,'hannah@kestrel.example','First','Hi','SENT','Tester',?)",
  ).run(p, id, new Date().toISOString());
  await admin('post', item + '/use', { revision: revision() - 1 }).expect(409);
  const prepared = await admin('post', item + '/use', { revision: revision() }).expect(200);
  const prefill = (await admin('get', lead + '/video/prefill').expect(200)).body;
  assert.deepEqual(prepared.body, prefill);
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
  await admin('post', item + '/retry', { revision: rejected.revision - 1 }).expect(409);
  await admin('post', item + '/retry', { revision: rejected.revision }).expect(202);
  const broken = await done();
  assert.equal(broken.state, 'FAILED');
  assert.deepEqual(fs.readdirSync(dir), []);
  modes.badMovie = false;
  modes.rejectRender = true;
  await admin('post', item + '/retry', { revision: broken.revision }).expect(202);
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
  const third = (await admin('post', root, { service: 'Launch Kit + Care' }).expect(201)).body
    .video;
  db.prepare(
    "UPDATE intro_videos SET state=CASE WHEN id=? THEN 'PLANNING' ELSE 'RENDERING' END,script_approved_by=created_by,script_approved_at=created_at,approved_role='admin',approved_brand=(SELECT name FROM brands WHERE id=intro_videos.brand_id)",
  ).run(first.id);
  db.prepare("UPDATE intro_videos SET sender_hash='outdated' WHERE id=?").run(third.id);
  db.close();
  const restarted = createApp(config);
  try {
    await restarted.introVideos.resume();
    const rows = restarted.db.prepare('SELECT id,state FROM intro_videos ORDER BY id').all();
    assert.deepEqual(rows, [
      { id: first.id, state: 'READY' },
      { id: second.id, state: 'READY' },
      { id: third.id, state: 'FAILED' },
    ]);
    assert.equal(
      restarted.db.prepare('SELECT error FROM intro_videos WHERE id=?').pluck().get(third.id),
      'Sender details changed. Write again.',
    );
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
  db.prepare("UPDATE leads SET country='UAE' WHERE project_id=? AND id=?").run(p, id);
  db.prepare(
    'UPDATE leads SET latest_run_id=?,training_version=1,qualified_revision=revision WHERE project_id=? AND id=?',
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
  await admin('post', item + '/retry', { revision: (await done()).revision }).expect(202);
  assert.equal((await done()).state, 'FAILED');
});

test('rollback requires an offline workspace, preserves films and permits a 21c873c export', async (t) => {
  const { db, start, config, dir, p, id } = await fixture(t);
  const video = await start();
  fs.mkdirSync(dir, { recursive: true });
  const movie = path.join(dir, '1-1.mp4');
  fs.writeFileSync(movie, mp4);
  db.prepare(
    `INSERT INTO lead_videos(project_id,lead_id,video_url,created_by,created_at,updated_at)
    VALUES(?,?,?,'QA','now','now')`,
  ).run(p, id, 'intro:' + video.id + ':2');
  const args = ['scripts/intro-video-rollback.mjs', config.dataDir];
  assert.equal(spawnSync(process.execPath, args).status, 1);
  db.close();
  const rollback = () => JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }));
  assert.deepEqual(rollback(), { tables: 3, retired: 1 });
  assert.deepEqual(rollback(), { tables: 0, retired: 0 });
  const files = fs.readdirSync(config.dataDir).filter((f) => f.startsWith('intro-video-rollback-'));
  assert.equal(files.length, 1);
  const saved = path.join(config.dataDir, files[0]);
  if (process.platform !== 'win32') assert.equal(fs.statSync(saved).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(saved, 'utf8')).intro_videos[0].id, video.id);
  assert.deepEqual(fs.readFileSync(movie), mp4);
  const restored = new Database(path.join(config.dataDir, 'innovista.db'), { readonly: true });
  try {
    assert.equal(
      restored
        .prepare('SELECT count(*) FROM lead_videos WHERE superseded_at IS NULL')
        .pluck()
        .get(),
      0,
    );
    assert.deepEqual(
      restored
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('video_sender','video_rules','intro_videos')",
        )
        .all(),
      [],
    );
    assert.deepEqual(restored.pragma('foreign_key_check'), []);
  } finally {
    restored.close();
  }
  // Image verification runs from a source copy without Git history.
  if (spawnSync('git', ['cat-file', '-e', '21c873c^{commit}']).status !== 0) {
    t.diagnostic('21c873c is absent from this source copy. Checked the rolled-back schema only.');
    return;
  }
  const old = fs.mkdtempSync(path.join(process.cwd(), '.intro-rollback-'));
  t.after(() => fs.rmSync(old, { recursive: true, force: true }));
  const archive = path.join(old, 'old.tar');
  execFileSync('git', [
    'archive',
    '--format=tar',
    '-o',
    archive,
    '21c873c',
    'server',
    'shared',
    'package.json',
  ]);
  execFileSync('tar', ['-xf', 'old.tar'], { cwd: old });
  const fromOld = (name: string) =>
    import(pathToFileURL(path.join(old, 'server', name + '.ts')).href);
  const { openDatabase: openOld } = await fromOld('database');
  const { exportAll } = await fromOld('workspace-export');
  const prior = openOld(config.dataDir);
  try {
    assert.equal(
      prior.db
        .prepare('SELECT count(*) FROM lead_videos WHERE superseded_at IS NULL')
        .pluck()
        .get(),
      0,
    );
    // Added after the video release. That version's export refuses tables it does not know.
    prior.db.exec(`
      DROP TRIGGER IF EXISTS company_identity_changed;
      DROP TRIGGER IF EXISTS company_page_changed;
      DROP TRIGGER IF EXISTS company_page_removed;
      DROP TABLE IF EXISTS company_checks;
      DROP TABLE IF EXISTS address_confirmation_history;
      DROP TABLE IF EXISTS sending_checks;
      DROP TABLE IF EXISTS confirmed_address_leads;
      DROP TABLE IF EXISTS confirmed_address_queue;
      DROP TABLE IF EXISTS email_link_clicks;
      DROP TABLE IF EXISTS email_links;
      DROP TABLE IF EXISTS lead_website_emails;
      DROP TABLE IF EXISTS website_moves;
      DROP TABLE IF EXISTS address_confirmations;
      DROP TABLE IF EXISTS first_email_jobs;
      DROP TABLE IF EXISTS flow_kits;
    `);
    assert.ok(exportAll(prior.db, config.dataDir).bytes > 0);
  } finally {
    prior.db.close();
  }
});

async function sharedVideo(t: TestContext, person = false) {
  const f = await fixture(t);
  if (person) {
    f.db.prepare('UPDATE leads SET name=contact_name WHERE project_id=? AND id=?').run(f.p, f.id);
    const draft = structuredClone(script);
    draft.scenes[0].voice = draft.scenes[0].voice.replace('Kestrel Pumps makes', 'Your team makes');
    f.modes.scripts.push(draft);
  }
  const video = await f.start();
  assert.equal(video.state, 'SCRIPT', video.error);
  const item = f.root + '/' + video.id;
  await f.admin('post', item + '/approve', { revision: video.revision }).expect(202);
  const ready = await f.done();
  assert.equal(ready.state, 'READY', ready.error);
  const { body } = await f
    .admin('put', item + '/share', { on: true, revision: ready.revision })
    .expect(200);
  const watch = (suffix = '') =>
    request(f.app)
      .get(new URL(body.url).pathname + suffix)
      .set('Host', 'video.example.com');
  return { ...f, watch, item, revision: body.video.revision };
}

test('later renames, a removed service and a locked stage leave the original link manageable', async (t) => {
  const { db, p, id, admin, root, item, stage, watch, revision, list } = await sharedVideo(t);
  db.prepare('UPDATE leads SET name=contact_name WHERE project_id=? AND id=?').run(p, id);
  const page = await watch().expect(200);
  assert.match(page.text, /Kestrel Pumps/);
  assert.doesNotMatch(page.text, /Hannah/);
  db.exec("UPDATE brands SET services_json='[]'");
  assert.equal((await list())[0].other, true);
  await admin('put', item + '/share', { on: true, revision }).expect(409);
  stage('NOT_A_FIT');
  assert.equal((await admin('get', root).expect(200)).body.eligible, false);
  await watch('/video').expect(200);
  await admin('get', item + '/file').expect(200);
  const off = await admin('put', item + '/share', { on: false, revision }).expect(200);
  await watch().expect(404);
  await admin('delete', item, { revision: off.body.video.revision }).expect(200);
  assert.deepEqual(await list(), []);
});

test('person records have a generic public title and a missing film blocks email and fails on startup', async (t) => {
  const { db, admin, p, id, lead, item, revision, watch, dir, config } = await sharedVideo(t, true);
  const page = await watch().expect(200);
  assert.match(page.text, /A video for you from /);
  assert.doesNotMatch(page.text, /Hannah|Weber/);
  db.prepare(
    "INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at) VALUES(?,?,'hannah@kestrel.example','First','Hi','SENT','QA','now')",
  ).run(p, id);
  await admin('post', item + '/use', { revision }).expect(200);
  fs.rmSync(dir, { recursive: true });
  const error = 'The video file is missing. Try again.';
  await admin('get', lead + '/video/prefill').expect(409, { error });
  await admin('post', item + '/use', { revision }).expect(409, { error });
  db.close();
  const restarted = createApp(config);
  try {
    assert.deepEqual(
      restarted.db
        .prepare('SELECT state,error,share_on,share_hash,share_encrypted,file FROM intro_videos')
        .get(),
      { state: 'FAILED', error, share_on: 0, share_hash: null, share_encrypted: null, file: null },
    );
  } finally {
    restarted.db.close();
  }
});

test('replace rejects a deleted target or a new row at the same revision', async (t) => {
  const { admin, start, root, ai } = await fixture(t);
  const { id, revision } = await start();
  const stale = { service, id, revision };
  await admin('delete', root + '/' + id, { revision }).expect(200);
  await admin('post', root, stale).expect(409);
  for (const action of ['/use', '/retry'])
    await admin('post', root + '/' + id + action, { revision }).expect(409);
  const next = (await admin('post', root, { service }).expect(201)).body.video;
  assert.equal(next.revision, revision);
  assert.notEqual(next.id, id);
  await admin('post', root, stale).expect(409);
  assert.equal(ai.length, 2);
  await admin('post', root, { service, id: next.id, revision }).expect(201);
});

test('sender fingerprint covers unused meeting line and claims, and planning uses the saved rules and approved brand', async (t) => {
  const { admin, start, project, root, p, db, done, ai, jobs, modes } = await fixture(t);
  db.exec("UPDATE brands SET name='Alderwing Works' WHERE id=(SELECT min(id) FROM brands)");
  const rules = (base_version: number, body: string) =>
    admin('put', '/video-rules', {
      project_id: p,
      base_version,
      title: 'Intro',
      source: 'EDITED',
      body,
    }).expect(200);
  await rules(0, 'Original instructions.');
  const { id, revision } = await start();
  const item = root + '/' + id;
  const error = 'Sender details changed. Write again.';
  await rules(1, 'Replacement instructions.');
  await admin('put', project + '/video-sender', {
    ...sender,
    meeting_uae: 'Meet in person.',
  }).expect(200);
  await admin('put', item + '/script', { ...script, revision }).expect(409, { error });
  await admin('post', item + '/approve', { revision }).expect(409, { error });
  await admin('put', project + '/video-sender', { ...sender, also: '' }).expect(200);
  modes.badMovie = true;
  await admin('post', item + '/approve', { revision }).expect(202);
  const failure = await done();
  assert.equal(failure.state, 'FAILED');
  assert.match(ai[1].system, /Original instructions/);
  assert.doesNotMatch(ai[1].system, /Replacement instructions/);
  assert.equal(jobs[0].sender.brand, 'Alderwing Works');
  assert.equal(jobs[0].sender.also, '');
  await admin('put', project + '/video-sender', { ...sender, facts: ['Different claim.'] }).expect(
    200,
  );
  await admin('post', item + '/retry', { revision: failure.revision }).expect(409, { error });
});

test('the worker checks evidence before repair and role before publishing a late file', async (t) => {
  const { admin, start, root, db, p, id, done, ai, jobs, modes, dir, resume } = await fixture(t);
  const video = await start();
  const item = root + '/' + video.id;
  modes.boards.push({});
  modes.planning = () => {
    db.prepare("UPDATE dna_sources SET superseded_at='now' WHERE project_id=? AND lead_id=?").run(
      p,
      id,
    );
  };
  await admin('post', item + '/approve', { revision: video.revision }).expect(202);
  const failed = await done();
  assert.equal(failed.state, 'FAILED');
  assert.match(failed.error, /Company DNA|facts/);
  assert.equal(ai.length, 2);
  assert.equal(jobs.length, 0);
  db.prepare('UPDATE dna_sources SET superseded_at=NULL WHERE project_id=? AND lead_id=?').run(
    p,
    id,
  );
  modes.planning = undefined;
  modes.wait = async () => {
    db.exec("UPDATE accounts SET role='researcher' WHERE role='admin'");
  };
  await admin('post', item + '/retry', { revision: failed.revision }).expect(202);
  await resume();
  const result = db.prepare('SELECT state,error FROM intro_videos').get() as {
    state: string;
    error: string;
  };
  assert.equal(result.state, 'FAILED');
  assert.match(result.error, /approver/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('the worker accepts a stage change after approval, with a word-bounded company name', async (t) => {
  const { admin, start, root, stage, modes, db, p, id, jobs, done } = await fixture(t);
  const prefix = 'Kestrel Pumps ' + 'X'.repeat(100);
  db.prepare('UPDATE leads SET name=? WHERE project_id=? AND id=?').run(
    prefix + ' Solutions',
    p,
    id,
  );
  const draft = structuredClone(script);
  draft.scenes[0].voice = draft.scenes[0].voice.replace('Kestrel Pumps', prefix);
  modes.scripts.push(draft);
  modes.planning = () => stage('NOT_A_FIT');
  const video = await start();
  await admin('post', root + '/' + video.id + '/approve', { revision: video.revision }).expect(202);
  assert.equal((await done()).state, 'READY');
  assert.equal(jobs[0].company.name, prefix);
});

test('20,000-company list and playback avoid project summaries, selected files use one scoped statement', async (t) => {
  const { db, admin, p, id, root, item } = await sharedVideo(t);
  db.prepare(
    `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<19999)
    INSERT INTO leads(project_id,name,name_key,created_at,updated_at)
    SELECT ?, 'Larkspur Works '||i,'larkspur'||i,'now','now' FROM n`,
  ).run(p);
  const sql: string[] = [];
  const prepare = db.prepare.bind(db);
  t.mock.method(db, 'prepare', (query: string) => {
    sql.push(query);
    return prepare(query);
  });
  const times: number[] = [];
  for (let n = 0; n < 7; n++) {
    const start = performance.now();
    await admin('get', root).expect(200);
    times.push(performance.now() - start);
  }
  const median = times.sort((a, b) => a - b)[3];
  t.diagnostic('20,000 companies, median list time ' + median.toFixed(1) + ' ms');
  assert.ok(median < 50);
  await admin('get', item + '/file')
    .set('Range', 'bytes=4-7')
    .expect(206);
  assert.ok(!sql.some((q) => q.includes('preserved_lead_count')));
  sql.length = 0;
  companyMovies(
    db,
    p,
    Array.from({ length: 500 }, (_, i) => id + i),
  );
  companyMovies(db, p);
  assert.equal(sql.length, 2);
  assert.match(sql[0], /lead_id IN/);
  assert.doesNotMatch(sql[1], /lead_id/);
});

test('losing project membership after approval stops the repair request', async (t) => {
  const { admin, session, p, db, start, root, modes, ai, jobs, done } = await fixture(t);
  const video = await start();
  const username = 'intro-reviewer';
  const { body: user } = await admin('post', '/users', {
    username,
    role: 'researcher',
    name: 'Reviewer',
    password: 'Disposable-Video-Only-2026!',
  }).expect(201);
  await admin('put', '/users/' + user.id + '/projects', { project_ids: [p] }).expect(200);
  const bda = await session(username);
  modes.boards.push({});
  modes.planning = () => {
    db.prepare('DELETE FROM project_members WHERE project_id=? AND account_id=?').run(p, user.id);
  };
  await bda('post', root + '/' + video.id + '/approve', { revision: video.revision }).expect(202);
  const result = await done();
  assert.equal(result.state, 'FAILED');
  assert.match(result.error, /approver/);
  assert.equal(ai.length, 2);
  assert.equal(jobs.length, 0);
});

test('invalid sentences are refused during drafting and editing before planning', async (t) => {
  const { admin, start, root, modes, jobs } = await fixture(t);
  const bad = structuredClone(script);
  bad.scenes[0].voice = 'Too many. '.repeat(9) + bad.scenes[0].voice;
  modes.scripts.push(bad, bad);
  const failed = await start();
  assert.equal(failed.state, 'FAILED');
  assert.match(failed.error, /2 to 8/);
  const item = root + '/' + failed.id;
  const draft = (await admin('post', item + '/retry', { revision: failed.revision }).expect(200))
    .body.video;
  bad.scenes[0].voice = 'x'.repeat(301) + '. ' + script.scenes[0].voice;
  const rejected = await admin('put', item + '/script', {
    ...bad,
    revision: draft.revision,
  }).expect(400);
  assert.match(rejected.body.error, /300 characters/);
  assert.equal(jobs.length, 0);
});
