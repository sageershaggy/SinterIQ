import { z } from 'zod';
import type { AssistantMember } from '../../shared/project-ai';
import { audit, type DB } from '../database';
import { HttpError } from '../validation';

export function assistantMembers(db: DB, projectId: number): AssistantMember[] {
  const rows = db
    .prepare(
      `
    SELECT a.id, a.name, a.role, am.account_id IS NOT NULL AS listed
    FROM accounts a
    LEFT JOIN project_members m ON m.project_id=? AND m.account_id=a.id
    LEFT JOIN assistant_members am ON am.project_id=? AND am.account_id=a.id
    WHERE a.active=1 AND a.removed_at IS NULL AND (a.role='admin' OR m.account_id IS NOT NULL)
    ORDER BY a.name COLLATE NOCASE, a.id
  `,
    )
    .all(projectId, projectId) as (Omit<AssistantMember, 'allowed'> & { listed: number })[];
  return rows.map(({ listed, ...person }) => ({
    ...person,
    allowed: person.role === 'admin' || !!listed,
  }));
}

const selection = z.strictObject({ account_ids: z.array(z.number().int().positive()) });

export function replaceAssistantMembers(db: DB, projectId: number, body: unknown, actor: string) {
  const ids = new Set(selection.parse(body).account_ids);
  return db
    .transaction(() => {
      const team = assistantMembers(db, projectId);
      for (const person of team) {
        if (person.role === 'admin') ids.delete(person.id);
      }
      const selected = team.filter((person) => ids.has(person.id));
      if (selected.length !== ids.size)
        throw new HttpError(400, 'Choose only active members of this project.');

      const removed = db
        .prepare(
          `
      DELETE FROM assistant_members
      WHERE project_id=? AND account_id NOT IN (SELECT value FROM json_each(?))
    `,
        )
        .run(projectId, JSON.stringify([...ids])).changes;
      const insert = db.prepare(`
      INSERT INTO assistant_members(project_id, account_id, added_by, added_at) VALUES(?,?,?,?)
    `);
      const addedAt = new Date().toISOString();
      const added = selected.filter((person) => !person.allowed);
      for (const person of added) insert.run(projectId, person.id, actor, addedAt);
      audit(db, projectId, actor, 'assistant.members', `Added ${added.length}, removed ${removed}`);
      return assistantMembers(db, projectId);
    })
    .immediate();
}
