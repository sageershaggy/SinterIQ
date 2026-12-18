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
  account_id: z.coerce.number().int().positive().optional(),
  person: z.string().trim().max(120).optional(),
  project: z.string().trim().max(40).optional(),
  action: z.string().trim().max(120).optional(),
  from: z.string().trim().max(40).optional(),
  to: z.string().trim().max(40).optional(),
  cursor: z.string().trim().max(120).optional(),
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

interface ParsedCursor {
  created_at: string;
  source_rank: number;
  id: number;
}

function parseAuditCursor(raw: string): ParsedCursor {
  const m = /^(\d{4}-\d{2}-\d{2}T[^|]+)\|(1|2)\|([1-9]\d*)$/.exec(raw);
  if (!m) throw new HttpError(400, 'Invalid pagination cursor.');
  return {
    created_at: m[1],
    source_rank: Number(m[2]),
    id: Number(m[3]),
  };
}

function formatAuditCursor(row: { created_at: string; source_rank: number; id: number }): string {
  return `${row.created_at}|${row.source_rank}|${row.id}`;
}

interface UnifiedAuditRow {
  source: 'audit' | 'auth';
  source_rank: number;
  id: number;
  project_id: number | null;
  project_name: string | null;
  account_id: number | null;
  actor: string;
  action: string;
  detail: string;
  created_at: string;
}

const UNIFIED_AUDIT_CTE = `
  WITH unified AS (
    SELECT
      'audit' AS source,
      1 AS source_rank,
      e.id AS id,
      e.project_id AS project_id,
      p.name AS project_name,
      e.account_id AS account_id,
      COALESCE(a.name, e.actor) AS actor,
      e.actor AS raw_actor,
      e.action AS action,
      e.detail AS detail,
      e.created_at AS created_at
    FROM audit_events e
    LEFT JOIN projects p ON p.id = e.project_id
    LEFT JOIN accounts a ON a.id = e.account_id
    UNION ALL
    SELECT
      'auth' AS source,
      2 AS source_rank,
      ae.id AS id,
      NULL AS project_id,
      NULL AS project_name,
      ae.account_id AS account_id,
      CASE
        WHEN ae.event = 'sign_in' AND a.name IS NOT NULL THEN a.name
        WHEN ae.username_typed != '' THEN ae.username_typed
        ELSE '(blank)'
      END AS actor,
      COALESCE(NULLIF(ae.username_typed, ''), '(blank)') AS raw_actor,
      CASE WHEN ae.event = 'sign_in' THEN 'auth.sign_in' ELSE 'auth.sign_in_failed' END AS action,
      CASE
        WHEN ae.event = 'sign_in' THEN
          'Signed in' || CASE WHEN ae.ip_hash != '' THEN ' (IP ' || ae.ip_hash || ')' ELSE '' END
        ELSE
          'Failed sign-in for "' || COALESCE(NULLIF(ae.username_typed, ''), '(blank)') || '"' ||
          CASE WHEN ae.ip_hash != '' THEN ' (IP ' || ae.ip_hash || ')' ELSE '' END
      END AS detail,
      ae.created_at AS created_at
    FROM auth_events ae
    LEFT JOIN accounts a ON a.id = ae.account_id
  )
`;

/**
 * Installs `GET /api/admin/audit` (Manager only; unavailable in View as).
 * Unifies `audit_events` and `auth_events` with stable account_id filtering, project/action/date
 * filters, keyset cursor paging (stable across live inserts and timestamp ties), and CSV export.
 */
export function installAdminAuditRoutes(app: Express, db: DB) {
  app.get('/api/admin/audit', adminOnly, (req, res) => {
    if (req.viewAs) {
      throw new HttpError(403, 'Audit history is not available while viewing as someone else.');
    }
    const query = adminAuditQuerySchema.parse(req.query);
    const clauses: string[] = [];
    const params: unknown[] = [];

    const resolvedAccountId =
      query.account_id ??
      (query.person && /^[1-9]\d*$/.test(query.person) ? Number(query.person) : undefined);

    if (resolvedAccountId !== undefined) {
      const account = db
        .prepare('SELECT id, name FROM accounts WHERE id=?')
        .get(resolvedAccountId) as { id: number; name: string } | undefined;
      if (account) {
        // Match by stable account_id; for legacy audit_events rows without account_id, only match
        // by actor name when that name is unique across accounts (never conflating duplicate names).
        clauses.push(
          `(u.account_id = ? OR (u.source = 'audit' AND u.account_id IS NULL AND (SELECT COUNT(*) FROM accounts WHERE name = ?) = 1 AND u.raw_actor = ?))`,
        );
        params.push(account.id, account.name, account.name);
      } else {
        clauses.push('1 = 0');
      }
    } else if (query.person) {
      clauses.push('(instr(lower(u.actor), lower(?)) > 0 OR instr(lower(u.raw_actor), lower(?)) > 0)');
      params.push(query.person, query.person);
    }

    if (query.project) {
      if (query.project === 'workspace') {
        clauses.push('u.project_id IS NULL');
      } else if (/^[1-9]\d*$/.test(query.project)) {
        clauses.push('u.project_id = ?');
        params.push(Number(query.project));
      } else {
        throw new HttpError(400, 'Invalid project filter.');
      }
    }

    if (query.action) {
      clauses.push('u.action = ?');
      params.push(query.action);
    }

    if (query.from) {
      clauses.push('u.created_at >= ?');
      params.push(parseDateBound(query.from, false));
    }

    if (query.to) {
      clauses.push('u.created_at <= ?');
      params.push(parseDateBound(query.to, true));
    }

    const baseWhere = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';

    if (query.format === 'csv') {
      const rows = db
        .prepare(
          `${UNIFIED_AUDIT_CTE}
           SELECT u.source, u.source_rank, u.id, u.project_id, u.project_name, u.account_id,
                  u.actor, u.action, u.detail, u.created_at
           FROM unified u
           ${baseWhere}
           ORDER BY u.created_at DESC, u.source_rank DESC, u.id DESC
           LIMIT 10000`,
        )
        .all(...params) as UnifiedAuditRow[];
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
        .prepare(`${UNIFIED_AUDIT_CTE} SELECT COUNT(*) AS n FROM unified u ${baseWhere}`)
        .get(...params) as { n: number }
    ).n;

    let rows: UnifiedAuditRow[];
    let hasMore = false;

    if (query.cursor) {
      const cur = parseAuditCursor(query.cursor);
      const cursorClause =
        '(u.created_at < ? OR (u.created_at = ? AND u.source_rank < ?) OR (u.created_at = ? AND u.source_rank = ? AND u.id < ?))';
      const pagedWhere = clauses.length
        ? 'WHERE ' + [...clauses, cursorClause].join(' AND ')
        : 'WHERE ' + cursorClause;
      const fetched = db
        .prepare(
          `${UNIFIED_AUDIT_CTE}
           SELECT u.source, u.source_rank, u.id, u.project_id, u.project_name, u.account_id,
                  u.actor, u.action, u.detail, u.created_at
           FROM unified u
           ${pagedWhere}
           ORDER BY u.created_at DESC, u.source_rank DESC, u.id DESC
           LIMIT ?`,
        )
        .all(
          ...params,
          cur.created_at,
          cur.created_at,
          cur.source_rank,
          cur.created_at,
          cur.source_rank,
          cur.id,
          query.page_size + 1,
        ) as UnifiedAuditRow[];
      hasMore = fetched.length > query.page_size;
      rows = hasMore ? fetched.slice(0, query.page_size) : fetched;
    } else {
      const offset = (query.page - 1) * query.page_size;
      const fetched = db
        .prepare(
          `${UNIFIED_AUDIT_CTE}
           SELECT u.source, u.source_rank, u.id, u.project_id, u.project_name, u.account_id,
                  u.actor, u.action, u.detail, u.created_at
           FROM unified u
           ${baseWhere}
           ORDER BY u.created_at DESC, u.source_rank DESC, u.id DESC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, query.page_size + 1, offset) as UnifiedAuditRow[];
      hasMore = fetched.length > query.page_size;
      rows = hasMore ? fetched.slice(0, query.page_size) : fetched;
    }

    const nextCursor = hasMore && rows.length > 0 ? formatAuditCursor(rows[rows.length - 1]) : null;

    const distinctActions = (
      db
        .prepare(
          `SELECT DISTINCT action FROM (
             SELECT action FROM audit_events
             UNION
             SELECT CASE WHEN event = 'sign_in' THEN 'auth.sign_in' ELSE 'auth.sign_in_failed' END AS action FROM auth_events
           ) ORDER BY action`,
        )
        .all() as Array<{ action: string }>
    ).map((r) => ({ action: r.action, label: auditActionLabel(r.action) }));

    const accounts = db
      .prepare(
        'SELECT id, name, username, removed_at FROM accounts ORDER BY name COLLATE NOCASE, id',
      )
      .all() as Array<{ id: number; name: string; username: string; removed_at: string | null }>;

    res.json({
      items: rows.map((row) => ({
        uid: `${row.source}:${row.id}`,
        source: row.source,
        id: row.id,
        created_at: row.created_at,
        account_id: row.account_id,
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
      has_more: hasMore,
      next_cursor: nextCursor,
      actions: distinctActions,
      accounts: accounts.map((a) => ({
        id: a.id,
        name: a.name,
        username: a.username,
        removed: Boolean(a.removed_at),
      })),
      people: accounts.map((a) => a.name),
    });
  });
}
