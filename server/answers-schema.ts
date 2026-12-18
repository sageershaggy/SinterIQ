import type { DB } from './database';

export function installAnswersSchema(db: DB) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS approved_answers (
   id INTEGER PRIMARY KEY,
   project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
   brand_id INTEGER NOT NULL REFERENCES brands(id),
   owner_id INTEGER NOT NULL REFERENCES accounts(id),
   question TEXT NOT NULL, answer TEXT NOT NULL, tags TEXT NOT NULL,
   status TEXT NOT NULL CHECK(status IN ('Draft','Approved','Retired')),
   revision INTEGER NOT NULL DEFAULT 1
 );
 CREATE INDEX IF NOT EXISTS approved_answers_project ON approved_answers(project_id,status,brand_id);
 -- Display-only flags. Never serialize these in a rubric or qualification prompt.
 CREATE TABLE IF NOT EXISTS training_flags (
   project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
   rule_number INTEGER NOT NULL, rule_hash TEXT NOT NULL,
   PRIMARY KEY(project_id,rule_number)
 );
 `);
}
