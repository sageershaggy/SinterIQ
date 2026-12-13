# Phase 4: image, video and WhatsApp (weeks 8 to 12)

**Plan:** [plan.md](../plan.md) §5 Phase 4 · **Branch:** `feat/imt-v2-phase-4` · **Gate:** the advisor's
check on WhatsApp and calling rules (strategy QC flag 3) before any scale-up.

**Goal.** A company that has been checked can get one picture made for it in the Day 4 email. A
company that says yes gets a video link and, optionally, an "Audit sent" record that stays inside
a cap of 10 a week. A contact who opted in can be reached by click-to-chat. Every AI call this
phase makes shows its cost.

## Tasks, in build order

| Order | Task | What | Size | Implementer |
|---|---|---|---|---|
| 1 | [4.5](task-05-ai-cost.md) | AI cost per image, video and script (the metering helper the others call) | M | Claude (touches every AI path later) |
| 2 | [4.1](task-01-company-image.md) | The company image, rendered on the server, attached to email 2 and later only | L | agy, Claude for the send-time guard |
| 3 | [4.2](task-02-video-script-link.md) | Video script from the DNA, link on the company, "Send the video" | M | agy, Claude for the send path |
| 4 | [4.3](task-03-audit-sent.md) | The Audit sent stage, its link and the 10-a-week cap | M | Claude (stage move, cap, role rule) |
| 5 | [4.4](task-04-whatsapp.md) | WhatsApp opt-in record and click-to-chat; no sending without opt-in | M | Claude (consent, gate, new switch) |

4.5 comes first even though it has the highest number: 4.2 records its script cost through it, and
4.1 records its render count through it. 4.4 does not depend on 4.1 to 4.3 and can run in parallel.

## Assumptions from earlier phases (names to align with the Phase 1 to 3 task files)

These are the names this phase uses for things the earlier phases build. If a Phase 1 to 3 task
chooses a different name, change it here, not there.

| Needed | Built by | Name used in this phase |
|---|---|---|
| Stage keys and an automatic, logged stage move | 1.2 | `shared/stages.ts` with `AUDIT_SENT`, `REPLIED`, `CALL_BOOKED`; server `moveStage(db, { projectId, leadId, to, actor })` |
| The role `sales` and a role guard | 1.1 | `requireRole('admin' \| 'researcher' \| 'sales', ...)` in `server/auth.ts`; `adminOnly` stays |
| The qualified gate | 1.3 | `assertQualified(db, lead)`, throws 409 "Check and qualify this company first" |
| Brands and `leads.brand_id` | 1.7 | table `brands (id, name, colour, services_json)`; fixed after the first email |
| The hand-off record | 1.8 | stage `REPLIED` set when Give to Sales is saved |
| Deals | 1.9 | table `deals` (used by Phase 5, not here) |
| The company DNA reader | 3.4 | `readDna(db, project, lead)` returning `{ who, sell, weak, changed, offer }`, each fact `{ text, source, date, quote }` (the quote is already verified against a fetched page) |
| The contact rhythm (Day 4 second email) | 2.5 | a funnel step flagged as the second email; `funnels.ts` composes it |
| Workspace time zone | 1.10 / 2.7 | settings key `workspace_time_zone`, default `Asia/Dubai`; if no earlier task created it, 4.3 does |

## Decisions this phase makes (the rest of the plan does not settle them)

1. **Renderer for the company image.** None exists in `package.json` (checked: no `sharp`, `canvas`,
   `puppeteer`, `playwright`, `satori`, `resvg` in `package.json` or `node_modules`). Proposal:
   **`@resvg/resvg-js`**, rendering an SVG template that the server fills from escaped facts.

   | Option | For | Against |
   |---|---|---|
   | **`@resvg/resvg-js`** (proposed) | Prebuilt binaries for Windows and glibc Linux, so the `npm ci --omit=dev` stage at `Dockerfile:30` needs no new apt package. No browser. Fonts are loaded from our own files and system fonts are ignored, so the output is the same on a laptop and on `node:22-bookworm-slim`, which has no fonts. Does not fetch remote images by default. | A new native dependency (about 10 MB). SVG subset only: no HTML, no CSS grid. Fine, because we write the template by hand. |
   | `sharp` | Very common, fast, also resizes JPEGs later. | SVG text goes through fontconfig, and the slim image has no fonts, so glyphs would be missing unless we add an apt package. Larger. |
   | Headless Chromium (Playwright, Puppeteer) | Full HTML and CSS. | Adds roughly 300 MB to the image, needs extra system libraries, a sandbox flag under `USER node` (`Dockerfile:98`), and a large attack surface for a job that draws three text boxes. |
   | `canvas` | Familiar drawing API. | Needs cairo and pango from apt; same font problem. |

   The renderer is loaded lazily (`await import('@resvg/resvg-js')`) so a missing binary never stops
   the server booting; the image feature answers 503 "Image rendering is unavailable on this server"
   instead.
2. **No AI writes the image.** The template is filled from verified DNA facts by fixed rules. The
   image costs no tokens, and 4.5 still counts each one so the cost per company is visible.
3. **Sales and sending.** Plan §3.2 says Sales cannot send outreach emails. D11 (line 51) says Sales
   sends the audit. This phase resolves it narrowly: the video or audit email is a **reply to a
   company that already replied** (stage `REPLIED` or later), and Sales may send only that, through
   the composer, with the same gates. See 4.2 and 4.3, and the first open question in each.
4. **WhatsApp is off until the Manager switches it on.** The setting `whatsapp_enabled` defaults to
   `0`. The advisor's check (the Phase 4 gate) decides when it is switched on.
5. **A video is made outside the app.** The app stores the script, the link and the cost; it does
   not render or host video (gap plan §2, "made outside the app").

## AGENTS.md lines this phase adds (task 0.3 should carry them, or each task adds its own)

- Generated company images are stored in `email_files` with `generated=1`, belong to one project
  and one lead, are never counted against the 2,000-file project limit, and are attached only to an
  email after a first email to that recipient was sent.
- The video link is stored, never fetched. Only `https` links on the host list are accepted.
- A WhatsApp number is reached only through a link the person's own device opens, only after a
  recorded opt-in, and only while the workspace switch is on. The server never sends WhatsApp.

## Gate checklist

- [ ] 4.1 to 4.5 merged, `npm test` and `npm run build` pass.
- [ ] A real company goes from Replied to Audit sent with a video link, and the weekly counter moved.
- [ ] The advisor's note on WhatsApp and calling rules is saved under `docs/` and `whatsapp_enabled`
      is switched on by the Manager only after it.
- [ ] The Manager can see the AI cost for one week by feature (script, image, video).

## Note on mock-up line numbers

`docs/design/imt-prototype/IMT-prototype.html` is still being edited. The line numbers in these tasks
are as of 13 December 2026; search the file for the function or quoted text named next to each one.
