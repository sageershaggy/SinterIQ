import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { childOptions } from './agy.ts';
import { killGroup } from './cli.ts';
import { codexOptions } from './codex.ts';

/*
 * A Manager signs an extra worker in from IMT. agy prints a Google link and takes back the code the
 * person gets there. Codex shows OpenAI's own page and a short code the person types there. Links
 * and codes are never logged. A new attempt replaces the one before.
 */
type Engine = 'agy' | 'codex';
export interface LoginCommand {
  command: string;
  args: string[];
  options: { env: NodeJS.ProcessEnv; uid?: number; gid?: number };
}
export function pageLogin(engine: Engine): LoginCommand {
  if (engine === 'codex')
    return { command: '/usr/local/bin/codex', args: ['login', '--device-auth'], options: codexOptions };
  // agy asks for the code in a terminal, as with `docker exec -it`. The wide one keeps the link whole.
  return {
    command: '/usr/bin/script',
    args: ['-qec', 'stty cols 4000 rows 50; exec /opt/agy/bin/agy login --no-browser', '/dev/null'],
    options: { ...childOptions, env: { ...childOptions.env, TERM: 'dumb' } },
  };
}

export interface SignIn {
  url: string;
  /** Codex only: what the person types on OpenAI's page. */
  user_code?: string;
}
/** What the CLI has printed so far. Null until all of it is there. Any other address is ignored. */
export function readSignIn(engine: Engine, output: string): SignIn | null {
  if (engine === 'agy') {
    const url = /(?:^|[\s\x00-\x1f\]m;])(https:\/\/accounts\.google\.com\/[!-~]+)(?=[\s\x00-\x1f])/.exec(output)?.[1];
    return url ? { url } : null;
  }
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  const url = /(?:^|\s)(https:\/\/auth\.openai\.com\/codex\/device)(?=\s)/.exec(text)?.[1];
  const user_code = /^[ \t]*([A-Z0-9]{4}-[A-Z0-9]{4,6})[ \t]*\r?$(?=\n)/m.exec(text)?.[1];
  return url && user_code ? { url, user_code } : null;
}

const linkMs = 20_000;
const codeMs = 60_000;
/** Both providers let a link lapse by then. */
const attemptMs = 15 * 60_000;

export function loginLane(
  engine: Engine,
  cwd: string,
  /** Keeps the home folder from being cleaned under the CLI, which saves the sign-in there. */
  guard: (work: () => Promise<void>) => Promise<void>,
  { command, args, options } = pageLogin(engine),
) {
  type Attempt = { id: string; child: ChildProcess; exit: Promise<number | null>; done?: number | null };
  let current: Attempt | undefined;
  const stop = (attempt = current) => {
    if (attempt && attempt.done === undefined) killGroup(attempt.child, options);
  };

  async function start(): Promise<(SignIn & { attempt: string }) | null> {
    stop();
    const child = spawn(command, args, {
      ...options, cwd, detached: true, stdio: [engine === 'agy' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    child.stdin?.on('error', () => {});
    const attempt: Attempt = {
      id: randomBytes(16).toString('hex'),
      child,
      exit: new Promise((resolve) => {
        const end = (code: number | null) => {
          attempt.done ??= code;
          resolve(code);
        };
        child.once('error', () => end(null));
        child.once('close', end);
      }),
    };
    current = attempt;
    const expire = setTimeout(() => stop(attempt), attemptMs).unref();
    void guard(async () => void (await attempt.exit)).finally(() => clearTimeout(expire));
    const found = await new Promise<SignIn | null>((resolve) => {
      let output: string | undefined = '';
      const timer = setTimeout(() => resolve(null), linkMs);
      const read = (chunk: string) => {
        // Once the link is known nothing more is kept: the terminal repeats the code typed into it.
        if (output === undefined || output.length > 40_000) return;
        output += chunk;
        const link = readSignIn(engine, output);
        if (!link) return;
        output = undefined;
        clearTimeout(timer);
        resolve(link);
      };
      child.stdout!.setEncoding('utf8').on('data', read);
      child.stderr!.setEncoding('utf8').on('data', read);
      void attempt.exit.then(() => {
        clearTimeout(timer);
        resolve(null);
      });
    });
    if (!found) stop(attempt);
    return found && { ...found, attempt: attempt.id };
  }

  /** Each link takes one code. A code for an older link does not use up the newer one. */
  async function finish(code: unknown, id: unknown) {
    const attempt = current;
    if (engine !== 'agy' || !attempt || attempt.id !== id || attempt.done !== undefined) return false;
    if (typeof code !== 'string' || !/^[\w/.~+=%-]{8,2000}$/.test(code)) return false;
    current = undefined;
    const timer = setTimeout(() => stop(attempt), codeMs);
    // What the Enter key sends in a terminal.
    attempt.child.stdin!.write(code + '\r');
    const exit = await attempt.exit;
    clearTimeout(timer);
    return exit === 0;
  }
  function check(id: unknown): 'waiting' | 'finished' | 'failed' {
    if (!current || current.id !== id) return 'failed';
    if (current.done === undefined) return 'waiting';
    return current.done === 0 ? 'finished' : 'failed';
  }
  return { start, finish, check, close: () => stop() };
}
