/**
 * Puts right contact names that a qualification wrote over another person's email, and saves the
 * company email a checked website already published. No AI, no network.
 *
 *   node repair-contacts.mjs <innovista.db> [--list <file>]       counts or lists, changes nothing
 *   node repair-contacts.mjs <innovista.db> --apply <undo.jsonl>  repairs, keeping an undo file
 *   node repair-contacts.mjs <innovista.db> --undo <undo.jsonl>
 *
 * Safe to run again, and while IMT is working: each small batch is its own transaction and a
 * company changed in the meantime is left alone. The undo file holds personal data.
 */
import Database from 'better-sqlite3';
import { appendFileSync, readFileSync } from 'node:fs';
import { companyContactFields } from '../shared/company-contact';
import {
  emailFitsName,
  generalMailbox,
  samePerson,
  saveNamedPerson,
  saveSiteCompanyEmail,
  siteCompanyEmail,
} from '../server/contact-owner';
import { audit, nameKey, type DB } from '../server/database';
import { currentOrigin } from '../server/field-history';
import type { Evidence, Lead } from '../shared/types';

type Row = Lead & { contacts_erased_at: string | null };
type Undo = {
  project_id: number;
  lead_id: number;
  name?: { from: [string, string]; to: [string, string]; email: string };
  added_contact?: string;
  company_email?: string;
};
export type Counts = {
  read: number;
  owner_restored: number;
  name_removed: number;
  people_listed: number;
  company_email: number;
};
const key = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLowerCase();

/** What the main contact should be called, or null when it is right or cannot be known. */
export function rightName(
  lead: Pick<Lead, 'contact_name' | 'contact_role' | 'contact_email'>,
  contacts: { name: string; role: string; email: string }[],
  namedByCheck: string,
): { name: string; role: string } | null {
  const current = lead.contact_name.trim();
  // Only a name the check itself wrote is in doubt. A person's or a list's name stays.
  if (!current || !lead.contact_email.trim() || key(namedByCheck) !== key(current)) return null;
  const owners = contacts.filter((c) => c.name.trim() && key(c.email) === key(lead.contact_email));
  if (owners.some((c) => samePerson(c.name, current))) return null;
  if (owners.length) return { name: owners[0].name, role: owners[0].role };
  // The owner was never saved. An address written like this person's name is taken as theirs.
  if (generalMailbox(lead.contact_email) || emailFitsName(lead.contact_email, current)) return null;
  return { name: '', role: '' };
}

export function repair(
  db: DB,
  options: { apply: boolean; record?: (undo: Undo[]) => void },
): Counts {
  const counts: Counts = {
    read: 0,
    owner_restored: 0,
    name_removed: 0,
    people_listed: 0,
    company_email: 0,
  };
  const batch = db.prepare(
    `SELECT * FROM leads WHERE id>? AND contacts_erased_at IS NULL AND latest_run_id IS NOT NULL
      ORDER BY id LIMIT 100`,
  );
  const run = db.prepare(
    `SELECT result_json,evidence_json FROM qualification_runs WHERE id=? AND lead_id=?`,
  );
  const people = db.prepare(
    'SELECT name,role,email FROM lead_contacts WHERE project_id=? AND lead_id=? ORDER BY id',
  );
  const rename = db.prepare(
    `UPDATE leads SET contact_name=?,contact_role=? WHERE project_id=? AND id=?
      AND contact_name=? AND contact_role=? AND contact_email=?`,
  );
  const repairedIn = new Map<number, number>();
  const savedEmail = db.prepare('SELECT company_email FROM leads WHERE id=?').pluck();
  let done: Undo[] = [];

  const one = (lead: Row) => {
    counts.read++;
    const saved = run.get(lead.latest_run_id, lead.id) as
      { result_json: string; evidence_json: string } | undefined;
    if (!saved) return;
    let result: {
      outreach?: { contact_name?: string; contact_role?: string; contact_source_ids?: string[] };
    };
    let evidence: Evidence[];
    try {
      result = JSON.parse(saved.result_json);
      evidence = JSON.parse(saved.evidence_json);
    } catch {
      return;
    }
    const undo: Undo = { project_id: lead.project_id, lead_id: lead.id };
    const named = result.outreach;
    const right = rightName(
      lead,
      people.all(lead.project_id, lead.id) as { name: string; role: string; email: string }[],
      named?.contact_name ?? '',
    );
    if (right) {
      const changed =
        !options.apply ||
        rename.run(
          right.name,
          right.role,
          lead.project_id,
          lead.id,
          lead.contact_name,
          lead.contact_role,
          lead.contact_email,
        ).changes > 0;
      if (changed) {
        counts[right.name ? 'owner_restored' : 'name_removed']++;
        undo.name = {
          from: [lead.contact_name, lead.contact_role],
          to: [right.name, right.role],
          email: lead.contact_email,
        };
        if (options.apply) {
          const url =
            evidence.find((e) => e.url && named?.contact_source_ids?.includes(e.id))?.url ?? '';
          if (
            saveNamedPerson(db, {
              projectId: lead.project_id,
              leadId: lead.id,
              name: lead.contact_name,
              role: lead.contact_role,
              url,
            })
          ) {
            counts.people_listed++;
            undo.added_contact = nameKey(lead.contact_name.trim().slice(0, 120));
          }
        }
      }
    }
    if (!lead.company_email?.trim()) {
      const found = siteCompanyEmail(evidence, lead);
      if (
        found &&
        (!options.apply || saveSiteCompanyEmail(db, lead.project_id, lead.id, evidence))
      ) {
        counts.company_email++;
        undo.company_email = options.apply ? (savedEmail.get(lead.id) as string) : found.value;
      }
    }
    if (undo.name || undo.company_email) {
      repairedIn.set(lead.project_id, (repairedIn.get(lead.project_id) ?? 0) + 1);
      done.push(undo);
    }
  };
  // Read under the same lock as the changes, so a company edited or erased meanwhile is seen as it is.
  const next = (after: number) => {
    done = [];
    const leads = batch.all(after) as Row[];
    leads.forEach(one);
    // Last, so a batch that fails leaves nothing to undo.
    if (done.length) options.record?.(done);
    return leads.at(-1)?.id;
  };
  const together = db.transaction(next);
  for (let last: number | undefined = 0; last !== undefined;)
    last = options.apply ? together.immediate(last) : next(last);
  if (options.apply)
    for (const [projectId, leads] of repairedIn)
      audit(db, projectId, 'IMT', 'leads.contacts_repaired', JSON.stringify({ leads }));
  return counts;
}

export function undoRepair(db: DB, entries: Undo[]) {
  let undone = 0;
  db.transaction(() => {
    for (const { project_id, lead_id, name, added_contact, company_email } of entries) {
      let changed = 0;
      if (name)
        changed += db
          .prepare(
            `UPDATE leads SET contact_name=?,contact_role=? WHERE project_id=? AND id=?
              AND contact_name=? AND contact_role=? AND contact_email=?`,
          )
          .run(...name.from, project_id, lead_id, ...name.to, name.email).changes;
      if (added_contact)
        db.prepare(
          `DELETE FROM lead_contacts WHERE project_id=? AND lead_id=? AND name_key=?
            AND created_by='IMT' AND email='' AND phone=''`,
        ).run(project_id, lead_id, added_contact);
      // An address a person has since saved themselves is theirs, even when it is the same one.
      if (
        company_email &&
        currentOrigin(db, project_id, lead_id, companyContactFields[0], company_email) === 'website'
      ) {
        const cleared = db
          .prepare(
            "UPDATE leads SET company_email='' WHERE project_id=? AND id=? AND company_email=?",
          )
          .run(project_id, lead_id, company_email).changes;
        if (cleared)
          db.prepare(
            `DELETE FROM lead_field_history WHERE id=(SELECT max(id) FROM lead_field_history
              WHERE project_id=? AND lead_id=? AND field='company_email' AND origin='website')`,
          ).run(project_id, lead_id);
        changed += cleared;
      }
      if (changed) undone++;
    }
  })();
  return undone;
}

if (/repair-contacts\.(?:ts|mjs)$/.test(process.argv[1] ?? '')) {
  const [file, mode, undoFile] = process.argv.slice(2);
  if (!file || (mode && (!['--list', '--apply', '--undo'].includes(mode) || !undoFile)))
    throw new Error('Usage: repair-contacts <innovista.db> [--list|--apply|--undo <file>]');
  const db = new Database(file, { fileMustExist: true, readonly: !mode || mode === '--list' });
  db.pragma('busy_timeout = 20000');
  if (mode && mode !== '--list') db.pragma('foreign_keys = ON');
  if (mode === '--undo')
    console.log({
      undone: undoRepair(
        db,
        readFileSync(undoFile, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      ),
    });
  else
    console.log(
      repair(db, {
        apply: mode === '--apply',
        // Written before its batch commits, so nothing is ever changed without a way back.
        record: mode
          ? (undo) =>
              appendFileSync(undoFile, undo.map((one) => JSON.stringify(one) + '\n').join(''), {
                mode: 0o600,
              })
          : undefined,
      }),
    );
  db.close();
}
