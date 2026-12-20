import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { now, openDatabase } from '../server/database';
import { secretStore } from '../server/secrets';
import { createWorkspaceProject } from '../server/onboarding';
import { getProject } from '../server/lead-query';
import {
  agyGranted,
  aiSuspended,
  allowedSources,
  defaultSource,
  fundingMode,
  isInHouse,
} from '../server/funding';

const ENV_KEYS = [
  'IMT_FUNDING_MODE',
  'IMT_INHOUSE_PROJECTS',
  'IMT_AGY_PROJECTS',
  'IMT_AI_SUSPENDED',
] as const;

function withEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>, fn: () => void) {
  const previous = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function makeTempDir(prefix = 'imt-funding-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('fundingMode defaults to workspace, accepts strict, and fails closed to strict on unknown values', (t) => {
  withEnv({}, () => {
    assert.equal(fundingMode(), 'workspace');
  });
  withEnv({ IMT_FUNDING_MODE: '' }, () => {
    assert.equal(fundingMode(), 'workspace');
  });
  withEnv({ IMT_FUNDING_MODE: '   ' }, () => {
    assert.equal(fundingMode(), 'workspace');
  });
  withEnv({ IMT_FUNDING_MODE: 'workspace' }, () => {
    assert.equal(fundingMode(), 'workspace');
  });
  withEnv({ IMT_FUNDING_MODE: 'strict' }, () => {
    assert.equal(fundingMode(), 'strict');
  });

  const logged: unknown[][] = [];
  const mockErr = t.mock.method(console, 'error', (...args: unknown[]) => {
    logged.push(args);
  });
  withEnv({ IMT_FUNDING_MODE: 'bogus-mode' }, () => {
    assert.equal(fundingMode(), 'strict');
  });
  mockErr.mock.restore();
  assert.ok(logged.length >= 1, 'Expected unknown IMT_FUNDING_MODE to log');
});

test('isInHouse, agyGranted, defaultSource, allowedSources, and aiSuspended obey workspace and strict modes', () => {
  const uidA = '0123456789abcdef0123456789abcdef';
  const uidB = 'fedcba9876543210fedcba9876543210';

  // Workspace mode: every project is in-house and defaults to workspace_key; agy is always false in P1.
  withEnv({ IMT_FUNDING_MODE: undefined, IMT_AGY_PROJECTS: uidA }, () => {
    assert.equal(isInHouse({ ai_uid: uidA }), true);
    assert.equal(isInHouse({ ai_uid: uidB }), true);
    assert.equal(agyGranted({ ai_uid: uidA }), false);
    assert.equal(defaultSource({ ai_uid: uidA }), 'workspace_key');
    assert.deepEqual(allowedSources({ ai_uid: uidA }), ['workspace_key', 'project_key']);
    assert.equal(aiSuspended(), false);
  });

  // Strict mode: only trimmed, case-insensitive allowlisted ai_uid matches are in-house.
  withEnv(
    {
      IMT_FUNDING_MODE: 'strict',
      IMT_INHOUSE_PROJECTS: `  ${uidA.toUpperCase()} , , `,
      IMT_AGY_PROJECTS: uidA,
    },
    () => {
      assert.equal(isInHouse({ ai_uid: uidA }), true);
      assert.equal(isInHouse({ ai_uid: uidB }), false);
      assert.equal(isInHouse({ ai_uid: '' }), false);
      assert.equal(isInHouse({ ai_uid: null }), false);
      assert.equal(agyGranted({ ai_uid: uidA }), false);
      assert.equal(defaultSource({ ai_uid: uidA }), 'workspace_key');
      assert.equal(defaultSource({ ai_uid: uidB }), 'project_key');
      assert.deepEqual(allowedSources({ ai_uid: uidA }), ['workspace_key', 'project_key']);
      assert.deepEqual(allowedSources({ ai_uid: uidB }), ['project_key']);
    },
  );

  // IMT_AI_SUSPENDED=1 turns suspension on; other values leave it off.
  withEnv({ IMT_AI_SUSPENDED: '1' }, () => {
    assert.equal(aiSuspended(), true);
  });
  withEnv({ IMT_AI_SUSPENDED: '0' }, () => {
    assert.equal(aiSuspended(), false);
  });
  withEnv({ IMT_AI_SUSPENDED: '' }, () => {
    assert.equal(aiSuspended(), false);
  });
});

test('projects.ai_uid migration backfills existing projects, enforces uniqueness, fills omitted inserts, and is immutable', (t) => {
  const dir = makeTempDir('imt-uid-mig-');
  const legacyDir = makeTempDir('imt-uid-legacy-');
  const importedDir = makeTempDir('imt-uid-import-');
  const openDbs: Database.Database[] = [];
  t.after(() => {
    for (const handle of openDbs) {
      if (handle.open) handle.close();
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(legacyDir, { recursive: true, force: true });
    fs.rmSync(importedDir, { recursive: true, force: true });
  });

  // Seed a pre-migration DB with two projects and no ai_uid column.
  secretStore(dir);
  const dbPath = path.join(dir, 'innovista.db');
  const raw = new Database(dbPath);
  const stamp = now();
  raw.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE projects (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1, trained_revision INTEGER, active_version INTEGER,
      rubric_json TEXT NOT NULL DEFAULT '{"summary":"","criteria":[],"exclusions":[],"questions":[]}',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
  raw.prepare("INSERT INTO meta (key,value) VALUES ('initialized',?)").run(stamp);
  raw.prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)').run('First', stamp, stamp);
  raw.prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)').run('Second', stamp, stamp);
  raw.close();

  const opened = openDatabase(dir);
  openDbs.push(opened.db);

  const rows = opened.db
    .prepare('SELECT id, name, ai_uid FROM projects ORDER BY id')
    .all() as Array<{ id: number; name: string; ai_uid: string }>;
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.match(row.ai_uid, /^[0-9a-f]{32}$/);
  }
  assert.notEqual(rows[0].ai_uid, rows[1].ai_uid);

  // Trigger fills omitted ai_uid on direct INSERT INTO projects.
  const omittedId = Number(
    opened.db
      .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
      .run('Direct Insert', stamp, stamp).lastInsertRowid,
  );
  const omittedUid = String(
    opened.db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(omittedId),
  );
  assert.match(omittedUid, /^[0-9a-f]{32}$/);

  // Onboarding createWorkspaceProject sets ai_uid explicitly.
  const created = createWorkspaceProject(
    opened.db,
    { name: 'Explicit Onboarding', description: '', website: '' },
    'Manager',
    (d, id) => getProject(d, id),
  );
  const explicitUid = String(
    opened.db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(created.id),
  );
  assert.match(explicitUid, /^[0-9a-f]{32}$/);

  // Unique index rejects duplicate ai_uid.
  assert.throws(() => {
    opened.db
      .prepare('INSERT INTO projects (name,ai_uid,created_at,updated_at) VALUES (?,?,?,?)')
      .run('Duplicate Uid', rows[0].ai_uid, stamp, stamp);
  });

  // BEFORE UPDATE OF ai_uid trigger refuses changing a non-null ai_uid (to another value, empty, or NULL).
  assert.throws(() => {
    opened.db
      .prepare('UPDATE projects SET ai_uid=? WHERE id=?')
      .run('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', rows[0].id);
  });
  assert.throws(() => {
    opened.db.prepare('UPDATE projects SET ai_uid=NULL WHERE id=?').run(rows[0].id);
  });
  assert.throws(() => {
    opened.db.prepare("UPDATE projects SET ai_uid='' WHERE id=?").run(rows[0].id);
  });

  // Updating other columns still works and preserves ai_uid.
  opened.db.prepare('UPDATE projects SET name=? WHERE id=?').run('First Renamed', rows[0].id);
  assert.equal(
    opened.db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(rows[0].id),
    rows[0].ai_uid,
  );

  // Reopening the DB is idempotent and preserves every ai_uid.
  opened.db.close();
  const reopened = openDatabase(dir);
  openDbs.push(reopened.db);
  assert.equal(
    reopened.db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(rows[0].id),
    rows[0].ai_uid,
  );
  assert.equal(
    reopened.db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(omittedId),
    omittedUid,
  );

  // Legacy import (server/database.ts INSERT INTO projects without ai_uid) gets ai_uid via trigger.
  const legacyFile = path.join(legacyDir, 'legacy.db');
  const legacyRaw = new Database(legacyFile);
  legacyRaw.exec('CREATE TABLE companies (id INTEGER PRIMARY KEY, company_name TEXT)');
  legacyRaw.prepare("INSERT INTO companies (id, company_name) VALUES (1, 'Legacy Co')").run();
  legacyRaw.close();
  const imported = openDatabase(importedDir, legacyFile);
  openDbs.push(imported.db);
  const legacyUid = String(
    imported.db.prepare("SELECT ai_uid FROM projects WHERE name='Sintertechnik'").pluck().get(),
  );
  assert.match(legacyUid, /^[0-9a-f]{32}$/);
});

test('deleted allowlisted project whose numeric id is reused is NOT in-house', (t) => {
  const dir = makeTempDir('imt-id-reuse-');
  const { db } = openDatabase(dir);
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const stamp = now();
  const id1 = Number(
    db
      .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
      .run('In-house Original', stamp, stamp).lastInsertRowid,
  );
  const uid1 = String(db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(id1));

  withEnv({ IMT_FUNDING_MODE: 'strict', IMT_INHOUSE_PROJECTS: uid1 }, () => {
    assert.equal(isInHouse({ ai_uid: uid1 }), true);
    assert.equal(defaultSource({ ai_uid: uid1 }), 'workspace_key');

    // Delete the allowlisted project and insert a new one, reusing the same numeric primary key.
    db.prepare('DELETE FROM projects WHERE id=?').run(id1);
    const id2 = Number(
      db
        .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
        .run('New Client Reusing Id', stamp, stamp).lastInsertRowid,
    );
    const uid2 = String(db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(id2));

    assert.equal(id2, id1, 'SQLite should reuse the deleted numeric projects.id');
    assert.notEqual(uid2, uid1, 'New project must have a fresh ai_uid');
    assert.equal(isInHouse({ ai_uid: uid2 }), false);
    assert.equal(defaultSource({ ai_uid: uid2 }), 'project_key');
  });
});

test('tests/env.ts clears IMT_FUNDING_MODE, IMT_INHOUSE_PROJECTS, IMT_AGY_PROJECTS, and IMT_AI_SUSPENDED', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      './tests/env.ts',
      '-e',
      'console.log(JSON.stringify([process.env.IMT_FUNDING_MODE, process.env.IMT_INHOUSE_PROJECTS, process.env.IMT_AGY_PROJECTS, process.env.IMT_AI_SUSPENDED]))',
    ],
    {
      env: {
        ...process.env,
        IMT_FUNDING_MODE: 'strict',
        IMT_INHOUSE_PROJECTS: '0123456789abcdef0123456789abcdef',
        IMT_AGY_PROJECTS: '0123456789abcdef0123456789abcdef',
        IMT_AI_SUSPENDED: '1',
      },
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '[null,null,null,null]');
});
