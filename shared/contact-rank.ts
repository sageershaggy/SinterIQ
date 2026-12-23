import type { LeadContact } from './research';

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

/**
 * Who a new email goes to unless someone unticks them: the `first` address, then the most senior.
 * Nobody when `first` is not a saved contact, because choosing others would drop that person.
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
