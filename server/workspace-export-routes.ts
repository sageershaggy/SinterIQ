import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import multer from 'multer';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import { importSuppressions } from './suppression-import';
import { HttpError } from './validation';
import { exportDirectory, exportName, validExportName } from './workspace-export';

const MAX_UPLOAD = 2 * 1024 * 1024;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
interface Job {
  id: number;
  file_name: string;
  status: string;
  expires_at: string | null;
  bytes: number;
}

function discard(db: DB, dir: string, job: Pick<Job, 'id' | 'file_name'>, error = '') {
  const status = error ? 'FAILED' : 'EXPIRED';
  db.prepare(
    "UPDATE workspace_exports SET status=?,error=? WHERE id=? AND status IN ('READY','RUNNING')",
  ).run(status, error, job.id);
  if (validExportName(job.file_name)) {
    try {
      fs.rmSync(path.join(exportDirectory(dir), job.file_name), { force: true });
    } catch {
      // Deny downloads now. The maintenance tick retries an unlink failure.
      return;
    }
  }
  db.prepare("UPDATE workspace_exports SET file_name='' WHERE id=?").run(job.id);
}

export function maintainExports(db: DB, dir: string, restart = false) {
  exportDirectory(dir);
  const jobs = db
    .prepare(
      'SELECT id,file_name,status,error FROM workspace_exports WHERE ' +
        "(status='RUNNING' AND ?=1) OR (status='READY' AND expires_at<=?) " +
        "OR (status IN ('EXPIRED','FAILED') AND file_name<>'')",
    )
    .all(Number(restart), now()) as (Job & { error: string })[];
  for (const job of jobs)
    discard(db, dir, job, job.status === 'RUNNING' ? 'Interrupted' : job.error);
}

function build(db: DB, dir: string, job: Pick<Job, 'id' | 'file_name'>) {
  if (!db.open) return;
  const fail = () => {
    if (!db.open) return;
    try {
      discard(db, dir, job, 'Could not prepare the export.');
    } catch {
      // A closed or busy database must never take down the HTTP process.
      // Running rows are recovered at startup.
      console.error('[export] Failed to record interrupted export', job.id);
    }
  };
  try {
    const child = fork(
      fileURLToPath(new URL('../scripts/export-all.ts', import.meta.url)),
      ['--job', job.file_name],
      {
        execArgv: ['--import', 'tsx', '--max-old-space-size=384'],
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          INNOVISTA_DATA_DIR: path.resolve(dir),
        },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        timeout: 30 * 60_000,
      },
    );
    let result: { bytes: number; sha256: string } | undefined;
    child.on('message', (message: { bytes: number; sha256: string; file_name: string }) => {
      if (
        message?.file_name === job.file_name &&
        Number.isSafeInteger(message.bytes) &&
        message.bytes > 0 &&
        /^[a-f0-9]{64}$/.test(message.sha256)
      )
        result = message;
    });
    child.once('error', () => {
      result = undefined;
    });
    child.once('close', (code) => {
      if (!db.open) return;
      try {
        if (code !== 0 || !result) return fail();
        const file = fs.lstatSync(path.join(exportDirectory(dir), job.file_name));
        if (!file.isFile() || file.size !== result.bytes) return fail();
        const updated = db
          .prepare(
            "UPDATE workspace_exports SET status='READY',bytes=?,sha256=?,ready_at=?,expires_at=? WHERE id=? AND status='RUNNING' AND file_name=?",
          )
          .run(
            result.bytes,
            result.sha256,
            now(),
            new Date(Date.now() + DAY).toISOString(),
            job.id,
            job.file_name,
          );
        if (!updated.changes)
          fs.rmSync(path.join(exportDirectory(dir), job.file_name), { force: true });
      } catch {
        fail();
      }
    });
  } catch {
    fail();
  }
}

export function installWorkspaceExport(app: Express, db: DB, dir: string) {
  maintainExports(db, dir, true);
  const root = '/api/workspace';
  app.post(root + '/export', adminOnly, (req, res) => {
    const job = db
      .transaction(() => {
        const count = db
          .prepare('SELECT COUNT(*) FROM workspace_exports WHERE created_at>?')
          .pluck();
        if (Number(count.get(new Date(Date.now() - DAY).toISOString())) >= 3)
          throw new HttpError(429, 'Three export requests are allowed per 24 hours.');
        if (
          db.prepare("SELECT 1 FROM workspace_exports WHERE status='RUNNING'").get() ||
          Number(count.get(new Date(Date.now() - HOUR).toISOString()))
        )
          throw new HttpError(409, 'An export is running or was requested in the last hour.');
        const file_name = exportName();
        const id = Number(
          db
            .prepare(
              "INSERT INTO workspace_exports(requested_by_id,requested_by,status,file_name,created_at) VALUES(?,?,'RUNNING',?,?)",
            )
            .run(req.user.id, req.user.name, file_name, now()).lastInsertRowid,
        );
        audit(db, null, req.user.name, 'workspace.export_requested', 'Export ' + id);
        return { id, file_name };
      })
      .immediate();
    res.status(202).json({ id: job.id, status: 'RUNNING' });
    setImmediate(() => build(db, dir, job));
  });
  app.get(root + '/exports', adminOnly, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(
      db
        .prepare(
          "SELECT id,requested_by,requested_by_id,CASE WHEN status='READY' AND expires_at<=? THEN 'EXPIRED' ELSE status END AS status,bytes,sha256,error,created_at,ready_at,expires_at,downloaded_at FROM workspace_exports ORDER BY id DESC LIMIT 10",
        )
        .all(now()),
    );
  });
  app.get(root + '/exports/:id/download', adminOnly, (req, res) => {
    if (req.viewAs) throw new HttpError(403, 'End View as to download workspace data.');
    const missing = new HttpError(404, 'Export unavailable.');
    const raw = String(req.params.id);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw missing;
    const job = db
      .prepare(
        "SELECT id,status,file_name,expires_at,bytes FROM workspace_exports WHERE id=? AND status='READY'",
      )
      .get(Number(raw)) as Job | undefined;
    if (!job || !validExportName(job.file_name)) throw missing;
    if (!job.expires_at || !(Date.parse(job.expires_at) > Date.now())) {
      discard(db, dir, job);
      throw new HttpError(410, 'This export has expired.');
    }
    const file = path.join(exportDirectory(dir), job.file_name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size !== job.bytes) {
      discard(db, dir, job, 'Archive unavailable.');
      throw missing;
    }
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="workspace-' + job.id + '.zip"',
      'Content-Length': String(job.bytes),
    });
    if (req.method === 'HEAD') return void res.end();
    db.transaction(() => {
      db.prepare('UPDATE workspace_exports SET downloaded_at=? WHERE id=?').run(now(), job.id);
      audit(db, null, req.user.name, 'workspace.export_downloaded', 'Export ' + job.id);
    })();
    const stream = fs.createReadStream(file);
    res.once('close', () => stream.destroy());
    stream.once('error', () => res.destroy());
    stream.pipe(res);
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    // Busboy emits its limit event as soon as the boundary is reached.
    limits: { fileSize: MAX_UPLOAD + 1, files: 1, fields: 0 },
  }).single('file');
  app.post(root + '/suppressions/import', adminOnly, (req, res, next) => {
    upload(req, res, (error) => {
      try {
        if (
          error ||
          !req.file ||
          req.file.size > MAX_UPLOAD ||
          !/\.(csv|txt)$/i.test(req.file.originalname)
        )
          throw new HttpError(400, 'Choose one CSV or TXT file up to 2 MB.');
        res.json(importSuppressions(db, req.file.buffer, req.user.name));
      } catch (err) {
        next(err);
      }
    });
  });
}
