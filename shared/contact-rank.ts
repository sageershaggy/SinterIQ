import { classifyRole, type LeadContact } from './research';

export const contactLimit = 'Choose at most 3 people per company per sequence or one-off batch.';

export function seniority(person: Pick<LeadContact, 'role' | 'buying_role'> & { title?: string }) {
  const title = [person.title, person.role, person.buying_role].filter(Boolean).join(' ');
  const tiers = [
    /\b(?:owner|(?:co[- ]?)?founder|chief(?:\s+[\w-]+){0,4}\s+officer|c(?:[a-z]|hr|is|it|do|co|to|xo)o|c[- ](?:level|suite))\b/i,
    /\b(?:[es]?vp|vice[- ]president|director|head)\b/i,
    /\bmanager\b/i,
  ];
  for (const [rank, pattern] of tiers.entries()) {
    const match = title.match(pattern);
    if (match)
      return {
        rank,
        reason: [match[0], person.buying_role === 'Decision maker' ? person.buying_role : '']
          .filter(Boolean)
          .join(' · '),
      };
  }
  return { rank: 3, reason: person.buying_role || person.role || 'Other' };
}

/** A shared mailbox such as info@, which no single person owns. */
export const generalMailbox = (email: string) =>
  neverForSales(email) ||
  // A country may follow the word, but only after a separator for the short ones: hiba@ is a person.
  /^(?:(?:info|contact|sales|office)[a-z]{2,3}|(?:info|contact|contactus|kontakt|hello|hi|enquir(?:y|ies)|inquir(?:y|ies)|sales|verkauf|office|admin|mail|email|team|support|service|customerservice|customercare|reception|general|marketing|business)(?:[._-][a-z]{2,3})?)\d*@/i.test(
    email.trim(),
  );
/** Mailboxes that must not receive a sales email unless a person decides so. */
export const neverForSales = (email: string) =>
  /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|unsubscribe|abuse|webmaster|privacy|gdpr|dpo|dataprotection|legal|compliance|hr|jobs?|careers?|cv|recruit\w*|hiring|talent|press|media|invoices?|accounts?|accounting|billing|finance|payments?|complaints?|security)(?:[._-][a-z]{2,3})?@/i.test(
    email.trim(),
  );

/** A buying role someone set decides. Otherwise the title does: director level and up. */
export function isDecisionMaker(person: {
  role: string;
  buying_role?: string | null;
  role_category?: string;
}) {
  if (person.buying_role && person.buying_role !== 'Other')
    return person.buying_role === 'Decision maker';
  return (
    seniority({ role: person.role, buying_role: null }).rank <= 1 ||
    (person.role_category || classifyRole(person.role)) === 'management'
  );
}

/**
 * How good an address is for a first contact, best first: 1 a decision-maker's confirmed address,
 * 2 the company's general mailbox, 3 another person's confirmed address, 4 a decision-maker's
 * unconfirmed address, 5 anyone else, who is never chosen automatically. Confirmed means the
 * company's website shows it or a person typed it, not that a list held it.
 */
export type OutreachRank = 1 | 2 | 3 | 4 | 5;
export function outreachRank(address: {
  general: boolean;
  excluded: boolean;
  named: boolean;
  confirmed: boolean;
  decisionMaker: boolean;
}): OutreachRank {
  if (address.excluded) return 5;
  if (address.general) return 2;
  const decides = address.named && address.decisionMaker;
  if (address.confirmed) return decides ? 1 : 3;
  return decides ? 4 : 5;
}

/**
 * Who a new email goes to unless someone unticks them: the `first` address, then the most senior.
 * Nobody when `first` is not a saved contact, because choosing others would drop that person.
 * Contacts the server did not rate as a default are left for a person to tick.
 */
export function defaultRecipients(contacts: LeadContact[], first = '') {
  const key = (email: string) => email.trim().toLowerCase();
  if (first.trim() && !contacts.some((c) => key(c.email) === key(first))) return [];
  const ranked = rankedContacts(contacts);
  const seen = new Set<string>();
  return [...ranked]
    .sort((a, b) => Number(key(b.email) === key(first)) - Number(key(a.email) === key(first)))
    .filter((c) => {
      const email = key(c.email);
      if (c.outreach && !c.outreach.default && email !== key(first)) return false;
      return !seen.has(email) && Boolean(seen.add(email));
    })
    .slice(0, 3);
}

export function rankedContacts(contacts: LeadContact[]) {
  return contacts
    .filter((c) => !c.locked && c.email.trim())
    .sort(
      (a, b) =>
        seniority(a).rank - seniority(b).rank ||
        Number(b.buying_role === 'Decision maker') - Number(a.buying_role === 'Decision maker') ||
        a.name.localeCompare(b.name) ||
        a.id - b.id,
    );
}
