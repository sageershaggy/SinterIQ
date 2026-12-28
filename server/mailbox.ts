import { meteredGenerate } from './ai-cost';
import { projectConfig } from './ai-task-config';
import { providerPrivacy } from './email-projection';
import { recordGeneration } from './draft-review';
import { traceInbox } from './operations';
import { tracedJob } from './request-telemetry';
import type { Express, Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { generateData as defaultGenerate, type Generate } from './ai';
import { adminOnly } from './auth';
import { audit, hash, now, type DB, type Secrets } from './database';
import { advanceStage } from './stages';
import {
  ensurePrimaryMailbox,
  getProjectMailSettings,
  primaryMailboxId,
  resolveMailHost,
} from './email';
import { hasConfiguredMailbox } from './mailbox-pick';
import { currentQualificationContext } from './email-blocks';
import {
  readInbox,
  type InboxConfig,
  type InboxCursor,
  type ReadInbox,
  type ReceivedMail,
} from './imap';
import { HttpError, positiveId } from './validation';
import { notifyLead } from './workspace';
import { advanceMailboxCooldowns, applyIncomingBounce } from './bounces';
import { applyReplyUnsubscribe, isHistoricalUnsubscribe, outreachEventLead } from './outreach';
import { leadEffectiveBrandId } from './brands';
import { readBrandVoiceKit, verifiedFactsForLead } from './brand-voice';
import { stripPersonal } from './signals';
import {
  classifyReplyWithAi,
  detectReplyHeuristic,
  snoozeTargetForDate,
  suggestReplyWithAi,
} from './reply-intelligence';
import type { IncomingMessage, IncomingSettings, MailFolder, MailRow } from '../shared/mailbox';
import type { Lead, Project, User } from '../shared/types';

const settingsSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    host: z
      .string()
      .trim()
      .max(253)
      .regex(/^[a-zA-Z0-9.-]*$/),
    username: z
      .string()
      .trim()
      .max(200)
      .regex(/^[^\r\n\0]*$/),
    folder: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\r\n\0]*$/),
    password: z.string().max(2000).optional(),
    clear_password: z.boolean().optional(),
    enabled: z.boolean(),
  })
  .strict();
interface StoredSettings extends InboxConfig {
  mailbox_id: number;
  project_id: number;
  revision: number;
  enabled: boolean;
  enabled_by: number;
  last_sync: string;
  last_error: string;
}
const incomingColumns = `i.id,i.project_id,i.lead_id,l.name AS company,i.from_email,i.from_name,
  i.to_email,i.subject,i.body,i.received_at,i.read_at,i.attachment_count,i.notice,
  i.reply_category,i.reply_category_by,i.reply_summary,i.ooo_return_date,i.handled_at`;

export function createMailbox(options: {
  db: DB;
  clock?: () => number;
  secrets: Secrets;
  getProject: (db: DB, id: number, user: User) => Project;
  readInbox?: ReadInbox;
  generate?: Generate;
  onReplyAlert?: (info: {
    projectId: number;
    leadId: number;
    leadName: string;
    messageId: number;
    subject: string;
    category: string;
  }) => void;
}) {
  const { db, secrets, getProject } = options;
  const receive = traceInbox(options.readInbox || readInbox);
  const callAi = options.generate || defaultGenerate;
  // Single-flight per mailbox: one mailbox's slow provider must not block another's poll.
  const running = new Map<number, { projectId: number; promise: Promise<{ received: number }> }>();
  function stored(mailboxId: number): StoredSettings | null {
    const row = db
      .prepare(
        `SELECT id mailbox_id, project_id,
          imap_host host, imap_username username, imap_password password, imap_folder folder,
          imap_enabled enabled, imap_enabled_by enabled_by, revision,
          imap_last_sync last_sync, imap_last_error last_error
        FROM mailboxes WHERE id=?`,
      )
      .get(mailboxId) as
      | (InboxConfig & {
          mailbox_id: number;
          project_id: number;
          enabled: number;
          enabled_by: number;
          revision: number;
          last_sync: string;
          last_error: string;
        })
      | undefined;
    return row ? { ...row, enabled: Boolean(row.enabled) } : null;
  }
  function save(mailboxId: number, config: StoredSettings) {
    db.prepare(
      `UPDATE mailboxes SET imap_host=?,imap_username=?,imap_password=?,imap_folder=?,
        imap_enabled=?,imap_enabled_by=?,revision=?,imap_last_sync=?,imap_last_error=?
       WHERE id=? AND project_id=?`,
    ).run(
      config.host,
      config.username,
      config.password,
      config.folder,
      config.enabled ? 1 : 0,
      config.enabled_by,
      config.revision,
      config.last_sync,
      config.last_error,
      mailboxId,
      config.project_id,
    );
  }
  /** Another mailbox already polling the same inbox ingests its own copy of every message. */
  function sharedWith(mailboxId: number, projectId: number, host: string, username: string) {
    if (!host) return [];
    const rows = db
      .prepare(
        `SELECT m.id, m.project_id, m.from_email, p.name
         FROM mailboxes m JOIN projects p ON p.id=m.project_id
         WHERE m.id!=? AND m.imap_enabled=1 AND lower(m.imap_host)=? AND lower(m.imap_username)=?
         ORDER BY p.id, m.id`,
      )
      .all(mailboxId, host.toLowerCase(), username.toLowerCase()) as Array<{
      id: number;
      project_id: number;
      from_email: string;
      name: string;
    }>;
    return rows.map((row) =>
      row.project_id === projectId && row.from_email ? `${row.name} (${row.from_email})` : row.name,
    );
  }
  function publicSettingsForMailbox(mailboxId: number): IncomingSettings {
    const c = stored(mailboxId);
    if (!c) throw new HttpError(404, 'Mailbox not found.');
    return {
      project_id: c.project_id,
      mailbox_id: c.mailbox_id,
      shared_with: sharedWith(c.mailbox_id, c.project_id, c.host, c.username),
      host: c.host,
      username: c.username,
      folder: c.folder,
      enabled: c.enabled,
      has_password: !!c.password,
      revision: c.revision,
      last_sync: c.last_sync,
      last_error: c.last_error,
    };
  }
  function publicSettingsForProject(projectId: number): IncomingSettings {
    const primary = primaryMailboxId(db, projectId);
    if (primary !== null) return publicSettingsForMailbox(primary);
    return {
      project_id: projectId,
      shared_with: [],
      host: '',
      username: '',
      folder: 'INBOX',
      enabled: false,
      has_password: false,
      revision: 0,
      last_sync: '',
      last_error: '',
    };
  }
  function requireLead(projectId: number, leadId: number, user: User) {
    getProject(db, projectId, user);
    if (!db.prepare('SELECT 1 FROM leads WHERE project_id=? AND id=?').get(projectId, leadId))
      throw new HttpError(404, 'Lead not found in this project.');
  }
  function linkIncoming(
    id: number,
    projectId: number,
    leadId: number,
    heuristic: ReturnType<typeof detectReplyHeuristic>,
  ) {
    db.prepare(
      `UPDATE incoming_messages
       SET project_id=?,lead_id=?,linked_at=?,
           reply_category=CASE WHEN reply_category='' THEN ? ELSE reply_category END,
           reply_summary=CASE WHEN reply_summary='' THEN ? ELSE reply_summary END,
           ooo_return_date=COALESCE(ooo_return_date,?)
       WHERE id=? AND mailbox_project_id=? AND project_id IS NULL AND lead_id IS NULL`,
    ).run(
      projectId,
      leadId,
      now(),
      heuristic.category,
      heuristic.summary,
      heuristic.ooo_return_date,
      id,
      projectId,
    );
  }
  function linkedReply(
    id: number,
    projectId: number,
    leadId: number,
    mail: Pick<ReceivedMail, 'from_email' | 'received_at' | 'subject' | 'body' | 'message_id'>,
    archived = false,
  ) {
    const heuristic = detectReplyHeuristic(mail.subject || '', mail.body || '', mail.received_at);
    // Archived companies only need an Inbox link when a person must decide on an opt-out.
    if (archived && !heuristic.auto_suppress) {
      if (heuristic.category === 'UNSUBSCRIBE') linkIncoming(id, projectId, leadId, heuristic);
      return null;
    }
    if (!archived) linkIncoming(id, projectId, leadId, heuristic);
    if (heuristic.category === 'OUT_OF_OFFICE') {
      const leadRow = db
        .prepare('SELECT country FROM leads WHERE project_id=? AND id=?')
        .get(projectId, leadId) as { country?: string } | undefined;
      const returnDate = heuristic.ooo_return_date || '';
      const snoozeTarget = snoozeTargetForDate(
        returnDate,
        mail.received_at,
        leadRow?.country || '',
      );
      const snoozeNote = returnDate
        ? 'Out-of-office reply detected; follow-up snoozed until ' + returnDate + '.'
        : 'Out-of-office reply detected; follow-up snoozed.';
      db.prepare(
        `UPDATE funnel_enrollments
         SET next_send_at=CASE WHEN next_send_at < ? THEN ? ELSE next_send_at END,
             reason=?,
             updated_at=?
         WHERE project_id=? AND lead_id=? AND recipient=lower(trim(?)) AND status='QUEUED' AND created_at<=?`,
      ).run(
        snoozeTarget,
        snoozeTarget,
        snoozeNote,
        now(),
        projectId,
        leadId,
        mail.from_email,
        mail.received_at,
      );
      db.prepare(
        "INSERT INTO outreach_events(project_id,lead_id,outcome,notes,created_by,created_at) VALUES(?,?,'REPLIED',?,'Mailbox',?)",
      ).run(projectId, leadId, 'Incoming message #' + id + ': ' + snoozeNote, now());
      notifyLead(
        db,
        projectId,
        leadId,
        'email',
        returnDate
          ? 'Out-of-office reply received; follow-up snoozed until ' + returnDate
          : 'Out-of-office reply received; follow-up snoozed',
      );
      return null;
    }
    if (heuristic.category === 'UNSUBSCRIBE' && heuristic.auto_suppress) {
      const leadRow = db
        .prepare('SELECT name, assigned_to FROM leads WHERE project_id=? AND id=?')
        .get(projectId, leadId) as { name: string; assigned_to: number | null } | undefined;
      const companyName = leadRow?.name || 'Lead #' + leadId;
      if (
        !isHistoricalUnsubscribe(db, {
          fromEmail: mail.from_email,
          receivedAt: mail.received_at,
          internetMessageId: mail.message_id,
        })
      ) {
        applyReplyUnsubscribe(db, {
          projectId,
          leadId,
          fromEmail: mail.from_email,
          notes: 'Incoming reply #' + id + ': recipient asked not to be emailed again.',
          reason: 'Recipient requested unsubscribe in a reply.',
          actor: 'Mailbox',
          source: 'auto_reply',
          incomingMessageId: id,
          notifyKind: 'email',
          notifyTitle: archived
            ? undefined
            : `${companyName}: asked not to be emailed again. Further emails are blocked.`,
          notifyAccountId: leadRow?.assigned_to ?? undefined,
        });
      } else if (!archived) {
        db.prepare(
          "INSERT INTO outreach_events(project_id,lead_id,outcome,notes,created_by,created_at) VALUES(?,?,'REPLIED',?,'Mailbox',?)",
        ).run(
          projectId,
          leadId,
          'Incoming historical reply #' + id + ' linked without re-applying an older block.',
          now(),
        );
      }
      if (archived) return null;
      return {
        projectId,
        leadId,
        leadName: companyName,
        messageId: id,
        subject: stripPersonal(mail.subject || '').slice(0, 140),
        category: 'UNSUBSCRIBE',
      };
    }
    db.prepare(
      "INSERT INTO outreach_events(project_id,lead_id,outcome,notes,created_by,created_at) VALUES(?,?,'REPLIED',?,'Mailbox',?)",
    ).run(
      projectId,
      leadId,
      'Incoming reply #' + id + ' received. Review the message before choosing an outcome.',
      now(),
    );
    // A historical reply must not reset a newer deliberate outcome or a new campaign.
    db.prepare(
      `UPDATE leads SET outreach_status='REPLIED' WHERE project_id=? AND id=?
      AND outreach_status IN ('NOT_CONTACTED','CONTACTED')
      AND NOT EXISTS(SELECT 1 FROM outreach_events e WHERE e.project_id=? AND e.lead_id=? AND e.outcome!='REPLIED' AND e.created_at>?)`,
    ).run(projectId, leadId, projectId, leadId, mail.received_at);
    advanceStage(db, { projectId, leadId, to: 'REPLIED' });
    // A funnel whose author turned "stop when the lead replies" off keeps going; every other
    // sequence that is still due to reach this address stops.
    const stops = `AND EXISTS (SELECT 1 FROM funnels f WHERE f.id=funnel_enrollments.funnel_id
      AND f.project_id=funnel_enrollments.project_id AND f.stop_on_reply=1)`;
    db.prepare(
      `UPDATE funnel_enrollments SET status='REPLIED',reason='An incoming reply was received.',stop_cause='REPLIED',updated_at=?
      WHERE project_id=? AND lead_id=? AND recipient=? AND status IN ('QUEUED','SENDING') AND created_at<=? ${stops}`,
    ).run(now(), projectId, leadId, mail.from_email, mail.received_at);
    db.prepare(
      `UPDATE funnel_enrollments SET status='STOPPED',reason='Recipient response received.',stop_cause='REPLIED',updated_at=?
      WHERE recipient=? AND status IN ('QUEUED','SENDING') AND created_at<=? ${stops}`,
    ).run(now(), mail.from_email, mail.received_at);
    // "If the lead responds, no further follow-ups": a reply from anyone at the company stops
    // the sequences to the other people there as well, under the same stop-on-reply option.
    db.prepare(
      `UPDATE funnel_enrollments SET status='STOPPED',reason='Someone at this company replied, so the follow-ups stopped.',stop_cause='REPLIED',updated_at=?
      WHERE project_id=? AND lead_id=? AND status IN ('QUEUED','SENDING') AND created_at<=? ${stops}`,
    ).run(now(), projectId, leadId, mail.received_at);
    notifyLead(db, projectId, leadId, 'email', 'New email reply received');
    const leadRow = db
      .prepare('SELECT name FROM leads WHERE project_id=? AND id=?')
      .get(projectId, leadId) as { name: string } | undefined;
    return {
      projectId,
      leadId,
      leadName: leadRow?.name || 'Lead #' + leadId,
      messageId: id,
      subject: stripPersonal(mail.subject || '').slice(0, 140),
      category: heuristic.category || 'REPLY',
    };
  }
  async function runSync(mailboxId: number) {
    const config = stored(mailboxId);
    if (!config || !config.enabled) return { received: 0 };
    const projectId = config.project_id;
    const isProjectArchived = () =>
      Boolean(
        (
          db.prepare('SELECT archived_at FROM projects WHERE id=?').get(projectId) as
            { archived_at: string | null } | undefined
        )?.archived_at,
      );
    if (isProjectArchived()) return { received: 0 };
    const stillAuthorized = () => {
      if (isProjectArchived()) {
        throw new HttpError(409, 'This project is archived. Restore it first.');
      }
      const latest = stored(mailboxId);
      if (!latest || latest.revision !== config.revision)
        throw new HttpError(
          409,
          'Mailbox settings changed during sync. Retry with the current settings.',
        );
      if (
        !db
          .prepare("SELECT 1 FROM accounts WHERE id=? AND active=1 AND role='admin'")
          .get(config.enabled_by)
      )
        throw new HttpError(409, 'An administrator must enable this connection again.');
    };
    // The mailbox is part of the identity, so two mailboxes on one inbox keep separate
    // histories and separate resume points instead of fighting over one cursor.
    const accountKey = hash(
      JSON.stringify([mailboxId, config.host, config.username, config.folder]),
    );
    const cursor = db
      .prepare('SELECT uid_validity,last_uid FROM mailbox_imap_cursors WHERE mailbox_id=?')
      .get(mailboxId) as InboxCursor | undefined;
    try {
      stillAuthorized();
      const batch = await receive(
        { ...config, password: secrets.decrypt(config.password) },
        cursor || null,
      );
      stillAuthorized();
      const synced = db.transaction(() => {
        let received = 0;
        const pendingAlerts: Array<NonNullable<ReturnType<typeof linkedReply>>> = [];
        for (const mail of batch.messages) {
          // UID validity can change during server maintenance. Avoid duplicating the same message/outcome.
          if (
            mail.message_id &&
            db
              .prepare(
                `SELECT 1 FROM incoming_messages
                 WHERE (mailbox_id=? OR (mailbox_id IS NULL AND mailbox_project_id=?))
                   AND internet_message_id=? AND from_email=? AND received_at=? AND subject=?`,
              )
              .get(
                mailboxId,
                projectId,
                mail.message_id,
                mail.from_email,
                mail.received_at,
                mail.subject,
              )
          )
            continue;
          const inserted = db
            .prepare(
              `INSERT OR IGNORE INTO incoming_messages
            (mailbox_project_id,mailbox_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,attachment_count,notice,created_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              projectId,
              mailboxId,
              accountKey,
              batch.uid_validity,
              mail.uid,
              mail.message_id,
              JSON.stringify(mail.references),
              mail.from_email,
              mail.from_name,
              mail.to_email,
              mail.subject,
              mail.body,
              mail.received_at,
              mail.attachment_count,
              mail.notice,
              now(),
            );
          if (!inserted.changes) continue;
          received++;
          // A delivery-failure report is not a reply: it removes the bounced address from
          // every sequence instead, and is filed with the lead it was about.
          if (mail.bounce?.permanent) {
            applyIncomingBounce(db, projectId, Number(inserted.lastInsertRowid), mail, options.clock?.());
            continue;
          }
          // Match an app-generated unpredictable Message-ID AND its original recipient. No guessed contact matching.
          // Stays project-level (not mailbox-level) so forwarded replies to another inbox of the same project match.
          const matches = new Map<
            string,
            { project_id: number; lead_id: number; archived_at: string | null }
          >();
          for (const reference of mail.references) {
            // Only this project's own sent mail can claim the reply: a mailbox must never
            // link a message to a lead in a project it does not belong to.
            const rows = db
              .prepare(
                `SELECT DISTINCT m.project_id,m.lead_id,l.archived_at FROM email_messages m
              JOIN leads l ON l.project_id=m.project_id AND l.id=m.lead_id
              WHERE m.project_id=? AND m.internet_message_id=? AND lower(trim(m.to_email))=? AND m.created_at<=?`,
              )
              .all(projectId, reference, mail.from_email, mail.received_at) as Array<{
              project_id: number;
              lead_id: number;
              archived_at: string | null;
            }>;
            rows.forEach((row) => matches.set(`${row.project_id}:${row.lead_id}`, row));
          }
          if (matches.size === 1) {
            const match = [...matches.values()][0];
            const alert = linkedReply(
              Number(inserted.lastInsertRowid),
              match.project_id,
              match.lead_id,
              mail,
              Boolean(match.archived_at),
            );
            if (alert) pendingAlerts.push(alert);
          }
        }
        db.prepare(
          'INSERT OR REPLACE INTO mailbox_imap_cursors(mailbox_id,project_id,uid_validity,last_uid) VALUES(?,?,?,?)',
        ).run(mailboxId, projectId, batch.uid_validity, batch.last_uid);
        save(mailboxId, { ...config, last_sync: now(), last_error: '' });
        return { received, pendingAlerts };
      })();
      for (const alert of synced.pendingAlerts) options.onReplyAlert?.(alert);
      return { received: synced.received };
    } catch (error) {
      const message =
        error instanceof HttpError
          ? error.message
          : 'Incoming connection failed. Check the IMAP host, account password and provider settings.';
      if (!(error instanceof HttpError))
        // The mailbox keeps that fixed sentence, so without this a provider failing every
        // poll leaves no diagnostic at all. Only the discriminator is logged: a transport
        // error carries the host, the account, the password and the message with it.
        console.error(
          '[mail] Incoming sync failed for project ' + projectId + ':',
          (error as { code?: string; name?: string })?.code ||
            (error as { name?: string })?.name ||
            'UnknownError',
        );
      if (stored(mailboxId)?.revision === config.revision)
        save(mailboxId, { ...config, last_error: message });
      throw new HttpError(error instanceof HttpError ? error.status : 502, message);
    }
  }
  function syncMailbox(mailboxId: number) {
    const inflight = running.get(mailboxId);
    if (inflight) return inflight.promise;
    const config = stored(mailboxId);
    if (!config) return Promise.resolve({ received: 0 });
    const started = runSync(mailboxId).finally(() => running.delete(mailboxId));
    running.set(mailboxId, { projectId: config.project_id, promise: started });
    return started;
  }
  /** Legacy alias: polls the project's primary mailbox (lowest id). */
  function sync(projectId: number) {
    const primary = primaryMailboxId(db, projectId);
    return primary === null ? Promise.resolve({ received: 0 }) : syncMailbox(primary);
  }
  /**
   * Polls every enabled mailbox across all projects. One failing provider is reported
   * and skipped rather than stopping the rest of the project or workspace.
   */
  async function syncAll() {
    const mailboxes = db
      .prepare(
        `SELECT m.id, m.project_id FROM mailboxes m
         JOIN projects p ON p.id=m.project_id
         WHERE m.imap_enabled=1 AND p.archived_at IS NULL
         ORDER BY m.project_id, m.id`,
      )
      .all() as Array<{ id: number; project_id: number }>;
    let received = 0;
    const failures: string[] = [];
    for (const { id, project_id } of mailboxes)
      try {
        received += (
          await tracedJob(db, { name: 'mail-sync', project: project_id }, () => syncMailbox(id))
        ).received;
      } catch (error) {
        failures.push(
          'project ' + project_id + ': ' + (error instanceof Error ? error.message : 'sync failed'),
        );
      }
    advanceMailboxCooldowns(db, options.clock?.() ?? Date.now());
    return { received, failures };
  }
  async function updateIncomingSettings(
    project: Project,
    mailboxId: number,
    rawBody: unknown,
    user: User,
  ): Promise<IncomingSettings> {
    const input = settingsSchema.parse(rawBody);
    const current = stored(mailboxId);
    if (!current || current.project_id !== project.id)
      throw new HttpError(404, 'Mailbox not found.');
    if (input.revision !== current.revision)
      throw new HttpError(409, 'Mailbox settings changed. Reload before saving.');
    const host = input.host.toLowerCase();
    if (
      (host !== current.host || input.username !== current.username) &&
      current.password &&
      !input.password &&
      !input.clear_password
    )
      throw new HttpError(400, 'Enter a new password when changing the host or account.');
    const password = input.clear_password
      ? ''
      : input.password
        ? secrets.encrypt(input.password)
        : current.password;
    if (input.enabled && (!host || !input.username || !password))
      throw new HttpError(
        400,
        'Enter the IMAP host, username and password before enabling incoming mail.',
      );
    if (host) await resolveMailHost(host);
    if (stored(mailboxId)?.revision !== current.revision)
      throw new HttpError(409, 'Mailbox settings changed. Reload before saving.');
    if (!db.prepare("SELECT 1 FROM accounts WHERE id=? AND active=1 AND role='admin'").get(user.id))
      throw new HttpError(403, 'Administrator access required.');
    // A UID cursor belongs to one account and folder. Resuming a different inbox at that
    // UID would silently skip every message below it, so repointing starts clean.
    if (
      host !== current.host ||
      input.username !== current.username ||
      input.folder !== current.folder
    )
      db.prepare('DELETE FROM mailbox_imap_cursors WHERE mailbox_id=?').run(mailboxId);
    save(mailboxId, {
      mailbox_id: mailboxId,
      project_id: project.id,
      host,
      username: input.username,
      folder: input.folder,
      password,
      enabled: input.enabled,
      enabled_by: user.id,
      revision: current.revision + 1,
      last_sync: '',
      last_error: '',
    });
    audit(
      db,
      project.id,
      user.name,
      'mailbox.incoming_settings',
      input.enabled ? 'Incoming sync enabled.' : 'Incoming sync disabled.',
    );
    return publicSettingsForMailbox(mailboxId);
  }
  function install(app: Express) {
    const base = '/api/projects/:projectId/mailbox';
    const owner = (req: Request) => getProject(db, positiveId(req.params.projectId), req.user);
    // Deprecated alias for the project's primary mailbox (lowest id); remove in Phase 6.
    app.get(base + '/settings', adminOnly, (req, res) =>
      res.json(publicSettingsForProject(owner(req).id)),
    );
    // Deprecated alias for the project's primary mailbox (lowest id); remove in Phase 6.
    app.put(base + '/settings', adminOnly, async (req, res) => {
      const project = owner(req);
      const mailboxId = ensurePrimaryMailbox(db, project.id, req.user.name);
      res.json(await updateIncomingSettings(project, mailboxId, req.body, req.user));
    });
    // Deprecated alias for the project's primary mailbox (lowest id); remove in Phase 6.
    app.post(base + '/sync', adminOnly, async (req, res) => {
      const project = owner(req);
      const primary = primaryMailboxId(db, project.id);
      if (primary === null || !stored(primary)?.enabled)
        throw new HttpError(409, 'Enable incoming mail for this project first.');
      const result = await syncMailbox(primary);
      if (
        !db
          .prepare("SELECT 1 FROM accounts WHERE id=? AND active=1 AND role='admin'")
          .get(req.user.id)
      )
        throw new HttpError(403, 'Administrator access required.');
      res.json(result);
    });
    app.get(base, adminOnly, (req, res) => {
      const project = owner(req);
      const folder = z
        .enum(['inbox', 'outbox', 'sent', 'drafts'])
        .parse(req.query.folder || 'inbox');
      const page = z.coerce
        .number()
        .int()
        .min(1)
        .max(100000)
        .parse(req.query.page || 1);
      const query = z
        .string()
        .max(200)
        .parse(req.query.q || '')
        .toLowerCase();
      const mailboxId = req.query.mailbox_id ? positiveId(req.query.mailbox_id) : null;
      if (mailboxId !== null) {
        if (
          !db
            .prepare('SELECT 1 FROM mailboxes WHERE id=? AND project_id=?')
            .get(mailboxId, project.id)
        )
          throw new HttpError(404, 'Mailbox not found.');
      }
      const mbFilterI = mailboxId !== null ? ` AND i.mailbox_id=${mailboxId}` : '';
      const mbFilterM = mailboxId !== null ? ` AND m.mailbox_id=${mailboxId}` : '';
      // Emails sent before a mailbox changed its address stay on record but out of the way.
      const ownAddresses = (
        db
          .prepare(
            "SELECT DISTINCT lower(trim(from_email)) AS address FROM mailboxes WHERE project_id=? AND trim(coalesce(from_email,''))!=''",
          )
          .all(project.id) as { address: string }[]
      ).map((row) => "'" + row.address.replaceAll("'", "''") + "'");
      const isOwn = ownAddresses.length
        ? `lower(trim(coalesce(m.from_email,''))) IN ('',${ownAddresses.join(',')})`
        : '1=1';
      const outgoing = folder === 'sent' || folder === 'outbox';
      const currentM = outgoing && req.query.earlier === '1' ? '' : ` AND ${isOwn}`;
      const mbFilterE = mailboxId !== null ? ` AND e.mailbox_id=${mailboxId}` : '';
      const sql: Record<MailFolder, string> = {
        inbox: `SELECT i.id,'incoming' AS kind,i.project_id,i.lead_id,l.name AS company,i.from_email AS address,
          i.subject,i.body,CASE WHEN i.read_at IS NULL THEN 'UNREAD' ELSE 'READ' END AS status,
          i.received_at AS timestamp,i.notice FROM incoming_messages i LEFT JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
          WHERE i.mailbox_project_id=${project.id}${mbFilterI}`,
        sent: `SELECT m.id,'outgoing' AS kind,m.project_id,m.lead_id,l.name AS company,m.to_email AS address,
          m.subject,m.body,m.status,m.created_at AS timestamp,m.error AS notice FROM email_messages m
          JOIN leads l ON l.project_id=m.project_id AND l.id=m.lead_id WHERE m.status='SENT' AND m.project_id=${project.id}${mbFilterM}${currentM}`,
        outbox: `SELECT m.id,'outgoing' AS kind,m.project_id,m.lead_id,l.name AS company,m.to_email AS address,
          m.subject,m.body,COALESCE(d.status,m.status) AS status,m.created_at AS timestamp,m.error AS notice
          FROM email_messages m JOIN leads l ON l.project_id=m.project_id AND l.id=m.lead_id
          LEFT JOIN email_deliveries d ON d.project_id=m.project_id AND d.lead_id=m.lead_id AND d.message_id=m.id WHERE m.status!='SENT' AND m.project_id=${project.id}${mbFilterM}${currentM}
          UNION ALL SELECT e.id,'queue',e.project_id,e.lead_id,l.name,e.recipient,f.name,'',
          CASE WHEN f.status='ACTIVE' THEN e.status ELSE f.status END,
          strftime('%Y-%m-%dT%H:%M:%fZ',e.next_send_at/1000.0,'unixepoch'),e.reason
          FROM funnel_enrollments e JOIN funnels f ON f.project_id=e.project_id AND f.id=e.funnel_id
          JOIN leads l ON l.project_id=e.project_id AND l.id=e.lead_id WHERE e.status='QUEUED' AND e.project_id=${project.id}${mbFilterE}`,
        drafts: `SELECT d.lead_id AS id,'draft' AS kind,d.project_id,d.lead_id,l.name AS company,
          json_extract(d.document_json,'$.to') AS address,json_extract(d.document_json,'$.subject') AS subject,
          '' AS body,'DRAFT' AS status,d.updated_at AS timestamp,'' AS notice FROM email_drafts d
          JOIN leads l ON l.project_id=d.project_id AND l.id=d.lead_id
          WHERE d.account_id=${req.user.id} AND d.project_id=${project.id}`,
      };
      const order: Record<MailFolder, string> = {
        inbox: 'id DESC',
        sent: 'id DESC',
        outbox: 'timestamp DESC,id DESC',
        drafts: 'timestamp DESC,id DESC',
      };
      const totals: Record<MailFolder, [string, number[]]> = {
        inbox:
          mailboxId !== null
            ? [
                'SELECT count(*) AS n FROM incoming_messages WHERE mailbox_project_id=? AND mailbox_id=?',
                [project.id, mailboxId],
              ]
            : [
                'SELECT count(*) AS n FROM incoming_messages WHERE mailbox_project_id=?',
                [project.id],
              ],
        sent:
          mailboxId !== null
            ? [
                `SELECT count(*) AS n FROM email_messages m WHERE project_id=? AND status='SENT' AND mailbox_id=?${currentM}`,
                [project.id, mailboxId],
              ]
            : [
                `SELECT count(*) AS n FROM email_messages m WHERE project_id=? AND status='SENT'${currentM}`,
                [project.id],
              ],
        outbox:
          mailboxId !== null
            ? [
                `SELECT (SELECT count(*) FROM email_messages m WHERE project_id=? AND status!='SENT' AND mailbox_id=?${currentM})
                  +(SELECT count(*) FROM funnel_enrollments WHERE project_id=? AND status='QUEUED' AND mailbox_id=?) AS n`,
                [project.id, mailboxId, project.id, mailboxId],
              ]
            : [
                `SELECT (SELECT count(*) FROM email_messages m WHERE project_id=? AND status!='SENT'${currentM})
                  +(SELECT count(*) FROM funnel_enrollments WHERE project_id=? AND status='QUEUED') AS n`,
                [project.id, project.id],
              ],
        drafts: [
          'SELECT count(*) AS n FROM email_drafts WHERE project_id=? AND account_id=?',
          [project.id, req.user.id],
        ],
      };
      const counts = Object.fromEntries(
        Object.entries(totals).map(([key, [count, values]]) => [
          key,
          (db.prepare(count).get(...values) as { n: number }).n,
        ]),
      ) as Record<MailFolder, number>;
      const filtered = ` FROM (${sql[folder]}) WHERE instr(lower(coalesce(subject,'')||' '||coalesce(company,'')||' '||address),?)>0`;
      const items = db
        .prepare('SELECT *' + filtered + ' ORDER BY ' + order[folder] + ' LIMIT 30 OFFSET ?')
        .all(query, (page - 1) * 30) as MailRow[];
      const earlier = outgoing
        ? (
            db
              .prepare(
                `SELECT count(*) AS n FROM email_messages m WHERE m.project_id=? AND m.status${folder === 'sent' ? '=' : '!='}'SENT'${mbFilterM} AND NOT (${isOwn})`,
              )
              .get(project.id) as { n: number }
          ).n
        : 0;
      res.json({
        items,
        counts,
        earlier,
        total: query
          ? (db.prepare('SELECT count(*) AS n' + filtered).get(query) as { n: number }).n
          : counts[folder],
        incoming:
          mailboxId !== null
            ? publicSettingsForMailbox(mailboxId)
            : publicSettingsForProject(project.id),
        outgoing_configured: hasConfiguredMailbox(db, project.id, mailboxId),
      });
    });
    app.post(base + '/incoming/:id/read', adminOnly, (req, res) => {
      const project = owner(req);
      if (
        !db
          .prepare(
            'UPDATE incoming_messages SET read_at=COALESCE(read_at,?) WHERE id=? AND mailbox_project_id=?',
          )
          .run(now(), positiveId(req.params.id), project.id).changes
      )
        throw new HttpError(404, 'Message not found.');
      res.json({ ok: true });
    });
    app.post(base + '/incoming/:id/link', adminOnly, (req, res) => {
      const project = owner(req);
      const input = z.object({ lead_id: z.number().int().positive() }).strict().parse(req.body);
      // The lead must live in the project whose mailbox received the message: linking is
      // never a way to move mail across the project boundary.
      requireLead(project.id, input.lead_id, req.user);
      const id = positiveId(req.params.id);
      const mail = db
        .prepare(
          'SELECT from_email,received_at,subject,body,project_id,internet_message_id AS message_id FROM incoming_messages WHERE id=? AND mailbox_project_id=?',
        )
        .get(id, project.id) as
        | {
            from_email: string;
            received_at: string;
            subject: string;
            body: string;
            project_id: number | null;
            message_id: string;
          }
        | undefined;
      if (!mail) throw new HttpError(404, 'Message not found.');
      if (mail.project_id !== null) throw new HttpError(409, 'This message is already linked.');
      const alert = db.transaction(() => {
        outreachEventLead(db, project.id, input.lead_id);
        return linkedReply(id, project.id, input.lead_id, mail);
      })();
      if (alert) options.onReplyAlert?.(alert);
      res.json({ ok: true });
    });
    app.get('/api/projects/:projectId/leads/:leadId/incoming', (req, res) => {
      const projectId = positiveId(req.params.projectId),
        leadId = positiveId(req.params.leadId);
      requireLead(projectId, leadId, req.user);
      const before = z.coerce
        .number()
        .int()
        .positive()
        .parse(req.query.before || Number.MAX_SAFE_INTEGER);
      res.json(
        db
          .prepare(
            `SELECT ${incomingColumns} FROM incoming_messages i
        JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
        WHERE i.project_id=? AND i.lead_id=? AND i.id<? ORDER BY i.id DESC LIMIT 30`,
          )
          .all(projectId, leadId, before),
      );
    });
    const aiLimit = rateLimit({
      windowMs: 15 * 60_000,
      limit: 30,
      keyGenerator: (req) => String(req.user.id),
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'AI reply assistant limit reached. Please retry in 15 minutes.' },
    });
    const requireIncomingMessage = (
      projectId: number,
      leadId: number,
      messageId: number,
      user: User,
    ) => {
      const project = getProject(db, projectId, user);
      const lead = db
        .prepare('SELECT * FROM leads WHERE project_id=? AND id=?')
        .get(project.id, leadId) as Lead | undefined;
      if (!lead) throw new HttpError(404, 'Lead not found in this project.');
      const message = db
        .prepare(
          `SELECT ${incomingColumns} FROM incoming_messages i
           JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
           WHERE i.id=? AND i.project_id=? AND i.lead_id=?`,
        )
        .get(messageId, project.id, lead.id) as IncomingMessage | undefined;
      if (!message) throw new HttpError(404, 'Incoming reply not found for this lead.');
      return { project, lead, message };
    };
    app.post(
      '/api/projects/:projectId/leads/:leadId/incoming/:messageId/analyze',
      aiLimit,
      async (req, res) => {
        const projectId = positiveId(req.params.projectId);
        const leadId = positiveId(req.params.leadId);
        const messageId = positiveId(req.params.messageId);
        const { project, lead, message } = requireIncomingMessage(
          projectId,
          leadId,
          messageId,
          req.user,
        );
        // A person's explicit classification wins: AI never overwrites a category set by a person.
        if (message.reply_category_by != null && message.reply_category) {
          res.json(message);
          return;
        }
        const result = await classifyReplyWithAi(
          {
            generate: meteredGenerate(db, callAi, {
              op: 'reply',
              feature: 'reply_classification',
              task: 'screening',
              projectId,
              leadId,
              actor: req.user.name,
            }),
            aiConfig: projectConfig(db, secrets, 'screening', projectId, 'reply'),
          },
          {
            privacy: providerPrivacy(db, lead),
            subject: message.subject,
            body: message.body,
            received_at: message.received_at,
            company: lead.name,
            project_name: project.name,
          },
        );
        db.prepare(
          `UPDATE incoming_messages
           SET reply_category=?,reply_summary=?,ooo_return_date=?
           WHERE id=? AND project_id=? AND lead_id=? AND reply_category_by IS NULL`,
        ).run(
          result.category,
          result.summary,
          result.ooo_return_date,
          message.id,
          project.id,
          lead.id,
        );
        const updated = db
          .prepare(
            `SELECT ${incomingColumns} FROM incoming_messages i
             JOIN leads l ON l.project_id=i.project_id AND l.id=i.lead_id
             WHERE i.id=? AND i.project_id=? AND i.lead_id=?`,
          )
          .get(message.id, project.id, lead.id) as IncomingMessage;
        res.json(updated);
      },
    );
    app.post(
      '/api/projects/:projectId/leads/:leadId/incoming/:messageId/suggest-reply',
      aiLimit,
      async (req, res) => {
        const projectId = positiveId(req.params.projectId);
        const leadId = positiveId(req.params.leadId);
        const messageId = positiveId(req.params.messageId);
        const { project, lead, message } = requireIncomingMessage(
          projectId,
          leadId,
          messageId,
          req.user,
        );
        const qual = currentQualificationContext(db, lead);
        const projectMail = getProjectMailSettings(db, project.id);
        let rubricSummary = project.rubric?.summary || '';
        if (project.active_version) {
          const snapRow = db
            .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
            .get(project.id, project.active_version) as { snapshot_json: string } | undefined;
          if (snapRow) {
            try {
              const snap = JSON.parse(snapRow.snapshot_json) as { rubric?: { summary?: string } };
              if (snap?.rubric?.summary) rubricSummary = snap.rubric.summary;
            } catch {
              // Fall back to project.rubric summary when snapshot JSON is unreadable.
            }
          }
        }
        const brandId = leadEffectiveBrandId(db, lead);
        const voiceKit = readBrandVoiceKit(db, brandId);
        const verifiedFacts = verifiedFactsForLead(db, project, lead);
        const draft = await suggestReplyWithAi(
          {
            generate: meteredGenerate(db, callAi, {
              op: 'reply',
              feature: 'drafts',
              task: 'writing',
              projectId,
              leadId,
              actor: req.user.name,
            }),
            aiConfig: projectConfig(db, secrets, 'writing', projectId, 'reply'),
          },
          {
            privacy: providerPrivacy(db, lead),
            inbound_subject: message.subject,
            inbound_body: message.body,
            reply_category: message.reply_category || '',
            project: {
              name: project.name,
              description: project.description,
              summary: rubricSummary,
            },
            company: {
              name: lead.name,
              industry: lead.industry,
              country: lead.country,
              city: lead.city,
              website: lead.website,
            },
            contact_role: lead.contact_role,
            why_qualified: qual.why_qualified,
            best_service: qual.best_service,
            booking_link: projectMail.booking_link || '',
            brand_voice_kit: voiceKit,
            verified_facts: verifiedFacts,
          },
        );
        recordGeneration(
          db,
          project.id,
          lead.id,
          req.user.id,
          'suggest-reply',
          { body: draft.reply },
          draft.voice_flags,
        );
        res.json(draft);
      },
    );
  }
  /** A poll in flight for any mailbox of this project (project deletion waits for it). */
  const syncing = (projectId: number) =>
    [...running.values()].some((entry) => entry.projectId === projectId);
  const syncingMailbox = (mailboxId: number) => running.has(mailboxId);
  return {
    install,
    sync,
    syncMailbox,
    syncAll,
    syncing,
    syncingMailbox,
    sharedWith,
    publicSettingsForMailbox,
    updateIncomingSettings,
    isIncomingEnabled: (mailboxId: number) => Boolean(stored(mailboxId)?.enabled),
  };
}
