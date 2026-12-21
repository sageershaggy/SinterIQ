import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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

// Read-only sandboxing alone still permits shell reads. Jobs need no tools.
const config = `cli_auth_credentials_store = "file"
forced_login_method = "chatgpt"
web_search = "disabled"

[features]
shell_tool = false
unified_exec = false
browser_use = false
computer_use = false
apps = false
tool_suggest = false
sleep_tool = false
view_image = false
image_generation = false
`;
export async function cleanCodexHome(home: string) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(home)) {
    if (entry !== 'auth.json') await rm(join(home, entry), { recursive: true, force: true });
  }
  await writeFile(join(home, 'config.toml'), config, { flag: 'wx' });
}

const agent = `---
name: imt-chat
description: Answer IMT questions using only the provided IMT tools.
mainAgent: true
subagent: false
tools: []
---

Follow the IMT instructions. Never use native tools.
`;
const mcp = JSON.stringify({
  mcpServers: { imt: { command: 'node', args: ['/app/mcp-relay.ts'], disabled: false } },
});

// agy 1.6.1 has one global registry. The relay discovers its private socket
// from the inherited working directory, never from the shared config.
export async function agyChatConfig(dir: string, verify = false) {
  const files = [
    ['mcp_config.json', mcp],
    ['agents/imt-chat.md', agent],
  ];
  if (!verify) await mkdir(join(dir, 'agents'), { recursive: true });
  for (const [name, content] of files) {
    const path = join(dir, name);
    if (verify) {
      if ((await readFile(path, 'utf8')) !== content) throw Error('Invalid agy chat config');
    } else {
      await rm(path, { force: true });
      await writeFile(path, content, { flag: 'wx' });
    }
  }
}

// Root lacks permission to traverse the private login directory. Run this as uid 10001.
if (import.meta.main) {
  const verify = process.argv[2] === '--verify-chat';
  if (process.env.CODEX_HOME === '/home/codex/.codex') {
    if (verify) {
      if ((await readFile(join(process.env.CODEX_HOME, 'config.toml'), 'utf8')) !== config)
        throw Error('Invalid Codex chat config');
    } else await cleanCodexHome(process.env.CODEX_HOME);
  } else {
    if (!verify) await cleanAgyHome('/home/agy/.gemini/antigravity-cli');
    await agyChatConfig('/home/agy/.gemini/config', verify);
  }
}
