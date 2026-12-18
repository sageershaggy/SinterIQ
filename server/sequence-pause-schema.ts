import type { DB } from './database';

const hasColumn = (db: DB, table: string, column: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).some(
    (c) => c.name === column,
  );

/**
 * Installs W3-A per-company sequence pause columns on `funnel_enrollments` and
 * `sequence_step_tasks` for idempotent general-task creation from sequence branches.
 * Additive and idempotent.
 */
export function installSequencePauseSchema(db: DB) {
  for (const [column, definition] of [
    ['paused_at', 'TEXT'],
    ['paused_until', 'INTEGER'],
    ['paused_by', "TEXT NOT NULL DEFAULT ''"],
    ['pause_reason', "TEXT NOT NULL DEFAULT ''"],
  ] as const) {
    if (!hasColumn(db, 'funnel_enrollments', column)) {
      db.exec(`ALTER TABLE funnel_enrollments ADD COLUMN ${column} ${definition}`);
    }
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS funnel_enrollments_paused
      ON funnel_enrollments(project_id, status, paused_at, paused_until)
      WHERE paused_at IS NOT NULL;

    -- Hand-off, opt-out, bounce and other stop paths all leave the queue.
    -- Keep their audit events, but retire the operational pause together with the status.
    CREATE TRIGGER IF NOT EXISTS enrollment_end_pause AFTER UPDATE OF status ON funnel_enrollments
    WHEN NEW.status <> 'QUEUED' AND NEW.paused_at IS NOT NULL BEGIN
      UPDATE funnel_enrollments SET paused_at=NULL, paused_until=NULL, paused_by='', pause_reason=''
      WHERE project_id=NEW.project_id AND id=NEW.id;
    END;
    UPDATE funnel_enrollments SET paused_at=NULL, paused_until=NULL, paused_by='', pause_reason=''
      WHERE status <> 'QUEUED' AND paused_at IS NOT NULL;

    CREATE TABLE IF NOT EXISTS sequence_step_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      enrollment_id INTEGER NOT NULL,
      funnel_id INTEGER NOT NULL REFERENCES funnels(id) ON DELETE CASCADE,
      step INTEGER NOT NULL,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      UNIQUE(enrollment_id, step)
    );
    CREATE INDEX IF NOT EXISTS sequence_step_tasks_project
      ON sequence_step_tasks(project_id, funnel_id);
  `);
}
