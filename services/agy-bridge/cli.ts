import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

export class CliTimeout extends Error {}
export const runTimeout = 180_000;

export function killGroup(
  child: ChildProcess,
  options: { env: NodeJS.ProcessEnv; uid?: number; gid?: number },
  signal: 'SIGKILL' | 'SIGTERM' = 'SIGKILL',
  group = child.pid,
) {
  if (!group) return;
  try {
    process.kill(-group, signal);
  } catch (error) {
    // With CAP_KILL dropped, only the CLI user can signal its own process group.
    if ((error as NodeJS.ErrnoException).code === 'EPERM' && options.uid) {
      spawnSync(
        process.execPath,
        ['-e', 'process.kill(-Number(process.argv[1]), process.argv[2])', String(group), signal],
        { ...options, stdio: 'ignore', timeout: 5000 },
      );
    } else if (process.platform === 'win32' && group === child.pid) child.kill(signal);
  }
}

export function tokens(n: unknown) {
  if (n == null) return 0;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw Error('Invalid usage');
  return n;
}

export type CliMetrics = {
  exit_code: number | null;
  first_output_ms: number | null;
  started_at: string;
};
export function runCli(
  command: string,
  childOptions: { env: NodeJS.ProcessEnv; uid?: number; gid?: number },
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
  stdin?: string,
  captureStderr = false,
  metrics?: CliMetrics,
  /** For a CLI that serves until its input closes: true once the output holds what was asked. */
  answered?: (output: string) => boolean,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(command, args, {
      ...childOptions,
      cwd,
      detached: true,
      stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', captureStderr ? 'pipe' : 'ignore'],
    });
    let failure: Error | undefined;
    function kill(error: Error) {
      if (failure) return;
      failure = error;
      killGroup(child, childOptions);
    }
    const abort = () => kill(Error('Client closed'));
    signal?.addEventListener('abort', abort, { once: true });
    let output = '';
    let complete = false;
    const timeout = setTimeout(() => {
      if (complete) killGroup(child, childOptions);
      else kill(new CliTimeout());
    }, timeoutMs);
    function collect(chunk: string) {
      if (failure) return;
      if (metrics) metrics.first_output_ms ??= Date.now() - Date.parse(metrics.started_at);
      output += chunk;
      if (output.length > 16 * 1024 * 1024) kill(Error('Response too large'));
      if (!complete && answered?.(output)) {
        complete = true;
        child.stdin?.end();
      }
    }
    child.stdout!.setEncoding('utf8').on('data', collect);
    child.stderr?.setEncoding('utf8').on('data', collect);
    if (child.stdin) {
      // The CLI may exit with a JSONL error before consuming the whole prompt.
      child.stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') kill(error);
      });
      if (answered) child.stdin.write(stdin!);
      else child.stdin.end(stdin);
    }
    child.once('error', (error) => {
      failure = error;
    });
    child.once('close', (code) => {
      if (metrics) metrics.exit_code = code;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else resolve({ code, output });
    });
  });
}
