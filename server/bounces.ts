import { audit, now, type DB } from './database';
import { BOUNCE_RECENT_META_KEY } from './mailbox-schema';
import { readSendingPolicy, type SendingPolicy } from './sending-policy';
import { notifyLead } from './workspace';
import type { MailboxBouncePublic } from '../shared/mailbox';

/**
 * A delivery-status notification, read from the raw message. Only a permanent failure (a 5.x.x
 * status, or an unmistakable "address not found" from a mailer daemon) counts as a bounce; a
 * delayed or temporary report changes nothing.
 */
export interface BounceReport {
  permanent: boolean;
  /** Final-Recipient addresses the report says failed permanently. */
  recipients: string[];
  /** Every address the report mentions, for a report that is not in the standard format. */
  mentioned: string[];
  /** Message-IDs of the returned original, which is how a report is tied to our own mail. */
  original_message_ids: string[];
  status: string;
}
const daemon = /^(mailer-daemon|mailerdaemon|mail-daemon|postmaster)@/i;

/**
 * The leads whose mail reached an address (the one `?` parameter) other than through a
 * researched contact's own sequence. A primary-contact sequence may mail other addresses through
 * a step's own To, so it answers for them; a contact's sequence, or an email
 * written to a picked contact, only ever mails that contact, so what it sent says nothing about the lead's other sequences.
 */
export const primaryMailTo = (statuses: string) =>
  `SELECT d.lead_id FROM email_deliveries d WHERE d.recipient=? AND d.status IN (${statuses})
    AND d.contact_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM funnel_enrollments c WHERE c.contact_id IS NOT NULL
      AND d.delivery_key LIKE 'funnel:' || c.id || ':%')`;
const addressPattern = /[a-z0-9._%+'-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24}/gi;

export function detectBounce(
  source: string,
  mail: { from_email: string; subject: string },
): BounceReport | undefined {
  const text = source.slice(0, 600_000);
  const split = /\r?\n\r?\n/.exec(text);
  const head = split ? text.slice(0, split.index) : text;
  const body = split ? text.slice(split.index) : '';
  const unfolded = head.replace(/\r?\n[ \t]+/g, ' ');
  const report =
    /^content-type:\s*multipart\/report\b[^\n]*report-type\s*=\s*"?delivery-status/im.test(
      unfolded,
    );
  if (!report && !daemon.test(mail.from_email)) return;
  const recipients = new Set<string>();
  let permanent = false;
  let structured = false;
  let status = '';
  // One block per recipient in the delivery-status part, separated by blank lines.
  for (const block of body.split(/\r?\n[ \t]*\r?\n/)) {
    const final = /^final-recipient:\s*rfc822\s*;\s*<?([^\s<>;]+@[^\s<>;]+?)>?\s*$/im.exec(block);
    if (!final) continue;
    structured = true;
    const action = /^action:\s*([a-z]+)/im.exec(block)?.[1].toLowerCase();
    const code = /^status:\s*([245])\.(\d{1,3})\.(\d{1,3})/im.exec(block);
    const diagnostic = /^diagnostic-code:[^\n]*\b(5\d\d)\b/im.test(block);
    if (action === 'failed' && (code ? code[1] === '5' : diagnostic)) {
      recipients.add(final[1].toLowerCase());
      permanent = true;
      status ||= code ? code[1] + '.' + code[2] + '.' + code[3] : '5xx';
    }
  }
  if (!structured && daemon.test(mail.from_email)) {
    // A non-standard report from a mailer daemon: permanent only when it says so in words and
    // carries a permanent SMTP code. It is still tied to our mail by its Message-ID later. A
    // standard report that only says "delayed" is taken at its word instead.
    const code = /\b(5\.\d{1,3}\.\d{1,3})\b|\b(55[0-4])\b/.exec(body);
    if (
      code &&
      /undeliver|could not be delivered|delivery (?:has )?failed|address not found|user unknown|no such user|does not exist|mailbox unavailable|recipient rejected/i.test(
        mail.subject + '\n' + body,
      )
    ) {
      permanent = true;
      status = code[1] || code[2];
    }
  }
  const originals = new Set<string>();
  for (const match of body.matchAll(/^message-id:\s*(<[^<>\s]{1,250}>)/gim))
    originals.add(match[1]);
  // Addresses in the explanation only: the returned original below it repeats the lead's own To
  // header even when the address that failed was the copy recipient.
  const returned =
    /^(?:content-type:\s*(?:message\/rfc822|text\/rfc822-headers)|received:|return-path:|message-id:|from:\s)/im.exec(
      body,
    );
  const explanation = returned ? body.slice(0, returned.index) : body;
  const mentioned = new Set<string>();
  for (const match of explanation.slice(0, 200_000).matchAll(addressPattern)) {
    mentioned.add(match[0].toLowerCase());
    if (mentioned.size >= 200) break;
  }
  return {
    permanent,
    recipients: [...recipients],
    mentioned: [...mentioned],
    original_message_ids: [...originals].slice(0, 30),
    status,
  };
}

/**
 * Computes a mailbox's rolling-window bounce rate, respecting `health_reset_at` (set on Resume).
 * An SMTP-refused send is recorded as a `BLOCKED` delivery (not `SENT`), so distinct refused
 * recipients are added to the denominator: `rate = bounced / (sent + refused)`.
 */
export function mailboxBounceRate(
  db: DB,
  mailboxId: number,
  nowMs: number,
  policy: Pick<SendingPolicy, 'bounce_window_days' | 'bounce_min_sample'>,
  healthResetAt?: string,
): MailboxBouncePublic {
  let resetAt = healthResetAt;
  if (resetAt === undefined) {
    const mb = db
      .prepare('SELECT health_reset_at FROM mailboxes WHERE id=?')
      .get(mailboxId) as { health_reset_at: string } | undefined;
    resetAt = mb?.health_reset_at || '';
  }
  const windowStartMs = nowMs - policy.bounce_window_days * 86_400_000;
  const parsedReset = resetAt ? Date.parse(resetAt) : NaN;
  const fromMs = Number.isFinite(parsedReset) ? Math.max(windowStartMs, parsedReset) : windowStartMs;
  const fromIso = new Date(fromMs).toISOString();
  const row = db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM email_deliveries d
           WHERE d.mailbox_id=? AND d.status IN ('SENT','UNKNOWN') AND d.started_at>=?) AS sent,
        (SELECT COUNT(DISTINCT b.recipient) FROM email_bounces b
           WHERE b.mailbox_id=? AND b.created_at>=?) AS bounced,
        (SELECT COUNT(DISTINCT b.recipient) FROM email_bounces b
           WHERE b.mailbox_id=? AND b.source='SMTP' AND b.created_at>=?) AS refused`,
    )
    .get(mailboxId, fromMs, mailboxId, fromIso, mailboxId, fromIso) as {
    sent: number;
    bounced: number;
    refused: number;
  };
  const total = row.sent + row.refused;
  const bounced = row.bounced;
  const ratePercent = total > 0 ? Math.round((bounced / total) * 1000) / 10 : 0;
  return {
    sent: total,
    bounced,
    rate_percent: ratePercent,
    window_days: policy.bounce_window_days,
    min_sample: policy.bounce_min_sample,
    enough_sample: total >= policy.bounce_min_sample,
  };
}

/**
 * How many of a mailbox's most recent emails bounced, counted from its last Resume. It follows the
 * emails, not the reports: a late report about an email no longer among the most recent ones does
 * not count. Each person counts once, and an address refused at send time counts as sent, as in
 * `mailboxBounceRate`. Bounces from before this rule went live are left out.
 */
export function recentBounces(
  db: DB,
  mailboxId: number,
  policy: Pick<SendingPolicy, 'bounce_recent_window'>,
  healthResetAt: string,
): { sent: number; bounced: number } {
  const parsedReset = healthResetAt ? Date.parse(healthResetAt) : NaN;
  const resetMs = Number.isFinite(parsedReset) ? parsedReset : 0;
  const liveFrom =
    (db.prepare('SELECT value FROM meta WHERE key=?').pluck().get(BOUNCE_RECENT_META_KEY) as
      | string
      | undefined) || '';
  const resetIso = new Date(resetMs).toISOString();
  return db
    .prepare(
      `SELECT COUNT(*) AS sent, COUNT(DISTINCT CASE WHEN EXISTS (
          SELECT 1 FROM email_bounces b
          WHERE b.recipient=recent.recipient AND b.mailbox_id=? AND b.created_at>=?
        ) THEN recent.recipient END) AS bounced
       FROM (
         SELECT d.recipient FROM email_deliveries d
         WHERE d.mailbox_id=? AND d.started_at>=? AND (
           d.status IN ('SENT','UNKNOWN') OR (d.status='BLOCKED' AND EXISTS (
             SELECT 1 FROM email_bounces b
             WHERE b.recipient=d.recipient AND b.mailbox_id=d.mailbox_id AND b.source='SMTP'
           ))
         )
         ORDER BY d.started_at DESC, d.id DESC LIMIT ?
       ) recent`,
    )
    .get(
      mailboxId,
      liveFrom > resetIso ? liveFrom : resetIso,
      mailboxId,
      resetMs,
      policy.bounce_recent_window,
    ) as { sent: number; bounced: number };
}

/**
 * Pauses a mailbox when either bounce rule is met: its rate over the rolling window is above the
 * workspace's threshold with at least the minimum sample, or too many of its most recent emails
 * bounced, however few it has sent. Idempotent: calling again on an already-paused mailbox does
 * not rewrite `paused_at` or write another audit row.
 */
export function evaluateMailboxHealth(
  db: DB,
  mailboxId: number,
  nowMs: number,
): { paused: boolean; detail?: string } {
  const row = db
    .prepare(
      'SELECT id, project_id, from_email, paused_at, health_reset_at, auto_resumed_at FROM mailboxes WHERE id=?',
    )
    .get(mailboxId) as
    | {
        id: number;
        project_id: number;
        from_email: string;
        paused_at: string | null;
        health_reset_at: string;
        auto_resumed_at: string | null;
      }
    | undefined;
  if (!row || row.paused_at !== null) return { paused: false };

  const policy = readSendingPolicy(db);
  const stats = mailboxBounceRate(db, mailboxId, nowMs, policy, row.health_reset_at);
  let reason: 'BOUNCE_RATE' | 'BOUNCE_RECENT' | 'BOUNCE_REPEAT';
  let detail: string;
  // Strictly above bounce_pause_percent (exact scaled integer comparison to avoid float drift).
  if (
    stats.enough_sample &&
    stats.sent > 0 &&
    stats.bounced * 10_000 > Math.round(policy.bounce_pause_percent * 100) * stats.sent
  ) {
    const pct = ((stats.bounced / stats.sent) * 100).toFixed(1);
    const bounceWord = stats.bounced === 1 ? 'bounce' : 'bounces';
    const dayWord = policy.bounce_window_days === 1 ? 'day' : 'days';
    reason = 'BOUNCE_RATE';
    detail = `${stats.bounced} ${bounceWord} in ${stats.sent} emails (${pct}%) over the last ${policy.bounce_window_days} ${dayWord}`;
  } else {
    const recent = recentBounces(db, mailboxId, policy, row.health_reset_at);
    if (recent.bounced < policy.bounce_recent_limit) return { paused: false };
    reason = 'BOUNCE_RECENT';
    detail =
      recent.sent === 1
        ? 'The last email bounced'
        : `${recent.bounced} of the last ${recent.sent} emails bounced`;
  }
  const when = new Date(nowMs).toISOString();
  const repeated =
    row.auto_resumed_at !== null &&
    nowMs - Date.parse(row.auto_resumed_at) < policy.repeat_pause_days * 86_400_000;
  const until = repeated ? null : new Date(nowMs + policy.cooldown_hours * 3_600_000).toISOString();
  if (repeated) {
    reason = 'BOUNCE_REPEAT';
    detail = 'Paused again after cooldown, check the list or the mailbox';
  }
  const updated = db
    .prepare(
      `UPDATE mailboxes SET paused_at=?, pause_reason=?, pause_detail=?, cooldown_until=?,
         restart_level=NULL, restart_since=NULL
       WHERE id=? AND paused_at IS NULL`,
    )
    .run(when, reason, detail, until, mailboxId);
  if (updated.changes > 0) {
    audit(
      db,
      row.project_id,
      'Mailbox',
      'mailbox.auto_paused',
      (row.from_email || 'Mailbox #' + row.id) +
        ': ' +
        detail +
        (until ? '. Cooling down until ' + until : ''),
    );
    return { paused: true, detail };
  }
  return { paused: false };
}

/** Run after inbox polling, including for send-only mailboxes. Only timed bounce pauses expire. */
export function advanceMailboxCooldowns(db: DB, nowMs: number) {
  const nowIso = new Date(nowMs).toISOString();
  const day = 86_400_000;
  db.transaction(() => {
    const due = db.prepare(
      `SELECT m.id, m.project_id, m.from_email, m.restart_level, m.restart_since
       FROM mailboxes m JOIN projects p ON p.id=m.project_id
       WHERE p.archived_at IS NULL AND m.active=1
         AND m.spf_status<>'fail' AND m.dkim_status<>'fail' AND m.dmarc_status<>'fail'
         AND ((m.paused_at IS NOT NULL AND m.pause_reason IN ('BOUNCE_RATE','BOUNCE_RECENT')
               AND m.cooldown_until<=?)
           OR (m.paused_at IS NULL AND m.restart_level IS NOT NULL AND m.restart_since<=?))`,
    ).all(nowIso, new Date(nowMs - day).toISOString()) as Array<{
      id: number;
      project_id: number;
      from_email: string;
      restart_level: number | null;
      restart_since: string | null;
    }>;
    if (!due.length) return;
    const { restart_steps } = readSendingPolicy(db);
    for (const row of due) {
      const name = row.from_email || 'Mailbox #' + row.id;
      if (row.restart_level === null) {
        // Start the first full day at the actual resume time, even after downtime.
        // Keep pause_detail for the restart notice until the final step.
        db.prepare(
          `UPDATE mailboxes SET paused_at=NULL, pause_reason='', cooldown_until=NULL,
             health_reset_at=?, auto_resumed_at=?, restart_level=?, restart_since=?
           WHERE id=? AND project_id=?`,
        ).run(nowIso, nowIso, restart_steps[0], nowIso, row.id, row.project_id);
        audit(db, row.project_id, 'Mailbox', 'mailbox.auto_resumed',
          `${name} resumed at ${restart_steps[0]}% of its daily cap.`);
        continue;
      }
      // Catch up elapsed days without compounding scheduler delays. A policy edit
      // takes effect at the next step and never lowers an ongoing restart.
      let since = Date.parse(row.restart_since!);
      for (const percent of restart_steps) {
        if (percent <= row.restart_level) continue;
        since += day;
        if (since > nowMs) break;
        const done = percent === 100;
        db.prepare(
          `UPDATE mailboxes SET restart_level=?, restart_since=?,
             pause_detail=CASE WHEN ? THEN '' ELSE pause_detail END
           WHERE id=? AND project_id=?`,
        ).run(done ? null : percent, done ? null : new Date(since).toISOString(),
          Number(done), row.id, row.project_id);
        audit(db, row.project_id, 'Mailbox', 'mailbox.restart_step',
          `${name} reached ${percent}% of its daily cap.`);
      }
    }
  }).immediate();
}

/**
 * Records a permanent bounce. The address is suppressed workspace-wide like an opt-out, every
 * sequence still due to reach it stops, and the lead's outreach shows it bounced. The lead's
 * qualification is untouched, and nothing is deleted.
 */
export function recordBounce(
  db: DB,
  bounce: {
    recipient: string;
    projectId: number | null;
    leadId: number | null;
    mailboxId?: number | null;
    source: 'SMTP' | 'DSN';
    status: string;
  },
  nowMs?: number,
) {
  const recipient = bounce.recipient.trim().toLowerCase();
  const effectiveNowMs = nowMs ?? Date.now();
  const when = nowMs !== undefined ? new Date(nowMs).toISOString() : now();
  const mailboxId = bounce.mailboxId ?? null;
  db.transaction(() => {
    db.prepare(
      'INSERT INTO email_bounces (recipient,project_id,lead_id,mailbox_id,source,status_code,created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(
      recipient,
      bounce.projectId,
      bounce.leadId,
      mailboxId,
      bounce.source,
      bounce.status.slice(0, 20),
      when,
    );
    db.prepare(
      "INSERT OR IGNORE INTO email_suppressions (recipient,reason,created_at,source) VALUES (?,?,?,'bounce')",
    ).run(
      recipient,
      'Email bounced: the receiving server rejected this address permanently.',
      when,
    );
    // The same rule an opt-out follows: sequences keyed to the address, and any sequence that
    // already mailed it through a step with its own To. A bounce is about one address, so the
    // sequences to the other people researched at the company keep running.
    db.prepare(
      `UPDATE funnel_enrollments SET status='STOPPED',stop_cause='BOUNCED',
        reason='The email to this address bounced, so the remaining messages will not be sent.',updated_at=?
      WHERE status IN ('QUEUED','SENDING','BLOCKED') AND (
        recipient=?
        OR (contact_id IS NULL AND lead_id IN (${primaryMailTo("'SENDING','SENT','UNKNOWN','BLOCKED'")}))
      )`,
    ).run(when, recipient, recipient);
    db.prepare(
      `UPDATE leads SET outreach_status='BOUNCED'
      WHERE lower(trim(contact_email))=? AND outreach_status IN ('NOT_CONTACTED','CONTACTED')`,
    ).run(recipient);
    if (bounce.projectId !== null && bounce.leadId !== null) {
      db.prepare(
        "INSERT INTO outreach_events(project_id,lead_id,outcome,notes,created_by,created_at) VALUES(?,?,'BOUNCED',?,'Mailbox',?)",
      ).run(
        bounce.projectId,
        bounce.leadId,
        'The email to ' +
          recipient +
          ' bounced' +
          (bounce.source === 'SMTP' ? ' when it was sent' : ' (delivery failure report)') +
          '. No further email will be sent to this address.',
        when,
      );
      audit(
        db,
        bounce.projectId,
        'Mailbox',
        'lead.email_bounced',
        'Lead #' + bounce.leadId + ': the email address bounced.',
      );
      notifyLead(db, bounce.projectId, bounce.leadId, 'email', 'Email bounced: ' + recipient);
    }
    if (mailboxId !== null) {
      evaluateMailboxHealth(db, mailboxId, effectiveNowMs);
    }
  })();
}

/**
 * Applies a bounce report that arrived through a project's own inbox. Like reply matching, it
 * only considers mail this project sent: the report must quote one of our Message-IDs and name
 * the address that message went to, or — when it quotes none — name an address this project
 * has actually delivered to. A report about the copy address therefore never suppresses the lead.
 */
export function applyIncomingBounce(
  db: DB,
  projectId: number,
  incomingId: number,
  mail: { received_at: string; references: string[]; bounce?: BounceReport },
  nowMs?: number,
) {
  const report = mail.bounce;
  if (!report?.permanent) return 0;
  // A standard report names its failed recipients; only a non-standard one falls back to the
  // addresses its explanation mentions.
  const named = new Set(report.recipients.length ? report.recipients : report.mentioned);
  const matches = new Map<string, { leadId: number; mailboxId: number | null }>();
  const ids = [...new Set([...report.original_message_ids, ...mail.references])];
  if (ids.length) {
    const rows = db
      .prepare(
        `SELECT m.lead_id, lower(trim(m.to_email)) recipient, m.mailbox_id FROM email_messages m
        JOIN leads l ON l.project_id=m.project_id AND l.id=m.lead_id
        WHERE m.project_id=? AND m.created_at<=? AND m.internet_message_id IN (${ids.map(() => '?').join(',')})`,
      )
      .all(projectId, mail.received_at, ...ids) as Array<{
      lead_id: number;
      recipient: string;
      mailbox_id: number | null;
    }>;
    for (const row of rows)
      if (named.has(row.recipient))
        matches.set(row.recipient, { leadId: row.lead_id, mailboxId: row.mailbox_id });
  }
  if (!matches.size)
    for (const recipient of report.recipients) {
      const row = db
        .prepare(
          `SELECT m.lead_id, m.mailbox_id FROM email_messages m JOIN leads l ON l.project_id=m.project_id AND l.id=m.lead_id
          WHERE m.project_id=? AND lower(trim(m.to_email))=? AND m.status='SENT' AND m.created_at<=?
          ORDER BY m.id DESC LIMIT 1`,
        )
        .get(projectId, recipient, mail.received_at) as
        | { lead_id: number; mailbox_id: number | null }
        | undefined;
      if (row) matches.set(recipient, { leadId: row.lead_id, mailboxId: row.mailbox_id });
    }
  for (const [recipient, match] of matches)
    recordBounce(
      db,
      {
        recipient,
        projectId,
        leadId: match.leadId,
        mailboxId: match.mailboxId,
        source: 'DSN',
        status: report.status,
      },
      nowMs,
    );
  const leads = new Set([...matches.values()].map((m) => m.leadId));
  // One lead: file the report with it, so the delivery failure shows on its email tab.
  if (leads.size === 1)
    db.prepare(
      `UPDATE incoming_messages SET project_id=?,lead_id=?,linked_at=?,
        notice=trim(notice||' Delivery failure report: the address bounced and will not be mailed again.')
      WHERE id=? AND mailbox_project_id=? AND project_id IS NULL`,
    ).run(projectId, [...leads][0], now(), incomingId, projectId);
  return matches.size;
}
