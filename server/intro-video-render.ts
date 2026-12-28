import { assemblyFailure, flowName, type FlowAssembly } from '../shared/flow-kit';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { Storyboard } from '../shared/storyboard';
import type { CompanyBrand } from '../shared/company-brand';
import { HttpError } from './validation';
import type { DB } from './database';

function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return sum + weight * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
}
const contrast = (a: string, b: string) =>
  (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
export function videoLook(brand?: Pick<CompanyBrand, 'colours'> | null) {
  const colours = (brand?.colours ?? [])
    .filter((c) => /^#[a-f\d]{6}$/i.test(c))
    .map((c) => c.toLowerCase());
  const paper = '#ffffff';
  const ink = colours.find((c) => luminance(c) < 0.08) ?? '#172330';
  const accent = colours.find((c) => contrast(c, ink) >= 3) ?? '#93b4cb';
  return { ink, accent, on_accent: contrast(paper, accent) >= 4.5 ? paper : '#000000', paper };
}
// Like the worker manager: a private file in the data folder, so a release needs no new secret.
export const videoServiceFile = 'video-service.json';
function savedConfig(): { url?: string; token?: string } {
  try {
    const folder = path.resolve(process.env.INNOVISTA_DATA_DIR || 'data');
    const { url, token } = JSON.parse(fs.readFileSync(path.join(folder, videoServiceFile), 'utf8'));
    return typeof url === 'string' && typeof token === 'string' ? { url, token } : {};
  } catch {
    return {};
  }
}
export function renderConfig() {
  const saved = process.env.IMT_VIDEO_URL ? {} : savedConfig();
  const url = (process.env.IMT_VIDEO_URL || saved.url)?.replace(/\/+$/, ''),
    token = (process.env.IMT_VIDEO_URL ? process.env.IMT_VIDEO_TOKEN : saved.token)?.trim();
  if (!url || !token || !/^https?:\/\//i.test(url))
    throw new HttpError(503, 'Video making is not set up on this server');
  return { url, token };
}

export const fileDirectory = (db: DB) => path.join(path.dirname(db.name), 'intro-videos');
export function moviePath(db: DB, file: string) {
  if (!/^\d+-\d+\.mp4$/.test(file) && !flowName.test(file))
    throw new Error('Invalid video file name.');
  return path.join(fileDirectory(db), file);
}
export function discardMovie(db: DB, file: string | null) {
  if (!file) return;
  try {
    fs.unlinkSync(moviePath(db, file));
  } catch {
    /* Startup retries leftover files. */
  }
}
export function companyMovies(db: DB, projectId: number, ids?: number[]) {
  const scope = 'project_id=@project' + (ids ? ' AND lead_id IN (SELECT value FROM json_each(@ids))' : '');
  const files = db
    .prepare(
      `WITH kits AS (SELECT file,uploads_json FROM flow_kits WHERE ${scope})
       SELECT file FROM intro_videos WHERE ${scope} AND file IS NOT NULL
       UNION ALL SELECT file FROM kits WHERE file IS NOT NULL
       UNION ALL SELECT json_extract(value,'$.file') FROM kits,json_each(uploads_json)`,
    )
    .pluck()
    .all({ project: projectId, ...(ids ? { ids: JSON.stringify(ids) } : {}) }) as string[];
  return () => files.forEach((file) => discardMovie(db, file));
}
export function cleanInterruptedFiles(db: DB) {
  const dir = fileDirectory(db);
  const message = 'The video file is missing. Try again.';
  const ready = db
    .prepare("SELECT project_id,lead_id,id,file FROM intro_videos WHERE state='READY'")
    .all() as { project_id: number; lead_id: number; id: number; file: string | null }[];
  const missing =
    db.prepare(`UPDATE intro_videos SET state='FAILED', file=NULL, seconds=NULL, bytes=NULL,
    share_on=0,share_hash=NULL,share_encrypted=NULL,error=?,problems_json=?,revision=revision+1,updated_at=?
    WHERE project_id=? AND lead_id=? AND id=? AND state='READY'`);
  db.transaction(() => {
    for (const row of ready) {
      if (!row.file || !fs.statSync(moviePath(db, row.file), { throwIfNoEntry: false })?.isFile())
        missing.run(
          message,
          JSON.stringify([message]),
          new Date().toISOString(),
          row.project_id,
          row.lead_id,
          row.id,
        );
    }
  })();
  if (!fs.existsSync(dir)) return;
  const keep = new Set(
    db.prepare('SELECT file FROM intro_videos WHERE file IS NOT NULL').pluck().all(),
  );
  for (const name of fs.readdirSync(dir)) {
    if (/^\d+-\d+\.mp4(?:\.tmp)?$/.test(name) && !keep.has(name)) {
      try {
        fs.unlinkSync(path.join(dir, name));
      } catch {
        /* May still be open. */
      }
    }
  }
}

export interface RenderInput {
  script: { scenes: { name: string; sentences: string[] }[]; say?: Record<string, string> };
  storyboard: Storyboard;
  look: ReturnType<typeof videoLook>;
  company: { name: string; logo?: string; logo_light: boolean; photos?: Record<string, string> };
  sender: {
    brand: string;
    logo: string;
    facts: string[];
    meeting: string;
    reply: string;
    person: string;
    website: string;
    email: string;
    also: string;
  };
}
const checkResult = z.object({
  problems: z.array(z.string().min(1).max(500)).max(100),
  seconds: z.number().nonnegative().optional(),
});
const maximum = 40 * 1024 * 1024;
/** The answer comes when the whole video is made. fetch gives up on any answer after five minutes, node:http waits as long as the signal allows. */
export function slowPost(url: string, body: string, token: string, signal: AbortSignal) {
  return new Promise<Response>((resolve, reject) => {
    const req = (new URL(url).protocol === 'https:' ? https : http).request(
      url,
      {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: 'Bearer ' + token,
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // The answers this service gives. Response itself throws on some of the others.
        if (![200, 400, 401, 404, 409, 413, 429, 500].includes(status)) {
          res.destroy();
          return reject(new Error('Unexpected answer.'));
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers))
          if (typeof value === 'string') headers.set(name, value);
        resolve(
          new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers }),
        );
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}
async function post(
  route: 'check' | 'render' | 'flow',
  input: RenderInput | FlowAssembly,
  active: () => void,
) {
  const { url, token } = renderConfig();
  // Videos are made one after another. Waiting for the ones before it does not use up this one's time.
  const turn = AbortSignal.timeout(40 * 60_000);
  const body = JSON.stringify(input);
  for (;;) {
    active();
    const response = await slowPost(
      url + '/' + route,
      body,
      token,
      AbortSignal.timeout((route === 'check' ? 3 : 12) * 60_000),
    );
    if (response.status === 429) {
      await response.body?.cancel();
      await delay(
        Math.max(1, Math.min(15, Number(response.headers.get('retry-after')) || 2)) * 1000,
        undefined,
        { signal: turn },
      );
      continue;
    }
    if (route === 'flow' && response.status === 500) {
      await response.body?.cancel();
      throw new HttpError(500, assemblyFailure);
    }
    if (response.status === 409 || (route === 'check' && response.ok)) {
      const result = checkResult.parse(await response.json());
      if (response.status === 409 && !result.problems.length) throw new Error('Invalid response.');
      return result.problems;
    }
    if (
      !response.ok ||
      !response.body ||
      !/^video\/mp4(?:;|$)/i.test(response.headers.get('content-type') ?? '') ||
      Number(response.headers.get('content-length')) > maximum
    ) {
      await response.body?.cancel();
      throw new Error('Invalid render response.');
    }
    return response;
  }
}
export async function checkPlan(input: RenderInput, active: () => void) {
  const problems = await post('check', input, active);
  if (!Array.isArray(problems)) throw new Error('Invalid check response.');
  return problems;
}
export async function renderMovie(
  db: DB,
  file: string,
  input: RenderInput | FlowAssembly,
  active: () => void,
  current = active,
) {
  const response = await post('takes' in input ? 'flow' : 'render', input, active);
  if (Array.isArray(response)) return { problems: response };
  const seconds = Number(response.headers.get('x-seconds'));
  if (!Number.isFinite(seconds) || seconds <= 0) {
    await response.body?.cancel();
    throw new Error('Missing duration.');
  }
  const target = moviePath(db, file),
    temp = target + '.tmp';
  await fs.promises.mkdir(fileDirectory(db), { recursive: true, mode: 0o700 });
  const handle = await fs.promises.open(temp, 'wx', 0o600);
  let bytes = 0;
  const header = Buffer.alloc(8);
  try {
    try {
      for await (const chunk of response.body! as unknown as AsyncIterable<Uint8Array>) {
        current();
        if (bytes < 8) header.set(chunk.subarray(0, 8 - bytes), bytes);
        bytes += chunk.length;
        if (bytes > maximum || (bytes >= 8 && header.toString('latin1', 4) !== 'ftyp'))
          throw new Error('Invalid MP4.');
        await handle.writeFile(chunk);
      }
      if (bytes < 12) throw new Error('Incomplete MP4.');
    } finally {
      await handle.close();
    }
    active();
    await fs.promises.rename(temp, target);
    return { file, seconds, bytes };
  } catch (error) {
    await fs.promises.unlink(temp).catch(() => undefined);
    throw error;
  }
}
