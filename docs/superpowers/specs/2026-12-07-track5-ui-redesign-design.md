# Track 5 — UI/UX Redesign & Shared Project Navigation

Date: 2026-12-07  
Status: Ready for approval (builder check complete)  
Delivery wave: Wave 1 (parallel with Track 2 in its own git worktree, then merged into `main`)

## Intent & Why

Administrators and researchers currently experience two major UI/UX friction points:

1. **Repeated navigation per project:** In `src/App.tsx`, expanding projects under *All projects* in the sidebar duplicates the entire 9-item navigation tree underneath every single project. As soon as an admin adds 3–5 projects, the sidebar becomes long, repetitive, and disorienting — making it hard to tell which project is active or switch cleanly without losing your place.
2. **Heavy dark-green shell & dated styling:** The current theme (`src/index.css`, `src/Shell.css`) pairs a heavy dark forest-green sidebar (`#192e26` / `#315a3f`), olive-tinted surfaces (`#f6f7f3`, `#f0f3eb`), and lime-green active pills (`#d3eaa5`). Users want a cleaner, lighter, modern SaaS template that inspires confidence and reduces visual fatigue during long research and outreach sessions.

## Goals

- Replace the repeated per-project sidebar trees with a **single common sidebar navigation** and a **top-right project switcher dropdown** showing the currently selected project and allowing one-click project switching.
- **Merge the 9 project nav items into logical parent groups** (*Overview*, *Prospecting*, *Outreach*, *Knowledge*) so the sidebar is scannable and structured without breaking any existing `#projects/:id/<view>` deep links.
- Redesign the visual layer into a **lighter, sharper, high-confidence UI** (crisp white sidebar and surfaces, subtle cool-neutral canvas, clean slate typography, refined emerald/teal primary accent, modern cards, tables, buttons, and status badges).
- Keep all existing functionality, accessibility (keyboard nav, ARIA attributes, focus rings, contrast >= 4.5:1), responsive mobile drawer, and role boundaries (Mailbox hidden from researchers, New project hidden from researchers) intact.

## Non-Goals & Anti-Goals

- **No backend API or database changes.** Track 5 is strictly frontend shell, navigation, and styling.
- **No breaking URL/hash routes.** Every `#projects/:id/<view>` and `#projects/:id/leads/:leadId/:tab` link (including links from notifications, emails, Chrome extension, and bookmarks) must continue to resolve identically.
- **No rewriting business logic inside feature pages** (`Leads.tsx`, `Signals.tsx`, `Funnels.tsx`, `Training.tsx`, `Calls.tsx`, `Mailbox.tsx`, `Settings.tsx`). Feature pages get upgraded automatically via shared CSS design tokens and base classes in `src/index.css` plus targeted polish CSS — keeping merge conflicts with Track 2 near zero.
- **No adding heavy CSS frameworks** (stay on plain CSS + Lucide icons per `AGENTS.md`).

## Constraints & Invariants

- Stack: React 19, TypeScript strict mode, Vite 8, plain CSS, Lucide icons.
- Role access UI rules:
  - Researchers only see projects they are assigned to in the top-right project switcher (driven by the existing `GET /api/projects` response).
  - *Mailbox* only appears in the sidebar for `user.role === 'admin'`.
  - *New project* action in the switcher only appears for `user.role === 'admin'`.
- Preserve `<AnalysisIndicator />`, `<Notifications />`, `<AccountMenu />`, and build identity (`shortBuild(build)`) in the shell.
- **Worktree isolation:** Do not modify Track 2's server files or feature pages (`Signals.tsx`, `SignalSources.tsx`, `ExtensionCapture.tsx`). Own `src/App.tsx`, `src/ProjectSwitcher.tsx` (new), `src/ProjectSwitcher.css` (new), `src/Shell.tsx`, `src/Shell.css`, `src/AccountMenu.tsx`, `src/AccountMenu.css`, `src/index.css`, and targeted component stylesheets where dark-green/olive colors were hardcoded.

## Approaches Considered

### Approach 5A — Light Canvas + Top-Right Project Switcher + Merged Collapsible Sidebar (Picked)

- **Top bar:** Breadcrumb on the left; **Project Switcher dropdown**, Analysis indicator, Notifications, and Account menu on the top right. Switching projects keeps the user on the same view (e.g., switching from Project A's *Lead research* lands directly on Project B's *Lead research*, or falls back to *Overview* if currently on *All projects* or *Settings*).
- **Single common sidebar:** Clean collapsible parent groups for the active project, plus fixed *All projects* and *Workspace settings* links. Zero repeated project menus.
- **Light, confident design system:** CSS custom properties in `src/index.css` replacing dark forest-green & olive hex values across the app shell, panels, tables, inputs, buttons, badges, and dialogs.
- *Trade-off:* Preserves at-a-glance badges (like `Review queue [12]`), avoids touching feature-page headers, and keeps Track 5 cleanly isolated from Track 2's worktree.

### Approach 5B — Flat 4-Item Sidebar + In-Page Horizontal Sub-Tabs

- Only 4 top-level sidebar items (*Overview*, *Prospecting*, *Outreach*, *Knowledge*) with horizontal sub-tabs rendered inside each feature page.
- *Trade-off:* Hides sub-page badges behind an extra click and requires editing every feature page's header (creating heavy merge conflicts with Track 2 and future tracks).

**Decision:** Approach 5A, confirmed by the user.

---

## Detailed Design

### 1. Top-Right Project Switcher (`src/ProjectSwitcher.tsx` + `src/ProjectSwitcher.css`)

- Placement: Inside `.topbar-right` in `src/App.tsx`, positioned as the primary left-most control of the top-right cluster (next to `<AnalysisIndicator />`, `<Notifications />`, `<AccountMenu />`), visible whenever at least one project exists (or showing *"No projects"* / *"+ New project"* for admins when empty).
- Trigger button:
  - Displays a subtle project indicator dot + active project name (e.g., `Sintertechnik`) or `"Select project"` when on Workspace-level pages with no selection, plus a `ChevronDown` icon.
  - Accessible dropdown (`aria-haspopup="listbox"` / `role="menu"`, Escape to close, click-outside to close, keyboard ArrowUp/ArrowDown/Enter navigation, matching `AccountMenu.tsx` patterns).
- Dropdown contents:
  - Search input (shown automatically when `projects.length > 5`) filtering projects by name client-side.
  - Project list: each item shows project name, quick status dot / qualified & lead count pill (`12 / 48`), and a checkmark on the currently selected project.
  - Selecting a project:
    - Updates `selected` project ID and persists it in `localStorage` under `innovista_selected_project:<user.id>` (*Builder call*: user-scoped persistence, validated against the signed-in user's `GET /api/projects` response on load/reload and cleared on sign-out so switching accounts never selects an unassigned project; navigating to `#projects` or `#settings` keeps the remembered `selected` project instead of wiping it to `null`).
    - If currently on a project-scoped view (`overview`, `leads`, `review`, `signals`, `calls`, `funnels`, `mailbox`, `training`, `activity`), stays on that **same view** for the new project (clearing any open `leadId` so we don't try to load Project A's lead ID in Project B!).
    - If currently on `projects` or `settings`, navigates to `#projects/<newId>/overview`.
  - Footer actions in dropdown:
    - **"All projects"** link (navigates to `#projects`, shows total count).
    - **"+ New project"** button (admin-only, opens the existing Create Project modal).

### 2. Common Merged Sidebar Navigation (`src/App.tsx`, `src/Shell.css`)

- Remove the repeated `projects.map(...)` expanded sub-nav list from the sidebar completely.
- Sidebar structure:
  1. **Brand header** (`Innovista Research AI` logo + compact subtitle).
  2. **Active Project Navigation** (shown whenever a `project` is selected; if on `projects` or `settings` with a remembered `selected` project, still shows the active project's nav under a clear subtle label like `PROJECT · Sintertechnik` so switching back is one click; if no projects exist, shows a clean empty hint):
     - **Overview** (`overview`, `LayoutGrid`) — standalone top item.
     - **Prospecting** (collapsible parent group, expanded by default):
       - **Lead research** (`leads`, `ScanLine`)
       - **Review queue** (`review`, `ShieldCheck`, with live `project.review_count` pill when `> 0`)
       - **Signals** (`signals`, `Radio`, with `<NewBadge feature="signals" />`)
     - **Outreach** (collapsible parent group, expanded by default):
       - **Calls** (`calls`, `PhoneCall`)
       - **Email funnels** (`funnels`, `GitBranch`)
       - **Mailbox** (`mailbox`, `Mail`, **admin-only**)
     - **Knowledge** (collapsible parent group, expanded by default):
       - **Training library** (`training`, `BookOpen`, subtle dot/pill if training needs review)
       - **Research history** (`activity`, `History`)
  3. **Workspace Section** (separated by subtle hairline divider):
     - **All projects** (`projects`, `FolderOpen`, with `projects.length` count)
     - **Workspace settings** (`settings`, `Settings`)
  4. **Sidebar footer:** Compact `<AccountMenu variant="sidebar" />` + subtle build identity (`shortBuild(build)`).
- Collapsible parent groups:
  - Clicking a parent header expands/collapses its children (state persisted in `localStorage` under `innovista_nav_groups`).
  - If the user navigates via deep link to a child inside a collapsed group, that group auto-expands so the active item is always visible.
  - When collapsed, if any child has an active state or `review_count > 0`, the parent header shows a subtle indicator dot/count.

### 3. Light, High-Confidence UI Template (`src/index.css`, `src/Shell.css`, `src/AccountMenu.css`, `src/Login.css`, component CSS cleanup)

#### Color & Surface Token System (`:root` in `src/index.css`)
Replace the dark forest-green & muddy olive palette with a crisp, airy, modern enterprise light theme (keeping existing variable names `--ink`, `--muted`, `--green`, `--line`, `--pale`, `--forest`, `--accent` mapped cleanly so zero existing stylesheets break, plus adding clean semantic tokens):
- **Canvas background:** `#f8fafc` (clean cool alabaster, replacing `#f6f7f3`)
- **Card / Panel / Sidebar / Topbar surface:** `#ffffff`
- **Subtle tinted surface (`--surface-subtle` / `--pale`):** `#f1f5f9` (tables headers, subtle pills, secondary hovers) and `#ecfdf5` / `#f0fdfa` for positive/active highlights
- **Hairline borders (`--line`):** `#e2e8f0` (stronger border `#cbd5e1` on hover/inputs)
- **Primary ink (`--ink` / `--forest`):** `#0f172a` (crisp slate-900 for headings & body)
- **Secondary ink:** `#334155` (slate-700)
- **Muted ink (`--muted`):** `#64748b` (slate-500, >= 4.6:1 contrast on `#ffffff`)
- **Primary brand accent (`--green` / `--brand`):** `#0f766e` (confident deep teal-emerald; hover `#115e59`; light wash `--accent` `#ccfbf1` / `#f0fdfa` with `#0f766e` text)
- **Semantic status tokens:**
  - Success / Qualified: `#047857` on `#ecfdf5` border `#a7f3d0`
  - Warning / Needs review: `#b45309` on `#fffbeb` border `#fde68a`
  - Danger / Excluded / Error: `#b91c1c` on `#fef2f2` border `#fecaca`
  - Info / Neutral: `#1d4ed8` on `#eff6ff` border `#bfdbfe`

#### Key Visual Upgrades
- **Light sidebar:** White `#ffffff` background, `1px solid #e2e8f0` right border, crisp slate text, subtle `#f0fdfa` active item highlight with `#0f766e` text & left accent indicator — eliminating the heavy dark-green column.
- **Clean topbar:** White `#ffffff` surface with `1px solid #e2e8f0` bottom border, subtle shadow on scroll, remove visual clutter (keep breadcrumb crisp on left; move `<HeaderQuote />` off the crowded topbar or make it an unobtrusive subtle sub-element only on wide screens when space permits — **decision: remove `<HeaderQuote />` from the topbar** so the topbar stays focused, clean, and roomy for Breadcrumb + Project Switcher + Analysis + Notifications + Account).
- **Cards, stats, tables & forms:** Crisp `1px solid #e2e8f0` borders, subtle `0 1px 2px rgba(15, 23, 42, 0.04)` elevation, `10px–12px` radius, clean focus rings (`0 0 0 3px rgba(15, 118, 110, 0.16)`), refined button hierarchy (solid `#0f766e` primary, crisp white bordered secondary, subtle ghost tertiary), clean table rows with airy padding and soft hover `#f8fafc`.
- **Login page (`src/Login.css`) & brand mark (*Builder call*):**
  - Refresh `public/branding/innovista.svg` (monogram + rounded badge) from lime/forest green to crisp deep teal (`#0f766e` / `#f0fdfa` or `#ffffff` on `#0f766e`) and update `index.html`'s `<meta name="theme-color">` to `#ffffff` (or `#0f766e`) so the brand mark harmonizes with the new light sidebar and favicon.
  - Convert `.login-story` (the left hero panel on the Sign-In page) from dark forest-green (`#1b3026`) to an airy light cool-slate/soft-teal surface (`linear-gradient(160deg, #f0fdfa 0%, #f8fafc 60%, #eef2ff 100%)` with crisp `#0f172a` headline, `#334155` copy, `#0f766e` feature icons, and a subtle `1px solid #e2e8f0` divider) so the entire application — starting at sign-in — feels light, clean, and cohesive.
- **Full legacy hex sweep across non-Track-2 stylesheets (*Builder call*):** Replace hardcoded olive, sage, and dark forest-green hex colors (`#192e26`, `#25352e`, `#315a3f`, `#304e36`, `#213e27`, `#4c6a3d`, `#f6f7f3`, `#d3eaa5`, `#ecf2e4`, `#f0f3eb`, `#dfeacb`, `#edf4e5`, `#f5f7f0`, `#dfe4d9`, `#65755b`, etc.) with semantic CSS variables across `src/index.css` AND all non-Track-2 `src/*.css` files (`Shell.css`, `AccountMenu.css`, `Login.css`, `ProjectLibrary.css`, `LeadFilters.css`, `LeadInsight.css`, `TrainingInsight.css`, `CallStatus.css`, `ResearchLog.css`, `Funnels.css`, `LeadImport.css`, `EmailComposer.css`, etc.) — leaving only `Signals.css` and `ExtensionSettings.css` untouched so Track 2 merges with zero CSS conflicts (and doing a 2-minute harmonization pass on those two after both tracks merge if needed).

### 4. Responsive & Mobile Behavior
- Mobile (`<= 900px`): Sidebar continues to slide in as a light drawer with scrim; Project Switcher stays compact in the topbar (truncating long project names cleanly with `max-width` + ellipsis) so switching projects works smoothly on narrow viewports too.

---

## Testing Strategy

- *Builder call (zero new dependencies):* Keep `package.json` untouched (no `jsdom` / `vitest` / `@testing-library` additions, avoiding `package-lock.json` merge conflicts with Track 2 and keeping `npm audit` clean). Extract pure, CSS-free TypeScript navigation & switcher logic into `shared/project-nav.ts` (project filtering, keyboard index cycling, route-preserving project switch + `leadId` clearing, admin/researcher visibility rules, collapsible nav-group state + deep-link auto-expand, and user-scoped `localStorage` validation) and cover it with comprehensive `node:test` unit tests in `tests/project-nav.test.ts`.
- Run full `npm run check` (`lint`, `test`, `build`) to confirm zero TypeScript, test, or CSS bundle regressions.
- Verify rendered UI visually (light theme contrast, mobile drawer, project switcher dropdown, login page, and all major views).

## Left to the Builder

- Exact pixel tuning of shadows, spacing, and typography scale within the specified light slate + deep teal-emerald palette.
- Cleaning up any leftover unused CSS selectors from the removed per-project sidebar tree (`.sidebar-projects`, `.project-nav-group`, `.all-projects-row`).
