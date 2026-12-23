// Usage: shoot.cjs <job folder> check | stills t1,t2 | video
// The folder holds timing.json, storyboard.json, look.json and voice.wav. It gets video.mp4 and sheet.png.
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), { pathToFileURL } = require('url');
const [folder, mode, list] = process.argv.slice(2), fps = 30, ff = process.env.FFMPEG || 'ffmpeg';
const job = path.resolve(folder), read = (f) => JSON.parse(fs.readFileSync(path.join(job, f), 'utf8'));
const timing = read('timing.json'), look = read('look.json'), data = { timing, storyboard: read('storyboard.json'), ...look };
(async () => {
  const c = await chromium.launchPersistentContext(process.env.PROFILE || '/tmp/profile', { headless: true, viewport: { width: 1920, height: 1080 } });
  // Nothing in a video may load from outside this folder.
  const base = pathToFileURL(__dirname + path.sep).href, own = [base + 'page/', base + 'fonts/'];
  await c.route('**/*', (r) => { const u = r.request().url(); return u.startsWith('data:') || (own.some((x) => u.startsWith(x)) && !/\.\.|%2e/i.test(u)) ? r.continue() : r.abort(); });
  await c.route('**/video.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'const VIDEO=' + JSON.stringify(data) + ';for(const [k,v] of Object.entries(VIDEO.look))document.documentElement.style.setProperty(k,v)' }));
  let problems = [];
  const open = async () => {
    const p = await c.newPage(); p.on('pageerror', (e) => problems.push('Page error: ' + e.message));
    await p.goto(own[0] + 'index.html');
    problems.push(...(await p.evaluate(() => ready()))); return p;
  };
  try {
    if (mode === 'check') await open();
    else if (mode === 'stills') { const p = await open(); for (const t of list.split(',')) { await p.evaluate((x) => seek(x), +t); await p.screenshot({ path: path.join(job, `still-${t.padStart(5, '0')}.png`) }); } }
    else {
      const total = Math.round(timing.length * fps), n = Number(process.env.WORKERS || 2), parts = [];
      await Promise.all(Array.from({ length: n }, async (_, w) => {
        const p = await open(), from = Math.floor((total * w) / n), to = Math.floor((total * (w + 1)) / n); parts[w] = path.join(job, `part-${w}.mp4`);
        const e = spawn(ff, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', fps, '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-vf', 'scale=in_range=pc:out_range=tv:out_color_matrix=bt709', parts[w]], { stdio: ['pipe', 'inherit', 'inherit'] });
        const closed = new Promise((r, x) => e.on('close', (code) => (code ? x(new Error('ffmpeg stopped with ' + code)) : r())));
        for (let i = from; i < to; i++) { await p.evaluate((x) => seek(x), i / fps); if (!e.stdin.write(await p.screenshot({ type: 'jpeg', quality: 94 }))) await new Promise((r) => e.stdin.once('drain', r)); }
        e.stdin.end(); await closed;
      }));
      const names = path.join(job, 'parts.txt'), film = path.join(job, 'video.mp4');
      fs.writeFileSync(names, parts.map((x) => `file '${path.basename(x)}'`).join('\n'));
      execFileSync(ff, ['-y', '-loglevel', 'error', '-f', 'concat', '-i', names, '-i', path.join(job, 'voice.wav'), '-c:v', 'copy', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '48000', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', film]);
      execFileSync(ff, ['-y', '-loglevel', 'error', '-i', film, '-vf', 'fps=1/5,scale=640:-1,tile=4x5', '-frames:v', '1', path.join(job, 'sheet.png')]);
      for (const f of [...parts, names]) fs.unlinkSync(f);
    }
  } finally { await c.close(); }
  problems = [...new Set(problems)];
  console.log(JSON.stringify({ problems }));
})().catch((e) => { console.error(e); process.exit(1); });
