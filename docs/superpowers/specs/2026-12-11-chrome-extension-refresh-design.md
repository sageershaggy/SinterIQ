# Chrome extension refresh: themed popup, versioning and in-app updates

Date: 2026-12-11 · Status: draft for approval

## Why

The team installs "Send to Innovista" as an unpacked extension from a ZIP the app serves. Today nobody can
tell which build anyone runs: the build stamps the app's version (2.0.0 since September) on every
extension, the app's "is it installed?" ping returns no version, and once installed the Settings page hides
the download link. When the extension changes, the team has no prompt and no in-app way to update. The
popup is also unstyled and still talks about "job postings".

The owner wants: the popup to look like Innovista; every member told when a new extension exists and
able to download it from the app; outdated extensions blocked from saving until updated; the
administrator able to see who runs which version and who was told.

## Goals

1. Popup redesigned in the app's theme (chosen mockup **B**: solid teal header, explained Lead / Signal /
   Contact tiles).
2. The extension has its own version, bumped only when the extension changes, and the app knows the
   latest version.
3. The app learns each member's installed version, notifies outdated members, and offers
   **Download and update** in the app, with a one-click reload of the extension after unzipping.
4. Saving a capture from an outdated extension is **blocked** until the member updates.
5. Administrators see, per member: installed version, latest, when they were notified, last seen.
6. Small fixes and improvements listed under "Also in this round".
7. Nice to have, last: right-click "Send to Innovista".

## Non-goals

- Chrome Web Store publishing or automatic updates (the team keeps the ZIP).
- Any list of recent captures or workspace data inside the extension, and any side panel.
- Reading pages in the background or detecting page type from page content.

## Anti-goals (a failure even if it works)

- The extension holding a session, cookie, token or any credential.
- The extension reading a page before the toolbar action (or right-click action).
- Members blocked although nothing in the extension changed (an app-only release must never block).
- A member losing the capture they were about to save because of the update flow.

## Constraints (AGENTS.md, binding)

- Capture reads the active page only after the toolbar action; staged in `chrome.storage.session`;
  only the top-level tab the extension opened at the configured origin claims it, once; the signed-in
  app saves it through the CSRF-protected project APIs after review.
- Extension usage is administrator-only metadata. This design adds one stated exception: the
  installed version may block **saving a capture** (never sign-in, never access to anything else).
  AGENTS.md gets a line saying so. The version is self-reported and could be faked; it is a currency
  control, not a security control.
- Every state-changing route keeps CSRF and same-origin checks; Zod validates input.
- Manifest permissions are locked by `tests/extension-build.test.ts`; any change updates that test and
  `docs/chrome-web-store.md`.

## Approaches considered (versioning)

- **A · Hand-set version, enforced by a test — chosen.** The version lives in `extension/manifest.json`.
  A checked-in fingerprint of the extension's source files makes a test fail when the files change but
  the version does not. Only real extension changes produce a new version, so app-only releases never
  block anyone. Cost: bump one number when changing the extension.
- B · Version stamped at every build: no bumping, but every deploy would look like a new extension and
  block the whole team. Rejected (works against the block).
- C · Fingerprint as the version: exact, but unreadable to people and not a valid Chrome version string.
  Rejected.

## Design

### 1. Versioning (build)

- `extension/manifest.json` `version` is the extension's own semver (start at **2.1.0**, above every
  2.0.0 build already installed). `scripts/build-extension.ts` stops overwriting it with `package.json`.
- `extension/version-lock.json` `{ "version": "2.1.0", "fingerprint": "<sha256>" }`. The fingerprint is
  taken over the **built extension** (bundled `popup.js`, `background.js`, `popup.html`, `popup.css`,
  icons, and `manifest.json` with `version`/`version_name` removed), so it follows everything the
  entry points import (including shared helpers such as `sourceFromUrl`) and ignores what the extension
  does not ship (README, `key.pub.txt`, app-only types in shared files). The build is deterministic
  (fixed origin for the lock: the production origin). A test rebuilds and recomputes it: if it differs
  and the manifest version equals the locked version, it fails with "Extension files changed: bump
  extension/manifest.json version and run `npm run extension:lock`". The lock script rewrites the file.
  *(Builder's call, settled in review.)*
- The build writes `dist/extension-build.json` `{ version }` beside `dist-extension.zip` (Dockerfile
  moves it with the ZIP) and sets `version_name` so `chrome://extensions` shows it.

### 2. Server

- `GET /api/account/extension` (existing, signed-in) gains `latest_version` (from
  `dist/extension-build.json`, read at startup; `null` in dev).
- New table `extension_clients (account_id PK → accounts ON DELETE CASCADE, version TEXT NOT NULL,
  last_seen_at TEXT NOT NULL, notified_version TEXT, notified_at TEXT)`.
- `POST /api/account/extension/seen { version }` (CSRF, Zod `^\d+(\.\d+){0,3}$`): upserts version and
  last_seen_at (write at most every 10 minutes per account unless the version changed).
- `POST /api/account/extension/notified { version }`: records the first time a member was shown the
  update notice for that latest version.
- `/dist-extension.zip` moves behind the session (served by a signed-in route, not `express.static`).
- Saving a capture: the signal / lead / contact routes already receive `X-Innovista-Capture: chrome`.
  They also receive `X-Innovista-Extension-Version`. When the capture header is present and the version
  header is **missing or older** than `latest_version`, the server answers **409 "Update the Innovista
  extension to save this capture"** (missing = an extension too old to report a version, i.e. 2.0.0). The app enforces the same
  check in the UI first; the server check makes it hold for any client of the capture screen.
  Saves without the capture header (normal app forms) are unaffected.
- Admin view: a **separate "Extension versions" table**, one row per active account (administrators
  included), not filtered by the usage table's period/project filters: installed version, latest,
  notified at, last seen. The existing per-member-per-project usage table is unchanged.
  *(My call, settled in review.)*

### 3. Extension

- Ping reply: `{ installed: true, version }` (`chrome.runtime.getManifest().version`).
- New external message `innovista-reload`: accepted only from a top-frame page at the configured origin
  (same checks as the ping); replies `{ ok: true }` then calls `chrome.runtime.reload()`. No new
  permission. Reloading picks up files unzipped over the same folder. It clears unclaimed staged
  captures; a capture already claimed by the open app tab is unaffected.
- Popup (mockup B): teal header with white Innovista mark, wordmark and installed version; page card
  (host + tab title from the clicked tab only); "What is this page?" tiles Lead (a company) / Signal (a
  need or job post) / Contact (a person), preselected by the shared URL rules; primary "Send to
  Innovista →"; footer "Open Innovista · Alt+Shift+I". States: unsupported page (disabled, "Innovista
  can't read this page…"), sending (spinner, controls disabled), handed off ("Opened in Innovista", popup
  closes ~600 ms), error ("Couldn't open Innovista" + Try again). Button stays disabled after success.
- The chosen tile travels as an optional `mode` in the staged payload (`shared/extension-capture.ts`
  validates it); the app preselects it and the member can still change it.
- URL → mode rules move from `src/ExtensionCapture.tsx` to `shared/extension-capture.ts` so popup and app
  agree.
- Toolbar icon: PNG 16/32/48/128 rendered from `public/branding/innovista.svg`, added to the manifest and
  the build's asset list. Popup styles live in `extension/popup.css` using the app's tokens (brand
  `#0f766e`, hover `#115e59`, soft `#f0fdfa`, ink `#0f172a`, muted `#64748b`, line `#e2e8f0`, font
  `Inter, 'Segoe UI', Arial, sans-serif`, radius 8/12px). Icons are inline SVG (no emoji).
- Keyboard shortcut: `commands._execute_action` with suggested key Alt+Shift+I (not a permission).
- If text is selected on the page, the capture sends the selection (bounded) instead of the whole body.

### 4. App (member experience)

- On sign-in (once per session, lazily after load) the app pings the extension; if installed it posts
  `/seen`. If installed and older than latest: a banner "Chrome extension update available (2.1.0)"
  with **Download and update**; showing it posts `/notified`. Dismissible once per latest version, but
  the capture screen still blocks.
- **Capture screen** when outdated: the Save buttons are replaced by the update panel:
  1. **Download and update** (downloads the ZIP)
  2. "Unzip it over your current extension folder (replace all files)"
  3. **I've unzipped it — reload extension** → sends `innovista-reload`, waits, pings again; if the
     version now matches, the panel disappears and Save returns with the capture intact. If not:
     "Still on 2.0.0 — check you unzipped over the same folder."
  Footnote: "Keep this tab open — your capture is waiting here."
- **Settings → Chrome extension**: always shows installed version and latest; Download is always
  available (today it is hidden once installed); the update steps when outdated.
- If the ping finds no extension, nothing is blocked outside the capture screen (which only opens from
  the extension anyway).
- **No version reported** (the 2.0.0 extension the team has today answers the ping without a version
  and has no reload handler) counts as outdated: saving is blocked, as decided. For this case step 3
  becomes manual: "Open `chrome://extensions` and click the reload arrow on Send to Innovista, then click
  **Check again**." From 2.1.0 onward the one-click reload works. So on the day this ships, every member
  updates once, by hand.
- **Ping gets no answer on the capture screen** (service worker restarting, extension disabled): Save
  stays blocked; the panel shows "Couldn't check your extension" with **Check again** (retries the ping
  for a few seconds). The capture stays in the tab meanwhile.

### 5. Administrator view

Settings → Chrome extension usage table gains columns: Installed (✓ current / ⚠ outdated / not seen),
Latest, Notified, Last seen — one row per member.

### 6. Also in this round

- Popup copy: replace "job posting" wording.
- Signal mode: duplicate check by URL before Save (lead and contact modes already have one).
- LinkedIn company pages (`linkedin.com/company/…`) default to Lead with the name from the title and the
  website left **blank** (never the linkedin.com origin; fixes the current prefill).
- Contact mode keeps one usage event per capture: the contacts route already records the save, so the
  lead it creates is **not** sent with the capture header (no double count). *(Settled in review: the
  research's "missing count" item is dropped.)*
- Login screen, when arriving from a capture: "Sign in to review the page you sent from Chrome."

### 7. Nice to have (last)

Right-click "Send to Innovista" for the page or a selection (`contextMenus` permission; a menu click
grants activeTab, so the page is still read only on the user's action). Requires updating the
permission test and `docs/chrome-web-store.md`. Built only after 1–6 pass.

## Testing

- Build test: manifest version is the extension's own; icons present; permissions unchanged (until §7);
  version-lock test fails when sources change without a bump.
- Server tests: `/seen` and `/notified` validation, CSRF, per-account scoping; capture save with an older
  version header → 409, current → 201, no header → unaffected; admin view lists versions; ZIP requires a
  session.
- App: outdated → update panel, reload → Save returns with capture intact (unit tests on the bridge and
  component logic).
- Manual: load unpacked 2.0.0 → capture blocked → download, unzip over, reload by hand → Check again →
  save. Then a 2.1.0 → 2.1.1 update using the one-click reload.

## Left to the builder

File layout inside `extension/`, exact banner placement in the shell, the throttle detail for `/seen`,
and how the reload round-trip waits (poll the ping a few times for up to ~5 s).
