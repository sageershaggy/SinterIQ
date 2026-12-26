import { isIP } from 'node:net';
import { profileSiteInfo } from '../shared/dna';
import { publicUrl } from '../shared/public-url';
import { isGamblingOrHackedText, namePhrase, pageNamesCompany, parkedLanding } from './enrich';
import { companyDomain, sameCompanyDomain } from './company-domain';

/** A matching domain is a clue. The page must independently identify the company. */
export function websiteDecision(saved: string, final: string, name: string, text: string) {
  const from = publicUrl(saved);
  const to = publicUrl(final);
  if (!from || !to || profileSiteInfo(from.href) || profileSiteInfo(to.href) || !text.trim())
    return 'refuse';
  if (from.hostname === to.hostname) return 'same';
  if (parkedLanding(text) || isGamblingOrHackedText(text)) return 'refuse';
  if (sameCompanyDomain(from.hostname, to.hostname)) return 'same';
  if (isIP(from.hostname) || isIP(to.hostname)) return 'ask';
  const original = companyDomain(from.hostname).split('.')[0];
  const label = companyDomain(to.hostname).split('.')[0];
  const phrase = namePhrase(name).replaceAll(' ', '');
  const matches =
    label === original || (phrase.length >= 4 && label.replaceAll('-', '').includes(phrase));
  if (!matches) return 'ask';
  // Keep a non-space marker so pageNamesCompany still strips the whole email or URL.
  const prose = text.replace(
    /(?<![\p{L}\p{N}-])(?:[\p{L}\p{N}-]+\.)+(?:xn--[\w-]+|\p{L}{2,})(?::\d+)?(?:[/?#]\S*)?/giu,
    '.',
  );
  return pageNamesCompany(name, prose) ? 'moved' : 'ask';
}
