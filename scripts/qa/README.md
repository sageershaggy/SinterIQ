# Local Chrome checks for delivery, replies and DNA refresh

Run these optional checks from the repository root with Node.js 22.16+, installed project dependencies, OpenSSL on `PATH`, Google Chrome and an existing `playwright-core` installation. The scripts use the repository's `tsx` loader. They do not change the package manifest or lockfile.

## Run all eight scenarios

If Node can resolve `playwright-core` from the checkout and Chrome is in its usual location, use these commands.

```sh
npm run build
node --import tsx scripts/qa/chrome.mjs
```

For an external Playwright installation, set `IMT_PLAYWRIGHT_CORE` to its package directory. Set `IMT_CHROME` only if you need a specific Chrome or Chromium executable. This PowerShell example shows both overrides and a focused run after building.

```powershell
$env:IMT_PLAYWRIGHT_CORE = 'C:\tools\browser-qa\node_modules\playwright-core'
$env:IMT_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node --import tsx scripts/qa/chrome.mjs sequence missing
```

Use the actual paths on your machine. Rebuild after changing frontend code so the served `dist` matches the TypeScript server. No running app, account, provider key or sandbox URL is needed.

| Scenario | What it verifies |
|---|---|
| `sequence` | The Manager can attach an image to the Day 4 email in Chrome. The worker sends it inline only when due. A matched reply stops the sequence. The owning BDA marks it handled, the other BDA sees no match and Sales is denied. |
| `missing` | The same follow-up is blocked without a verified fact. No new image or second message is created. |
| `discovery` | Checks the published dropdown, custom requirements, estimated credits, query preview, buyer niche, editing and mode changes with a local search fixture. |
| `guided` | Checks the full qualification screen at six widths, the current step and completed arrows, evidence and history, draft review, research, overrides, reopening, and Sales restrictions. |
| `qualification` | Forces a malformed score twice and checks the field-specific error and preserved run. A second check succeeds on repair and records both calls' token counts. Only the first check's expected HTTP 502 is allowed. |
| `companies` | Checks selected actions and pinned row controls at eight widths, navigation collapse and restore, cancellation, single and batch deletion of disposable records, and BDA and Sales permissions. |
| `profile` | The sample website produces an explicit warning. A Manager edits the website, reruns the analysis against a local fixture, verifies the updated page count and opens the sources. The profile fits 390 and 1440 px. |
| `dna` | Scheduled checks respect the overnight window in Dubai and weekly frequency. A simulated material change prompts only the Manager and owning BDA to requalify. Neither a new check nor a job starts automatically. |

With no arguments the runner executes all seven in order. Each scenario stops at its first failure and the runner continues with the remaining scenarios. Any failure produces a nonzero exit code. Inspect the printed directory under `test-results/local-chrome-*/` for per-scenario `results.json` and screenshots. Each run creates a fresh directory. The results are ignored by Git.

## Test boundaries

Each scenario binds a server to `127.0.0.1` on an ephemeral port. OpenSSL generates a temporary certificate for the HTTPS activation check. The browser uses isolated contexts, blocks service workers and permits requests only to the local origin. The Manager setup and other sign-ins use the real API with random passwords, server sessions and CSRF tokens.

Training, qualification evidence and ownership are seeded in a fresh disposable SQLite database. SMTP and IMAP are in-memory fixtures. The numeric mailbox address is validation input only. Website, model and DNS callbacks are local fixtures. The tests call the worker entry points at simulated deadlines. They do not exercise external delivery, production timers or live AI. The temporary workspace and certificate are removed at the end of each scenario.

For the original run and its limits, see the [integration QA report](../../docs/guides/phase-2-3-qa.md#scheduled-delivery-replies-and-dna-refresh).
