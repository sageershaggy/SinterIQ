import { assertConfirmable, currentCheck, provenAddress, savedAfterErasure } from './company-check';
import { joinedStaleSql } from './lead-filters';
import type { VideoAudit } from './video';
import type { Express } from 'express';
import { z } from 'zod';
import { sameCountry } from './country-proof.mjs';
import { getQualifyThreshold } from './check-decision';
import { audit, hash, now, type DB } from './database';
import { clearMatchingDraft, snapshot } from './draft-review';
import { assertAddress, type SmtpConfig } from './email';
import { assertStageOpen, stageOpen } from './gate';
import { DeliveryHold } from './outreach';
import { advanceStage } from './stages';
import { HttpError } from './validation';
import { currentWebsiteEmails } from './website-emails';
import { workspaceFooter } from './workspace-profile-schema';
import { signatureText } from '../shared/signature';
import { replySubject } from '../shared/mailbox';
import { authorText, placeholderProblems } from '../shared/first-email-guards';
import { safeLink, parseEmailHtml } from '../shared/email-html';
import type { Lead, User } from '../shared/types';

type Company = Pick<Lead, 'project_id' | 'id' | 'website'>;
export function addressProof(
  db: DB,
  lead: Company,
  rows?: ReturnType<typeof currentWebsiteEmails>,
  asOf?: string,
) {
  const manual = new Set<string>();
  const excluded = new Set<string>();
  // Check the erasure marker once for the whole set, including old website evidence.
  const proof = db.prepare(`SELECT a.email,1 AS manual FROM address_confirmations a
    JOIN leads l ON l.project_id=a.project_id AND l.id=a.lead_id
    WHERE a.project_id=@p AND a.lead_id=@id AND (@at IS NULL OR a.confirmed_at<=@at)
    AND ${savedAfterErasure('a.email')}
    UNION ALL SELECT lower(trim(w.email)),0 FROM leads l CROSS JOIN lead_website_emails w
    WHERE l.project_id=@p AND l.id=@id AND l.contacts_erased_at IS NOT NULL
    AND w.project_id=l.project_id AND w.lead_id=l.id
    AND NOT ${savedAfterErasure('lower(trim(w.email))')}`)
    .all({ p: lead.project_id, id: lead.id, at: asOf ?? null }) as { email: string; manual: number }[];
  for (const row of proof) (row.manual ? manual : excluded).add(row.email);
  let site: Set<string> | undefined;
  return (address: string) => {
    const key = address.trim().toLowerCase();
    if (excluded.has(key)) return null;
    if (manual.has(key)) return 'person';
    site ??= new Set(
      (rows ?? currentWebsiteEmails(db, lead, asOf)).map(({ email }) => email.trim().toLowerCase()),
    );
    return site.has(key) ? 'website' : null;
  };
}

type Message = { to: string; subject: string; text: string; html: string; replyId?: number | null };
export function deliveryApproval(db: DB, message: Message, config: SmtpConfig) {
  return snapshot({
    to: message.to,
    subject: message.subject,
    body: JSON.stringify([
      message.text,
      // Preserve approvals made before the renderer marked the signature boundary.
      message.html.replace('<!--outreach-signature-->', ''),
      // Legacy plain messages have no rendered signature in their HTML.
      ...(!message.html ? [config.signature, config.signatureDesign] : []),
      config.from_name,
      config.from_email,
      workspaceFooter(db, config.signature || ''),
    ]),
    reply_to_message_id: message.replyId,
  });
}

export const addressReason = 'Confirm this address before sending. Record how you confirmed it.';
export const approvalReason = 'Review and approve this exact message and recipient before sending.';

// Called under the immediate reservation lock. The recipient ledger survives project deletion.
export function checkOnce(db: DB, projectId: number, recipient: string, message: Message, time: number) {
  // The wording decides. Screens wrap the same words differently, and a heading turns to capitals.
  const wording = (subject: string, text: string) =>
    JSON.stringify([subject, text].map((part) => part.replace(/\s+/g, ' ').trim().toUpperCase().toLowerCase()));
  const words = wording(message.subject, message.text);
  const digest = hash(words);
  const prior = `SELECT d.project_id,d.started_at,d.status,m.created_by,m.subject,m.body FROM email_deliveries d
    LEFT JOIN email_messages m ON m.project_id=d.project_id AND m.lead_id=d.lead_id AND m.id=d.message_id
    WHERE d.recipient=? AND d.reply_to_message_id IS NULL AND d.status IN ('SENDING','SENT','UNKNOWN')`;
  const same =
    db.prepare(prior + ' AND d.message_hash=? LIMIT 1').get(recipient, digest) ??
    // Older ledger rows have no digest. The recipient index bounds the text comparison.
    (
      db.prepare(prior + ' AND d.message_hash IS NULL AND m.id IS NOT NULL').all(recipient) as {
        subject: string;
        body: string;
      }[]
    ).find((earlier) => wording(earlier.subject, earlier.body) === words);
  const since = time - 86_400_000;
  const row = (same ??
    db
      .prepare(prior + ' AND d.started_at>? ORDER BY d.started_at DESC LIMIT 1')
      .get(recipient, since) ??
    // Pre-ledger sent history still counts toward the recipient limit.
    db
      .prepare(
        `SELECT project_id,created_at started_at,status,created_by FROM email_messages m
      WHERE lower(trim(to_email))=? AND status='SENT' AND kind='outreach' AND created_at>?
      AND NOT EXISTS (SELECT 1 FROM email_deliveries d WHERE d.message_id=m.id) LIMIT 1`,
      )
      .get(recipient, new Date(since).toISOString())) as
    | { project_id: number; started_at: number | string; status: string; created_by: string | null }
    | undefined;
  if (row) {
    // A permanent suppression or exhausted limit must not sound like a temporary wait.
    assertCanContact(db, recipient);
    // The limit is for the whole workspace, but who wrote and when stays inside its project.
    const other = row.project_id !== projectId;
    // Another message only has to wait: a sequence or scheduled email moves to the first free time.
    if (!same && row.status !== 'UNKNOWN')
      throw new DeliveryHold(
        other
          ? 'This person was emailed recently. Wait 24 hours between outreach emails.'
          : priorAttempt(row, 'an email') +
            (row.status === 'SENDING'
              ? 'Delivery is still in progress.'
              : 'Wait 24 hours between outreach emails.'),
        // The new time is shown, so for another project it must not give away when that was.
        (other ? time : new Date(row.started_at).getTime()) + 86_400_000,
      );
    if (other)
      throw new HttpError(409, 'This person already received this message. It cannot be sent twice.');
    const reason =
      row.status === 'UNKNOWN'
        ? 'Delivery is uncertain. Ask a Manager to check it.'
        : row.status === 'SENDING'
          ? 'Delivery is still in progress.'
          : 'This message cannot be sent twice.';
    throw new HttpError(409, priorAttempt(row, same ? 'this message' : 'an email') + reason);
  }
  return digest;
}

function priorAttempt(
  row: { started_at: number | string; status: string; created_by: string | null },
  what: string,
) {
  const when = new Date(row.started_at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const action = row.status === 'SENT' ? 'sent' : 'started sending';
  return `${row.created_by || 'A team member'} ${action} ${what} at ${when}. `;
}

export function copiedReplySubject(subject: string, original: string | null) {
  return (
    original !== null &&
    subject ===
      replySubject(original)
        .replace(/[\r\n]+/g, ' ')
        .trim() &&
    !/\{\{|\}\}|\[\[|\]\]/.test(subject)
  );
}

/** The reply form copies the subject the other side wrote, which may hold a mark like [EXTERNAL]. */
export function isCopiedSubject(
  db: DB,
  projectId: number,
  leadId: number,
  replyId: number | null | undefined,
  subject: string,
) {
  if (!replyId) return false;
  const original = db
    .prepare('SELECT subject FROM incoming_messages WHERE project_id=? AND lead_id=? AND id=?')
    .pluck()
    .get(projectId, leadId, replyId) as string | undefined;
  return copiedReplySubject(subject, original ?? null);
}

type GateInput = Message & {
  projectId: number;
  leadId: number;
  config: SmtpConfig;
  first: boolean;
  previewText?: string;
  approval?: string | null;
  reservedKey?: string | null;
};

// An omitted approval is only for a preview. The delivery caller always supplies one.
export function sendGate(db: DB, input: GateInput): string {
  const { projectId, leadId, subject, text, html, config, replyId, reservedKey = null } = input;
  const recipient = input.to.trim().toLowerCase();
  const lead = db
    .prepare(
      `SELECT l.project_id,l.id,l.country,l.website,l.score,l.latest_run_id,${joinedStaleSql} stale,l.country_checked_at,l.market_score_exception,p.market_countries
    FROM leads l JOIN projects p ON p.id=l.project_id WHERE l.project_id=? AND l.id=?`,
    )
    .get(projectId, leadId) as Company & {
    country: string;
    score: number | null;
    latest_run_id: number | null;
    stale: number;
    country_checked_at: string | null;
    market_score_exception: number;
    market_countries: string;
  };
  if (!lead) return 'Company unavailable.';
  const unknown = db
    .prepare(
      `SELECT d.started_at,d.status,m.created_by FROM email_deliveries d
    LEFT JOIN email_messages m ON m.project_id=d.project_id AND m.lead_id=d.lead_id AND m.id=d.message_id
    WHERE d.project_id=? AND d.lead_id=? AND d.status='UNKNOWN' LIMIT 1`,
    )
    .get(projectId, leadId) as Parameters<typeof priorAttempt>[0] | undefined;
  if (unknown)
    return (
      priorAttempt(unknown, 'an email to this company') +
      'A Manager must resolve the uncertain delivery on the company page before sending.'
    );
  let copiedSubject = false;
  if (replyId) {
    const incoming = db
      .prepare(
        'SELECT subject FROM incoming_messages WHERE project_id=? AND lead_id=? AND id=? AND lower(trim(from_email))=?',
      )
      .get(projectId, leadId, replyId, recipient) as { subject: string } | undefined;
    if (!incoming) return 'Send this reply to the original sender.';
    copiedSubject = copiedReplySubject(subject, incoming.subject);
    if (
      db
        .prepare(
          `SELECT 1 FROM email_deliveries WHERE project_id=? AND reply_to_message_id=?
      AND delivery_key IS NOT ? AND status IN ('SENT','UNKNOWN','SENDING') LIMIT 1`,
        )
        .get(projectId, replyId, reservedKey)
    )
      return 'This incoming message already has an answer.';
  }
  if (recipient) {
    try {
      assertAddress(input.to, 'Recipient');
      assertCanContact(db, recipient, reservedKey, !!replyId);
    } catch (error) {
      if (error instanceof HttpError) return error.message;
      throw error;
    }
  }
  if (!replyId) {
    if (!lead.market_score_exception) {
      const markets = JSON.parse(lead.market_countries) as string[];
      if (markets.length) {
        if (!lead.country || !markets.some((m) => sameCountry(m, lead.country)))
          return 'The saved country must be in the outreach markets for this project.';
        if (!lead.country_checked_at)
          return 'Tick Country checked on the company page before sending.';
      }
      const threshold = getQualifyThreshold(db);
      if (lead.score === null || !Number.isFinite(lead.score) || lead.score < threshold)
        return 'Outreach needs a fit score of at least ' + threshold + '.';
    }
    if (recipient && !addressProof(db, lead)(recipient)) return addressReason;
    const check=currentCheck(db,lead);
    if (!check.checked) return 'Company check required. '+check.reason;
    if (!check.recipients.includes(recipient) || !provenAddress(db,lead,recipient))
      return 'Confirm this address in a new company check.';
    if (!lead.market_score_exception && (!lead.latest_run_id || lead.stale))
      return 'Update the fit score before sending.';
  }
  const signature = config.signatureDesign
    ? signatureText(config.signatureDesign, input.first)
    : config.signature;
  const footer = [signature, ...workspaceFooter(db, config.signature || ''), config.from_name].join(
    '\n',
  );
  // CID images have already passed the project's upload checks. Give the parser an
  // allowed source so it retains their decoded alt text too.
  const authored = html
    ? authorText(
        parseEmailHtml(
          html.replace(
            /src="cid:file-(\d+)@innovista"/g,
            'src="/api/projects/' + projectId + '/email/files/$1"',
          ),
          { projectId },
        ),
      )
    : text;
  const problem = messageProblem(subject, authored, footer, input.previewText, copiedSubject);
  if (problem) return problem;
  if (input.approval !== undefined && input.approval !== deliveryApproval(db, input, config))
    return approvalReason;
  return '';
}

export function messageProblem(
  subject: string,
  authored: string,
  footer = '',
  previewText = '',
  copiedSubject = false,
) {
  const problem =
    placeholderProblems({
      subject: copiedSubject ? '' : subject,
      text: authored,
      html: null,
      previewText,
    })[0] ?? placeholderProblems({ subject: '', text: footer, html: null })[0];
  if (problem) return problem.message;
  // Keep the placeholder checks above. The extra bracket rule is for authored prose.
  const prose = [copiedSubject ? '' : subject, previewText, authored, footer]
    .join('\n')
    .replace(
      /\[(https?:\/\/[^\s<>{}]+)\]|<((?:https?:\/\/|mailto:)[^\s<>{}]+)>|https?:\/\/[^\s<>{}]+/gi,
      (match, square, angle) => {
        const url = safeLink(square ?? angle ?? match);
        // Ignore balanced URL syntax such as ?tags[]=x, never a stray bracket.
        if (!url) return match;
        return url.replace(/\[[^\[\]]*\]/g, '');
      },
    );
  // A displayed address and paired formatting in an escaped company name are literal.
  const checked = prose
    .replace(/<[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+>/g, '')
    .replace(/<(b|i|em|strong)>([^<>]*)<\/\1>/gi, '$2');
  if (/[\[\]{}]|<\s*\p{L}[^<>\n]*>/u.test(checked))
    return 'Remove leftover brackets before sending.';
  return '';
}

export function requireSendGate(db: DB, input: GateInput) {
  const reason = sendGate(db, input);
  if (reason) throw new HttpError(409, reason);
}

const note = z.string().trim().min(1).max(1000);
const update = z.discriminatedUnion('action', [
  z
    .object({ action: z.literal('country'), country: z.string().min(1), checked: z.boolean() })
    .strict(),
  z.object({ action: z.literal('address'), email: z.string().trim().max(320), note }).strict(),
  z.object({ action: z.literal('exception'), enabled: z.boolean(), note }).strict(),
  z
    .object({
      action: z.literal('resolve'),
      id: z.number().int().positive(),
      sent: z.boolean(),
      note,
    })
    .strict(),
]);

export function installSendGate(
  app: Express,
  db: DB,
  scope: (project: unknown, lead: unknown, user: User) => { lead: Lead },
  videoAudit: VideoAudit,
) {
  const path = '/api/projects/:projectId/leads/:leadId/send-gate';
  app.get(path, (req, res) => {
    const { lead } = scope(req.params.projectId, req.params.leadId, req.user);
    const pending =
      req.user.role === 'admin'
        ? db
            .prepare(
              `SELECT d.id,d.started_at,CASE WHEN ? THEN d.recipient ELSE '' END recipient,m.subject FROM email_deliveries d
              LEFT JOIN email_messages m ON m.project_id=d.project_id AND m.lead_id=d.lead_id AND m.id=d.message_id
              WHERE d.project_id=? AND d.lead_id=? AND d.status='UNKNOWN' ORDER BY d.id`,
            )
            .all(
              Number(stageOpen(lead.stage ?? 'NEW') && !lead.potential_partner),
              lead.project_id,
              lead.id,
            )
        : [];
    res.json({ pending });
  });
  app.post(path, (req, res) => {
    const { lead } = scope(req.params.projectId, req.params.leadId, req.user);
    if (lead.archived_at) throw new HttpError(409, 'Restore the company first.');
    const input = update.parse(req.body);
    const { id, project_id: p } = lead;
    const { id: actor, name, role } = req.user;
    if ((input.action === 'exception' || input.action === 'resolve') && role !== 'admin')
      throw new HttpError(403, 'Only Managers can do this.');
    db.transaction(() => {
      const stamp = now();
      let detail = 'Company #' + id;
      switch (input.action) {
        case 'country':
          if (
            !db
              .prepare(
                'UPDATE leads SET country_checked_at=?,country_checked_by=? WHERE project_id=? AND id=? AND country=?',
              )
              .run(input.checked ? stamp : null, input.checked ? actor : null, p, id, input.country)
              .changes
          )
            throw new HttpError(409, 'The country changed. Refresh this company.');
          detail += input.checked ? ' checked' : ' unchecked';
          break;
        case 'address': {
          assertStageOpen(db, p, id);
          const email = assertAddress(input.email, 'Recipient').toLowerCase();
          assertConfirmable(db, p, id, email);
          db.prepare(
            `INSERT OR REPLACE INTO address_confirmations(project_id,lead_id,email,confirmed_by,confirmed_at,note)
             VALUES (?,?,?,?,max(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')),?)`,
          ).run(p, id, email, actor, stamp, input.note);
          break;
        }
        case 'exception':
          db.prepare('UPDATE leads SET market_score_exception=? WHERE project_id=? AND id=?').run(
            Number(input.enabled),
            p,
            id,
          );
          detail +=
            (input.enabled ? ' allowed' : ' revoked') +
            ' market and score exception. ' +
            input.note;
          break;
        case 'resolve': {
          const row = db
            .prepare(
              `UPDATE email_deliveries SET status=?,resolved_at=?,resolved_by=?,resolution_note=?,error=''
            WHERE project_id=? AND lead_id=? AND id=? AND status='UNKNOWN' RETURNING message_id,delivery_key,reply_to_message_id,draft_hash`,
            )
            .get(input.sent ? 'SENT' : 'FAILED', stamp, actor, input.note, p, id, input.id) as
            | {
                message_id: number | null;
                draft_hash: string | null;
                delivery_key: string;
                reply_to_message_id: number | null;
              }
            | undefined;
          if (!row) throw new HttpError(409, 'That delivery is no longer uncertain.');
          db.prepare(
            'UPDATE email_messages SET status=?,error=? WHERE project_id=? AND lead_id=? AND id=?',
          ).run(
            input.sent ? 'SENT' : 'FAILED',
            input.sent ? '' : 'Confirmed not sent.',
            p,
            id,
            row.message_id,
          );
          if (row.delivery_key.startsWith('video:')) {
            const video = db
              .prepare(
                `SELECT v.id,a.id reservation FROM lead_videos v LEFT JOIN lead_audits a
              ON a.project_id=v.project_id AND a.lead_id=v.lead_id AND a.video_id=v.id
              AND a.status='RESERVED' AND a.voided_at IS NULL
              WHERE v.project_id=? AND v.lead_id=? AND v.delivery_key=?`,
              )
              .get(p, id, row.delivery_key) as
              { id: number; reservation: number | null } | undefined;
            if (video && input.sent) {
              if (!row.message_id) throw new HttpError(409, 'Video message unavailable.');
              db.prepare(
                `UPDATE lead_videos SET status='SENT',sent_at=?,sent_message_id=?,updated_at=?,delivery_key=NULL
                WHERE project_id=? AND lead_id=? AND id=?`,
              ).run(stamp, row.message_id, stamp, p, id, video.id);
              if (video.reservation) videoAudit.finish(video.reservation, row.message_id, p, id);
              audit(db, p, name, 'video.sent', 'Video sent for company #' + id, actor);
            } else if (video) {
              db.prepare(
                'UPDATE lead_videos SET delivery_key=NULL WHERE project_id=? AND lead_id=? AND id=?',
              ).run(p, id, video.id);
              if (video.reservation) videoAudit.release(video.reservation, p, id);
            }
          }
          // Settle a held Outbox row without restarting the worker or its sequence.
          if (row.delivery_key.startsWith('scheduled:')) {
            db.prepare(
              `UPDATE scheduled_emails SET status=?,sent_message_id=?,blocked_reason=?,updated_at=?
              WHERE project_id=? AND lead_id=? AND id=? AND status IN ('SENDING','BLOCKED')`,
            ).run(
              input.sent ? 'SENT' : 'BLOCKED',
              input.sent ? row.message_id : null,
              input.sent ? '' : 'Confirmed not sent. Restore the draft to try again.',
              stamp,
              p,
              id,
              Number(row.delivery_key.slice(10)),
            );
          }
          if (input.sent) {
            if (row.draft_hash) {
              const sender = db
                .prepare(
                  'SELECT sent_by_account_id FROM email_messages WHERE project_id=? AND lead_id=? AND id=?',
                )
                .pluck()
                .get(p, id, row.message_id) as number | undefined;
              if (sender) clearMatchingDraft(db, p, id, sender, row.draft_hash);
            }
            if (row.reply_to_message_id)
              db.prepare(
                'UPDATE incoming_messages SET handled_at=COALESCE(handled_at,?) WHERE project_id=? AND lead_id=? AND id=?',
              ).run(stamp, p, id, row.reply_to_message_id);
            db.prepare(
              "UPDATE leads SET outreach_status='CONTACTED' WHERE project_id=? AND id=? AND outreach_status='NOT_CONTACTED'",
            ).run(p, id);
            advanceStage(db, { projectId: p, leadId: id, to: 'CONTACTED' });
          }
          detail +=
            ' delivery #' + input.id + (input.sent ? ' confirmed sent' : ' confirmed not sent');
          break;
        }
      }
      audit(db, p, name, 'send_gate.' + input.action, detail, actor);
    }).immediate();
    res.json({ ok: true });
  });
}

export function remainingSends(db: DB, recipient: string, excludeKey: string | null = null) {
  // Old messages predate the ledger. Exclude those already linked to a delivery.
  const { count } = db
    .prepare(
      `SELECT
    (SELECT COUNT(*) FROM email_deliveries WHERE recipient=? AND reply_to_message_id IS NULL AND delivery_key IS NOT ? AND status IN ('SENDING','SENT','UNKNOWN')) +
    (SELECT COUNT(*) FROM email_messages m WHERE lower(trim(m.to_email))=? AND m.status='SENT'
      AND NOT EXISTS (SELECT 1 FROM email_deliveries d WHERE d.message_id=m.id)) AS count`,
    )
    .get(recipient, excludeKey, recipient) as { count: number };
  return Math.max(0, 3 - count);
}

export function assertCanContact(
  db: DB,
  recipient: string,
  excludeKey: string | null = null,
  verifiedReply = false,
) {
  const suppressed = db
    .prepare('SELECT reason FROM email_suppressions WHERE recipient=?')
    .get(recipient) as { reason: string } | undefined;
  if (suppressed)
    throw new HttpError(
      409,
      /^Email bounced/.test(suppressed.reason)
        ? 'Email to this address bounced. No further email can be sent to it.'
        : 'This recipient has opted out. No further email can be sent.',
    );
  if (!verifiedReply && !remainingSends(db, recipient, excludeKey))
    throw new HttpError(409, 'The three-email limit for this recipient has been reached.');
}
