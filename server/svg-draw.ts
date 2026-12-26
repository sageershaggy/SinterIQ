import { fork, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DrawnSvg {
  width: number;
  height: number;
  pixels: Buffer;
  png: Buffer;
}
type Size = { width: number } | { box: { width: number; height: number }; enlarge: number };

let child: ChildProcess | undefined;
let queue: Promise<unknown> = Promise.resolve();

function start() {
  const { PATH, SystemRoot } = process.env;
  const started = fork(fileURLToPath(new URL('./svg-worker.mjs', import.meta.url)), [], {
    execArgv: ['--max-old-space-size=256'],
    // Company pictures are untrusted, so the helper gets none of our settings or keys.
    env: { PATH, ...(SystemRoot && { SystemRoot }) },
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const gone = () => {
    if (child === started) child = undefined;
  };
  started.once('exit', gone);
  started.once('error', gone);
  return started;
}

function draw(svg: string, fonts: string[], size: Size) {
  return new Promise<DrawnSvg | null>((done) => {
    const worker = (child ??= start());
    // Only an open request keeps the app running.
    worker.ref();
    worker.channel?.ref();
    const finish = (image: DrawnSvg | null, stop: boolean) => {
      clearTimeout(timer);
      worker.off('message', message);
      worker.off('exit', failed);
      worker.off('error', failed);
      if (stop) {
        if (child === worker) child = undefined;
        worker.kill('SIGKILL');
      }
      worker.unref();
      worker.channel?.unref();
      done(image);
    };
    const message = (reply: { image?: DrawnSvg }) => finish(reply.image ?? null, false);
    const failed = () => finish(null, true);
    const timer = setTimeout(failed, 15_000);
    worker.on('message', message);
    worker.on('exit', failed);
    worker.on('error', failed);
    worker.send({ svg, fonts: fonts.map((name) => resolve('server/assets/fonts', name)), ...size }, (error) => {
      if (error) failed();
    });
  });
}

/**
 * Draws an SVG in a separate process. The library stops its whole process on some pictures, such as
 * a transparent group outside the canvas, and nothing in JavaScript can catch that. Null when the
 * picture cannot be drawn.
 */
export function drawSvg(svg: string, fonts: string[], size: Size): Promise<DrawnSvg | null> {
  const result = queue.then(() => draw(svg, fonts, size)).catch(() => null);
  queue = result;
  return result;
}
