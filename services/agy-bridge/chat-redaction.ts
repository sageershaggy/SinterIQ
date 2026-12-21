import { redactSecrets } from './agy.ts';
import { codexSecrets } from './codex.ts';

// A JWT can have an arbitrarily long first segment. Treat an unfinished
// token longer than the lookbehind conservatively, including its continuation.
const longPrefix = /(?:eyJ|sk-|ya29\.|1\/\/0)[\w.-]{196,}/g;
const patterns = [longPrefix, ...codexSecrets];
export function streamRedactor(secrets: string[]) {
  let pending = '';
  let skipping = false;
  const hold = Math.max(200, ...secrets.map((s) => s.length));
  function push(chunk: string, end = false) {
    if (skipping) {
      chunk = chunk.replace(/^[\w.-]+/, '');
      if (!chunk && !end) return '';
      skipping = false;
    }
    pending += chunk;
    if (!end && pending.length <= hold) return '';
    if (!end) {
      const tail = /(?:eyJ|sk-|ya29\.|1\/\/0)[\w.-]{196,}$/.exec(pending);
      if (tail) {
        pending = pending.slice(0, tail.index) + '[redacted]';
        skipping = true;
      }
    }
    // Preserve an incomplete candidate through the next write. Scrub complete
    // matches before splitting so no part can straddle the release boundary.
    let cut = end ? pending.length : Math.max(0, pending.length - hold);
    if (!end) {
      const suffix = pending.slice(cut);
      const candidate = /(?:eyJ|sk-|ya29\.|1\/\/0)[\w.-]*$/.exec(suffix);
      if (candidate) cut += candidate.index;
      else cut = pending.length;
    }
    const safe = redactSecrets(pending.slice(0, cut), secrets, patterns);
    pending = safe + pending.slice(cut);
    let n = end ? pending.length : Math.max(0, pending.length - hold);
    if (n && /[\uD800-\uDBFF]/.test(pending[n - 1])) n--;
    const out = pending.slice(0, n);
    pending = pending.slice(n);
    return out;
  }
  return { push, scrub: <T>(value: T) => redactSecrets(value, secrets, patterns) };
}
