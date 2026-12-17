import type { Express } from 'express';
import type { AiConfig } from '../ai';
import { adminOnly } from '../auth';
import type { DB } from '../database';
import { getProject } from '../lead-query';
import { HttpError, positiveId } from '../validation';
import { readBrief } from './brief';
import { usedThisMonth } from './budget';
import { assistantReady, readAssistantSettings, saveAssistantSettings } from './settings';

export interface AssistantDeps {
  db: DB;
  getConfig: () => AiConfig;
  clock: () => number;
}

export function installAssistant(app: Express, deps: AssistantDeps): void {
  const { db, getConfig, clock } = deps;
  app.get('/api/projects/:projectId/assistant/brief', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (project.archived_at)
      throw new HttpError(409, 'This project is archived. Restore it first.');
    const person =
      req.viewAs?.id.toString() ??
      (typeof req.query.person === 'string' ? req.query.person : undefined);
    const tz = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    res.json(readBrief(db, project, req.user, { person, tz }, clock));
  });

  app.get('/api/settings/assistant', adminOnly, (_req, res) => {
    const config = getConfig();
    res.json({
      ...readAssistantSettings(db),
      used_this_month: usedThisMonth(db, clock()),
      reason: assistantReady(db, config).reason,
      provider: config.provider,
      model: config.model,
    });
  });
  app.put('/api/settings/assistant', adminOnly, (req, res) => {
    res.json(saveAssistantSettings(db, req.body, req.user.name));
  });
}
