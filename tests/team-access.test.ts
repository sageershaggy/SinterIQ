import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app';
import { installAccountSchema } from '../server/account-schema';
import type { Generate } from '../server/ai';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
const noAi: Generate = async () => {
  throw new Error('This suite must never call a provider.');
};
const makeApp = () =>
  createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-team-')), generate: noAi });
const columns = (db: ReturnType<typeof makeApp>['db'], table: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map(
    (c) => c.name,
  );

test('account schema installs once and seeds domains once', () => {
  const { db } = makeApp();
  for (const c of ['email', 'removed_at', 'last_seen_at', 'password_set'])
    assert.ok(columns(db, 'accounts').includes(c), c);
  for (const c of ['created_by', 'created_via']) assert.ok(columns(db, 'leads').includes(c), c);
  const domains = () =>
    (db.prepare('SELECT domain FROM signup_domains ORDER BY domain').all() as Array<{ domain: string }>).map(
      (r) => r.domain,
    );
  assert.deepEqual(domains(), ['innovista.com', 'zengineering.in']);
  db.prepare("DELETE FROM signup_domains WHERE domain='innovista.com'").run();
  installAccountSchema(db);
  assert.deepEqual(domains(), ['zengineering.in']);
  for (const t of ['account_tokens', 'system_email'])
    assert.ok(columns(db, t).length > 0, t);
});
