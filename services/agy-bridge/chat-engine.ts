import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { childOptions } from './agy.ts';
import { killGroup, runCli, tokens } from './cli.ts';
import { CodexFailure, codexArgs, codexOptions } from './codex.ts';
import type { Tool } from './mcp-relay.ts';

export type EngineName = 'agy' | 'codex';
export type Failure =
  'agy_failed' | 'quota_exhausted' | 'signed_out' | 'bad_output' | 'timeout' | 'cancelled';
export type EngineEvent =
  | { type: 'init'; tools: unknown }
  | { type: 'delta'; text: string; complete?: boolean }
  | { type: 'usage'; input: number; output: number; model?: string }
  | { type: 'done'; text: string }
  | { type: 'error'; code: Failure };
export type Session = {
  dir: string;
  model: string;
  tools: Tool[];
  system: string;
  max_tokens: number;
};
export type Message = { role: 'user' | 'assistant'; content: string };

export interface ChatEngine {
  start(session: Session): Promise<void>;
  send(messages: Message[], final: boolean): void;
  onEvent(handler: (event: EngineEvent) => void): void;
  cancel(): void;
  close(): Promise<void>;
}

const relay = fileURLToPath(new URL('./mcp-relay.ts', import.meta.url));
const homeScript = fileURLToPath(new URL('./cleanup.ts', import.meta.url));

export function promptOf(
  engine: EngineName,
  session: Pick<Session, 'system' | 'tools' | 'max_tokens'>,
  messages: Message[],
  final: boolean,
) {
  const tools = session.tools.map(
    ({ name, description, parameters: { $schema: _, ...schema } }) =>
      name + ': ' + description + '\nFields: ' + JSON.stringify(schema),
  );
  return [
    session.system,
    // agy calls every tool through one general tool and does not show the model what each one takes.
    ...(engine === 'agy' && !final && tools.length
      ? [
          'The tools. Follow what each one says about when not to use it. Its fields are a JSON Schema: use exactly those names.\n' +
            tools.join('\n'),
        ]
      : []),
    ...(engine === 'agy'
      ? [
          'If the person says what to reply when something cannot be done, and it cannot, reply with only those words and nothing else.',
        ]
      : []),
    'Answer in at most ' + session.max_tokens + ' tokens.' + (final ? ' Do not call tools.' : ''),
    JSON.stringify(messages),
  ].join('\n\n');
}

export function chatArgs(engine: EngineName, dir: string, model: string) {
  const selected = model === 'default' ? undefined : model;
  if (engine === 'agy')
    return [
      '--output-format',
      'stream-json',
      '--input-format',
      'stream-json',
      '--no-server',
      '--disable-slash-commands',
      '--log-file',
      '/dev/null',
      '--agent',
      'imt-chat',
      '--settings',
      JSON.stringify({
        permissions: {
          allow: ['mcp(*)'],
          deny: [
            'command(*)',
            'unsandboxed(*)',
            'write_file(*)',
            'read_url(*)',
            'execute_url(*)',
            'download_url(*)',
          ],
        },
      }),
      ...(selected ? ['--model', selected] : []),
      // With --input-format stream-json the prompt comes from stdin; -p still needs a value.
      '-p',
      '',
    ];
  const args = codexArgs(dir, selected);
  args.splice(
    -1,
    0,
    '-c',
    'mcp_servers.imt.command=' + JSON.stringify(process.execPath),
    '-c',
    'mcp_servers.imt.args=' + JSON.stringify([relay, dir]),
    '-c',
    'mcp_servers.imt.default_tools_approval_mode="approve"',
  );
  return args;
}

// Only an explicitly IMT-qualified tool counts. A bare name could be native.
function relayName(tool: unknown): string | undefined {
  if (typeof tool === 'string') return /^mcp__imt__(.+)$/.exec(tool)?.[1];
  if (!tool || typeof tool !== 'object') return;
  const { name, server } = tool as { name?: unknown; server?: unknown };
  if (typeof name !== 'string') return;
  if (server === 'imt') return name;
  if (server === undefined) return relayName(name);
}

export function verifiedTools(advertised: unknown, tools: Tool[]) {
  if (!Array.isArray(advertised) || advertised.length !== tools.length) return false;
  const names = new Set(advertised.map(relayName));
  return tools.every((t) => names.has(t.name));
}

// Tool arguments and results travel exclusively through MCP. Never forward raw
// events, reasoning, diagnostics or the CLI's rendered tool transcripts.
export function parseEvents(
  tools: Tool[],
  emit: (event: EngineEvent) => void,
  engine: EngineName = 'codex',
  signal?: AbortSignal,
) {
  let answer = '';
  let pending: NodeJS.Timeout | undefined;
  const fail = (code: Failure = 'agy_failed') => {
    clearTimeout(pending);
    pending = undefined;
    emit({ type: 'error', code });
  };
  function diagnostic(message: string) {
    const { code } = new CodexFailure(message);
    // Codex can print a connection error before the actual refusal on either pipe.
    // Process exit also fails the turn if no more specific diagnostic arrives.
    if (engine === 'codex' && code === 'agy_failed') {
      if (!signal?.aborted) pending ??= setTimeout(fail, 250).unref();
      return;
    }
    fail(code);
  }
  signal?.addEventListener('abort', () => clearTimeout(pending), { once: true });
  return (line: string) => {
    if (line.startsWith('AGY_ERROR:')) return diagnostic(line);
    const e = JSON.parse(line);
    const item = e.item;
    const step = e.step_update;
    const result = e.event === 'result' ? e.result : undefined;
    const usage = result?.usage ?? step?.usage ?? e.usage;
    if (!signal?.aborted && usage?.input_tokens != null && usage.output_tokens != null)
      emit({
        type: 'usage',
        input: tokens(usage.input_tokens),
        output: tokens(usage.output_tokens),
        model: result?.model ?? e.model,
      });
    if (
      e.type === 'error' ||
      e.type === 'turn.failed' ||
      e.is_error ||
      (result && result.status !== 'SUCCESS') ||
      /^(ERROR|FAILURE|FAILED)$/.test(e.status)
    ) {
      // Classify from the error fields only: answer text that mentions "401" or "quota" must not
      // sign the bridge out or block jobs.
      const reason = result ? (result.error ?? result.status) : (e.error ?? e.message);
      return diagnostic(JSON.stringify(reason ?? ''));
    }
    if (pending || signal?.aborted) return;
    if (e.type === 'init' || e.subtype === 'init' || e.event === 'init') {
      emit({ type: 'init', tools: e.init?.tools ?? e.tools });
    }
    const isRelay = (value: unknown) => tools.some((t) => t.name === relayName(value));
    if (step?.step_type === 'tool') {
      const tool = step.tool_call ?? step.tool ?? step;
      const name = typeof tool === 'string' ? tool : (tool.name ?? tool.tool_name);
      if (isRelay(name)) return;
      if (name !== 'call_mcp_tool') return fail();
      // agy 1.6: step_update.tool_info.parameters = { ServerName, ToolName, Arguments }.
      let args =
        step.tool_info?.parameters ??
        tool.arguments ??
        tool.args ??
        tool.input ??
        step.arguments ??
        step.payload;
      if (typeof args === 'string') args = JSON.parse(args);
      if (
        !isRelay({
          server: args?.ServerName ?? args?.server_name ?? args?.server,
          name: args?.ToolName ?? args?.tool_name ?? args?.tool,
        })
      )
        return fail();
      return;
    }
    if (item?.type === 'mcp_tool_call') {
      if (!isRelay({ server: item.server, name: item.tool })) return fail();
    } else if (item?.type === 'tool_call' && item.tool === 'exec') {
      // Codex code mode: the model's script is the carrier for tool calls. With command,
      // browser, computer and app tools turned off in the locked config, the only tools it can
      // reach are the relay's, and each call still arrives as its own mcp_tool_call item.
    } else if (item?.type === 'error' && item.severity === 'warning') {
      // Non-fatal CLI notices.
    } else if (item && !['agent_message', 'reasoning', 'todo_list'].includes(item.type))
      return fail();
    if (e.type === 'tool_use' || e.type === 'tool_call' || e.type === 'function_call') {
      if (!isRelay(e.name ?? e.tool)) return fail();
    }
    const blocks = e.message?.content ?? e.content;
    if (Array.isArray(blocks))
      for (const block of blocks) {
        if (['tool_use', 'tool_call', 'function_call'].includes(block.type) && !isRelay(block.name))
          return fail();
      }
    const text = [
      'agent_response',
      'text',
      'message',
      'answer',
      'response',
      'model_response',
    ].includes(step?.step_type)
      ? step.text_delta
      : e.type === 'delta'
        ? e.text
        : undefined;
    if (typeof text === 'string') {
      answer += text;
      emit({ type: 'delta', text });
    }
    if (e.type === 'item.completed' && item?.type === 'agent_message') answer = item.text;
    if (e.type === 'turn.completed' || result || e.type === 'result' || e.status === 'SUCCESS') {
      const full = result?.response ?? e.response ?? e.result ?? e.text ?? answer;
      if (typeof full !== 'string' || !full.trim()) return fail('bad_output');
      if (e.type === 'turn.completed') {
        if (usage?.input_tokens == null || usage.output_tokens == null) return fail('bad_output');
        emit({ type: 'delta', text: full, complete: true });
      }
      emit({ type: 'done', text: full });
    }
  };
}

export function cliEngine(engine: EngineName): ChatEngine {
  const codex = engine === 'codex';
  const options = codex ? codexOptions : childOptions;
  const abort = new AbortController();
  let child: ChildProcessWithoutNullStreams | undefined;
  let session: Session;
  let emit: (event: EngineEvent) => void;
  let exited: Promise<void> | undefined;
  const fail = (code: Failure = 'agy_failed') => {
    if (!abort.signal.aborted) emit({ type: 'error', code });
  };
  function cancel() {
    if (abort.signal.aborted) return;
    abort.abort();
    if (child) killGroup(child, options);
  }
  return {
    onEvent(handler) {
      emit = handler;
    },
    async start(s) {
      session = s;
      const result = await runCli(
        process.execPath,
        options,
        [homeScript, '--verify-chat'],
        s.dir,
        5000,
        abort.signal,
      );
      if (result.code !== 0) throw Error('Chat setup failed');
      abort.signal.throwIfAborted();
      child = spawn(
        codex ? '/usr/local/bin/codex' : '/opt/agy/bin/agy',
        chatArgs(engine, s.dir, s.model),
        { ...options, cwd: s.dir, detached: true },
      );
      exited = new Promise((resolve) =>
        child!.once('close', () => {
          resolve();
          fail();
        }),
      );
      child.once('error', () => fail());
      child.stdin.on('error', () => fail());
      const parse = parseEvents(s.tools, emit, engine, abort.signal);
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        const lines = (stderr + chunk).split('\n');
        stderr = lines.pop()!.slice(-8192);
        for (const line of lines) if (line.startsWith('AGY_ERROR:')) parse(line);
      });
      child.stderr.once('end', () => {
        if (stderr.startsWith('AGY_ERROR:')) parse(stderr);
      });
      let buffer = '',
        bytes = 0;
      function readOutput(chunk: string) {
        if ((bytes += Buffer.byteLength(chunk)) > 16 * 1024 * 1024) return fail('bad_output');
        const lines = (buffer + chunk).split('\n');
        buffer = lines.pop()!;
        try {
          for (const line of lines) if (line.trim()) parse(line);
        } catch {
          fail('bad_output');
        }
      }
      child.stdout.setEncoding('utf8').on('data', readOutput);
      child.stdout.once('end', () => {
        if (buffer.trim()) readOutput('\n');
      });
    },
    send(messages, final) {
      const prompt = promptOf(codex ? 'codex' : 'agy', session, messages, final);
      if (codex) child!.stdin.end(prompt);
      else
        child!.stdin.write(
          JSON.stringify({ event: 'user', message: { role: 'user', content: prompt } }) + '\n',
        );
    },
    cancel,
    async close() {
      cancel();
      await exited;
    },
  };
}
