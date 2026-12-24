import dns from 'node:dns';
import { emailDomain } from '../shared/contact-check';

/**
 * Whether a domain can receive mail at all, by its DNS records alone.
 *
 * This is the part of "verify the address" that can be answered without writing to the person:
 * an address at a domain that publishes no mail server cannot be delivered to, whoever it names.
 * It does not confirm that the mailbox exists. Only the mail server knows that, and asking it
 * means opening an SMTP conversation about somebody's address, which this will not do.
 *
 * Deliberately generous about failure. Only an answer from DNS that the records do not exist is
 * 'none'. A lookup that times out, is refused or fails on the server's side is 'unknown': a DNS
 * hiccup must not throw away an address a page published, or hold back an email.
 */
export type MailDomain = 'mx' | 'none' | 'unknown';
export type MailDomainCheck = (domain: string) => Promise<MailDomain>;
export type MailResolver = Pick<dns.promises.Resolver, 'resolveMx' | 'resolve4' | 'resolve6'>;

const systemResolver = new dns.promises.Resolver({ timeout: 2000, tries: 1 });

/** The records, an empty list when DNS says there are none, or null when it could not say. */
async function records<T>(work: Promise<T[]>): Promise<T[] | null> {
  try {
    return await work;
  } catch (error) {
    // ENOTFOUND: the domain does not exist. ENODATA: it exists without records of this kind.
    const code = (error as { code?: string })?.code;
    return code === 'ENOTFOUND' || code === 'ENODATA' ? [] : null;
  }
}

async function lookUp(host: string, resolver: MailResolver): Promise<MailDomain> {
  const mx = await records(resolver.resolveMx(host));
  if (!mx) return 'unknown';
  // A lone MX with an empty exchange says the domain accepts no mail (RFC 7505).
  if (mx.length) return mx.some((row) => row.exchange.replace(/\.$/, '')) ? 'mx' : 'none';
  // No MX is not the end of it: a domain with an address record still accepts mail there by the
  // old rule, so only a domain with neither is reported as unable to receive any.
  const [v4, v6] = await Promise.all([
    records(resolver.resolve4(host)),
    records(resolver.resolve6(host)),
  ]);
  if (v4?.length || v6?.length) return 'mx';
  return v4 && v6 ? 'none' : 'unknown';
}

/** One domain's status, with a hard ceiling so nothing is held up by DNS. */
export async function mailDomainStatus(
  domain: string,
  timeoutMs = 2500,
  resolver: MailResolver = systemResolver,
): Promise<MailDomain> {
  const host = domain.trim().toLowerCase().replace(/\.$/, '');
  if (!host || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return 'unknown';
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      lookUp(host, resolver),
      new Promise<MailDomain>((resolve) => {
        timer = setTimeout(() => resolve('unknown'), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The statuses for a set of domains, asked once each and all at the same time. */
export async function mailDomains(
  domains: Iterable<string>,
  check: MailDomainCheck = mailDomainStatus,
) {
  const unique = [...new Set([...domains].map((d) => d.trim().toLowerCase()).filter(Boolean))];
  const answers = await Promise.all(unique.map((domain) => check(domain)));
  return new Map(unique.map((domain, index) => [domain, answers[index]]));
}

/**
 * The same check with answers kept for a few minutes, for sending and for the preview that runs
 * while someone writes. Short enough that a repaired domain is mailed again soon, and a lookup
 * that failed is asked again after half a minute.
 */
export function cachedMailDomain(
  check: MailDomainCheck = mailDomainStatus,
  clock: () => number = Date.now,
): MailDomainCheck {
  const cache = new Map<string, { until: number; answer: Promise<MailDomain> }>();
  return (domain) => {
    const key = domain.trim().toLowerCase();
    const kept = cache.get(key);
    if (kept && kept.until > clock()) return kept.answer;
    if (cache.size >= 1000) cache.clear();
    const entry = {
      until: clock() + 5 * 60_000,
      answer: check(key)
        .catch((): MailDomain => 'unknown')
        .then((status) => {
          if (status === 'unknown') entry.until = clock() + 30_000;
          return status;
        }),
    };
    cache.set(key, entry);
    return entry.answer;
  };
}

export const noMailMessage = (address: string) =>
  'The domain ' +
  emailDomain(address) +
  ' does not accept email. Check the address or choose another recipient.';
