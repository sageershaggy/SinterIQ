# Claude containers for bulk company checks

Two containers, `imt-claude-1` and `imt-claude-2`, each signed in to its own Claude Code account.
IMT gives them companies from bulk checks, beside agy, Codex and the owner's computer. A Manager can
also put them on the fallback list for daily work. Then they do company checks, research and Company
DNA when agy is full or fails. They have no waiting line: a full container answers `busy` at once.
Each runs `JOB_SLOTS` companies at once (8 by default, 12 at most).

## Install

1. `docker network create imt-claude-prod` (the production app joins it, so it must exist first).
2. Copy `deploy/claude` and `scripts/claude-ask.mjs` to `/srv/imt-claude/repo`.
3. Put `CLAUDE_BRIDGE_TOKEN=<64 hex characters>` in `/srv/imt-claude/.env` (mode 600).
4. From the repo folder: `docker compose -f deploy/claude/docker-compose.yml --env-file ../.env up -d --build`
5. Write `claude-containers.json` in the app's data folder, owned by the app's user, mode 600:
   `[{"url":"http://imt-claude-1:8790","token":"..."},{"url":"http://imt-claude-2:8790","token":"..."}]`

## Sign in

`docker exec -it imt-claude-1 claude auth login`, then the same for `imt-claude-2`. The sign-in is
kept in the container's own volume, so it survives restarts and rebuilds. A running bulk job starts
using the account within about a minute.

## Usage

`GET /health` also gives `usage`: percent used and renewal time of the 5-hour and weekly limits, as
Claude last printed them beside an answer. No question is asked for it, so it is empty after a restart
or a new sign-in until the next company is checked. IMT shows it on the AI workers page.

## Pause or remove

`docker stop imt-claude-1` pauses one. Its companies go to the other helpers. Remove the data file
to stop IMT using any of them.
