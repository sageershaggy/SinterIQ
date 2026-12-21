import { isCredentialLikeTaskModel } from '../../shared/ai-tasks';
import { hasCitation } from './answers';

// Mirror the inspection and agy-bridge redaction shapes. The separate bridge service
// isn't shipped in the IMT server image. Stop at a token prefix whenever possible.
const secret =
  /sk-|tvly-|AIza|bearer|password|cookie|credential|secret|token|authorization|api[_ -]?key|private key|canary|[a-z0-9_-]{26}|ya29\.[\w.-]+|1\/\/0[\w-]{20,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/i;
const jsonStart = /^(?:\{\s*["}]|\[\s*(?:["{\[\]\d-]|true\b|false\b|null\b))/;
const incomplete = /^(?:\[\s*(?:answer\s*#?\s*)?|\{\s*)$|(?:api|private) $/i;

/** One pass. Keep an unfinished word (or a possible marker) until its boundary is safe. */
export function holdback(release: (text: string) => void) {
  let pending = '';
  let stopped = false;

  function push(text: string, final = false) {
    if (stopped) return;
    let safe = '';
    function boundary(end: boolean, next = '') {
      if (!pending) return;
      const word = pending.normalize('NFKC').replace(/[\p{Cf}*]/gu, '');
      if (
        hasCitation(pending) ||
        jsonStart.test(word + next) ||
        secret.test(word) ||
        word.split(/[^\w-]+/).some(isCredentialLikeTaskModel)
      ) {
        stopped = true;
        return;
      }
      // Spaces can occur inside [ Answer # 1 ], JSON openers and key labels.
      if (!end && incomplete.test(word)) return;
      safe += pending;
      pending = '';
    }
    for (const char of text) {
      const normalized = char.normalize('NFKC');
      if (normalized === '[' || normalized === '{') boundary(true, normalized);
      if (stopped || pending.length + char.length > 200) {
        stopped = true;
        break;
      }
      pending += char;
      if (/\s/u.test(char)) boundary(false);
      if (stopped) break;
    }
    if (final && !stopped) boundary(true);
    if (safe) release(safe);
  }

  return { push: (text: string) => push(text), finish: () => push('', true) };
}
