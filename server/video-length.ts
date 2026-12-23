import { lengthProblem, videoLength, type VideoSeconds } from '../shared/intro-video-limits';
import type { DB } from './database';

export const videoSecondsKey = 'video_seconds';

/** The shortest and longest video the Managers allow, in seconds. */
export function videoSeconds(db: DB): VideoSeconds {
  const raw = db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(videoSecondsKey) as
    string | undefined;
  const [min, max] = (raw ?? '').split('-').map(Number);
  return Number.isInteger(min) && Number.isInteger(max) && !lengthProblem([min, max])
    ? [min, max]
    : videoLength.usual;
}
