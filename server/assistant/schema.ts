import type { DB } from '../database';

export function installAssistantSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_members (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      added_by TEXT NOT NULL,
      added_at TEXT NOT NULL,
      PRIMARY KEY(project_id, account_id)
    );

    -- Tool controls are separate from chat membership. Managers have no membership row.
    CREATE TABLE IF NOT EXISTS assistant_blocked (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      PRIMARY KEY(project_id, account_id)
    );
    CREATE TABLE IF NOT EXISTS assistant_tool_settings (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      off INTEGER NOT NULL DEFAULT 0 CHECK(off IN (0,1)),
      daily_limit INTEGER NOT NULL DEFAULT 300 CHECK(daily_limit BETWEEN 50 AND 5000)
    );
    CREATE TABLE IF NOT EXISTS assistant_tool_usage (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      day TEXT NOT NULL, runs INTEGER NOT NULL CHECK(runs >= 0),
      PRIMARY KEY(project_id, account_id, day)
    );
    CREATE TABLE IF NOT EXISTS assistant_tool_events (
      id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, turn_id TEXT NOT NULL,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      tool TEXT NOT NULL, action TEXT, args_fp TEXT,
      outcome TEXT NOT NULL CHECK(outcome IN ('ok','refused','error')),
      code TEXT, rows INTEGER CHECK(rows >= 0), plan_id TEXT,
      event TEXT NOT NULL DEFAULT 'call' CHECK(event IN ('call','confirm','cancel','undo'))
    );
    CREATE INDEX IF NOT EXISTS assistant_tool_events_project
      ON assistant_tool_events(project_id, created_at);
    CREATE INDEX IF NOT EXISTS assistant_tool_events_account
      ON assistant_tool_events(account_id, created_at);
    CREATE INDEX IF NOT EXISTS assistant_tool_events_page
      ON assistant_tool_events(project_id, id);

    CREATE TABLE IF NOT EXISTS assistant_threads (
      id TEXT PRIMARY KEY NOT NULL,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      role TEXT NOT NULL CHECK(role IN ('admin','researcher','sales')),
      title TEXT NOT NULL CHECK(length(title) <= 60),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(project_id, id)
    );
    CREATE INDEX IF NOT EXISTS assistant_threads_owner
      ON assistant_threads(project_id, account_id, role, updated_at);
    CREATE UNIQUE INDEX IF NOT EXISTS assistant_thread_identity
      ON assistant_threads(project_id, account_id, role, id);
    CREATE TABLE IF NOT EXISTS assistant_thread_state (
      project_id INTEGER NOT NULL, account_id INTEGER NOT NULL, role TEXT NOT NULL,
      thread_id TEXT NOT NULL, config_key TEXT NOT NULL, state_json TEXT NOT NULL,
      PRIMARY KEY(project_id, account_id, role, thread_id),
      FOREIGN KEY(project_id, account_id, role, thread_id)
        REFERENCES assistant_threads(project_id, account_id, role, id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS assistant_messages (
      id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL, thread_id TEXT NOT NULL,
      author TEXT NOT NULL CHECK(author IN ('person','assistant')),
      content TEXT NOT NULL, skill TEXT NOT NULL, config_key TEXT NOT NULL,
      tools_json TEXT NOT NULL DEFAULT '[]', links_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      FOREIGN KEY(project_id, thread_id) REFERENCES assistant_threads(project_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS assistant_messages_thread
      ON assistant_messages(project_id, thread_id, id);

    -- A browser-generated id per question, so a lost reply is fetched, never asked twice.
    CREATE TABLE IF NOT EXISTS assistant_turns (
      project_id INTEGER NOT NULL, account_id INTEGER NOT NULL, role TEXT NOT NULL,
      client_turn_id TEXT NOT NULL, thread_id TEXT NOT NULL, message_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(project_id, account_id, client_turn_id),
      FOREIGN KEY(project_id, thread_id) REFERENCES assistant_threads(project_id, id) ON DELETE CASCADE
    );

    -- Workspace usage survives deletion of any project or conversation.
    CREATE TABLE IF NOT EXISTS assistant_budget (
      id TEXT PRIMARY KEY NOT NULL, month TEXT NOT NULL,
      reserved INTEGER NOT NULL CHECK(reserved >= 0),
      used INTEGER CHECK(used >= 0),
      created_at TEXT NOT NULL, settled_at TEXT
    );
    CREATE INDEX IF NOT EXISTS assistant_budget_month ON assistant_budget(month);
  `);
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('assistant_tool_settings') WHERE name='assistant_send_enabled'",
      )
      .get()
  )
    db.exec(
      'ALTER TABLE assistant_tool_settings ADD COLUMN assistant_send_enabled INTEGER NOT NULL DEFAULT 0 CHECK(assistant_send_enabled IN (0,1))',
    );
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info('assistant_turns') WHERE name='pending_json'")
      .get()
  )
    db.exec('ALTER TABLE assistant_turns ADD COLUMN pending_json TEXT');
  const columns = db.prepare('PRAGMA table_info(assistant_budget)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'project_id'))
    db.exec(
      'ALTER TABLE assistant_budget ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE',
    );
  if (!columns.some((c) => c.name === 'funding'))
    db.exec(
      "ALTER TABLE assistant_budget ADD COLUMN funding TEXT NOT NULL DEFAULT 'workspace' CHECK(funding IN ('workspace','project'))",
    );
  db.transaction(() => {
    const planType = db
      .prepare("SELECT type FROM pragma_table_info('assistant_tool_events') WHERE name='plan_id'")
      .pluck()
      .get();
    if (planType === 'TEXT') return;
    // The old writer accepted only integers. Keep the events without those invalid card IDs.
    if (planType !== undefined) db.exec('ALTER TABLE assistant_tool_events DROP COLUMN plan_id');
    db.exec('ALTER TABLE assistant_tool_events ADD COLUMN plan_id TEXT');
  }).immediate();

  const actions = `
    CREATE TABLE IF NOT EXISTS assistant_actions (
      id TEXT PRIMARY KEY NOT NULL,
      project_id INTEGER NOT NULL, thread_id TEXT NOT NULL,
      message_id INTEGER NOT NULL UNIQUE,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      kind TEXT NOT NULL CHECK(kind IN ('sales','bda','call','next_step','stage','later','handoff','reopen','sequence','campaign','draft','decline',
        'find_companies','fill_details','training','task','task_done','sales_take','schedule_call',
        'reschedule_call','booked_result','task_update','task_reopen','task_delete','company_create',
        'comment','archive','restore','company_update','sequence_pause','sequence_resume',
        'email_send','campaign_draft','sequence_draft'
      )),
      plan_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('waiting','processing','failed','done','cancelled','undone')),
      expires_at INTEGER NOT NULL, created_at TEXT NOT NULL, settled_at TEXT,
      FOREIGN KEY(project_id, thread_id) REFERENCES assistant_threads(project_id, id) ON DELETE CASCADE
    );`;
  db.exec(actions);
  const needsRebuild = () => {
    const sql = db
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='assistant_actions'")
      .pluck()
      .get() as string;
    return [
      'task_delete',
      'company_create',
      'fill_details',
      'training',
      'processing',
      'sequence_resume',
      'email_send',
      'campaign_draft',
      'sequence_draft',
      'undone',
    ].some((value) => !sql.includes(`'${value}'`));
  };
  if (!needsRebuild()) return;

  // Keep child references and external triggers pointing at the original table name.
  // SQLite only allows changing foreign_keys outside a transaction.
  if (db.inTransaction) throw new Error('Assistant action migration needs its own transaction.');
  const foreignKeys = db.pragma('foreign_keys', { simple: true });
  const legacyAlter = db.pragma('legacy_alter_table', { simple: true });
  try {
    db.pragma('foreign_keys = OFF');
    db.pragma('legacy_alter_table = ON');
    db.transaction(() => {
      if (!needsRebuild()) return;
      const objects = db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE tbl_name='assistant_actions' AND type IN ('index','trigger') AND sql IS NOT NULL",
        )
        .pluck()
        .all() as string[];
      const issues = () =>
        (db.pragma('foreign_key_check') as unknown[]).map((row) => JSON.stringify(row));
      const before = new Set(issues());
      const count = () => db.prepare('SELECT count(*) FROM assistant_actions').pluck().get();
      const originalCount = count();
      db.exec('ALTER TABLE assistant_actions RENAME TO assistant_actions_v1');
      db.exec(actions);
      db.exec(
        'INSERT INTO assistant_actions SELECT * FROM assistant_actions_v1; DROP TABLE assistant_actions_v1',
      );
      for (const definition of objects) db.exec(definition);
      if (count() !== originalCount || issues().some((issue) => !before.has(issue)))
        throw new Error('Assistant action migration failed row count or foreign key validation.');
    }).immediate();
  } finally {
    db.pragma('legacy_alter_table = ' + (legacyAlter ? 'ON' : 'OFF'));
    db.pragma('foreign_keys = ' + (foreignKeys ? 'ON' : 'OFF'));
  }
}
