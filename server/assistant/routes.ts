import type { Express } from 'express';
import type { AiConfig } from '../ai';
import { adminOnly } from '../auth';
import type { DB } from '../database';
import { usedThisMonth } from './budget';
import { assistantReady, readAssistantSettings, saveAssistantSettings } from './settings';

export interface AssistantDeps {
  db: DB;
  getConfig: () => AiConfig;
  clock: () => number;
}

export function installAssistant(app: Express, deps: AssistantDeps): void {
  const { db, getConfig, clock } = deps;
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
