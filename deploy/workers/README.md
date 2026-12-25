# Worker manager

Lets a Manager add and delete workers from Settings, AI workers. It accepts a kind, a number and a
token, and can only create or remove these containers with their volumes, from the fixed templates in
`server.mjs`:

| Kind   | Containers                     | Memory | At a time | Network                 |
| ------ | ------------------------------ | ------ | --------- | ----------------------- |
| Claude | `imt-claude-1` to `-5`         | 2560m  | 12        | `imt-claude-prod`       |
| agy    | `imt-agy-2`, `imt-agy-3`       | 1536m  | 4         | `imt-agy-<n>-prod`      |
| Codex  | `imt-codex-2`, `imt-codex-3`   | 1024m  | 2         | `imt-codex-<n>-prod`    |

At most six in all. Each has one CPU at a low priority, so the app goes first. The first `imt-agy` and
`imt-codex` are out of its reach. Keep the templates in step with the compose files in `deploy/claude`,
`deploy/agy` and `deploy/codex`.

## Install

1. `docker network create --internal imt-workers-prod` (the production app joins it, so it must exist first).
2. Copy `deploy/workers` to `/srv/imt-workers/repo/deploy/workers`.
3. Put `WORKER_MANAGER_TOKEN=<64 hex characters>` in `/srv/imt-workers/.env` (mode 600). Add
   `CODEX_MODEL` and `CODEX_TASK_MODELS` with the values `deploy/codex` uses.
4. From the repo folder: `docker compose -f deploy/workers/docker-compose.yml --env-file ../.env up -d --build`
5. Write `worker-manager.json` in the app's data folder, owned by the app's user, mode 600:
   `{"url":"http://imt-workers:8791","token":"..."}`

The image `imt-claude` must exist on the server (deploy/claude/README.md). Without the manager, the
page still pauses workers and sets their numbers; only adding and deleting are off.

## Extra agy and Codex workers

1. Before the app is deployed, create the networks it joins. They are not internal, because the
   workers call Google and OpenAI:
   `for n in agy-2 agy-3 codex-2 codex-3; do docker network create imt-$n-prod; done`
2. Rebuild the images `imt-agy-imt-agy` and `imt-codex-imt-codex` from this version. The page signs a
   worker in through `/imt/login`, which older images do not have. It is on only where
   `PAGE_SIGN_IN=1`, so the first agy and Codex stay as they are.
3. Update this manager, then the app. Any order works: an app that meets an older manager says it has
   to be updated, and an older app still adds Claude workers.
4. Keep the volumes `imt-agy-<n>-home` and `imt-codex-<n>-home` out of backups, like `imt-agy-home`:
   they hold sign-ins.
5. After adding a worker, run `deploy/agy/check-isolation.sh` as usual. It finds added workers itself.

To go back, delete the added workers on the page first, then put the older app and manager back.
`docker network rm` the four networks last, once the app no longer joins them.
