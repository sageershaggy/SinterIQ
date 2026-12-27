import { getDnaLimits, reconcileDnaNotes } from './dna-sources';
import { now, type DB } from './database';

export const BUILT_IN_DNA_QUESTIONS = [
  {
    key: 'who',
    question: 'Who are they?',
    guidance: 'What they do, for whom, where, how big.',
    position: 1,
  },
  {
    key: 'how_sell',
    question: 'How do they sell?',
    guidance: 'How customers find them and buy: channels, booking, forms, sales team.',
    position: 2,
  },
  {
    key: 'weak',
    question: 'What is weak?',
    guidance: 'Gaps a buyer would notice: slow replies, no online booking, thin pages.',
    position: 3,
  },
  {
    key: 'changed',
    question: 'What changed recently?',
    guidance: 'New services, locations, hires, news, compared with the last run.',
    position: 4,
  },
  {
    key: 'offer',
    question: 'What should we offer?',
    guidance: 'Which of our services fits, and why, in one or two sentences.',
    position: 5,
  },
  {
    key: 'tone',
    question: 'How do they sound?',
    guidance:
      'The tone of their website: formal or friendly, plain or technical, warm or direct. One or two sentences, with a sentence of theirs that shows it.',
    position: 6,
  },
] as const;

export function installDnaSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS website_moves (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      previous TEXT NOT NULL, website TEXT NOT NULL, source_url TEXT NOT NULL,
      evidence TEXT NOT NULL, kept INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(project_id, lead_id, previous, website)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS website_move_pending ON website_moves(project_id,lead_id) WHERE kept=0;
    CREATE TABLE IF NOT EXISTS dna_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      page_kind TEXT NOT NULL DEFAULT '',
      html_gz BLOB,
      text TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      http_status INTEGER,
      fetched_at TEXT NOT NULL,
      captured_by_id INTEGER,
      superseded_at TEXT
    );
    CREATE INDEX IF NOT EXISTS dna_sources_lead
      ON dna_sources(project_id, lead_id, superseded_at);
    -- The extension asks for these across a whole project. Reading every stored page froze IMT.
    CREATE INDEX IF NOT EXISTS dna_sources_captures
      ON dna_sources(project_id, lead_id, url) WHERE kind='capture' AND superseded_at IS NULL;

    CREATE TABLE IF NOT EXISTS dna_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER REFERENCES projects(id),
      key TEXT NOT NULL,
      question TEXT NOT NULL,
      guidance TEXT NOT NULL DEFAULT '',
      built_in INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dna_questions_project
      ON dna_questions(project_id, position);

    CREATE TABLE IF NOT EXISTS dna_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      source_ids_json TEXT NOT NULL,
      questions_json TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER,
      output_tokens INTEGER,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dna_runs_lead
      ON dna_runs(project_id, lead_id, id DESC);

    CREATE TABLE IF NOT EXISTS dna_answers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES dna_runs(id) ON DELETE CASCADE,
      question_id INTEGER NOT NULL,
      question_key TEXT NOT NULL,
      answer TEXT NOT NULL,
      found INTEGER NOT NULL,
      evidence_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dna_answers_run
      ON dna_answers(run_id);

    -- Erase all cached versions in the same transaction as the originating edit.
    CREATE TRIGGER IF NOT EXISTS dna_comment_deleted AFTER DELETE ON lead_comments BEGIN
      DELETE FROM dna_sources WHERE project_id=OLD.project_id AND lead_id=OLD.lead_id
        AND kind='note' AND url='internal:comment:' || OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS dna_comment_changed AFTER UPDATE OF body ON lead_comments
    WHEN OLD.body IS NOT NEW.body BEGIN
      DELETE FROM dna_sources WHERE project_id=OLD.project_id AND lead_id=OLD.lead_id
        AND kind='note' AND url='internal:comment:' || OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS dna_notes_changed AFTER UPDATE OF notes ON leads
    WHEN OLD.notes IS NOT NEW.notes BEGIN
      DELETE FROM dna_sources WHERE project_id=OLD.project_id AND lead_id=OLD.id
        AND kind='note' AND url='internal:lead-notes';
    END;
    CREATE TRIGGER IF NOT EXISTS dna_note_removed AFTER DELETE ON dna_sources
    WHEN OLD.kind='note' AND (OLD.url='internal:lead-notes' OR OLD.url GLOB 'internal:comment:*') BEGIN
      UPDATE dna_answers SET answer='', found=0, evidence_json='[]'
      WHERE run_id IN (SELECT id FROM dna_runs WHERE project_id=OLD.project_id AND lead_id=OLD.lead_id)
        AND EXISTS (SELECT 1 FROM json_each(evidence_json) WHERE json_extract(value,'$.source_id')=OLD.id);
    END;
  `);

  if (!db.prepare("SELECT 1 FROM pragma_table_info('dna_runs') WHERE name='website_issue'").get())
    db.exec("ALTER TABLE dna_runs ADD COLUMN website_issue TEXT NOT NULL DEFAULT ''");
  if (!db.prepare("SELECT 1 FROM pragma_table_info('dna_sources') WHERE name='accepted_for_host'").get())
    db.exec("ALTER TABLE dna_sources ADD COLUMN accepted_for_host TEXT NOT NULL DEFAULT ''");
  for (const column of ['content_type', 'proof_text']) {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('dna_sources') WHERE name=?").get(column))
      db.exec('ALTER TABLE dna_sources ADD COLUMN ' + column + ' TEXT');
  }
  // An edit ends redirect approval even if the old address is later restored.
  db.exec(`CREATE TRIGGER IF NOT EXISTS dna_website_changed AFTER UPDATE OF website ON leads
    WHEN NEW.website IS NOT OLD.website BEGIN
      UPDATE dna_sources SET accepted_for_host=''
      WHERE project_id=OLD.project_id AND lead_id=OLD.id
        AND kind='website' AND accepted_for_host<>'';
    END;`);

  db.transaction(() => {
    if (
      !db
        .prepare("INSERT OR IGNORE INTO meta(key,value) VALUES ('dna_note_reconciliation_v1',?)")
        .run(now()).changes
    )
      return;
    const leads = db
      .prepare(
        `SELECT DISTINCT project_id,lead_id FROM dna_sources
      WHERE kind='note' AND (url='internal:lead-notes' OR url GLOB 'internal:comment:*')`,
      )
      .all() as { project_id: number; lead_id: number }[];
    for (const row of leads) reconcileDnaNotes(db, row.project_id, row.lead_id);
  })();

  // Existing checks may predate the first import of their website evidence.
  // Preserve run history, scores and human stages. No provider calls on upgrade.
  if (!db.prepare("SELECT 1 FROM meta WHERE key='dna_qualification_freshness_v1'").get()) {
    db.transaction(() => {
      const marker = db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('dna_qualification_freshness_v1', ?)").run(now());
      if (!marker.changes) return;
      db.prepare(`UPDATE leads SET qualified_revision=NULL, reviewed=0
        WHERE latest_run_id IS NOT NULL AND qualified_revision=revision AND EXISTS (
          SELECT 1 FROM qualification_runs q JOIN dna_sources s
            ON s.project_id=q.project_id AND s.lead_id=q.lead_id
          WHERE q.project_id=leads.project_id AND q.lead_id=leads.id AND q.id=leads.latest_run_id
            AND s.kind IN ('website','capture') AND s.superseded_at IS NULL
            AND s.fetched_at>q.created_at
        )`).run();
    })();
  }

  if (!db.prepare("SELECT 1 FROM meta WHERE key='dna_questions_seeded_v1'").get()) {
    db.transaction(() => {
      if (db.prepare("SELECT 1 FROM meta WHERE key='dna_questions_seeded_v1'").get()) return;
      const stamp = now();
      const insert = db.prepare(
        `INSERT INTO dna_questions
          (project_id, key, question, guidance, built_in, position, active, created_by, created_at, updated_at)
         VALUES (NULL, ?, ?, ?, 1, ?, 1, 'System', ?, ?)`,
      );
      for (const q of BUILT_IN_DNA_QUESTIONS) {
        const exists = db
          .prepare('SELECT 1 FROM dna_questions WHERE project_id IS NULL AND key=? AND built_in=1')
          .get(q.key);
        if (!exists) insert.run(q.key, q.question, q.guidance, q.position, stamp, stamp);
      }
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('dna_questions_seeded_v1', ?)").run(
        stamp,
      );
    })();
  }

  // Added after the first five. It goes last, and stays off where a project is already at its limit.
  db.transaction(() => {
    if (
      !db.prepare("INSERT OR IGNORE INTO meta(key,value) VALUES ('dna_question_tone_seeded_v1',?)").run(now()).changes ||
      db.prepare("SELECT 1 FROM dna_questions WHERE project_id IS NULL AND key='tone' AND built_in=1").get()
    )
      return;
    const tone = BUILT_IN_DNA_QUESTIONS.find((q) => q.key === 'tone')!;
    const busiest = db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM dna_questions WHERE project_id IS NULL AND active=1) + COALESCE(MAX(c),0) FROM
          (SELECT COUNT(*) c FROM dna_questions WHERE project_id IS NOT NULL AND active=1 GROUP BY project_id)`,
      )
      .pluck()
      .get() as number;
    db.prepare(
      `INSERT INTO dna_questions
        (project_id, key, question, guidance, built_in, position, active, created_by, created_at, updated_at)
       SELECT NULL, ?, ?, ?, 1, COALESCE(MAX(position),0)+1, ?, 'System', ?, ? FROM dna_questions`,
    ).run(tone.key, tone.question, tone.guidance, busiest < getDnaLimits(db).maxActiveQuestions ? 1 : 0, now(), now());
  })();
}
