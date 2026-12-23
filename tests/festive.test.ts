import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { inSeason, readChoices, resolveSeason, saveChoices } from '../src/festive/preferences';
import { dailySnowman, startSnow } from '../src/festive/snow';
import type { Winter } from '../src/festive/Festive';
import type { TaskItem } from '../shared/tasks';

const hooks = registerHooks({
  load(url, ctx, next) {
    return url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : next(url, ctx);
  },
});
const { default: Decorations } = await import('../src/festive/Decorations');
const { default: Controls } = await import('../src/festive/Controls');
const { completeTask, reopenTask } = await import('../src/MyTasks');
hooks.deregister();

const dec = (day: number) => new Date(2026, 11, day, 23, 59);
const jan = (day: number) => new Date(2027, 0, day, 0, 1);
test('Automatic changes on local dates. Manual choices last through January 7 only', () => {
  for (const [date, season] of [
    [dec(0), null],
    [dec(1), 'christmas'],
    [dec(26), 'christmas'],
    [dec(27), 'year'],
    [dec(31), 'year'],
    [jan(1), 'year'],
    [jan(3), 'year'],
    [jan(4), null],
    [jan(7), null],
    [jan(8), null],
  ] as const) {
    assert.equal(resolveSeason(date, 'auto'), season);
    assert.equal(resolveSeason(date, 'off'), null);
    const available = +date >= +dec(1) && +date <= +jan(7);
    assert.equal(inSeason(date), available);
    for (const choice of ['quiet', 'christmas', 'year'] as const)
      assert.equal(resolveSeason(date, choice), available ? choice : null);
  }
});

function browser(t: import('node:test').TestContext, storage: object) {
  const target = Object.assign(new EventTarget(), { localStorage: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: target });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
  });
  return target;
}

test('choices and daily progress belong to the signed-in account', (t) => {
  const values = new Map<string, string>();
  browser(t, {
    getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value),
  });
  assert.deepEqual(readChoices(2), { theme: 'auto', snow: 'light' });
  saveChoices(2, { theme: 'quiet', snow: 'heavy' });
  saveChoices(3, { theme: 'off', snow: 'off' });
  assert.deepEqual(readChoices(2), { theme: 'quiet', snow: 'heavy' });
  assert.deepEqual(readChoices(3), { theme: 'off', snow: 'off' });
  const man = dailySnowman(2, dec(31));
  man.catchFlake();
  assert.equal(dailySnowman(2, dec(31)).count, 1);
  assert.equal(dailySnowman(3, dec(31)).count, 0);
  for (let i = 0; i < 110; i++) man.catchFlake();
  assert.equal(dailySnowman(2, dec(31)).count, 100);
  assert.equal(dailySnowman(2, jan(1)).count, 0);
});

test('broken and restricted storage allow session choices and catching snow', (t) => {
  const fail = () => {
    throw new Error('Blocked');
  };
  const storage = { getItem: () => '{', setItem: fail };
  browser(t, storage);
  assert.deepEqual(readChoices(1), { theme: 'auto', snow: 'light' });
  storage.getItem = () =>
    JSON.stringify({ theme: 'toString', snow: 'light', count: -1, day: jan(1).toDateString() });
  assert.deepEqual(readChoices(1), { theme: 'auto', snow: 'light' });
  assert.equal(dailySnowman(1, jan(1)).count, 0);
  storage.getItem = fail;
  saveChoices(1, { theme: 'year', snow: 'heavy' });
  assert.deepEqual(readChoices(1), { theme: 'auto', snow: 'light' });
  const man = dailySnowman(1, jan(1));
  man.catchFlake();
  assert.equal(man.count, 1);
  man.reset();
  assert.equal(man.count, 0);
});

const winter: Winter = {
  account: 2,
  choices: { theme: 'auto', snow: 'light' },
  date: dec(26),
  rail: { current: null },
  snowman: { current: null },
  narrow: false,
  change: () => {},
};
test('both menus offer the choices and help. Snow Off keeps the scene without either canvas', () => {
  for (const accountMenu of [false, true]) {
    const html = render(h(Controls, { ...winter, accountMenu }));
    assert.match(html, /Festive theme/);
    if (accountMenu)
      for (const label of [
        'Automatic',
        'Quiet snow',
        'Christmas',
        'New Year',
        'Snow: Off',
        'Light',
        'Heavy',
        'account.festive',
      ])
        assert.ok(html.includes(label));
  }
  for (const place of ['sky', 'sidebar'] as const) {
    const props = { ...winter, season: 'christmas', place } as const;
    assert.match(render(h(Decorations, props)), /<canvas/);
    assert.doesNotMatch(
      render(h(Decorations, { ...props, choices: { theme: 'auto', snow: 'off' } })),
      /canvas|snowman/i,
    );
  }
});
test('one button uses visible text and moves from the sidebar to the page in a narrow window', () => {
  for (const narrow of [false, true]) {
    for (const place of ['sky', 'sidebar'] as const) {
      const html = render(h(Decorations, { ...winter, narrow, place, season: 'quiet' }));
      if (narrow === (place === 'sky')) {
        assert.match(
          html,
          /<button [^>]*type="button"[^>]*>.*Your snowman.*Move the mouse to catch snow.*<\/button>/s,
        );
        assert.doesNotMatch(html, /aria-label=/);
        assert.match(html, /festive-ghost/);
        assert.match(html, /data-part="-1,0"/);
      } else assert.doesNotMatch(html, /<button/);
    }
  }
});

// Run the actual click and drawing code with a manual frame clock. Count image
// draws on the visible overlay separately from the offscreen texture canvases.
function snowScene(t: import('node:test').TestContext, count: number, fallback = false) {
  const values = new Map<string, string>();
  const target = browser(t, {
    getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const progress = dailySnowman(2, dec(26));
  for (let i = 0; i < count; i++) progress.catchFlake();
  const media = Object.assign(new EventTarget(), { matches: false });
  const frames = new Map<number, FrameRequestCallback>();
  const idle = new Map<number, () => void>();
  let id = 0,
    images = 0,
    canvases = 0,
    disconnected = false;
  const schedule = (draw: () => void) => {
    idle.set(++id, draw);
    return id;
  };
  Object.assign(target, {
    innerWidth: 1200,
    innerHeight: 540,
    devicePixelRatio: 1,
    matchMedia: () => media,
    requestIdleCallback: fallback ? undefined : schedule,
    cancelIdleCallback: (key: number) => idle.delete(key),
    setTimeout: schedule,
    clearTimeout: (key: number) => idle.delete(key),
  });
  const overlay = new Set<object>();
  function canvas() {
    canvases++;
    const ctx = new Proxy(
      {
        drawImage() {
          images++;
        },
        createLinearGradient: () => ({ addColorStop() {} }),
      },
      { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) },
    );
    return {
      getContext: () => ctx,
      clientWidth: 1200,
      clientHeight: 540,
      setAttribute() {},
      toggleAttribute() {},
      removeAttribute() {},
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      remove() {
        overlay.delete(this);
      },
    } as unknown as HTMLCanvasElement;
  }
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    documentElement: { dataset: {} },
    createElement: canvas,
    body: { append: (view: object) => overlay.add(view) },
  });
  const label = { textContent: '' };
  const svg = { getBoundingClientRect: () => ({ x: 14, y: 392, width: 52, height: 58 }) };
  const man = Object.assign(new EventTarget(), {
    classList: { add() {}, remove() {}, toggle() {} },
    querySelectorAll: () => [],
    querySelector: (selector: string) => (selector === 'svg' ? svg : label),
  }) as unknown as HTMLButtonElement;
  const globals = {
    document: doc,
    Path2D: class {
      moveTo() {}
      quadraticCurveTo() {}
      closePath() {}
      ellipse() {}
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {
        disconnected = true;
      }
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      frames.set(++id, cb);
      return id;
    },
    cancelAnimationFrame: (key: number) => frames.delete(key),
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
  });
  const stop = startSnow(canvas(), canvas(), man, progress, 'light', null);
  let now = performance.now();
  return {
    target,
    doc,
    media,
    idle,
    frames,
    overlay,
    label,
    progress,
    saved: () => dailySnowman(2, dec(26)).count,
    click: () => man.dispatchEvent(new Event('click')),
    canvases: () => canvases,
    tick(ms = 34) {
      assert.equal(frames.size, 1);
      const [key, callback] = frames.entries().next().value!;
      frames.delete(key);
      images = 0;
      callback((now += ms));
      return images;
    },
    clean() {
      stop();
      assert.ok(disconnected);
      assert.equal(frames.size + idle.size + overlay.size, 0);
      for (const name of ['pointermove', 'resize', 'keydown'])
        assert.equal(getEventListeners(target, name).length, 0);
      assert.equal(getEventListeners(doc, 'visibilitychange').length, 0);
      assert.equal(getEventListeners(man, 'click').length, 0);
      assert.equal(getEventListeners(media, 'change').length, 0);
    },
  };
}

for (const [caught, splats] of [
  [0, 0],
  [12, 4],
  [50, 18],
  [100, 36],
]) {
  test(`${caught} flakes throw ${splats} splats with one shared frame and reusable textures`, (t) => {
    const s = snowScene(t, caught);
    if (caught === 100) assert.equal(s.label.textContent, 'Built! Click to burst it');
    for (let i = 0; i < 7; i++) {
      const [key, draw] = s.idle.entries().next().value!;
      s.idle.delete(key);
      draw();
    }
    assert.equal(s.idle.size, 0);
    assert.equal(s.canvases(), 2 + 7 * 2);
    s.click();
    s.click();
    assert.equal(s.overlay.size, caught ? 1 : 0);
    s.tick();
    s.tick(10000); // a delayed frame advances by only 34 ms
    assert.equal(s.overlay.size, caught ? 1 : 0);
    for (let i = 0; i < 16; i++) s.tick();
    // At 612 ms all throws have started and no melt has finished.
    assert.equal(s.tick(), splats * 2); // water and snow per splat
    assert.equal(s.canvases(), 16 + s.overlay.size);
    for (let i = 0; i < 210; i++) s.tick();
    assert.equal(s.overlay.size, 0);
    assert.equal(s.saved(), 0);
    assert.equal(s.label.textContent, 'Move the mouse to catch snow');
    s.progress.catchFlake();
    assert.equal(s.saved(), 1);
    s.click();
    assert.equal(s.overlay.size, 1);
    s.clean();
    assert.equal(s.saved(), 0);
  });
}

test('the pointer collects again after Escape, never during the burst', (t) => {
  // Put every flake at the centre. A caught flake restarts at the top.
  t.mock.method(Math, 'random', () => 0.5);
  const s = snowScene(t, 12);
  function move(clientY: number) {
    s.target.dispatchEvent(
      Object.assign(new Event('pointermove'), { pointerType: 'mouse', clientX: 600, clientY }),
    );
    s.tick();
  }
  s.click();
  move(270);
  assert.equal(s.saved(), 12);
  s.target.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(s.saved(), 0);
  move(0);
  assert.equal(s.saved(), 60 + 24);
  assert.equal(s.label.textContent, '84 of 100 flakes');
  s.clean();
  assert.equal(s.saved(), 84);
});

for (const reason of ['Escape', 'resize', 'hidden', 'reduced motion', 'unmount']) {
  test(`${reason} ends a burst and saves zero without leaving callbacks`, (t) => {
    const s = snowScene(t, 12, reason === 'unmount');
    s.click();
    assert.equal(s.overlay.size, 1);
    if (reason === 'Escape')
      s.target.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
    if (reason === 'resize') s.target.dispatchEvent(new Event('resize'));
    if (reason === 'hidden') {
      s.doc.hidden = true;
      s.doc.dispatchEvent(new Event('visibilitychange'));
    }
    if (reason === 'reduced motion') {
      s.media.matches = true;
      s.media.dispatchEvent(new Event('change'));
    }
    if (reason === 'hidden' || reason === 'reduced motion') {
      assert.equal(s.frames.size + s.idle.size, 0);
    }
    if (reason !== 'unmount') {
      assert.equal(s.overlay.size, 0);
      assert.equal(s.saved(), 0);
      assert.equal(getEventListeners(s.target, 'keydown').length, 0);
      assert.equal(getEventListeners(s.target, 'resize').length, 0);
    }
    s.clean();
    assert.equal(s.saved(), 0);
  });
}

test('Today uses a first name and counts calendar days to the new year', () => {
  function greeting(date: Date) {
    const season = resolveSeason(date, 'auto')!;
    return render(h(Decorations, { ...winter, place: 'today', name: 'Nira Kavi', date, season }))
      .replace(/<[^>]+>/g, '')
      .replaceAll('&#x27;', "'");
  }
  assert.equal(greeting(dec(26)), "Season's greetings, Nira. Wishing you a good end to the year.");
  assert.equal(greeting(dec(27)), '5 days to 2027');
  assert.equal(greeting(dec(31)), '1 day to 2027');
  assert.equal(greeting(jan(1)), 'Happy New Year, Nira.');
});
test('only a confirmed saved completion signals a firework', async (t) => {
  const target = browser(t, {});
  let events = 0;
  target.addEventListener('imt-task-completed', () => events++);
  const task = { id: 1, project_id: 2, done_at: null } as TaskItem;
  const saved = { ...task, done_at: '2026-12-28T12:00:00Z' };
  let response = Response.json({ error: 'Refused' }, { status: 409 });
  t.mock.method(globalThis, 'fetch', async () => response);
  await assert.rejects(completeTask(task), /Refused/);
  response = Response.json(task);
  await completeTask(task);
  response = Response.json(task);
  await reopenTask(task);
  assert.equal(events, 0);
  response = Response.json(saved);
  const pending = completeTask(task);
  assert.equal(events, 0);
  await pending;
  assert.equal(events, 1);
});
