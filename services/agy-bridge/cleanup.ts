import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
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

export async function cleanCodexHome(home: string) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(home)) {
    if (entry !== 'auth.json') await rm(join(home, entry), { recursive: true, force: true });
  }
  // Read-only sandboxing alone still permits shell reads. Jobs need no tools.
  const config = `cli_auth_credentials_store = "file"
forced_login_method = "chatgpt"
web_search = "disabled"

[features]
shell_tool = false
view_image = false
image_generation = false
`;
  await writeFile(join(home, 'config.toml'), config, { flag: 'wx' });
}

// Root lacks permission to traverse the private login directory. Run this as uid 10001.
if (import.meta.main) {
  if (process.env.CODEX_HOME === '/home/codex/.codex') await cleanCodexHome(process.env.CODEX_HOME);
  else await cleanAgyHome('/home/agy/.gemini/antigravity-cli');
}
