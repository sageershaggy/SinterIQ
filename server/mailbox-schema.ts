import path from 'node:path';
import type Database from 'better-sqlite3';
import { hash, now, type DB } from './database';
import { snapshotDatabase } from './snapshot';

/**
 * A mailbox belongs to a project: every project sends from its own address and polls its own
 * inbox, so mail never crosses the project access boundary.
 *
 * Additive only. The legacy workspace rows in the settings table (the smtp_ keys and
 * imap_config) are left exactly where they are and simply stop being read, so rolling back to
 * the previous build finds its configuration intact.
 */
export function installMailboxSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_mailboxes (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      smtp_host TEXT NOT NULL DEFAULT '',
      smtp_port INTEGER NOT NULL DEFAULT 587,
      smtp_secure INTEGER NOT NULL DEFAULT 0,
      smtp_username TEXT NOT NULL DEFAULT '',
      smtp_password TEXT NOT NULL DEFAULT '',
      from_name TEXT NOT NULL DEFAULT '',
      from_email TEXT NOT NULL DEFAULT '',
      reply_to TEXT NOT NULL DEFAULT '',
      copy_to TEXT NOT NULL DEFAULT '',
      signature TEXT NOT NULL DEFAULT '',
      booking_link TEXT NOT NULL DEFAULT '',
      outreach_proof TEXT NOT NULL DEFAULT '',
      imap_host TEXT NOT NULL DEFAULT '',
      imap_username TEXT NOT NULL DEFAULT '',
      imap_password TEXT NOT NULL DEFAULT '',
      imap_folder TEXT NOT NULL DEFAULT 'INBOX',
      imap_enabled INTEGER NOT NULL DEFAULT 0,
      imap_enabled_by INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 0,
      last_sync TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS project_mailbox_cursors (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      uid_validity TEXT NOT NULL, last_uid INTEGER NOT NULL
    );
  `);
  // Which project's mailbox received a message. Distinct from project_id/lead_id, which say
  // which lead it was matched to and stay null while a message is unlinked.
  for (const [table, column, definition] of [
    ['project_mailboxes', 'booking_link', "TEXT NOT NULL DEFAULT ''"],
    ['project_mailboxes', 'outreach_proof', "TEXT NOT NULL DEFAULT ''"],
    ['incoming_messages', 'mailbox_project_id', 'INTEGER REFERENCES projects(id)'],
    ['incoming_messages', 'reply_category', "TEXT NOT NULL DEFAULT ''"],
    ['incoming_messages', 'reply_summary', "TEXT NOT NULL DEFAULT ''"],
    ['incoming_messages', 'ooo_return_date', 'TEXT'],
    ['email_messages', 'from_email', "TEXT NOT NULL DEFAULT ''"],
  ] as const)
    if (
      !(
        db.prepare('SELECT * FROM pragma_table_info(?)').all(table) as Array<{ name: string }>
      ).some((info) => info.name === column)
    )
      db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
  db.exec(`
    CREATE INDEX IF NOT EXISTS incoming_mailbox ON incoming_messages(mailbox_project_id,id DESC);
    CREATE INDEX IF NOT EXISTS incoming_project_identity
      ON incoming_messages(mailbox_project_id,internet_message_id,from_email,received_at);
    -- The mail folders page every project mailbox: without these, opening the mailbox sorted
    -- and counted the whole history on each request and grew slower with every message sent.
    CREATE INDEX IF NOT EXISTS email_messages_project_status
      ON email_messages(project_id,status,id DESC);
    CREATE INDEX IF NOT EXISTS enrollments_project_status
      ON funnel_enrollments(project_id,status);
  `);
}

/**
 * Moves the one workspace mailbox onto the projects that already exist.
 *
 * Sending is copied to every project, so nothing that works today stops working. Polling is
 * enabled for only ONE project, because two projects pointed at the same inbox each ingest
 * their own copy of every message, which would show one project's replies to another
 * project's members. The rest inherit the same settings, disabled, for an administrator to
 * confirm or repoint.
 */
export function adoptWorkspaceMailbox(db: DB) {
  if (db.prepare("SELECT 1 FROM meta WHERE key='project_mailboxes_v1'").get()) return;
  db.transaction(() => {
    const projects = db.prepare('SELECT id FROM projects ORDER BY id').all() as Array<{
      id: number;
    }>;
    const smtp = Object.fromEntries(
      (
        db.prepare("SELECT key,value FROM settings WHERE key LIKE 'smtp_%'").all() as Array<{
          key: string;
          value: string;
        }>
      ).map((row) => [row.key, row.value]),
    );
    const imapRow = db.prepare("SELECT value FROM settings WHERE key='imap_config'").get() as
      { value: string } | undefined;
    const imap = imapRow
      ? (JSON.parse(imapRow.value) as {
          host: string;
          username: string;
          password: string;
          folder: string;
          enabled: boolean;
          enabled_by: number;
          last_sync: string;
        })
      : null;
    const owner = projects[0];
    const insert = db.prepare(
      `INSERT OR IGNORE INTO project_mailboxes
        (project_id,smtp_host,smtp_port,smtp_secure,smtp_username,smtp_password,
         from_name,from_email,reply_to,copy_to,signature,
         imap_host,imap_username,imap_password,imap_folder,imap_enabled,imap_enabled_by,
         revision,last_sync,last_error)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const project of projects) {
      const polls = Boolean(imap?.enabled) && project.id === owner?.id;
      insert.run(
        project.id,
        smtp.smtp_host || '',
        Number(smtp.smtp_port || 587),
        smtp.smtp_secure === '1' ? 1 : 0,
        smtp.smtp_username || '',
        // Ciphertext is copied verbatim: same workspace key, so nothing is re-encrypted here.
        smtp.smtp_password || '',
        smtp.smtp_from_name || '',
        smtp.smtp_from_email || '',
        smtp.smtp_reply_to || '',
        smtp.smtp_copy_to || '',
        smtp.smtp_signature || '',
        imap?.host || '',
        imap?.username || '',
        imap?.password || '',
        imap?.folder || 'INBOX',
        polls ? 1 : 0,
        polls ? imap?.enabled_by || 0 : 0,
        0,
        polls ? imap?.last_sync || '' : '',
        '',
      );
    }
    if (owner && imap?.host) {
      // Carry the IMAP resume point over so adoption does not re-download the inbox.
      const legacy = db
        .prepare('SELECT uid_validity,last_uid FROM mailbox_cursors WHERE account_key=?')
        .get(hash(JSON.stringify([imap.host, imap.username, imap.folder]))) as
        { uid_validity: string; last_uid: number } | undefined;
      if (legacy)
        db.prepare(
          'INSERT OR IGNORE INTO project_mailbox_cursors(project_id,uid_validity,last_uid) VALUES(?,?,?)',
        ).run(owner.id, legacy.uid_validity, legacy.last_uid);
    }
    // Mail already received belongs to the project that keeps polling it.
    if (owner)
      db.prepare(
        'UPDATE incoming_messages SET mailbox_project_id=? WHERE mailbox_project_id IS NULL',
      ).run(owner.id);
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('project_mailboxes_v1', now());
  })();
}

export const MAILBOXES_MIGRATION_META_KEY = 'mailboxes_v1';

export interface MailboxesMigrationCounts {
  projects: number;
  mailboxes: number;
  cursors: number;
  incoming_messages: number;
  email_messages: number;
  email_deliveries: number;
}

/**
 * Multi-mailbox schema (IMT v2 task 2.1): several mailboxes per project, each tagged with one
 * brand and an optional owner. Additive only; project_mailboxes stays readable for project-level
 * defaults (booking_link, outreach_proof) and rollback safety.
 *
 * Must be installed after `brands` exists (Phase 1.7) and after `funnel_enrollments` exists.
 */
export function installMailboxesSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mailboxes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      brand_id INTEGER NOT NULL REFERENCES brands(id),
      owner_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      active INTEGER NOT NULL DEFAULT 1,
      from_name TEXT NOT NULL DEFAULT '',
      from_email TEXT NOT NULL DEFAULT '',
      reply_to TEXT NOT NULL DEFAULT '',
      copy_to TEXT NOT NULL DEFAULT '',
      signature TEXT NOT NULL DEFAULT '',
      smtp_host TEXT NOT NULL DEFAULT '',
      smtp_port INTEGER NOT NULL DEFAULT 587,
      smtp_secure INTEGER NOT NULL DEFAULT 0,
      smtp_username TEXT NOT NULL DEFAULT '',
      smtp_password TEXT NOT NULL DEFAULT '',
      imap_host TEXT NOT NULL DEFAULT '',
      imap_username TEXT NOT NULL DEFAULT '',
      imap_password TEXT NOT NULL DEFAULT '',
      imap_folder TEXT NOT NULL DEFAULT 'INBOX',
      imap_enabled INTEGER NOT NULL DEFAULT 0,
      imap_enabled_by INTEGER NOT NULL DEFAULT 0,
      imap_last_sync TEXT NOT NULL DEFAULT '',
      imap_last_error TEXT NOT NULL DEFAULT '',
      daily_cap INTEGER NOT NULL DEFAULT 25,
      warmup_started_on TEXT NOT NULL DEFAULT '',
      dkim_selector TEXT NOT NULL DEFAULT '',
      spf_status TEXT NOT NULL DEFAULT 'unknown',
      dkim_status TEXT NOT NULL DEFAULT 'unknown',
      dmarc_status TEXT NOT NULL DEFAULT 'unknown',
      dmarc_policy TEXT NOT NULL DEFAULT '',
      dns_checked_at TEXT NOT NULL DEFAULT '',
      paused_at TEXT,
      pause_reason TEXT NOT NULL DEFAULT '',
      pause_detail TEXT NOT NULL DEFAULT '',
      health_reset_at TEXT NOT NULL DEFAULT '',
      cooldown_until TEXT,
      auto_resumed_at TEXT,
      restart_level INTEGER,
      restart_since TEXT,
      revision INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS mailboxes_project_address
      ON mailboxes(project_id, lower(from_email)) WHERE from_email<>'';
    CREATE INDEX IF NOT EXISTS mailboxes_project_brand
      ON mailboxes(project_id, brand_id, active);
    -- project_id is here on purpose: project deletion finds tables by that column (server/project-delete.ts).
    CREATE TABLE IF NOT EXISTS mailbox_imap_cursors (
      mailbox_id INTEGER PRIMARY KEY REFERENCES mailboxes(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      uid_validity TEXT NOT NULL,
      last_uid INTEGER NOT NULL
    );
  `);
  for (const [table, column, definition] of [
    ['mailboxes', 'daily_cap', 'INTEGER NOT NULL DEFAULT 25'],
    ['mailboxes', 'warmup_started_on', "TEXT NOT NULL DEFAULT ''"],
    ['mailboxes', 'dkim_selector', "TEXT NOT NULL DEFAULT ''"],
    ['mailboxes', 'spf_status', "TEXT NOT NULL DEFAULT 'unknown'"],
    ['mailboxes', 'dkim_status', "TEXT NOT NULL DEFAULT 'unknown'"],
    ['mailboxes', 'dmarc_status', "TEXT NOT NULL DEFAULT 'unknown'"],
    ['mailboxes', 'dmarc_policy', "TEXT NOT NULL DEFAULT ''"],
    ['mailboxes', 'signature_design', 'TEXT'],
    ['mailboxes', 'signature_logo', 'BLOB'],
    ['mailboxes', 'dns_checked_at', "TEXT NOT NULL DEFAULT ''"],
    ['mailboxes', 'paused_at', 'TEXT'],
    ['mailboxes', 'pause_reason', "TEXT NOT NULL DEFAULT ''"],
    ['mailboxes', 'pause_detail', "TEXT NOT NULL DEFAULT ''"],
    ['mailboxes', 'health_reset_at', "TEXT NOT NULL DEFAULT ''"],
    ['mailboxes', 'cooldown_until', 'TEXT'],
    ['mailboxes', 'auto_resumed_at', 'TEXT'],
    ['mailboxes', 'restart_level', 'INTEGER'],
    ['mailboxes', 'restart_since', 'TEXT'],
    ['email_bounces', 'mailbox_id', 'INTEGER REFERENCES mailboxes(id)'],
    ['email_messages', 'mailbox_id', 'INTEGER REFERENCES mailboxes(id)'],
    ['email_messages', 'sent_by_account_id', 'INTEGER'],
    ['email_messages', 'kind', "TEXT NOT NULL DEFAULT 'outreach'"],
    ['email_deliveries', 'mailbox_id', 'INTEGER'],
    ['incoming_messages', 'mailbox_id', 'INTEGER REFERENCES mailboxes(id) ON DELETE SET NULL'],
    // Plain INTEGER (no foreign key): funnel_enrollments is rebuilt by drop+rename in other migrations.
    ['funnel_enrollments', 'mailbox_id', 'INTEGER'],
  ] as const) {
    if (
      !(
        db.prepare('SELECT * FROM pragma_table_info(?)').all(table) as Array<{ name: string }>
      ).some((info) => info.name === column)
    ) {
      db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS deliveries_mailbox_day ON email_deliveries(mailbox_id, started_at);
    CREATE INDEX IF NOT EXISTS incoming_mailbox_id ON incoming_messages(mailbox_id, id DESC);
    CREATE INDEX IF NOT EXISTS email_bounces_mailbox ON email_bounces(mailbox_id, created_at);
    CREATE INDEX IF NOT EXISTS email_messages_sender_day
      ON email_messages(sent_by_account_id, status, kind, created_at);
  `);
}

export const BOUNCE_MAILBOX_META_KEY = 'bounce_mailbox_v1';

/**
 * One-time history backfill (IMT v2 task 2.3): matches historical email_bounces rows to the
 * newest email_messages row for the same project, lead and recipient. Unmatched rows stay NULL
 * and count toward no mailbox.
 */
export function backfillBounceMailboxes(db: DB) {
  if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(BOUNCE_MAILBOX_META_KEY)) return;
  db.transaction(() => {
    if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(BOUNCE_MAILBOX_META_KEY)) return;
    db.prepare(
      `UPDATE email_bounces SET mailbox_id=(
        SELECT m.mailbox_id FROM email_messages m
        WHERE m.project_id=email_bounces.project_id AND m.lead_id=email_bounces.lead_id
          AND lower(trim(m.to_email))=email_bounces.recipient AND m.mailbox_id IS NOT NULL
        ORDER BY m.id DESC LIMIT 1)
      WHERE mailbox_id IS NULL AND project_id IS NOT NULL AND lead_id IS NOT NULL`,
    ).run();
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(BOUNCE_MAILBOX_META_KEY, now());
  })();
}

const configuredProjectMailboxesSql = `
  SELECT pm.project_id
  FROM project_mailboxes pm
  WHERE pm.smtp_host<>'' OR pm.from_email<>'' OR pm.imap_host<>''
`;

/**
 * Dry-run counts for `migrateToMailboxes`. Safe on a read-only database.
 */
export function planMailboxesMigration(db: Database.Database): MailboxesMigrationCounts {
  const configuredProjects = (
    db.prepare(configuredProjectMailboxesSql + ' ORDER BY pm.project_id').all() as Array<{
      project_id: number;
    }>
  ).map((row) => row.project_id);
  const existingMailboxProjects = (
    db.prepare('SELECT DISTINCT project_id FROM mailboxes').all() as Array<{
      project_id: number;
    }>
  ).map((row) => row.project_id);
  const willHaveMailbox = new Set<number>([...configuredProjects, ...existingMailboxProjects]);
  const configuredSet = new Set<number>(configuredProjects);

  const cursors = configuredProjects.length
    ? (
        db.prepare('SELECT project_id FROM project_mailbox_cursors').all() as Array<{
          project_id: number;
        }>
      ).filter((c) => configuredSet.has(c.project_id)).length
    : 0;

  let incoming_messages = 0;
  let email_messages = 0;
  let email_deliveries = 0;
  if (willHaveMailbox.size > 0) {
    const incomingRows = db
      .prepare(
        'SELECT mailbox_project_id FROM incoming_messages WHERE mailbox_id IS NULL AND mailbox_project_id IS NOT NULL',
      )
      .all() as Array<{ mailbox_project_id: number }>;
    incoming_messages = incomingRows.filter((r) => willHaveMailbox.has(r.mailbox_project_id)).length;

    const emailRows = db
      .prepare('SELECT project_id FROM email_messages WHERE mailbox_id IS NULL')
      .all() as Array<{ project_id: number }>;
    email_messages = emailRows.filter((r) => willHaveMailbox.has(r.project_id)).length;

    const deliveryRows = db
      .prepare(
        `SELECT m.project_id, m.mailbox_id
         FROM email_deliveries d
         JOIN email_messages m ON m.id=d.message_id
         WHERE d.mailbox_id IS NULL AND d.message_id IS NOT NULL`,
      )
      .all() as Array<{ project_id: number; mailbox_id: number | null }>;
    email_deliveries = deliveryRows.filter(
      (r) => r.mailbox_id !== null || willHaveMailbox.has(r.project_id),
    ).length;
  }

  return {
    projects: configuredProjects.length,
    mailboxes: configuredProjects.length,
    cursors,
    incoming_messages,
    email_messages,
    email_deliveries,
  };
}

/**
 * One-time migration from single-row `project_mailboxes` to multi-row `mailboxes`, guarded by
 * `meta.mailboxes_v1`. Prints dry-run counts, writes a safety snapshot when there is data to
 * migrate, applies everything in one transaction, and writes `mailboxes_v1` last.
 * Leaves `project_mailboxes` intact (unread for SMTP/IMAP; still holds booking_link/outreach_proof).
 */
export function migrateToMailboxes(db: DB, dataDir?: string): MailboxesMigrationCounts {
  const zero: MailboxesMigrationCounts = {
    projects: 0,
    mailboxes: 0,
    cursors: 0,
    incoming_messages: 0,
    email_messages: 0,
    email_deliveries: 0,
  };
  if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(MAILBOXES_MIGRATION_META_KEY)) return zero;

  const plan = planMailboxesMigration(db);
  const hasWork =
    plan.projects > 0 ||
    plan.cursors > 0 ||
    plan.incoming_messages > 0 ||
    plan.email_messages > 0 ||
    plan.email_deliveries > 0;

  if (hasWork) {
    console.log(
      `[mailboxes] Migration plan: projects=${plan.projects} mailboxes=${plan.mailboxes} cursors=${plan.cursors} incoming_messages=${plan.incoming_messages} email_messages=${plan.email_messages} email_deliveries=${plan.email_deliveries}`,
    );
    const backupDir = dataDir || (db.name && db.name !== ':memory:' ? path.dirname(db.name) : '');
    if (backupDir) snapshotDatabase(db, backupDir, 'before-mailboxes-migration');
  }

  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(MAILBOXES_MIGRATION_META_KEY)) return zero;
    const stamp = now();

    // 1. Mailbox #1 of every project that has any mailbox configuration. Brand: workspace's default brand (D7).
    const insertedMailboxes = db
      .prepare(
        `INSERT INTO mailboxes (
          project_id, brand_id, owner_id, active,
          from_name, from_email, reply_to, copy_to, signature,
          smtp_host, smtp_port, smtp_secure, smtp_username, smtp_password,
          imap_host, imap_username, imap_password, imap_folder, imap_enabled, imap_enabled_by,
          imap_last_sync, imap_last_error, revision, created_at, created_by
        )
        SELECT
          pm.project_id,
          COALESCE(
            (SELECT id FROM brands WHERE archived_at IS NULL ORDER BY sort_order, id LIMIT 1),
            (SELECT id FROM brands ORDER BY sort_order, id LIMIT 1)
          ),
          NULL, 1,
          pm.from_name, pm.from_email, pm.reply_to, pm.copy_to, pm.signature,
          pm.smtp_host, pm.smtp_port, pm.smtp_secure, pm.smtp_username, pm.smtp_password,
          pm.imap_host, pm.imap_username, pm.imap_password, pm.imap_folder, pm.imap_enabled, pm.imap_enabled_by,
          pm.last_sync, pm.last_error, pm.revision, ?, 'Migration'
        FROM project_mailboxes pm
        WHERE pm.smtp_host<>'' OR pm.from_email<>'' OR pm.imap_host<>''
        ORDER BY pm.project_id`,
      )
      .run(stamp).changes;

    // 2. IMAP resume points follow the mailbox.
    const insertedCursors = db
      .prepare(
        `INSERT OR IGNORE INTO mailbox_imap_cursors (mailbox_id, project_id, uid_validity, last_uid)
         SELECT (SELECT MIN(m.id) FROM mailboxes m WHERE m.project_id=c.project_id),
           c.project_id, c.uid_validity, c.last_uid
         FROM project_mailbox_cursors c
         WHERE EXISTS (SELECT 1 FROM mailboxes m WHERE m.project_id=c.project_id)`,
      )
      .run().changes;

    // 3. Mail already received and sent belongs to mailbox #1 (matching from_email when available).
    const stampedIncoming = db
      .prepare(
        `UPDATE incoming_messages
         SET mailbox_id=(SELECT MIN(id) FROM mailboxes WHERE project_id=incoming_messages.mailbox_project_id)
         WHERE mailbox_id IS NULL AND mailbox_project_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM mailboxes WHERE project_id=incoming_messages.mailbox_project_id)`,
      )
      .run().changes;

    const stampedMessages = db
      .prepare(
        `UPDATE email_messages
         SET mailbox_id=COALESCE(
           (SELECT m.id FROM mailboxes m WHERE m.project_id=email_messages.project_id AND lower(m.from_email)=lower(email_messages.from_email)),
           (SELECT MIN(id) FROM mailboxes WHERE project_id=email_messages.project_id)
         )
         WHERE mailbox_id IS NULL
           AND EXISTS (SELECT 1 FROM mailboxes WHERE project_id=email_messages.project_id)`,
      )
      .run().changes;

    const stampedDeliveries = db
      .prepare(
        `UPDATE email_deliveries
         SET mailbox_id=(SELECT mailbox_id FROM email_messages WHERE id=email_deliveries.message_id)
         WHERE mailbox_id IS NULL AND message_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM email_messages m WHERE m.id=email_deliveries.message_id AND m.mailbox_id IS NOT NULL)`,
      )
      .run().changes;

    // 4. Refine D7 brand on contacted companies only where brand_id is still the default AND a
    //    different-brand mailbox sent their first email (no-op on fresh upgrades; safe on restored data).
    const defaultBrand = db
      .prepare(
        `SELECT COALESCE(
           (SELECT id FROM brands WHERE archived_at IS NULL ORDER BY sort_order, id LIMIT 1),
           (SELECT id FROM brands ORDER BY sort_order, id LIMIT 1)
         ) AS id`,
      )
      .get() as { id: number | null } | undefined;
    if (defaultBrand?.id != null) {
      db.prepare(
        `UPDATE leads
         SET brand_id=(
           SELECT mb.brand_id
           FROM email_messages em
           JOIN mailboxes mb ON mb.id=em.mailbox_id
           WHERE em.project_id=leads.project_id AND em.lead_id=leads.id AND em.status='SENT'
           ORDER BY em.created_at ASC, em.id ASC
           LIMIT 1
         )
         WHERE brand_id=?
           AND COALESCE((
             SELECT mb.brand_id
             FROM email_messages em
             JOIN mailboxes mb ON mb.id=em.mailbox_id
             WHERE em.project_id=leads.project_id AND em.lead_id=leads.id AND em.status='SENT'
             ORDER BY em.created_at ASC, em.id ASC
             LIMIT 1
           ), ?)<>?`,
      ).run(defaultBrand.id, defaultBrand.id, defaultBrand.id);
    }

    const counts: MailboxesMigrationCounts = {
      projects: insertedMailboxes,
      mailboxes: insertedMailboxes,
      cursors: insertedCursors,
      incoming_messages: stampedIncoming,
      email_messages: stampedMessages,
      email_deliveries: stampedDeliveries,
    };
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(
      MAILBOXES_MIGRATION_META_KEY,
      stamp,
    );
    return counts;
  })();
}

export const BOUNCE_RECENT_META_KEY = 'bounce_recent_from_v1';

/**
 * Marks once when the "last emails" pause rule went live, so bounces already on file cannot pause
 * a mailbox the moment the rule arrives. A database without bounces has nothing to leave out.
 */
export function startRecentBounceCount(db: DB, at = now()) {
  db.prepare(
    `INSERT OR IGNORE INTO meta(key,value)
     SELECT ?, CASE WHEN EXISTS (SELECT 1 FROM email_bounces) THEN ? ELSE '' END`,
  ).run(BOUNCE_RECENT_META_KEY, at);
}
