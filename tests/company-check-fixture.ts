import { websiteKey, type DB } from '../server/database';
import { recordCompanyCheck } from '../server/record-company-check';
import { publicUrl } from '../shared/public-url';

// Give a disposable fixture the same proof a person can provide on the company page.
// Preserve a seeded score when supplying identity fields omitted from older fixtures.
export function checkedCompany(db: DB, p: number, id: number, email?: string | string[]) {
  const lead = db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(p, id) as {
    name: string;
    website: string;
    website_key: string;
    country: string;
    contact_email: string;
    qualified_revision: number | null;
    reviewed: number;
  };
  const url = publicUrl(lead.website) ? lead.website : 'https://workshop-' + id + '.example';
  const country = lead.country || 'Germany';
  if (url !== lead.website || country !== lead.country || lead.website_key !== websiteKey(url)) {
    db.prepare(
      'UPDATE leads SET website=?,website_key=?,country=? WHERE project_id=? AND id=?',
    ).run(url, websiteKey(url), country, p, id);
    db.prepare('UPDATE leads SET qualified_revision=?,reviewed=? WHERE project_id=? AND id=?').run(
      lead.qualified_revision,
      lead.reviewed,
      p,
      id,
    );
  }
  // An explicit list must already have proof, including addresses seen only on the website.
  let recipients: string[];
  if (Array.isArray(email)) {
    recipients = email;
  } else {
    const address = email ?? lead.contact_email;
    db.prepare(`INSERT OR IGNORE INTO address_confirmations(project_id,lead_id,email,confirmed_at,confirmed_by,note)
      VALUES (?,?,?,max(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')),1,'Confirmed by phone')`).run(
      p,
      id,
      address?.trim().toLowerCase() || 'desk' + id + '@workshop.example',
      new Date().toISOString(),
    );
    recipients = db
      .prepare('SELECT email FROM address_confirmations WHERE project_id=? AND lead_id=?')
      .pluck()
      .all(p, id) as string[];
  }
  const run = db
    .prepare('SELECT id FROM dna_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
    .pluck()
    .get(p, id) as number | undefined;
  return recordCompanyCheck(db, {
    project_id: p,
    lead_id: id,
    method: 'person',
    result: 'checked',
    checked_by: 1,
    dna_run_id: run ?? null,
    dna_confirmed: true,
    recipients,
    evidence: [
      { field: 'website', url, quote: 'Welcome to ' + lead.name },
      { field: 'country', url, quote: 'Our head office is in ' + country + '.' },
    ],
  });
}

export function mailScore(db: DB, p: number, id: number) {
  db.prepare(
    'UPDATE projects SET active_version=1,trained_revision=revision WHERE id=? AND active_version IS NULL',
  ).run(p);
  db.prepare(
    `UPDATE leads SET latest_run_id=id,training_version=(SELECT active_version FROM projects WHERE id=?),
    qualified_revision=revision WHERE project_id=? AND id=? AND latest_run_id IS NULL`,
  ).run(p, p, id);
}
