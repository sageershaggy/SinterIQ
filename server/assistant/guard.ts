import type { DB } from '../database';
import { HttpError } from '../validation';
import { liveAccess } from './access';
import { readToolSettings } from './settings';

export type GuardCode = 'workspace_off' | 'project_off' | 'person_blocked';

const messages: Record<GuardCode, string> = {
  workspace_off: 'Assistant tools are off for this workspace.',
  project_off: 'Assistant tools are off for this project.',
  person_blocked: 'You cannot use Assistant tools in this project.',
};

export function sendEnabled(db: DB, projectId: number) {
  return readToolSettings(db, projectId).assistant_send_enabled;
}
export function requireSendEnabled(db: DB, projectId: number) {
  if (!sendEnabled(db, projectId))
    throw new HttpError(403, 'Sending from Ask IMT is switched off for this project.');
}

export function toolsEnabled(
  db: DB,
  projectId: number,
  accountId: number,
): { ok: true } | { ok: false; code: GuardCode } {
  if (process.env.ASSISTANT_TOOLS === 'off') return { ok: false, code: 'workspace_off' };
  if (readToolSettings(db, projectId).off) return { ok: false, code: 'project_off' };
  if (
    db
      .prepare('SELECT 1 FROM assistant_blocked WHERE project_id=? AND account_id=?')
      .get(projectId, accountId)
  )
    return { ok: false, code: 'person_blocked' };
  return { ok: true };
}

// The caller loads the plan in start.projectId. Cancel uses liveAccess alone.
export function executionGuard(
  db: DB,
  start: Parameters<typeof liveAccess>[1],
  { planAccountId }: { planAccountId?: number } = {},
): ReturnType<typeof liveAccess> {
  const check = liveAccess(db, start);
  return () => {
    const current = check();
    const state = toolsEnabled(db, current.project.id, current.user.id);
    if (!state.ok)
      throw Object.assign(new HttpError(403, messages[state.code]), { code: state.code });
    if (planAccountId !== undefined && planAccountId !== current.user.id)
      throw Object.assign(new HttpError(403, 'This plan belongs to another person.'), {
        code: 'plan_owner_mismatch',
      });
    return current;
  };
}
