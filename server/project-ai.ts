import { z } from 'zod';
import {
  cleanKey,
  presetInfo,
  providerPresetIds,
  type ProviderPreset,
} from '../shared/ai-providers';
import {
  DEFAULT_AGY_RESERVE_5H,
  DEFAULT_AGY_RESERVE_WEEKLY,
  DEFAULT_ASSISTANT_MONTHLY_TOKENS,
  MAX_AGY_RESERVE,
  MIN_AGY_RESERVE,
  projectAiSources,
  type ProjectAiManagerView,
  type ProjectAiSource,
  type ProjectAiSummary,
  type SaveProjectAiInput,
} from '../shared/project-ai';
import type { User } from '../shared/types';
import { presetForBase } from './ai';
import { assertUsageModel, containsSavedCredential } from './ai-cost';
import { containsCredential, MIN_CREDENTIAL_SUBSTRING_LEN } from './ai-model';
import { envCredentials, savedWorkspaceKeys } from './ai-credentials';
import { AiUnavailable } from './ai-dispatch';
import { assertProviderBase } from './ai-settings';
import { isTestedConnection } from './assistant/settings';
import { audit, now, type DB, type Secrets } from './database';
import {
  agyGranted,
  aiSuspended,
  allowedSources,
  defaultSource,
  fundingMode,
  isInHouse,
  isSourceAllowed,
} from './funding';
import { HttpError } from './validation';

export type ProjectAiActor = Pick<User, 'id' | 'name' | 'role'>;

interface ProjectRow {
  id: number;
  ai_uid: string;
  revision: number;
  archived_at: string | null;
}

interface ProjectAiSettingsRow {
  project_id: number;
  source: ProjectAiSource;
  provider: '' | 'gemini' | 'openai_compatible';
  preset: '' | ProviderPreset;
  base_url: string;
  model: string;
  api_key: string;
  key_binding: string;
  tavily_key: string;
  places_key: string;
  api_key_fp: string | null;
  tavily_key_fp: string | null;
  places_key_fp: string | null;
  assistant_enabled: number;
  assistant_monthly_tokens: number;
  agy_reserve_weekly: number;
  flow_kit_codex: number;
  agy_reserve_5h: number;
  revision: number;
  updated_at: string;
  updated_by: string;
}

const saveProjectAiSchema = z
  .object({
    source: z.enum(projectAiSources),
    provider: z.enum(['', 'gemini', 'openai_compatible']).optional(),
    preset: z.union([z.literal(''), z.enum(providerPresetIds)]).optional(),
    base_url: z.string().trim().max(2000).optional(),
    model: z.string().trim().max(120).optional(),
    api_key: z.string().max(1000).optional(),
    clear_api_key: z.boolean().optional(),
    tavily_key: z.string().max(1000).optional(),
    clear_tavily_key: z.boolean().optional(),
    places_key: z.string().max(1000).optional(),
    clear_places_key: z.boolean().optional(),
    assistant_enabled: z.boolean().optional(),
    assistant_monthly_tokens: z.number().int().min(1).max(1_000_000_000).optional(),
    agy_reserve_weekly: z.number().finite().min(MIN_AGY_RESERVE).max(MAX_AGY_RESERVE).optional(),
    flow_kit_codex: z.boolean().optional(),
    agy_reserve_5h: z.number().finite().min(MIN_AGY_RESERVE).max(MAX_AGY_RESERVE).optional(),
    ai_uid: z.string().trim().min(1).max(64).optional(),
    revision: z.number().int().min(0),
    project_revision: z.number().int().positive().optional(),
  })
  .strict();

function normalizeEndpointForBinding(
  provider: '' | 'gemini' | 'openai_compatible',
  endpoint: string,
): string {
  if (provider !== 'openai_compatible') return '';
  return assertProviderBase(endpoint).replace(/\/+$/, '');
}

/**
 * Deterministic binding tying a saved project API key to its provider, preset and normalized
 * endpoint. Blank keys are only retained when the target binding matches this stored value.
 */
export function projectKeyBinding(
  provider: '' | 'gemini' | 'openai_compatible',
  preset: '' | ProviderPreset,
  normalizedEndpoint: string,
): string {
  if (!provider) return '';
  return JSON.stringify([provider, preset, provider === 'gemini' ? '' : normalizedEndpoint]);
}

function keyPreview(decrypted: string): string {
  if (!decrypted) return '';
  return decrypted.length > 6 ? '••••' + decrypted.slice(-4) : '••••';
}

function loadProject(db: DB, projectId: number): ProjectRow {
  const project = db
    .prepare('SELECT id, ai_uid, revision, archived_at FROM projects WHERE id=?')
    .get(projectId) as ProjectRow | undefined;
  if (!project) throw new HttpError(404, 'Project not found.');
  return project;
}

function loadRow(db: DB, projectId: number): ProjectAiSettingsRow | undefined {
  return db
    .prepare(
      `SELECT project_id, source, provider, preset, base_url, model, api_key, key_binding,
              tavily_key, places_key, api_key_fp, tavily_key_fp, places_key_fp,
              assistant_enabled, assistant_monthly_tokens,
              agy_reserve_weekly, agy_reserve_5h, flow_kit_codex, revision, updated_at, updated_by
       FROM project_ai_settings
       WHERE project_id=?`,
    )
    .get(projectId) as ProjectAiSettingsRow | undefined;
}

export const UNREADABLE_PROJECT_AI_KEY_MESSAGE =
  "This project's saved AI key can't be read. Paste it again in Project settings.";

const workspaceKeyMessage = "That key is Innovista's own key. Use the client's key.";

function workspaceKeyMatcher(db: DB, secrets: Secrets) {
  const keys = [...envCredentials(), ...savedWorkspaceKeys(db, secrets)];
  return (candidate: string) => containsCredential(candidate, keys);
}

export function checkResolvedClientKeys(db: DB, secrets: Secrets, ...keys: string[]) {
  if (keys.some(workspaceKeyMatcher(db, secrets)))
    throw new AiUnavailable('no_project_key', workspaceKeyMessage);
}

function tryDecryptKey(
  secrets: Secrets,
  encrypted: string | undefined,
): { value: string; unreadable: boolean } {
  if (!encrypted) return { value: '', unreadable: false };
  try {
    const value = secrets.decrypt(encrypted);
    return value ? { value, unreadable: false } : { value: '', unreadable: true };
  } catch {
    return { value: '', unreadable: true };
  }
}

function tryDecryptOrEmpty(secrets: Secrets, encrypted: string | undefined): string {
  return tryDecryptKey(secrets, encrypted).value;
}

function safeKeyPreview(secrets: Secrets, encrypted: string | undefined): string {
  if (!encrypted) return '';
  try {
    return keyPreview(secrets.decrypt(encrypted));
  } catch {
    return '••••';
  }
}

function buildSummary(
  project: ProjectRow,
  row: ProjectAiSettingsRow | undefined,
): ProjectAiSummary {
  const mode = fundingMode();
  const inHouse = isInHouse(project);
  const agy = agyGranted(project);
  const allowed = allowedSources(project);
  const storedSource = row ? row.source : null;
  const source = storedSource ?? defaultSource(project);
  const summary: ProjectAiSummary = {
    project_id: project.id,
    ai_uid: project.ai_uid,
    funding_mode: mode,
    in_house: inHouse,
    agy_granted: agy,
    ai_suspended: aiSuspended(),
    source,
    stored_source: storedSource,
    source_allowed: allowed.includes(source),
    allowed_sources: allowed,
    provider: row?.provider ?? '',
    preset: row?.preset ?? '',
    base_url: row?.base_url ?? '',
    model: row?.model ?? '',
    has_api_key: Boolean(row?.api_key),
    has_tavily_key: Boolean(row?.tavily_key),
    has_places_key: Boolean(row?.places_key),
    assistant_enabled: Boolean(row?.assistant_enabled),
    assistant_monthly_tokens: row?.assistant_monthly_tokens ?? DEFAULT_ASSISTANT_MONTHLY_TOKENS,
    revision: row?.revision ?? 0,
    updated_at: row?.updated_at ?? '',
    updated_by: row?.updated_by ?? '',
  };
  if (agy) {
    summary.agy_reserve_weekly = row?.agy_reserve_weekly ?? DEFAULT_AGY_RESERVE_WEEKLY;
    summary.flow_kit_codex = row?.flow_kit_codex !== 0;
    summary.agy_reserve_5h = row?.agy_reserve_5h ?? DEFAULT_AGY_RESERVE_5H;
  }
  return summary;
}

/**
 * Reads a project's AI settings summary WITHOUT secrets and WITHOUT key previews.
 * Safe to return to any member of the project.
 */
export function readProjectAi(db: DB, _secrets: Secrets, projectId: number): ProjectAiSummary {
  const project = loadProject(db, projectId);
  const row = loadRow(db, projectId);
  return buildSummary(project, row);
}

/**
 * Manager-only view of a project's AI settings, adding masked key previews (still never raw keys).
 */
export function readProjectAiForManager(
  db: DB,
  secrets: Secrets,
  projectId: number,
  actor: ProjectAiActor,
): ProjectAiManagerView {
  if (actor.role !== 'admin') throw new HttpError(403, 'Administrator access required.');
  const project = loadProject(db, projectId);
  const row = loadRow(db, projectId);
  return {
    ...buildSummary(project, row),
    api_key_preview: safeKeyPreview(secrets, row?.api_key),
    tavily_key_preview: safeKeyPreview(secrets, row?.tavily_key),
    places_key_preview: safeKeyPreview(secrets, row?.places_key),
  };
}

/**
 * Internal server-side loader for decrypted project credentials and stored settings.
 * Decrypts each key independently so one damaged key never crashes resolution or disables others.
 * Never expose its return value over HTTP.
 */
export function readProjectAiSecrets(db: DB, secrets: Secrets, projectId: number) {
  const project = loadProject(db, projectId);
  const row = loadRow(db, projectId);
  const api = tryDecryptKey(secrets, row?.api_key);
  const tavily = tryDecryptKey(secrets, row?.tavily_key);
  const places = tryDecryptKey(secrets, row?.places_key);
  let keyBindingValid = false;
  if (api.value && row && row.provider && row.key_binding) {
    try {
      const normalized = normalizeEndpointForBinding(row.provider, row.base_url);
      keyBindingValid = row.key_binding === projectKeyBinding(row.provider, row.preset, normalized);
    } catch {
      keyBindingValid = false;
    }
  }
  return {
    project,
    row: row ?? null,
    api_key: keyBindingValid ? api.value : '',
    tavily_key: tavily.value,
    places_key: places.value,
    unreadable: {
      api_key: api.unreadable,
      tavily_key: tavily.unreadable,
      places_key: places.unreadable,
    },
    key_binding_valid: keyBindingValid,
  };
}

export function parseSaveProjectAiInput(raw: unknown): SaveProjectAiInput {
  const parsed = saveProjectAiSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.path?.[0];
  if (field === 'agy_reserve_weekly' || field === 'agy_reserve_5h') {
    throw new HttpError(
      400,
      `agy reserve must be between ${MIN_AGY_RESERVE} and ${MAX_AGY_RESERVE}.`,
    );
  }
  if (field === 'assistant_monthly_tokens') {
    throw new HttpError(400, 'Assistant monthly token limit must be a positive whole number.');
  }
  if (field === 'source') {
    throw new HttpError(400, 'Choose a valid AI source.');
  }
  if (field === 'ai_uid') {
    throw new HttpError(400, 'Project AI ID is required.');
  }
  if (field === 'revision') {
    throw new HttpError(400, 'Settings revision is required.');
  }
  throw new HttpError(400, 'Enter valid project AI settings.');
}

function resolveProviderTarget(
  input: SaveProjectAiInput,
  existing: ProjectAiSettingsRow | undefined,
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
    if (input.preset) throw new HttpError(400, 'Choose an AI provider.');
    if (input.base_url) throw new HttpError(400, 'Choose an AI provider.');
    return { provider: '', preset: '', base_url: '' };
  }

  if (provider === 'gemini') {
    if (input.preset && input.preset !== 'gemini') {
      throw new HttpError(400, 'Provider and preset do not match.');
    }
    return { provider: 'gemini', preset: 'gemini', base_url: '' };
  }

  // openai_compatible
  if (input.preset === 'gemini') {
    throw new HttpError(400, 'Provider and preset do not match.');
  }
  let preset: ProviderPreset;
  if (input.preset) {
    preset = input.preset;
  } else if (input.base_url) {
    preset = presetForBase(input.base_url);
  } else if (existing?.provider === 'openai_compatible' && existing.preset) {
    preset = existing.preset;
  } else {
    preset = 'custom';
  }

  if (preset !== 'custom') {
    // Listed presets always use their own fixed endpoint.
    const fixed = normalizeEndpointForBinding('openai_compatible', presetInfo(preset).base_url);
    return { provider: 'openai_compatible', preset, base_url: fixed };
  }

  const rawBase =
    input.base_url !== undefined
      ? input.base_url
      : existing?.provider === 'openai_compatible' && existing.preset === 'custom'
        ? existing.base_url
        : '';
  const normalized = normalizeEndpointForBinding('openai_compatible', rawBase);
  return { provider: 'openai_compatible', preset: 'custom', base_url: normalized };
}

/**
 * Saves per-project AI funding, provider, search keys and Assistant/reserve settings.
 * Manager-only; refuses archived or stale projects (409), disallowed sources (403),
 * mismatched key bindings when keeping a blank key (400), and audits without any key material.
 */
export function saveProjectAi(
  db: DB,
  secrets: Secrets,
  projectId: number,
  rawInput: unknown,
  actor: ProjectAiActor,
): ProjectAiManagerView {
  if (actor.role !== 'admin') {
    throw new HttpError(403, 'Only Managers can change project AI settings.');
  }
  const input = parseSaveProjectAiInput(rawInput);

  return db
    .transaction(() => {
      const project = loadProject(db, projectId);
      if (project.archived_at) {
        throw new HttpError(409, 'This project is archived. Restore it first.');
      }

      if (input.ai_uid !== undefined && input.ai_uid !== project.ai_uid) {
        throw new HttpError(
          409,
          'This project changed or was replaced. Refresh before saving.',
        );
      }

      const existing = loadRow(db, projectId);
      const existingRevision = existing ? existing.revision : 0;
      if (input.revision !== existingRevision) {
        throw new HttpError(
          409,
          'This record changed in another session. Refresh before saving.',
        );
      }
      if (input.project_revision !== undefined && input.project_revision !== project.revision) {
        throw new HttpError(
          409,
          'This record changed in another session. Refresh before saving.',
        );
      }

      if (!isSourceAllowed(project, input.source)) {
        if (input.source === 'agy') {
          throw new HttpError(403, 'agy is not allowed for this project.');
        }
        throw new HttpError(
          403,
          'Workspace AI key is not allowed for this project. Use this project’s own AI key.',
        );
      }

      if (
        !agyGranted(project) &&
        (input.agy_reserve_weekly !== undefined || input.agy_reserve_5h !== undefined ||
          input.flow_kit_codex !== undefined)
      ) {
        throw new HttpError(
          403,
          'agy reserve settings are only available for projects granted agy.',
        );
      }

      const typedApiKey = cleanKey(input.api_key ?? '');
      const typedTavilyKey = cleanKey(input.tavily_key ?? '');
      const typedPlacesKey = cleanKey(input.places_key ?? '');
      const containsWorkspaceKey = isInHouse(project) ? () => false : workspaceKeyMatcher(db, secrets);
      for (const typed of [typedApiKey, typedTavilyKey, typedPlacesKey]) {
        if (containsWorkspaceKey(typed)) throw new HttpError(400, workspaceKeyMessage);
        if (typed && typed.length < MIN_CREDENTIAL_SUBSTRING_LEN * 2)
          throw new HttpError(400, 'That key looks too short. Paste the full key.');
      }

      const target = resolveProviderTarget(input, existing);
      const targetBinding = projectKeyBinding(target.provider, target.preset, target.base_url);

      let nextApiKey = '';
      let nextApiKeyEnc = '';
      let nextApiKeyFp: string | null = null;
      let nextKeyBinding = '';
      let apiKeyState: 'updated' | 'cleared' | 'kept' | 'none' = 'none';

      if (input.clear_api_key) {
        apiKeyState = existing?.api_key ? 'cleared' : 'none';
      } else if (typedApiKey) {
        if (!target.provider) {
          throw new HttpError(400, 'Choose an AI provider before saving an API key.');
        }
        nextApiKey = typedApiKey;
        nextApiKeyEnc = secrets.encrypt(typedApiKey);
        nextApiKeyFp = secrets.fingerprint(typedApiKey);
        nextKeyBinding = targetBinding;
        apiKeyState = 'updated';
      } else if (existing?.api_key) {
        if (!existing.key_binding || targetBinding !== existing.key_binding) {
          throw new HttpError(
            400,
            'Paste the API key again when changing the provider, preset or endpoint, or clear the saved key.',
          );
        }
        try {
          nextApiKey = secrets.decrypt(existing.api_key);
        } catch {
          throw new HttpError(
            400,
            'The saved AI API key could not be read. Paste the API key again or clear it.',
          );
        }
        if (!nextApiKey) {
          throw new HttpError(
            400,
            'The saved AI API key could not be read. Paste the API key again or clear it.',
          );
        }
        nextApiKeyEnc = existing.api_key;
        nextApiKeyFp = existing.api_key_fp || secrets.fingerprint(cleanKey(nextApiKey));
        nextKeyBinding = existing.key_binding;
        apiKeyState = 'kept';
      }

      let nextTavilyKey = '';
      let nextTavilyEnc = '';
      let nextTavilyFp: string | null = null;
      let tavilyKeyState: 'updated' | 'cleared' | 'kept' | 'none' = 'none';
      if (input.clear_tavily_key) {
        tavilyKeyState = existing?.tavily_key ? 'cleared' : 'none';
      } else if (typedTavilyKey) {
        nextTavilyKey = typedTavilyKey;
        nextTavilyEnc = secrets.encrypt(typedTavilyKey);
        nextTavilyFp = secrets.fingerprint(typedTavilyKey);
        tavilyKeyState = 'updated';
      } else if (existing?.tavily_key) {
        try {
          nextTavilyKey = secrets.decrypt(existing.tavily_key);
        } catch {
          throw new HttpError(
            400,
            'The saved Tavily API key could not be read. Paste the Tavily API key again or clear it.',
          );
        }
        if (!nextTavilyKey) {
          throw new HttpError(
            400,
            'The saved Tavily API key could not be read. Paste the Tavily API key again or clear it.',
          );
        }
        nextTavilyEnc = existing.tavily_key;
        nextTavilyFp = existing.tavily_key_fp || secrets.fingerprint(cleanKey(nextTavilyKey));
        tavilyKeyState = 'kept';
      }

      let nextPlacesKey = '';
      let nextPlacesEnc = '';
      let nextPlacesFp: string | null = null;
      let placesKeyState: 'updated' | 'cleared' | 'kept' | 'none' = 'none';
      if (input.clear_places_key) {
        placesKeyState = existing?.places_key ? 'cleared' : 'none';
      } else if (typedPlacesKey) {
        nextPlacesKey = typedPlacesKey;
        nextPlacesEnc = secrets.encrypt(typedPlacesKey);
        nextPlacesFp = secrets.fingerprint(typedPlacesKey);
        placesKeyState = 'updated';
      } else if (existing?.places_key) {
        try {
          nextPlacesKey = secrets.decrypt(existing.places_key);
        } catch {
          throw new HttpError(
            400,
            'The saved Google Places API key could not be read. Paste the Places API key again or clear it.',
          );
        }
        if (!nextPlacesKey) {
          throw new HttpError(
            400,
            'The saved Google Places API key could not be read. Paste the Places API key again or clear it.',
          );
        }
        nextPlacesEnc = existing.places_key;
        nextPlacesFp = existing.places_key_fp || secrets.fingerprint(cleanKey(nextPlacesKey));
        placesKeyState = 'kept';
      }

      if ([nextApiKey, nextTavilyKey, nextPlacesKey].some(containsWorkspaceKey))
        throw new HttpError(400, workspaceKeyMessage);

      const nextModel = input.model !== undefined ? input.model : (existing?.model ?? '');

      // Collect submitted and project-saved credentials for substring leak checks.
      // Only try-decrypt replaced/cleared existing keys if model or base_url is being supplied,
      // and ignore unreadable ciphertext so clearing or replacing a damaged key is never blocked.
      const projectCredentials = new Set<string>();
      for (const value of [
        typedApiKey,
        typedTavilyKey,
        typedPlacesKey,
        nextApiKey,
        nextTavilyKey,
        nextPlacesKey,
      ]) {
        if (value) projectCredentials.add(value);
      }
      if (input.model !== undefined || input.base_url !== undefined) {
        if (existing?.api_key && apiKeyState !== 'kept') {
          const oldKey = cleanKey(tryDecryptOrEmpty(secrets, existing.api_key));
          if (oldKey) projectCredentials.add(oldKey);
        }
        if (existing?.tavily_key && tavilyKeyState !== 'kept') {
          const oldKey = cleanKey(tryDecryptOrEmpty(secrets, existing.tavily_key));
          if (oldKey) projectCredentials.add(oldKey);
        }
        if (existing?.places_key && placesKeyState !== 'kept') {
          const oldKey = cleanKey(tryDecryptOrEmpty(secrets, existing.places_key));
          if (oldKey) projectCredentials.add(oldKey);
        }
      }
      const credentialList = [...projectCredentials];

      if (
        (target.base_url &&
          (containsCredential(target.base_url, credentialList) ||
            containsSavedCredential(db, target.base_url))) ||
        (input.base_url &&
          (containsCredential(input.base_url, credentialList) ||
            containsSavedCredential(db, input.base_url)))
      ) {
        throw new HttpError(
          400,
          "That address contains a saved key. Use the provider's plain address.",
        );
      }

      if (nextModel) {
        assertUsageModel(db, nextModel, nextApiKey);
        if (containsCredential(nextModel, credentialList)) {
          throw new HttpError(400, 'Enter a valid model name.');
        }
      }

      const nextAssistantMonthlyTokens =
        input.assistant_monthly_tokens ??
        existing?.assistant_monthly_tokens ??
        DEFAULT_ASSISTANT_MONTHLY_TOKENS;
      const nextAssistantConnectionOk =
        input.source === 'project_key' &&
        Boolean(nextApiKey) &&
        target.provider === 'openai_compatible' &&
        Boolean(nextModel) &&
        isTestedConnection({
          provider: target.provider,
          base_url: target.base_url,
          model: nextModel,
        });
      let nextAssistantEnabled: boolean;
      if (input.assistant_enabled !== undefined) {
        if (input.assistant_enabled && !nextApiKey) {
          throw new HttpError(400, 'Add this project’s AI key before turning on the Assistant.');
        }
        nextAssistantEnabled = input.assistant_enabled;
      } else {
        nextAssistantEnabled = Boolean(existing?.assistant_enabled) && nextAssistantConnectionOk;
      }

      const nextReserveWeekly =
        input.agy_reserve_weekly ?? existing?.agy_reserve_weekly ?? DEFAULT_AGY_RESERVE_WEEKLY;
      const nextReserve5h =
        input.agy_reserve_5h ?? existing?.agy_reserve_5h ?? DEFAULT_AGY_RESERVE_5H;

      const flowKitCodex = input.flow_kit_codex ?? (existing?.flow_kit_codex !== 0);
      const nextRevision = existingRevision + 1;
      const stamp = now();

      db.prepare(
        `INSERT INTO project_ai_settings (
           project_id, source, provider, preset, base_url, model,
           api_key, key_binding, tavily_key, places_key,
           api_key_fp, tavily_key_fp, places_key_fp,
           assistant_enabled, assistant_monthly_tokens,
           agy_reserve_weekly, agy_reserve_5h, flow_kit_codex,
           revision, updated_at, updated_by
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(project_id) DO UPDATE SET
           source=excluded.source,
           provider=excluded.provider,
           preset=excluded.preset,
           base_url=excluded.base_url,
           model=excluded.model,
           api_key=excluded.api_key,
           key_binding=excluded.key_binding,
           tavily_key=excluded.tavily_key,
           places_key=excluded.places_key,
           api_key_fp=excluded.api_key_fp,
           tavily_key_fp=excluded.tavily_key_fp,
           places_key_fp=excluded.places_key_fp,
           assistant_enabled=excluded.assistant_enabled,
           assistant_monthly_tokens=excluded.assistant_monthly_tokens,
           agy_reserve_weekly=excluded.agy_reserve_weekly,
           agy_reserve_5h=excluded.agy_reserve_5h,
           flow_kit_codex=excluded.flow_kit_codex,
           revision=excluded.revision,
           updated_at=excluded.updated_at,
           updated_by=excluded.updated_by`,
      ).run(
        projectId,
        input.source,
        target.provider,
        target.preset,
        target.base_url,
        nextModel,
        nextApiKeyEnc,
        nextKeyBinding,
        nextTavilyEnc,
        nextPlacesEnc,
        nextApiKeyFp,
        nextTavilyFp,
        nextPlacesFp,
        Number(nextAssistantEnabled),
        nextAssistantMonthlyTokens,
        nextReserveWeekly,
        nextReserve5h,
        Number(flowKitCodex),
        nextRevision,
        stamp,
        actor.name,
      );

      const changedFields: string[] = [];
      if ((existing?.flow_kit_codex !== 0) !== flowKitCodex) changedFields.push('flow_kit_codex');
      if (!existing || existing.source !== input.source) changedFields.push('source');
      if ((existing?.provider ?? '') !== target.provider) changedFields.push('provider');
      if ((existing?.preset ?? '') !== target.preset) changedFields.push('preset');
      if ((existing?.base_url ?? '') !== target.base_url) changedFields.push('base_url');
      if ((existing?.model ?? '') !== nextModel) changedFields.push('model');
      if (apiKeyState === 'updated' || apiKeyState === 'cleared') {
        changedFields.push(`api_key:${apiKeyState}`);
      }
      if (tavilyKeyState === 'updated' || tavilyKeyState === 'cleared') {
        changedFields.push(`tavily_key:${tavilyKeyState}`);
      }
      if (placesKeyState === 'updated' || placesKeyState === 'cleared') {
        changedFields.push(`places_key:${placesKeyState}`);
      }
      if (Boolean(existing?.assistant_enabled) !== nextAssistantEnabled) {
        changedFields.push('assistant_enabled');
      }
      if (
        (existing?.assistant_monthly_tokens ?? DEFAULT_ASSISTANT_MONTHLY_TOKENS) !==
        nextAssistantMonthlyTokens
      ) {
        changedFields.push('assistant_monthly_tokens');
      }
      if ((existing?.agy_reserve_weekly ?? DEFAULT_AGY_RESERVE_WEEKLY) !== nextReserveWeekly) {
        changedFields.push('agy_reserve_weekly');
      }
      if ((existing?.agy_reserve_5h ?? DEFAULT_AGY_RESERVE_5H) !== nextReserve5h) {
        changedFields.push('agy_reserve_5h');
      }

      // Never record user-supplied model, base_url or any key material in audit details.
      const detailParts = [
        `source=${input.source}`,
        ...(target.provider ? [`provider=${target.provider}`, `preset=${target.preset}`] : []),
        `changed=${changedFields.length ? changedFields.join('|') : 'none'}`,
      ];
      audit(
        db,
        projectId,
        actor.name,
        'project.ai_settings_updated',
        detailParts.join(', '),
      );

      return readProjectAiForManager(db, secrets, projectId, actor);
    })
    .immediate();
}
