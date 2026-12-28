import { X509Certificate } from 'node:crypto';
import { getCACertificates } from 'node:tls';
import { publicUrl } from '../shared/public-url';

const cache = new Map<string, { issuer: X509Certificate; expires: number }>();

/** AIA is untrusted. Return only a re-encoded intermediate for this handshake. */
export async function websiteChain(
  leaf: X509Certificate,
  download: (url: string) => Promise<Buffer>,
) {
  const address = /^CA Issuers - URI:(http:\/\/[^\s"]{1,2048})$/im.exec(leaf.infoAccess ?? '')?.[1];
  const url = address && publicUrl(address);
  if (!url || url.protocol !== 'http:') return;
  const cached = cache.get(url.href);
  const issuer =
    cached && cached.expires > Date.now()
      ? cached.issuer
      : new X509Certificate(await download(url.href));
  // Never introduce a root or pass through a PEM bundle / auxiliary trust attributes.
  // OpenSSL must still build to one of the normal roots (no partial chains).
  if (
    !issuer.ca ||
    issuer.subject === issuer.issuer ||
    issuer.checkIssued(issuer) ||
    !leaf.checkIssued(issuer) ||
    !leaf.verify(issuer.publicKey)
  )
    return;
  if (cached?.issuer !== issuer) {
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(url.href, { issuer, expires: Date.now() + 86_400_000 });
  }
  return [...getCACertificates(), issuer.toString()];
}
