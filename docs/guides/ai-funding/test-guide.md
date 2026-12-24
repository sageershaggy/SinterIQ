# Per-project AI funding sandbox test guide

## Sandbox acceptance tests for "AI for this project", client keys, and `agy`

21 December 2026 · [Open IMT](https://imt.sb.zengineeringapp.com) · [Team guide](user-guide.md)

Use this guide to test per-project AI funding on the sandbox (`https://imt.sb.zengineeringapp.com`). Read the [team guide](user-guide.md) first for exact labels, messages, and role rules.

> **Safety rule:** Use only fictional companies and `.example` domains (such as **Alder Depot** `alderdepot.example` and **Pinecrest Precision** `pinecrest.example`), disposable test projects, disconnected mailboxes, and test placeholder keys (`<client-api-key>`, `<client-tavily-key>`, `<client-places-key>`). Never put real customer data, live keys, or passwords into test records, screenshots, or bug reports.

---

## Sandbox setup

1. Open three separate browser profiles on [https://imt.sb.zengineeringapp.com](https://imt.sb.zengineeringapp.com):
   - **Manager** (`sb-manager`)
   - **BDA** (`sb-bda`)
   - **Sales** (`sb-sales`)
2. Confirm `/api/health` is up and the sandbox runs in **`IMT_FUNDING_MODE=strict`** with workspace AI, Tavily, Google Places, and OpenRouter keys saved (this proves client projects never leak onto workspace keys).
3. Prepare four disposable test projects (keep all mailboxes disconnected):
   - **In-house Test Project** — its **Project AI ID** is listed in `IMT_INHOUSE_PROJECTS` (not in `IMT_AGY_PROJECTS`). Assign **BDA** and **Sales**.
   - **In-house agy Test Project** — its **Project AI ID** is listed in both `IMT_INHOUSE_PROJECTS` and `IMT_AGY_PROJECTS` (used when the `imt-agy` bridge is connected on sandbox). Assign **BDA** and **Sales**.
   - **Client Test Project** — **not** listed in `IMT_INHOUSE_PROJECTS`. Assign **BDA** and **Sales**.
   - **Unassigned Test Project** — Manager only (**BDA** and **Sales** not assigned).

---

## Sandbox test cases

Record `Pass`, `Fail`, or `Blocked` with a dated note in the **Result** and **Notes** columns.

### 1. Project AI ID, Copy ID, and sources per project type

| ID | Role | Sandbox steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| S1.1 | Manager | Open **In-house Test Project**, click **Project settings**, and scroll to **AI for this project**. Expand **How this page works**, then click **Copy ID** beside **Project AI ID**. | **How this page works** starts collapsed (`Choose this project’s AI source, saved keys, and Assistant access.`). **Project AI ID** shows a 32-character hex code. **Copy ID** changes to **Copied**, shows toast `Project AI ID copied.`, and copies the exact ID to the clipboard. | | |
| S1.2 | Manager | Check **AI source** options on **In-house Test Project** (not in `IMT_AGY_PROJECTS`). | Shows **Workspace AI key** (selected by default) and **This project’s own AI key**. **agy (owner subscription)** is hidden. **Search keys for this project**, **Assistant for this project**, and **agy quota reserve** are all hidden. | | |
| S1.3 | Manager | Open **Client Test Project → Project settings → AI for this project**. Check **AI source** options and try saving `workspace_key` or `agy` via API (`PUT /api/projects/<clientId>/ai`). | UI shows only **This project’s own AI key** (selected by default, no key saved). **Workspace AI key** and **agy (owner subscription)** are hidden. API refuses `workspace_key` (`403`: `Workspace AI key is not allowed for this project. Use this project’s own AI key.`) and `agy` (`403`: `agy is not allowed for this project.`). | | |
| S1.4 | Manager | Open **In-house agy Test Project → Project settings → AI for this project** (when `imt-agy` bridge is connected). | **AI source** shows all three options: **Workspace AI key**, **This project’s own AI key**, and **agy (owner subscription)**. **agy quota reserve** appears below. | | |
| S1.5 | Operator | Delete a disposable in-house project, then create a new project that reuses its numeric ID (or check via automated test `tests/funding.test.ts`). | New project gets a new **Project AI ID**, starts as a client project, and cannot use **Workspace AI key** or **agy (owner subscription)**. | | |

### 2. Project header badge

| ID | Role | Sandbox steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| S2.1 | Manager, BDA & Sales | Open **In-house Test Project** (workspace key saved) in all three browser profiles. Check both the top bar and the **Overview** header. | Both locations show badge **AI: Workspace key**. Hover text says `Uses the workspace AI key configured in Settings.` No key preview appears anywhere. | | |
| S2.2 | Manager, BDA & Sales | Open **Client Test Project** (no keys saved yet) in all three browser profiles. | Both locations show badge **AI off · Key needed**. Hover text says `Add this project's AI key in Project settings.` | | |
| S2.3 | Manager, BDA & Sales | Save a valid client AI key on **Client Test Project**, reload all three profiles, and check both badge locations. | Both locations show badge **AI: Project key**. Hover text names the provider (`Uses this project’s own <Provider> key.`). No key preview appears to BDA or Sales. | | |
| S2.4 | Manager, BDA & Sales | Switch **In-house agy Test Project** to **agy (owner subscription)**, save, and check all three profiles. | Both locations show badge **AI: agy** (`All daily AI work for this project runs on agy.`). | | |
| S2.5 | Operator & Manager | Set `IMT_AI_SUSPENDED=1` temporarily on a test run, reload a project, then clear it. | Header badge shows **AI paused** (`AI is paused on this server.`). **AI for this project** shows alert `AI is currently paused on this server. No AI calls will run until the pause is lifted.` **Test connection** is disabled. | | |

### 3. Client keys (AI, Tavily, Google Places), key binding, and address checks

| ID | Role | Sandbox steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| S3.1 | Manager & BDA | On **Client Test Project** with no saved keys, add fictional companies **Alder Depot** (`alderdepot.example`) and **Pinecrest Precision** (`pinecrest.example`). As **BDA**, try running a qualification check, DNA check, Tavily web discovery, and Google Places local discovery. | Zero outbound calls use Innovista's workspace keys. AI actions refuse with `Add this project's AI key in Project settings.` Web discovery refuses with `Add this project's Tavily key in Project settings.` Local discovery refuses with `Add this project's Google Places key in Project settings.` | | |
| S3.2 | Manager | In **Client Test Project → Project settings → AI for this project**, pick an OpenAI-compatible **Provider**, enter **Model**, paste `<client-api-key>` with leading/trailing spaces into **Project API key**, paste `<client-tavily-key>` into **Tavily API key**, paste `<client-places-key>` into **Google Places API key**, and click **Save AI settings**. Reload the page and reopen **Project settings**. | Save succeeds. Spaces are stripped. After reload, fields show masked previews only (`••••XXXX`), never full keys. **Test connection** (**Uses AI**) becomes enabled. | | |
| S3.3 | Manager | Note the workspace connection status in **Settings → AI provider**. Return to **Client Test Project → Project settings → AI for this project** and click **Test connection** (labelled **Uses AI**). Re-check **Settings → AI provider**. | Shows `Connected to <Provider> · <model> · <latency> ms` (or `Not connected: <message>` for a bad test key). Workspace AI status in **Settings → AI provider** is unchanged. | | |
| S3.4 | Manager | Change only **Model** (leave **Project API key** blank) and click **Save AI settings**. Next, change **Provider** (or **API base URL** on **Other OpenAI-compatible endpoint**) while leaving **Project API key** blank. | Changing only **Model** succeeds and keeps the saved key. Changing **Provider** or **API base URL** with a blank key shows warning `Paste the API key again when changing the provider, preset, or endpoint, or clear the saved key.` and disables **Save AI settings** (API returns `400`). | | |
| S3.5 | Manager | **Key inside an address (must refuse):** Pick **Other OpenAI-compatible endpoint**. In **API base URL**, enter a URL that contains the project's saved key or a saved workspace key (for example `https://api.example.com/<saved-key>/v1`), enter a model, and click **Save AI settings**. Also try a URL with `?token=test` or `http://`. | Putting a saved key inside **API base URL** is refused (`400`) with `That address contains a saved key. Use the provider's plain address.` Non-HTTPS or query parameters are refused (`400`) with `Use a public HTTPS base URL without query parameters.` | | |
| S3.6 | Manager | Enter a key shorter than 16 characters (for example `short-key`) in **Project API key**, **Tavily API key**, or **Google Places API key**, and click **Save AI settings**. | Refused (`400`) with `That key looks too short. Paste the full key.` | | |
| S3.7 | Manager | Tick **Clear the saved project AI key on save**, **Clear the saved Tavily key on save**, and **Clear the saved Google Places key on save**, then click **Save AI settings**. | All three keys are removed immediately. Header badge returns to **AI off · Key needed** and **Test connection** is disabled (`Save a project AI key to test the connection.`). | | |

### 4. Stale tab save refusal

| ID | Role | Sandbox steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| S4.1 | Manager | Open **Client Test Project → Project settings → AI for this project** in **Tab 1** and **Tab 2** at the same time. In **Tab 1**, change **Model** (or **Monthly Assistant token budget**) and click **Save AI settings**. Do not reload **Tab 2**. In **Tab 2**, make any edit and click **Save AI settings**. | **Tab 2** save is refused (`409`) with alert `This record changed in another session. Refresh before saving.` and shows a **Refresh** button beside the alert. Clicking **Refresh** loads Tab 1's latest settings and revision; saving after refresh succeeds. | | |
| S4.2 | Tester | Call `PUT /api/projects/<clientId>/ai` with a wrong `ai_uid` (simulating a deleted and replaced project). | Refused (`409`) with `This project changed or was replaced. Refresh before saving.` | | |

### 5. Client Assistant switch (off by default, tested key required)

| ID | Role | Sandbox steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| S5.1 | Manager & Sales | On **Client Test Project** with a newly saved OpenAI-compatible key whose hash is **not** in `IMT_ASSISTANT_TESTED`, inspect **Assistant for this project** as Manager, and open **Ask IMT** as Sales. | Badge shows **Locked**. Status says `This model has not passed the Assistant test yet.` **Enable Assistant chat for this project** is **Off** and disabled. **Monthly Assistant token budget** defaults to `5,000,000`. Sales sees `The assistant is not switched on yet. This model has not passed the Assistant test yet.` in **Ask IMT**, while **Start my day** still works. | | |
| S5.2 | Manager | Switch **Client Test Project** to **Google Gemini** with a key and save. Inspect **Assistant for this project**. | Status says `Assistant needs an OpenAI-compatible provider.` Switch stays **Off** and disabled. | | |
| S5.3 | Manager | Switch back to an OpenAI-compatible provider whose hash is in `IMT_ASSISTANT_TESTED` (after owner runs `scripts/assistant-eval.ts --project <Project AI ID>` and restarts). Save, then verify the switch unlocks. Turn on **Enable Assistant chat for this project**, confirm **Monthly Assistant token budget**, and click **Save AI settings**. | Before toggling on, badge is **Off** and status says `Assistant is ready. Turn it on for this project.` After turning on and saving, badge is **On**, status says `Assistant is on for this project.`, and **Ask IMT** works for Manager, BDA, and Sales using only the client's key and token budget. | | |
| S5.4 | Manager | While client Assistant is **On**, edit **Model** to an untested model (or tick **Clear the saved project AI key on save**) and click **Save AI settings**. | IMT saves the change, turns Assistant off automatically, and shows a plain notice (`Assistant chat was turned off because this connection has not passed the Assistant test yet.` or `Assistant chat was turned off because this project no longer has a saved AI key.`). | | |

### 6. `agy` reserve fields, status panel, and project banner

| ID | Role | Sandbox steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| S6.1 | Manager & Tester | Inspect **Project settings → AI for this project** and `GET /api/projects/<id>/ai` JSON on **Client Test Project** and **In-house Test Project** (neither is in `IMT_AGY_PROJECTS`). Also send `agy_reserve_weekly: 0.25` in `PUT .../ai`. | **agy quota reserve** fields are absent from both UI and JSON. Sending reserve values on a non-`agy` project returns `403` (`agy reserve settings are only available for projects granted agy.`). | | |
| S6.2 | Manager | Open **In-house agy Test Project → Project settings → AI for this project**. Check defaults, try saving `4` and `91`, then save valid values (such as `25` and `20`). | **Weekly reserve (%)** defaults to `20` and **5-hour reserve (%)** defaults to `15`. Values outside `5%`–`90%` are refused with `agy reserve must be between 5% and 90%.` Valid values (`25%` and `20%`) save and persist across reload. | | |
| S6.3 | Manager | Open **Settings → AI provider** while `imt-agy` bridge is connected. Inspect the **agy quota** panel. | Shows **agy quota** heading, status badge (**Available**, **Reserve reached**, **Quota exhausted**, **Signed out**, **Service unavailable**, or **Usage unknown**), table with **Window** (**Weekly**, **5 hours**), **Remaining** (`%`), **Resets** (local time), and `Last checked <time> · Times shown in your time zone.` When unconfigured, the panel is hidden. | | |
| S6.4 | Manager, BDA & Sales | Open **In-house agy Test Project** (source set to **agy (owner subscription)**) across all three profiles while testing quota states (or simulated bridge health/quota states in `tests/agy-quota-view.test.ts` and `tests/agy-transport.test.ts`). | No banner when healthy and above reserve. Banner appears on active `agy` project pages for all three roles with exact messages: low (`agy quota is low. AI work will pause when this project reaches its reserve.`), reserved (`agy is paused until <time> to keep quota for other tools.`), exhausted (`The agy limit is reached until <time>.`), signed out (`agy is signed out. The owner needs to sign in again on the server.`), unknown (`agy usage could not be checked. IMT will check again shortly.`), or unreachable (`The agy service is not reachable.`). | | |
| S6.5 | BDA & Sales | Call `GET /api/agy/quota` while assigned to **In-house agy Test Project**, then unassign BDA/Sales from every `agy` project and call `GET /api/agy/quota` again. | Returns quota data when assigned to at least one active `agy` project; returns `403` (`Access denied.`) when assigned to none. | | |

### 7. Refusal messages and mid-job stop handling

| ID | Role | Sandbox steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| S7.1 | Manager & BDA | Start a qualification job on **Alder Depot** and **Pinecrest Precision** in **Client Test Project**. While `RUNNING`, open **Project settings → AI for this project** and change **Model** (or clear the key) and click **Save AI settings**. | Job moves to `STOPPED` with `This project's AI settings changed. Confirm the job again.` Completed leads remain saved. Refreshing or restarting does not auto-resume the job; reconfirming the estimate is required. | | |
| S7.2 | Manager | Generate a qualification estimate on **Client Test Project**, change the project's **Model** in another tab, then confirm the earlier estimate. | Refused (`409`) with `This project's AI settings changed. Confirm the job again.` | | |
| S7.3 | Tester | Exercise `agy` and AI refusals (`tests/ai-unavailable.test.ts`, `tests/agy-transport.test.ts`, `tests/job-cancel.test.ts`): `signed_out`, `quota_exhausted`, `quota_reserved`, `quota_unknown`, `busy`, `unreachable`, `timeout`, `agy_failed`, `cancelled`, and `input_too_large` (oversized training > 1 MB). | Every refusal returns its exact HTTP status (`409`, `413`, `429`, `503`, `504`) and plain-English message. No video script, discovery screen, DNA discovery, or Assistant response saves a broken fallback. DNA refresh releases reserved tokens and marks the run `SKIPPED`. Import screening leaves unfinished rows for **Continue**. | | |

### 8. Cost report payer split and workspace cap isolation

| ID | Role | Sandbox steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| S8.1 | Manager & BDA | Run one AI check on **In-house Test Project** (workspace key), one on **Client Test Project** (client key), and one on **In-house agy Test Project** (`agy`). Open **Settings → AI cost** and **Settings → Request history**. | In **Settings → AI cost**, both the feature table and **By project** table show a **Payer** column splitting **Innovista**, **Client key**, and **agy subscription** onto separate rows. **agy subscription** shows `$0.00`. In **Settings → Request history**, entries show **Funding** (`workspace`, `project`, or `agy`), with `agy` cost at `$0.00`. | | |
| S8.2 | Manager | In **Settings → AI cost → Model prices**, verify no `agy/*` models appear in **Models seen**. Try adding a manual price row for `agy/gemini-4-neon-high` and clicking **Save prices**. | `agy/*` is absent from **Models seen**. Saving an `agy/*` price is refused (`400`) with `Model names starting with agy/ are reserved.` | | |
| S8.3 | Tester / Manager | Fill workspace monthly USD qualification limit, workspace search caps, or workspace DNA caps to 100%, then run qualification, discovery, and DNA refresh on keyed **Client Test Project** (`tests/ai-cost.test.ts`, `tests/qualification-limits.test.ts`, `tests/dna-refresh.test.ts`). | Client project runs normally using its own keys and never increments Innovista workspace limits, `qualification_charges`, screening allowance, or workspace search/DNA caps. | | |

### 9. Role, View as, archive, CSRF, and export checks

| ID | Role | Sandbox steps | Expected result | Result | Notes |
|---|---|---|---|---|---|
| S9.1 | BDA & Sales | Open **Client Test Project**. Check whether **Project settings** / **AI for this project** is shown. Call `GET /api/projects/<clientId>/ai`, `PUT /api/projects/<clientId>/ai`, and `POST /api/projects/<clientId>/ai/test`. | **AI for this project** is hidden in UI. `GET .../ai` returns only summary fields (zero key previews). `PUT .../ai` and `POST .../ai/test` return `403`. | | |
| S9.2 | Manager (**View as**) | Turn on **View as** (viewing BDA or Sales) and open **Client Test Project**. Try editing or calling `PUT .../ai` and `POST .../ai/test`. | **AI for this project** is hidden in **Project settings**. `GET .../ai` omits key previews. Write requests return `403`. | | |
| S9.3 | Manager | Archive **Client Test Project**, then try `PUT /api/projects/<clientId>/ai` and `POST /api/projects/<clientId>/ai/test`. Restore the project afterwards. | Both return `409` (`This project is archived. Restore it first.`). | | |
| S9.4 | BDA, Sales & Signed out | Call `GET /api/projects/<unassignedId>/ai` as BDA and Sales, and in a signed-out private window. Also send `PUT .../ai` as Manager without `X-Requested-With: Innovista`. | Unassigned project returns `404` (no details leaked). Signed-out returns `401`. Missing CSRF header returns `403`. | | |
| S9.5 | Manager | Export the workspace ZIP (or inspect `tests/workspace-export.test.ts`) and check **Settings → Audit history** after saving client keys. | `project_ai_settings` is completely omitted from exports. **Audit history** logs `project.ai_settings_updated` with source and changed field names only — never keys, models, or base URLs. | | |

---

## Reporting a bug

Include these items in every bug report:

1. **Build and time:** Commit hash from `https://imt.sb.zengineeringapp.com/api/health`, date, and time zone.
2. **Context:** Role (`Manager`, `BDA`, `Sales`, or `View as`), test project name, **Project AI ID**, selected **AI source**, and page URL.
3. **Test ID:** Case ID from the tables above (for example `S3.5` or `S4.1`).
4. **Details:** Exact steps, expected result, actual result after a reload, HTTP status code, and any safe trace reference from **Settings → Request history**.
5. **Screenshot:** Cropped screenshot showing the badge, banner, or message.

> **Never include** API keys, Tavily keys, Google Places keys, passwords, session cookies, server environment dumps, or real company data in a bug report.
