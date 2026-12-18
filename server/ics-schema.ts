import type { DB } from './database';

/**
 * Adds a nullable `replaces_call_id` link on `sales_calls` so moved calls carry a durable chain
 * back to the original appointment (stable iCalendar UID and monotonic SEQUENCE), while a new call
 * booked after "No answer" starts a fresh appointment with `replaces_call_id = NULL`.
 */
export function installIcsSchema(db: DB) {
  const cols = db
    .prepare("SELECT name FROM pragma_table_info('sales_calls')")
    .all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'replaces_call_id')) {
    db.exec('ALTER TABLE sales_calls ADD COLUMN replaces_call_id INTEGER REFERENCES sales_calls(id)');
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS sales_calls_replaces ON sales_calls(replaces_call_id) WHERE replaces_call_id IS NOT NULL',
  );
}
