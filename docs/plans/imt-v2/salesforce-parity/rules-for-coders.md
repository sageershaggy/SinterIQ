# Rules for every stream (read first)

Read [README.md](README.md) (the programme and the look-and-feel standard), then AGENTS.md, then your own brief.

## How to work
- Work only in the worktree you are started in, on its branch. Commit when your brief is done, with a clear
  message ending in `Co-Authored-By: <your model name> <noreply@example.com>`. Never push. Never merge other branches.
- Test first. Use the existing test style (`node:test`, `supertest`, `tests/env.ts`). Run your tests with
  `npx tsx --import ./tests/env.ts --test tests/<file>.test.ts`.
- Before you finish: `npm run lint` must be clean, your tests and every existing test you touched must pass,
  and `npm run build` must pass. Put the command output summary in your report.
- Stay in your files. Each brief lists the files you own. Shared files (`server/app.ts`, `server/database.ts` (schema registration), `server/roles.ts` (Sales allowlist, one route at a time), `tests/sales-role.test.ts`,
  `src/App.tsx`, `src/api.ts`, `src/index.css`, `AGENTS.md`) get small additive edits only: register a route,
  import a schema, add a prop. Put new code in new files.
- New tables go in a new `server/<area>-schema.ts` file, added to the schema list, and to the workspace export
  rules (`server/export-projections.ts`): export it or list it in `omittedTables` with a reason.
- Keep every security rule in AGENTS.md: role and project checks on every route, View as is read only,
  archived projects are read only, CSRF header, no secrets or contact data sent to AI unless the rule says so.
- Use plain English in every label, message and guide: short sentences, no jargon.
- New and changed screens follow the "IMT Lightning" standard in README.md and use `src/ui/` components once
  they exist on your branch. If they do not exist yet on your branch, keep the markup simple and semantic so
  the UX stream can restyle it.

## Never
- Never launch a browser (no Playwright, Puppeteer or Chrome). Claude does all browser checks.
- Never call a real AI provider, Google, Microsoft, Slack or any paid API. Use fakes in tests.
- Never read or print `.env`, keys, passwords or files under `data/`.
- Never use git stash, hard resets, pushes, or `--dangerously-bypass-approvals-and-sandbox`.

## Report
At the end write your report to the report file named in your brief: what you built, the files you changed,
the tests you added, the command results, anything you could not finish and why, and every decision you made
that the brief did not settle.
