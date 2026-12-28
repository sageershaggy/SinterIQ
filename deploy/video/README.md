# Video maker

Turns an approved script and plan into one MP4 at a time. It has no database and no internet, and
keeps narration for reuse until a successful render or 15 minutes of inactivity. A 73 second video took under 4 minutes on 2 processors.

The same authenticated worker accepts Flow kits on `POST /flow`. It uses FFprobe and
FFmpeg with libass and DejaVu Sans. No browser, voice model or Python runs for these
jobs. The four uploads are temporary in the worker. The app keeps the originals and
finished MP4 in its private `intro-videos` directory. The worker image includes the
approved Innovista logo and music bed from the Active Auto project.

## Install

1. `docker network create --internal imt-video-prod` (the production app joins it, so it must exist first).
2. Copy `deploy/video`, `services/video`, `shared/drawing.ts`, `shared/intro-video-limits.ts`, `shared/flow-kit.ts` and `shared/flow-timing.ts` to `/srv/imt-video/repo`, keeping the folders.
3. Put `VIDEO_TOKEN=<64 hex characters>` in `/srv/imt-video/.env` (mode 600).
4. From `deploy/video`: `docker compose --env-file /srv/imt-video/.env up -d --build`
5. Write `video-service.json` in the app's data folder, owned by the app's user, mode 600:
   `{"url":"http://imt-video:8792","token":"..."}`

`IMT_VIDEO_URL` and `IMT_VIDEO_TOKEN` replace that file when they are set. Without either, the page
says that video making is not set up.
