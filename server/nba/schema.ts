import type { DB } from '../database';

// A change to a company, or to a record around it, queues the company for re-ranking and
// advances its version so a ranking that started before the change is never saved.
// Only active projects queue work (archived projects get no background work). Update
// triggers name their columns, so an ON DELETE SET NULL during project deletion never queues.
// row: OLD for deletes and for the company a task moved away from; the rest use NEW.
const sources: Array<{
  name: string;
  event: string;
  table: string;
  lead: string;
  row?: 'NEW' | 'OLD';
  when?: string;
}> =
  [
    {
      name: 'leads',
      // Qualification results and the contact search change the record without a revision.
      event:
        'UPDATE OF assigned_to,revision,archived_at,latest_run_id,qualified_revision,contact_status',
      table: 'leads',
      lead: 'NEW.id',
    },
    { name: 'stage', event: 'INSERT', table: 'lead_status_events', lead: 'NEW.lead_id' },
    { name: 'task_new', event: 'INSERT', table: 'tasks', lead: 'NEW.lead_id' },
    {
      name: 'task_edit',
      event: 'UPDATE OF due_at,done_at,owner_id,lead_id',
      table: 'tasks',
      lead: 'NEW.lead_id',
    },
    // A task moved to another company changes both companies.
    {
      name: 'task_moved',
      event: 'UPDATE OF lead_id',
      table: 'tasks',
      lead: 'OLD.lead_id',
      row: 'OLD',
      when: 'OLD.lead_id IS NOT NEW.lead_id',
    },
    { name: 'task_gone', event: 'DELETE', table: 'tasks', lead: 'OLD.lead_id', row: 'OLD' },
    { name: 'comment', event: 'INSERT', table: 'lead_comments', lead: 'NEW.lead_id' },
    { name: 'call_log', event: 'INSERT', table: 'call_logs', lead: 'NEW.lead_id' },
    { name: 'email', event: 'INSERT', table: 'email_messages', lead: 'NEW.lead_id' },
    { name: 'reply', event: 'INSERT', table: 'incoming_messages', lead: 'NEW.lead_id' },
    {
      name: 'reply_link',
      event: 'UPDATE OF lead_id,handled_at',
      table: 'incoming_messages',
      lead: 'NEW.lead_id',
    },
    { name: 'enroll', event: 'INSERT', table: 'funnel_enrollments', lead: 'NEW.lead_id' },
    {
      name: 'enroll_status',
      event: 'UPDATE OF status',
      table: 'funnel_enrollments',
      lead: 'NEW.lead_id',
    },
    { name: 'handoff_new', event: 'INSERT', table: 'sales_handoffs', lead: 'NEW.lead_id' },
    {
    name: 'handoff',
    event: 'UPDATE OF owner_id,later_on,taken_at,expected_close_date',
    table: 'sales_handoffs', lead: 'NEW.lead_id' },
    { name: 'sales_call', event: 'INSERT', table: 'sales_calls', lead: 'NEW.lead_id' },
    {
    name: 'sales_call_edit',
    event: 'UPDATE OF status,scheduled_at,caller_id,result',
    table: 'sales_calls', lead: 'NEW.lead_id' },
    { name: 'deal_new', event: 'INSERT', table: 'opportunities', lead: 'NEW.lead_id' },
    {
    name: 'deal',
    event: 'UPDATE OF stage,sales_next_step,expected_close_date,owner_id,reason_code,lost_reason',
    table: 'opportunities', lead: 'NEW.lead_id' },
  ];

export const nbaTables = [
  'nba_queue',
  'nba_versions',
  'nba_rankings',
  'nba_dismissed',
  'nba_usage',
  'nba_settings',
  'nba_views',
  'nba_service',
] as const;

export function installNbaSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS nba_queue (
      project_id INTEGER NOT NULL,
      record_type TEXT NOT NULL CHECK(record_type IN ('company')),
      record_id INTEGER NOT NULL,
      queued_at TEXT NOT NULL,
      PRIMARY KEY(project_id, record_type, record_id)
    );
    CREATE INDEX IF NOT EXISTS nba_queue_order ON nba_queue(project_id, queued_at);
    CREATE TABLE IF NOT EXISTS nba_versions (
      project_id INTEGER NOT NULL,
      record_type TEXT NOT NULL,
      record_id INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY(project_id, record_type, record_id)
    );
    CREATE TABLE IF NOT EXISTS nba_rankings (
      project_id INTEGER NOT NULL,
      account_id INTEGER NOT NULL,
      record_type TEXT NOT NULL,
      record_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      access_key TEXT NOT NULL,
      order_json TEXT NOT NULL,
      facts_json TEXT NOT NULL,
      engine TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(project_id, account_id, record_type, record_id)
    );
    CREATE TABLE IF NOT EXISTS nba_dismissed (
      project_id INTEGER NOT NULL,
      account_id INTEGER NOT NULL,
      record_type TEXT NOT NULL,
      record_id INTEGER NOT NULL,
      candidate_id TEXT NOT NULL,
      until TEXT NOT NULL,
      access_key TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(project_id, account_id, record_type, record_id, candidate_id)
    );
    -- When each project was last served by the worker, so batches rotate fairly.
    CREATE TABLE IF NOT EXISTS nba_service (
      project_id INTEGER PRIMARY KEY,
      served INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS nba_usage (
      project_id INTEGER NOT NULL,
      day TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(project_id, day)
    );
    CREATE TABLE IF NOT EXISTS nba_settings (
      project_id INTEGER PRIMARY KEY,
      daily_limit INTEGER NOT NULL DEFAULT 200 CHECK(daily_limit BETWEEN 0 AND 5000)
    );
    CREATE TABLE IF NOT EXISTS nba_views (
      project_id INTEGER NOT NULL,
      account_id INTEGER NOT NULL,
      record_id INTEGER NOT NULL,
      viewed_at TEXT NOT NULL,
      PRIMARY KEY(project_id, account_id, record_id)
    );
  `);
  // Not now is kept per permission key (an older copy of the table lacks it).
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info('nba_dismissed') WHERE name='access_key'")
      .get()
  )
    db.exec("ALTER TABLE nba_dismissed ADD COLUMN access_key TEXT NOT NULL DEFAULT ''");
  for (const s of sources) {
    const exists = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
      .get(s.table);
    if (!exists) continue;
    // Recreated on every start so a changed definition always applies.
    db.exec(`DROP TRIGGER IF EXISTS nba_queue_${s.name}`);
    const row = s.row ?? 'NEW';
    // The company must still exist: deleting a whole project removes leads before tasks.
    db.exec(`CREATE TRIGGER nba_queue_${s.name} AFTER ${s.event} ON ${s.table}
      WHEN ${s.lead} IS NOT NULL AND ${row}.project_id IS NOT NULL ${s.when ? 'AND ' + s.when : ''}
        AND EXISTS (SELECT 1 FROM projects p WHERE p.id=${row}.project_id AND p.archived_at IS NULL)
        AND EXISTS (SELECT 1 FROM leads l WHERE l.id=${s.lead} AND l.project_id=${row}.project_id)
      BEGIN
        INSERT OR IGNORE INTO nba_queue(project_id,record_type,record_id,queued_at)
          VALUES(${row}.project_id,'company',${s.lead},strftime('%Y-%m-%dT%H:%M:%fZ','now'));
        INSERT OR IGNORE INTO nba_versions(project_id,record_type,record_id,version)
          VALUES(${row}.project_id,'company',${s.lead},0);
        UPDATE nba_versions SET version=version+1
          WHERE project_id=${row}.project_id AND record_type='company' AND record_id=${s.lead};
      END;`);
  }
}
