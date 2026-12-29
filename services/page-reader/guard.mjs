import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { publicReaderAddress, publicUrl } from '../../shared/public-url.ts';

export function publicAddress(address) {
  return !!isIP(address) && publicReaderAddress(address);
}

export function targetUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 4096 || !/^https?:\/\//i.test(raw)) return;
  const url = publicUrl(raw);
  if (!url) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !publicAddress(host)) return;
  return url;
}

export function validateRead(body) {
  const url = targetUrl(body?.url);
  if (
    !url ||
    !Number.isInteger(body.maxBytes) ||
    body.maxBytes < 1 ||
    body.maxBytes > 2 * 1024 * 1024 ||
    !Number.isInteger(body.timeoutMs) ||
    body.timeoutMs < 1 ||
    body.timeoutMs > 30_000 ||
    typeof body.ignoreCertificate !== 'boolean' ||
    typeof body.robots !== 'string' ||
    Buffer.byteLength(body.robots) > 512 * 1024 ||
    !Number.isInteger(body.requestLimit) ||
    body.requestLimit < 1 ||
    body.requestLimit > 128 ||
    Object.keys(body).some(
      (k) =>
        !['url', 'maxBytes', 'timeoutMs', 'ignoreCertificate', 'robots', 'requestLimit'].includes(
          k,
        ),
    )
  )
    return;
  return { ...body, url: url.href };
}

// One lookup per hostname per read. The proxy connects to the checked literal
// address even if the name changes between Playwright routing and connection.
export function addressGuard(resolve = lookup) {
  const hosts = new Map();
  return async (raw) => {
    const url = targetUrl(raw);
    if (!url) throw Error('address');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!hosts.has(host)) {
      if (hosts.size >= 64) throw Error('hosts');
      hosts.set(
        host,
        resolve(host, { all: true }).then((records) => {
          if (!records.length || records.some((r) => !publicAddress(r.address)))
            throw Error('address');
          return (records.find((r) => isIP(r.address) === 4) ?? records[0]).address;
        }),
      );
    }
    return { url, address: await hosts.get(host) };
  };
}
