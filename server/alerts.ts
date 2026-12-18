import { workspaceProductName } from './workspace-profile-schema';
import type { Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { AlertEventType, AlertWebhookPayload, ProjectAlertSettings } from '../shared/alerts';
import type { Project, User } from '../shared/types';
import { audit, now, type DB, type Secrets } from './database';
import { checkedUrl, publicRequest } from './network';
import { HttpError, positiveId, webUrl } from './validation';

export type SendWebhook = (url: string, payload: AlertWebhookPayload) => Promise<void>;

interface StoredAlertRow {
  project_id: number;
  webhook_url: string;
  enabled: number;
  on_reply: number;
  on_hot_open: number;
  on_high_upwork: number;
  min_upwork_score: number;
  on_handoff_waiting: number;
  on_deal_won: number;
  on_deal_lost: number;
  on_mailbox_paused: number;
  on_call_starting: number;
  on_callback_due: number;
  bell_handoff_waiting: number;
  bell_deal_won: number;
  bell_deal_lost: number;
  bell_mailbox_paused: number;
  bell_call_starting: number;
  bell_callback_due: number;
  last_sent_at: string | null;
  last_error: string;
  updated_at: string;
}

const alertSettingsSchema = z
  .object({
    webhook_url: z.string().trim().max(2000).optional(),
    clear_webhook_url: z.boolean().optional(),
    enabled: z.boolean().optional(),
    on_reply: z.boolean().optional(),
    on_hot_open: z.boolean().optional(),
    on_high_upwork: z.boolean().optional(),
    min_upwork_score: z.number().int().min(0).max(100).optional(),
    on_handoff_waiting: z.boolean().optional(),
    on_deal_won: z.boolean().optional(),
    on_deal_lost: z.boolean().optional(),
    on_mailbox_paused: z.boolean().optional(),
    on_call_starting: z.boolean().optional(),
    on_callback_due: z.boolean().optional(),
    bell_handoff_waiting: z.boolean().optional(),
    bell_deal_won: z.boolean().optional(),
    bell_deal_lost: z.boolean().optional(),
    bell_mailbox_paused: z.boolean().optional(),
    bell_call_starting: z.boolean().optional(),
    bell_callback_due: z.boolean().optional(),
  })
  .strict();

/**
 * Strictly validates an outbound webhook URL:
 * - passes webUrl (http/https, no embedded credentials)
 * - passes checkedUrl (public host, standard port, rejects private/reserved IPs & localhost)
 * - requires HTTPS
 * - requires a dotted non-trailing-dot public hostname
 */
export function validateWebhookUrl(raw: string): string {
  const parsed = webUrl.safeParse(raw);
  if (!parsed.success || !parsed.data) {
    throw new HttpError(400, 'Enter a valid public HTTPS webhook URL.');
  }
  let url: URL;
  try {
    url = checkedUrl(parsed.data);
  } catch {
    throw new HttpError(400, 'Enter a valid public HTTPS webhook URL.');
  }
  if (url.protocol !== 'https:') {
    throw new HttpError(400, 'Webhook URLs must use HTTPS.');
  }
  if (url.port && url.port !== '443') {
    throw new HttpError(400, 'Webhook URLs must use the standard HTTPS port (443).');
  }
  // checkedUrl strips trailing dots for network checks. Webhooks reject them as entered.
  const host = new URL(parsed.data).hostname.replace(/^\[|\]$/g, '');
  if (host.endsWith('.') || !/^[^.]+\.[^.]+/.test(host)) {
    throw new HttpError(400, 'Webhook URL must use a public domain name.');
  }
  return url.href;
}

function maskWebhookUrl(decrypted: string): string {
  if (!decrypted) return '';
  try {
    const url = new URL(decrypted);
    return url.origin + '/…';
  } catch {
    return '';
  }
}

export async function defaultSendWebhook(url: string, payload: AlertWebhookPayload): Promise<void> {
  const validated = validateWebhookUrl(url);
  const response = await publicRequest(validated, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeout: 8000,
    connectTimeout: 5000,
    maxBytes: 65_536,
    followRedirects: false,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new HttpError(502, `Webhook endpoint returned HTTP ${response.status}.`);
  }
}

export function readAlertPreferences(db: DB, projectId: number): StoredAlertRow {
  const row = db
    .prepare('SELECT * FROM project_alert_webhooks WHERE project_id=?')
    .get(projectId) as StoredAlertRow | undefined;
  return (
    row ?? {
      project_id: projectId,
      webhook_url: '',
      enabled: 0,
      on_reply: 1,
      on_hot_open: 1,
      on_high_upwork: 1,
      min_upwork_score: 75,
      on_handoff_waiting: 0,
      on_deal_won: 0,
      on_deal_lost: 0,
      on_mailbox_paused: 0,
      on_call_starting: 0,
      on_callback_due: 0,
      bell_handoff_waiting: 1,
      bell_deal_won: 1,
      bell_deal_lost: 1,
      bell_mailbox_paused: 1,
      bell_call_starting: 1,
      bell_callback_due: 1,
      last_sent_at: null,
      last_error: '',
      updated_at: '',
    }
  );
}

function readStored(db: DB, projectId: number): StoredAlertRow {
  return readAlertPreferences(db, projectId);
}

function safeDecrypt(secrets: Secrets, encrypted: string): string {
  if (!encrypted) return '';
  try {
    return secrets.decrypt(encrypted);
  } catch {
    return '';
  }
}

export function publicAlertSettings(
  db: DB,
  secrets: Secrets,
  projectId: number,
): ProjectAlertSettings {
  const row = readStored(db, projectId);
  const decrypted = safeDecrypt(secrets, row.webhook_url);
  return {
    project_id: projectId,
    enabled: Boolean(row.enabled),
    has_webhook_url: Boolean(decrypted),
    webhook_preview: maskWebhookUrl(decrypted),
    on_reply: Boolean(row.on_reply),
    on_hot_open: Boolean(row.on_hot_open),
    on_high_upwork: Boolean(row.on_high_upwork),
    min_upwork_score: row.min_upwork_score,
    on_handoff_waiting: Boolean(row.on_handoff_waiting),
    on_deal_won: Boolean(row.on_deal_won),
    on_deal_lost: Boolean(row.on_deal_lost),
    on_mailbox_paused: Boolean(row.on_mailbox_paused),
    // Owner-only events never go to webhooks.
    on_call_starting: false,
    on_callback_due: false,
    bell_handoff_waiting: Boolean(row.bell_handoff_waiting),
    bell_deal_won: Boolean(row.bell_deal_won),
    bell_deal_lost: Boolean(row.bell_deal_lost),
    bell_mailbox_paused: Boolean(row.bell_mailbox_paused),
    bell_call_starting: Boolean(row.bell_call_starting),
    bell_callback_due: Boolean(row.bell_callback_due),
    last_sent_at: row.last_sent_at,
    last_error: row.last_error,
    updated_at: row.updated_at,
  };
}

export interface DispatchAlertInput {
  text: string;
  lead_id?: number;
  lead_name?: string;
  signal_id?: number;
  link?: string;
  details: Record<string, string | number | boolean>;
  /** Required for 'high_upwork' events to compare against project min_upwork_score. */
  upwork_score?: number;
}

/**
 * Dispatches a non-blocking external webhook alert for a project.
 * Never throws so callers (reply sync, open pixel, signal pulls) are never disrupted.
 */
export async function dispatchProjectAlert(
  db: DB,
  secrets: Secrets,
  projectId: number,
  event: Exclude<AlertEventType, 'test'>,
  input: DispatchAlertInput,
  sendWebhook: SendWebhook = defaultSendWebhook,
): Promise<boolean> {
  if (!db.open) return false;
  let url = '';
  let projectName = '';
  try {
    const row = db
      .prepare(
        `SELECT w.*, p.name AS project_name, p.archived_at AS project_archived_at
         FROM project_alert_webhooks w
         JOIN projects p ON p.id=w.project_id
         WHERE w.project_id=?`,
      )
      .get(projectId) as
      | (StoredAlertRow & { project_name: string; project_archived_at: string | null })
      | undefined;
    if (!row || !row.enabled || !row.webhook_url || row.project_archived_at) return false;
    if (event === 'reply' && !row.on_reply) return false;
    if (event === 'hot_open' && !row.on_hot_open) return false;
    if (event === 'handoff_waiting' && !row.on_handoff_waiting) return false;
    if (event === 'deal_won' && !row.on_deal_won) return false;
    if (event === 'deal_lost' && !row.on_deal_lost) return false;
    if (event === 'mailbox_paused' && !row.on_mailbox_paused) return false;
    // Owner-only events (booked call in 15 min, BDA callback due) go to the owner's bell only, never webhooks.
    if (event === 'call_starting' || event === 'callback_due') return false;
    if (event === 'high_upwork') {
      if (!row.on_high_upwork) return false;
      if (input.upwork_score === undefined || input.upwork_score < row.min_upwork_score) {
        return false;
      }
    }
    url = safeDecrypt(secrets, row.webhook_url);
    if (!url) return false;
    projectName = row.project_name;
  } catch {
    return false;
  }

  const payload: AlertWebhookPayload = {
    text: input.text,
    event,
    project_id: projectId,
    project_name: projectName,
    ...(input.lead_id !== undefined ? { lead_id: input.lead_id } : {}),
    ...(input.lead_name !== undefined ? { lead_name: input.lead_name } : {}),
    ...(input.signal_id !== undefined ? { signal_id: input.signal_id } : {}),
    ...(input.link ? { link: input.link } : {}),
    details: input.details,
  };

  try {
    await sendWebhook(url, payload);
    if (db.open) {
      db.prepare(
        "UPDATE project_alert_webhooks SET last_sent_at=?, last_error='' WHERE project_id=?",
      ).run(now(), projectId);
    }
    return true;
  } catch (error) {
    const message =
      error instanceof HttpError
        ? error.message
        : 'Webhook delivery failed. Check the endpoint URL and try again.';
    if (db.open) {
      try {
        db.prepare('UPDATE project_alert_webhooks SET last_error=? WHERE project_id=?').run(
          message,
          projectId,
        );
      } catch {
        // Ignore DB close races during shutdown/teardown
      }
    }
    return false;
  }
}

export function installAlerts(
  app: Express,
  deps: {
    db: DB;
    secrets: Secrets;
    getProject: (db: DB, id: number, user: User) => Project;
    origin?: string;
    sendWebhook?: SendWebhook;
  },
) {
  const { db, secrets, getProject, origin } = deps;
  const deliver = deps.sendWebhook ?? defaultSendWebhook;
  const base = '/api/projects/:projectId/alerts';

  // Check project access first (404 for unassigned researcher) then role (403 for assigned researcher).
  const adminProject = (user: User, id: unknown) => {
    const project = getProject(db, positiveId(id), user);
    if (user.role !== 'admin') throw new HttpError(403, 'Administrator access required.');
    return project;
  };

  const testLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 30,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Webhook test limit reached. Please retry shortly.' },
  });

  app.get(base, (req, res) => {
    const project = adminProject(req.user, req.params.projectId);
    res.json(publicAlertSettings(db, secrets, project.id));
  });

  app.put(base, (req, res) => {
    const project = adminProject(req.user, req.params.projectId);
    const input = alertSettingsSchema.parse(req.body ?? {});
    const current = readStored(db, project.id);

    let nextEncrypted = current.webhook_url;
    if (input.clear_webhook_url) {
      nextEncrypted = '';
    } else if (input.webhook_url !== undefined && input.webhook_url !== '') {
      const validated = validateWebhookUrl(input.webhook_url);
      nextEncrypted = secrets.encrypt(validated);
    }

    const nextEnabled =
      input.clear_webhook_url && input.enabled === undefined
        ? false
        : (input.enabled ?? Boolean(current.enabled));
    const hasUrl = Boolean(safeDecrypt(secrets, nextEncrypted));
    if (nextEnabled && !hasUrl) {
      throw new HttpError(400, 'Enter a valid public HTTPS webhook URL before enabling alerts.');
    }

    const nextOnReply = input.on_reply ?? Boolean(current.on_reply);
    const nextOnHotOpen = input.on_hot_open ?? Boolean(current.on_hot_open);
    const nextOnHighUpwork = input.on_high_upwork ?? Boolean(current.on_high_upwork);
    const nextMinScore = input.min_upwork_score ?? current.min_upwork_score;
    const nextOnHandoffWaiting = input.on_handoff_waiting ?? Boolean(current.on_handoff_waiting);
    const nextOnDealWon = input.on_deal_won ?? Boolean(current.on_deal_won);
    const nextOnDealLost = input.on_deal_lost ?? Boolean(current.on_deal_lost);
    const nextOnMailboxPaused = input.on_mailbox_paused ?? Boolean(current.on_mailbox_paused);
    // Owner-only events never dispatch to webhooks.
    const nextOnCallStarting = false;
    const nextOnCallbackDue = false;
    const nextBellHandoffWaiting =
      input.bell_handoff_waiting ?? Boolean(current.bell_handoff_waiting);
    const nextBellDealWon = input.bell_deal_won ?? Boolean(current.bell_deal_won);
    const nextBellDealLost = input.bell_deal_lost ?? Boolean(current.bell_deal_lost);
    const nextBellMailboxPaused = input.bell_mailbox_paused ?? Boolean(current.bell_mailbox_paused);
    const nextBellCallStarting = input.bell_call_starting ?? Boolean(current.bell_call_starting);
    const nextBellCallbackDue = input.bell_callback_due ?? Boolean(current.bell_callback_due);
    const stamp = now();

    db.transaction(() => {
      db.prepare(
        `INSERT INTO project_alert_webhooks
          (project_id, webhook_url, enabled, on_reply, on_hot_open, on_high_upwork, min_upwork_score,
           on_handoff_waiting, on_deal_won, on_deal_lost, on_mailbox_paused, on_call_starting, on_callback_due,
           bell_handoff_waiting, bell_deal_won, bell_deal_lost, bell_mailbox_paused, bell_call_starting, bell_callback_due,
           last_error, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'',?)
         ON CONFLICT(project_id) DO UPDATE SET
           webhook_url=excluded.webhook_url,
           enabled=excluded.enabled,
           on_reply=excluded.on_reply,
           on_hot_open=excluded.on_hot_open,
           on_high_upwork=excluded.on_high_upwork,
           min_upwork_score=excluded.min_upwork_score,
           on_handoff_waiting=excluded.on_handoff_waiting,
           on_deal_won=excluded.on_deal_won,
           on_deal_lost=excluded.on_deal_lost,
           on_mailbox_paused=excluded.on_mailbox_paused,
           on_call_starting=excluded.on_call_starting,
           on_callback_due=excluded.on_callback_due,
           bell_handoff_waiting=excluded.bell_handoff_waiting,
           bell_deal_won=excluded.bell_deal_won,
           bell_deal_lost=excluded.bell_deal_lost,
           bell_mailbox_paused=excluded.bell_mailbox_paused,
           bell_call_starting=excluded.bell_call_starting,
           bell_callback_due=excluded.bell_callback_due,
           last_error='',
           updated_at=excluded.updated_at`,
      ).run(
        project.id,
        nextEncrypted,
        nextEnabled ? 1 : 0,
        nextOnReply ? 1 : 0,
        nextOnHotOpen ? 1 : 0,
        nextOnHighUpwork ? 1 : 0,
        nextMinScore,
        nextOnHandoffWaiting ? 1 : 0,
        nextOnDealWon ? 1 : 0,
        nextOnDealLost ? 1 : 0,
        nextOnMailboxPaused ? 1 : 0,
        nextOnCallStarting ? 1 : 0,
        nextOnCallbackDue ? 1 : 0,
        nextBellHandoffWaiting ? 1 : 0,
        nextBellDealWon ? 1 : 0,
        nextBellDealLost ? 1 : 0,
        nextBellMailboxPaused ? 1 : 0,
        nextBellCallStarting ? 1 : 0,
        nextBellCallbackDue ? 1 : 0,
        stamp,
      );
      audit(
        db,
        project.id,
        req.user.name,
        'alerts.updated',
        input.clear_webhook_url
          ? 'Alert webhook removed.'
          : nextEnabled
            ? 'Alert webhook enabled.'
            : 'Alert webhook settings saved.',
      );
    })();

    res.json(publicAlertSettings(db, secrets, project.id));
  });

  app.post(base + '/test', testLimit, async (req, res) => {
    const project = adminProject(req.user, req.params.projectId);
    const current = readStored(db, project.id);
    const url = safeDecrypt(secrets, current.webhook_url);
    if (!url) {
      throw new HttpError(400, 'Save a webhook URL before sending a test alert.');
    }
    const payload: AlertWebhookPayload = {
      text: `[${project.name}] Test alert from ${workspaceProductName(db)}. Real-time alerts are connected.`,
      event: 'test',
      project_id: project.id,
      project_name: project.name,
      ...(origin ? { link: `${origin}/projects/${project.id}/leads` } : {}),
      details: { test: true },
    };
    try {
      await deliver(url, payload);
      db.prepare(
        "UPDATE project_alert_webhooks SET last_sent_at=?, last_error='' WHERE project_id=?",
      ).run(now(), project.id);
      res.json({ ok: true, settings: publicAlertSettings(db, secrets, project.id) });
    } catch (error) {
      const message =
        error instanceof HttpError
          ? error.message
          : 'Webhook delivery failed. Check the endpoint URL and try again.';
      db.prepare('UPDATE project_alert_webhooks SET last_error=? WHERE project_id=?').run(
        message,
        project.id,
      );
      throw new HttpError(502, message);
    }
  });
}
