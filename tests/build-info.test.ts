import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readBuildInfo } from '../server/build-info';
import { shortBuild } from '../shared/build';

test('readBuildInfo uses build env first', () => {
  const build = readBuildInfo(
    {
      INNOVISTA_BUILD_SHA: 'abc123def4567890',
      INNOVISTA_BUILD_NUMBER: '142',
      INNOVISTA_BUILD_TIME: '2026-12-06T10:00:00Z',
    },
    () => assert.fail('Git should not run when the build SHA is set'),
  );
  assert.equal(build.sha, 'abc123def4567890');
  assert.equal(build.number, '142');
  assert.equal(build.time, '2026-12-06T10:00:00Z');
  assert.match(build.version, /^\d+\.\d+\.\d+$/);
});

test('readBuildInfo falls back to dev', () => {
  const build = readBuildInfo({}, () => {
    throw new Error('Git unavailable');
  });
  assert.equal(build.sha, 'dev');
  assert.equal(build.number, '');
  assert.equal(build.time, '');
});

test('readBuildInfo uses Git when the build SHA is unset', () => {
  assert.equal(readBuildInfo({}, () => 'abc123def4567890').sha, 'abc123def4567890');
});

test('shortBuild formats', () => {
  const build = { version: '2.1.0', sha: 'abc123def', number: '142', time: '' };
  assert.equal(shortBuild(build), 'v2.1.0 · abc123d · #142');
  assert.equal(shortBuild({ ...build, number: '' }), 'v2.1.0 · abc123d');
});

test('health reports build without secrets', async () => {
  const { default: request } = await import('supertest');
  const { createApp } = await import('../server/app');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-build-'));
  const { app, db } = createApp({ dataDir: directory, runJobs: false });
  try {
    const response = await request(app).get('/api/health');
    assert.equal(response.status, 200);
    assert.equal(typeof response.body.build.sha, 'string');
    assert.ok(!JSON.stringify(response.body).includes(directory));
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
