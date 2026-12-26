import type { Project, User } from '../shared/types';
import { audit, now, type DB } from './database';
import { canReach } from './lead-query';
import { advanceStage } from './stages';
import { HttpError } from './validation';
import { notifyLead, notifyLeadAssignment } from './workspace';

/** Verifies an active account exists and can already reach the project (never widens access). */
export function assertAssignee(db: DB, project: Project, accountId: number) {
  const account = db
    .prepare('SELECT id,name,role,active,removed_at FROM accounts WHERE id=?')
    .get(accountId) as
    | { id: number; name: string; role: User['role']; active: number; removed_at: string | null }
    | undefined;
  if (!account || !account.active || account.removed_at)
    throw new HttpError(404, 'That team member was not found.');
  if (account.role === 'sales')
    throw new HttpError(400, 'Sales people take companies from Sales leads, not by assignment.');
  if (!canReach(db, { ...account, username: '' } as User, project.id))
    throw new HttpError(
      400,
      account.name + ' is not assigned to this project. Grant project access first.',
    );
  return account;
}

/**
 * Assignment hands a lead to one person in the project. Only accounts that can already
 * reach the project may be assigned, so assignment never widens access.
 */
export function applyAssignment(
  db: DB,
  project: Project,
  ids: number[],
  accountId: number | null,
  user: User,
  opts?: { skipAudit?: boolean; skipNotice?: boolean; requireAll?: boolean },
) {
  if (user.role === 'sales') throw new HttpError(403, 'Sales does not assign companies.');
  if (user.role !== 'admin' && accountId !== null && accountId !== user.id)
    throw new HttpError(403, 'Only an administrator can reassign a lead someone else owns.');
  const targetAccount = accountId !== null ? assertAssignee(db, project, accountId) : null;
  const found = db
    .prepare(
      // Look up the selected rowids, even when SQLite estimates a tiny project.
      'SELECT id,name,assigned_to FROM leads NOT INDEXED WHERE project_id=? AND id IN (SELECT value FROM json_each(?))',
    )
    .all(project.id, JSON.stringify(ids)) as Array<{ id: number; name: string; assigned_to: number | null }>;
  if (opts?.requireAll && found.length !== ids.length)
    throw new HttpError(409, 'A company changed during assignment. Try again.');
  if (found.length > 0 && user.role !== 'admin') {
    const taking = accountId === user.id && found.every((l) => l.assigned_to === null);
    const releasing = accountId === null && found.every((l) => l.assigned_to === user.id);
    if (!taking && !releasing)
      throw new HttpError(403, 'Only an administrator can reassign a lead someone else owns.');
  }
  const update = db.prepare(
    'UPDATE leads SET assigned_to=?,assigned_at=?,updated_at=? WHERE id=? AND project_id=?',
  );
  for (const lead of found) {
    const info = update.run(
      accountId,
      accountId === null ? null : now(),
      now(),
      lead.id,
      project.id,
    );
    if (info.changes !== 1)
      throw new HttpError(409, 'A company changed during assignment. Try again.');
    if (accountId !== null) {
      advanceStage(db, { projectId: project.id, leadId: lead.id, to: 'ASSIGNED' });
    }
  }
  if (!opts?.skipNotice && accountId !== null && found.length > 0 && accountId !== user.id) {
    if (found.length === 1)
      notifyLead(
        db,
        project.id,
        found[0].id,
        'assignment',
        found[0].name + ' was assigned to you for calling.',
        accountId,
      );
    else notifyLeadAssignment(db, project, found[0].id, found.length, accountId, user.name);
  }
  if (!opts?.skipAudit) {
    audit(
      db,
      project.id,
      user.name,
      accountId === null ? 'leads.unassigned' : 'leads.assigned',
      found.length + ' lead(s)' + (accountId === null ? ' returned to the pool.' : ' assigned.'),
    );
  }
  return { count: found.length, name: targetAccount?.name ?? null };
}

/** Apply the whole plan inside the caller's transaction. */
export function applyShares(
  db: DB,
  project: Project,
  plan: { leadId: number; accountId: number }[],
  user: User,
) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only a Manager can share companies evenly.');
  const groups = new Map<number, number[]>();
  for (const step of plan) {
    const list = groups.get(step.accountId);
    if (list) list.push(step.leadId);
    else groups.set(step.accountId, [step.leadId]);
  }
  const byPerson: Array<{ account_id: number; name: string; count: number }> = [];
  for (const [accountId, groupIds] of groups) {
    const { count, name } = applyAssignment(db, project, groupIds, accountId, user, {
      skipAudit: true,
      requireAll: true,
    });
    byPerson.push({ account_id: accountId, name: name ?? '', count });
  }
  const total = byPerson.reduce((sum, item) => sum + item.count, 0);
  audit(
    db,
    project.id,
    user.name,
    'leads.assigned',
    total +
      ' lead(s) shared evenly: ' +
      byPerson.map((item) => item.name + ' ' + item.count).join(', ') +
      '.',
  );
  return { assigned: total, by_person: byPerson };
}
