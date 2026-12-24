# Per-project AI funding team guide

## Using "AI for this project", client keys, and `agy`

21 December 2026 · [Open IMT](https://imt.sb.zengineeringapp.com) · [Sandbox test guide](test-guide.md)

Every project in Innovista Marketing Tool (IMT) has its own **AI source**. On Innovista's sandbox and production installs (**strict mode**), **in-house projects** can use Innovista's workspace keys or `agy`. **Client projects** use only their own API, search, and Assistant keys. Client projects never spend Innovista's AI or search budget.

> **Placeholders:** All examples use fictional companies (such as **Alder Depot**, `alderdepot.example`) and placeholder keys (`<client-api-key>`). Never paste real keys, passwords, or customer data into guides or notes.

---

## Project types and allowed AI sources

The server controls funding mode with `IMT_FUNDING_MODE`:

- **Workspace mode** (`IMT_FUNDING_MODE` unset or `workspace`): Used on standalone or legacy installs. Every project defaults to **Workspace AI key**.
- **Strict mode** (`IMT_FUNDING_MODE=strict`): Used on Innovista's sandbox and production installs.
  - **In-house projects** are listed by their **Project AI ID** in `IMT_INHOUSE_PROJECTS`. They default to **Workspace AI key**.
  - **In-house `agy` projects** are in-house projects also listed in `IMT_AGY_PROJECTS` when the `imt-agy` bridge is connected.
  - **Client projects** are all other projects, including every new project. They default to **This project’s own AI key** with **no key saved**, so AI starts off.

Only the server owner can mark a project as in-house or allow `agy`. There is no button in IMT to change a project's type. Disallowed sources are hidden from the screen.

| Project type (strict mode) | Allowed AI sources | Who pays |
|---|---|---|
| **In-house project** | **Workspace AI key**, **This project’s own AI key** | Innovista (`Workspace AI key`) or Client (`This project’s own AI key`) |
| **In-house `agy` project** | **Workspace AI key**, **This project’s own AI key**, **agy (owner subscription)** | Innovista, Client, or `agy subscription` (`$0.00`) |
| **Client project** | **This project’s own AI key** only | Client |

**No silent fallback:** IMT never switches payers on its own. A client project without a saved key never uses the workspace key. An `agy` project never falls back to a paid API key, runs its daily work on agy and any agy worker you added, and moves it to Codex or Claude only when a Manager put them on the fallback list on the **AI workers** page. That list starts empty. A bulk import uses only the workers a Manager attached to it.

### What works with each source (strict mode)

| Feature | Workspace AI key (in-house) | agy (in-house `agy`) | This project’s own AI key (client) |
|---|---|---|---|
| Single-answer AI (qualification, DNA, research, training, signals, discovery, drafts, replies, video scripts) | Workspace key | `agy` | Project's own key |
| **Assistant** (**Ask IMT** chat and Assistant actions) | Workspace key | Workspace key | **Off by default**; Manager turns it on after the saved key passes the Assistant test |
| Import screening | Workspace OpenRouter (Jev) | Batched screening via `agy` | Batched screening on the project's own key |
| Quick Decisions | Workspace OpenRouter (Jev) | Off | Off |
| Tavily & Google Places search | Workspace search keys | Workspace search keys | **Project's own search keys only**; off when blank |
| OpenRouter web search | Workspace key | Off (Tavily only) | Off |
| Counts toward Innovista caps | Yes | No (`$0.00`) | No |

---

## Project header badge

Every assigned role (**Manager**, **BDA**, **Sales**, and **View as**) sees a status badge in two places:

- The top bar (compact badge) while viewing a project.
- The **Overview** header next to the project date.

The badge never shows keys or key previews. Hover over it to read the detail text.

| Badge label | Meaning | Hover detail |
|---|---|---|
| **AI: Workspace key** | Ready on workspace AI | `Uses the workspace AI key configured in Settings.` |
| **AI: Workspace key needed** | Workspace key missing | `Configure an AI provider in Settings first.` |
| **AI: Project key** | Ready on project's own key | `Uses this project’s own <Provider> key.` |
| **AI: agy** | Ready on `agy` route | `All daily AI work for this project runs on agy.` |
| **AI off · Key needed** | Missing key, unreadable key, or revoked source | `Add this project's AI key in Project settings.` (or the specific server message) |
| **AI paused** | Server emergency pause (`IMT_AI_SUSPENDED=1`) | `AI is paused on this server.` |

[screenshot: Project top bar and Overview header showing the AI: Workspace key and AI off · Key needed badges]

---

## Project AI ID and Copy ID

Every project has a permanent 32-character hex **Project AI ID** (`ai_uid`).

- It cannot be edited.
- If a project is deleted, its **Project AI ID** is never reused. Creating a new project can never inherit in-house or `agy` access by accident.
- Managers find **Project AI ID** at the top of **Project settings → AI for this project**.
- Click **Copy ID** beside the code. The button briefly changes to **Copied** and shows `Project AI ID copied.`

The owner uses the **Project AI ID** for two tasks:

1. Adding in-house projects to `IMT_INHOUSE_PROJECTS` (and `IMT_AGY_PROJECTS`) on the server.
2. Running `scripts/assistant-eval.ts --project <Project AI ID>` to test a client project's model for Assistant chat.

---

## Manager guide

Only a **Manager** (outside **View as**) can open and edit **Project settings → AI for this project**. Click **Project settings** on any active project and scroll to **AI for this project**.

The section starts with a collapsed **How this page works** bar (`Choose this project’s AI source, saved keys, and Assistant access.`). Open it at any time for quick reminders.

### 1. Choose the AI source

Under **AI source**, select one of the options shown for your project:

- **Workspace AI key** — `Uses the workspace AI provider and models configured in Settings.`
- **This project’s own AI key** — `Uses an encrypted API key saved only for this project.`
- **agy (owner subscription)** — `Runs the daily AI work for this project on agy. Codex and Claude help only when you put them on the fallback list or attach them to a bulk import.`

If the server revokes a source the project used before, IMT shows an alert: `This project’s previous AI source is no longer allowed by the server. Choose an allowed source below and save.`

### 2. Add client AI and search keys

Client projects start with AI and external search off.

1. Confirm **AI source** is **This project’s own AI key**.
2. Choose **Provider**. Listed providers (`Google Gemini`, `OpenAI`, **Open models**, and **Other**) always use their fixed official endpoint. Choose **Other OpenAI-compatible endpoint** to show **API base URL**, which must be a public HTTPS address without query parameters.
3. Enter the **Model** ID.
4. Paste the key in **Project API key** (`<client-api-key>`). IMT strips spaces automatically.
5. Under **Search keys for this project** (shown on client projects only):
   - Paste **Tavily API key** (`<client-tavily-key>`) for web discovery, research search, and signal web search.
   - Paste **Google Places API key** (`<client-places-key>`) for local business discovery.
   - Leave either blank to keep that search off. Client projects never use Innovista's search keys.
6. Click **Save AI settings**.

IMT encrypts every key at rest and shows only a masked preview (such as `••••1234`) to Managers. Keys are never shown in full, never written to audit logs, and never included in workspace exports.

7. Click **Test connection** (labelled **Uses AI**).
   - You must save changes first before testing.
   - A passing check shows `Connected to <Provider> · <model> · <latency> ms`.
   - A failing check shows `Not connected: <message>`.
   - Testing a project key never changes the workspace AI status in **Settings → AI provider**.

[screenshot: Project settings → AI for this project on a client project showing Project AI ID, Copy ID, keys, Search keys for this project, Test connection (Uses AI), and Save AI settings]

**Changing or clearing keys:**

- Each saved key is locked to its **Provider** and endpoint.
- You can change **Model** while leaving **Project API key** blank if **Provider** and **API base URL** stay the same.
- If you change **Provider** or **API base URL**, you must paste the key again or tick **Clear the saved project AI key on save**.
- To remove any saved key, tick **Clear the saved project AI key on save**, **Clear the saved Tavily key on save**, or **Clear the saved Google Places key on save**, then click **Save AI settings**.
- Never put an API key inside **API base URL** or **Model**. IMT refuses it with `That address contains a saved key. Use the provider's plain address.` (or `Enter a valid model name.`).

### 3. Turn on Assistant for a client project

On client projects, **Assistant for this project** starts **Off** (or **Locked**) by default. Non-AI features like **Start my day** still work.

1. Save an OpenAI-compatible **Provider**, **Model**, and **Project API key** first.
2. Ask the owner to run `scripts/assistant-eval.ts --project <Project AI ID>` on the server, add the printed hash to `IMT_ASSISTANT_TESTED` (with `IMT_ASSISTANT_CHAT=1`), and restart.
3. Until the connection passes, the **Enable Assistant chat for this project** switch stays locked with one of these messages:
   - `Add and save this project's AI key first.`
   - `Assistant needs an OpenAI-compatible provider.`
   - `This model has not passed the Assistant test yet.`
   - `Assistant chat is locked on this server.`
   - `Save the updated connection first before changing Assistant chat.` (when you have unsaved edits)
4. Once tested, the status shows `Assistant is ready. Turn it on for this project.`
5. Turn on **Enable Assistant chat for this project**, check **Monthly Assistant token budget** (default `5,000,000` tokens; shows `Used this month: <used> / <limit> tokens.`), and click **Save AI settings**.
6. Client Assistant usage uses only the project's own key and counts only against that project's monthly token budget.

If you later clear the project key or switch to an untested model and save, IMT turns Assistant off automatically and shows a notice explaining why.

[screenshot: Assistant for this project section showing Locked ("This model has not passed the Assistant test yet.") and Ready states with Monthly Assistant token budget]

### 4. Set `agy` quota reserves (in-house `agy` projects only)

Projects listed in `IMT_AGY_PROJECTS` (with the `imt-agy` bridge connected) show an **agy quota reserve** section inside **AI for this project**:

- **Weekly reserve (%)** — default **`20%`**, range **`5%` to `90%`**.
- **5-hour reserve (%)** — default **`15%`**, range **`5%` to `90%`**.

When remaining account quota drops to or below either share, IMT pauses `agy` calls for that project so quota remains for other tools.

This section is completely hidden from both the screen and API on client projects and non-`agy` in-house projects.

[screenshot: agy quota reserve section with Weekly reserve (%) and 5-hour reserve (%) fields on an in-house agy project]

### 5. Monitor `agy` quota in Settings

When the `imt-agy` bridge is connected, Managers see an **agy quota** panel at the top of **Settings → AI provider**. If the bridge is not configured, the panel stays hidden.

- **Status badge:**
  - **Available** — healthy, signed in, quota above every project's reserve.
  - **Reserve reached** — one or more `agy` projects are paused to protect quota (shows `<n> of <m> project is / projects are paused to preserve quota.`).
  - **Quota exhausted** — remaining quota hit `0%`.
  - **Signed out** — shows `The owner needs to sign in again on the server.`
  - **Service unavailable** — bridge cannot be reached (`IMT will check agy again automatically.`).
  - **Usage unknown** — no fresh quota reading in the last 5 minutes (`IMT will check agy again automatically.`).
- **Quota table:** Shows **Window** (**Weekly** and **5 hours**), **Remaining** (`%`), and **Resets** in your local time zone, plus `Last checked <time> · Times shown in your time zone.`
- IMT refreshes quota every 2 minutes, or every 1 minute when either window is at or below 10%.

[screenshot: Settings → AI provider showing the agy quota panel with Available badge and Weekly / 5 hours table]

### 6. Check the cost report payer split

Open **Settings → AI cost** to review monthly AI spend. Both the top feature table (**Feature**, **Payer**, **Count**, **Tokens**, **Cost**) and the **By project** table (**Project**, **Payer**, **Count**, **Tokens**, **Cost**) split rows by **Payer**:

- **Innovista** — workspace key usage paid by Innovista. Counts toward Innovista's monthly USD qualification limit, screening allowance, workspace DNA caps, workspace Assistant budget, and workspace search caps.
- **Client key** — project key usage paid by the client. Priced from **Model prices** when known (otherwise `Not priced`). Never counts toward any Innovista workspace cap.
- **agy subscription** — `agy` usage on the owner's subscription. Always shown as `$0.00`. Models starting with `agy/` are hidden from **Models seen** and cannot be saved in **Model prices** (`Model names starting with agy/ are reserved.`).

In **Settings → Request history**, each usage and operation entry also shows its **Funding** (`workspace`, `project`, or `agy`), with `agy` cost shown as `$0.00`.

### 7. Changing settings while jobs run or in two tabs

- **Mid-job changes:** Qualification jobs, combined DNA + qualification runs, and signed estimates lock in the project's AI route. If you change the AI source, key, endpoint, or model while a job is running, IMT stops the job cleanly (`STOPPED`) with `This project's AI settings changed. Confirm the job again.` Completed research stays saved, and the job does not auto-resume.
- **Two open tabs:** If someone else saves **AI for this project** while your modal is open, your save is refused with `This record changed in another session. Refresh before saving.` Click **Refresh**, review the current values, and save again.

---

## `agy` project banner (Manager, BDA, and Sales)

On any active project using `agy`, an alert banner appears at the top of the project screen whenever attention is needed. When `agy` is healthy and above reserve, no banner is shown.

| Banner message | What it means |
|---|---|
| `agy quota is low. AI work will pause when this project reaches its reserve.` | Remaining quota is within 5 percentage points of this project's reserve. |
| `agy is paused until <time> to keep quota for other tools.` | Remaining quota reached this project's Weekly or 5-hour reserve. |
| `The agy limit is reached until <time>.` | Remaining account quota reached `0%`. |
| `agy is signed out. The owner needs to sign in again on the server.` | The `imt-agy` bridge lost its login. |
| `agy usage could not be checked. IMT will check again shortly.` | Quota data is stale or unavailable. |
| `The agy service is not reachable.` | IMT cannot reach the `imt-agy` bridge. |

[screenshot: Active agy project page showing the yellow agy quota banner above the workspace]

---

## BDA and Sales guide

- **Check the header badge:** Look at the top bar or **Overview** header to see whether the project uses **AI: Workspace key**, **AI: Project key**, **AI: agy**, **AI off · Key needed**, or **AI paused**.
- **If AI or search is off:** You will see a clear message naming the missing key. Ask a Manager to add it in **Project settings → AI for this project**.
- **Assistant chat (**Ask IMT**):** On client projects, **Ask IMT** stays off until a Manager saves a tested OpenAI-compatible key and turns on **Enable Assistant chat for this project**. Until then, **Ask IMT** shows:
  - `The assistant is not switched on yet.`
  - `The assistant is not switched on yet. Add an AI key first.`
  - `The assistant is not switched on yet. Assistant chat needs an OpenAI-compatible provider.`
  - `The assistant is not switched on yet. This model has not passed the Assistant test yet.`
- **Start my day** and non-AI links always work even when AI is off.
- **Stopped work:** If a qualification job stops (`STOPPED`) because settings changed, completed leads stay saved. Confirm the estimate again once settings are settled. If import screening stops, click **Continue** once the key is ready.

---

## Refusal messages and what to do

IMT shows a clear message instead of switching payers or saving partial AI output.

| Message | Status | What happened | What to do |
|---|---|---|---|
| `Add this project's AI key in Project settings.` | `409` | Client project has no saved AI key (or key was cleared). | **Manager:** Open **Project settings → AI for this project**, pick **Provider** and **Model**, paste **Project API key**, click **Save AI settings**, then **Test connection**. |
| `This project's saved AI key can't be read. Paste it again in Project settings.` | `409` | Saved project key could not be decrypted. | **Manager:** Paste the key again (or clear it) in **Project settings → AI for this project** and save. |
| `Configure an AI provider in Settings first.` | `409` | In-house project uses **Workspace AI key**, but no workspace AI key is saved. | **Manager:** Configure the workspace provider in **Settings → AI provider**. |
| `Switch this project to its own AI key and save a key before testing.` | `409` | **Test connection** was called when the project does not have a saved project key active. | **Manager:** Select **This project’s own AI key**, save a key, then click **Test connection**. |
| `Add this project's Tavily key in Project settings.` | `409` | Client project ran web discovery, research search, or signal search without a Tavily key. | **Manager:** Paste **Tavily API key** in **Project settings → AI for this project** and save. |
| `Add this project's Google Places key in Project settings.` | `409` | Client project ran local business discovery without a Google Places key. | **Manager:** Paste **Google Places API key** in **Project settings → AI for this project** and save. |
| `This project's AI settings changed. Confirm the job again.` | `409` | AI source, key, endpoint, or model changed during a job or after a signed estimate. | Review the new source and estimate, then confirm and run the remaining work. |
| `This record changed in another session. Refresh before saving.` | `409` | Another tab or Manager saved **AI for this project** first. | Click **Refresh**, review the latest values, and save again. |
| `This project changed or was replaced. Refresh before saving.` | `409` | Submitted **Project AI ID** no longer matches the project record. | Click **Refresh** and reopen the right project before saving. |
| `This project is archived. Restore it first.` | `409` | Manager tried to save or test AI settings on an archived project. | Restore the project in **Settings → Projects** first. |
| `That address contains a saved key. Use the provider's plain address.` | `400` | **API base URL** includes a saved workspace key, project key, or submitted key. | Enter only the provider's plain HTTPS base URL (no keys in the path or address). |
| `Use a public HTTPS base URL without query parameters.` | `400` | Custom **API base URL** is not public HTTPS or contains `?` or `#`. | Enter a public `https://` endpoint with no query string or fragment. |
| `Paste the API key again when changing the provider, preset or endpoint, or clear the saved key.` | `400` | Manager changed **Provider** or **API base URL** while leaving **Project API key** blank. | Paste the API key for the new endpoint, or tick **Clear the saved project AI key on save**. |
| `That key looks too short. Paste the full key.` | `400` | Submitted AI, Tavily, or Google Places key is shorter than 16 characters. | Paste the complete key from the provider. |
| `Workspace AI key is not allowed for this project. Use this project’s own AI key.` / `Use this project's own AI key.` | `403` / `409` | Client project tried to use or save **Workspace AI key** in strict mode. | Keep **This project’s own AI key**, or ask the owner to list the **Project AI ID** in `IMT_INHOUSE_PROJECTS`. |
| `agy is not allowed for this project.` | `403` / `409` | Project is not in `IMT_AGY_PROJECTS`, not in-house, or the bridge is not configured. | **Manager:** Pick an allowed source. **Owner:** Check `IMT_INHOUSE_PROJECTS`, `IMT_AGY_PROJECTS`, and bridge settings. |
| `agy reserve settings are only available for projects granted agy.` | `403` | Save request sent `agy` reserve values for a non-`agy` project. | Only edit reserves on projects granted `agy`. |
| `This model has not passed the Assistant test yet.` | `400` | Manager tried to turn on client Assistant before the connection passed evaluation. | **Owner:** Run `scripts/assistant-eval.ts --project <Project AI ID>`, add the hash to `IMT_ASSISTANT_TESTED`, and restart. |
| `Assistant needs an OpenAI-compatible provider.` | `400` | Client project uses Gemini instead of an OpenAI-compatible provider. | Switch **Provider** to an OpenAI-compatible provider, save, test, and pass the Assistant eval. |
| `The Assistant is off for this project.` | `409` | Client project called Assistant while **Enable Assistant chat for this project** is off. | **Manager:** Turn on **Enable Assistant chat for this project** once the model is tested. |
| `AI is unavailable.` / `AI is unavailable for this operation.` | `409` | Server pause (`IMT_AI_SUSPENDED=1`) is on, or the operation is not permitted for this route. | Wait for the owner to lift `IMT_AI_SUSPENDED`, or check the project's AI source. |
| `agy is signed out. The owner signs it in again on the server.` | `409` | The `imt-agy` bridge lost its account login. | **Owner:** Sign `imt-agy` in again on the server. |
| `The agy limit is reached until <time>.` | `429` | The `agy` quota window hit `0%`. | Wait until `<time>`, or have a Manager switch the in-house project to **Workspace AI key**. |
| `agy is paused until <time> to keep quota for other tools.` | `429` | Remaining `agy` quota hit this project's Weekly or 5-hour reserve (or server floor). | Wait until `<time>`, adjust **Weekly reserve (%)** / **5-hour reserve (%)** within `5%`–`90%`, or switch to **Workspace AI key**. |
| `agy usage could not be checked. Try again shortly.` *(or `; try again shortly.`)* | `503` | Bridge could not refresh quota and has no recent reading. | Wait a moment and retry. |
| `agy is busy. Try again in a minute.` *(or `; try again in a minute.`)* | `503` | Another `agy` call held the slot past the queue wait timeout. | Wait a minute and retry. |
| `The agy service is not reachable.` | `503` | IMT cannot reach the `imt-agy` bridge container. | **Owner:** Check the `imt-agy` container health and network. |
| `The agy request timed out.` / `AI request timed out.` | `504` | The AI call exceeded its deadline. | Retry. If it repeats, check provider or bridge status. |
| `agy could not complete this request. Try again.` / `The agy request failed.` | `503` | `agy` returned an unusable or failed response. | Retry. If it keeps failing, switch the project to **Workspace AI key**. |
| `AI request cancelled.` | `409` | The running job or parent task was stopped. | Start the job again when ready. |
| `This input is too large for agy. Shorten the training, or a Manager changes this project's AI source.` *(or `The input is too large for this AI request.`)* | `413` | Prompt payload exceeded `AGY_MAX_INPUT_BYTES` (default 1 MB). | Shorten the project's training or feedback text, or have a Manager switch to **Workspace AI key**. |
| `Model names starting with agy/ are reserved.` | `400` | Manager tried to save a manual price for an `agy/*` model in **Settings → AI cost**. | Remove the `agy/*` row; `agy` usage is always `$0.00`. |

**What happens to in-progress work on any AI refusal:**

- **Qualification jobs:** Move to `STOPPED` with the reason in `last_error`. No failed attempt is counted, and jobs do not auto-resume.
- **DNA refresh:** Releases reserved tokens, marks the run `SKIPPED`, leaves the project due, and continues refreshing other eligible projects.
- **Signal pulls:** Stops that project's pass and leaves posts unprocessed.
- **Import screening:** Keeps unfinished rows ready for **Continue**.
- **Batch drafts:** Stops and leaves remaining items pending.
- **Video scripts, discovery plans/screens, and DNA website discovery:** Saves nothing.
- **Assistant:** Settles its token reservation to `0` and saves nothing.

---

## Owner rollout order (strict mode)

> **Order matters:** **Project AI ID** values exist only after the migration runs. Turn on `IMT_FUNDING_MODE=strict` only after listing every in-house **Project AI ID**. Run these steps on **sandbox first**, then **production**.

1. **Deploy with `IMT_FUNDING_MODE` unset** (and without `deploy/funding-strict-required`).
   - Built images carry Docker label `imt.strict-aware=1`.
   - The migration fills in every project's **Project AI ID** while the install stays in workspace mode.
2. **Copy every in-house Project AI ID.**
   - Open each in-house project's **Project settings → AI for this project** as Manager and click **Copy ID**.
   - Build the comma-separated list (`<ai-uid-1>,<ai-uid-2>`). Any unlisted project becomes a client project with AI off in Step 3.
3. **Enable strict mode in Jenkins credentials and redeploy.**
   - Set `IMT_FUNDING_MODE=strict` and `IMT_INHOUSE_PROJECTS=<ai-uid-1>,<ai-uid-2>`.
   - To enable `agy` on specific in-house projects, also configure `AGY_BRIDGE_URL`, `AGY_BRIDGE_TOKEN`, and `IMT_AGY_PROJECTS`.
   - Verify in-house projects show **AI: Workspace key** and client projects show **AI off · Key needed**.
4. **Commit `deploy/funding-strict-required` and redeploy.**
   - Jenkins now checks `IMT_FUNDING_MODE=strict` and a non-empty `IMT_INHOUSE_PROJECTS` before every deploy and rollback, and refuses rolling back to any image without `imt.strict-aware=1`.

**Emergency AI pause:** Set `IMT_AI_SUSPENDED=1` and restart/redeploy. Every AI route stops cleanly without turning off strict mode.

---

## Access rules

- **BDA and Sales** cannot open **Project settings → AI for this project**, see masked key previews, save or test keys, toggle client Assistant, or copy **Project AI ID**. Direct write calls return `403`.
- **Managers in View as** cannot edit or test project AI settings (`403`) and cannot see key previews.
- **Archived projects** block saves and tests (`409`). Restore the project first.
- **Unassigned projects** return `404` for BDA and Sales without leaking project existence or AI source.
- **Workspace exports** omit `project_ai_settings` completely so client keys never leave the server.
