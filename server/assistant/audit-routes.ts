import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from '../auth';
import { audit } from '../database';
import { HttpError, positiveId } from '../validation';
import { assistantProject } from './access';
import { configureToolAudit, purgeToolEvents, toolAlerts } from './audit';
import { assistantMembers } from './members';
import { installAssistant as installChat, type AssistantDeps } from './routes';
import { readToolSettings } from './settings';

const id = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(positiveId);
const filters = z.strictObject({
  account: id.optional(),
  outcome: z.enum(['ok', 'refused', 'error']).optional(),
  before: id.optional(),
});
const settings = z
  .strictObject({
    assistant_send_enabled: z.boolean().optional(),
    off: z.boolean().optional(),
    daily_limit: z.int().min(50).max(5000).optional(),
  })
  .refine(
    (v) =>
      v.assistant_send_enabled !== undefined || v.off !== undefined || v.daily_limit !== undefined,
  );
const block = z.strictObject({ blocked: z.boolean() });

// Keep the single Assistant mount and the existing chat installer's return value.
export function installAssistant(app: Express, deps: AssistantDeps) {
  const { db, clock } = deps;
  configureToolAudit(db, clock);
  purgeToolEvents(db, clock());
  const retention = setInterval(() => {
    if (!db.open) return clearInterval(retention);
    try {
      purgeToolEvents(db, clock());
    } catch {
      // Retry a busy database on the next daily pass.
    }
  }, 86_400_000);
  retention.unref();

  app.get('/api/projects/:projectId/assistant/audit', adminOnly, (req, res) => {
    const { id: projectId } = assistantProject(db, req);
    const { account, outcome, before } = filters.parse(req.query);
    const events = db
      .prepare(
        `
      SELECT id,created_at,turn_id,account_id,project_id,tool,action,args_fp,outcome,code,rows,plan_id,event
      FROM assistant_tool_events WHERE project_id=@projectId
        AND (@account IS NULL OR account_id=@account)
        AND (@outcome IS NULL OR outcome=@outcome)
        AND (@before IS NULL OR id < @before)
      ORDER BY id DESC LIMIT 51
    `,
      )
      .all({
        projectId,
        account: account ?? null,
        outcome: outcome ?? null,
        before: before ?? null,
      }) as { id: number }[];
    const blocked = db
      .prepare('SELECT account_id FROM assistant_blocked WHERE project_id=? ORDER BY account_id')
      .pluck()
      .all(projectId);
    res.set('Cache-Control', 'no-store').json({
      events: events.slice(0, 50),
      next_before: events.length > 50 ? events[49].id : null,
      alerts: toolAlerts(db, projectId, clock()),
      settings: readToolSettings(db, projectId),
      blocked,
    });
  });

  app.put('/api/projects/:projectId/assistant/tools', adminOnly, (req, res) => {
    const { id: projectId } = assistantProject(db, req);
    const input = settings.parse(req.body);
    const saved = db
      .transaction(() => {
        const next = { ...readToolSettings(db, projectId), ...input };
        db.prepare(
          `
        INSERT INTO assistant_tool_settings(project_id, off, daily_limit, assistant_send_enabled) VALUES(?,?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET off=excluded.off, daily_limit=excluded.daily_limit, assistant_send_enabled=excluded.assistant_send_enabled
      `,
        ).run(projectId, Number(next.off), next.daily_limit, Number(next.assistant_send_enabled));
        audit(
          db,
          projectId,
          req.user.name,
          'assistant.tools',
          `Tools ${next.off ? 'off' : 'on'}. Daily limit ${next.daily_limit}. Email scheduling ${next.assistant_send_enabled ? 'on' : 'off'}.`,
        );
        return next;
      })
      .immediate();
    res.set('Cache-Control', 'no-store').json(saved);
  });

  app.put('/api/projects/:projectId/assistant/members/:accountId/block', adminOnly, (req, res) => {
    const { id: projectId } = assistantProject(db, req);
    const accountId = id.parse(req.params.accountId);
    const { blocked } = block.parse(req.body);
    db.transaction(() => {
      if (!assistantMembers(db, projectId).members.some((m) => m.id === accountId))
        throw new HttpError(404, 'Project member not found.');
      if (blocked)
        db.prepare(
          'INSERT INTO assistant_blocked(project_id,account_id) VALUES(?,?) ON CONFLICT DO NOTHING',
        ).run(projectId, accountId);
      else
        db.prepare('DELETE FROM assistant_blocked WHERE project_id=? AND account_id=?').run(
          projectId,
          accountId,
        );
      audit(
        db,
        projectId,
        req.user.name,
        'assistant.tools.block',
        `Account #${accountId} ${blocked ? 'blocked' : 'unblocked'}.`,
      );
    }).immediate();
    res.set('Cache-Control', 'no-store').json({ blocked });
  });
  return installChat(app, deps);
}
