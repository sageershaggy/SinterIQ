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
  // A saved address can be sold or hacked too, so this comes before any "same".
  if (parkedLanding(text) || isGamblingOrHackedText(text)) return 'refuse';
  if (from.hostname === to.hostname) return 'same';
  if (sameCompanyDomain(from.hostname, to.hostname)) return 'same';
  if (isIP(from.hostname) || isIP(to.hostname)) return 'ask';
  const original = companyDomain(from.hostname).split('.')[0];
  const label = companyDomain(to.hostname).split('.')[0];
  const phrase = namePhrase(name).replaceAll(' ', '');
  const matches =
    label === original || (phrase.length >= 4 && label.replaceAll('-', '').includes(phrase));
  if (!matches) return 'ask';
  return landingNamesCompany(name, text) ? 'moved' : 'ask';
}

/**
 * Does the page itself name the company, apart from web and email addresses? The saved website is
 * still read when it does not, because many real sites show their name only in a logo. A caller that
 * needs proof of whose site this is asks here.
 */
export function landingNamesCompany(name: string, text: string) {
  // Keep a non-space marker so pageNamesCompany still strips the whole email or URL.
  const prose = text.replace(
    /(?<![\p{L}\p{N}-])(?:[\p{L}\p{N}-]+\.)+(?:xn--[\w-]+|\p{L}{2,})(?::\d+)?(?:[/?#]\S*)?/giu,
    '.',
  );
  return pageNamesCompany(name, prose);
}
