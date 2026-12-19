# Lead Library team guide

Guide for **Managers** and **BDAs** using the shared Lead Library in Innovista Marketing Tool (IMT). For sandbox acceptance tests, see the [Lead Library sandbox test guide](test-guide.md). For the rest of the IMT workflow, see the [IMT Team Guide Book](../imt-guide-book.md).

All examples in this guide use fictional companies such as **Pinecrest Precision** and **Harbor Valley Logistics**.

---

## What the Lead Library is

The Lead Library is a shared catalog of companies stored as CSV files in a read-only Google Drive folder. IMT reads the folder through a Google Cloud service account so the catalog does not take up disk space on the app server.

Managers and BDAs can filter the catalog by service, country, contact availability, quality, priority, and optional city or industry text, preview matching companies, and add up to **5,000 companies** to an active project in one import.

- **No AI during import:** Finding and adding companies from the Lead Library makes zero AI calls and spends zero AI budget.
- **No repeats in the same project:** IMT keeps a project ledger and runs duplicate checks, so a company is never added to the same project twice.
- **Cross-project warnings:** IMT warns when a matching company is already in another project and leaves overlaps out by default.
- **Standard IMT flow:** Imported companies enter the project at **New** (or **Assigned** if assigned), keep contact details locked until a person qualifies them, and move through normal qualification, outreach, and Sales hand-off.

---

## One-time setup by a Manager

Only a **Manager** (`admin`) can connect, refresh, or remove the Lead Library. **Settings → Lead sources → Lead Library** is hidden for BDAs and Sales, and read-only in **View as**.

### 1. Prepare Google Drive and the service account

1. **Check Drive space:** Make sure the Google account holding the library has enough storage (Google One 100 GB or 200 GB for the full library).
2. **Create a Google Cloud project:** Sign in to `console.cloud.google.com` and create a project (for example `IMT Lead Library`). A personal Google account needs no billing and no OAuth consent screen for this.
3. **Enable the API:** Open **APIs & Services → Library** and enable **Google Drive API**.
4. **Create a service account:** Open **IAM & Admin → Service Accounts → Create service account** (for example `imt-lead-library`). Skip optional roles and user access.
5. **Download a JSON key:** Open the service account → **Keys → Add key → Create new key → JSON**. Copy the service account email (`<name>@<project>.iam.gserviceaccount.com`). Keep the `.json` file private.
   - If you use Google Workspace, an organization admin may need to allow service account key creation (`iam.disableServiceAccountKeyCreation`). Shared Drives are supported.
   - Use separate service account keys for sandbox and production, even when both point to the same Drive folder.
6. **Upload the prepared folder:** In Google Drive settings, turn **off** "Convert uploads to Google Docs format". Upload the prepared service folders and CSV files into one Drive folder (for example `Lead Library`), and upload `manifest.json` **last** after every CSV finishes syncing.
7. **Share the folder as Viewer:** Right-click only the `Lead Library` folder → **Share** → paste the service account email → choose **Viewer** → untick **Notify people** → **Share**.
8. **Copy the folder link or ID:** Open the folder and copy its full Google Drive URL or the folder ID after `/folders/`.

### 2. Connect and refresh in IMT

1. Open **Settings → Lead sources → Lead Library**.
2. Paste the downloaded JSON key into **Service account key**.
3. Paste the Drive folder URL or folder ID into **Google Drive folder ID or URL**.
4. Click **Connect**. IMT encrypts and saves the key, checks the folder against `manifest.json`, and builds the catalog.
   - Only the service account email and folder ID are shown back. The key is never returned by the API, logged, or included in workspace exports.
   - Delete the downloaded `.json` key from your computer and empty the Recycle Bin once connected.
5. Check the **Catalog** summary (total files, total companies, rows and countries per service) and any **Warnings** (extra CSV files in Drive not listed in `manifest.json` are skipped and listed there).
6. After any library update in Drive, return here and click **Refresh** (up to 10 refreshes per 15 minutes).
   - Use **Replace** (then **Save**) to rotate the service account key without losing the folder link. Click **Cancel** to keep the current key.
   - Use **Remove** to delete the saved key and catalog from IMT. Files in Google Drive stay untouched.

### 3. BDA daily limit

BDAs have a workspace daily import cap of **5,000 companies per day** by default, counted in the workspace time zone. Managers have no daily limit.

- IMT tracks daily usage in a separate usage counter , so deleting imported leads does not restore a BDA's daily allowance.
- On the **Lead Library** page, a BDA sees **`<remaining> of <cap> left today`** under **How many**, and the field stops at what is left for the day.
- **Where the limit is changed:** In **Settings → Lead sources → Lead Library**, enter a number in **Companies a BDA can import per day** and click **Save daily limit**. Set it to `0` to stop BDA imports.

### 4. Find contact hourly limit

At the top of **Settings → Lead sources → Lead Library**, set **Find contact sites per hour** and click **Save hourly limit**:

- Default is **200** sites per hour across all projects (valid range: `0` to `10,000`).
- Set to **`0`** to pause new website reads without deleting queued tasks.
- Domains already read are cached for **30 days** so the same website is not fetched again during that window.

---

## Importing companies

Open **Project → Lead Library** in the left sidebar (directly below **Companies**).

### 1. Choose your filters

1. **Project:** Pick the target active project. Managers see all active projects; BDAs see only assigned active projects. Archived projects are not available.
2. **Service:** Pick **one service** from the dropdown.
3. **Contact:** Choose which library files to search:
   - **With a contact** (default) — companies that already have a contact in the library.
   - **No contact, but has a website (goes to Find contact)** — companies with no library contact that have a valid website; after import, IMT reads their website automatically to look for contact details.
   - **Both** — searches both sets of files.
   - Companies with neither a contact nor a website are skipped and not offered in v1.
4. **Countries:** Tick one or more countries for that service. Each row shows the catalog count for your chosen **Contact** option. When a service lists more than 8 countries, a **Filter countries…** box appears, along with **Select all listed** / **Clear listed**.
   - IMT spreads your target evenly across the selected countries (smallest country first). If one country has fewer matches than its share, the remainder carries over to the next country.
5. **Lead quality:** Tick the quality levels you want (levels **1–4** are checked by default):
   - **1** — Decision maker, email matches website, has phone
   - **2** — Decision maker or email matches website
   - **3** — Business email or direct phone
   - **4** — Generic company email or phone
   - **5** — Personal email or phone only
6. **Priority:** Tick the priority tiers you want (**A**, **B**, and **C** are all checked by default):
   - **A** — Highest priority
   - **B** — Medium priority
   - **C** — Lower priority
   - Prepared library files are sorted by quality (`1` first), then priority (`A` first), then company name, so IMT reads the strongest rows first.
7. **Optional text filters:** Enter **City contains (optional)** or **Industry or category contains (optional)** to narrow matches by substring (case-insensitive).
   - The footer displays **About N companies match** from the catalog manifest. When you use a city or industry text filter, IMT notes that text filters are checked while reading the files.
8. **How many:** Enter `1` to `5,000` (default `1,000`). For BDAs, this caps at your remaining daily allowance.
9. **Companies already in another project:** Choose **Leave them out** (default) or **Include them**. You can still change this choice on the result screen before adding.
10. **Manager-only import options:** Managers also see **Lane**, **Channel** (defaults to `Database`), and **Assign to** (**Share evenly** among active project BDAs when importing more than 1 company, a specific active BDA, or **Decide later**). BDAs do not see these fields; their imports follow the project's automatic assignment rules.
11. Click **Find companies**.

> **Limits while searching:** You can start up to **10 searches per person per rolling hour**. Only **one active Lead Library job** can run at a time per project and per person.

### What "continues from where the last one stopped" means

Under **Service**, IMT notes: *"This import continues from where the last one for this service stopped."*

- When companies are added, IMT saves a cursor (byte offset and row count) for each CSV file under that **project**, **service**, and **exact filter set** (`Contact`, `Lead quality`, `Priority`, `City`, and `Industry`).
- The next time you import the same service into the same project with the same filters, IMT resumes from that byte offset using a Google Drive `Range` request. It skips rows already read and fetches the next best companies in quality order.
- If you change any filter (for example adding quality `5` or changing the city text), IMT uses a separate cursor starting from the top of the file so previously skipped rows can match. The project ledger still prevents adding any company twice.
- If a file changes in Google Drive and a Manager refreshes the catalog, old cursors for that file are ignored and the scan starts from the top while the ledger skips companies already in the project.

### 2. Review the result screen

While scanning, IMT shows **Files read**, **Rows scanned**, **Matches**, and a **Cancel** button. When the scan finishes, you see the **Search result** screen:

- **Summary counts:**
  - **New companies:** Fresh companies not found in this project or any other active project.
  - **Already in this project:** Skipped because they are already in the project ledger or match an existing lead (active or archived) by name, website domain, or alias. Companies that were previously deleted from this project are also skipped and shown as **`(<N> deleted before)`**.
  - **Matched more than one company (ambiguous):** Skipped safely because the row matched multiple existing leads in this project.
  - **In other projects:** Total companies already present in other active projects. Projects you belong to are named with counts (for example `Project Alpha (12)`). Projects you are not a member of are never named and appear only as **`<N> in projects you are not part of`** so project privacy is preserved.
  - **Do-not-email contacts:** Number of matched companies whose contact email is on the workspace unsubscribe or bounce list. The company can still be imported, and IMT never clears the email block.
- **Quality breakdown:** Counts for **Quality 1** through **Quality 5** across the staged candidates.
- **Companies in other projects (visible projects only):** Lists each overlapping company, the project(s) and current stage(s), and status badges: **Won**, **Active sales**, **Opted out**, or **Eligible**.
  - Companies marked **Won**, **Active sales**, or **Opted out** stay excluded even when **Include companies already in another project** is ticked.
  - A **Manager** who ticks **Include companies already in another project** can also tick individual protected companies in the **Include** column to make an explicit exception. BDAs cannot override protected overlaps.
- **Preview:** Shows the first **20** companies (`Company`, `Country`, `City`, `Industry`, `Quality`, `Priority`, `Contact title`) so you can spot a bad filter before importing.
- **Estimated qualification cost:** Shows the estimated USD cost to qualify the selected count with the project's active qualification model (or tells you if the model has no price in **Settings → AI → AI cost** or no model is configured). Importing itself uses **no AI**.
- **Include companies already in another project:** Tick or untick this checkbox to add or exclude eligible overlaps without running a new search. The **Add \<N\> companies** button count updates right away.
- **24-hour expiry:** Results expire **24 hours** after the search finishes. If you do not click **Add** within 24 hours, the job becomes **EXPIRED** and its temporary candidates are deleted automatically.

### 3. Add or cancel

- Click **Add \<N\> companies** to import. IMT writes in background chunks of **500** rows, rechecking your project access, daily allowance, duplicates, and overlaps before each chunk. When done, IMT records **one** audit entry (counts only, never company or contact data) and sends **one** project summary notice plus one assignment notice per assignee.
- Click **Cancel** during scanning or on the result screen to discard the job without adding any companies. Only the person who started the job or a Manager can add or cancel it.

---

## After Add: filtering and qualifying leads

When the import finishes (**Added \<N\> companies**):

1. Click **View imported companies**. This opens **Project → Companies** with a filter chip **`Lead Library import #<id>`** showing only the companies added by that import.
2. Select companies to qualify and click **Run AI qualification**.
   - On the **Companies** table, checkboxes let you select up to **20** visible companies per run.
   - Review the cost confirmation dialog (company count, estimated tokens, active model, estimated USD cost, and remaining monthly qualification budget).
   - When **Email a code before bulk AI runs** is **On** (the default), clicking **Start checks** emails a 6-digit verification code to your account email. Enter it within **10 minutes** and click **Verify and start checks**.
   - Respect workspace limits: BDAs are subject to **Companies per BDA batch** (default `10`) and **Company checks per BDA per rolling hour** (default `30` across all projects). Managers can run larger batches (up to `500` per bulk run) or project-wide requalification. If a **Monthly qualification limit (USD)** is set, checks stop once the budget runs out.
3. **Cheapest path — qualify Quality 1–2 first:**
   - Each imported company stores `lead_quality` (`Q1`–`Q5`), `priority` (`A`/`B`/`C`), `sources`, `region`, `revenue`, and `founded` in its list details on the company record. The **Companies** list **Filters** panel does not filter directly by quality code.
   - To spend qualification budget on your best leads first, select only **Quality 1** and **Quality 2** on the **Lead Library** page, import them, click **View imported companies**, and qualify that batch first. Run a second import for Quality 3–4 later if you need more volume.

---

## Find contact lane

When you import companies with **No contact, but has a website (goes to Find contact)** (or matching website-only rows under **Both**), IMT adds them with contact status **Finding contact** and queues a background website read.

### How it works

1. **Separate queue:** Companies in **Finding contact** or **Needs AI** are kept out of your default check queue (**Outside Find contact**) until a contact is found. Click the **Find contact** button above the table on **Project → Companies** (or open **Filters → Contact details → Find contact**) to view them.
2. **Website reading (no AI):** A background worker reads up to **5 pages** per company website (home page plus contact, about, team, and legal/imprint pages), up to **4 sites at a time**, respecting `robots.txt`, the **Find contact sites per hour** limit (default `200`), and a **30-day** domain cache. It makes zero AI calls.
3. **Pattern extraction:** IMT looks for:
   - **Company email:** `mailto:` links, plain addresses, and common obfuscations on the company's own domain or a known mail provider. Image names, script strings, and placeholder domains such as `example.com` are dropped.
   - **Company phone:** `tel:` links and labelled phone numbers validated against the company's country.
   - **Company LinkedIn:** `linkedin.com/company/...` links.
   - **Named contact (when available):** On team, about, or contact pages, a person's name paired with a decision-maker title (such as CEO, Founder, Managing Director, Owner, or Manager) when no primary contact is set yet, plus a matching own-domain email from that same page.
   - IMT never overwrites a field that a person entered manually.
   - Every filled field records provenance shown on the company's **Profile** tab as **`Contact found on the website: <path>`** (for example `Contact found on the website: /contact`).
4. **Found vs Needs AI:**
   - If IMT finds at least a company email or phone, it fills the fields, clears the contact search status, and the company moves into your normal **Companies** list ready to check and qualify.
   - If IMT cannot find an email or phone, it marks the company **`Needs AI`** and records the reason:
     - `No email or phone on <N> page(s)`
     - `Site not reachable`
     - `The site does not allow automated reading`
     - `The website is parked or under construction`
     - `The contact search failed twice`
     - `Previous website reading is no longer available`
5. **AI research is not available yet:** Companies marked **`Needs AI`** stay in the **Find contact** view so your team can inspect them manually. Automated AI contact research for `Needs AI` leads is not available in this release.

---

## Company email, phone, LinkedIn, and address

Lead Library imports fill four company-level contact fields shown in the **Company contact details** card on each company's **Profile** tab:

- **Company email**
- **Company phone**
- **Company LinkedIn**
- **Address**

### When they are hidden

- **Locked stages (`New`, `Assigned`, `Not a fit`):** Until a person marks the company **Qualified**, all four company contact fields (along with the primary contact's email and phone) stay hidden.
  - On screen, populated fields display **`On file`** (empty fields display **`Not recorded`**).
  - In API responses and CSV exports, all four values are blanked while locked.
  - In **Edit details**, leaving a hidden field empty keeps the stored value unchanged; typing a new value replaces it.
- **After qualification:** Once a person marks the company **Qualified**, all four fields unlock and display normally.
- **Contact erasure:** Using **Remove contact** (on the company's **Qualification** tab) or the contact erasure endpoint clears the primary contact **and** all four company contact fields, clears `contact_status`, deletes pending `contact_find_tasks`, and removes contact citations.

---

## Who can do what

| Capability | Manager | BDA | Sales |
|---|---|---|---|
| **Settings → Lead sources → Lead Library** (Connect, Refresh, Replace, Remove, hourly Find contact limit) | Yes (read-only in **View as**) | Hidden (`403`) | Hidden (`403`) |
| Open **Project → Lead Library** and import | Any active project | Assigned active projects only | Hidden (`403`) |
| Daily import limit | No cap | Default 5,000/day (workspace time zone) | — |
| Choose **Lane**, **Channel**, and **Assign to** on import | Yes | Hidden (project rules apply) | — |
| See overlap project names and stages | All active projects | Assigned active projects only; others shown as hidden count | — |
| Include protected overlaps (`Won`, `Active sales`, `Opted out`) | Individual checkboxes when Include is on | No (`403`) | — |
| Add or cancel a running/ready job | Any job in any active project | Own jobs only | — |
| View **Find contact** queue on **Companies** | Yes | Yes | Hidden |
| Use **Lead Library** in **View as** or on archived projects | Read-only / blocked (`403` / `409`) | — | — |

---

## Common problems and plain fixes

| Message or symptom | What happened | How to fix it |
|---|---|---|
| `Lead Library catalog is empty` | No Drive folder has been connected and refreshed yet. | A Manager opens **Settings → Lead sources → Lead Library**, pastes the service account JSON key and folder URL/ID, and clicks **Connect**. |
| `The Lead Library folder is not shared with the service account, or it was moved.` | The Drive folder is not shared with the service account email as **Viewer**, or the folder ID changed. | Share the folder with the service account email as **Viewer** in Google Drive (untick Notify people), check the folder URL/ID in Settings, and click **Refresh** or **Save**. |
| `<file> is listed in manifest.json but missing from Drive.` | A CSV listed in `manifest.json` has not finished uploading or was deleted/moved. | Finish uploading all service CSVs to Drive (upload `manifest.json` last), then click **Refresh**. |
| `<file> differs from manifest.json (size or checksum). Upload it again and refresh.` | A CSV in Drive was edited, partially uploaded, or converted to Google Sheets format. | Turn off "Convert uploads to Google Docs format" in Drive, re-upload the prepared CSV and matching `manifest.json`, and click **Refresh**. |
| `A Lead Library file changed. Ask a Manager to refresh the library.` | A file in Drive changed after the last catalog refresh. | A Manager clicks **Refresh** in **Settings → Lead sources → Lead Library**, then start the search again. |
| `Two items in a Drive folder have the same name.` | Drive has duplicate filenames (for example a sync conflict copy). | Remove or rename the duplicate in Google Drive and click **Refresh**. |
| `0 of 5,000 left today` / `No Lead Library allowance left today.` | You reached your BDA daily import limit for today (in the workspace time zone). | Wait until the next workspace day, or ask a Manager to import the batch (Managers have no daily cap). |
| `You or this project already have an active Lead Library job.` | Another search, ready result, or add job is still open for you or this project. | Finish adding or click **Cancel** on the active job first. |
| `Too many Lead Library searches. Try again in an hour.` | You hit the 10-searches-per-hour limit. | Wait for the rolling hour window to clear, then start a new search. |
| `Search result expired` | A ready result sat un-added for more than 24 hours. | Click **Start another search** to run a fresh search. |
| `The app restarted. Start the import again. Companies already added will be skipped.` | The server restarted during **FINDING** or **ADDING**. | Click **View imported companies** if any chunks already finished, then click **Start another search** — already-added companies are skipped automatically. |
| `Google has limited downloads of this file for now. Try again later.` | Google Drive temporarily throttled downloads of that file. | Wait and try again later. |
