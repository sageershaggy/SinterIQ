import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../server/database';
import { readPlatformSummary } from '../scripts/platform-summary';

test('platform output is read-only with a fixed allowlist, including on old installs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'summary-'));
  const file = path.join(dir,'innovista.db');
  const {db} = openDatabase(dir);
  db.exec("INSERT INTO accounts(username,name,password_hash,role,created_at) VALUES ('info@example.org','SECRET CO','x','admin','today')");
  db.close();
  const before = fs.statSync(file).mtimeMs;
  const summary = readPlatformSummary(dir,dir);
  assert.equal(fs.statSync(file).mtimeMs,before);
  assert.deepEqual(Object.keys(summary).sort(), [
    'accounts_active','accounts_by_role','ai_tokens_month','bounce_rate_30d','build_sha','db_bytes',
    'emails_sent_month','last_backup','last_sign_in_at','leads','mailboxes','projects','qualification_runs_month',
  ]);
  assert.deepEqual(summary.accounts_by_role,{admin:1,researcher:0,sales:0});
  assert.doesNotMatch(JSON.stringify(summary),/SECRET CO|info@example.org/);
  const old = openDatabase(dir);
  old.db.exec('DROP TABLE ai_usage_events; DROP TABLE email_bounces');
  old.db.close();
  const older = readPlatformSummary(dir,dir);
  assert.equal(older.ai_tokens_month,null);
  assert.equal(older.bounce_rate_30d,null);
});
