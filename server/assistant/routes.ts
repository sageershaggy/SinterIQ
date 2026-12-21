import type { Express } from 'express';
import { assistantAccessDenied } from '../../shared/project-ai';
import type { AiConfig } from '../ai';
import { adminOnly } from '../auth';
import type { DB } from '../database';
import { getProject } from '../lead-query';
import { positiveId } from '../validation';
import { confirmCompany, recoverCompanyActions } from './company-actions';
import { assistantAllowed, assistantProject, liveAccess } from './access';
import { assistantMembers, replaceAssistantMembers } from './members';
import type { ChangeContext } from './changes';
import { listActions, readAction, settleAction } from './actions';
import { readSuggestions } from './suggestions';
import { readBrief, type ListDueTasks } from './brief';
import { usedThisMonth } from './budget';
import { AiFailure, type Converse } from './converse';
import { assistantReady, readAssistantSettings, saveAssistantSettings } from './settings';
import { deleteThread, listThreads, readThread } from './threads';
import { createTurns } from './turn';
import { installAnswers } from './answers';
import { trainingRules } from './coach';

export interface AssistantDeps {
  discovery?: () => import('./find-companies').Discovery;
  fetchWebsite?: typeof import('../network').fetchWebsite;
  db: DB;
  getConfig: (id?: number) => AiConfig | null;
  converse: Converse;
  clock: () => number;
  operations: () => import('./changes').Operations;
  funnels?: ChangeContext['funnels'];
  listDueTasks?: ListDueTasks;
}

export function installAssistant(app: Express, deps: AssistantDeps) {
  const { db, getConfig, clock } = deps;
  recoverCompanyActions(db, clock);
  const turns = createTurns(deps);
  installAnswers(app, db);
  app.get('/api/projects/:projectId/training/must-have', (req, res) => {
    const p = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(
      trainingRules(db, p)
        .filter((rule) => rule.must_have)
        .map((rule) => rule.number),
    );
  });
  app.get('/api/projects/:projectId/assistant/members', adminOnly, (req, res) => {
    const project = assistantProject(db, req);
    res.set('Cache-Control', 'no-store').json(assistantMembers(db, project.id));
  });
  app.put('/api/projects/:projectId/assistant/members', adminOnly, (req, res) => {
    const project = assistantProject(db, req);
    res.json(replaceAssistantMembers(db, project.id, req.body, req.user.name));
  });

  app.get('/api/projects/:projectId/assistant/brief', (req, res) => {
    const project = assistantProject(db, req, 'preview');
    const person =
      req.viewAs?.id.toString() ??
      (typeof req.query.person === 'string' ? req.query.person : undefined);
    const tz = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    res.json(readBrief(db, project, req.user, { person, tz }, clock, deps.listDueTasks));
  });

  app.get('/api/projects/:projectId/assistant/suggestions', (req, res) => {
    const project = assistantProject(db, req, 'preview');
    const companyId =
      req.query.company_id === undefined ? undefined : positiveId(req.query.company_id);
    const view = typeof req.query.view === 'string' ? req.query.view : '';
    const tz = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    res
      .set('Cache-Control', 'no-store')
      .json(
        readSuggestions(
          db,
          project,
          req.viewAs ?? req.user,
          !!req.viewAs,
          view,
          companyId,
          clock(),
          tz,
        ),
      );
  });

  app.get('/api/projects/:projectId/assistant/status', (req, res) => {
    const project = assistantProject(db, req, 'status');
    res.set('Cache-Control', 'no-store');
    if (!assistantAllowed(db, project.id, req.user)) {
      res.json({ ready: false, allowed: false, reason: 'not_allowed', message: assistantAccessDenied });
      return;
    }
    let status: ReturnType<typeof assistantReady>;
    try {
      status = assistantReady(db, getConfig(project.id), project.id);
    } catch {
      status = { ready: false, reason: 'locked' };
    }
    res.json(req.user.role === 'admin' ? status : { ready: status.ready });
  });
  app.get('/api/projects/:projectId/assistant/threads', (req, res) => {
    const project = assistantProject(db, req);
    res.json(listThreads(db, project.id, req.user, req.query.before));
  });
  app.get('/api/projects/:projectId/assistant/threads/:id', (req, res) => {
    const project = assistantProject(db, req);
    res.json(readThread(db, project.id, req.user, req.params.id, req.query.before, clock));
  });
  app.get('/api/projects/:projectId/assistant/actions', (req, res) => {
    const project = assistantProject(db, req);
    const current = liveAccess(db, {
      projectId: project.id,
      accountId: req.user.id,
      role: req.user.role,
      sessionHash: req.sessionHash,
    })();
    res.json(
      listActions(
        db,
        project.id,
        current.user,
        clock(),
        req.query.before === undefined ? undefined : positiveId(req.query.before),
      ),
    );
  });
  app.get('/api/projects/:projectId/assistant/actions/:id', (req, res) => {
    const project = assistantProject(db, req);
    const current = liveAccess(db, {
      projectId: project.id,
      accountId: req.user.id,
      role: req.user.role,
      sessionHash: req.sessionHash,
    })();
    res.json({ action: readAction(db, project.id, current.user, req.params.id, clock()) });
  });
  for (const verb of ['confirm', 'cancel'] as const) {
    app.post(`/api/projects/:projectId/assistant/actions/:id/${verb}`, async (req, res) => {
      const { id: projectId } = assistantProject(db, req);
      const access = liveAccess(db, {
        projectId,
        accountId: req.user.id,
        role: req.user.role,
        sessionHash: req.sessionHash,
      });
      if (verb === 'confirm')
        await confirmCompany(deps, access, req.params.id, req.body, turns.active);
      const action = db
        .transaction(() => {
          const { project, user } = access();
          return settleAction(
            db,
            project,
            user,
            req.params.id,
            verb,
            req.body,
            clock,
            deps.operations(),
            deps.funnels,
          );
        })
        .immediate();
      res.json({ action });
    });
  }
  app.delete('/api/projects/:projectId/assistant/threads/:id', (req, res) => {
    const project = assistantProject(db, req);
    deleteThread(db, project.id, req.user, req.params.id);
    res.json({ ok: true });
  });
  app.post('/api/projects/:projectId/assistant/messages', async (req, res) => {
    const project = assistantProject(db, req);
    try {
      res.json(await turns.run(project.id, req.user, req.sessionHash, req.body));
    } catch (error) {
      if (!(error instanceof AiFailure)) throw error;
      res.status(502).json({
        error: 'The assistant could not answer. Your message was not lost. Try again.',
        ...(req.user.role === 'admin' ? { kind: error.kind } : {}),
      });
    }
  });

  app.get('/api/settings/assistant', adminOnly, (_req, res) => {
    const config = getConfig()!;
    res.json({
      ...readAssistantSettings(db),
      used_this_month: usedThisMonth(db, clock(), null),
      reason: assistantReady(db, config).reason,
      provider: config.provider,
      model: config.model,
    });
  });
  app.put('/api/settings/assistant', adminOnly, (req, res) => {
    res.json(saveAssistantSettings(db, req.body, req.user.name));
  });
  return { busy: turns.busy };
}
