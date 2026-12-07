# Track 5 — UI/UX Redesign & Shared Project Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the repeated per-project sidebar menus and heavy dark-green theme with a top-right project switcher dropdown, a single merged collapsible sidebar navigation, and a crisp, airy light UI across the entire application.

**Architecture:** Extract all pure navigation, project-switching, role-visibility, and collapsible-group state logic into a CSS-free `shared/project-nav.ts` module tested with Node's `node:test`. Build `src/ProjectSwitcher.tsx` for the top-right header, refactor `src/App.tsx` + `src/Shell.css` to render one shared sidebar, refresh the brand SVG & Sign-In screen, and systematically migrate legacy dark-green/olive hex colors to a light cool-slate + deep teal-emerald token system across `src/index.css` and all non-Track-2 stylesheets.

**Tech Stack:** React 19, TypeScript (strict), Vite 8, plain CSS, Lucide icons, Node built-in `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-07-track5-ui-redesign-design.md`

## Global Constraints

- Zero backend API or database changes.
- Zero new npm dependencies (`package.json` and `package-lock.json` remain untouched).
- Every existing hash URL (`#projects`, `#settings`, `#projects/:id/<view>`, `#projects/:id/leads/:leadId/:tab`, `#projects/:id/review/:leadId/:tab`) continues to resolve identically.
- Role boundaries remain exact: researchers see only assigned projects in the switcher, never see *Mailbox* in the sidebar, and never see *+ New project* in the switcher.
- Worktree isolation: do NOT modify Track 2's server files or `src/Signals.tsx`, `src/SignalSources.tsx`, `src/Signals.css`, `src/ExtensionCapture.tsx`, `src/ExtensionSettings.css`, `src/Leads.tsx`, `src/Settings.tsx`.
- Maintain >= 4.5:1 text contrast, visible focus rings, Escape/keyboard navigation, and responsive mobile drawer (`<= 900px`).

## Review Focus

1. **Account switch / deleted project leak:** Switching from User A to User B in the same browser (or deleting the remembered project) must never keep an unassigned/deleted project ID selected from `localStorage`. (Pinned in Task 1.)
2. **Switching projects while viewing a specific lead:** Switching from Project A while on `#projects/1/leads/42/overview` must navigate to `#projects/2/leads` (clearing `leadId = 42`) rather than trying to load lead 42 in Project 2. (Pinned in Task 1.)
3. **Researcher switching projects while on admin-only view / deep links:** A researcher can never get *Mailbox* rendered in the merged sidebar, and deep-linking to `#projects/2/review` when the *Prospecting* group was collapsed must auto-expand *Prospecting*. (Pinned in Task 1.)
4. **Empty workspace (zero projects):** When `projects` is empty, the top-right switcher shows a clean empty state (and *+ New project* for admins only) and the sidebar shows workspace navigation without crashing or rendering broken project links. (Pinned in Tasks 1 & 2.)
5. **No leftover dark-green/olive patches:** Auditing `src/index.css` and all non-Track-2 `src/*.css` files ensures no muddy olive backgrounds (`#f6f7f3`, `#f0f3eb`, `#ecf2e4`, `#d3eaa5`, `#192e26`, `#25352e`, `#315a3f`) clash against the `#f8fafc` / `#ffffff` light canvas. (Pinned in Tasks 4 & 5.)

---

### Task 1: Pure Navigation, Project Switcher & Persistence State Module

**Files:**
- Create: `shared/project-nav.ts`
- Test: `tests/project-nav.test.ts`

**Interfaces:**
- Produces in `shared/project-nav.ts`:
  - `export type NavGroupId = 'prospecting' | 'outreach' | 'knowledge'`
  - `export interface NavChildItem { id: Exclude<View, 'projects' | 'settings' | 'overview'>; label: string; adminOnly?: boolean; badge?: 'review' | 'signals-new' }`
  - `export interface NavGroup { id: NavGroupId; label: string; items: NavChildItem[] }`
  - `export const projectNavGroups: readonly NavGroup[]`
  - `export function visibleNavGroups(role: 'admin' | 'researcher'): NavGroup[]`
  - `export function groupForView(view: View): NavGroupId | null`
  - `export function ensureGroupExpanded(expanded: Record<NavGroupId, boolean>, view: View): Record<NavGroupId, boolean>`
  - `export function filterProjects<T extends { name: string }>(projects: readonly T[], query: string): T[]`
  - `export function nextMenuIndex(current: number, length: number, key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End'): number`
  - `export function switchProjectHash(nextProjectId: number, currentView: View, role: 'admin' | 'researcher'): string`
  - `export function resolveSelectedProjectId(routeProjectId: number | null, storedProjectId: number | null, projects: ReadonlyArray<{ id: number }>): number | null`
  - `export function selectedProjectStorageKey(userId: number): string`

- [ ] **Step 1: Write the failing test in `tests/project-nav.test.ts`**

Test assertions:
- `visibleNavGroups('admin')` includes `mailbox` under `outreach`; `visibleNavGroups('researcher')` omits `mailbox` while keeping `calls` and `funnels`.
- `ensureGroupExpanded({ prospecting: false, outreach: true, knowledge: true }, 'review')` returns `prospecting: true`.
- `switchProjectHash(7, 'leads', 'admin')` returns `'projects/7/leads'` (no `leadId` carried over); `switchProjectHash(7, 'projects', 'admin')` and `switchProjectHash(7, 'settings', 'admin')` return `'projects/7/overview'`; `switchProjectHash(7, 'mailbox', 'researcher')` falls back to `'projects/7/overview'`.
- `resolveSelectedProjectId(null, 5, [{ id: 2 }, { id: 5 }])` returns `5`; `resolveSelectedProjectId(null, 99, [{ id: 2 }, { id: 5 }])` returns `null` (deleted/unassigned project never selected); `resolveSelectedProjectId(2, 5, [{ id: 2 }, { id: 5 }])` returns `2`; `resolveSelectedProjectId(null, 5, [])` returns `null`.
- `filterProjects` matches case-insensitively and returns all items on blank query; `nextMenuIndex` wraps around cleanly on `ArrowDown`/`ArrowUp` and jumps on `Home`/`End`.
- `selectedProjectStorageKey(12)` returns `'innovista_selected_project:12'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --import ./tests/env.ts --test tests/project-nav.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `shared/project-nav.ts`**

Implement the exported types and pure functions above (import `View` type from `../src/navigation` or move `View` type to `shared/project-nav.ts` and re-export from `src/navigation.ts` so `shared/` never imports from `src/` — **keep `shared/` clean by defining `View` in `shared/project-nav.ts` and re-exporting it in `src/navigation.ts`**).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --import ./tests/env.ts --test tests/project-nav.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add shared/project-nav.ts src/navigation.ts tests/project-nav.test.ts
git commit -m "feat(nav): add pure shared project navigation and switcher state logic"
```

---

### Task 2: Top-Right Project Switcher Component

**Files:**
- Create: `src/ProjectSwitcher.tsx`
- Create: `src/ProjectSwitcher.css`

**Interfaces:**
- Consumes: `Project` (`shared/types.ts`), `filterProjects`, `nextMenuIndex` (`shared/project-nav.ts`).
- Produces: `export function ProjectSwitcher({ projects, selected, admin, onSelect, onAllProjects, onCreateProject }: { projects: Project[]; selected: Project | null; admin: boolean; onSelect: (project: Project) => void; onAllProjects: () => void; onCreateProject: () => void })`.

- [ ] **Step 1: Build `src/ProjectSwitcher.tsx`**

- Trigger button with active project dot + truncated project name (or `"Select project"` / `"No projects"`) + `ChevronDown`.
- Dropdown (`role="menu"`):
  - Search box automatically shown when `projects.length > 5`.
  - List of matching projects with active checkmark, project name, and subtle `qualified / total` lead count pill.
  - Keyboard support (`Escape` closes & returns focus to trigger, `ArrowDown`/`ArrowUp`/`Home`/`End` via `nextMenuIndex`, outside click closes).
  - Footer divider + **All projects** button (with total count) + admin-only **+ New project** button.

- [ ] **Step 2: Style `src/ProjectSwitcher.css`**

- Crisp light dropdown matching the new light design tokens (`--surface`, `--line`, `--ink`, `--muted`, `--brand`, `--accent`), responsive truncation (`max-width: 140px` on `<= 900px`), accessible `:focus-visible` ring.

- [ ] **Step 3: Verify TypeScript compilation**

Run: `npm run lint`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/ProjectSwitcher.tsx src/ProjectSwitcher.css
git commit -m "feat(ui): add top-right ProjectSwitcher dropdown component"
```

---

### Task 3: Single Shared Merged Sidebar & Topbar Refactor in `src/App.tsx`

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/Shell.css`
- Modify: `src/AccountMenu.tsx`
- Modify: `src/AccountMenu.css`

**Interfaces:**
- Consumes: `ProjectSwitcher`, `visibleNavGroups`, `ensureGroupExpanded`, `switchProjectHash`, `resolveSelectedProjectId`, `selectedProjectStorageKey` (`shared/project-nav.ts`).

- [ ] **Step 1: Refactor `src/App.tsx`**

- Remove the repeated per-project `projects.map(...)` sidebar sub-nav tree and `expanded` project-IDs state.
- Add `navGroups` collapsible state persisted in `localStorage` (`innovista_nav_groups`, all 3 groups open by default) and auto-expand the active view's group whenever `view` changes (`ensureGroupExpanded`).
- Persist `selected` project ID per user (`selectedProjectStorageKey(user.id)`) in `localStorage`, validate against `projects` via `resolveSelectedProjectId` (keeping `selected` intact when navigating to `#projects` or `#settings`, and clearing on sign-out).
- Render single common sidebar:
  - Brand header
  - Active project nav (when `project` exists): subtle `PROJECT · {project.name}` caption, standalone `Overview`, then the 3 collapsible parent groups (`Prospecting`, `Outreach`, `Knowledge`) from `visibleNavGroups(user.role)` with live `review_count` badge, `<NewBadge feature="signals" />`, training-needs-review subtle dot, and collapsed indicator when a collapsed group contains the active item or pending reviews.
  - Divider + Workspace section: `All projects` (with count) and `Workspace settings`.
  - Footer: compact `<AccountMenu variant="sidebar" />` + `shortBuild(build)`.
- Refactor topbar:
  - Remove `<HeaderQuote />` from the topbar so the header stays clean and roomy.
  - Place `<ProjectSwitcher />` at the left of `.topbar-right`, alongside `<AnalysisIndicator />`, `<Notifications />`, and `<AccountMenu />`.
  - When a user switches projects via `ProjectSwitcher`, navigate using `switchProjectHash(next.id, view, user.role)` so the current section is preserved and any open `leadId` is cleared.

- [ ] **Step 2: Update `src/Shell.css` and `src/AccountMenu.css` for light sidebar & topbar**

- Light white sidebar (`#ffffff`, `1px solid var(--line)` right border), clean collapsible group headers (`.nav-group-toggle`), crisp active nav highlight (`var(--brand-soft)` fill + `var(--brand)` text + subtle left accent bar), light `<AccountMenu variant="sidebar" />` styling.
- Remove obsolete `.sidebar-projects`, `.project-nav-group`, `.all-projects-row`, `.header-quote` CSS rules.

- [ ] **Step 3: Run `npm run lint && npm test && npm run build`**

Run: `npm run check`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/App.tsx src/Shell.css src/AccountMenu.tsx src/AccountMenu.css
git commit -m "feat(ui): replace repeated project menus with shared grouped sidebar and top-right switcher"
```

---

### Task 4: Brand Mark, Light Sign-In Screen, and Global Light Design System (`src/index.css`)

**Files:**
- Modify: `public/branding/innovista.svg`
- Modify: `index.html`
- Modify: `src/Login.css`
- Modify: `src/index.css`

**Interfaces:**
- Produces in `src/index.css` `:root`: light theme tokens (`--canvas: #f8fafc`, `--surface: #ffffff`, `--surface-subtle: #f1f5f9`, `--ink: #0f172a`, `--ink-secondary: #334155`, `--muted: #64748b`, `--line: #e2e8f0`, `--line-strong: #cbd5e1`, `--green: #0f766e`, `--brand: #0f766e`, `--brand-hover: #115e59`, `--brand-soft: #f0fdfa`, `--accent: #ccfbf1`, `--pale: #f1f5f9`, `--forest: #0f172a`, semantic success/warning/danger/info tokens).

- [ ] **Step 1: Refresh `public/branding/innovista.svg` and `index.html`**

- Update `public/branding/innovista.svg` badge background from `#d1ee9e` to `#0f766e` and monogram/dot from `#213b2d` to `#ffffff` (with `#99f6e4` accent dot) for crisp contrast on white and browser tabs.
- Update `index.html` `<meta name="theme-color" content="#ffffff" />`.

- [ ] **Step 2: Redesign `src/Login.css` (and login rules in `src/index.css`)**

- Convert `.login-story` from dark forest-green (`#1b3026`) to an airy cool-slate/soft-teal light surface (`linear-gradient(160deg, #f0fdfa 0%, #f8fafc 60%, #eef2ff 100%)` with `1px solid var(--line)` right border, `#0f172a` heading, `#334155` copy, `#0f766e` feature icons).
- Update `.login-portals`, form labels, inputs, focus rings, and submit button to use the light design system tokens.

- [ ] **Step 3: Migrate `src/index.css` to the light, high-confidence template**

- Replace `:root` tokens and systematically migrate all legacy dark forest-green & olive hex colors across `src/index.css` (sidebar, topbar, panels, stat cards, tables, buttons, badges, modals/dialogs, inputs, mailbox split view, empty states, toasts) to the clean light slate + deep teal-emerald palette with refined borders, subtle elevation, and crisp hover/focus states.

- [ ] **Step 4: Run `npm run check`**

Run: `npm run check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add public/branding/innovista.svg index.html src/Login.css src/index.css
git commit -m "feat(ui): apply light high-confidence design system, brand mark, and sign-in refresh"
```

---

### Task 5: Full Legacy Olive/Forest-Green Hex Sweep Across Non-Track-2 Component Stylesheets

**Files:**
- Modify: non-Track-2 `src/*.css` files containing legacy olive/dark-green hex colors (including `ProjectLibrary.css`, `LeadFilters.css`, `LeadInsight.css`, `TrainingInsight.css`, `TrainingLibraryStatus.css`, `CallStatus.css`, `Calls.css`, `LeadCalls.css`, `LeadComments.css`, `LeadStatus.css`, `LeadImport.css`, `ResearchLog.css`, `ResearchTrail.css`, `Funnels.css`, `EmailComposer.css`, `EmailTab.css`, `RichEmailEditor.css`, `CompanyFacts.css`, `ContactCampaigns.css`, `CampaignPicker.css`, `ArchiveControls.css`, `ArchiveMenu.css`, `AnalysisIndicator.css`, `Notifications.css`, `AiProviderSettings.css`, `CriteriaTemplates.css`, `DeleteProject.css`, `MailboxStatus.css`, `QualificationJob.css`, `QuickDecision.css`, `WebSearchSetting.css`).
- Explicitly DO NOT touch `src/Signals.css` or `src/ExtensionSettings.css` (owned by Track 2 in Wave 1).

- [ ] **Step 1: Audit remaining legacy hex colors across non-Track-2 `src/*.css`**

Run PowerShell check to list any remaining olive/dark-green hex codes (`#192e26`, `#25352e`, `#315a3f`, `#304e36`, `#213e27`, `#4c6a3d`, `#f6f7f3`, `#d3eaa5`, `#ecf2e4`, `#f0f3eb`, `#dfeacb`, `#edf4e5`, `#f5f7f0`, `#dfe4d9`, `#65755b`, etc.) in `src/*.css` excluding `Signals.css` and `ExtensionSettings.css`.

- [ ] **Step 2: Replace legacy olive/dark-green colors with semantic CSS variables / light palette values**

Map consistently across all audited component CSS files:
- Dark forest inks (`#192e26`, `#25352e`, `#203e25`, `#213e27`, `#284932`, `#1a3023`) -> `var(--ink)` (`#0f172a`) or `var(--ink-secondary)` (`#334155`)
- Olive/sage muted inks (`#546656`, `#50614f`, `#59644f`, `#5f685a`, `#65755b`, `#778078`, `#7a8672`) -> `var(--muted)` (`#64748b`)
- Forest/olive primary greens (`#315a3f`, `#304e36`, `#4c6a3d`, `#65894c`) -> `var(--brand)` (`#0f766e`) or `var(--brand-hover)` (`#115e59`)
- Olive/sage light tints (`#f6f7f3`, `#f5f7f0`, `#fafbf7`, `#f0f3eb`, `#eef2e7`) -> `var(--canvas)` (`#f8fafc`) or `var(--surface-subtle)` (`#f1f5f9`)
- Lime/pale-green highlights (`#d3eaa5`, `#d5e8b2`, `#dfeacb`, `#ecf2e4`, `#edf4e5`) -> `var(--brand-soft)` (`#f0fdfa`) or `var(--accent)` (`#ccfbf1`)
- Olive borders (`#e5e8e0`, `#dfe4d9`, `#e0e6d6`, `#d8e0cd`) -> `var(--line)` (`#e2e8f0`) or `var(--line-strong)` (`#cbd5e1`)

- [ ] **Step 3: Re-run hex audit and full check**

Run: `npm run check`
Expected: PASS cleanly with zero TypeScript, test, or Vite CSS build errors.

- [ ] **Step 4: Commit**

```bash
git add src/*.css
git commit -m "style(ui): harmonize component stylesheets to light slate and teal design tokens"
```
