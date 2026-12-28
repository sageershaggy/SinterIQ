/* Makes one video at a time for IMT. It has no database and no internet, and caches only the most recent narration. */
import http from 'node:http';
import { assembleFlow } from './flow.mjs';
import { assemblyFailure, FlowValidationError, shotIds, uploadLimit, flowLogoLimit } from '../../shared/flow-kit.ts';
import { spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { voiceCache } from './voice-cache.mjs';
import { lengthProblem, videoLength, videoLimits as limits } from '../../shared/intro-video-limits.ts';
import { drawingProblem } from '../../shared/drawing.ts';

const token = process.env.VIDEO_TOKEN ?? '';
if (token.length < 32) throw new Error('VIDEO_TOKEN must have at least 32 characters.');
const work = process.env.WORK_DIR || '/tmp/work', here = import.meta.dirname, python = process.env.PYTHON || 'python3';
const maxBody = 9 * 1024 * 1024, hash = (x) => createHash('sha256').update(x).digest();
// Each take is independently base64 padded. Leave room for captions, edit marks and JSON.
const maxFlowBody = shotIds.length * 4 * Math.ceil(uploadLimit / 3) + 4 * Math.ceil(flowLogoLimit / 3) + 64 * 1024;
await rm(work, { recursive: true, force: true });
await mkdir(path.join(work, 'voices'), { recursive: true });
const voices = voiceCache(path.join(work, 'voices'));
let busy = false;
// The browser and the voice never see the token.
const { VIDEO_TOKEN: _token, ...childEnv } = process.env;

class Refused extends Error { constructor(status, body) { super(body.error ?? 'refused'); this.status = status; this.body = body; } }
const send = (res, status, body) => {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
};
async function read(req, limit = maxBody) {
  const parts = []; let size = 0;
  for await (const p of req) { if ((size += p.length) > limit) throw new Refused(413, { error: 'The job is too large.' }); parts.push(p); }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new Refused(400, { error: 'The job is not valid JSON.' }); }
}
const voiceEnv = process.env.VOICE_TMP ? { ...childEnv, TMPDIR: process.env.VOICE_TMP } : childEnv;
function run(cmd, args, minutes, signal, env = childEnv) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: here, env, signal, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const stop = () => { try { process.platform === 'win32' ? p.kill() : process.kill(-p.pid, 'SIGKILL'); } catch { /* already gone */ } };
    const timer = setTimeout(stop, minutes * 60_000);
    signal.addEventListener('abort', stop, { once: true });
    p.stdout.on('data', (d) => (out = (out + d).slice(-100_000))); p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`${path.basename(args[0] ?? cmd)} stopped with ${code}: ${err}`)); });
  });
}
const colour = /^#[0-9a-f]{6}$/i, picture = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const text = (x, max) => typeof x === 'string' && x.length > 0 && x.length <= max;
/** The app has checked the plan already. This only guards what this service itself depends on. */
function check(b) {
  const bad = (m) => { throw new Refused(400, { error: m }); };
  const s = b?.script?.scenes;
  if (!Array.isArray(s) || s.length < 4 || s.length > 6 || !s.every((x) => text(x?.name, 60) && Array.isArray(x.sentences) && x.sentences.length >= 1 && x.sentences.length <= limits.maxSentences && x.sentences.every((l) => text(l, limits.sentence)))) bad('The script is not complete.');
  if (s[0].sentences.length < limits.minSentences || s.at(-1).sentences.length < limits.minSentences) bad('The first and last scene need at least two sentences.');
  if (b.script.voice !== undefined && !/^[ab][fm]_[a-z]{2,20}$/.test(b.script.voice)) bad('The voice is not known.');
  const say = b.script.say ?? {};
  if (b.seconds !== undefined && !(Array.isArray(b.seconds) && b.seconds.length === 2 && b.seconds.every(Number.isInteger) && !lengthProblem(b.seconds))) bad('The video length is not valid.');
  if (typeof say !== 'object' || Array.isArray(say) || Object.keys(say).length > 20 || !Object.entries(say).every(([k, v]) => /^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,39}$/u.test(k) && text(v, 60))) bad('The pronunciations are not valid.');
  const drawings = b.storyboard?.drawings ?? {};
  if (typeof drawings !== 'object' || Array.isArray(drawings) || Object.keys(drawings).length > 6) bad('The drawings are not valid.');
  for (const svg of Object.values(drawings)) if (!text(svg, 9000) || drawingProblem(svg)) bad('A drawing is not made of plain shapes only.');
  if (!Array.isArray(b.storyboard?.scenes) || b.storyboard.scenes.length !== s.length) bad('The plan does not match the script.');
  if (!['ink', 'accent', 'on_accent', 'paper'].every((k) => colour.test(b.look?.[k] ?? ''))) bad('The colours are not complete.');
  if (!text(b.company?.name, limits.company) || (b.company.logo && !picture.test(b.company.logo))) bad('The company is not complete.');
  const photos = b.company.photos ?? {};
  if (typeof photos !== 'object' || Array.isArray(photos) || Object.keys(photos).length > 8 || !Object.entries(photos).every(([k, v]) => /^photo\d$/.test(k) && typeof v === 'string' && /^data:image\/(png|jpeg|webp);/.test(v) && picture.test(v))) bad('The photos are not valid.');
  const u = b.sender;
  if (!picture.test(u?.logo ?? '') || !Array.isArray(u.facts) || !text(u.brand, 200) || !u.facts.every((f) => text(f, limits.approved)) ||
      !text(u.person, limits.personAndTitle + 2) || !text(u.email, limits.email) ||
      typeof u.also !== 'string' || u.also.length > limits.also ||
      !['meeting', 'reply', 'website'].every((k) => text(u[k], limits.line))) bad('The sender details are not complete.');
}
async function prepare(job, b, signal) {
  const script = JSON.stringify({ scenes: b.script.scenes, voice: b.script.voice ?? 'af_heart', say: b.script.say ?? {} });
  const kept = path.join(work, 'voices', hash(script).toString('hex'));
  await voices.use(kept);
  const look = { '--ink': b.look.ink, '--accent': b.look.accent, '--on-accent': b.look.on_accent, '--paper': b.look.paper };
  await writeFile(path.join(job, 'storyboard.json'), JSON.stringify(b.storyboard));
  await writeFile(path.join(job, 'look.json'), JSON.stringify({ look, company: b.company, sender: b.sender }));
  // The voice is the same for a check, its repair and the render, so it is made once.
  if (!(await stat(path.join(kept, 'timing.json')).catch(() => null))) {
    const fresh = await mkdtemp(path.join(work, 'voice-'));
    try { await writeFile(path.join(fresh, 'script.json'), script); await run(python, ['narrate.py', fresh], 3, signal, voiceEnv); await mkdir(path.join(work, 'voices'), { recursive: true }); await rename(fresh, kept); }
    catch (e) { await rm(fresh, { recursive: true, force: true }); throw e; }
  }
  for (const f of ['voice.wav', 'timing.json']) await writeFile(path.join(job, f), await readFile(path.join(kept, f)));
  return JSON.parse(await readFile(path.join(job, 'timing.json'), 'utf8')).length;
}
const shoot = async (job, mode, minutes, signal) => JSON.parse((await run(process.execPath, ['shoot.cjs', job, mode], minutes, signal)).trim().split('\n').at(-1)).problems;

function flowErrorMessage(error) {
  if (error?.cause?.name === 'TimeoutError') return 'Flow assembly timed out';
  // execFile includes the command and stderr (possibly uploaded metadata) in its message.
  if (error?.cmd) {
    const command = error.cmd.startsWith('ffprobe ') ? 'ffprobe' : 'ffmpeg';
    const reason = error.stderr?.includes('No space left on device') ? 'No space left on device'
      : error.killed ? 'killed or timed out' : error.signal ?? error.code ?? 'unknown error';
    return `${command} failed (${reason})`;
  }
  // A JSON parser error can quote the input that failed to parse.
  if (error instanceof SyntaxError) return 'Invalid JSON in media tool output';
  return String(error?.message ?? error).replaceAll(token, '[redacted]').split(/[\r\n]/, 1)[0].slice(0, 800);
}

const server = http.createServer(async (req, res) => {
  const stop = new AbortController(); res.on('close', () => stop.abort());
  let job, mine = false;
  try {
    if (!timingSafeEqual(hash(req.headers.authorization ?? ''), hash('Bearer ' + token))) return send(res, 401, { error: 'Not allowed.' });
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { healthy: true, busy });
    if (req.method !== 'POST' || !['/check', '/render','/flow'].includes(req.url)) return send(res, 404, { error: 'Not found.' });
    if (busy) return send(res, 429, { error: 'Another video is being made.' });
    busy = mine = true;
    if (req.url === '/flow') {
      const input = await read(req, maxFlowBody);
      job = await mkdtemp(path.join(work, 'job-'));
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(10 * 60_000)]);
      const seconds = await assembleFlow(job, input, signal, childEnv);
      return await streamMovie(job, res, seconds);
    }
    const b = await read(req); check(b);
    job = await mkdtemp(path.join(work, 'job-'));
    const started = Date.now(), seconds = await prepare(job, b, stop.signal);
    // The voice cannot be timed exactly from the words, so a little either side is fine.
    const [least, most] = b.seconds ?? videoLength.usual;
    if (seconds > most * 1.1 || seconds < least * 0.9) throw new Refused(409, { problems: [`The voice takes ${Math.round(seconds)} seconds. It must be ${least} to ${most} seconds.`] });
    const problems = await shoot(job, req.url === '/check' ? 'check' : 'video', 11, stop.signal);
    console.log(JSON.stringify({ at: new Date().toISOString(), job: req.url, ms: Date.now() - started, seconds, problems: problems.length }));
    if (req.url === '/check') return send(res, 200, { problems, seconds });
    if (problems.length) throw new Refused(409, { problems });
    await voices.clear();
    await streamMovie(job,res,seconds);
  } catch (e) {
    if (e instanceof Refused) return send(res, e.status, e.body);
    if (req.url === '/flow') {
      if (e instanceof FlowValidationError)
        return send(res, 409, { problems: ['Check the trim, caption times and sound in each upload. Use portrait video, keep each take under 12 seconds and trim the whole edit to 44 seconds or less.'] });
      console.error(JSON.stringify({ at: new Date().toISOString(), job: '/flow', error: flowErrorMessage(e) }));
      return send(res, 500, { error: assemblyFailure });
    }
    if (!stop.signal.aborted) console.error(JSON.stringify({ at: new Date().toISOString(), error: String(e.message).slice(0, 800) }));
    send(res, 500, { error: 'The video could not be made.' });
  } finally {
    if (job) voices.idle();
    if (job) await rm(job, { recursive: true, force: true }).catch(() => {});
    if (mine) busy = false;
  }
});
async function streamMovie(job,res,seconds){
    const film = path.join(job, 'video.mp4'), { size } = await stat(film);
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': size, 'x-seconds': String(seconds), 'cache-control': 'no-store' });
    await new Promise((done, fail) => createReadStream(film).on('error', fail).pipe(res).on('finish', done).on('close', done));
}
server.requestTimeout = 60_000;
server.listen(Number(process.env.PORT || 8792), process.env.HOST || '0.0.0.0');
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
