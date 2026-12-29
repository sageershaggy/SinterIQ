import ipaddr from 'ipaddr.js';

export function isPublicIp(address: string): boolean {
  try {
    // Check the normalized IPv4 value even when supplied as mapped IPv6.
    const ip = ipaddr.process(address);
    return ip.range() === 'unicast' && ip.toString() !== '168.63.129.16';
  } catch {
    return false;
  }
}

// Browser reads and the robots policies authorizing them share the same DNS boundary.
// Only global unicast IPv6 is eligible for the reader.
export function publicReaderAddress(address: string): boolean {
  return (!address.includes(':') || /^[23][0-9a-f]{3}:/i.test(address)) && isPublicIp(address);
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
