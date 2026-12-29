/**
 * Loaded before every test file (package.json "test"). Tests must never reach a real provider,
 * so provider keys from the machine running them are cleared first: a developer's own
 * OPENROUTER_API_KEY or GEMINI_API_KEY would otherwise turn a test into a paid network call.
 * A test that needs a key sets one of its own and stubs the call.
 */
for (const name of [
  'AGY_BRIDGE_TOKENS',
  'AGY_RESERVE_FLOOR',
  'AGY_MAX_INPUT_BYTES',
  'AGY_VERSION',
  'OPENROUTER_API_KEY',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'LLM_API_KEY',
  'LLM_BASE_URL',
  'LLM_MODEL',
  'OPENAI_API_KEY',
  'IMT_ASSISTANT_CHAT',
  'IMT_ASSISTANT_TESTED',
  'IMT_FUNDING_MODE',
  'IMT_INHOUSE_PROJECTS',
  'IMT_AGY_PROJECTS',
  'AGY_BRIDGE_URL',
  'AGY_BRIDGE_TOKEN',
  'CODEX_BRIDGE_URL',
  'CODEX_BRIDGE_TOKEN',
  'AGY_MAX_INPUT_BYTES',
  'IMT_AI_SUSPENDED',
  'IMT_PAGE_READER_URL',
  'IMT_PAGE_READER_TOKEN',
  'INNOVISTA_SETUP_TOKEN',
  'INNOVISTA_LIMITS',
  'INNOVISTA_SIGNUP_DOMAINS',
  'UPWORK_CLIENT_ID',
  'UPWORK_CLIENT_SECRET',
  'UPWORK_ACCESS_TOKEN',
  'UPWORK_REFRESH_TOKEN',
  'GOOGLE_PLACES_API_KEY',
  'TAVILY_API_KEY',
])
  delete process.env[name];

// Prevent default DNS TXT lookups from touching the network during test runs; tests that
// exercise DNS pass an injected `resolveTxt` to `createApp` or `checkSendingDns`.
process.env.INNOVISTA_DISABLE_DNS = '1';
