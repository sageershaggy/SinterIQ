import type { Express, Request } from 'express';
import { z } from 'zod';
import { audit, type DB } from './database';
import { adminOnly } from './auth';
import { HttpError } from './validation';
import { advanceStage, currentStage } from './stages';
import { auditActionLabel } from '../shared/audit-labels';
import { csvCell } from '../shared/csv';
import { isAtOrAfterReplied } from '../shared/stages';
import {
  auditUsageSummary,
  finishAudit,
  getLiveLeadAudit,
  getWeekAuditsSummary,
  parseMondayWeek,
  recordManualAudit,
  releaseAudit,
  reserveAudit,
  voidAudit,
  weekStart,
} from './audits';

export function getAuditSettings(db: DB) {
  const read = db.prepare('SELECT value FROM settings WHERE key=?').pluck();
  return {
    weekly_cap: z.coerce
      .number()
      .int()
      .min(0)
      .max(100)
      .parse(read.get('audit_weekly_cap') ?? 10),
    stage_enabled: read.get('stage_audit_sent_enabled') !== '0',
    time_zone: String(read.get('workspace_time_zone') || 'Asia/Dubai'),
  };
}

function advance(db: DB, projectId: number, leadId: number) {
  if (getAuditSettings(db).stage_enabled && currentStage(db, projectId, leadId) === 'REPLIED') {
    advanceStage(db, { projectId, leadId, to: 'AUDIT_SENT' });
  }
}

export function createVideoAudit(db: DB) {
  return {
    reserve(projectId: number, leadId: number, videoId: number, userId: number) {
      return db
        .transaction(() => {
          if (currentStage(db, projectId, leadId) !== 'REPLIED') return null;
          const actor = db
            .prepare('SELECT name FROM accounts WHERE id=? AND active=1 AND removed_at IS NULL')
            .pluck()
            .get(userId);
          if (typeof actor !== 'string') throw new HttpError(403, 'Account unavailable.');
          const settings = getAuditSettings(db);
          return reserveAudit(db, {
            projectId,
            leadId,
            videoId,
            channel: 'VIDEO_EMAIL',
            sentById: userId,
            sentBy: actor,
            cap: settings.weekly_cap,
            timeZone: settings.time_zone,
          }).audit.id;
        })
        .immediate();
    },
    finish(auditId: number, messageId: number, projectId: number, leadId: number) {
      db.transaction(() => {
        finishAudit(db, { auditId, messageId, projectId, leadId });
        advance(db, projectId, leadId);
      })();
    },
    release(auditId: number, projectId: number, leadId: number) {
      releaseAudit(db, { auditId, projectId, leadId });
    },
  };
}

export function installAudits(
  app: Express,
  db: DB,
  canReach: (db: DB, user: Request['user'], projectId: number) => boolean,
) {
  const path = '/api/projects/:projectId/leads/:leadId/audit';
  function company(req: Request) {
    const projectId = z.coerce.number().int().positive().parse(req.params.projectId);
    const leadId = z.coerce.number().int().positive().parse(req.params.leadId);
    const lead = db
      .prepare('SELECT archived_at FROM leads WHERE project_id=? AND id=?')
      .get(projectId, leadId) as { archived_at: string | null } | undefined;
    if (!lead || !canReach(db, req.user, projectId)) throw new HttpError(404, 'Company not found.');
    return { projectId, leadId, archived: !!lead.archived_at };
  }
  const options = () => {
    const { weekly_cap: cap, time_zone: timeZone, stage_enabled } = getAuditSettings(db);
    const nowMs = Date.now();
    return { cap, timeZone, stage_enabled, nowMs, weekStart: weekStart(nowMs, timeZone) };
  };
  app.get('/api/settings/audits', adminOnly, (_req, res) => {
    res.json(getAuditSettings(db));
  });
  app.put('/api/settings/audits', adminOnly, (req, res) => {
    const value = z
      .object({ weekly_cap: z.number().int().min(0).max(100), stage_enabled: z.boolean() })
      .strict()
      .parse(req.body);
    db.transaction(() => {
      const save = db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)');
      save.run('audit_weekly_cap', String(value.weekly_cap));
      save.run('stage_audit_sent_enabled', value.stage_enabled ? '1' : '0');
      audit(db, null, req.user.name, 'settings.audit_cap_updated', JSON.stringify(value));
    })();
    res.json(getAuditSettings(db));
  });
  app.get('/api/audits/week', (req, res) => {
    const opts = options();
    if (req.query.week !== undefined) opts.weekStart = parseMondayWeek(req.query.week);
    if (req.query.summary === '1') {
      res.json({ ...auditUsageSummary(db, opts), stage_enabled: opts.stage_enabled });
      return;
    }
    const projectIds =
      req.user.role === 'admin'
        ? undefined
        : (db
            .prepare('SELECT project_id FROM project_members WHERE account_id=?')
            .pluck()
            .all(req.user.id) as number[]);
    res.json({
      ...getWeekAuditsSummary(db, { ...opts, projectIds }),
      stage_enabled: opts.stage_enabled,
    });
  });
  app.get(path, (req, res) => {
    const { projectId, leadId } = company(req);
    const opts = options();
    res.json({
      audit: getLiveLeadAudit(db, projectId, leadId),
      usage: auditUsageSummary(db, opts),
      stage_enabled: opts.stage_enabled,
    });
  });
  app.post(path, (req, res) => {
    const { note } = z
      .object({ note: z.string().max(500).optional() })
      .strict()
      .parse(req.body ?? {});
    const result = db
      .transaction(() => {
        const { projectId, leadId, archived } = company(req);
        if (archived || !isAtOrAfterReplied(currentStage(db, projectId, leadId)))
          throw new HttpError(409, 'Record the audit after the company replies.');
        const recorded = recordManualAudit(db, {
          ...options(),
          projectId,
          leadId,
          sentBy: req.user.name,
          sentById: req.user.id,
          note,
        });
        if (recorded.created) {
          advance(db, projectId, leadId);
          audit(db, projectId, req.user.name, 'audit.recorded', 'Company ' + leadId);
        }
        return recorded;
      })
      .immediate();
    res.status(result.created ? 201 : 200).json(result);
  });
  app.post(path + '/void', adminOnly, (req, res) => {
    const { projectId, leadId } = company(req);
    const auditId = z.number().int().positive().optional().parse(req.body?.audit_id);
    const result = db
      .transaction(() => {
        if (getLiveLeadAudit(db, projectId, leadId)?.status === 'RESERVED')
          throw new HttpError(409, 'Audit delivery is still pending.');
        const row = voidAudit(db, { projectId, leadId, auditId, voidedBy: req.user.name });
        audit(db, projectId, req.user.name, 'audit.voided', 'Company ' + leadId);
        return row;
      })
      .immediate();
    res.json({ audit: result, usage: auditUsageSummary(db, options()) });
  });
}

const adminAuditQuerySchema = z.object({
  person: z.string().trim().max(120).optional(),
  project: z.string().trim().max(40).optional(),
  action: z.string().trim().max(120).optional(),
  from: z.string().trim().max(40).optional(),
  to: z.string().trim().max(40).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  page_size: z.coerce.number().int().min(1).max(200).default(50),
  format: z.enum(['json', 'csv']).default('json'),
});

function parseDateBound(raw: string, endOfDay: boolean): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return endOfDay ? `${raw}T23:59:59.999Z` : `${raw}T00:00:00.000Z`;
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new HttpError(400, 'Enter a valid date or timestamp.');
  }
  return new Date(ms).toISOString();
}

interface RawAuditRow {
  id: number;
  project_id: number | null;
  project_name: string | null;
  actor: string;
  action: string;
  detail: string;
  created_at: string;
}

/**
 * Installs `GET /api/admin/audit` (Manager only; unavailable in View as).
 * Supports filtering by person, project, action, from, to, paging, and CSV export.
 */
export function installAdminAuditRoutes(app: Express, db: DB) {
  app.get('/api/admin/audit', adminOnly, (req, res) => {
    if (req.viewAs) {
      throw new HttpError(403, 'Audit history is not available while viewing as someone else.');
    }
    const query = adminAuditQuerySchema.parse(req.query);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (query.person) {
      if (/^[1-9]\d*$/.test(query.person)) {
        const account = db
          .prepare('SELECT name, username FROM accounts WHERE id=?')
          .get(Number(query.person)) as { name: string; username: string } | undefined;
        if (account) {
          clauses.push('(e.actor = ? OR lower(e.actor) = lower(?))');
          params.push(account.name, account.username);
        } else {
          clauses.push('1 = 0');
        }
      } else {
        clauses.push('instr(lower(e.actor), lower(?)) > 0');
        params.push(query.person);
      }
    }

    if (query.project) {
      if (query.project === 'workspace') {
        clauses.push('e.project_id IS NULL');
      } else if (/^[1-9]\d*$/.test(query.project)) {
        clauses.push('e.project_id = ?');
        params.push(Number(query.project));
      } else {
        throw new HttpError(400, 'Invalid project filter.');
      }
    }

    if (query.action) {
      clauses.push('e.action = ?');
      params.push(query.action);
    }

    if (query.from) {
      clauses.push('e.created_at >= ?');
      params.push(parseDateBound(query.from, false));
    }

    if (query.to) {
      clauses.push('e.created_at <= ?');
      params.push(parseDateBound(query.to, true));
    }

    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';

    if (query.format === 'csv') {
      const rows = db
        .prepare(
          `SELECT e.id, e.project_id, p.name AS project_name, e.actor, e.action, e.detail, e.created_at
           FROM audit_events e
           LEFT JOIN projects p ON p.id = e.project_id
           ${where}
           ORDER BY e.created_at DESC, e.id DESC
           LIMIT 10000`,
        )
        .all(...params) as RawAuditRow[];
      const lines = [
        ['Time', 'Person', 'Project', 'Action', 'Details'].map(csvCell).join(','),
        ...rows.map((row) =>
          [
            row.created_at,
            row.actor,
            row.project_name ?? 'Workspace',
            auditActionLabel(row.action),
            row.detail,
          ]
            .map(csvCell)
            .join(','),
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="audit-history.csv"');
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(lines.join('\r\n') + '\r\n');
      return;
    }

    const total = (
      db
        .prepare(`SELECT COUNT(*) AS n FROM audit_events e ${where}`)
        .get(...params) as { n: number }
    ).n;
    const offset = (query.page - 1) * query.page_size;
    const rows = db
      .prepare(
        `SELECT e.id, e.project_id, p.name AS project_name, e.actor, e.action, e.detail, e.created_at
         FROM audit_events e
         LEFT JOIN projects p ON p.id = e.project_id
         ${where}
         ORDER BY e.created_at DESC, e.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, query.page_size, offset) as RawAuditRow[];

    const distinctActions = (
      db.prepare('SELECT DISTINCT action FROM audit_events ORDER BY action').all() as Array<{
        action: string;
      }>
    ).map((r) => ({ action: r.action, label: auditActionLabel(r.action) }));

    const distinctPeople = (
      db
        .prepare("SELECT DISTINCT actor FROM audit_events WHERE actor != '' ORDER BY actor COLLATE NOCASE LIMIT 200")
        .all() as Array<{ actor: string }>
    ).map((r) => r.actor);

    res.json({
      items: rows.map((row) => ({
        id: row.id,
        created_at: row.created_at,
        actor: row.actor,
        project_id: row.project_id,
        project_name: row.project_name,
        action: row.action,
        action_label: auditActionLabel(row.action),
        detail: row.detail,
      })),
      total,
      page: query.page,
      page_size: query.page_size,
      has_more: offset + rows.length < total,
      actions: distinctActions,
      people: distinctPeople,
    });
  });
}
