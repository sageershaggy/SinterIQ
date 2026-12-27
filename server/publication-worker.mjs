import { parentPort } from 'node:worker_threads';
import { tsImport } from 'tsx/esm/api';

// Only the app owns SQLite. The worker receives one bounded original at a time.
const { publishedAddresses } = await tsImport('./website-publication.ts', import.meta.url);
parentPort.on('message', page => parentPort.postMessage(publishedAddresses(page)));
