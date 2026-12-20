import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

const keep = new Set([
  'antigravity-oauth-token-unified',
  'antigravity-oauth-token-unified-session',
  'installation_id',
  'jetski_state.pbtxt',
  'agents',
  'builtin',
]);

export async function cleanAgyHome(home: string) {
  for (const entry of await readdir(home)) {
    if (!keep.has(entry)) await rm(join(home, entry), { recursive: true, force: true });
  }
}

// Root lacks permission to traverse the private login directory. Run this as uid 10001.
if (import.meta.main) await cleanAgyHome('/home/agy/.gemini/antigravity-cli');
