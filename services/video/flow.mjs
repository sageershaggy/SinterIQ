import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { FlowValidationError, shotIds, isFlow, uploadLimit } from '../../shared/flow-kit.ts';
import { captionTiming } from '../../shared/flow-timing.ts';
import { artwork } from './flow-art.mjs';

const run = promisify(execFile);
const asset = (name) => path.join(import.meta.dirname, name);
function check(condition) {
  if (!condition) throw new FlowValidationError('Invalid take or edit');
}
const text = (s, n) => typeof s === 'string' && s.length > 0 && s.length <= n;
const finite = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;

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
  check(
    Array.isArray(input?.takes) && input.takes.length === shotIds.length &&
      [input.company, input.ask, input.sample, input.next].every((x) => text(x, 80)),
  );
  const timeline = [],
    sources = [],
    filters = [];
  let frames = 0,
    summary;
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
        t.captions.every((c) => text(c, 50)),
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
    const at = frames / 30;
    if (i === 1) {
      frames += 465;
      summary = frames / 30;
    }
    const voiceStart = frames / 30;
    frames += live ? count : Math.max(i === 1 ? 180 : 210, count + 15);
    timeline.push({ id: t.id, at, end: frames / 30, cues, gain, cut });
    sources.push(...sound);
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
  const [, chat, advisor, close] = timeline.map((t) => t.at);
  const music = ['-i', asset('bed.mp3')];
  const bed = await measure(music, -32);
  filters.push('[a0][a1][a2][a3]amix=inputs=4:normalize=0,pan=stereo|c0=c0|c1=c0[voice]');
  filters.push(
    '[4:a]aresample=48000,volume=' +
      (-29 - Number(bed.input_i)) +
      'dB,afade=t=in:d=0.35,adelay=' +
      Math.round(chat * 48000) +
      'S:all=1,afade=t=out:st=' +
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
  const final =
    norm(-14) +
    ':measured_I=' +
    stats.input_i +
    ':measured_TP=' +
    stats.input_tp +
    ':measured_LRA=' +
    stats.input_lra +
    ':measured_thresh=' +
    stats.input_thresh +
    ':offset=' +
    stats.target_offset +
    ':linear=true,aresample=48000';
  // A dynamic loudnorm pass can undershoot on a long music break. Check the
  // actual result and correct the residual gain before AAC, with a peak ceiling.
  await ff('-i', 'mix.wav', '-af', final, '-c:a', 'pcm_f32le', 'normalized.wav');
  const normalized = await measure(['-i', 'normalized.wav'], -14);
  const correction =
    'volume=' + (-14 - Number(normalized.input_i)) + 'dB,alimiter=limit=0.80:level=false:latency=1';
  await writeFile(path.join(job, 'overlay.ass'), artwork(input, timeline, summary, seconds));
  const live = (i, d, output) =>
    '[' +
    i +
    ':v]fps=30:start_time=0,trim=end_frame=' +
    Math.round(d * 30) +
    ',setpts=PTS-STARTPTS,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,format=yuv420p[v' +
    output +
    ']';
  const card = (i, d) =>
    'color=c=0x0e1929:s=1080x1920:r=30,trim=end_frame=' + Math.round(d * 30) + '[v' + i + ']';
  const picture = [
    live(0, chat, 0),
    card(1, advisor - chat),
    live(1, close - advisor, 2),
    card(3, seconds - close),
    '[v0][v1][v2][v3]concat=n=4:v=1:a=0[base]',
    '[2:v]scale=726:-2[logo]',
    "[base][logo]overlay=x=(W-w)/2:y=488:enable='gte(t," + close + ")',ass=overlay.ass[out]",
  ];
  await ff(
    ...timeline[0].cut,
    ...timeline[2].cut,
    '-i',
    asset('innovista.png'),
    '-i',
    'normalized.wav',
    '-filter_complex',
    picture.join(';'),
    '-map',
    '[out]',
    '-map',
    '3:a',
    '-af',
    correction,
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
    'aac',
    '-b:a',
    '192k',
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
