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
  // `script` gives agy a process group of its own. The first line names it, so agy can be ended too.
  return {
    command: '/usr/bin/script',
    args: ['-qec', 'echo "group $$"; stty cols 4000 rows 50; exec /opt/agy/bin/agy login --no-browser', '/dev/null'],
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
/** How long a login that is asked to end may take. */
const graceMs = 3000;
/** Both providers let a link lapse by then. */
const attemptMs = 15 * 60_000;

export function loginLane(
  engine: Engine,
  cwd: string,
  /** Keeps the home folder from being cleaned under the CLI, which saves the sign-in there. */
  guard: (work: () => Promise<void>) => Promise<void>,
  { command, args, options } = pageLogin(engine),
) {
  type Attempt = {
    id: string;
    child: ChildProcess;
    exit: Promise<number | null>;
    done?: number | null;
    /** agy's own process group, under `script`. */
    group?: number;
    ending?: NodeJS.Timeout;
  };
  /** The login process there is, if any. Never more than one. */
  let running: Attempt | undefined;
  /** The attempt a code or a check may still refer to. */
  let current: Attempt | undefined;
  /** A code is being used. No other login may start until that is settled. */
  let finishing = false;
  /** Counts the calls of start: only the latest may have a process. */
  let latest = 0;

  /** Asks the CLI to end, and makes it after a moment. `exit` follows once it is gone. */
  function stop(attempt = running) {
    if (!attempt || attempt.done !== undefined || attempt.ending) return;
    killGroup(attempt.child, options, 'SIGTERM');
    attempt.ending = setTimeout(() => {
      if (attempt.group) killGroup(attempt.child, options, 'SIGKILL', attempt.group);
      killGroup(attempt.child, options);
    }, graceMs);
  }

  function launch() {
    const child = spawn(command, args, {
      ...options, cwd, detached: true, stdio: [engine === 'agy' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    child.stdin?.on('error', () => {});
    const attempt: Attempt = {
      id: randomBytes(16).toString('hex'),
      child,
      exit: new Promise((resolve) => {
        const end = (code: number | null) => {
          if (attempt.done !== undefined) return;
          clearTimeout(attempt.ending);
          // `script` may be gone before the agy it started.
          if (attempt.group) killGroup(child, options, 'SIGKILL', attempt.group);
          attempt.done = code;
          if (running === attempt) running = undefined;
          resolve(code);
        };
        child.once('error', () => end(null));
        child.once('close', end);
      }),
    };
    return (running = current = attempt);
  }

  /** Resolves with the link once the CLI has printed it, and with null when it ends without one. */
  function linkOf(attempt: Attempt) {
    return new Promise<SignIn | null>((resolve) => {
      let output: string | undefined = '';
      const read = (chunk: string) => {
        // Once the link is known nothing more is kept: the terminal repeats the code typed into it.
        if (output === undefined || output.length > 40_000) return;
        output += chunk;
        attempt.group ??= Number(/^group (\d+)\r?\n/.exec(output)?.[1]) || undefined;
        const link = readSignIn(engine, output);
        if (!link) return;
        output = undefined;
        resolve(link);
      };
      attempt.child.stdout!.setEncoding('utf8').on('data', read);
      attempt.child.stderr!.setEncoding('utf8').on('data', read);
      void attempt.exit.then(() => resolve(null));
    });
  }

  async function start(): Promise<(SignIn & { attempt: string }) | null> {
    if (finishing) return null;
    const mine = ++latest;
    current = undefined;
    const own: { attempt?: Attempt } = {};
    let late: NodeJS.Timeout | undefined;
    const found = await Promise.race([
      new Promise<null>((resolve) => {
        late = setTimeout(() => resolve(null), linkMs);
      }),
      (async () => {
        while (running) {
          stop();
          await running.exit;
        }
        return new Promise<SignIn | null>((resolve) => {
          // The process lives inside the guard, so the home is never cleaned while it runs.
          guard(async () => {
            if (mine !== latest) return resolve(null);
            const attempt = (own.attempt = launch());
            const expire = setTimeout(() => stop(attempt), attemptMs).unref();
            void linkOf(attempt).then(resolve);
            await attempt.exit;
            clearTimeout(expire);
          }).catch(() => resolve(null));
        });
      })(),
    ]);
    clearTimeout(late);
    const { attempt } = own;
    if (found && attempt && check(attempt.id) === 'waiting')
      return { ...found, attempt: attempt.id };
    // Too late, or replaced. One that still waits for its turn must not start any more.
    if (mine === latest) latest++;
    stop(attempt);
    return null;
  }

  /**
   * Each link takes one code. A code for an older link does not use up the newer one. `settle` runs
   * after a good code, before another login may start.
   */
  async function finish(code: unknown, id: unknown, settle = async () => {}) {
    const attempt = current;
    if (engine !== 'agy' || !attempt || attempt.id !== id || attempt.done !== undefined) return false;
    if (typeof code !== 'string' || !/^[!-~]{8,2000}$/.test(code)) return false;
    current = undefined;
    finishing = true;
    const timer = setTimeout(() => stop(attempt), codeMs);
    try {
      // What the Enter key sends in a terminal.
      attempt.child.stdin!.write(code + '\r');
      if ((await attempt.exit) !== 0) return false;
      await settle();
      return true;
    } finally {
      clearTimeout(timer);
      finishing = false;
    }
  }
  /** A finished attempt is told once. */
  function check(id: unknown): 'waiting' | 'finished' | 'failed' {
    if (!current || current.id !== id) return 'failed';
    if (current.done === undefined) return 'waiting';
    const { done } = current;
    current = undefined;
    return done === 0 ? 'finished' : 'failed';
  }
  function close() {
    latest++;
    stop();
  }
  return { start, finish, check, close };
}
