import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { unzipSync, strFromU8 } from 'fflate';
import { createApp } from '../server/app';
import { now, openDatabase } from '../server/database';
import { secretStore } from '../server/secrets';
import { assertUsageModel, meteredGenerate, recordAiUsage } from '../server/ai-cost';
import { exportAll } from '../server/workspace-export';
import {
  parseSaveProjectAiInput,
  readProjectAi,
  readProjectAiForManager,
  readProjectAiSecrets,
  saveProjectAi,
  UNREADABLE_PROJECT_AI_KEY_MESSAGE,
} from '../server/project-ai';
import { resolveProjectAi, routeForDispatch } from '../server/ai-task-config';
import { projectSearch } from '../server/project-search';
import type { AiConfig } from '../server/ai';

const ENV_KEYS = [
  'IMT_FUNDING_MODE',
  'IMT_INHOUSE_PROJECTS',
  'IMT_AGY_PROJECTS',
  'IMT_AI_SUSPENDED',
] as const;

function withEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>, fn: () => void) {
  const previous = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const manager = { id: 1, name: 'Workspace Manager', role: 'admin' as const };
const bda = { id: 2, name: 'Project BDA', role: 'researcher' as const };
const sales = { id: 3, name: 'Project Sales', role: 'sales' as const };

function makeDb(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-project-ai-'));
  const opened = openDatabase(dir);
  t.after(() => {
    if (opened.db.open) opened.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const stamp = now();
  const projectId = Number(
    opened.db
      .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
      .run('Client Alpha', stamp, stamp).lastInsertRowid,
  );
  const aiUid = String(
    opened.db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(projectId),
  );
  return { ...opened, dir, projectId, aiUid };
}

test('readProjectAi returns defaults per mode without secrets or previews; manager view adds previews only for Managers', (t) => {
  const { db, secrets, projectId, aiUid } = makeDb(t);

  withEnv({}, () => {
    const summary = readProjectAi(db, secrets, projectId);
    assert.equal(summary.project_id, projectId);
    assert.equal(summary.ai_uid, aiUid);
    assert.equal(summary.funding_mode, 'workspace');
    assert.equal(summary.in_house, true);
    assert.equal(summary.agy_granted, false);
    assert.equal(summary.ai_suspended, false);
    assert.equal(summary.source, 'workspace_key');
    assert.equal(summary.stored_source, null);
    assert.equal(summary.has_api_key, false);
    assert.equal(summary.has_tavily_key, false);
    assert.equal(summary.has_places_key, false);
    assert.equal(summary.assistant_enabled, false);
    assert.equal(summary.assistant_monthly_tokens, 5_000_000);
    assert.equal(summary.revision, 0);
    assert.equal('agy_reserve_weekly' in summary, false);
    assert.equal('agy_reserve_5h' in summary, false);
    assert.equal('api_key_preview' in summary, false);
  });

  withEnv({ IMT_FUNDING_MODE: 'strict', IMT_AI_SUSPENDED: '1' }, () => {
    const summary = readProjectAi(db, secrets, projectId);
    assert.equal(summary.funding_mode, 'strict');
    assert.equal(summary.in_house, false);
    assert.equal(summary.source, 'project_key');
    assert.deepEqual(summary.allowed_sources, ['project_key']);
    assert.equal(summary.ai_suspended, true);
  });

  assert.throws(() => readProjectAi(db, secrets, 99999), { status: 404 });
  assert.throws(() => readProjectAiForManager(db, secrets, projectId, bda), { status: 403 });
  assert.throws(() => readProjectAiForManager(db, secrets, projectId, sales), { status: 403 });
});

test('saveProjectAi enforces Manager role, required revisions, archived/stale 409, and env source allowlists', (t) => {
  const { db, secrets, projectId, aiUid } = makeDb(t);

  // BDA and Sales get 403 (even on nonexistent projects or missing revision).
  for (const actor of [bda, sales]) {
    assert.throws(
      () => saveProjectAi(db, secrets, projectId, { source: 'project_key', revision: 0 }, actor),
      { status: 403 },
    );
    assert.throws(
      () => saveProjectAi(db, secrets, 99999, { source: 'project_key', revision: 0 }, actor),
      { status: 403 },
    );
  }

  // Missing revision -> 400 on initial creation (no row created).
  assert.throws(
    () => saveProjectAi(db, secrets, projectId, { source: 'project_key' }, manager),
    { status: 400 },
  );
  assert.equal(
    db.prepare('SELECT COUNT(*) FROM project_ai_settings WHERE project_id=?').pluck().get(projectId),
    0,
  );

  // Non-zero revision on initial creation (when no row exists yet) -> 409.
  assert.throws(
    () => saveProjectAi(db, secrets, projectId, { source: 'project_key', revision: 1 }, manager),
    { status: 409 },
  );

  // Disallowed sources refused: strict client cannot choose workspace_key; no project can choose agy in P1.
  withEnv({ IMT_FUNDING_MODE: 'strict' }, () => {
    assert.throws(
      () =>
        saveProjectAi(db, secrets, projectId, { source: 'workspace_key', revision: 0 }, manager),
      { status: 403 },
    );
    assert.throws(
      () => saveProjectAi(db, secrets, projectId, { source: 'agy', revision: 0 }, manager),
      { status: 403 },
    );
  });

  // In-house project in strict mode can save workspace_key, still cannot save agy in P1.
  withEnv({ IMT_FUNDING_MODE: 'strict', IMT_INHOUSE_PROJECTS: aiUid, IMT_AGY_PROJECTS: aiUid }, () => {
    const saved = saveProjectAi(
      db,
      secrets,
      projectId,
      { source: 'workspace_key', model: 'openai/gpt-4.1-mini', revision: 0 },
      manager,
    );
    assert.equal(saved.source, 'workspace_key');
    assert.equal(saved.model, 'openai/gpt-4.1-mini');
    assert.equal(saved.revision, 1);

    // Missing revision on subsequent save cannot overwrite newer model -> 400.
    assert.throws(
      () =>
        saveProjectAi(
          db,
          secrets,
          projectId,
          { source: 'workspace_key', model: 'stale/model' },
          manager,
        ),
      { status: 400 },
    );
    assert.equal(readProjectAi(db, secrets, projectId).model, 'openai/gpt-4.1-mini');

    // Stale revision -> 409.
    assert.throws(
      () =>
        saveProjectAi(
          db,
          secrets,
          projectId,
          { source: 'workspace_key', model: 'stale/model', revision: 0 },
          manager,
        ),
      { status: 409 },
    );
    assert.equal(readProjectAi(db, secrets, projectId).model, 'openai/gpt-4.1-mini');

    // Stale project_revision -> 409.
    assert.throws(
      () =>
        saveProjectAi(
          db,
          secrets,
          projectId,
          { source: 'workspace_key', revision: 1, project_revision: 999 },
          manager,
        ),
      { status: 409 },
    );
    // agy still refused in P1.
    assert.throws(
      () => saveProjectAi(db, secrets, projectId, { source: 'agy', revision: 1 }, manager),
      { status: 403 },
    );
  });

  // Archived project -> 409.
  db.prepare("UPDATE projects SET archived_at=?, archived_by='Manager' WHERE id=?").run(
    now(),
    projectId,
  );
  assert.throws(
    () => saveProjectAi(db, secrets, projectId, { source: 'project_key', revision: 1 }, manager),
    { status: 409 },
  );
});

test('saveProjectAi encrypts keys, strips whitespace, enforces fixed preset endpoints, key binding, clear, and secret-free audit', (t) => {
  const { db, secrets, projectId } = makeDb(t);

  const rawApiKey = '  sk-or-v1-projsecret9988  \n';
  const cleanApiKey = 'sk-or-v1-projsecret9988';
  const rawTavilyKey = ' tvly-dev-tavsecret7766\t';
  const cleanTavilyKey = 'tvly-dev-tavsecret7766';
  const rawPlacesKey = ' AIzaSyPlacesSecret5544 \n';
  const cleanPlacesKey = 'AIzaSyPlacesSecret5544';

  // Listed preset ignores supplied custom base_url and uses its fixed endpoint.
  const first = saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      base_url: 'https://evil.example.com/v1',
      model: 'openai/gpt-4.1-mini',
      api_key: rawApiKey,
      tavily_key: rawTavilyKey,
      places_key: rawPlacesKey,
      assistant_enabled: true,
      assistant_monthly_tokens: 2_500_000,
      revision: 0,
    },
    manager,
  );

  assert.equal(first.revision, 1);
  assert.equal(first.provider, 'openai_compatible');
  assert.equal(first.preset, 'openrouter');
  assert.equal(first.base_url, 'https://openrouter.ai/api/v1');
  assert.equal(first.model, 'openai/gpt-4.1-mini');
  assert.equal(first.has_api_key, true);
  assert.equal(first.has_tavily_key, true);
  assert.equal(first.has_places_key, true);
  assert.equal(first.api_key_preview, '••••9988');
  assert.equal(first.tavily_key_preview, '••••7766');
  assert.equal(first.places_key_preview, '••••5544');
  assert.equal(first.assistant_enabled, true);
  assert.equal(first.assistant_monthly_tokens, 2_500_000);

  // Stored encrypted in DB (never plaintext) alongside SHA-256 fingerprints.
  const dbRow = db
    .prepare(
      'SELECT api_key, tavily_key, places_key, api_key_fp, tavily_key_fp, places_key_fp, key_binding FROM project_ai_settings WHERE project_id=?',
    )
    .get(projectId) as {
    api_key: string;
    tavily_key: string;
    places_key: string;
    api_key_fp: string | null;
    tavily_key_fp: string | null;
    places_key_fp: string | null;
    key_binding: string;
  };
  assert.ok(dbRow.api_key.startsWith('enc:v1:'));
  assert.ok(dbRow.tavily_key.startsWith('enc:v1:'));
  assert.ok(dbRow.places_key.startsWith('enc:v1:'));
  assert.equal(secrets.decrypt(dbRow.api_key), cleanApiKey);
  assert.equal(secrets.decrypt(dbRow.tavily_key), cleanTavilyKey);
  assert.equal(secrets.decrypt(dbRow.places_key), cleanPlacesKey);
  assert.equal(dbRow.api_key_fp, secrets.fingerprint(cleanApiKey));
  assert.equal(dbRow.tavily_key_fp, secrets.fingerprint(cleanTavilyKey));
  assert.equal(dbRow.places_key_fp, secrets.fingerprint(cleanPlacesKey));

  // Non-manager readProjectAi exposes neither raw credentials, fingerprints, previews, nor forbidden fields.
  const memberView = readProjectAi(db, secrets, projectId);
  const memberJson = JSON.stringify(memberView);
  for (const needle of [
    cleanApiKey,
    cleanTavilyKey,
    cleanPlacesKey,
    dbRow.api_key,
    dbRow.tavily_key,
    dbRow.places_key,
    dbRow.api_key_fp!,
    dbRow.tavily_key_fp!,
    dbRow.places_key_fp!,
    first.api_key_preview,
    first.tavily_key_preview,
    first.places_key_preview,
  ]) {
    assert.ok(!memberJson.includes(needle), `readProjectAi leaked ${needle}`);
  }
  for (const forbiddenProp of [
    'api_key',
    'tavily_key',
    'places_key',
    'key_binding',
    'api_key_fp',
    'tavily_key_fp',
    'places_key_fp',
    'api_key_preview',
    'tavily_key_preview',
    'places_key_preview',
  ]) {
    assert.equal(forbiddenProp in memberView, false, `readProjectAi must omit ${forbiddenProp}`);
  }

  // Manager view never includes raw keys, ciphertext, fingerprints, or forbidden raw property names.
  const managerView = readProjectAiForManager(db, secrets, projectId, manager);
  const managerJson = JSON.stringify(managerView);
  for (const secret of [
    cleanApiKey,
    cleanTavilyKey,
    cleanPlacesKey,
    dbRow.api_key,
    dbRow.tavily_key,
    dbRow.places_key,
    dbRow.api_key_fp!,
    dbRow.tavily_key_fp!,
    dbRow.places_key_fp!,
  ]) {
    assert.ok(!managerJson.includes(secret), 'Manager view leaked raw key or fingerprint');
  }
  for (const forbiddenProp of [
    'api_key',
    'tavily_key',
    'places_key',
    'key_binding',
    'api_key_fp',
    'tavily_key_fp',
    'places_key_fp',
  ]) {
    assert.equal(
      forbiddenProp in managerView,
      false,
      `readProjectAiForManager must omit ${forbiddenProp}`,
    );
  }

  // Blank key is KEPT when provider + preset + normalized endpoint equal key_binding (e.g. changing only model).
  const kept = saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'google/gemini-2.5-flash',
      api_key: '',
      revision: 1,
    },
    manager,
  );
  assert.equal(kept.revision, 2);
  assert.equal(kept.has_api_key, true);
  assert.equal(kept.api_key_preview, '••••9988');
  assert.equal(kept.has_tavily_key, true);
  assert.equal(kept.has_places_key, true);

  // Changing preset with blank key -> 400 asking for key again.
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'openai',
          model: 'gpt-4.1-mini',
          api_key: '',
          revision: 2,
        },
        manager,
      ),
    { status: 400 },
  );

  // Changing provider to gemini with blank key -> 400 asking for key again.
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'gemini',
          preset: 'gemini',
          model: 'gemini-2.5-flash',
          api_key: '',
          revision: 2,
        },
        manager,
      ),
    { status: 400 },
  );

  // Changing preset from openrouter to custom (even same URL) with blank key -> 400.
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'custom',
          base_url: 'https://openrouter.ai/api/v1',
          model: 'openai/gpt-4.1-mini',
          api_key: '',
          revision: 2,
        },
        manager,
      ),
    { status: 400 },
  );

  // Custom endpoint: normalized URL keeps blank key, different path or host refuses blank key.
  const customSaved = saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'custom',
      base_url: 'https://llm.example.com/v1',
      model: 'custom-model-1',
      api_key: 'custom-secret-key-1122',
      revision: 2,
    },
    manager,
  );
  assert.equal(customSaved.base_url, 'https://llm.example.com/v1');
  assert.equal(customSaved.api_key_preview, '••••1122');

  // Same normalized endpoint (uppercase host + trailing slash) keeps blank key.
  const customKept = saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'custom',
      base_url: 'https://LLM.EXAMPLE.COM/v1/',
      model: 'custom-model-2',
      api_key: '',
      revision: 3,
    },
    manager,
  );
  assert.equal(customKept.has_api_key, true);
  assert.equal(customKept.api_key_preview, '••••1122');

  // Different path on same host refuses blank key.
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'custom',
          base_url: 'https://llm.example.com/v2',
          model: 'custom-model-2',
          api_key: '',
          revision: 4,
        },
        manager,
      ),
    { status: 400 },
  );

  // Different host refuses blank key.
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'custom',
          base_url: 'https://other.example.com/v1',
          model: 'custom-model-2',
          api_key: '',
          revision: 4,
        },
        manager,
      ),
    { status: 400 },
  );

  // Clear api_key allows switching provider/preset and automatically disables assistant_enabled.
  const clearedApi = saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      provider: 'gemini',
      preset: 'gemini',
      model: 'gemini-2.5-flash',
      clear_api_key: true,
      revision: 4,
    },
    manager,
  );
  assert.equal(clearedApi.has_api_key, false);
  assert.equal(clearedApi.api_key_preview, '');
  assert.equal(clearedApi.assistant_enabled, false);
  // Search keys were untouched.
  assert.equal(clearedApi.has_tavily_key, true);
  assert.equal(clearedApi.has_places_key, true);

  // Clear tavily_key and places_key independently.
  const clearedTavily = saveProjectAi(
    db,
    secrets,
    projectId,
    { source: 'project_key', clear_tavily_key: true, revision: 5 },
    manager,
  );
  assert.equal(clearedTavily.has_tavily_key, false);
  assert.equal(clearedTavily.has_places_key, true);

  const clearedPlaces = saveProjectAi(
    db,
    secrets,
    projectId,
    { source: 'project_key', clear_places_key: true, revision: 6 },
    manager,
  );
  assert.equal(clearedPlaces.has_places_key, false);

  // Cleared keys also clear fingerprints to NULL.
  const clearedRow = db
    .prepare('SELECT api_key_fp, tavily_key_fp, places_key_fp FROM project_ai_settings WHERE project_id=?')
    .get(projectId) as {
    api_key_fp: string | null;
    tavily_key_fp: string | null;
    places_key_fp: string | null;
  };
  assert.equal(clearedRow.api_key_fp, null);
  assert.equal(clearedRow.tavily_key_fp, null);
  assert.equal(clearedRow.places_key_fp, null);

  // Audit entries exist and contain ZERO key material, previews, fingerprints, model names or base URLs.
  const auditRows = db
    .prepare("SELECT actor, action, detail FROM audit_events WHERE project_id=? AND action='project.ai_settings_updated'")
    .all(projectId) as Array<{ actor: string; action: string; detail: string }>;
  assert.ok(auditRows.length >= 4);
  const auditBlob = JSON.stringify(auditRows);
  for (const needle of [
    cleanApiKey,
    cleanTavilyKey,
    cleanPlacesKey,
    'custom-secret-key-1122',
    '••••9988',
    '••••7766',
    '••••5544',
    '••••1122',
    dbRow.api_key_fp!,
    dbRow.tavily_key_fp!,
    dbRow.places_key_fp!,
    'openai/gpt-4.1-mini',
    'google/gemini-2.5-flash',
    'custom-model-1',
    'custom-model-2',
    'gemini-2.5-flash',
    'https://llm.example.com/v1',
    'https://openrouter.ai/api/v1',
    'https://evil.example.com/v1',
  ]) {
    assert.ok(!auditBlob.includes(needle), `Audit event leaked ${needle}`);
  }
  for (const row of auditRows) {
    assert.match(row.detail, /^source=(workspace_key|project_key|agy)(, provider=(gemini|openai_compatible), preset=[a-z_]+)?, changed=[a-z0-9_:|]+$/);
  }
});

test('parseSaveProjectAiInput validates agy_reserve_* range (0.05..0.90) and saveProjectAi refuses reserve writes on non-agy projects', (t) => {
  const { db, secrets, projectId, aiUid } = makeDb(t);

  // Boundary values accepted by the input range validator.
  const parsed = parseSaveProjectAiInput({
    source: 'project_key',
    agy_reserve_weekly: 0.05,
    agy_reserve_5h: 0.9,
    assistant_monthly_tokens: 1,
    revision: 0,
  });
  assert.equal(parsed.agy_reserve_weekly, 0.05);
  assert.equal(parsed.agy_reserve_5h, 0.9);
  assert.equal(parsed.assistant_monthly_tokens, 1);

  // Out-of-range reserves refused with 400 by the range validator (and before persistence in saveProjectAi).
  for (const bad of [0.049, 0, -0.1, 0.901, 1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        parseSaveProjectAiInput({
          source: 'project_key',
          agy_reserve_weekly: bad,
          revision: 0,
        }),
      { status: 400 },
    );
    assert.throws(
      () =>
        parseSaveProjectAiInput({
          source: 'project_key',
          agy_reserve_5h: bad,
          revision: 0,
        }),
      { status: 400 },
    );
    assert.throws(
      () =>
        saveProjectAi(
          db,
          secrets,
          projectId,
          { source: 'project_key', agy_reserve_weekly: bad, revision: 0 },
          manager,
        ),
      { status: 400 },
    );
    assert.throws(
      () =>
        saveProjectAi(
          db,
          secrets,
          projectId,
          { source: 'project_key', agy_reserve_5h: bad, revision: 0 },
          manager,
        ),
      { status: 400 },
    );
  }

  // Non-agy projects (including in P1 even if IMT_AGY_PROJECTS lists the uid) refuse any reserve write with 403.
  withEnv({ IMT_AGY_PROJECTS: aiUid }, () => {
    for (const payload of [
      { source: 'project_key' as const, agy_reserve_weekly: 0.05, revision: 0 },
      { source: 'project_key' as const, agy_reserve_weekly: 0.2, revision: 0 },
      { source: 'project_key' as const, agy_reserve_5h: 0.9, revision: 0 },
      { source: 'project_key' as const, agy_reserve_5h: 0.15, revision: 0 },
      {
        source: 'project_key' as const,
        agy_reserve_weekly: 0.05,
        agy_reserve_5h: 0.9,
        revision: 0,
      },
    ]) {
      assert.throws(
        () => saveProjectAi(db, secrets, projectId, payload, manager),
        {
          status: 403,
          message: 'agy reserve settings are only available for projects granted agy.',
        },
      );
    }
  });
  assert.equal(
    db.prepare('SELECT COUNT(*) FROM project_ai_settings WHERE project_id=?').pluck().get(projectId),
    0,
  );

  // Saving without reserve fields succeeds, keeps defaults in DB, and omits reserve fields from summary.
  const saved = saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      assistant_monthly_tokens: 1,
      revision: 0,
    },
    manager,
  );
  assert.equal(saved.assistant_monthly_tokens, 1);
  assert.equal('agy_reserve_weekly' in saved, false);
  assert.equal('agy_reserve_5h' in saved, false);
  const stored = db
    .prepare('SELECT agy_reserve_weekly, agy_reserve_5h FROM project_ai_settings WHERE project_id=?')
    .get(projectId) as { agy_reserve_weekly: number; agy_reserve_5h: number };
  assert.equal(stored.agy_reserve_weekly, 0.2);
  assert.equal(stored.agy_reserve_5h, 0.15);

  // Non-positive or non-integer assistant_monthly_tokens refused with 400.
  for (const bad of [0, -1, 1.5, Number.NaN]) {
    assert.throws(
      () =>
        saveProjectAi(
          db,
          secrets,
          projectId,
          { source: 'project_key', assistant_monthly_tokens: bad, revision: 1 },
          manager,
        ),
      { status: 400 },
    );
  }
});

test('assertUsageModel refuses agy/ models for priced usage and refuses saved project keys', async (t) => {
  const { db, secrets, projectId } = makeDb(t);

  for (const model of ['agy/gemini-4-neon-high', 'AGY/gemini-4-neon-low', 'agy/test']) {
    assert.throws(() => assertUsageModel(db, model), { status: 400 });
    assert.throws(
      () => recordAiUsage(db, { feature: 'other', projectId, model }),
      { status: 400 },
    );
    assert.throws(
      () =>
        recordAiUsage(db, {
          feature: 'video',
          projectId,
          model,
          costMicros: 500,
          costSource: 'manual',
        }),
      { status: 400 },
    );
    assert.throws(
      () =>
        saveProjectAi(
          db,
          secrets,
          projectId,
          { source: 'project_key', provider: 'gemini', model, revision: 0 },
          manager,
        ),
      { status: 400 },
    );
  }

  const fakeConfig: AiConfig = {
    provider: 'gemini',
    preset: 'gemini',
    model: 'agy/gemini-4-neon-high',
    base_url: '',
    api_key: 'fake-key',
    source: 'database',
  };
  const wrapped = meteredGenerate(db, async () => assert.fail('must not dispatch'), { op: 'diagnostic',
    feature: 'other',
    projectId,
  });
  await assert.rejects(() => wrapped(fakeConfig, 'sys', {}, { op: 'diagnostic' }), { status: 400 });

  // Project's saved opaque API/search keys cannot be recorded as a model name (checked via fingerprints).
  const opaqueProjectKey = 'proj-opaque-secret-token-xyz';
  const opaqueTavilyKey = 'tavily-opaque-secret-token-abc';
  const opaquePlacesKey = 'places-opaque-secret-token-def';
  saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'custom',
      base_url: 'https://llm.example.com/v1',
      model: 'my-model',
      api_key: opaqueProjectKey,
      tavily_key: opaqueTavilyKey,
      places_key: opaquePlacesKey,
      revision: 0,
    },
    manager,
  );
  for (const secretKey of [opaqueProjectKey, opaqueTavilyKey, opaquePlacesKey]) {
    assert.throws(() => assertUsageModel(db, secretKey), { status: 400 });
    assert.throws(() => assertUsageModel(db, `vendor/${secretKey}-v1`), { status: 400 });
    assert.throws(
      () => recordAiUsage(db, { feature: 'other', projectId, model: secretKey }),
      { status: 400 },
    );
    assert.throws(
      () => recordAiUsage(db, { feature: 'other', projectId, model: `vendor/${secretKey}-v1` }),
      { status: 400 },
    );
  }

  // Genuine unpriced agy usage (provider='agy', costMicros=0, costSource='none') is allowed.
  const agyUsageId = recordAiUsage(db, {
    feature: 'other',
    projectId,
    provider: 'agy',
    model: 'agy/gemini-4-neon-high',
    costMicros: 0,
    costSource: 'none',
  });
  assert.ok(agyUsageId > 0);
  // Priced usage with provider='agy' is still refused.
  assert.throws(
    () =>
      recordAiUsage(db, {
        feature: 'other',
        projectId,
        provider: 'agy',
        model: 'agy/gemini-4-neon-high',
        costMicros: 100,
        costSource: 'manual',
      }),
    { status: 400 },
  );

  // Deleting the project cascades to project_ai_settings (clear non-cascading audit/usage rows first).
  db.prepare('DELETE FROM audit_events WHERE project_id=?').run(projectId);
  db.prepare('DELETE FROM projects WHERE id=?').run(projectId);
  assert.equal(
    db.prepare('SELECT COUNT(*) FROM project_ai_settings WHERE project_id=?').pluck().get(projectId),
    0,
  );
});

test('saveProjectAi blocks credentials embedded in model or endpoint URL and leaks nothing after clearing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-project-ai-leak-'));
  const { db, secrets } = createApp({ dataDir: dir, runJobs: false });
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const stamp = now();
  const projectId = Number(
    db
      .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
      .run('Leak Check Co', stamp, stamp).lastInsertRowid,
  );

  const synthApiKey = 'proj-embedded-api-secret-alpha99';
  const synthTavilyKey = 'tavily-embedded-secret-beta88';
  const synthPlacesKey = 'places-embedded-secret-gamma77';

  // Reject submitted keys embedded as substrings in model name.
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'custom',
          base_url: 'https://llm.example.com/v1',
          model: `vendor/${synthApiKey}`,
          api_key: synthApiKey,
          revision: 0,
        },
        manager,
      ),
    { status: 400 },
  );
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'custom',
          base_url: 'https://llm.example.com/v1',
          model: `vendor/${synthTavilyKey}`,
          tavily_key: synthTavilyKey,
          revision: 0,
        },
        manager,
      ),
    { status: 400 },
  );

  // Reject submitted keys embedded in custom endpoint path or query.
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'custom',
          base_url: `https://llm.example.com/v1/${synthApiKey}`,
          model: 'clean-model',
          api_key: synthApiKey,
          revision: 0,
        },
        manager,
      ),
    { status: 400 },
  );
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'custom',
          base_url: `https://llm.example.com/v1?key=${synthApiKey}`,
          model: 'clean-model',
          api_key: synthApiKey,
          revision: 0,
        },
        manager,
      ),
    { status: 400 },
  );
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'custom',
          base_url: `https://llm.example.com/v1/${synthPlacesKey}/chat`,
          model: 'clean-model',
          places_key: synthPlacesKey,
          revision: 0,
        },
        manager,
      ),
    { status: 400 },
  );

  // Save clean settings with all three keys.
  const saved = saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'custom',
      base_url: 'https://llm.example.com/v1',
      model: 'clean-model',
      api_key: synthApiKey,
      tavily_key: synthTavilyKey,
      places_key: synthPlacesKey,
      revision: 0,
    },
    manager,
  );
  assert.equal(saved.revision, 1);

  // Reject embedding already-saved keys into model (keeping key or clearing key in the same request).
  for (const key of [synthApiKey, synthTavilyKey, synthPlacesKey]) {
    assert.throws(
      () =>
        saveProjectAi(
          db,
          secrets,
          projectId,
          {
            source: 'project_key',
            model: `prefix/${key}/suffix`,
            revision: 1,
          },
          manager,
        ),
      { status: 400 },
    );
    assert.throws(
      () =>
        saveProjectAi(
          db,
          secrets,
          projectId,
          {
            source: 'project_key',
            clear_api_key: true,
            clear_tavily_key: true,
            clear_places_key: true,
            model: `prefix/${key}`,
            revision: 1,
          },
          manager,
        ),
      { status: 400 },
    );
  }

  // Reject embedding already-saved keys into custom endpoint path (including percent-encoded).
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'custom',
          base_url: `https://llm.example.com/v1/${synthTavilyKey}`,
          clear_api_key: true,
          revision: 1,
        },
        manager,
      ),
    { status: 400 },
  );
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectId,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'custom',
          base_url: `https://llm.example.com/v1/${encodeURIComponent(synthApiKey).replace(/-/g, '%2D')}`,
          clear_api_key: true,
          revision: 1,
        },
        manager,
      ),
    { status: 400 },
  );

  // Reject submitting a new key that is contained in an already-saved model or base_url.
  const preModelProjectId = Number(
    db
      .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
      .run('Pre-Model Co', now(), now()).lastInsertRowid,
  );
  saveProjectAi(
    db,
    secrets,
    preModelProjectId,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'custom',
      base_url: 'https://llm.example.com/v1/preexisting-path-token99',
      model: 'vendor/preexisting-model-token88',
      revision: 0,
    },
    manager,
  );
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        preModelProjectId,
        {
          source: 'project_key',
          api_key: 'preexisting-model-token88',
          revision: 1,
        },
        manager,
      ),
    { status: 400 },
  );
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        preModelProjectId,
        {
          source: 'project_key',
          tavily_key: 'preexisting-path-token99',
          revision: 1,
        },
        manager,
      ),
    { status: 400 },
  );

  // Clear all three keys cleanly.
  const cleared = saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      clear_api_key: true,
      clear_tavily_key: true,
      clear_places_key: true,
      revision: 1,
    },
    manager,
  );
  assert.equal(cleared.has_api_key, false);
  assert.equal(cleared.has_tavily_key, false);
  assert.equal(cleared.has_places_key, false);

  // After clearing, nothing from any credential leaks in summary, manager view, audit, or export.
  const summaryJson = JSON.stringify(readProjectAi(db, secrets, projectId));
  const managerJson = JSON.stringify(readProjectAiForManager(db, secrets, projectId, manager));
  const auditJson = JSON.stringify(
    db.prepare('SELECT actor, action, detail FROM audit_events WHERE project_id=?').all(projectId),
  );
  const exp = exportAll(db, dir);
  const zip = unzipSync(fs.readFileSync(path.join(dir, 'exports', exp.file_name)));
  const exportBlob = Object.keys(zip)
    .map((name) => strFromU8(zip[name]))
    .join('\n');

  for (const secret of [
    synthApiKey,
    synthTavilyKey,
    synthPlacesKey,
    saved.api_key_preview,
    saved.tavily_key_preview,
    saved.places_key_preview,
  ]) {
    assert.ok(!summaryJson.includes(secret), `Summary leaked ${secret}`);
    assert.ok(!managerJson.includes(secret), `Manager view leaked ${secret}`);
    assert.ok(!auditJson.includes(secret), `Audit leaked ${secret}`);
    assert.ok(!exportBlob.includes(secret), `Export leaked ${secret}`);
  }
});

test('corrupt encrypted key in project A does not break metering in project B and can be cleared or replaced', async (t) => {
  const { db, secrets, projectId: projectA } = makeDb(t);
  const stamp = now();
  const projectB = Number(
    db
      .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
      .run('Client Beta', stamp, stamp).lastInsertRowid,
  );

  const keyA = 'sk-or-v1-project-a-valid-key-1111';
  const tavilyA = 'tvly-dev-project-a-valid-key-2222';
  const keyB = 'sk-or-v1-project-b-valid-key-3333';

  saveProjectAi(
    db,
    secrets,
    projectA,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: keyA,
      tavily_key: tavilyA,
      revision: 0,
    },
    manager,
  );
  saveProjectAi(
    db,
    secrets,
    projectB,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: keyB,
      revision: 0,
    },
    manager,
  );

  // Corrupt project A's encrypted tavily_key and api_key directly in SQLite.
  db.prepare(
    "UPDATE project_ai_settings SET api_key='enc:v1:corrupted-api-payload', tavily_key='enc:v1:corrupted-tavily-payload' WHERE project_id=?",
  ).run(projectA);

  // Project B metering (assertUsageModel, recordAiUsage, meteredGenerate) continues working unaffected!
  assert.doesNotThrow(() => assertUsageModel(db, 'openai/gpt-4.1-mini'));
  const usageId = recordAiUsage(db, {
    feature: 'other',
    projectId: projectB,
    provider: 'openai_compatible',
    model: 'openai/gpt-4.1-mini',
    inputTokens: 100,
    outputTokens: 50,
  });
  assert.ok(usageId > 0);
  const configB: AiConfig = {
    provider: 'openai_compatible',
    preset: 'openrouter',
    model: 'openai/gpt-4.1-mini',
    base_url: 'https://openrouter.ai/api/v1',
    api_key: keyB,
    source: 'database',
  };
  const meteredB = meteredGenerate(
    db,
    async (_cfg, _sys, _in, opts) => {
      opts?.onUsage?.({ input_tokens: 10, output_tokens: 5 });
      return { text: 'ok' };
    },
    { op: 'diagnostic', feature: 'other', projectId: projectB },
  );
  const resB = await meteredB(configB, 'sys', {}, { op: 'diagnostic' });
  assert.deepEqual(resB, { text: 'ok' });
  // Project B's valid key is still refused as a model name via its stored fingerprint.
  assert.throws(() => assertUsageModel(db, keyB), { status: 400 });

  // Reading project A's summary and manager view does not crash on corrupt ciphertext.
  const summaryA = readProjectAi(db, secrets, projectA);
  assert.equal(summaryA.has_api_key, true);
  assert.equal(summaryA.has_tavily_key, true);
  const managerA = readProjectAiForManager(db, secrets, projectA, manager);
  assert.equal(managerA.api_key_preview, '••••');
  assert.equal(managerA.tavily_key_preview, '••••');

  // Blank-key-keep path on a corrupt key returns 400 asking for the key again.
  assert.throws(
    () =>
      saveProjectAi(
        db,
        secrets,
        projectA,
        {
          source: 'project_key',
          provider: 'openai_compatible',
          preset: 'openrouter',
          model: 'google/gemini-2.5-flash',
          revision: 1,
        },
        manager,
      ),
    { status: 400 },
  );

  // Manager can replace the corrupt api_key and clear the corrupt tavily_key without decrypting old values.
  const newKeyA = 'sk-or-v1-project-a-replaced-4444';
  const recovered = saveProjectAi(
    db,
    secrets,
    projectA,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'google/gemini-2.5-flash',
      api_key: newKeyA,
      clear_tavily_key: true,
      revision: 1,
    },
    manager,
  );
  assert.equal(recovered.revision, 2);
  assert.equal(recovered.has_api_key, true);
  assert.equal(recovered.api_key_preview, '••••4444');
  assert.equal(recovered.has_tavily_key, false);
  assert.equal(recovered.tavily_key_preview, '');
  assert.throws(() => assertUsageModel(db, newKeyA), { status: 400 });

  // Corrupt api_key again and verify Manager can also clear it cleanly.
  db.prepare("UPDATE project_ai_settings SET api_key='enc:v1:corrupted-again' WHERE project_id=?").run(
    projectA,
  );
  const clearedA = saveProjectAi(
    db,
    secrets,
    projectA,
    {
      source: 'project_key',
      clear_api_key: true,
      revision: 2,
    },
    manager,
  );
  assert.equal(clearedA.revision, 3);
  assert.equal(clearedA.has_api_key, false);
  assert.equal(clearedA.api_key_preview, '');

  // Verify idempotent migration adds fingerprint columns and tolerates corrupt rows on reopen.
  const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-fp-mig-'));
  let migratedDb: Database.Database | null = null;
  t.after(() => {
    if (migratedDb?.open) migratedDb.close();
    fs.rmSync(migDir, { recursive: true, force: true });
  });
  const migSecrets = secretStore(migDir);
  const preDb = new Database(path.join(migDir, 'innovista.db'));
  preDb.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE projects (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1, trained_revision INTEGER, active_version INTEGER,
      rubric_json TEXT NOT NULL DEFAULT '{"summary":"","criteria":[],"exclusions":[],"questions":[]}',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, ai_uid TEXT
    );
    CREATE TABLE project_ai_settings (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      source TEXT NOT NULL DEFAULT 'workspace_key',
      provider TEXT NOT NULL DEFAULT '',
      preset TEXT NOT NULL DEFAULT '',
      base_url TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      key_binding TEXT NOT NULL DEFAULT '',
      tavily_key TEXT NOT NULL DEFAULT '',
      places_key TEXT NOT NULL DEFAULT '',
      assistant_enabled INTEGER NOT NULL DEFAULT 0,
      assistant_monthly_tokens INTEGER NOT NULL DEFAULT 5000000,
      agy_reserve_weekly REAL NOT NULL DEFAULT 0.20,
      agy_reserve_5h REAL NOT NULL DEFAULT 0.15,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT ''
    );
  `);
  preDb.prepare("INSERT INTO meta (key,value) VALUES ('initialized',?)").run(stamp);
  const p1 = Number(
    preDb
      .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
      .run('Corrupt Legacy', stamp, stamp).lastInsertRowid,
  );
  const p2 = Number(
    preDb
      .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
      .run('Healthy Legacy', stamp, stamp).lastInsertRowid,
  );
  const healthyKey = 'legacy-healthy-secret-key-5555';
  preDb
    .prepare(
      "INSERT INTO project_ai_settings (project_id, api_key) VALUES (?, 'enc:v1:corrupted-on-upgrade')",
    )
    .run(p1);
  preDb
    .prepare('INSERT INTO project_ai_settings (project_id, api_key) VALUES (?, ?)')
    .run(p2, migSecrets.encrypt(healthyKey));
  preDb.close();

  const migrated = openDatabase(migDir);
  migratedDb = migrated.db;
  const fp1 = migrated.db
    .prepare('SELECT api_key_fp FROM project_ai_settings WHERE project_id=?')
    .pluck()
    .get(p1);
  const fp2 = migrated.db
    .prepare('SELECT api_key_fp FROM project_ai_settings WHERE project_id=?')
    .pluck()
    .get(p2);
  assert.equal(fp1, null);
  assert.equal(fp2, migrated.secrets.fingerprint(healthyKey));
  assert.throws(() => assertUsageModel(migrated.db, healthyKey), { status: 400 });
  assert.doesNotThrow(() => assertUsageModel(migrated.db, 'openai/gpt-4.1-mini'));
});

test('saveProjectAi refuses keys shorter than 16 characters, so no short key can hide in a model or endpoint', (t) => {
  const { db, secrets, projectId } = makeDb(t);
  for (const field of ['api_key', 'tavily_key', 'places_key'] as const) {
    assert.throws(
      () =>
        saveProjectAi(
          db,
          secrets,
          projectId,
          { source: 'project_key', revision: 0, [field]: 'abc1234' },
          manager,
        ),
      (err: unknown) => (err as { status?: number }).status === 400,
    );
  }
  const row = db.prepare('SELECT COUNT(*) AS n FROM project_ai_settings').get() as { n: number };
  assert.equal(row.n, 0);
});

test('readProjectAiSecrets decrypts keys independently; corrupt tavily_key preserves api_key and corrupt api_key resolves unavailable without throwing', (t) => {
  const { db, secrets, projectId } = makeDb(t);
  const validApiKey = 'sk-or-v1-valid-project-api-key-9999';
  const validTavilyKey = 'tvly-dev-valid-project-tavily-8888';
  const validPlacesKey = 'AIzaSyValidProjectPlacesKey7777';

  saveProjectAi(
    db,
    secrets,
    projectId,
    {
      source: 'project_key',
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      api_key: validApiKey,
      tavily_key: validTavilyKey,
      places_key: validPlacesKey,
      revision: 0,
    },
    manager,
  );

  withEnv({ IMT_FUNDING_MODE: 'strict' }, () => {
    // Corrupt tavily_key only: api_key and places_key still decrypt and resolve cleanly.
    db.prepare(
      "UPDATE project_ai_settings SET tavily_key='enc:v1:corrupted-tavily' WHERE project_id=?",
    ).run(projectId);

    const afterCorruptTavily = readProjectAiSecrets(db, secrets, projectId);
    assert.equal(afterCorruptTavily.api_key, validApiKey);
    assert.equal(afterCorruptTavily.tavily_key, '');
    assert.equal(afterCorruptTavily.places_key, validPlacesKey);
    assert.deepEqual(afterCorruptTavily.unreadable, {
      api_key: false,
      tavily_key: true,
      places_key: false,
    });
    assert.equal(afterCorruptTavily.key_binding_valid, true);

    const resolvedWithCorruptTavily = resolveProjectAi(
      db,
      secrets,
      'qualification',
      projectId,
      'qualification',
    );
    assert.equal(resolvedWithCorruptTavily.ok, true);
    if (resolvedWithCorruptTavily.ok && resolvedWithCorruptTavily.route.kind === 'api') {
      assert.equal(resolvedWithCorruptTavily.route.config.api_key, validApiKey);
    }

    const searchWithCorruptTavily = projectSearch(db, secrets, projectId);
    assert.equal(searchWithCorruptTavily.tavilyKey, '');
    assert.equal(searchWithCorruptTavily.placesKey, validPlacesKey);

    // Corrupt api_key only: places_key still works; resolveProjectAi returns unavailable without throwing.
    db.prepare(
      "UPDATE project_ai_settings SET api_key='enc:v1:corrupted-api' WHERE project_id=?",
    ).run(projectId);

    const afterCorruptApi = readProjectAiSecrets(db, secrets, projectId);
    assert.equal(afterCorruptApi.api_key, '');
    assert.equal(afterCorruptApi.places_key, validPlacesKey);
    assert.deepEqual(afterCorruptApi.unreadable, {
      api_key: true,
      tavily_key: true,
      places_key: false,
    });
    assert.equal(afterCorruptApi.key_binding_valid, false);

    const resolvedWithCorruptApi = resolveProjectAi(
      db,
      secrets,
      'qualification',
      projectId,
      'qualification',
    );
    assert.deepEqual(resolvedWithCorruptApi, {
      ok: false,
      reason: 'no_project_key',
      message: UNREADABLE_PROJECT_AI_KEY_MESSAGE,
    });
    assert.throws(
      () => routeForDispatch(db, secrets, 'qualification', projectId, 'qualification'),
      { status: 409, code: 'no_project_key', message: UNREADABLE_PROJECT_AI_KEY_MESSAGE },
    );

    const searchWithCorruptApi = projectSearch(db, secrets, projectId);
    assert.equal(searchWithCorruptApi.placesKey, validPlacesKey);
  });
});
