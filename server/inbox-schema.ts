import type { DB } from './database';

export const INCOMING_HANDLED_META_KEY = 'incoming_handled_v1';

/**
 * Additive inbox triage columns on `incoming_messages` (no foreign keys).
 * - `handled_at`: NULL while waiting for an answer; ISO timestamp once answered or handled.
 * - `reply_category_by`: account ID of the person who set `reply_category`, so AI classify
 *   never overwrites a person's classification.
 */
export function installInboxSchema(db: DB) {
  for (const [column, definition] of [
    ['handled_at', 'TEXT'],
    ['reply_category_by', 'INTEGER'],
  ] as const) {
    if (
      !(
        db.prepare('SELECT * FROM pragma_table_info(?)').all('incoming_messages') as Array<{
          name: string;
        }>
      ).some((info) => info.name === column)
    ) {
      db.exec('ALTER TABLE incoming_messages ADD COLUMN ' + column + ' ' + definition);
    }
  }
  // Installed after enrollment table rebuilds on both upgrades and fresh databases.
  db.exec(`
    CREATE INDEX IF NOT EXISTS enrollments_reply
      ON funnel_enrollments(project_id, lead_id, recipient, created_at);
  `);
  db.exec(
    'CREATE INDEX IF NOT EXISTS incoming_waiting ON incoming_messages(project_id, lead_id, handled_at);',
  );
}

/**
 * One-time backfill guarded by `meta.incoming_handled_v1` so historical mail older than 7 days
 * or already followed by a SENT email to the same sender does not appear as waiting on day one.
 */
export function backfillIncomingHandled(db: DB, nowMs = Date.now()): number {
  if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(INCOMING_HANDLED_META_KEY)) return 0;
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(INCOMING_HANDLED_META_KEY)) return 0;
    const cutoff = new Date(nowMs - 7 * 86_400_000).toISOString();
    const res = db
      .prepare(
        `UPDATE incoming_messages SET handled_at=received_at
         WHERE handled_at IS NULL AND (
           received_at < ?
           OR EXISTS (
             SELECT 1 FROM email_messages m
             WHERE m.project_id=incoming_messages.project_id
               AND m.lead_id=incoming_messages.lead_id
               AND m.status='SENT'
               AND lower(trim(m.to_email))=lower(trim(incoming_messages.from_email))
               AND m.created_at>incoming_messages.received_at
           )
         )`,
      )
      .run(cutoff);
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(
      INCOMING_HANDLED_META_KEY,
      new Date(nowMs).toISOString(),
    );
    return res.changes;
  })();
}
