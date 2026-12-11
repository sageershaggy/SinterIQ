# Chrome Extension Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give "Send to Innovista" its own version, block saving captures from outdated builds with an in-app "Download and update" + one-click reload, show admins who runs which version, and redesign the popup in the Innovista theme (mockup B).

**Architecture:** The extension version is hand-set in `extension/manifest.json` and guarded by a fingerprint lock over the built files. The server reads the built version at startup, records each member's reported version, and refuses capture saves from older builds. The app pings the extension for its version, shows update UI, and can ask the extension to reload itself. The popup becomes a themed, stateful page that stages an optional mode hint.

**Tech Stack:** TypeScript strict, MV3 extension built with Vite (IIFE), Express 5 + better-sqlite3 + Zod, React 19, node:test + supertest.

**Spec:** `docs/superpowers/specs/2026-12-11-chrome-extension-refresh-design.md`
**Research (file:line map of today's code):** `C:/Users/mfurq/AppData/Local/Temp/claude/s/224723303093/scratchpad/extension-research.md`
**Mockup B (visual reference):** `.superpowers/brainstorm/1606-1796961180/content/popup-style.html` (gitignored, local)

## Global Constraints

- AGENTS.md invariants hold: page read only after the toolbar (or context-menu) action; staging only in `chrome.storage.session`; only the opened top-level tab at the configured origin claims a capture, once; extension holds no credential; every state change is CSRF + same-origin + Zod.
- Manifest permissions stay exactly `["activeTab","scripting","storage"]` until Task 10. No `host_permissions`, `content_scripts`, `options_ui`.
- First extension version: **`2.1.0`**. Version format `^\d+(\.\d+){0,3}$`.
- Version comparison is numeric per dotted part (`2.10.0 > 2.9.0`); missing parts count as 0.
- 409 message, exact: `Update the Innovista extension to save this capture.`
- Theme tokens (popup): brand `#0f766e`, hover `#115e59`, soft `#f0fdfa`, ink `#0f172a`, ink-secondary `#334155`, muted `#64748b`, line `#e2e8f0`, canvas `#f8fafc`, font `Inter, 'Segoe UI', Arial, sans-serif`, radius 8px controls / 12px panels, icons inline SVG (no emoji).
- Keyboard shortcut: `commands._execute_action.suggested_key.default = "Alt+Shift+I"`.
- Run `npm run check` (lint + test + build) before the last commit of every task that touches app code.

## Review Focus

1. **App-only release** (server/app change, extension untouched): `latest_version` must not change and nobody is blocked — Task 1 lock test proves the fingerprint ignores non-shipped files.
2. **Old 2.0.0 extension** (ping answers `{installed:true}` with no version, no reload handler): capture screen blocks and shows the manual reload steps; server refuses a capture save with no version header — Tasks 6 and 7.
3. **Reload succeeds but files were not replaced**: re-ping reports the same old version → message "Still on X — check you unzipped over the same folder", capture kept — Task 7.
4. **Dev / no built extension** (`latest_version` null): nothing is ever blocked — Tasks 5, 6, 7.
5. **Non-capture saves** (normal lead/signal/contact forms, no `X-Innovista-Capture`): never blocked — Task 6.

---

### Task 1: Extension's own version + fingerprint lock

**Files:**
- Modify: `extension/manifest.json` (version `2.1.0`, description "Send the page you are on to Innovista as a lead, signal or contact.")
- Modify: `scripts/build-extension.ts` (stop `version: pkg.version`; add `version_name`; write `dist-extension/build.json` and `<target>/extension-build.json`)
- Create: `scripts/extension-fingerprint.ts`, `scripts/extension-lock.ts`, `extension/version-lock.json`
- Modify: `package.json` (script `"extension:lock": "tsx scripts/extension-lock.ts"`), `Dockerfile:44-47` (also `mv extension-build.json dist/`)
- Test: `tests/extension-build.test.ts` (extend), `tests/extension-version.test.ts` (new)

**Interfaces:**
- Produces: `fingerprintBuild(folder: string): string` — sha256 hex over the sorted shipped files of a built `dist-extension` folder, with `manifest.json` parsed and `version`, `version_name`, `externally_connectable` removed before hashing (origin must not change the fingerprint). Shipped files = everything the ZIP lists.
- Produces: `dist/extension-build.json` = `{ "version": "2.1.0" }` in production images.

- [ ] **Step 1: Write failing tests**
  - In `extension-build.test.ts`: `manifest.version === '2.1.0'`; `manifest.version_name` starts with `'2.1.0'`; `<output>/extension-build.json` parses to `{ version: '2.1.0' }`.
  - New `extension-version.test.ts` → `test('extension files changed without a version bump fail the lock')`: build into a temp dir with `INNOVISTA_ORIGIN=https://innovista-research-ai.zengineeringapp.com`, compute `fingerprintBuild`, read `extension/version-lock.json`; `if (fp !== lock.fingerprint) assert.notEqual(manifest.version, lock.version, 'Extension files changed: bump extension/manifest.json version and run npm run extension:lock')`; and `assert.equal(lock.version, manifestSource.version)` when fingerprints match.
  - Same file → `test('fingerprint ignores origin')`: two builds with different `INNOVISTA_ORIGIN` give the same fingerprint.
- [ ] **Step 2: Run** `npx tsx --import ./tests/env.ts --test tests/extension-build.test.ts tests/extension-version.test.ts` → FAIL (version 2.0.0 / missing modules).
- [ ] **Step 3: Implement** the build changes, `fingerprintBuild`, and `extension-lock.ts` (builds to a temp dir with the production origin, writes `{version, fingerprint}` to `extension/version-lock.json`). Run `npm run extension:lock` once to create the lock.
- [ ] **Step 4: Run** the two test files → PASS.
- [ ] **Step 5: Commit** `feat(extension): own version 2.1.0 with a fingerprint lock`

### Task 2: Background reports its version and can reload itself

**Files:**
- Modify: `extension/chrome.ts` (add `runtime.getManifest(): { version: string }`, `runtime.reload(): void`)
- Modify: `extension/background.ts` (ping reply; new `innovista-reload`)
- Test: `tests/extension-build.test.ts` (VM harness already loads `background.js` with a fake `browser`)

**Interfaces:**
- Produces (external messages, from top-frame pages at `appOrigin` only):
  - `innovista-ping` → `{ installed: true, version: string }`
  - `innovista-reload` → reply `{ ok: true }`, then `browser.runtime.reload()` on the next tick (`setTimeout(…, 50)`) so the reply is delivered.

- [ ] **Step 1: Failing tests** in the VM harness: ping from origin/top frame replies `{ installed: true, version: '2.1.0' }`; `innovista-reload` from origin replies `{ ok: true }` and the fake `reload` is called once; `innovista-reload` from another origin or `frameId: 1` gets no reply and no reload.
- [ ] **Step 2: Run** `npx tsx --import ./tests/env.ts --test tests/extension-build.test.ts` → FAIL.
- [ ] **Step 3: Implement** in `background.ts` (`getManifest().version`).
- [ ] **Step 4: Run** → PASS; re-run `npm run extension:lock` (2.1.0 stays unreleased until Task 9, so no bump yet).
- [ ] **Step 5: Commit** `feat(extension): report version and accept a reload from the app`

### Task 3: Shared capture mode rules and optional mode hint

**Files:**
- Modify: `shared/extension-capture.ts`, `src/ExtensionCapture.tsx:17-30,69-93,156-157`
- Test: `tests/extension-capture.test.ts`

**Interfaces:**
- Produces in `shared/extension-capture.ts`:
  - `export type CaptureMode = 'signal' | 'lead' | 'contact'` (move from `ExtensionCapture.tsx` if defined there)
  - `CapturedPost` gains `mode?: CaptureMode`; `isCapturedPost` accepts a missing `mode` or one of the three, rejects anything else.
  - `export function captureModeForUrl(url: string): CaptureMode` — `linkedin.com/in/` → `contact`; `linkedin.com/company/` → `lead`; job-board sources (existing `SIGNAL_BOARD_SOURCES` with `sourceFromUrl` from `shared/signals.ts`) → `signal`; else `lead`.
  - `export function isLinkedInUrl(url: string): boolean`
- `ExtensionCapture.tsx` uses `post.mode ?? captureModeForUrl(post.url)` as the default, and never pre-fills `companyWebsite` for a LinkedIn URL (blank).

- [ ] **Step 1: Failing tests:** `captureModeForUrl('https://www.linkedin.com/company/acme/')==='lead'`, `/in/jane` → `contact`, a greenhouse job URL → `signal`, `https://acme.ae/` → `lead`; `isCapturedPost({…valid, mode:'lead'})` true, `mode:'x'` false, no mode true.
- [ ] **Step 2: Run** `npx tsx --import ./tests/env.ts --test tests/extension-capture.test.ts` → FAIL.
- [ ] **Step 3: Implement** and switch `ExtensionCapture.tsx` to the shared functions; LinkedIn → website `''`.
- [ ] **Step 4: Run** → PASS; `npm run lint` clean; `npm run extension:lock`.
- [ ] **Step 5: Commit** `feat(capture): shared mode rules, mode hint, no LinkedIn website prefill`

### Task 4: Popup B, toolbar icons, shortcut, selection capture

**Files:**
- Create: `extension/popup.css`, `extension/icons/icon-16.png`, `icon-32.png`, `icon-48.png`, `icon-128.png` (render once from `public/branding/innovista.svg` with Playwright; commit the PNGs — no new dependency)
- Modify: `extension/popup.html`, `extension/popup.ts`, `extension/manifest.json` (`icons`, `action.default_icon`, `action.default_title: "Send to Innovista"`, `commands`), `scripts/build-extension.ts:13-14,84,94` (copy `popup.css` and `icons/*`; include in ZIP)
- Test: `tests/extension-build.test.ts`

**Interfaces:**
- Consumes: `captureModeForUrl`, `CaptureMode`, `isCapturedPost` (Task 3).
- Popup stages `{ url, title, text, mode }`; `text` = `getSelection().toString().trim()` when non-empty (sliced to 20 000), else `body.innerText` (20 000).

Popup content (exact copy):
- Header: white mark, wordmark "innovista" / "RESEARCH AI", version pill `v{getManifest().version}`.
- Page card: host line + tab title (from `tabs.query`; no page read before Send).
- Label "What is this page?"; tiles: **Lead** "A company", **Signal** "A need or job post", **Contact** "A person"; preselected by `captureModeForUrl(tab.url)`; keyboard: arrow keys move, Enter selects.
- Button "Send to Innovista →"; note "Opens Innovista so you can review before saving".
- Footer: "Open Innovista" (opens `appOrigin` in a new tab) · "Alt+Shift+I".
- States: unsupported (`tab.url` not http/https, or executeScript rejects): alert "Innovista can't read this page. Open a company website, job post or LinkedIn profile.", button disabled. Sending: "Reading page…" then "Opening Innovista…", all controls disabled. Done: "Opened in Innovista — review and save there.", button stays disabled, `window.close()` after 600 ms. Error: "Couldn't open Innovista." + "Try again" (re-enables). Truncated: muted "Long page: the first 20,000 characters were sent."

- [ ] **Step 1: Failing build-test assertions:** ZIP lists `popup.css` and the four icons; `manifest.icons['128'] === 'icons/icon-128.png'`; `manifest.action.default_icon['32']` set; `manifest.commands._execute_action.suggested_key.default === 'Alt+Shift+I'`; permissions still exactly the three; `popup.js` parses; built `popup.js` contains no `job posting`.
- [ ] **Step 2: Run** build test → FAIL.
- [ ] **Step 3: Implement** popup per mockup B and the copy above; render icons; update build asset lists.
- [ ] **Step 4: Run** build test → PASS. Load `dist-extension/` unpacked in Chrome and check the four states by hand.
- [ ] **Step 5:** `npm run extension:lock`. **Commit** `feat(extension): themed popup with mode tiles, icons and shortcut`

### Task 5: Server — latest version, member versions, signed-in download

**Files:**
- Modify: `server/extension-usage.ts` (schema + queries), `server/app.ts:566-575` (routes), `server.ts:40` (stop serving `/dist-extension.zip` statically), `shared/extension-capture.ts` (types)
- Test: `tests/extension-versions.test.ts` (new, supertest pattern from `tests/extension-capture.test.ts`)

**Interfaces:**
- `readLatestExtensionVersion(distDir = 'dist'): string | null` (reads `extension-build.json` once at startup; `createApp` option `extensionVersion?: string | null` overrides for tests).
- `compareVersions(a: string, b: string): number` in `shared/extension-capture.ts`.
- Table `extension_clients(account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, version TEXT NOT NULL, last_seen_at TEXT NOT NULL, notified_version TEXT, notified_at TEXT)`.
- `GET /api/account/extension` → `{ store_url, download_url, latest_version: string|null }`; `download_url` = `/api/account/extension/download` when the ZIP exists.
- `GET /api/account/extension/download` (signed in) → sends `dist/dist-extension.zip` as `innovista-extension-<version>.zip`; 404 when absent.
- `POST /api/account/extension/seen { version }` → 204; upsert; skip the write if same version and `last_seen_at` < 10 min old.
- `POST /api/account/extension/notified { version }` → 204; sets `notified_version/notified_at` only if `notified_version` differs.
- `GET /api/admin/extension/versions` (admin) → `{ latest_version, rows: ExtensionVersionRow[] }`, `ExtensionVersionRow = { account_id, name, role, version: string|null, status: 'current'|'outdated'|'not_seen', notified_at: string|null, last_seen_at: string|null }`, one row per **active** account, ordered outdated → not_seen → current, then name.

- [ ] **Step 1: Failing tests:** `compareVersions('2.10.0','2.9.0') > 0`, `('2.1','2.1.0') === 0`; `/seen` with bad version → 400, without CSRF → 403, valid → 204 and row stored for *that* account only; `/notified` stores once; `/versions` as researcher → 403, as admin lists both accounts with correct statuses given `extensionVersion: '2.1.0'`; `/api/account/extension` returns `latest_version`; anonymous `GET /api/account/extension/download` → 401.
- [ ] **Step 2: Run** `npx tsx --import ./tests/env.ts --test tests/extension-versions.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; `npm run check`.
- [ ] **Step 5: Commit** `feat(server): extension latest version, member versions and signed-in download`

### Task 6: Server — block capture saves from outdated extensions; signal URL pre-check

**Files:**
- Modify: `server/app.ts:576-607` (signals), `server/app.ts:1455-1488` (leads), `server/lead-research.ts:747` (contacts)
- Create: `assertCurrentExtension(req: Request, latest: string | null): void` in `server/extension-usage.ts`
- Add: `GET /api/projects/:projectId/signals/check?url=` → `{ signal_id: number | null, status: string | null }` (project-scoped, same URL normalisation as the signals unique key)
- Test: `tests/extension-versions.test.ts`

**Interfaces:**
- `assertCurrentExtension`: when `req.get('X-Innovista-Capture') === 'chrome'` and `latest` is non-null, read `X-Innovista-Extension-Version`; missing, malformed, or `compareVersions(v, latest) < 0` → `HttpError(409, 'Update the Innovista extension to save this capture.')`. Called **before** any write or usage record in all three routes.

- [ ] **Step 1: Failing tests** (with `extensionVersion: '2.1.0'`): capture signal save with version `2.0.0` → 409 exact message and no signal row; with no version header → 409; with `2.1.0` → 201; with `2.2.0` → 201; plain save (no capture header) → 201; same for leads and contacts; with `extensionVersion: null` an old version saves (201). Signal check: unknown URL → `{signal_id:null}`, saved URL → its id; another project's signal not visible.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; `npm run check`.
- [ ] **Step 5: Commit** `feat(server): refuse capture saves from outdated extensions; signal URL check`

### Task 7: App — bridge and capture-screen update panel

**Files:**
- Modify: `src/extensionBridge.ts`, `src/ExtensionCapture.tsx`, the login screen copy (capture arrival line)
- Create: `src/ExtensionUpdatePanel.tsx` (+ styles in `src/ExtensionSettings.css`)
- Test: `tests/extension-capture.test.ts` (bridge + pure helpers)

**Interfaces:**
- `pingExtension(): Promise<{ installed: boolean; version: string | null }>` (version `null` when absent/invalid). Update existing callers (`ExtensionSettings.tsx`).
- `reloadExtension(): Promise<boolean>` → sends `innovista-reload` (1500 ms timeout).
- `waitForVersion(expected: string, tries = 6, gapMs = 800, ping = pingExtension): Promise<string | null>` → pings until `compareVersions(version, expected) >= 0` or tries run out; returns the last version seen.
- `extensionUpdateState(ping: {installed:boolean; version:string|null}, latest: string|null): 'current' | 'outdated' | 'unknown' | 'unversioned'` — `latest` null → `current`; not installed / no reply → `unknown`; version null → `unversioned`; older → `outdated`.
- `ExtensionUpdatePanel` props `{ latest: string; installedVersion: string | null; mode: 'outdated' | 'unversioned' | 'unknown'; onUpdated: () => void }`.

Panel copy (exact):
- Title "Update the Innovista extension to save this capture"; sub "You have {installed ?? 'an older version'} · latest is {latest}".
- 1. button **Download and update** (`/api/account/extension/download`).
- 2. "Unzip it over your current extension folder (replace all files)."
- 3. outdated: button **I've unzipped it — reload extension** → `reloadExtension()` then `waitForVersion(latest)`. unversioned/unknown: "Open chrome://extensions and click the reload arrow on Send to Innovista." + button **Check again** → `waitForVersion(latest)`.
- Failure line: "Still on {v} — check you unzipped over the same folder." / unknown: "Couldn't check your extension. Make sure it is turned on, then Check again."
- Footnote: "Keep this tab open — your capture is waiting here."
- Capture screen: after the claim, ping; post `/seen` when a version is known; when state ≠ `current`, render the panel **instead of** the Save buttons; on `onUpdated`, hide the panel and keep all form state. Every capture save sends `X-Innovista-Extension-Version: <version>`. Signal mode runs the URL check (debounced like the lead check) and shows the existing duplicate notice. Contact-mode lead create stays **without** the capture header.
- Login screen, when `location.hash === captureHash`: "Sign in to review the page you sent from Chrome."

- [ ] **Step 1: Failing tests:** `extensionUpdateState` table (null latest → current; `{installed:false}` → unknown; version null → unversioned; `2.0.9` vs `2.1.0` → outdated; equal/newer → current); `waitForVersion` with a stub ping sequence `[2.0.0, 2.0.0, 2.1.0]` resolves `2.1.0`; all `2.0.0` resolves `2.0.0` after 6 tries (`gapMs: 0`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; `npm run check`; view the panel in the dev preview (`src/dev/extensionFixtures.ts`) for outdated, unversioned and unknown.
- [ ] **Step 5: Commit** `feat(app): update panel blocks outdated captures with download and reload`

### Task 8: App — update banner, Settings and admin versions table

**Files:**
- Modify: `src/App.tsx` (banner mount near the shell header), `src/ExtensionSettings.tsx`, `src/ExtensionSettings.css`
- Create: `src/ExtensionUpdateBanner.tsx`
- Test: `tests/extension-capture.test.ts` (pure helper)

**Interfaces:**
- Consumes: `pingExtension`, `extensionUpdateState`, `ExtensionUpdatePanel` (Task 7); `/api/account/extension`, `/seen`, `/notified`, `/api/admin/extension/versions` (Task 5).
- `shouldShowUpdateBanner(state, latest: string | null, dismissedFor: string | null): boolean` — true only for `outdated`/`unversioned` and `dismissedFor !== latest`. Dismissal key `localStorage['innovista_ext_dismissed']` (try/catch).
- Banner copy: "Chrome extension update available ({latest})" + button **Download and update** (opens a modal containing `ExtensionUpdatePanel`) + dismiss ×. Showing it posts `/notified` once per latest.
- Ping once per session, 2 s after load; never blocks rendering.
- Settings → Chrome extension: "Installed {v ?? 'not detected'} · Latest {latest}"; Download always visible when available; steps shown when outdated/unversioned. Admin: new "Extension versions" table (Member, Role, Installed with ✓ / ⚠ outdated / not seen, Latest, Notified, Last seen) above the existing usage table.

- [ ] **Step 1: Failing tests:** `shouldShowUpdateBanner` truth table (current → false; outdated + dismissed same latest → false; outdated + dismissed older → true; unknown → false).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; `npm run check`; preview Settings as admin and researcher.
- [ ] **Step 5: Commit** `feat(app): extension update banner, settings versions and admin table`

### Task 9: Rules, docs, lock, end-to-end check

**Files:**
- Modify: `AGENTS.md` (Chrome capture invariant, add: "The installed extension version is self-reported metadata; it may block saving a capture from an outdated build and never grants or verifies access."), `extension/README.md` (versioning, update steps, `npm run extension:lock`), `docs/chrome-web-store.md` (signals, leads and contacts; reload message), `README.md` if it lists extension steps
- Modify: `extension/version-lock.json` (final `npm run extension:lock`)

- [ ] **Step 1:** Update docs as above.
- [ ] **Step 2:** `npm run extension:lock` → lock matches the built 2.1.0; `npm run check` → all green.
- [ ] **Step 3: Manual end-to-end** (local `npm run dev`, extension built with `INNOVISTA_ORIGIN=http://127.0.0.1:3000`, latest version 2.1.0 via `dist/extension-build.json`):
  - Load a 2.0.0 build (old ZIP) → capture → panel "unversioned" → unzip 2.1.0 over → reload by hand → **Check again** → Save works.
  - Bump to 2.1.1 locally (not committed) → panel "outdated" → **I've unzipped it — reload extension** → Save works, capture kept.
- [ ] **Step 4: Commit** `docs: extension versioning, update flow and capture rule`

### Task 10 (nice to have, only after 1–9 pass): right-click "Send to Innovista"

**Files:** `extension/manifest.json` (`contextMenus` permission), `extension/chrome.ts`, `extension/background.ts`, `tests/extension-build.test.ts:35`, `docs/chrome-web-store.md`; bump version to `2.2.0` + lock.

**Interfaces:** context menu ids `innovista-send-page` ("Send page to Innovista", contexts `page`) and `innovista-send-selection` ("Send selection to Innovista", contexts `selection`). On click: `scripting.executeScript` on `tab.id` (activeTab granted by the click) → same staging as the popup, `mode = captureModeForUrl(url)`, selection text when present.

- [ ] **Step 1: Failing build test:** permissions exactly `["activeTab","contextMenus","scripting","storage"]`; VM harness: `contextMenus.onClicked` with a fake tab stages a capture and opens the app tab; nothing is read without a click.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS; `npm run extension:lock`; `npm run check`.
- [ ] **Step 5: Commit** `feat(extension): right-click send page or selection`
