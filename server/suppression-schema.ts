import type { DB } from './database';

/**
 * Extends `email_suppressions` with provenance (`source`) and the originating incoming message ID
 * (`incoming_message_id`) so automatic reply blocks can be distinguished from person, bounce,
 * import and public unsubscribe link blocks, and undone only when created by `auto_reply`.
 *
 * Uses `ON DELETE SET NULL` on `incoming_message_id` so workspace-wide suppressions survive
 * project deletion cleanly with no dangling foreign-key reference.
 */
export function installSuppressionSchema(db: DB) {
  const cols = db
    .prepare("SELECT name FROM pragma_table_info('email_suppressions')")
    .all() as Array<{ name: string }>;

  if (!cols.some((c) => c.name === 'source')) {
    db.exec(
      "ALTER TABLE email_suppressions ADD COLUMN source TEXT NOT NULL DEFAULT 'person' CHECK(source IN ('auto_reply','person','bounce','import','link'))",
    );
    // Classify pre-existing rows conservatively so none are mistaken for auto_reply.
    db.exec(`
      UPDATE email_suppressions
      SET source = CASE
        WHEN reason LIKE 'Email bounced%' THEN 'bounce'
        WHEN reason LIKE 'Imported by %' THEN 'import'
        WHEN reason = 'Recipient requested unsubscribe.' THEN 'link'
        ELSE 'person'
      END
    `);
  }

  if (!cols.some((c) => c.name === 'incoming_message_id')) {
    db.exec(
      'ALTER TABLE email_suppressions ADD COLUMN incoming_message_id INTEGER REFERENCES incoming_messages(id) ON DELETE SET NULL',
    );
  }
}
