import { StringDecoder } from 'node:string_decoder';

/** One JSON object per line, split on '\n' only: readline also splits on U+2028 and U+2029. */
export const toLine = (value) => JSON.stringify(value) + '\n';

/**
 * @param {import('node:stream').Readable} stream
 * @param {(value: Record<string, any>) => unknown} receive
 */
export function onLines(stream, receive) {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  stream.on('data', (chunk) => {
    const lines = (rest + decoder.write(chunk)).split('\n');
    rest = lines.pop() ?? '';
    if (rest.length > 16 * 1024 * 1024) rest = '';
    for (const line of lines) {
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      if (value && typeof value === 'object' && !Array.isArray(value)) receive(value);
    }
  });
}
