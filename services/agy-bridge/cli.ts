import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

export class CliTimeout extends Error {}
export const runTimeout = 180_000;

export function killGroup(
  child: ChildProcess,
  options: { env: NodeJS.ProcessEnv; uid?: number; gid?: number },
) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch (error) {
    // With CAP_KILL dropped, only the CLI user can signal its own process group.
    if ((error as NodeJS.ErrnoException).code === 'EPERM' && options.uid) {
      spawnSync(
        process.execPath,
        ['-e', "process.kill(-Number(process.argv[1]), 'SIGKILL')", String(child.pid)],
        { ...options, stdio: 'ignore', timeout: 5000 },
      );
    } else if (process.platform === 'win32') child.kill('SIGKILL');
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
    const timeout = setTimeout(() => kill(new CliTimeout()), timeoutMs);
    let output = '';
    function collect(chunk: string) {
      if (failure) return;
      if (metrics) metrics.first_output_ms ??= Date.now() - Date.parse(metrics.started_at);
      output += chunk;
      if (output.length > 16 * 1024 * 1024) kill(Error('Response too large'));
    }
    child.stdout!.setEncoding('utf8').on('data', collect);
    child.stderr?.setEncoding('utf8').on('data', collect);
    if (child.stdin) {
      // The CLI may exit with a JSONL error before consuming the whole prompt.
      child.stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') kill(error);
      });
      child.stdin.end(stdin);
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
