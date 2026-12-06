import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Script } from 'node:vm';

test('builds a generic MV3 extension scoped to the configured app origin', () => {
  const output = mkdtempSync(join(tmpdir(), 'innovista-extension-'));
  try {
    const origin = 'http://localhost:3000';
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build-extension.ts', output], {
      env: { ...process.env, INNOVISTA_ORIGIN: origin },
    });
    const folder = join(output, 'dist-extension');
    const manifestText = readFileSync(join(folder, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestText);
    assert.equal(manifest.manifest_version, 3);
    assert.ok(manifest.key);
    assert.equal(manifest.key, readFileSync('extension/key.pub.txt', 'utf8').trim());
    assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage']);
    assert.deepEqual(manifest.externally_connectable.matches, [origin + '/*']);
    assert.deepEqual(manifest.host_permissions, [origin + '/*']);
    assert.equal(manifest.background.service_worker, 'background.js');
    assert.ok(!('content_scripts' in manifest));
    assert.ok(!manifestText.includes('<all_urls>'));
    for (const script of ['background.js', 'popup.js', 'options.js']) {
      new Script(readFileSync(join(folder, script), 'utf8'));
    }
    const zip = readFileSync(join(output, 'dist-extension.zip'));
    assert.ok(zip.length > 0);
    assert.ok(!zip.includes('ivx_'));
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});
