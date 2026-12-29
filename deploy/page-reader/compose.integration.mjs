// Local configuration rendering only. No engine, deployment file or live secrets needed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

for (const configured of [true, false]) {
  test(`production app reader settings ${configured ? 'configured' : 'omitted'}`, () => {
    const env = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      USERPROFILE: process.env.USERPROFILE,
      HOME: process.env.HOME,
      COMPOSE_DISABLE_ENV_FILE: '1',
      REGISTRY: 'registry.example',
      IMAGE_OWNER: 'dummy',
      IMAGE_REPO: 'imt',
      IMAGE_TAG: 'test',
      INNOVISTA_ORIGIN: 'https://imt.example',
      INNOVISTA_SETUP_TOKEN: 'dummy',
    };
    if (configured) {
      env.IMT_PAGE_READER_URL = 'http://imt-page-reader:8793';
      env.IMT_PAGE_READER_TOKEN = 'd'.repeat(32);
    }
    const output = execFileSync(
      'docker',
      ['compose', '-f', 'docker-compose.production.yml', 'config', '--format', 'json'],
      { cwd: new URL('../../', import.meta.url), env, encoding: 'utf8', windowsHide: true },
    );
    const app = JSON.parse(output).services.app.environment;
    assert.equal(app.IMT_PAGE_READER_URL, env.IMT_PAGE_READER_URL ?? '');
    assert.equal(app.IMT_PAGE_READER_TOKEN, env.IMT_PAGE_READER_TOKEN ?? '');
  });
}
