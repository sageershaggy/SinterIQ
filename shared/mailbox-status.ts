import type { EmailSettings } from './types';

/**
 * What a project's sending mailbox still lacks, in the words the settings form uses. It mirrors
 * the server's own test (getEmailConfig().configured: host, sender address and a saved password),
 * so "Not configured" can always say why instead of leaving the user to guess which box is empty.
 */
export function sendingGaps(
  settings: Pick<EmailSettings, 'host' | 'from_email' | 'has_password'>,
): string[] {
  const gaps: string[] = [];
  if (!settings.host) gaps.push('SMTP host missing');
  if (!settings.from_email) gaps.push('Sender address missing');
  if (!settings.has_password) gaps.push('Password missing');
  return gaps;
}

export const missingPostalAddressWarning =
  "Add the company's postal address to the signature. Every outreach email should carry it.";

/**
 * Simple check that a mailbox signature includes a postal address: a line with a digit and at
 * least two words, or a P.O. Box / PO Box reference.
 */
export function hasPostalAddress(signature: string): boolean {
  for (const rawLine of signature.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/\bp\.?\s*o\.?\s*box\b/i.test(line)) return true;
    if (/\d/.test(line) && (line.match(/\p{L}+/gu)?.length ?? 0) >= 2) return true;
  }
  return false;
}
