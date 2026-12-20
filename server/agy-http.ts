import { request } from 'node:http';
import {
  AiUnavailable,
  checkDispatchJob,
  guardDispatch,
  type DispatchContext,
} from './ai-dispatch';
import { agyBridge } from './funding';

const unreachable = () => new AiUnavailable('unreachable', 'The agy service is not reachable.');
type Reply = { status: number; body: Record<string, unknown> };

// Absolute wall-clock deadline, including connect and body reads. node:http never follows redirects.
export async function bridgeRequest(
  path: '/health' | '/imt/lease' | '/imt/run',
  timeout: number,
  payload?: string,
  ctx?: DispatchContext,
  signal?: AbortSignal,
): Promise<Reply> {
  const bridge = agyBridge();
  if (!bridge || (path !== '/health' && ctx?.funding !== 'agy')) throw unreachable();
  if (ctx) guardDispatch(ctx.db, ctx);
  try {
    return await new Promise<Reply>((resolve, reject) => {
      const req = request(
        bridge.origin + path,
        {
          method: payload ? 'POST' : 'GET',
          signal,
          headers: {
            Authorization: 'Bearer ' + bridge.token,
            ...(payload && {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }),
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const chunks: Buffer[] = [];
          let bytes = 0;
          res.on('error', () => reject(unreachable()));
          res.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > 1024 * 1024) {
              reject(unreachable());
              res.destroy();
            } else chunks.push(chunk);
          });
          res.on('end', () => {
            if (status === 413) return resolve({ status, body: { error: 'input_too_large' } });
            if (status >= 300 && status < 400) return reject(unreachable());
            try {
              const body = JSON.parse(
                new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
              );
              if (!body || typeof body !== 'object' || Array.isArray(body))
                return reject(unreachable());
              resolve({ status, body });
            } catch {
              reject(unreachable());
            }
          });
        },
      );
      const deadline = setTimeout(
        () => req.destroy(new AiUnavailable('timeout', 'The agy request timed out.')),
        timeout,
      );
      // JobToken also carries a live running() check, so observing a signal alone is insufficient.
      const check =
        ctx &&
        setInterval(() => {
          try {
            checkDispatchJob(ctx);
          } catch (e) {
            req.destroy(e instanceof AiUnavailable ? e : unreachable());
          }
        }, 100).unref();
      req.once('error', reject);
      req.once('close', () => {
        clearTimeout(deadline);
        clearInterval(check);
      });
      req.end(payload);
    });
  } catch (error) {
    throw error instanceof AiUnavailable ? error : unreachable();
  }
}
