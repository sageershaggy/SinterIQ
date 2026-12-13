import dns from 'node:dns';
import type { DnsState } from '../shared/mailbox';

export type { DnsState };

/**
 * TXT lookup seam:
 * - `null` means the lookup failed or timed out (treat as `'unknown'`).
 * - `[]` means DNS answered cleanly with no TXT records (ENODATA / ENOTFOUND).
 */
export type ResolveTxt = (name: string) => Promise<string[] | null>;

export interface SendingDnsResult {
  spf: DnsState;
  dkim: DnsState;
  dmarc: DnsState;
  dmarc_policy: string;
  dkim_selector: string;
}

const DOMAIN_PATTERN = /^[a-z0-9.-]+\.[a-z]{2,}$/;
const SELECTOR_PATTERN = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
const COMMON_DKIM_SELECTORS = [
  'default',
  'google',
  'selector1',
  'selector2',
  'k1',
  'k2',
  's1',
  's2',
  'mail',
  'dkim',
] as const;

const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 1 });

/**
 * Default DNS TXT lookup using Node's resolver with a 5 s ceiling per lookup.
 * Returns `[]` for NXDOMAIN / ENODATA and `null` on timeout or transient error.
 */
export async function defaultResolveTxt(name: string, timeoutMs = 5000): Promise<string[] | null> {
  if (process.env.INNOVISTA_DISABLE_DNS === '1') return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = resolver
      .resolveTxt(name)
      .then((records) => records.map((chunks) => chunks.join('')))
      .catch((error: { code?: string }) => {
        if (error?.code === 'ENODATA' || error?.code === 'ENOTFOUND') return [] as string[];
        return null;
      });
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      timer.unref?.();
    });
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function domainFromEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf('@');
  if (at < 0) return '';
  return trimmed.slice(at + 1).replace(/\.$/, '');
}

export function isValidSendingDomain(domain: string): boolean {
  const host = domain.trim().toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253 || !DOMAIN_PATTERN.test(host)) return false;
  const labels = host.split('.');
  return labels.every(
    (label) => label.length >= 1 && label.length <= 63 && !label.startsWith('-') && !label.endsWith('-'),
  );
}

export function normalizeDkimSelector(selector: string): string {
  return selector.trim().toLowerCase().replace(/\.$/, '');
}

async function safeTxt(resolveTxt: ResolveTxt, name: string): Promise<string[] | null> {
  try {
    return await resolveTxt(name);
  } catch {
    return null;
  }
}

function isSpfRecord(txt: string): boolean {
  return /^v=spf1(?:\s|$)/i.test(txt.trim());
}

function parseDmarcRecord(txt: string): { matched: boolean; policy: string } {
  const trimmed = txt.trim();
  if (!/^v=DMARC1(?:\s*;|\s|$)/i.test(trimmed)) return { matched: false, policy: '' };
  const match = /(?:^|;)\s*p\s*=\s*(none|quarantine|reject)\b/i.exec(trimmed);
  return { matched: true, policy: match ? match[1].toLowerCase() : '' };
}

function isDkimRecord(txt: string): boolean {
  return /(?:^|[;\s])(?:v=DKIM1|p=)/i.test(txt.trim());
}

/**
 * Checks SPF, DKIM and DMARC for a sender domain via TXT lookups only.
 * Only queries `<domain>`, `_dmarc.<domain>` (and organisational parents while >= 2 labels remain),
 * and `<selector>._domainkey.<domain>`.
 */
export async function checkSendingDns(
  domain: string,
  selector: string,
  resolveTxt: ResolveTxt = defaultResolveTxt,
): Promise<SendingDnsResult> {
  const host = domain.trim().toLowerCase().replace(/\.$/, '');
  const cleanSelector = normalizeDkimSelector(selector);
  if (!isValidSendingDomain(host)) {
    return {
      spf: 'unknown',
      dkim: 'unknown',
      dmarc: 'unknown',
      dmarc_policy: '',
      dkim_selector: cleanSelector,
    };
  }

  // 1. SPF: exact domain only (not inherited by subdomains).
  const spfRecords = await safeTxt(resolveTxt, host);
  let spf: DnsState;
  if (spfRecords === null) {
    spf = 'unknown';
  } else {
    const matches = spfRecords.filter(isSpfRecord);
    spf = matches.length === 1 ? 'pass' : 'fail';
  }

  // 2. DMARC: _dmarc.<domain>, stepping up one label while at least two labels remain.
  //    (Organisational domain fallback without a public-suffix list; documented limit for *.co.uk.)
  const labels = host.split('.');
  let dmarc: DnsState = 'fail';
  let dmarcPolicy = '';
  let dmarcHadNull = false;
  let dmarcFound = false;
  for (let i = 0; i <= labels.length - 2; i++) {
    const candidate = labels.slice(i).join('.');
    const records = await safeTxt(resolveTxt, `_dmarc.${candidate}`);
    if (records === null) {
      dmarcHadNull = true;
      continue;
    }
    for (const rec of records) {
      const parsed = parseDmarcRecord(rec);
      if (parsed.matched) {
        dmarc = 'pass';
        dmarcPolicy = parsed.policy;
        dmarcFound = true;
        break;
      }
    }
    if (dmarcFound) break;
  }
  if (!dmarcFound) {
    dmarc = dmarcHadNull ? 'unknown' : 'fail';
  }

  // 3. DKIM: saved selector -> pass/fail/unknown; empty selector -> probe common selectors,
  //    none found -> unknown (not fail) so the UI asks the Manager for the selector.
  let dkim: DnsState = 'unknown';
  let foundSelector = cleanSelector;
  if (cleanSelector) {
    if (!SELECTOR_PATTERN.test(cleanSelector) || cleanSelector.length > 63) {
      dkim = 'fail';
    } else {
      const records = await safeTxt(resolveTxt, `${cleanSelector}._domainkey.${host}`);
      if (records === null) {
        dkim = 'unknown';
      } else {
        dkim = records.some(isDkimRecord) ? 'pass' : 'fail';
      }
    }
  } else {
    for (const candidate of COMMON_DKIM_SELECTORS) {
      const records = await safeTxt(resolveTxt, `${candidate}._domainkey.${host}`);
      if (records && records.some(isDkimRecord)) {
        dkim = 'pass';
        foundSelector = candidate;
        break;
      }
    }
  }

  return {
    spf,
    dkim,
    dmarc,
    dmarc_policy: dmarcPolicy,
    dkim_selector: foundSelector,
  };
}
