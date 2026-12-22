import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { assistantAccessDenied } from '../../shared/project-ai';
import type { AgyConfig, AiConfig } from '../ai';
import { adminOnly } from '../auth';
import type { DB } from '../database';
import { getProject } from '../lead-query';
import { HttpError, positiveId } from '../validation';
import { confirmCompany, recoverCompanyActions } from './company-actions';
import { assistantAllowed, assistantProject, liveAccess } from './access';
import { failureCode, newTurnId, recordToolEvent } from './audit';
import { executionGuard } from './guard';
import { assistantMembers, replaceAssistantMembers } from './members';
import { matchesChangePlan, planChange, type ChangePlan, type ChangeContext } from './changes';
import { savedAction, listActions, readAction, settleAction } from './actions';
import { readSuggestions } from './suggestions';
import { readBrief, type ListDueTasks } from './brief';
import { usedThisMonth } from './budget';
import { AiFailure, type Converse } from './converse';
import { AI_UNAVAILABLE, isLiveUnavailable } from './live';
import {
  assistantReady,
  readAssistantSettings,
  saveAssistantSettings,
  testedEngines,
} from './settings';
import { deleteThread, listThreads, readThread, ownedThread } from './threads';
import { createTurns } from './turn';
import { installAnswers } from './answers';
import { trainingRules } from './coach';

export interface AssistantDeps {
  discovery?: () => import('./find-companies').Discovery;
  fetchWebsite?: typeof import('../network').fetchWebsite;
  db: DB;
  getConfig: (id?: number) => AiConfig | null;
  /** The agy route config for an in-house project on agy (live engine chat), else null. */
  liveConfig?: (id: number) => AgyConfig | null;
  /**
   * The agy job route (server/agy.ts, metered as research) for Assistant work that needs a single
   * AI call, such as Fill details on an agy project. Null unless the project runs on agy.
   */
  agyJob?: (
    projectId: number,
    actor: string,
  ) => { config: import('../ai').GenerationConfig; generate: import('../ai').Generate } | null;
  converse: Converse;
  /** Test-only: sees every chat request and reply on every route. Never set in production. */
  observe?: (
    request: import('./converse').ConverseRequest,
    reply: import('./converse').ConverseReply,
  ) => void;
  clock: () => number;
  operations: () => import('./changes').Operations;
  funnels?: ChangeContext['funnels'];
  previewEmail?: ChangeContext['previewEmail'];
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
    res
      .set('Cache-Control', 'no-store')
      .json(replaceAssistantMembers(db, project.id, req.body, req.user.name));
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
      res.json({
        ready: false,
        allowed: false,
        reason: 'not_allowed',
        message: assistantAccessDenied,
      });
      return;
    }
    let status: ReturnType<typeof assistantReady>;
    try {
      status = assistantReady(
        db,
        deps.liveConfig?.(project.id) ?? getConfig(project.id),
        project.id,
      );
    } catch {
      status = { ready: false, reason: 'locked' };
    }
    const message = status.reason === 'unavailable' ? { message: AI_UNAVAILABLE } : {};
    res.json(
      req.user.role === 'admin' ? { ...status, ...message } : { ready: status.ready, ...message },
    );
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
  // Generate outside SQLite. Rebuild the same plan before each paid call and
  // again in applyChange, so cancellation, expiry and access changes win.
  async function generateSequence(
    access: ReturnType<typeof liveAccess>,
    id: string,
    body: unknown,
    reserveAttempt: (row: { plan_json: string }, plan: ChangePlan) => void,
  ) {
    const { user, project } = access();
    if (savedAction(db, project.id, user, id).status !== 'waiting') return;
    z.strictObject({}).parse(body ?? {});
    if (turns.active.has(user.id)) throw new HttpError(409, 'Wait for the current answer.');
    turns.active.set(user.id, project.id);
    try {
      const emails: import('../../shared/funnels').FunnelStep[] = [];
      for (;;) {
        const current = access();
        const row = savedAction(db, project.id, user, id);
        const plan = JSON.parse(row.plan_json) as ChangePlan;
        const r = plan.request;
        if (
          row.status !== 'waiting' ||
          clock() >= row.expires_at ||
          r.kind !== 'sequence_draft' ||
          !matchesChangePlan(
            planChange({ db, ...current, clock, funnels: deps.funnels }, r, []),
            plan,
          )
        )
          throw new HttpError(409, 'This draft changed or expired. Ask again.');
        if (r.based_on_sequence_id) return;
        const briefs = r.steps.filter((s) => s.channel === 'email').map((s) => s.brief);
        const batch = briefs.slice(emails.length, emails.length + 4);
        const draft = await deps.operations().generateFunnelDraft(
          current.project,
          user,
          {
            audience: r.audience,
            step_count: batch.length,
            include_ab_test: false,
            greeting_style: 'team',
          },
          {
            emailBriefs: batch,
            onAdmitted: emails.length ? undefined : () => reserveAttempt(row, plan),
          },
        );
        if (draft.steps.length !== batch.length)
          throw new HttpError(502, 'The AI returned an incomplete draft.');
        emails.push(...draft.steps);
        if (emails.length === briefs.length) return emails;
      }
    } finally {
      turns.active.delete(user.id);
    }
  }
  for (const verb of ['confirm', 'cancel', 'undo'] as const) {
    app.post(`/api/projects/:projectId/assistant/actions/:id/${verb}`, async (req, res) => {
      const { id: projectId } = assistantProject(db, req);
      const start = {
        projectId,
        accountId: req.user.id,
        role: req.user.role,
        sessionHash: req.sessionHash,
      };
      const owner = db
        .prepare('SELECT account_id, kind FROM assistant_actions WHERE project_id=? AND id=?')
        .get(projectId, req.params.id) as { account_id: number; kind: string } | undefined;
      // Cancel always works. Confirm and Undo also need the switches on. Someone else's card stays "not
      // found" (settleAction scopes by owner), so its existence is never revealed.
      const mine = owner?.account_id === req.user.id;
      const access =
        verb !== 'cancel' && mine
          ? executionGuard(db, start, { planAccountId: owner.account_id })
          : liveAccess(db, start);
      const log = (outcome: 'ok' | 'refused' | 'error', code?: string) =>
        recordToolEvent(db, {
          turnId: newTurnId(),
          accountId: req.user.id,
          projectId,
          tool: verb,
          action: mine ? owner.kind : undefined,
          planId: mine ? req.params.id : undefined,
          outcome,
          code,
          event: verb,
        });
      let finalAttempt = false;
      // One attempt per Confirm, even for two batches. A rate refusal before
      // the first batch never consumes an attempt.
      function reserveAttempt(row: { plan_json: string }, plan: ChangePlan) {
        const attempts = plan.generationAttempts ?? 0;
        finalAttempt = attempts >= 1;
        if (attempts >= 2) throw new HttpError(409, 'No generation attempts remain.');
        const result = db
          .prepare(
            `UPDATE assistant_actions SET plan_json=json_set(plan_json,'$.generationAttempts',?)
           WHERE project_id=? AND account_id=? AND id=? AND kind='sequence_draft'
             AND status='waiting' AND plan_json=?`,
          )
          .run(attempts + 1, projectId, req.user.id, req.params.id, row.plan_json);
        if (!result.changes) throw new HttpError(409, 'This draft changed or expired. Ask again.');
      }
      try {
        if (verb === 'confirm')
          await confirmCompany(deps, access, req.params.id, req.body, turns.active);
        const emails =
          verb === 'confirm' && mine && owner.kind === 'sequence_draft'
            ? await generateSequence(access, req.params.id, req.body, reserveAttempt)
            : undefined;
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
              emails,
            );
          })
          .immediate();
        log('ok');
        res.json({ action });
      } catch (error) {
        if (finalAttempt) {
          const message = 'Generation failed twice. Ask again to make a new draft.';
          const result = db
            .prepare(
              `UPDATE assistant_actions SET status='failed',settled_at=?,
               plan_json=json_set(plan_json,'$.title',?)
             WHERE project_id=? AND account_id=? AND id=? AND kind='sequence_draft'
               AND status='waiting' AND json_extract(plan_json,'$.generationAttempts')=2`,
            )
            .run(new Date(clock()).toISOString(), message, projectId, req.user.id, req.params.id);
          if (result.changes && !(error instanceof HttpError && error.status === 429))
            error = new HttpError(error instanceof HttpError ? error.status : 502, message);
        }
        const code = (error as { code?: unknown }).code;
        const reason =
          typeof code === 'string'
            ? code
            : error instanceof HttpError
              ? failureCode(error.status, error.message)
              : error instanceof z.ZodError
                ? 'invalid_input'
                : 'failed';
        if (
          verb === 'confirm' &&
          mine &&
          reason === 'stale' &&
          error instanceof HttpError &&
          !Object.hasOwn(req.body ?? {}, 'selected') &&
          /unavailable|changed|no longer|already assigned|no assignments/i.test(error.message)
        ) {
          db.prepare(
            `UPDATE assistant_actions SET status='failed', settled_at=?,plan_json=json_set(plan_json,'$.failureCode','stale')
            WHERE project_id=? AND account_id=? AND id=? AND status='waiting' AND json_extract(plan_json,'$.replay.tool') IS NOT NULL
              AND EXISTS (SELECT 1 FROM assistant_threads t WHERE t.project_id=assistant_actions.project_id AND t.id=assistant_actions.thread_id AND t.role=?)`,
          ).run(
            new Date(clock()).toISOString(),
            projectId,
            req.user.id,
            req.params.id,
            req.user.role,
          );
        }
        log(error instanceof HttpError && error.status < 500 ? 'refused' : 'error', reason);
        throw error;
      }
    });
  }
  app.delete('/api/projects/:projectId/assistant/threads/:id/state', (req, res) => {
    const project = assistantProject(db, req);
    const { id } = ownedThread(db, project.id, req.user, req.params.id);
    db.prepare(
      'DELETE FROM assistant_thread_state WHERE project_id=? AND thread_id=? AND account_id=? AND role=?',
    ).run(project.id, id, req.user.id, req.user.role);
    res.json({ ok: true });
  });
  app.delete('/api/projects/:projectId/assistant/threads/:id', (req, res) => {
    const project = assistantProject(db, req);
    deleteThread(db, project.id, req.user, req.params.id);
    res.json({ ok: true });
  });
  // A question whose live reply was lost: fetch the saved answer instead of asking again.
  app.get('/api/projects/:projectId/assistant/turns/:clientTurnId', (req, res) => {
    const project = assistantProject(db, req);
    const id = String(req.params.clientTurnId);
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new HttpError(400, 'Invalid question id.');
    const saved = turns.savedTurn(project.id, req.user, id);
    if (saved) return void res.json(saved);
    if (turns.active.get(req.user.id) === project.id)
      return void res.status(202).json({ pending: true });
    res.status(404).json({ error: 'This question has no saved answer. Ask again.' });
  });
  /**
   * The live form of the message route: Server-Sent Events with ack, thinking and step progress,
   * then one final event carrying exactly the JSON body of the plain route. Closing the
   * connection stops the turn. The outcome is left in res.locals for the quality observer.
   */
  async function streamTurn(req: Request, res: Response, projectId: number) {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const write = (event: string, data: unknown) => {
      if (!res.writableEnded && !res.destroyed)
        res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
    };
    let outcome: { status: number; payload: Record<string, unknown> };
    try {
      const result = await turns.run(projectId, req.user, req.sessionHash, req.body, {
        signal: controller.signal,
        onEvent: (event) => write(event.type, event),
      });
      outcome = { status: 200, payload: result as unknown as Record<string, unknown> };
      write('final', result);
    } catch (error) {
      if (error instanceof AiFailure && error.kind === 'cancelled')
        outcome = { status: 499, payload: { error: 'The answer was stopped.' } };
      else if (error instanceof AiFailure)
        outcome = {
          status: 502,
          payload: {
            error: isLiveUnavailable(error)
              ? AI_UNAVAILABLE
              : 'The assistant could not answer. Your message was not lost. Try again.',
            ...(req.user.role === 'admin' ? { kind: error.kind } : {}),
          },
        };
      else if (error instanceof HttpError)
        outcome = { status: error.status, payload: { error: error.message } };
      else if (error instanceof z.ZodError)
        outcome = { status: 400, payload: { error: 'Invalid request.' } };
      else {
        console.error('[assistant] Live answer failed:', (error as Error)?.name || 'UnknownError');
        outcome = {
          status: 500,
          payload: { error: 'The request could not be completed. Please retry.' },
        };
      }
      write(outcome.status === 499 ? 'cancelled' : 'error', {
        status: outcome.status,
        ...outcome.payload,
      });
    }
    res.locals.assistantOutcome = outcome;
    res.end();
  }

  app.post('/api/projects/:projectId/assistant/messages', async (req, res) => {
    const project = assistantProject(db, req);
    if (String(req.headers.accept ?? '').includes('text/event-stream'))
      return void (await streamTurn(req, res, project.id));
    try {
      res.json(await turns.run(project.id, req.user, req.sessionHash, req.body));
    } catch (error) {
      if (!(error instanceof AiFailure)) throw error;
      res.status(502).json({
        error: isLiveUnavailable(error)
          ? AI_UNAVAILABLE
          : 'The assistant could not answer. Your message was not lost. Try again.',
        ...(req.user.role === 'admin' ? { kind: error.kind } : {}),
      });
    }
  });

  app.get('/api/settings/assistant', adminOnly, (_req, res) => {
    const config = getConfig()!;
    const settings = readAssistantSettings(db);
    let reason = assistantReady(db, config).reason;
    // In-house projects on agy chat on the live engines: the switch reads engine readiness there.
    const engines = testedEngines().map(({ engine, model }) => ({ engine, model }));
    const agyProjects = () =>
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_ai_settings'")
        .get()
        ? (db
            .prepare("SELECT project_id FROM project_ai_settings WHERE source='agy'")
            .pluck()
            .all() as number[])
        : [];
    if (
      reason !== null &&
      reason !== 'off' &&
      reason !== 'locked' &&
      engines.length &&
      agyProjects().some((id) => deps.liveConfig?.(id))
    )
      reason = settings.enabled ? null : 'off';
    res.json({
      ...settings,
      used_this_month: usedThisMonth(db, clock(), null),
      reason,
      provider: config.provider,
      model: config.model,
      ...(engines.length ? { engines } : {}),
    });
  });
  app.put('/api/settings/assistant', adminOnly, (req, res) => {
    res.json(saveAssistantSettings(db, req.body, req.user.name));
  });
  return { busy: turns.busy };
}
