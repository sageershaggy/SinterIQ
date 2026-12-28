import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  FlowValidationError,
  shotIds,
  isFlow,
  uploadLimit,
  flowLogoLimit,
  flowNarrationLimit,
  inputChannels,
  relativeDates,
  calendarDate,
} from '../../shared/flow-kit.ts';
import { captionTiming } from '../../shared/flow-timing.ts';
import { artwork } from './flow-art.mjs';

const run = promisify(execFile);
const asset = (name) => path.join(import.meta.dirname, name);
function check(condition) {
  if (!condition) throw new FlowValidationError('Invalid take or edit');
}
const text = (s, n) => typeof s === 'string' && s.length > 0 && s.length <= n;
const finite = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;

function checkScreen(type, s) {
  const list = (items, min, max, valid) =>
    Array.isArray(items) && items.length >= min && items.length <= max && items.every(valid);
  const optional = (v, max) => v === '' || text(v, max);
  check(s && typeof s === 'object');
  switch (type) {
    case 2:
      return check(
        list(s.items, 3, 4, (i) => inputChannels.includes(i?.source) && text(i.detail, 48)),
      );
    case 3:
      return check(
        optional(s.headline, 78) &&
          list(s.services, 0, 3, (v) => text(v, 38)) &&
          s.services.length !== 1 &&
          text(s.enquiry, 68) &&
          text(s.preference, 42),
      );
    case 4:
      return check(
        optional(s.task, 38) &&
          list(s.steps, 3, 3, (i) => text(i?.label, 32) && text(i.choice, 42)),
      );
    case 5:
      return check(optional(s.offer, 38) && optional(s.area, 28) && text(s.enquiry, 68));
    case 6:
      return check(
        optional(s.offer, 38) &&
          optional(s.headline, 78) &&
          (s.reference === undefined || optional(s.reference, 24)) &&
          text(s.message, 80),
      );
    case 7:
      return check(list(s.tasks, 4, 5, (i) => text(i, 48) && !calendarDate.test(i)));
    case 8:
      return check(
        list(
          s.updates,
          3,
          3,
          (i) =>
            ['Message', 'Email'].includes(i?.source) &&
            text(i.task, 36) &&
            !calendarDate.test(i.task) &&
            text(i.owner, 22) &&
            relativeDates.includes(i.date),
        ),
      );
    default:
      check(false);
  }
}

function checkGraphics({ company, demo, next, logo, logoLight, takes, story_type: type = 1 }) {
  check(text(company, 60) && text(next, 80) && demo);
  if (logo !== undefined) {
    check(
      text(logo, 22 + 4 * Math.ceil(flowLogoLimit / 3)) &&
        /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(logo),
    );
    const bytes = Buffer.from(logo.slice(22), 'base64');
    check(
      bytes.length >= 24 &&
        bytes.length <= flowLogoLimit &&
        bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
        bytes.readUInt32BE(16) <= 400 &&
        bytes.readUInt32BE(20) <= 200 &&
        typeof logoLight === 'boolean',
    );
  }
  check(
    (demo.day === '' ? demo.plainFact === undefined : text(demo.day, 12)) &&
      text(demo.nextDay, 20) &&
      text(demo.channel, 20) &&
      text(demo.title, 42) &&
      text(demo.staffRole, 32) &&
      [demo.siteLine, demo.plainFact, demo.nextTime].every((x) => x === undefined || text(x, 56)),
  );
  if (type !== 1) {
    check(Array.isArray(demo.chat) && !demo.chat.length);
    checkScreen(type, demo.screen);
  } else {
    check(demo.screen === undefined);
    check(
      Array.isArray(demo.chat) &&
        demo.chat.length === 4 &&
        demo.chat.every(
          (m, i) =>
            m?.sender === (i % 2 ? 'assistant' : 'customer') &&
            text(m.time, 5) &&
            text(m.text, 128) &&
            (m.attachments === undefined ||
              (i === 2 &&
                Array.isArray(m.attachments) &&
                m.attachments.length <= 2 &&
                m.attachments.every(
                  (a) => ['pdf', 'photo'].includes(a?.kind) && text(a.label, 32),
                ))),
        ),
    );
    check(Array.isArray(takes[0]?.captions) && demo.chat[0].text === takes[0].captions.join(' '));
  }
  check(
    Array.isArray(demo.rows) &&
      demo.rows.length >= 1 &&
      demo.rows.length <= 3 &&
      demo.rows.every(
        (r) =>
          ['detail', 'car', 'pending', 'pdf', 'photo'].includes(r?.icon) &&
          text(r.label, 32) &&
          text(r.value, 80) &&
          typeof r.note === 'string' &&
          !calendarDate.test([r.label, r.value, r.note].join(' ')) &&
          r.note.length <= 48,
      ),
  );
}

export async function assembleFlow(job, input, signal, env) {
  const opts = {
    cwd: job,
    env,
    signal,
    windowsHide: true,
    timeout: 180000,
    killSignal: 'SIGKILL',
    maxBuffer: 512 * 1024,
  };
  const ff = async (...args) =>
    (
      await run(
        'ffmpeg',
        [
          '-nostdin',
          '-hide_banner',
          '-nostats',
          '-xerror',
          '-filter_complex_threads',
          '2',
          ...args.map(String),
        ],
        opts,
      )
    ).stderr;
  const probe = async (...args) =>
    JSON.parse(
      (
        await run(
          'ffprobe',
          [
            '-v',
            'error',
            '-show_entries',
            'stream=codec_type,codec_name,width,height,duration,nb_frames,sample_rate,channels:format=duration',
            '-of',
            'json',
            ...args,
          ],
          opts,
        )
      ).stdout,
    );
  const norm = (target) => 'loudnorm=I=' + target + ':TP=-1.7:LRA=11';
  async function measure(args, target, take = false) {
    const log = await ff(...args, '-af', norm(target) + ':print_format=json', '-f', 'null', '-');
    const stats = JSON.parse(log.slice(log.lastIndexOf('{'), log.lastIndexOf('}') + 1));
    if (!Number.isFinite(Number(stats.input_i))) {
      if (take) throw new FlowValidationError('No measurable sound');
      throw new Error('Could not measure the soundtrack');
    }
    return stats;
  }
  check(Array.isArray(input?.takes) && input.takes.length === shotIds.length);
  checkGraphics(input);
  const timeline = [],
    sources = [],
    filters = [];
  for (const [i, t] of input.takes.entries()) {
    check(t && typeof t === 'object');
    const live = isFlow(t.id);
    check(t.id === shotIds[i] && (live ? t.format === 'mp4' : ['mp3', 'wav'].includes(t.format)));
    check(
      finite(t.in, 0, 15) &&
        finite(t.gain, -6, 6) &&
        (!t.starts || (Array.isArray(t.starts) && t.starts.every((x) => finite(x, 0, 20)))) &&
        (t.last === undefined || finite(t.last, 0, 20)) &&
        Array.isArray(t.captions) &&
        t.captions.length === (i === 3 ? 3 : 2) &&
        t.captions.every((c) => text(c, i === 3 ? 92 : i === 1 ? flowNarrationLimit : 50)),
    );
    check(text(t.data, 4 * Math.ceil(uploadLimit / 3)));
    const bytes = Buffer.from(t.data, 'base64');
    check(bytes.length > 0 && bytes.length <= uploadLimit);
    const name = t.id + '.' + t.format;
    await writeFile(path.join(job, name), bytes);
    // Force the expected demuxer. No playlists, URLs or external MOV data references.
    const source = [
      '-max_alloc',
      '67108864',
      '-protocol_whitelist',
      'file',
      '-f',
      live ? 'mov' : t.format,
      ...(live ? ['-enable_drefs', '0'] : []),
      '-i',
      name,
    ];
    const meta = await probe(...source);
    const video = meta.streams.find((s) => s.codec_type === 'video');
    const audio = meta.streams.find((s) => s.codec_type === 'audio');
    check(
      audio &&
        audio.channels <= 2 &&
        audio.sample_rate <= 96000 &&
        meta.streams.length === (live ? 2 : 1),
    );
    if (live)
      check(
        video &&
          ['h264', 'hevc', 'av1', 'vp9'].includes(video.codec_name) &&
          video.width <= 1920 &&
          video.height <= 2560 &&
          video.height > video.width,
      );
    const seconds = Math.min(
      Number(meta.format.duration),
      Number(audio.duration ?? Infinity),
      Number(video?.duration ?? Infinity),
    );
    check(finite(seconds, 0.5, 20));
    const count = t.frames ?? Math.floor((seconds - t.in) * 30 + 0.001);
    check(
      Number.isInteger(count) &&
        count >= 15 &&
        count <= 360 &&
        t.in + count / 30 <= seconds + 0.002,
    );
    const dur = count / 30;
    const cut = ['-threads', '2', '-ss', String(t.in), ...source];
    const wav = t.id + '.wav.pcm';
    await ff(
      ...cut,
      '-t',
      dur,
      '-map',
      '0:a:0',
      '-ac',
      1,
      '-af',
      'aresample=48000:async=1:first_pts=0,highpass=f=75',
      '-f',
      's16le',
      wav,
    );
    const pcm = await readFile(path.join(job, wav));
    check(pcm.length >= (count - 1) * 3200);
    const cues = captionTiming(
      t,
      new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2),
      count,
    );
    const sound = ['-f', 's16le', '-ar', '48000', '-ac', '1', '-i', wav];
    const measured = await measure(sound, -19, true);
    const gain = -19 - Number(measured.input_i) + t.gain;
    const frames = live ? count : Math.max(i === 1 ? 180 : 221, count);
    timeline.push({ id: t.id, frames, dur, cues, gain, cut });
    sources.push(...sound);
  }
  // Preserve the complete reads. Take slack from the repeated opening question
  // and the last half second of the end card before asking for shorter trims.
  const reads = timeline.reduce((n, t) => n + t.frames, 0);
  const chatFrames = Math.min(465, 44 * 30 - reads - 120);
  check(chatFrames >= 375);
  const endFrames = Math.min(135, 44 * 30 - reads - chatFrames);
  timeline[1].frames += chatFrames;
  timeline[3].frames += endFrames;
  let frames = 0;
  for (const [i, shot] of timeline.entries()) {
    const { gain, dur } = shot;
    const voiceStart = (frames + (i === 1 ? chatFrames : 0)) / 30;
    frames += shot.frames;
    filters.push(
      '[' +
        i +
        ':a]volume=' +
        gain +
        'dB,afade=t=in:d=0.008,afade=t=out:st=' +
        (dur - 0.015) +
        ':d=0.015,adelay=' +
        Math.round(voiceStart * 48000) +
        'S:all=1[a' +
        i +
        ']',
    );
  }
  const seconds = frames / 30;
  check(seconds <= 44);
  const chat = timeline[0].frames / 30;
  const music = ['-i', asset('bed.mp3')];
  const bed = await measure(music, -32);
  filters.push('[a0][a1][a2][a3]amix=inputs=4:normalize=0,pan=stereo|c0=c0|c1=c0[voice]');
  filters.push(
    '[4:a]aresample=48000,volume=' +
      (-29 - Number(bed.input_i)) +
      'dB,afade=t=in:d=0.35,adelay=' +
      Math.round(chat * 48000) +
      'S:all=1,apad,atrim=duration=' +
      seconds +
      ',afade=t=out:st=' +
      (seconds - 1.2) +
      ':d=1.2[music]',
  );
  filters.push('[voice][music]amix=inputs=2:normalize=0,atrim=duration=' + seconds + '[mix]');
  await ff(
    ...sources,
    ...music,
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[mix]',
    '-c:a',
    'pcm_f32le',
    'mix.wav',
  );
  const stats = await measure(['-i', 'mix.wav'], -14);
  // Apply one constant gain across the mix so the bed stays 13 dB below
  // levelled stereo speech, even during the chat. Check the limited AAC itself.
  let adjustment = -14 - Number(stats.input_i);
  for (let attempt = 0; attempt < 3; attempt++) {
    const correction = 'volume=' + adjustment + 'dB,alimiter=limit=0.80:level=false:latency=1';
    await ff('-y', '-i', 'mix.wav', '-af', correction, '-c:a', 'aac', '-b:a', '192k', 'mix.m4a');
    const encoded = await measure(['-i', 'mix.m4a'], -14);
    const residual = -14 - Number(encoded.input_i);
    if (Math.abs(residual) < 0.12) break;
    adjustment += residual;
  }
  await artwork(job, input, timeline, chatFrames, endFrames, signal, env);
  const picture = [];
  const plates = [];
  for (const [i, shot] of timeline.entries()) {
    // The manifests contain only worker-generated numeric PNG names.
    plates.push(
      '-protocol_whitelist',
      'file',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      shot.id + '.txt',
    );
    const trim =
      'fps=30:start_time=0,trim=end_frame=' + shot.frames + ',setpts=PTS-STARTPTS,setsar=1';
    if (isFlow(shot.id)) {
      picture.push(
        `[${i / 2}:v]${trim},scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[base${i}]`,
        `[${2 + i}:v]${trim},format=rgba[overlay${i}]`,
        `[base${i}][overlay${i}]overlay=shortest=1,format=yuv420p[v${i}]`,
      );
    } else picture.push(`[${2 + i}:v]${trim},format=yuv420p[v${i}]`);
  }
  picture.push('[v0][v1][v2][v3]concat=n=4:v=1:a=0[out]');
  await ff(
    ...timeline[0].cut,
    ...timeline[2].cut,
    ...plates,
    '-i',
    'mix.m4a',
    '-filter_complex',
    picture.join(';'),
    '-map',
    '[out]',
    '-map',
    '6:a',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-c:v',
    'libx264',
    '-threads',
    2,
    '-preset',
    'veryfast',
    '-crf',
    19,
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'copy',
    '-movflags',
    '+faststart',
    'video.mp4',
  );
  const [v, a] = (await probe('video.mp4')).streams;
  const validOutput =
    Number(v.nb_frames) === frames &&
    v.width === 1080 &&
    v.height === 1920 &&
    a.channels === 2 &&
    a.sample_rate === '48000' &&
    Math.abs(Number(a.duration) - seconds) < 0.04;
  if (!validOutput) throw new Error('Assembled video failed output checks');
  return seconds;
}
