# Worker manager

Lets a Manager add and delete Claude workers from Settings, AI workers. It accepts a number from 1 to
4 and can only create or remove `imt-claude-<number>` and its sign-in volume, from the fixed template
in `server.mjs`. Keep that template in step with `deploy/claude/docker-compose.yml`.

## Install

1. `docker network create --internal imt-workers-prod` (the production app joins it, so it must exist first).
2. Copy `deploy/workers` to `/srv/imt-workers/repo/deploy/workers`.
3. Put `WORKER_MANAGER_TOKEN=<64 hex characters>` in `/srv/imt-workers/.env` (mode 600).
4. From the repo folder: `docker compose -f deploy/workers/docker-compose.yml --env-file ../.env up -d --build`
5. Write `worker-manager.json` in the app's data folder, owned by the app's user, mode 600:
   `{"url":"http://imt-workers:8791","token":"..."}`

The image `imt-claude` must exist on the server (deploy/claude/README.md). Without the manager, the
page still pauses workers and sets their numbers; only adding and deleting are off.
