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
  const host = url.hostname.replace(/^\[|\]$/g, '');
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

function readStored(db: DB, projectId: number): StoredAlertRow {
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
      last_sent_at: null,
      last_error: '',
      updated_at: '',
    }
  );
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
    const stamp = now();

    db.transaction(() => {
      db.prepare(
        `INSERT INTO project_alert_webhooks
          (project_id, webhook_url, enabled, on_reply, on_hot_open, on_high_upwork, min_upwork_score, last_error, updated_at)
         VALUES (?,?,?,?,?,?,?,'',?)
         ON CONFLICT(project_id) DO UPDATE SET
           webhook_url=excluded.webhook_url,
           enabled=excluded.enabled,
           on_reply=excluded.on_reply,
           on_hot_open=excluded.on_hot_open,
           on_high_upwork=excluded.on_high_upwork,
           min_upwork_score=excluded.min_upwork_score,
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
