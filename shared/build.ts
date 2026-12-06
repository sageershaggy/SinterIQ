export interface BuildInfo {
  version: string;
  sha: string;
  number: string;
  time: string;
}

export function shortBuild(b: BuildInfo): string {
  return `v${b.version} · ${b.sha.slice(0, 7)}${b.number ? ` · #${b.number}` : ''}`;
}
