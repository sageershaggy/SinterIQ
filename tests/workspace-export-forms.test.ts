import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { createApp } from '../server/app';
import { exportAll } from '../server/workspace-export';

test('workspace CSV removes both halves of signed website links embedded in text', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-form-export-'));
  const { db } = createApp({ dataDir, runJobs: false });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const token = 'a1'.repeat(32);
  const signature = 'b2'.repeat(16);
  const link = '/f/' + token + '.' + signature;
  db.prepare(`INSERT INTO projects(name,description,created_at,updated_at)
    VALUES('Test',?,'2026','2026')`).run('https://imt.example' + link + ' and ' + link + ' /f/help');
  const output = exportAll(db, dataDir);
  const archive = unzipSync(fs.readFileSync(path.join(dataDir, 'exports', output.file_name)));
  const csv = strFromU8(archive['projects.csv']);
  assert.ok(csv.includes('https://imt.example/f/[removed] and /f/[removed] /f/help'));
  assert.ok(!csv.includes(token) && !csv.includes(signature));
});
