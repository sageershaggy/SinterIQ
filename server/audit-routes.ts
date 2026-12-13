import type { Express, Request } from 'express';
import { z } from 'zod';
import { audit, type DB } from './database';
import { adminOnly } from './auth';
import { HttpError } from './validation';
import { advanceStage, currentStage } from './stages';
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
