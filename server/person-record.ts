import type { Lead } from '../shared/types';
import type { DB } from './database';

/** Words that make a name a business, not a person. */
const businessWords =
  /\b(gmbh|mbh|ltd|llc|l\.l\.c|inc|corp|co|company|group|holdings?|systems?|solutions?|technolog(y|ies)|tech|industr(y|ies|ial)|engineering|consult(ing|ants?)|services?|partners|labs?|studios?|media|digital|global|international|ventures?|capital|bank|hotels?|schools?|universit(y|ies)|college|hospital|clinic|foundation|association|trading|pumps?|works|manufactur\w*|enterprises?|agency|store|shop|restaurant|cent(er|re)|software|logistics|energy|motors?|electric\w*|chemicals?|foods?|pharma\w*|construction|est|sa|ag|bv|plc|pvt|pte|wll|fz\w*|contracting|projects?|products?|machinery|equipment|steel|plastics?|textiles?|furniture|design|marketing|insurance|realty|properties|investments?|automation|electronics|metals?|water|oil|gas|power|marine|aviation|transport|travel|events?|security|health|care|dental|medical|labs?)\b/i;
/**
 * Does the record name a person rather than a company? A sparse import is often a contact list:
 * "Hannah Weber, Germany". Then the useful search is for the person's employer, not for a
 * website called "Hannah Weber". Deliberately conservative: two to four capitalised words, no
 * business word, no digits or symbols, and no website or industry — or the contact's own name
 * entered as the company.
 */
export function looksLikePerson(
  lead: Pick<Lead, 'name' | 'website' | 'industry' | 'contact_name'>,
) {
  const name = lead.name.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!name || lead.website) return false;
  if (lead.contact_name && nameKey(lead.contact_name) === nameKey(name)) return true;
  if (lead.industry || /[0-9@&/()+,]/.test(name) || businessWords.test(name)) return false;
  const words = name.split(' ');
  return (
    words.length >= 2 &&
    words.length <= 4 &&
    // Capitalised words (O'Brien, McDonald, Jean-Luc, J.), and not an all-capitals acronym list.
    words.every((word) => /^\p{Lu}[\p{L}'’.-]*$/u.test(word) && word.length <= 20) &&
    /\p{Ll}/u.test(name)
  );
}
export function nameKey(value: string) {
  return value
    .normalize('NFKD')
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export function contactNames(db: DB, lead: Lead) {
  // Research can fill the employer website and defeat looksLikePerson on later reads.
  // The first rename after a person pass records the name that pass saw.
  return [
    lead.contact_name,
    ...(db
      .prepare(
        `SELECT name FROM lead_contacts WHERE project_id=@project AND lead_id=@lead
         UNION SELECT value FROM lead_research_citations
           WHERE project_id=@project AND lead_id=@lead AND field='contact_name'
         UNION SELECT COALESCE((
           SELECT previous_value FROM lead_field_history
           WHERE project_id=@project AND lead_id=@lead AND field='name' AND changed_at>r.created_at
           ORDER BY id LIMIT 1
         ), @name) FROM lead_research_runs r
           WHERE r.project_id=@project AND r.lead_id=@lead AND json_extract(r.summary_json,'$.person_record')=1`,
      )
      .pluck()
      .all({ project: lead.project_id, lead: lead.id, name: lead.name }) as string[]),
  ];
}

export function namesPerson(lead: Lead, names: string[]) {
  const key = nameKey(lead.name);
  return (
    looksLikePerson(lead) || Boolean(key && names.some((name) => name && nameKey(name) === key))
  );
}
