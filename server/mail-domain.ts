import dns from 'node:dns';

/**
 * Whether a domain can receive mail at all, by its DNS records alone.
 *
 * This is the part of "verify the address" that can be answered without writing to the person:
 * an address at a domain that publishes no mail server cannot be delivered to, whoever it names.
 * It does not confirm that the mailbox exists — only the mail server knows that, and asking it
 * means opening an SMTP conversation about somebody's address, which this will not do.
 *
 * Deliberately generous about failure. A lookup that times out or errors is 'unknown', never
 * 'none': a DNS hiccup must not throw away an address a page actually published. Every answer is
 * recorded rather than acted on, so a wrong call here costs a sentence, not a contact.
 */
export type MailDomain = 'mx' | 'none' | 'unknown';

const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 1 });

/** One lookup per domain, with a hard ceiling so research is never held up by DNS. */
export async function mailDomainStatus(domain: string, timeoutMs = 2500): Promise<MailDomain> {
  const host = domain.trim().toLowerCase().replace(/\.$/, '');
  if (!host || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return 'unknown';
  const give = <T,>(work: Promise<T>, fallback: T) =>
    Promise.race([
      work.catch(() => fallback),
      new Promise<T>((resolve) => {
        const timer = setTimeout(() => resolve(fallback), timeoutMs);
        timer.unref?.();
      }),
    ]);
  const mx = await give(resolver.resolveMx(host), null as dns.MxRecord[] | null);
  if (mx === null) return 'unknown';
  if (mx.length) return 'mx';
  // No MX is not the end of it: a domain with an address record still accepts mail there by the
  // old rule, so only a domain with neither is reported as unable to receive any.
  const a = await give(resolver.resolve4(host), null as string[] | null);
  if (a === null) return 'unknown';
  return a.length ? 'mx' : 'none';
}

/** The statuses for a set of domains, asked once each and all at the same time. */
export async function mailDomains(domains: Iterable<string>) {
  const unique = [...new Set([...domains].map((d) => d.trim().toLowerCase()).filter(Boolean))];
  const answers = await Promise.all(unique.map((domain) => mailDomainStatus(domain)));
  return new Map(unique.map((domain, index) => [domain, answers[index]]));
}
