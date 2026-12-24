import { enabled as featureEnabled } from './limits';
import type { Express, Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import { applyMerge, currentQualificationContext, mergeContext } from './email-blocks';
import { assertStageOpen, stageOpen } from './gate';
import { currentStage } from './stages';
import { HttpError, positiveId } from './validation';
import { isAtOrAfterReplied } from '../shared/stages';
import type { Lead, Project, User } from '../shared/types';
import {
  whatsappSources,
  type WhatsAppChatRow,
  type WhatsAppConsentSource,
  type WhatsAppLeadState,
  type WhatsAppNumberStatus,
} from '../shared/whatsapp';

const WA_ME_BASE = 'https://wa.me/';
const PHONE_ERROR = 'Enter the number with its country code, for example +971 50 123 4567.';
const MIN_OCCURRED_MS = Date.UTC(2020, 0, 1);

const TWO_DIGIT_COUNTRY_CODES = new Set([
  '20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44', '45', '46', '47',
  '48', '49', '51', '52', '53', '54', '55', '56', '57', '58', '60', '61', '62', '63', '64', '65',
  '66', '81', '82', '84', '86', '90', '91', '92', '93', '94', '95', '98',
]);

/**
 * Normalizes a phone number to `+<country code><digits>` (8 to 15 digits).
 * Never guesses a country code; refuses local or malformed numbers with 400.
 */
export function normalizePhone(raw: string): string {
  if (typeof raw !== 'string') throw new HttpError(400, PHONE_ERROR);
  let cleaned = raw.trim().replace(/[\s.\-()]/g, '');
  if (cleaned.startsWith('00')) cleaned = '+' + cleaned.slice(2);
  if (!/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    throw new HttpError(400, PHONE_ERROR);
  }
  return cleaned;
}

function tryNormalizePhone(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    return normalizePhone(raw);
  } catch {
    return null;
  }
}

/** Last four digits of a phone number, for audit entries. */
export function phoneLastFour(phone: string): string {
  return phone.replace(/\D/g, '').slice(-4);
}

/** Masks a normalized phone number (e.g. `+971 •• ••• 4567`) before the company is qualified. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/^\+/, '');
  const last4 = digits.slice(-4);
  if (digits.length <= 4) return '•••• ' + last4;
  let ccLen = 3;
  if (digits.startsWith('1') || digits.startsWith('7')) {
    ccLen = 1;
  } else if (TWO_DIGIT_COUNTRY_CODES.has(digits.slice(0, 2))) {
    ccLen = 2;
  }
  if (digits.length - ccLen - 4 < 1) {
    ccLen = Math.max(1, digits.length - 5);
  }
  const cc = digits.slice(0, ccLen);
  const middleLen = Math.max(2, digits.length - ccLen - 4);
  let maskedMiddle: string;
  if (middleLen <= 3) {
    maskedMiddle = '•'.repeat(middleLen);
  } else {
    const firstGroup = middleLen - 3;
    maskedMiddle = '•'.repeat(firstGroup) + ' •••';
  }
  return '+' + cc + ' ' + maskedMiddle + ' ' + last4;
}

/** Builds a click-to-chat URL on the constant `https://wa.me/` host. */
export function chatLink(phone: string, message: string): string {
  const trimmed = typeof phone === 'string' ? phone.trim() : '';
  const normalized =
    /^[1-9]\d{7,14}$/.test(trimmed) ? '+' + trimmed : normalizePhone(trimmed);
  const digits = normalized.slice(1);
  return WA_ME_BASE + digits + '?text=' + encodeURIComponent(message);
}

export function isWhatsAppEnabled(db: DB): boolean {
  if (!featureEnabled(db, 'whatsapp')) return false;
  const row = db
    .prepare("SELECT value FROM settings WHERE key='whatsapp_enabled'")
    .get() as { value: string } | undefined;
  return row?.value === '1';
}

export function isWhatsAppSuppressed(db: DB, phone: string): boolean {
  const row = db
    .prepare('SELECT 1 FROM whatsapp_suppressions WHERE phone=?')
    .get(phone);
  return Boolean(row);
}

export interface ConsentRow {
  id: number;
  project_id: number;
  lead_id: number;
  contact_id: number | null;
  phone: string;
  kind: 'OPT_IN' | 'OPT_OUT';
  source: WhatsAppConsentSource;
  wording: string;
  evidence_message_id: number | null;
  evidence_call_id: number | null;
  occurred_at: string;
  recorded_by_id: number;
  recorded_by: string;
  recorded_at: string;
}

export function currentConsent(
  db: DB,
  projectId: number,
  leadId: number,
  phone: string,
): { row: ConsentRow | null; suppressed: boolean; opted_in: boolean } {
  const normalized = normalizePhone(phone);
  const row =
    (db
      .prepare(
        `SELECT * FROM whatsapp_consents
         WHERE project_id=? AND lead_id=? AND phone=?
         ORDER BY id DESC LIMIT 1`,
      )
      .get(projectId, leadId, normalized) as ConsentRow | undefined) ?? null;
  const suppressed = isWhatsAppSuppressed(db, normalized);
  return {
    row,
    suppressed,
    opted_in: Boolean(row && row.kind === 'OPT_IN' && !suppressed),
  };
}

/**
 * Checks whether any `whatsapp_consents` rows exist for the given phones or contact IDs on a lead.
 * Used when erasing a contact so the Manager is told if WhatsApp records still remain.
 */
export function hasWhatsAppConsentsForContact(
  db: DB,
  projectId: number,
  leadId: number,
  phones: Array<string | null | undefined>,
  contactIds: number[] = [],
): boolean {
  const normalizedPhones = [
    ...new Set(phones.map((p) => tryNormalizePhone(p)).filter((p): p is string => Boolean(p))),
  ];
  const validContactIds = [...new Set(contactIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (normalizedPhones.length === 0 && validContactIds.length === 0) return false;
  const clauses: string[] = [];
  const params: unknown[] = [projectId, leadId];
  if (normalizedPhones.length > 0) {
    clauses.push('phone IN (' + normalizedPhones.map(() => '?').join(',') + ')');
    params.push(...normalizedPhones);
  }
  if (validContactIds.length > 0) {
    clauses.push('contact_id IN (' + validContactIds.map(() => '?').join(',') + ')');
    params.push(...validContactIds);
  }
  const hit = db
    .prepare(
      'SELECT 1 FROM whatsapp_consents WHERE project_id=? AND lead_id=? AND (' +
        clauses.join(' OR ') +
        ') LIMIT 1',
    )
    .get(...params);
  return Boolean(hit);
}

function stripLinks(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\bwww\.\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstVerifiedWeakFact(db: DB, projectId: number, lead: Lead): string {
  // If Company DNA tables exist (installed by task 1.13), prefer the first verified "What's weak" fact.
  const hasDnaTables = Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='dna_runs'",
      )
      .get() &&
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='dna_answers'",
        )
        .get(),
  );
  if (hasDnaTables) {
    const dnaRow = db
      .prepare(
        `SELECT a.answer, a.evidence_json
         FROM dna_answers a
         JOIN dna_runs r ON r.id = a.run_id
         WHERE r.project_id = ? AND r.lead_id = ? AND a.question_key = 'weak' AND a.found = 1
         ORDER BY r.id DESC, a.id ASC
         LIMIT 1`,
      )
      .get(projectId, lead.id) as { answer: string; evidence_json: string } | undefined;
    if (dnaRow?.answer?.trim()) {
      try {
        const evidence = JSON.parse(dnaRow.evidence_json) as Array<{ quote?: unknown }>;
        const hasVerifiedQuote =
          Array.isArray(evidence) &&
          evidence.some((item) => typeof item?.quote === 'string' && item.quote.trim().length > 0);
        if (hasVerifiedQuote) {
          const cleaned = stripLinks(dnaRow.answer);
          if (cleaned) return cleaned;
        }
      } catch {
        // Ignore malformed DNA evidence JSON and fall back cleanly.
      }
    }
  }

  // Fallback on branches without DNA: use the first verified site-health finding from the current run.
  const qual = currentQualificationContext(db, lead);
  if (qual.site_health_issue) {
    const cleaned = stripLinks(qual.site_health_issue);
    if (cleaned) return cleaned;
  }
  return '';
}

/**
 * Generates a short plain-text WhatsApp draft without calling any AI model.
 * Uses `mergeContext` / `applyMerge` plus the first verified weak fact when available.
 * Always under 500 characters and never includes a link.
 */
export function draftMessage(
  db: DB,
  _project: Project,
  lead: Lead,
  sender: Pick<User, 'id' | 'name'>,
): string {
  // The phone's owner, whatever mailbox is saved beside it.
  const context = mergeContext(db, lead, sender.name, {
    contact_name: lead.contact_name,
    contact_role: lead.contact_role,
    contact_email: '',
  });
  const weakFact = firstVerifiedWeakFact(db, lead.project_id, lead);
  let template: string;
  if (weakFact) {
    const boundedFact = weakFact.length > 220 ? weakFact.slice(0, 217).trimEnd() + '...' : weakFact;
    const endedFact = /[.!?]$/.test(boundedFact) ? boundedFact : boundedFact + '.';
    template =
      'Hi {{contact_first_name|there}}, this is {{sender_name}}. While reviewing {{company}}, we noticed: ' +
      endedFact +
      ' Would you be open to a quick chat?';
  } else {
    template =
      'Hi {{contact_first_name|there}}, this is {{sender_name}}. Thanks for connecting about {{company}} — would you be open to a quick chat?';
  }
  const merged = stripLinks(applyMerge(template, context).merged);
  if (merged.length < 500) return merged;
  return merged.slice(0, 495).trimEnd() + '...';
}

function validateOccurredAt(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new HttpError(400, 'Enter when they agreed.');
  let ms: number;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const utc = new Date(Date.UTC(year, month - 1, day));
    if (
      utc.getUTCFullYear() !== year ||
      utc.getUTCMonth() !== month - 1 ||
      utc.getUTCDate() !== day
    ) {
      throw new HttpError(400, 'Enter a valid date.');
    }
    ms = utc.getTime();
  } else {
    ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) throw new HttpError(400, 'Enter a valid date and time.');
  }
  if (ms < MIN_OCCURRED_MS) {
    throw new HttpError(400, 'Date must be in 2020 or later.');
  }
  if (ms > Date.now()) {
    throw new HttpError(400, 'Date cannot be in the future.');
  }
  return new Date(ms).toISOString();
}

const consentBodySchema = z
  .object({
    phone: z.string().min(1).max(60),
    source: z.enum(whatsappSources),
    wording: z.string().trim().min(10, 'Enter the words they used (10 to 500 characters).').max(500, 'Wording must be 500 characters or fewer.'),
    occurred_at: z.string().min(1).max(64),
    contact_id: z.number().int().positive().nullable().optional(),
    evidence_message_id: z.number().int().positive().nullable().optional(),
    evidence_call_id: z.number().int().positive().nullable().optional(),
  })
  .strict();

const draftBodySchema = z
  .object({
    phone: z.string().min(1).max(60).optional(),
  })
  .strict();

const linkBodySchema = z
  .object({
    phone: z.string().min(1).max(60),
    message: z
      .string()
      .trim()
      .min(1, 'Enter a message before opening WhatsApp.')
      .max(1000, 'Message must be 1,000 characters or fewer.'),
  })
  .strict();

const settingsBodySchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();

function assertEvidenceBelongsToLead(
  db: DB,
  projectId: number,
  leadId: number,
  input: {
    contact_id?: number | null;
    evidence_message_id?: number | null;
    evidence_call_id?: number | null;
  },
) {
  if (input.contact_id != null) {
    const ok = db
      .prepare('SELECT 1 FROM lead_contacts WHERE id=? AND project_id=? AND lead_id=?')
      .get(input.contact_id, projectId, leadId);
    if (!ok) throw new HttpError(404, 'Contact not found on this lead.');
  }
  if (input.evidence_message_id != null) {
    const ok = db
      .prepare('SELECT 1 FROM incoming_messages WHERE id=? AND project_id=? AND lead_id=?')
      .get(input.evidence_message_id, projectId, leadId);
    if (!ok) throw new HttpError(404, 'Message not found on this lead.');
  }
  if (input.evidence_call_id != null) {
    const ok = db
      .prepare('SELECT 1 FROM call_logs WHERE id=? AND project_id=? AND lead_id=?')
      .get(input.evidence_call_id, projectId, leadId);
    if (!ok) throw new HttpError(404, 'Call not found on this lead.');
  }
}

export function installWhatsAppRoutes(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
    getLead: (db: DB, project: Project, id: number) => Lead;
  },
) {
  const { db, getProject, getLead } = deps;

  const linkLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 60,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'WhatsApp link limit reached. Please retry in 15 minutes.' },
  });

  app.get('/api/settings/whatsapp', adminOnly, (_req, res) => {
    res.json({ enabled: isWhatsAppEnabled(db) });
  });

  app.put('/api/settings/whatsapp', adminOnly, (req, res) => {
    const parsed = settingsBodySchema.parse(req.body ?? {});
    if (parsed.enabled && !featureEnabled(db, 'whatsapp')) throw new HttpError(409, 'WhatsApp is not part of your plan.');
    const value = parsed.enabled ? '1' : '0';
    db.transaction(() => {
      db.prepare(
        'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      ).run('whatsapp_enabled', value);
      audit(
        db,
        null,
        req.user.name,
        'settings.whatsapp_toggled',
        parsed.enabled ? 'WhatsApp click-to-chat switched on.' : 'WhatsApp click-to-chat switched off.',
      );
    })();
    res.json({ enabled: parsed.enabled });
  });

  app.get('/api/projects/:projectId/leads/:leadId/whatsapp', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const leadRow = db
      .prepare(
        'SELECT id, contact_name, contact_phone, archived_at FROM leads WHERE id=? AND project_id=?',
      )
      .get(leadId, project.id) as
      | { id: number; contact_name: string; contact_phone: string; archived_at: string | null }
      | undefined;
    if (!leadRow) throw new HttpError(404, 'Lead not found in this project.');

    const stage = currentStage(db, project.id, leadId);
    const open = stageOpen(stage);
    const enabled = isWhatsAppEnabled(db);
    const canOpen =
      open &&
      !project.archived_at &&
      !leadRow.archived_at &&
      (req.user.role !== 'sales' || isAtOrAfterReplied(stage));

    const contacts = db
      .prepare('SELECT id, name, phone FROM lead_contacts WHERE project_id=? AND lead_id=? ORDER BY id')
      .all(project.id, leadId) as Array<{ id: number; name: string; phone: string }>;

    const labelByPhone = new Map<string, { label: string; contact_id: number | null }>();
    const primaryPhone = tryNormalizePhone(leadRow.contact_phone);
    if (primaryPhone) {
      labelByPhone.set(primaryPhone, {
        label: leadRow.contact_name?.trim() || 'Primary contact',
        contact_id: null,
      });
    }
    for (const c of contacts) {
      const norm = tryNormalizePhone(c.phone);
      if (norm && !labelByPhone.has(norm)) {
        labelByPhone.set(norm, { label: c.name, contact_id: c.id });
      }
    }

    const consentRows = db
      .prepare(
        `SELECT * FROM whatsapp_consents
         WHERE project_id=? AND lead_id=?
         ORDER BY id DESC`,
      )
      .all(project.id, leadId) as ConsentRow[];

    const latestByPhone = new Map<string, ConsentRow>();
    for (const row of consentRows) {
      if (!latestByPhone.has(row.phone)) latestByPhone.set(row.phone, row);
    }

    const numbers: WhatsAppNumberStatus[] = [];
    const seen = new Set<string>();

    for (const [phone, row] of latestByPhone) {
      seen.add(phone);
      const suppressed = isWhatsAppSuppressed(db, phone);
      const meta = labelByPhone.get(phone);
      numbers.push({
        phone: open ? phone : null,
        phone_masked: maskPhone(phone),
        label: meta?.label ?? '',
        contact_id: row.contact_id ?? meta?.contact_id ?? null,
        opted_in: row.kind === 'OPT_IN' && !suppressed,
        suppressed,
        kind: row.kind,
        since: row.occurred_at,
        source: row.source,
        wording: row.wording,
        recorded_by: row.recorded_by,
        recorded_at: row.recorded_at,
      });
    }

    for (const [phone, meta] of labelByPhone) {
      if (seen.has(phone)) continue;
      seen.add(phone);
      const suppressed = isWhatsAppSuppressed(db, phone);
      numbers.push({
        phone: open ? phone : null,
        phone_masked: maskPhone(phone),
        label: meta.label,
        contact_id: meta.contact_id,
        opted_in: false,
        suppressed,
        kind: null,
        since: null,
        source: null,
        wording: '',
        recorded_by: '',
        recorded_at: null,
      });
    }

    const rawChats = db
      .prepare(
        `SELECT id, phone, message, opened_by, opened_at
         FROM whatsapp_chats
         WHERE project_id=? AND lead_id=?
         ORDER BY id DESC LIMIT 25`,
      )
      .all(project.id, leadId) as Array<{
      id: number;
      phone: string;
      message: string;
      opened_by: string;
      opened_at: string;
    }>;

    const chats: WhatsAppChatRow[] = rawChats.map((row) => ({
      id: row.id,
      phone: open ? row.phone : null,
      phone_masked: maskPhone(row.phone),
      message: row.message,
      opened_by: row.opened_by,
      opened_at: row.opened_at,
    }));

    const payload: WhatsAppLeadState = {
      enabled,
      contact_locked: !open,
      can_open: canOpen,
      has_records: consentRows.length > 0 || rawChats.length > 0,
      numbers,
      chats,
    };
    res.json(payload);
  });

  function writableProject(req: Request) {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (project.archived_at) throw new HttpError(409, 'This project is archived. Restore it first.');
    return project;
  }

  app.post('/api/projects/:projectId/leads/:leadId/whatsapp/opt-in', (req, res) => {
    const project = writableProject(req);
    const leadId = positiveId(req.params.leadId);
    const lead = db
      .prepare('SELECT id FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id) as { id: number } | undefined;
    if (!lead) throw new HttpError(404, 'Lead not found in this project.');

    const input = consentBodySchema.parse(req.body ?? {});
    const phone = normalizePhone(input.phone);
    const occurredAt = validateOccurredAt(input.occurred_at);

    const saved = db.transaction(() => {
      assertEvidenceBelongsToLead(db, project.id, leadId, input);
      if (isWhatsAppSuppressed(db, phone)) {
        throw new HttpError(409, 'This number asked not to be contacted on WhatsApp.');
      }
      const recordedAt = now();
      const info = db
        .prepare(
          `INSERT INTO whatsapp_consents
            (project_id, lead_id, contact_id, phone, kind, source, wording,
             evidence_message_id, evidence_call_id, occurred_at,
             recorded_by_id, recorded_by, recorded_at)
           VALUES (?, ?, ?, ?, 'OPT_IN', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          project.id,
          leadId,
          input.contact_id ?? null,
          phone,
          input.source,
          input.wording,
          input.evidence_message_id ?? null,
          input.evidence_call_id ?? null,
          occurredAt,
          req.user.id,
          req.user.name,
          recordedAt,
        );
      audit(
        db,
        project.id,
        req.user.name,
        'whatsapp.opt_in_recorded',
        'ending ' + phoneLastFour(phone) + ', source ' + input.source,
      );
      return { id: Number(info.lastInsertRowid), recordedAt };
    })();

    const open = stageOpen(currentStage(db, project.id, leadId));
    res.status(201).json({
      id: saved.id,
      phone: open ? phone : null,
      phone_masked: maskPhone(phone),
      kind: 'OPT_IN',
      source: input.source,
      occurred_at: occurredAt,
      recorded_at: saved.recordedAt,
    });
  });

  app.post('/api/projects/:projectId/leads/:leadId/whatsapp/opt-out', (req, res) => {
    const project = writableProject(req);
    const leadId = positiveId(req.params.leadId);
    const lead = db
      .prepare('SELECT id FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id) as { id: number } | undefined;
    if (!lead) throw new HttpError(404, 'Lead not found in this project.');

    const input = consentBodySchema.parse(req.body ?? {});
    const phone = normalizePhone(input.phone);
    const occurredAt = validateOccurredAt(input.occurred_at);

    const saved = db.transaction(() => {
      assertEvidenceBelongsToLead(db, project.id, leadId, input);
      const recordedAt = now();
      const info = db
        .prepare(
          `INSERT INTO whatsapp_consents
            (project_id, lead_id, contact_id, phone, kind, source, wording,
             evidence_message_id, evidence_call_id, occurred_at,
             recorded_by_id, recorded_by, recorded_at)
           VALUES (?, ?, ?, ?, 'OPT_OUT', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          project.id,
          leadId,
          input.contact_id ?? null,
          phone,
          input.source,
          input.wording,
          input.evidence_message_id ?? null,
          input.evidence_call_id ?? null,
          occurredAt,
          req.user.id,
          req.user.name,
          recordedAt,
        );
      db.prepare(
        `INSERT OR IGNORE INTO whatsapp_suppressions (phone, reason, created_at)
         VALUES (?, ?, ?)`,
      ).run(phone, 'OPT_OUT', recordedAt);
      audit(
        db,
        project.id,
        req.user.name,
        'whatsapp.opt_out_recorded',
        'ending ' + phoneLastFour(phone) + ', source ' + input.source,
      );
      return { id: Number(info.lastInsertRowid), recordedAt };
    })();

    const open = stageOpen(currentStage(db, project.id, leadId));
    res.status(201).json({
      id: saved.id,
      phone: open ? phone : null,
      phone_masked: maskPhone(phone),
      kind: 'OPT_OUT',
      source: input.source,
      occurred_at: occurredAt,
      recorded_at: saved.recordedAt,
    });
  });

  app.post('/api/projects/:projectId/leads/:leadId/whatsapp/draft', (req, res) => {
    const project = writableProject(req);
    const leadId = positiveId(req.params.leadId);
    const lead = getLead(db, project, leadId);
    const input = draftBodySchema.parse(req.body ?? {});

    assertStageOpen(db, project.id, leadId);
    const stage = currentStage(db, project.id, leadId);
    if (req.user.role === 'sales' && !isAtOrAfterReplied(stage)) {
      throw new HttpError(403, 'Sales can draft a WhatsApp message only once a company has replied.');
    }

    if (input.phone) {
      const consent = currentConsent(db, project.id, leadId, input.phone);
      if (consent.suppressed) {
        throw new HttpError(409, 'This number asked not to be contacted on WhatsApp.');
      }
      if (!consent.opted_in) {
        throw new HttpError(409, 'Record a WhatsApp opt-in for this number first.');
      }
    } else {
      const distinctPhones = db
        .prepare(
          'SELECT DISTINCT phone FROM whatsapp_consents WHERE project_id=? AND lead_id=?',
        )
        .all(project.id, leadId) as Array<{ phone: string }>;
      const anyOptedIn = distinctPhones.some(
        ({ phone }) => currentConsent(db, project.id, leadId, phone).opted_in,
      );
      if (!anyOptedIn) {
        throw new HttpError(409, 'Record a WhatsApp opt-in before writing a message.');
      }
    }

    const text = draftMessage(db, project, lead, req.user);
    res.json({ text });
  });

  app.post('/api/projects/:projectId/leads/:leadId/whatsapp/link', linkLimit, (req, res) => {
    const project = writableProject(req);
    const leadId = positiveId(req.params.leadId);
    const leadRow = db
      .prepare('SELECT id, archived_at FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id) as { id: number; archived_at: string | null } | undefined;
    if (!leadRow) throw new HttpError(404, 'Lead not found in this project.');

    const input = linkBodySchema.parse(req.body ?? {});
    const phone = normalizePhone(input.phone);

    const result = db.transaction(() => {
      assertStageOpen(db, project.id, leadId);
      const stage = currentStage(db, project.id, leadId);
      if (req.user.role === 'sales' && !isAtOrAfterReplied(stage)) {
        throw new HttpError(403, 'Sales can open WhatsApp only once a company has replied.');
      }
      if (leadRow.archived_at) {
        throw new HttpError(409, 'This company is archived.');
      }
      if (!isWhatsAppEnabled(db)) {
        throw new HttpError(409, 'WhatsApp is not switched on for this workspace.');
      }
      const consent = currentConsent(db, project.id, leadId, phone);
      if (consent.suppressed) {
        throw new HttpError(409, 'This number asked not to be contacted on WhatsApp.');
      }
      if (!consent.opted_in || !consent.row) {
        throw new HttpError(409, 'Record a WhatsApp opt-in for this number first.');
      }

      const url = chatLink(phone, input.message);
      const openedAt = now();
      const info = db
        .prepare(
          `INSERT INTO whatsapp_chats
            (project_id, lead_id, consent_id, phone, message, opened_by_id, opened_by, opened_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          project.id,
          leadId,
          consent.row.id,
          phone,
          input.message,
          req.user.id,
          req.user.name,
          openedAt,
        );
      audit(
        db,
        project.id,
        req.user.name,
        'whatsapp.link_opened',
        'ending ' + phoneLastFour(phone),
      );
      return { url, chat_id: Number(info.lastInsertRowid) };
    })();

    res.status(201).json(result);
  });

  app.delete('/api/projects/:projectId/leads/:leadId/whatsapp', adminOnly, (req, res) => {
    const project = writableProject(req);
    const leadId = positiveId(req.params.leadId);
    const leadRow = db
      .prepare('SELECT id, name FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id) as { id: number; name: string } | undefined;
    if (!leadRow) throw new HttpError(404, 'Lead not found in this project.');

    const removed = db.transaction(() => {
      const chats = db
        .prepare('DELETE FROM whatsapp_chats WHERE project_id=? AND lead_id=?')
        .run(project.id, leadId).changes;
      const consents = db
        .prepare('DELETE FROM whatsapp_consents WHERE project_id=? AND lead_id=?')
        .run(project.id, leadId).changes;
      audit(
        db,
        project.id,
        req.user.name,
        'whatsapp.erased',
        leadRow.name + ': ' + consents + ' consent(s), ' + chats + ' chat(s) erased.',
      );
      return { consents, chats };
    })();

    res.json({
      erased: true,
      consents_removed: removed.consents,
      chats_removed: removed.chats,
    });
  });
}
