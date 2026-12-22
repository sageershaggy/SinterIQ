import { parse } from 'csv-parse/sync';
import { audit, now, type DB } from './database';
import { assertAddress } from './email';
import { HttpError } from './validation';

export function importSuppressions(db: DB, bytes: Buffer, actor: string) {
  let rows: string[][];
  try {
    const input = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (input.includes('\0')) throw new Error();
    rows = parse(input, {
      bom: true,
      trim: true,
      skip_empty_lines: true,
      relax_column_count: true,
      to: 50002,
      max_record_size: 65536,
    }) as string[][];
  } catch {
    throw new HttpError(400, 'Choose a UTF-8 text file or CSV with an email column.');
  }
  const columns = rows[0]?.map((name) => name.trim().toLowerCase()) ?? [];
  const index = columns.indexOf('email');
  if ((index < 0 && columns.length > 1) || columns.lastIndexOf('email') !== index)
    throw new HttpError(400, 'Include exactly one email column in the CSV.');
  if (index >= 0) rows.shift();
  if (rows.length > 50000) throw new HttpError(400, 'Import at most 50,000 addresses at once.');
  const valid = new Set<string>();
  let invalid = 0;
  for (const row of rows) {
    if (row.length !== columns.length) {
      invalid++;
      continue;
    }
    try {
      valid.add(assertAddress(row[Math.max(index, 0)], 'Email').toLowerCase());
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      invalid++;
    }
  }
  if (valid.size === 0) throw new HttpError(400, 'The file contains no valid email addresses.');
  const stamp = now();
  const reason = 'Imported by ' + actor + ' on ' + stamp.slice(0, 10);
  return db.transaction(() => {
    // Apply the same recipient, custom-To and other-company-contact rules as
    // suppressRecipient, using one indexed batch rather than 50,000 table scans.
    db.exec('CREATE TEMP TABLE import_optouts(recipient TEXT PRIMARY KEY)');
    const add = db.prepare('INSERT INTO import_optouts VALUES(?)');
    for (const email of valid) add.run(email);
    const added = db
      .prepare(
        "INSERT OR IGNORE INTO email_suppressions(recipient,reason,created_at,source) SELECT recipient,?,?,'import' FROM import_optouts",
      )
      .run(reason, stamp).changes;
    db.prepare(
      "UPDATE funnel_enrollments SET status='UNSUBSCRIBED',reason=?,updated_at=? " +
        "WHERE status IN ('QUEUED','SENDING','BLOCKED') AND (recipient IN (SELECT recipient FROM import_optouts) OR " +
        '(contact_id IS NULL AND lead_id IN (SELECT d.lead_id FROM email_deliveries d JOIN import_optouts i ON i.recipient=d.recipient ' +
        "WHERE d.status IN ('SENDING','SENT','UNKNOWN') AND d.contact_id IS NULL AND NOT EXISTS " +
        "(SELECT 1 FROM funnel_enrollments c WHERE c.contact_id IS NOT NULL AND d.delivery_key LIKE 'funnel:' || c.id || ':%'))))",
    ).run(reason, stamp);
    db.prepare(
      "UPDATE funnel_enrollments SET status='STOPPED',stop_cause='OPTED_OUT'," +
        "reason='Someone at this company opted out, so the follow-ups stopped.',updated_at=? " +
        "WHERE status IN ('QUEUED','SENDING','BLOCKED') AND EXISTS " +
        '(SELECT 1 FROM funnels f WHERE f.project_id=funnel_enrollments.project_id ' +
        'AND f.id=funnel_enrollments.funnel_id AND f.stop_on_reply=1) AND lead_id IN ' +
        "(SELECT d.lead_id FROM email_deliveries d JOIN import_optouts i ON i.recipient=d.recipient WHERE d.status IN ('SENDING','SENT','UNKNOWN'))",
    ).run(stamp);
    db.exec(
      "UPDATE leads SET outreach_status='UNSUBSCRIBED' WHERE lower(trim(contact_email)) IN (SELECT recipient FROM import_optouts); DROP TABLE temp.import_optouts",
    );
    const result = { added, already: rows.length - invalid - added, invalid };
    audit(db, null, actor, 'workspace.suppressions_imported', JSON.stringify(result));
    return result;
  })();
}
