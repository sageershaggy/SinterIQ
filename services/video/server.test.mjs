import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const token = 't'.repeat(40),
  port = 18792;
const png = 'data:image/png;base64,AAAA';
const job = () => ({
  script: {
    scenes: Array.from({ length: 5 }, (_, i) => ({
      name: 'Scene ' + i,
      sentences: ['One.', 'Two.'],
    })),
  },
  storyboard: { drawings: {}, scenes: [1, 2, 3, 4, 5] },
  look: { ink: '#000000', accent: '#ffcc00', on_accent: '#000000', paper: '#ffffff' },
  company: { name: 'Sample Clinic' },
  sender: {
    brand: 'Alderwing Works',
    logo: png,
    facts: ['A fact'],
    meeting: 'm',
    reply: 'r',
    person: 'p',
    website: 'w',
    email: 'e',
    also: 'a',
  },
});
test('the Flow end card carries the fixed Innovista sender email and site below the CTA', () => {
  const html = readFileSync(new URL('page/flow.html', import.meta.url), 'utf8');
  const card = html.slice(html.indexOf('<div id="end"'), html.indexOf('<div id="cta"'));
  assert.match(card, /<div class="mail">humaira@innovistadigi\.com<\/div>/);
  assert.match(card, /<div class="web">innovistadigi\.com<\/div>/);
  assert.match(card, /AI-generated actors and voice<br>· Illustrative/);
  assert.match(html, /\['WhatsApp','Message'\]\.includes\(demo.channel\).*GREY2/);
  assert.doesNotMatch(html, /Next morning/);
});

test('Flow draws the sample and driver attribution only for the matching reply', () => {
  const html = readFileSync(new URL('page/flow.html', import.meta.url), 'utf8');
  const script = html.split('<script>')[1].split('</script>')[0];
  const node = () => ({
    children: [],
    append(child) {
      this.children.push(child);
    },
    before(child) {
      this.children.push(child);
    },
  });
  const draw = (text, attachments) => {
    const next = node();
    const document = {
      querySelector: (s) => (s === '#sum .next' ? next : node()),
      createElement: node,
      getElementById: () => ({ content: { cloneNode: node } }),
    };
    const data = {
      chat: [{}, {}, { text, attachments }],
      rows: [
        { icon: 'pdf', value: 'Police report', note: 'Damage and full-car photos' },
        { icon: 'car', value: '2021 Lexus RX', note: 'I can drive it.' },
      ],
    };
    runInNewContext(
      script + '\ndemo = data; buildSummary("Check garage eligibility with the insurer");',
      { window: {}, document, data },
    );
    const content = (el) => (el.textContent || '') + el.children.map(content).join('');
    return content(next);
  };
  const summary = draw('Orient. 2021 Lexus RX. I can drive it.', [
    { kind: 'pdf', label: 'Police report' },
  ]);
  assert.match(summary, /Police report \(sample\)/);
  assert.match(summary, /Driver says it can be driven/);
  assert.doesNotMatch(draw('Orient.', []), /sample|Driver says/);
});

test('Flow scrolls the whole date out when longer bubbles reach the header', () => {
  const html = readFileSync(new URL('page/flow.html', import.meta.url), 'utf8');
  const script = html.split('<script>')[1].split('</script>')[0];
  const day = { always: true, h: 62, el: { style: {} } };
  const message = { always: true, h: 900, el: { style: {} } };
  const layout = runInNewContext(
    script +
      `
      timing = {a2: 11.2};
      VIEW_H = 1094;
      ITEMS.push(byK.day = day, byK.m1 = message);
      () => layoutChat(8)
    `,
    { window: {}, day, message },
  );
  for (message.h = 900; message.h < 1100; message.h++) {
    layout();
    const top = parseFloat(day.el.style.transform.slice('translateY('.length));
    assert.ok(top >= 0 || top + day.h <= 0, 'clipped at ' + message.h);
  }
});

test('Flow cuts from the site or search to an opaque form at the scheduled frame', () => {
  const source = readFileSync(new URL('page/flow-screens.js', import.meta.url), 'utf8');
  for (const [type, cut] of [
    [3, 214],
    [5, 265],
  ]) {
    const panels = [];
    const build = runInNewContext(source + '\nbuildScreen', {
      $: () => ({}),
      add(parent, cls) {
        const el = { style: {}, firstChild: {}, classList: { toggle() {} }, querySelector() {} };
        parent.lastChild = el;
        if (cls === 'scene') panels.push(el);
        return el;
      },
      fit() {},
      eOut: (v) => v,
      seg: (f, a, b) => Math.max(0, Math.min(1, (f - a) / (b - a))),
    });
    const screen = { services: [], enquiry: 'Which plans do you need?' };
    const { frames, render } = build({ type, demo: { screen }, timing: { sum: 465 } });
    assert.ok(frames.includes(cut));
    for (const frame of [cut - 1, cut, cut + 4, cut - 1]) {
      render(frame);
      const visible = panels.filter((p) => p.style.visibility !== 'hidden');
      assert.equal(visible.length, 1);
      assert.equal(visible[0], panels[Number(frame >= cut)]);
      assert.equal(Number(visible[0].style.opacity ?? 1), 1);
    }
  }
});

test('refuses a job that is not safe before it starts any work', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'video-test-'));
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'server.mjs')], {
    env: {
      ...process.env,
      VIDEO_TOKEN: token,
      PORT: port,
      HOST: '127.0.0.1',
      WORK_DIR: path.join(directory, 'work'),
      PYTHON: 'no-such-program',
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    await stop(p);
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (b, key = token) =>
    fetch(`http://127.0.0.1:${port}/check`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key },
      body: JSON.stringify(b),
    });
  for (let i = 0; i < 50; i++) {
    try {
      await send({});
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  assert.equal((await send(job(), 'wrong')).status, 401);
  const refused = async (change) => {
    const b = job();
    change(b);
    const r = await send(b);
    assert.equal(r.status, 400);
    return (await r.json()).error;
  };
  for (const svg of [
    '<svg viewBox="0 0 9 9"><script>alert(1)</script></svg>',
    '<svg viewBox="0 0 9 9" onload="alert(1)"><path d="M0 0"/></svg>',
    '<svg viewBox="0 0 9 9"><foreignObject><iframe src="file:///etc/passwd"/></foreignObject></svg>',
    '<svg viewBox="0 0 9 9"><image href="file:///etc/passwd"/></svg>',
    '<svg viewBox="0 0 9 9"><rect fill="url(http://example.com/a)"/></svg>',
  ])
    assert.match(await refused((b) => (b.storyboard.drawings.a = svg)), /plain shapes/);
  assert.match(await refused((b) => (b.script.say = { a: 'x'.repeat(61) })), /pronunciations/);
  assert.match(
    await refused(
      (b) =>
        (b.script.say = Object.fromEntries(Array.from({ length: 21 }, (_, i) => ['w' + i, 'x']))),
    ),
    /pronunciations/,
  );
  assert.match(await refused((b) => (b.script.say = ['a'])), /pronunciations/);
  for (const photos of [
    { photo1: 'https://example.com/a.webp' },
    { photo1: 'data:image/svg+xml;base64,AAAA' },
    { '../a': png },
    [png],
    Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['photo' + i, png])),
  ])
    assert.match(await refused((b) => (b.company.photos = photos)), /photos/);
  // A clean job gets past the checks and stops at the missing voice program.
  const good = job();
  good.storyboard.drawings.a =
    '<svg viewBox="0 0 9 9"><rect x="0" y="0" width="9" height="9" fill="#ccc"/></svg>';
  good.script.say = { Shahmin: 'Shah-meen' };
  good.sender.also = '';
  for (const seconds of [[10, 60], [60, 300], [60, 61], ['60', 90], [60]])
    assert.match(await refused((b) => (b.seconds = seconds)), /length/);
  good.seconds = [45, 120];
  good.company.photos = { photo1: png };
  good.sender.facts = ['x'.repeat(90)];
  good.sender.person = 'x'.repeat(160);
  await refused((b) => (b.sender.facts = ['x'.repeat(91)]));
  await refused((b) => (b.sender.person = 'x'.repeat(161)));
  await refused((b) => (b.company.name = 'x'.repeat(121)));
  await refused((b) => (b.script.scenes[0].sentences[0] = 'x'.repeat(301)));
  assert.equal((await send(good)).status, 500);
});

import { once } from 'node:events';
import { voiceCache } from './voice-cache.mjs';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('cached voice expires 15 minutes after last use', async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'voice-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const voices = voiceCache(folder);
  writeFileSync(path.join(folder, 'voice.wav'), 'audio');
  await voices.use('first');
  voices.idle();
  t.mock.timers.tick(14 * 60000);
  await voices.use('first');
  voices.idle();
  t.mock.timers.tick(14 * 60000);
  assert.equal(existsSync(folder), true);
  t.mock.timers.tick(60000);
  await voices.use('first');
  assert.equal(existsSync(folder), false);
});

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'close');
  child.kill();
  await closed;
}

async function waitUntilFree(url, headers) {
  for (let i = 0; i < 100; i++) {
    try {
      const health = await (await fetch(url + '/health', { headers })).json();
      if (health.healthy && !health.busy) return;
    } catch {
      /* server is starting */
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail('Test service unavailable');
}

test('Flow accepts four 50 MB takes and distinguishes invalid edits from worker failures', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'flow-worker-'));
  const url = 'http://127.0.0.1:' + (port + 2);
  const headers = { authorization: 'Bearer ' + token };
  const child = spawn(process.execPath, [path.join(import.meta.dirname, 'server.mjs')], {
    env: {
      ...process.env,
      VIDEO_TOKEN: token,
      PORT: port + 2,
      HOST: '127.0.0.1',
      WORK_DIR: path.join(dir, 'work'),
      PATH: dir, // No ffprobe. Reaching the probe proves the input passed the size checks.
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  t.after(async () => {
    await stop(child);
    rmSync(dir, { recursive: true, force: true });
  });
  const send = async (body) => {
    await waitUntilFree(url, headers);
    return fetch(url + '/flow', { method: 'POST', headers, body, duplex: 'half' });
  };
  const invalid = await send(JSON.stringify({ takes: [] }));
  assert.equal(invalid.status, 409);
  assert.match((await invalid.json()).problems[0], /trim/);

  const demo = {
    day: '',
    nextDay: 'Next morning',
    channel: 'Message',
    staffRole: 'Advisor',
    title: 'Enquiry',
    rows: [{ icon: 'detail', label: 'Item', value: 'Sample', note: '' }],
    chat: ['a b', 'Ask', 'Sample', 'Reply'].map((text, i) => ({
      sender: i % 2 ? 'assistant' : 'customer',
      time: '10:40',
      text,
    })),
  };
  const graphic = { company: 'Private company', demo, next: 'Next' };
  const takes = ['s1', 's3', 's4', 's5'].map((id) => ({
    id,
    format: 'mp4',
    captions: ['a', 'b'],
    in: 0,
    gain: 0,
    data: 'YQ==',
  }));
  for (const patch of [
    { logo: 'https://external.invalid/logo.png', logoLight: false },
    { logo: 'data:image/svg+xml;base64,YQ==', logoLight: true },
    { demo: { ...demo, chat: demo.chat.slice(0, 3) } },
    { demo: { ...demo, rows: [] } },
    { story_type: 9 },
    { story_type: 2, demo: { ...demo, chat: [], screen: { items: [] } } },
    { story_type: 3, demo: { ...demo, chat: [], screen: { tasks: ['a', 'b', 'c', 'd'] } } },
    {
      story_type: 5,
      demo: { ...demo, chat: [], screen: { offer: 'a'.repeat(39), area: '', enquiry: 'x' } },
    },
  ]) {
    assert.equal((await send(JSON.stringify({ ...graphic, takes, ...patch }))).status, 409);
  }
  // Stream the base64 to avoid building a second 267 MB payload in the test runner.
  async function* body(oversize) {
    // A stored logo has a separate budget from the four uploads.
    const png = Buffer.alloc(200 * 1024);
    png.set(Buffer.from('89504e470d0a1a0a0000000d4948445200000190000000c8', 'hex'));
    const logo = 'data:image/png;base64,' + png.toString('base64');
    yield JSON.stringify({ ...graphic, logo, logoLight: false }).slice(0, -1) + ',"takes":[';
    const block = 'A'.repeat(1_000_000);
    for (const id of ['s1', 's3', 's4', 's5']) {
      if (id !== 's1') yield ',';
      const format = id === 's1' || id === 's4' ? 'mp4' : 'wav';
      const captions = id === 's5' ? ['a', 'b', 'c'] : ['a', 'b'];
      const take = JSON.stringify({ id, format, captions, in: 0, gain: 0 });
      yield take.slice(0, -1) + ',"data":"';
      const size = oversize ? (id === 's1' ? 50_000_001 : 3) : 50_000_000;
      let remaining = Math.floor(size / 3) * 4;
      while (remaining >= block.length) {
        yield block;
        remaining -= block.length;
      }
      yield block.slice(0, remaining) + Buffer.alloc(size % 3).toString('base64');
      yield '"}';
    }
    yield ']}';
  }
  assert.equal((await send(body(true))).status, 409);
  const failed = await send(body(false));
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), {
    error: 'The video could not be assembled. Try again; if it fails again, tell the Manager.',
  });
  await waitUntilFree(url, headers);
  assert.match(stderr, /ffprobe.*ENOENT/);
  assert.ok(!stderr.includes(token));
  assert.doesNotMatch(stderr, /Private company|AAAAAAA/);
});

test('a successful render removes the script, timings and audio kept after check', async (t) => {
  // Run a disposable copy with local stand-ins for both child programs.
  const dir = mkdtempSync(path.join(tmpdir(), 'video-render-'));
  const service = path.join(dir, 'services', 'video'),
    work = path.join(dir, 'work');
  mkdirSync(service, { recursive: true });
  mkdirSync(path.join(dir, 'shared'));
  for (const file of [
    'server.mjs',
    'voice-cache.mjs',
    'flow.mjs',
    'flow-art.mjs',
    '../../shared/flow-kit.ts',
    '../../shared/flow-timing.ts',
    '../../shared/drawing.ts',
    '../../shared/intro-video-limits.ts',
  ])
    copyFileSync(path.join(import.meta.dirname, file), path.join(service, file));
  writeFileSync(
    path.join(service, 'narrate.py'),
    `
    const fs=require('node:fs'), folder=process.argv[2];
    fs.writeFileSync(folder+'/timing.json', '{"length":75}');
    fs.writeFileSync(folder+'/voice.wav','sample');
  `,
  );
  writeFileSync(
    path.join(service, 'shoot.cjs'),
    `
    require('node:fs').writeFileSync(process.argv[2]+'/video.mp4','film');
    console.log('{"problems":[]}');
  `,
  );
  const host = '127.0.0.1',
    url = 'http://' + host + ':' + (port + 1);
  const child = spawn(process.execPath, [path.join(service, 'server.mjs')], {
    env: {
      ...process.env,
      PYTHON: process.execPath,
      VIDEO_TOKEN: token,
      PORT: port + 1,
      HOST: host,
      WORK_DIR: work,
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    await stop(child);
    rmSync(dir, { recursive: true, force: true });
  });
  const headers = { authorization: 'Bearer ' + token };
  const send = async (route) =>
    fetch(url + route, { method: 'POST', headers, body: JSON.stringify(job()) });
  await waitUntilFree(url, headers);
  assert.equal((await send('/check')).status, 200);
  await waitUntilFree(url, headers);
  const voices = path.join(work, 'voices');
  assert.equal(readdirSync(voices).length, 1);
  assert.equal(await (await send('/render')).text(), 'film');
  await waitUntilFree(url, headers);
  assert.deepEqual(readdirSync(work), []);
});

test('page fits approved brand text, omits blank Also and rejects inherited drawings without a browser', async () => {
  const nodes = {};
  function element(tag) {
    return {
      tag,
      children: [],
      style: {},
      classList: { add() {} },
      append(...items) {
        this.children.push(...items);
        this.lastChild = this.children.at(-1);
      },
    };
  }
  const document = {
    fonts: [],
    images: [],
    createElement: element,
    getElementById(id) {
      return (nodes[id] ??= {
        ...element(id),
        firstChild: {},
        offsetLeft: id === 'corner' ? 1600 : 60,
        scrollWidth: 3000,
      });
    },
  };
  const sender = { ...job().sender, also: '' };
  const context = {
    document,
    VIDEO: {
      timing: {
        length: 60,
        scenes: [
          {
            start: 0,
            lines: [
              { start: 0, end: 2, text: 'One.' },
              { start: 2, end: 60, text: 'Two.' },
            ],
          },
        ],
      },
      storyboard: { drawings: {}, scenes: [{ kind: 'call', items: [] }] },
      sender,
    },
  };
  context.window = context;
  const source = readFileSync(new URL('page/engine.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  await context.ready();
  assert.equal(nodes.label.textContent, 'Alderwing Works concept demo · Sample data');
  assert.match(nodes.label.style.transform, /scale\(0\./);
  assert.match(
    readFileSync(new URL('page/style.css', import.meta.url), 'utf8'),
    /#label\{[^}]*white-space:\s*nowrap/,
  );
  assert.equal(nodes.stage.children[0].children[2].children.length, 3);
  assert.equal(context.drawing('constructor'), null);
  context.VIDEO.storyboard.drawings.bad = 1;
  assert.equal(context.drawing('bad'), null);
});
