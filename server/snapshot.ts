import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { DB } from './database';

/**
 * Writes a consistent copy of the whole database under `<dataDir>/backups/<label>-<UTC stamp>.db`,
 * mode 0600, and verifies it read-only with `PRAGMA quick_check` before returning its relative
 * path (`backups/<file>`). Throws if the snapshot cannot be written or read back.
 */
export function snapshotDatabase(
  db: DB,
  dataDir: string,
  label: string,
  verify?: (copy: Database.Database) => void,
): string {
  const directory = path.join(dataDir, 'backups');
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.(\d+)Z$/, '$1Z');
  const name = label + '-' + stamp + '.db';
  const target = path.join(directory, name);
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    db.prepare('VACUUM INTO ?').run(target);
    fs.chmodSync(target, 0o600);
    const copy = new Database(target, { readonly: true, fileMustExist: true });
    try {
      const check = copy.pragma('quick_check', { simple: true });
      if (check !== 'ok') throw new Error('SnapshotUnreadable');
      verify?.(copy);
    } finally {
      copy.close();
    }
  } catch (error) {
    fs.rmSync(target, { force: true });
    throw error;
  }
  return 'backups/' + name;
}
