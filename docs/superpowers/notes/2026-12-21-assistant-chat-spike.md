# Live spike results (VPS, 21 Dec 2026, made-up data) - adapters must follow these

## Codex 0.178.0 (`codex exec --json`)
- MCP works per invocation: `-c mcp_servers.imt.command="node" -c mcp_servers.imt.args=["<relay>"]`
  PLUS `-c mcp_servers.imt.default_tools_approval_mode="approve"` (without it every MCP call is declined
  as "requires approval"; value "auto" also declines).
- Events: `item.started`/`item.completed` with `item.type == "mcp_tool_call"` (`server`, `tool`, `arguments`
  as an object), `agent_message` items, `turn.completed` usage. The answer arrives whole (no deltas in exec):
  emit it as one `delta` then `done`.
- One-tool turn: 9.7 s, ~28k input tokens (Codex base instructions). ChatGPT login fine.
- The relay is a child of codex; pass the session socket path in `args` (per invocation).

## agy 1.6.1
- `-p "<prompt>"` must be the LAST flag ("-p took --output-format as its prompt" otherwise).
- MCP servers are global: `~/.gemini/config/mcp_config.json`, format
  `{"mcpServers":{"imt":{"command":"node","args":["<relay>"],"disabled":false}}}` (`agy mcp add` writes it).
  Install one fixed `imt` entry at bridge start (and after every home cleanup); never per session.
- The relay does NOT inherit agy's environment, but its cwd is agy's cwd. So start each agy chat process
  with cwd = the session folder, and the relay connects to `./relay.sock` in its cwd.
- Agent file `~/.gemini/config/agents/imt-chat.md` with front matter `name: imt-chat`, a `description`,
  `mainAgent: true`, `subagent: false`, `tools: []`  -> no built-in tools, MCP tools still callable (via
  agy's internal call_mcp_tool). `tools: [call_mcp_tool]` fails ("not found in registry"); omitting
  `tools` exposes everything. Run with `--agent imt-chat`.
- Permissions via `--settings '{"permissions":{"allow":["mcp(*)"],"deny":["command(*)","unsandboxed(*)",
  "write_file(*)","read_url(*)","execute_url(*)","download_url(*)"]}}'` (the job lock denies mcp(*); chat must
  not use the job lock).
- The `init` event lists the global tool registry even for imt-chat, so do NOT refuse on init tools;
  instead refuse if any `step_update` with `step_type:"tool"` is not an MCP call to `imt` (check its payload).
- Stream events: `{"event":"step_update","step_update":{step_type, state, text_delta?, usage?}}`,
  final `{"event":"result","result":{status, response, usage}}`; errors as `AGY_ERROR: {...}` lines and
  result status ERROR. `text_delta` gives incremental answer text.
- One-tool turn: ~14 s on gemini-4-neon-low, ~27 s on neon-medium with the default agent.
