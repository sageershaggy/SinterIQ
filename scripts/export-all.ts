import Database from 'better-sqlite3';
import path from 'node:path';
import { exportAll, writeArchive } from '../server/workspace-export';

// The host validates the written request and performs the operator audit. Do not
// run schema installers, start background jobs or log data on the binary stream.
try {
  const dir = path.resolve(process.env.INNOVISTA_DATA_DIR || 'data');
  const db = new Database(path.join(dir, 'innovista.db'), { readonly: true, fileMustExist: true });
  try {
    if (process.argv[2] === '--stdout' && process.argv.length === 3) {
      writeArchive(db, 1);
    } else if (process.send && process.argv[2] === '--job' && process.argv.length === 4) {
      process.send(exportAll(db, dir, process.argv[3]));
    } else {
      throw new Error('Invalid arguments.');
    }
  } finally {
    db.close();
  }
} catch {
  process.stderr.write(
    'Workspace export failed. Check the installation and available disk space.\n',
  );
  process.exitCode = 1;
}
