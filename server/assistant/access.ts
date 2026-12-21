import type { Request } from 'express';
import { assistantAccessDenied } from '../../shared/project-ai';
import type { Role } from '../../shared/roles';
import type { Project, User } from '../../shared/types';
import type { DB } from '../database';
import { canReach, getProject } from '../lead-query';
import { HttpError, positiveId } from '../validation';

// Project visibility and active account checks must precede this extra permission.
export function assistantAllowed(db: DB, projectId: number, user: Pick<User, 'id' | 'role'>) {
  return (
    user.role === 'admin' ||
    !!db
      .prepare('SELECT 1 FROM assistant_members WHERE project_id=? AND account_id=?')
      .get(projectId, user.id)
  );
}

export function assistantProject(db: DB, req: Request, mode: 'use' | 'preview' | 'status' = 'use') {
  const project = getProject(db, positiveId(req.params.projectId), req.user);
  if (mode === 'preview' && req.viewAs && !canReach(db, req.viewAs, project.id))
    throw new HttpError(404, 'Project not found.');
  if (project.archived_at) throw new HttpError(409, 'This project is archived. Restore it first.');
  if (req.viewAs && mode !== 'preview')
    throw new HttpError(403, 'Chat is unavailable while viewing as someone else.');
  // Status reports a denial as data so the panel can explain it.
  if (mode !== 'status' && !assistantAllowed(db, project.id, req.viewAs ?? req.user))
    throw new HttpError(403, assistantAccessDenied);
  return project;
}

export class AccessChanged extends HttpError {
  constructor() {
    super(409, 'Your access changed. Reload the page.');
  }
}

export function liveAccess(
  db: DB,
  start: { sessionHash: string; accountId: number; role: Role; projectId: number },
): () => { user: User; project: Project } {
  const { sessionHash, accountId, role, projectId } = start;
  const session = db.prepare(`
    SELECT a.id,a.username,a.name,a.role
    FROM sessions s JOIN accounts a ON a.id=s.account_id
    WHERE s.token_hash=? AND a.id=? AND a.role=? AND s.expires_at>?
      AND a.active=1 AND a.removed_at IS NULL AND s.view_as_account_id IS NULL
  `);
  return () => {
    const user = session.get(sessionHash, accountId, role, Date.now()) as User | undefined;
    if (!user) throw new AccessChanged();
    try {
      const project = getProject(db, projectId, user);
      if (project.archived_at || !assistantAllowed(db, projectId, user)) throw new AccessChanged();
      return { user, project };
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) throw new AccessChanged();
      throw error;
    }
  };
}
