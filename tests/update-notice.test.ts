import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { isOtherBuild } from '../src/UpdateNotice';

const build = (sha: string) => ({ version: '1.0.0', sha, number: '', time: '' });

test('A tab is told to reload only when the server runs another release', () => {
  assert.equal(isOtherBuild(build('a'), build('b')), true);
  assert.equal(isOtherBuild(build('a'), build('a')), false);
  // The server is restarting, or was never reached: nothing is known, so nothing is said.
  assert.equal(isOtherBuild(build('a'), undefined), false);
  assert.equal(isOtherBuild(undefined, build('b')), false);
});

test('One office behind one address can work without meeting the general request limit', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-limit-'));
  const { app, db } = createApp({ dataDir, runJobs: false });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const response = await request(app).get('/api/health');
  assert.match(String(response.headers['ratelimit-policy']), /q=1200/);
});
