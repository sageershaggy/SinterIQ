import { createRequire } from 'node:module';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { flowBand, internalStory, openingBand, lanes, isFlow } from '../../shared/flow-kit.ts';

const require = createRequire(import.meta.url);
const asset = (name) => readFile(path.join(import.meta.dirname, name));
const frameAt = (seconds) => Math.ceil(seconds * 30 - 1e-7);

// Render all moving frames, but only one PNG per hold. The concat demuxer
// repeats the stills at their original frame boundaries without filling tmpfs.
function changes(shot, timing, rows, screenFrames) {
  const frames = new Set([0]);
  const offset = shot.id === 's3' ? timing.sum : 0;
  for (const c of shot.cues) {
    frames.add(offset + frameAt(c.start));
    frames.add(offset + frameAt(c.end));
  }
  if (shot.id === 's3') {
    const animate = (start, length) => {
      for (let i = 0; i <= length; i++) frames.add(start + i);
    };
    if (screenFrames) {
      for (const f of screenFrames) frames.add(f);
      animate(Math.round(timing.a1 * 30) - 7, 7);
    } else {
      for (const t of [timing.a1, timing.a2]) animate(Math.round(t * 30) - 30, 39);
      animate(Math.round(timing.c2 * 30), 9);
    }
    frames.add(offset);
    for (let i = 1; i <= rows; i++) animate(offset + 15 * i, 9);
  }
  if (shot.id === 's5') frames.add(timing.end);
  return [...frames].filter((f) => f < shot.frames).sort((a, b) => a - b);
}

export async function artwork(job, input, timeline, chatFrames, endFrames, signal, env) {
  const { company, logo, logoLight, demo, next } = input;
  const close = timeline[3];
  // The approved exchange lasts 465 frames. Once the opening hold reaches
  // 1.2 s, trim the request's hold, keeping at least 3 s before the sample.
  const timing = {
    sum: chatFrames,
    a1: Math.max(36, chatFrames - 363) / 30,
    c2: (chatFrames - 243) / 30,
    a2: (chatFrames - 129) / 30,
    cta: frameAt(close.cues[2].start),
    end: close.frames - endFrames,
  };
  const innovista = 'data:image/png;base64,' + (await asset('innovista.png')).toString('base64');
  const html = (await asset('page/flow.html')).toString();
  const font = (await asset('fonts/noto-latin.woff2')).toString('base64');
  if (!env.PROFILE || (process.platform === 'win32' && !(await stat(env.PROFILE)).isDirectory()))
    throw new Error('Configure the persistent Chromium profile');
  const { chromium } = require(env.PLAYWRIGHT || 'playwright');
  signal.throwIfAborted();
  const context = await chromium.launchPersistentContext(env.PROFILE, {
    env,
    headless: true,
    viewport: { width: 1080, height: 1920 },
    executablePath: env.CHROMIUM_EXECUTABLE,
    offline: true,
    serviceWorkers: 'block',
  });
  const stop = () => void context.close().catch(() => {});
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    await context.route('**/*', (route) => route.abort());
    const page = await context.newPage();
    await page.setContent(html);
    await page.addStyleTag({ content: (await asset('page/flow-screens.css')).toString() });
    await page.addScriptTag({ content: (await asset('page/flow-screens.js')).toString() });
    // Segoe UI Variable Display is Windows-only. Match its measured line
    // breaks with the bundled Noto Sans on the offline Linux worker.
    await page.addStyleTag({
      content: `@font-face{font-family:Noto;src:url(data:font/woff2;base64,${font});
        font-weight:100 900;size-adjust:93%;ascent-override:115%;descent-override:30%;line-gap-override:0%}`,
    });
    const type = input.story_type ?? 1;
    const screenFrames = await page.evaluate((data) => window.setup(data), {
      type,
      band: flowBand(type, demo.channel),
      lanes,
      openingBand: openingBand(type, demo),
      firstSpeaker: internalStory(type) ? 'Owner' : 'Customer',
      company,
      logo,
      logoLight,
      demo,
      next,
      timing,
      innovista,
    });
    for (const shot of timeline) {
      const { id } = shot;
      const frames = changes(shot, timing, demo.rows.length, screenFrames);
      const list = [];
      for (const [i, frame] of frames.entries()) {
        signal.throwIfAborted();
        const t = (frame - (id === 's3' ? chatFrames : 0)) / 30;
        const caption = shot.cues.find((c) => t >= c.start - 1e-8 && t < c.end - 1e-8)?.text;
        await page.evaluate((args) => window.render(...args), [id, frame, caption]);
        const file = id + '-' + frame + '.png';
        await page.screenshot({ path: path.join(job, file), omitBackground: isFlow(id) });
        const entry = 'file ' + file + '\noption framerate 30\n';
        list.push(entry, 'duration ' + ((frames[i + 1] ?? shot.frames) - frame) / 30 + '\n');
        if (i === frames.length - 1) list.push(entry);
      }
      await writeFile(path.join(job, id + '.txt'), list.join(''));
    }
  } finally {
    signal.removeEventListener('abort', stop);
    await context.close();
  }
}
