import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { tsImport } from 'tsx/esm/api';

const { addressBatch } = await tsImport('./confirmed-address.ts', import.meta.url);
let db;
parentPort.on('message', (command) => {
  if (command === 'stop') {
    db?.close();
    parentPort.close();
    return;
  }
  db = new Database(workerData, { fileMustExist: true, timeout: 0 });
  const batch = addressBatch(db);
  function step() {
    if (!db.open) return;
    try {
      if (batch.deferred()) {
        setImmediate(step);
        return;
      }
    } catch (error) {
      if (!error.code?.startsWith('SQLITE_BUSY')) throw error;
    }
    db.close();
    parentPort.postMessage('idle');
  }
  step();
});
