import type { DB } from './database';

/**
 * Additive intake columns on `leads`: records how each company came in (database upload, inquiry,
 * or later online campaign) and a short non-personal label (database name or inquiry way).
 */
export function installIntakeSchema(db: DB) {
  const columns = new Set(
    (
      db.prepare("SELECT name FROM pragma_table_info('leads')").all() as Array<{ name: string }>
    ).map((col) => col.name),
  );
  if (!columns.has('intake_channel'))
    db.exec("ALTER TABLE leads ADD COLUMN intake_channel TEXT NOT NULL DEFAULT ''");
  if (!columns.has('intake_detail'))
    db.exec("ALTER TABLE leads ADD COLUMN intake_detail TEXT NOT NULL DEFAULT ''");
}
