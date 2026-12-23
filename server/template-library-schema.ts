import type { DB } from './database';

const hasColumn = (db: DB, table: string, column: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).some(
    (c) => c.name === column,
  );

/**
 * Installs W3-A template library columns, revision history (`email_template_revisions`),
 * snippets (`email_snippets`), and outbound message template revision pointers.
 * Additive and idempotent.
 */
export function installTemplateLibrarySchema(db: DB) {
  const legacy = !hasColumn(db, 'project_email_templates', 'status');
  for (const [column, definition] of [
    ['brand_id', 'INTEGER REFERENCES brands(id)'],
    ['purpose', "TEXT NOT NULL DEFAULT 'first_email'"],
    ['service', "TEXT NOT NULL DEFAULT ''"],
    ['owner_id', 'INTEGER REFERENCES accounts(id)'],
    ['status', "TEXT NOT NULL DEFAULT 'DRAFT'"],
    ['revision', 'INTEGER NOT NULL DEFAULT 1'],
    ['availability', "TEXT NOT NULL DEFAULT 'project'"],
    ['updated_at', "TEXT NOT NULL DEFAULT ''"],
    ['approved_by', "TEXT NOT NULL DEFAULT ''"],
    ['approved_at', 'TEXT'],
    ['retired_by', "TEXT NOT NULL DEFAULT ''"],
    ['retired_at', 'TEXT'],
  ] as const) {
    if (!hasColumn(db, 'project_email_templates', column)) {
      db.exec(`ALTER TABLE project_email_templates ADD COLUMN ${column} ${definition}`);
    }
  }

  if (legacy) db.exec("UPDATE project_email_templates SET status='APPROVED'");
  // Backfill purpose and updated_at on legacy template rows.
  db.exec(`
    UPDATE project_email_templates
    SET purpose = CASE
      WHEN category = 'follow_up' THEN 'follow_up'
      WHEN category = 'meeting' THEN 'meeting'
      WHEN category = 'transactional' THEN 'reply'
      ELSE 'first_email'
    END
    WHERE updated_at = '';
    UPDATE project_email_templates
    SET updated_at = created_at
    WHERE updated_at = '';
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS email_template_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      template_id INTEGER NOT NULL REFERENCES project_email_templates(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      name TEXT NOT NULL,
      brand_id INTEGER REFERENCES brands(id),
      purpose TEXT NOT NULL,
      service TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL,
      preview_text TEXT NOT NULL DEFAULT '',
      html TEXT NOT NULL DEFAULT '',
      blocks_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL,
      availability TEXT NOT NULL DEFAULT 'project',
      saved_by_id INTEGER REFERENCES accounts(id),
      saved_by TEXT NOT NULL,
      saved_at TEXT NOT NULL,
      UNIQUE(template_id, revision)
    );
    UPDATE email_template_revisions SET availability=status,status='APPROVED'
      WHERE availability='APPROVED' AND status IN ('me','project');
    CREATE INDEX IF NOT EXISTS email_template_revisions_project
      ON email_template_revisions(project_id, template_id, revision DESC);

    CREATE TABLE IF NOT EXISTS email_snippets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      shortcut TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      owner_id INTEGER NOT NULL REFERENCES accounts(id),
      availability TEXT NOT NULL DEFAULT 'project' CHECK(availability IN ('me','project')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS email_snippets_project
      ON email_snippets(project_id, id DESC);
  `);

  // The instruction AI follows each time the template is opened for a company.
  for (const table of ['project_email_templates', 'email_template_revisions'])
    if (!hasColumn(db, table, 'ai_prompt'))
      db.exec(`ALTER TABLE ${table} ADD COLUMN ai_prompt TEXT NOT NULL DEFAULT ''`);

  // Backfill revision 1 for any existing project_email_templates row lacking a revision snapshot.
  db.exec(`
    INSERT OR IGNORE INTO email_template_revisions
      (project_id, template_id, revision, name, brand_id, purpose, service, subject, preview_text,
       html, blocks_json, status, availability, saved_by_id, saved_by, saved_at)
    SELECT t.project_id, t.id, t.revision, t.name, t.brand_id, t.purpose, t.service, t.subject,
           t.preview_text, t.html, t.blocks_json, t.status, t.availability, t.owner_id,
           t.created_by, COALESCE(NULLIF(t.updated_at, ''), t.created_at)
    FROM project_email_templates t
    WHERE NOT EXISTS (
      SELECT 1 FROM email_template_revisions r
      WHERE r.template_id = t.id AND r.revision = t.revision
    );
  `);

  for (const [column, definition] of [
    ['template_id', 'INTEGER'],
    ['template_revision', 'INTEGER'],
  ] as const) {
    if (!hasColumn(db, 'email_messages', column)) {
      db.exec(`ALTER TABLE email_messages ADD COLUMN ${column} ${definition}`);
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS email_messages_template_rev
      ON email_messages(project_id, template_id, template_revision)
      WHERE template_id IS NOT NULL;
  `);
}
