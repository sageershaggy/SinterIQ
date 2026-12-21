import type { DB, Secrets } from './database';

export function envCredentials(): string[] {
  return [
    process.env.GEMINI_API_KEY ?? '',
    process.env.LLM_API_KEY ?? '',
    process.env.OPENAI_API_KEY ?? '',
    process.env.OPENROUTER_API_KEY ?? '',
    process.env.TAVILY_API_KEY ?? '',
    process.env.GOOGLE_PLACES_API_KEY ?? '',
    process.env.AGY_BRIDGE_TOKEN ?? '',
    process.env.CODEX_BRIDGE_TOKEN ?? '',
  ];
}

export function workspaceKeyRows(db: DB) {
  return db.prepare(
    "SELECT value FROM settings WHERE key IN ('api_key','jev_api_key','tavily_api_key','google_places_api_key') AND value <> '' ORDER BY key",
  ).all() as Array<{ value: string }>;
}

export function savedWorkspaceKeys(db: DB, secrets: Secrets) {
  const keys: string[] = [];
  for (const { value } of workspaceKeyRows(db)) {
    try {
      keys.push(secrets.decrypt(value));
    } catch {
      // One damaged credential must not prevent checking the others.
    }
  }
  return keys;
}
