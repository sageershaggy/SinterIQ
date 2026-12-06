import { execFileSync } from 'node:child_process';
import pkg from '../package.json' with { type: 'json' };
import type { BuildInfo } from '../shared/build';

function gitSha(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

export function readBuildInfo(env = process.env, git: () => string = gitSha): BuildInfo {
  let sha = env.INNOVISTA_BUILD_SHA;
  if (!sha) {
    try {
      sha = git();
    } catch {
      sha = 'dev';
    }
  }
  return {
    version: pkg.version,
    sha,
    number: env.INNOVISTA_BUILD_NUMBER ?? '',
    time: env.INNOVISTA_BUILD_TIME ?? '',
  };
}
