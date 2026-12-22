import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Kept in memory only: a reference lasts until the server restarts, long enough for a follow-up
// such as "complete the first one", and is never stored or exported.
const key = randomBytes(32);

function mac(projectId: number, accountId: number, taskId: number) {
  return createHmac('sha256', key)
    .update(`task:${projectId}:${accountId}:${taskId}`)
    .digest('base64url')
    .slice(0, 22);
}

/**
 * An opaque reference to a task the reader was shown, bound to the project and the person who
 * read it. It lets a follow-up reach the task without a number the person cannot see.
 */
export function taskRef(projectId: number, accountId: number, taskId: number) {
  return 'task-' + Buffer.from(`${taskId}.${mac(projectId, accountId, taskId)}`).toString('base64url');
}

/** The task id behind a reference from this project and person, or null. */
export function readTaskRef(ref: string, projectId: number, accountId: number): number | null {
  const match = /^task-([A-Za-z0-9_-]{1,80})$/.exec(ref);
  if (!match) return null;
  const [id, given] = Buffer.from(match[1], 'base64url').toString('utf8').split('.');
  const taskId = Number(id);
  if (!/^[1-9]\d{0,15}$/.test(id ?? '') || !given) return null;
  const expected = Buffer.from(mac(projectId, accountId, taskId));
  const actual = Buffer.from(given);
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? taskId : null;
}
