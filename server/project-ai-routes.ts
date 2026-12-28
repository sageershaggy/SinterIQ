import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { cleanKey, presetInfo, type ProviderPreset } from '../shared/ai-providers';
import type {
  ProjectAiManagerResponse,
  ProjectAiManagerView,
  ProjectAiMemberResponse,
  ProjectAiSummary,
  ProjectAiTestResponse,
  ProjectAssistantReason,
  SaveProjectAiInput,
} from '../shared/project-ai';
import type { Project, User } from '../shared/types';
import { presetForBase, type Generate } from './ai';
import { meteredGenerate } from './ai-cost';
import { AiUnavailable } from './ai-dispatch';
import { assertProviderBase } from './ai-settings';
import { availableConfig, resolveProjectAi, routeForDispatch } from './ai-task-config';
import { usedThisMonth } from './assistant/budget';
import { assistantReady, isTestedConnection, testedEngines } from './assistant/settings';
import { adminOnly } from './auth';
import type { DB, Secrets } from './database';
import { agyGranted, aiSuspended, isSourceAllowed } from './funding';
import { canReach } from './lead-query';
import {
  parseSaveProjectAiInput,
  readProjectAi,
  readProjectAiForManager,
  readProjectAiSecrets,
  saveProjectAi,
} from './project-ai';
import { HttpError, positiveId } from './validation';

const testBodySchema = z.object({
  ai_uid: z.string().trim().min(1).max(64),
  revision: z.number().int().nonnegative(),
}).strict();

interface ProjectAiRoutesDeps {
  db: DB;
  secrets: Secrets;
  getProject: (db: DB, id: number, user?: User) => Project;
  generate: Generate;
  clock: () => number;
  limit?: RequestHandler;
}

function resolveTargetConnection(
  input: SaveProjectAiInput,
  existing: ReturnType<typeof readProjectAiSecrets>['row'],
): {
  provider: '' | 'gemini' | 'openai_compatible';
  preset: '' | ProviderPreset;
  base_url: string;
} {
  let provider: '' | 'gemini' | 'openai_compatible';
  if (input.provider !== undefined) {
    provider = input.provider;
  } else if (input.preset) {
    provider = presetInfo(input.preset).provider;
  } else if (input.base_url) {
    if (existing?.provider === 'openai_compatible') provider = 'openai_compatible';
    else throw new HttpError(400, 'Choose an AI provider.');
  } else {
    provider = existing?.provider ?? '';
  }

  if (provider === '') {
    if (input.preset || input.base_url) throw new HttpError(400, 'Choose an AI provider.');
    return { provider: '', preset: '', base_url: '' };
  }
  if (provider === 'gemini') {
    if (input.preset && input.preset !== 'gemini') {
      throw new HttpError(400, 'Provider and preset do not match.');
    }
    return { provider: 'gemini', preset: 'gemini', base_url: '' };
  }
  if (input.preset === 'gemini') {
    throw new HttpError(400, 'Provider and preset do not match.');
  }

  let preset: ProviderPreset;
  if (input.preset) preset = input.preset;
  else if (input.base_url) preset = presetForBase(input.base_url);
  else if (existing?.provider === 'openai_compatible' && existing.preset) preset = existing.preset;
  else preset = 'custom';

  if (preset !== 'custom') {
    const fixed = assertProviderBase(presetInfo(preset).base_url).replace(/\/+$/, '');
    return { provider: 'openai_compatible', preset, base_url: fixed };
  }
  const rawBase =
    input.base_url !== undefined
      ? input.base_url
      : existing?.provider === 'openai_compatible' && existing.preset === 'custom'
        ? existing.base_url
        : '';
  const normalized = assertProviderBase(rawBase).replace(/\/+$/, '');
  return { provider: 'openai_compatible', preset: 'custom', base_url: normalized };
}

/**
 * Verifies required ai_uid + revisions inside the save transaction and enforces the Assistant
 * tested-connection rule on every save (design 3.5, D4):
 * - Explicit assistant_enabled=true on an ineligible/untested connection is refused (400).
 * - Omitted assistant_enabled when Assistant was previously on and the resulting connection is
 *   untested/ineligible auto-disables Assistant and returns a plain-English notice.
 */
function prepareProjectAiSave(
  db: DB,
  secrets: Secrets,
  projectId: number,
  rawBody: unknown,
): { input: SaveProjectAiInput; notice?: string } {
  const input = parseSaveProjectAiInput(rawBody);
  if (!input.ai_uid) {
    throw new HttpError(400, 'Project AI ID is required.');
  }

  const existing = readProjectAiSecrets(db, secrets, projectId);
  if (existing.project.archived_at) {
    throw new HttpError(409, 'This project is archived. Restore it first.');
  }
  if (input.ai_uid !== existing.project.ai_uid) {
    throw new HttpError(409, 'This project changed or was replaced. Refresh before saving.');
  }
  const currentRevision = existing.row ? existing.row.revision : 0;
  if (input.revision !== currentRevision) {
    throw new HttpError(409, 'This record changed in another session. Refresh before saving.');
  }
  if (
    input.project_revision !== undefined &&
    input.project_revision !== existing.project.revision
  ) {
    throw new HttpError(409, 'This record changed in another session. Refresh before saving.');
  }
  if (!isSourceAllowed(existing.project, input.source)) {
    throw new HttpError(
      403,
      input.source === 'agy'
        ? 'agy is not allowed for this project.'
        : 'Workspace AI key is not allowed for this project. Use this project’s own AI key.',
    );
  }
  if (
    !agyGranted(existing.project) &&
    (input.agy_reserve_weekly !== undefined || input.agy_reserve_5h !== undefined ||
      input.flow_kit_codex !== undefined)
  ) {
    throw new HttpError(403, 'agy reserve settings are only available for projects granted agy.');
  }

  const wasEnabled = Boolean(existing.row?.assistant_enabled);
  const wouldEndUpEnabled =
    input.assistant_enabled === true || (input.assistant_enabled === undefined && wasEnabled);
  if (!wouldEndUpEnabled) {
    return { input };
  }

  const target = resolveTargetConnection(input, existing.row);
  const typedApiKey = cleanKey(input.api_key ?? '');
  const willHaveApiKey = input.clear_api_key
    ? false
    : typedApiKey
      ? true
      : Boolean(existing.api_key);
  const nextModel = input.model !== undefined ? input.model : (existing.row?.model ?? '');
  const connectionTested =
    input.source === 'project_key' &&
    willHaveApiKey &&
    target.provider === 'openai_compatible' &&
    Boolean(nextModel) &&
    isTestedConnection({
      provider: target.provider,
      base_url: target.base_url,
      model: nextModel,
    });

  if (connectionTested) {
    return { input };
  }

  if (input.assistant_enabled === true) {
    if (input.source !== 'project_key' || !willHaveApiKey) {
      throw new HttpError(400, 'Add this project’s AI key before turning on the Assistant.');
    }
    if (target.provider !== 'openai_compatible') {
      throw new HttpError(400, 'Assistant needs an OpenAI-compatible provider.');
    }
    if (!nextModel) {
      throw new HttpError(400, 'Choose a model before turning on the Assistant.');
    }
    throw new HttpError(400, 'This model has not passed the Assistant test yet.');
  }

  const notice = !willHaveApiKey
    ? 'Assistant chat was turned off because this project no longer has a saved AI key.'
    : input.source !== 'project_key'
      ? 'Assistant chat was turned off because this project is no longer using its own tested AI key.'
      : target.provider !== 'openai_compatible'
        ? 'Assistant chat was turned off because Assistant needs an OpenAI-compatible provider.'
        : 'Assistant chat was turned off because this connection has not passed the Assistant test yet.';
  return {
    input: { ...input, assistant_enabled: false },
    notice,
  };
}

function projectAssistantState(
  db: DB,
  secrets: Secrets,
  projectId: number,
  summary: ProjectAiSummary,
  clock: () => number,
): {
  ready: boolean;
  tested: boolean;
  reason: ProjectAssistantReason;
  used: number;
} {
  if (summary.in_house) {
    const config = availableConfig(db, secrets, 'assistant', projectId, 'assistant');
    const status = assistantReady(db, config, projectId);
    return {
      ready: status.ready,
      // On agy the Manager switch reads engine readiness, not API readiness.
      tested: Boolean(
        config &&
          (config.provider === 'agy' ? testedEngines().length > 0 : isTestedConnection(config)),
      ),
      reason: status.reason,
      used: usedThisMonth(db, clock(), null),
    };
  }

  const { row, api_key, unreadable } = readProjectAiSecrets(db, secrets, projectId);
  const candidate =
    summary.source_allowed && !unreadable.api_key && api_key && row?.provider && row.model
      ? { provider: row.provider, base_url: row.base_url, model: row.model }
      : null;
  const tested = Boolean(candidate && isTestedConnection(candidate));
  let reason: ProjectAssistantReason;
  if (aiSuspended() || process.env.IMT_ASSISTANT_CHAT !== '1') {
    reason = 'locked';
  } else if (!candidate) {
    reason = 'no_key';
  } else if (candidate.provider !== 'openai_compatible') {
    reason = 'wrong_provider';
  } else if (!tested) {
    reason = 'untested_model';
  } else if (!summary.assistant_enabled) {
    reason = 'off';
  } else {
    reason = null;
  }

  return {
    ready: reason === null,
    tested,
    reason,
    used: usedThisMonth(db, clock(), projectId),
  };
}

function enrichMemberView(
  db: DB,
  secrets: Secrets,
  projectId: number,
  summary: ProjectAiSummary,
  clock: () => number,
): ProjectAiMemberResponse {
  const resolved = resolveProjectAi(db, secrets, 'qualification', projectId, 'qualification');
  const assistant = projectAssistantState(db, secrets, projectId, summary, clock);
  return {
    ...summary,
    ai_ready: resolved.ok,
    ai_message: resolved.ok ? '' : resolved.message,
    assistant_ready: assistant.ready,
  };
}

function enrichManagerView(
  db: DB,
  secrets: Secrets,
  projectId: number,
  view: ProjectAiManagerView,
  clock: () => number,
): ProjectAiManagerResponse {
  const resolved = resolveProjectAi(db, secrets, 'qualification', projectId, 'qualification');
  const assistant = projectAssistantState(db, secrets, projectId, view, clock);
  return {
    ...view,
    ai_ready: resolved.ok,
    ai_message: resolved.ok ? '' : resolved.message,
    assistant_ready: assistant.ready,
    assistant_tested: assistant.tested,
    assistant_reason: assistant.reason,
    assistant_used_this_month: assistant.used,
  };
}

/**
 * Installs per-project AI settings routes:
 * - GET /api/projects/:projectId/ai (summary for any member / View as; previews for Managers only)
 * - PUT /api/projects/:projectId/ai (Manager only; active project; enforces tested Assistant lock)
 * - POST /api/projects/:projectId/ai/test (Manager only; tests saved project key via routeForDispatch/guard; never workspace status)
 */
export function installProjectAiRoutes(app: Express, deps: ProjectAiRoutesDeps) {
  const { db, secrets, getProject, generate, clock, limit } = deps;
  const limitMiddleware: RequestHandler[] = limit ? [limit] : [];

  app.get('/api/projects/:projectId/ai', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (req.viewAs && !canReach(db, req.viewAs, project.id)) {
      throw new HttpError(404, 'Project not found.');
    }
    const isManagerView = req.user.role === 'admin' && !req.viewAs;
    const payload = isManagerView
      ? enrichManagerView(
          db,
          secrets,
          project.id,
          readProjectAiForManager(db, secrets, project.id, req.user),
          clock,
        )
      : enrichMemberView(db, secrets, project.id, readProjectAi(db, secrets, project.id), clock);
    res.set('Cache-Control', 'no-store').json(payload);
  });

  app.put('/api/projects/:projectId/ai', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (project.archived_at) {
      throw new HttpError(409, 'This project is archived. Restore it first.');
    }
    const { saved, notice } = db
      .transaction(() => {
        const prepared = prepareProjectAiSave(db, secrets, project.id, req.body);
        return {
          saved: saveProjectAi(db, secrets, project.id, prepared.input, req.user),
          notice: prepared.notice,
        };
      })
      .immediate();
    const body = enrichManagerView(db, secrets, project.id, saved, clock);
    if (notice) body.message = notice;
    res.set('Cache-Control', 'no-store').json(body);
  });

  app.post('/api/projects/:projectId/ai/test', adminOnly, ...limitMiddleware, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (project.archived_at) {
      throw new HttpError(409, 'This project is archived. Restore it first.');
    }
    const input = testBodySchema.parse(req.body);
    const route = db.transaction(() => {
      const current = readProjectAi(db, secrets, project.id);
      if (input.ai_uid !== current.ai_uid || input.revision !== current.revision)
        throw new HttpError(409, 'Project AI settings changed. Refresh before testing.');
      return routeForDispatch(db, secrets, 'qualification', project.id, 'qualification');
    })();
    if (route.kind !== 'api' || route.funding !== 'project') {
      throw new AiUnavailable(
        'no_project_key',
        'Switch this project to its own AI key and save a key before testing.',
      );
    }
    const start = clock();
    await meteredGenerate(db, generate, {
      op: 'qualification',
      projectId: project.id,
      actor: req.user.name,
      feature: 'other',
    })(
      route.config,
      'You are a health check assistant. Return only strict JSON: {"ok":true}',
      { ping: true },
      { op: 'qualification' },
    );
    const latency_ms = Math.max(0, clock() - start);
    const body: ProjectAiTestResponse = {
      ok: true,
      provider: route.config.provider,
      preset: route.config.preset,
      model: route.config.model,
      latency_ms,
      checked_at: new Date(clock()).toISOString(),
    };
    res.set('Cache-Control', 'no-store').json(body);
  });
}
