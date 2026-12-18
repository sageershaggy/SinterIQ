import ipaddr from 'ipaddr.js';

export function isPublicIp(address: string): boolean {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}

export function canonicalHostname(host: string) {
  return host.toLowerCase().replace(/\.+$/, '');
}

// Shared by the server network boundary and source links. Server requests also pin DNS.
export function publicUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port)
      return null;
    const host = canonicalHostname(url.hostname);
    if (!host || /(?:^|\.)(localhost|local|internal|test|invalid)$/.test(host)) return null;
    const address = host.replace(/^\[|\]$/g, '');
    if (ipaddr.isValid(address) ? !isPublicIp(address) : !host.includes('.')) return null;
    url.hostname = host;
    return url;
  } catch {
    return null;
  }
}
