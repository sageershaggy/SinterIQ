import { z } from 'zod';
import { now, type DB } from './database';
import { positiveId } from './validation';
import type { ExtensionUsageRow } from '../shared/extension-capture';

export function installExtensionUsageSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS extension_capture_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      signal_id INTEGER REFERENCES signals(id) ON DELETE SET NULL,
      lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
      outcome TEXT NOT NULL CHECK(outcome IN ('saved', 'duplicate', 'refused')),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS extension_capture_events_created
      ON extension_capture_events(created_at, project_id);
  `);
  const cols = new Set(
    (
      db.prepare('PRAGMA table_info(extension_capture_events)').all() as Array<{ name: string }>
    ).map((c) => c.name),
  );
  if (!cols.has('lead_id')) {
    db.exec(
      'ALTER TABLE extension_capture_events ADD COLUMN lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL',
    );
  }
}

export function recordExtensionCapture(
  db: DB,
  accountId: number,
  projectId: number | null,
  outcome: 'saved' | 'duplicate' | 'refused',
  signalId: number | null = null,
  leadId: number | null = null,
) {
  db.prepare(
    `
    INSERT INTO extension_capture_events (account_id, project_id, signal_id, lead_id, outcome, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
  ).run(accountId, projectId, signalId, leadId, outcome, now());
}

const range = z.object({
  days: z.enum(['7', '30', '90']).default('30'),
  project_id: z.string().optional(),
});

export function extensionUsage(db: DB, query: unknown): ExtensionUsageRow[] {
  const { days, project_id } = range.parse(query);
  const projectId = project_id ? positiveId(project_id) : null;
  const since = new Date(Date.now() - Number(days) * 86_400_000).toISOString();
  return db
    .prepare(
      `
    SELECT a.id AS account_id, a.name, p.id AS project_id, p.name AS project_name,
      SUM(CASE WHEN e.outcome='saved' THEN 1 ELSE 0 END) AS saved,
      SUM(CASE WHEN e.outcome='duplicate' THEN 1 ELSE 0 END) AS duplicate,
      SUM(CASE WHEN e.outcome='refused' THEN 1 ELSE 0 END) AS refused,
      COUNT(DISTINCT CASE WHEN s.status='ACCEPTED' THEN s.id END) AS accepted,
      COUNT(DISTINCT CASE WHEN (s.status='ACCEPTED' OR (e.outcome='saved' AND e.lead_id IS NOT NULL))
        AND l.archived_at IS NULL
        AND l.status='QUALIFIED' AND l.training_version=p.active_version
        AND l.qualified_revision=l.revision AND p.trained_revision=p.revision
        THEN COALESCE(s.id, -l.id) END) AS qualified
    FROM extension_capture_events e
    JOIN accounts a ON a.id=e.account_id
    LEFT JOIN projects p ON p.id=e.project_id
    LEFT JOIN signals s ON e.outcome='saved' AND s.id=e.signal_id AND s.project_id=e.project_id
    LEFT JOIN leads l ON l.id=COALESCE(e.lead_id, s.lead_id) AND l.project_id=e.project_id
    WHERE e.created_at>=? AND (? IS NULL OR e.project_id=?)
    GROUP BY a.id, p.id ORDER BY a.name COLLATE NOCASE, p.name COLLATE NOCASE, a.id, p.id
  `,
    )
    .all(since, projectId, projectId) as ExtensionUsageRow[];
}

export function extensionStoreUrl(value = process.env.INNOVISTA_EXTENSION_STORE_URL) {
  try {
    const url = new URL(value ?? '');
    if (url.origin === 'https://chromewebstore.google.com' && !url.username && !url.password)
      return url.href;
  } catch {
    // The Chrome Web Store link is optional.
  }
  return '';
}
