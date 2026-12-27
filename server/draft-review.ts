import { createHash } from 'node:crypto';
import { decodeEntities, emailText, mergeFieldsIn, parseEmailHtml } from '../shared/email-html';
import type { emailRecipient } from './email-recipient';
import type { VoiceKitFlags } from '../shared/brand-voice';
import type { DB } from './database';
import { HttpError } from './validation';

type Message = {
  to: string;
  contacts?: { id: number; email: string }[];
  contact_id?: number | null;
  subject: string;
  preview_text?: string;
  html?: string;
  body?: string;
  attachment_ids?: number[];
  funnel_id?: number | null;
  followups?: string[];
  template_id?: number | null;
  template_revision?: number | null;
  reply_to_message_id?: number | null;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

// Visible-text fingerprints survive copying a suggestion into the plain or rich editor.
function fingerprint(projectId: number, doc: Pick<Message, 'html' | 'body'>) {
  const text = doc.html ? emailText(parseEmailHtml(doc.html, { projectId })) : doc.body || '';
  return hash(text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
}
type Recipient = ReturnType<typeof emailRecipient>;

/** Bind the preview to the ordered recipients, including details outside the merge fields. */
export function recipientDetails(recipients: Recipient[]) {
  return hash(
    JSON.stringify(
      recipients.map((person) => [
        person.contact_id,
        person.contact_email.trim().toLowerCase(),
        person.contact_name,
        person.contact_role,
        person.live,
      ]),
    ),
  );
}

export function snapshot(doc: Message, resolved?: Recipient | Recipient[]): string {
  // Bind the ordered set to the same individual snapshots used at delivery.
  if (doc.contacts) {
    return hash(
      JSON.stringify(
        doc.contacts.map(({ id, email }, index) =>
          snapshot(
            { ...doc, contacts: undefined, contact_id: id, to: email },
            Array.isArray(resolved) ? resolved[index] : undefined,
          ),
        ),
      ),
    );
  }
  const recipient = Array.isArray(resolved) ? resolved[0] : resolved;
  // Document comparisons omit the recipient. Approvals also cover live personalization.
  const fields = recipient
    ? mergeFieldsIn(
        doc.subject,
        doc.preview_text ?? '',
        doc.html ? decodeEntities(doc.html) : (doc.body ?? ''),
      )
    : [];
  return hash(
    JSON.stringify([
      doc.to.trim().toLowerCase(),
      doc.subject.trim(),
      doc.preview_text?.trim() || '',
      doc.html || '',
      doc.html ? '' : doc.body?.trim() || '',
      doc.attachment_ids ?? [],
      doc.funnel_id ?? null,
      doc.followups ?? [],
      doc.template_id ?? null,
      doc.template_revision ?? null,
      doc.reply_to_message_id ?? null,
      // Preserve existing approval hashes for messages without a picked contact.
      ...(doc.contact_id == null ? [] : [doc.contact_id]),
      ...(recipient &&
      ['contact_name', 'contact_first_name', 'greeting'].some((name) =>
        fields.includes(name as never),
      )
        ? [['name', recipient.contact_name]]
        : []),
      ...(recipient && fields.includes('contact_role') ? [['role', recipient.contact_role]] : []),
      ...Object.entries(recipient?.live ?? {}).filter(([field]) =>
        (fields as string[]).includes(field),
      ),
    ]),
  );
}
// An approval fingerprint intentionally ignores punctuation and case. Deleting an
// untouched draft needs an exact match, including edits to just the subject.
type GeneratedCopy = Partial<Message> & { blocks?: unknown };
function generatedContent(doc: GeneratedCopy) {
  return hash(JSON.stringify([
    doc.subject?.slice(0, 200) ?? '', doc.html ?? '', doc.body ?? '', doc.preview_text ?? '',
    doc.to ?? '', doc.contacts ?? [], doc.contact_id ?? null, doc.blocks ?? [],
    doc.attachment_ids ?? [], doc.funnel_id ?? null, doc.followups ?? [],
    doc.template_id ?? null, doc.template_revision ?? null, doc.reply_to_message_id ?? null,
  ]));
}

export function uneditedGeneration(db: DB, projectId: number, leadId: number, userId: number, doc: GeneratedCopy) {
  return Boolean(db.prepare(`SELECT 1 FROM email_ai_origins WHERE project_id=? AND lead_id=?
    AND account_id=? AND body_hash=? AND content_hash=?`)
    .get(projectId, leadId, userId, fingerprint(projectId, doc), generatedContent(doc)));
}

export function recordGeneration(
  db: DB,
  projectId: number,
  leadId: number,
  userId: number,
  source: 'draft-ai' | 'improve' | 'batch' | 'first-email' | 'suggest-reply' | 'assistant',
  doc: GeneratedCopy,
  flags: VoiceKitFlags,
) {
  db.prepare(
    `INSERT OR REPLACE INTO email_ai_origins(project_id,lead_id,account_id,body_hash,source,flags_json,content_hash)
 VALUES(?,?,?,?,?,?,?)`,
  ).run(projectId, leadId, userId, fingerprint(projectId, doc), source, JSON.stringify(flags), generatedContent(doc));
}
export function generatedFlags(
  db: DB,
  projectId: number,
  leadId: number,
  userId: number,
  doc: Pick<Message, 'html' | 'body'>,
) {
  // Until review or discard, even edits made before the first autosave need review.
  const bodyHash = fingerprint(projectId, doc);
  const raw = db
    .prepare(
      `SELECT flags_json FROM email_ai_origins WHERE project_id=? AND lead_id=? AND account_id=? AND (body_hash=? OR pending=1)
 ORDER BY (body_hash=?) DESC,rowid DESC LIMIT 1`,
    )
    .pluck()
    .get(projectId, leadId, userId, bodyHash, bodyHash) as string | undefined;
  return raw ? (JSON.parse(raw) as VoiceKitFlags) : null;
}
/** A hand send can approve only text the author has already seen verbatim. */
export function needsPreview(
  db: DB,
  projectId: number,
  leadId: number,
  userId: number,
  doc: Message & { blocks?: unknown[] },
) {
  return !!(
    [
      doc.subject,
      doc.preview_text,
      doc.body,
      decodeEntities(doc.html ?? ''),
      JSON.stringify(doc.blocks),
    ].some((part) => part?.includes('{{')) ||
    db
      .prepare(
        `SELECT 1 FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?
      AND (ai_unapproved=1 OR ai_approved_at IS NOT NULL)`,
      )
      .get(projectId, leadId, userId) ||
    generatedFlags(db, projectId, leadId, userId, doc)
  );
}

export function checkApproval(
  db: DB,
  projectId: number,
  leadId: number,
  userId: number,
  doc: Message,
  recipient: Recipient[],
) {
  const row = db
    .prepare(
      'SELECT ai_unapproved,ai_approved_at,approval_hash FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?',
    )
    .get(projectId, leadId, userId) as
    | { ai_unapproved: number; ai_approved_at: string | null; approval_hash: string | null }
    | undefined;
  if (
    !row?.ai_unapproved &&
    !row?.ai_approved_at &&
    !generatedFlags(db, projectId, leadId, userId, doc)
  )
    return null;
  if (!row?.ai_approved_at || row.ai_unapproved || row.approval_hash !== snapshot(doc, recipient))
    throw new HttpError(409, 'Save and approve this exact AI draft before scheduling it.');
  return row.ai_approved_at;
}

export function endGeneration(db: DB, projectId: number, leadId: number, userId: number) {
  db.prepare(
    'UPDATE email_ai_origins SET pending=0 WHERE project_id=? AND lead_id=? AND account_id=?',
  ).run(projectId, leadId, userId);
}

// Include the revision and timestamp so even a discarded and recreated draft is kept.
export function draftAtSend(
  db: DB,
  project: number,
  lead: number,
  sender: number,
  input?: Message & { blocks?: unknown[] },
) {
  const row = db
    .prepare(
      'SELECT revision,updated_at,document_json FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?',
    )
    .get(project, lead, sender) as { document_json: string } | undefined;
  if (!row) return { current: null, matching: null };
  const current = hash(JSON.stringify(row));
  if (input) {
    const saved = JSON.parse(row.document_json);
    if (
      snapshot(saved) !== snapshot(input) ||
      JSON.stringify(saved.blocks) !== JSON.stringify(input.blocks)
    )
      return { current, matching: null };
  }
  return { current, matching: current };
}

export function clearMatchingDraft(
  db: DB,
  project: number,
  lead: number,
  sender: number,
  expected: string | null,
) {
  if (draftAtSend(db, project, lead, sender).current !== expected) return;
  endGeneration(db, project, lead, sender);
  if (expected)
    db.prepare('DELETE FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?').run(
      project,
      lead,
      sender,
    );
}
