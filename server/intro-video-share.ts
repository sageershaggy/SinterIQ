import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { Express, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { escapeHtml } from '../shared/email-html';
import type { Lead } from '../shared/types';
import { audit, now, type DB, type Secrets } from './database';
import { HttpError } from './validation';
import { moviePath } from './intro-video-render';
import { changeVideo, sharingOff, type IntroRow } from './intro-video-store';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const stores = new WeakMap<DB, Secrets>();
const unavailable = () => new HttpError(409, 'Turn on sharing and use the current video first.');
export function share(db: DB, row: IntroRow, actor: string, on: boolean, origin: string) {
  if (!on) return { row: row.share_on ? changeVideo(db, row, actor, 'unshared', sharingOff) : row };
  if (row.state !== 'READY' || !row.file || !fs.existsSync(moviePath(db, row.file)))
    throw new HttpError(409, 'Wait until the video is ready.');
  const token = randomBytes(32).toString('hex');
  const url = origin + '/v/' + token;
  return {
    url,
    row: changeVideo(db, row, actor, 'shared', {
      share_on: 1,
      share_hash: digest(token),
      share_encrypted: stores.get(db)!.encrypt(url),
    }),
  };
}

// Store a revision-bound reference in the email draft. Turning sharing off or
// rotating a link invalidates even an already prepared reply.
export function introLink(db: DB, lead: Lead, reference: string) {
  const [, id, revision] = reference.split(':');
  const row = db
    .prepare(
      "SELECT share_encrypted,share_hash,file FROM intro_videos WHERE project_id=? AND lead_id=? AND id=? AND revision=? AND share_on=1 AND state='READY'",
    )
    .get(lead.project_id, lead.id, id, revision) as IntroRow | undefined;
  if (!row?.share_encrypted) throw unavailable();
  if (!row.file || !fs.statSync(moviePath(db, row.file), { throwIfNoEntry: false })?.isFile())
    throw new HttpError(409, 'The video file is missing. Try again.');
  const url = stores.get(db)!.decrypt(row.share_encrypted);
  const token = new URL(url).pathname.match(/^\/v\/([a-f0-9]{64})$/)?.[1];
  if (!token || digest(token) !== row.share_hash) throw unavailable();
  return url;
}
export function useVideo(
  db: DB,
  lead: Lead,
  row: IntroRow,
  actor: string,
  reply: (url: string) => { html: string; to: string; subject: string },
) {
  return db
    .transaction(() => {
      const p = row.project_id,
        l = row.lead_id,
        stamp = now();
      const ref = 'intro:' + row.id + ':' + row.revision;
      const link = introLink(db, lead, ref);
      const draft = reply(link);
      if (
        db
          .prepare(
            'SELECT 1 FROM lead_videos WHERE project_id=? AND lead_id=? AND superseded_at IS NULL AND delivery_key IS NOT NULL',
          )
          .get(p, l)
      )
        throw new HttpError(409, 'Check the previous video delivery first.');
      db.prepare(
        'UPDATE lead_videos SET superseded_at=? WHERE project_id=? AND lead_id=? AND superseded_at IS NULL',
      ).run(stamp, p, l);
      const result = db
        .prepare(
          "INSERT INTO lead_videos(project_id,lead_id,brand_id,script_source,rules_id,rules_version,video_url,video_host,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'READY',?,?,?)",
        )
        .run(
          p,
          l,
          row.brand_id,
          row.script_source,
          row.rules_id,
          row.rules_version,
          ref,
          new URL(link).host,
          actor,
          stamp,
          stamp,
        );
      audit(db, p, actor, 'intro_video.used', 'Prepared video #' + row.id + ' for company #' + l);
      return { ...draft, video_id: Number(result.lastInsertRowid) };
    })
    .immediate();
}
function missing(res: Response) {
  res.status(404).type('text').send('Video not found.');
}
export function sendMovie(db: DB, res: Response, file: string | null) {
  if (!file) return missing(res);
  res.set('Cache-Control', 'private, no-store').type('video/mp4');
  res.sendFile(
    moviePath(db, file),
    { cacheControl: false, lastModified: false, acceptRanges: true },
    (err) => {
      if (!err || res.headersSent) return;
      if ('status' in err && err.status === 416) {
        if ('headers' in err && typeof err.headers === 'object' && err.headers)
          res.set(err.headers);
        res.status(416).end();
      } else missing(res);
    },
  );
}

// Only this exact style is allowed by the page's security policy.
const pageStyle =
  'body{margin:0;min-height:100vh;box-sizing:border-box;padding:32px 20px;display:grid;place-content:center;' +
  'justify-items:center;gap:24px;background:#0b1720;color:#f4f7f8;font:500 17px/1.5 system-ui,"Segoe UI",sans-serif}' +
  'h1{margin:0;max-width:22em;font-size:clamp(22px,3.4vw,34px);line-height:1.25;text-align:center;overflow-wrap:anywhere}' +
  'video{display:block;width:min(1120px,calc(100vw - 40px),calc((100vh - 170px)*16/9));min-width:min(100%,280px);' +
  'aspect-ratio:16/9;border-radius:14px;background:#000}video.portrait{aspect-ratio:9/16;width:min(100%,calc((100vh - 170px)*9/16))}';
const styleHash = createHash('sha256').update(pageStyle).digest('base64');

export function installPublicVideos(app: Express, db: DB, secrets: Secrets) {
  stores.set(db, secrets);
  const limit = rateLimit({ windowMs: 60_000, limit: 120, legacyHeaders: false });
  app.use(
    '/v',
    (_req, res, next) => {
      res.set({
        'Cache-Control': 'private, no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'sha256-" +
          styleHash +
          "'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      });
      next();
    },
    limit,
  );
  function lookup(token: string) {
    if (!/^[a-f0-9]{64}$/.test(token)) return;
    return (
      (db
        .prepare(
          "SELECT v.file,v.display_name name,v.approved_brand sender FROM intro_videos v JOIN projects p ON p.id=v.project_id JOIN leads l ON l.project_id=p.id AND l.id=v.lead_id WHERE v.share_hash=? AND v.share_on=1 AND v.state='READY' AND p.archived_at IS NULL AND l.archived_at IS NULL",
        )
        .get(digest(token)) as { file: string; name: string; sender: string } | undefined) ??
      (db
        .prepare(
          `SELECT v.file, json_extract(v.script_json,'$.company') name, 'Humaira Khan · Sales Manager' sender
        FROM flow_kits v JOIN projects p ON p.id=v.project_id JOIN leads l ON l.project_id=p.id AND l.id=v.lead_id
        WHERE v.share_hash=? AND v.state='READY' AND p.archived_at IS NULL AND l.archived_at IS NULL`,
        )
        .get(digest(token)) as { file: string; name: string; sender: string } | undefined)
    );
  }
  app.get('/v/:token', (req, res) => {
    const video = lookup(req.params.token);
    if (!video?.file || !fs.existsSync(moviePath(db, video.file))) return missing(res);
    const title =
      (video.name ? 'For ' + escapeHtml(video.name) : 'A video for you') +
      ' from ' +
      escapeHtml(video.sender);
    res
      .type('html')
      .send(
        '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
          title +
          '</title><style>' +
          pageStyle +
          '</style><h1>' +
          title +
          '</h1><video ' +
          (video.file.startsWith('flow-') ? 'class="portrait" ' : '') +
          'controls playsinline preload="metadata" src="/v/' +
          req.params.token +
          '/video"></video></html>',
      );
  });
  app.get('/v/:token/video', (req, res) =>
    sendMovie(db, res, lookup(req.params.token)?.file ?? null),
  );
}
