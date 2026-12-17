import type { User } from '../../shared/types';
import type { DB } from '../database';
import { HttpError, positiveId } from '../validation';
import { threadActions } from './actions';
import { safeText } from './projections';
import type { ChatMessage, LinkTarget } from './types';

interface Thread {
  id: string;
  project_id: number;
  title: string;
  created_at: string;
  updated_at: string;
}

interface Message {
  id: number;
  author: 'person' | 'assistant';
  content: string;
  skill: string;
  tools_json: string;
  links_json: string;
  created_at: string;
}

export function ownedThread(db: DB, projectId: number, user: User, id: string): Thread {
  const thread = db
    .prepare(
      `SELECT id,project_id,title,created_at,updated_at FROM assistant_threads
       WHERE project_id=? AND account_id=? AND role=? AND id=?`,
    )
    .get(projectId, user.id, user.role, id) as Thread | undefined;
  if (!thread) throw new HttpError(404, 'Conversation not found.');
  return thread;
}

export function listThreads(db: DB, projectId: number, user: User, before: unknown) {
  if (before !== undefined && typeof before !== 'string')
    throw new HttpError(400, 'Invalid conversation ID.');
  // The UUID breaks ties when two conversations were updated at the same time.
  const cursor = before ? ownedThread(db, projectId, user, before) : null;
  const threads = db
    .prepare(
      `SELECT id,project_id,title,created_at,updated_at FROM assistant_threads
       WHERE project_id=? AND account_id=? AND role=?
         AND (? IS NULL OR (updated_at,id)<(?,?))
       ORDER BY updated_at DESC,id DESC LIMIT 21`,
    )
    .all(
      projectId,
      user.id,
      user.role,
      cursor?.id ?? null,
      cursor?.updated_at ?? null,
      cursor?.id ?? null,
    ) as Thread[];
  const more = threads.length > 20;
  if (more) threads.pop();
  return { threads, next_before: more ? threads.at(-1)!.id : null };
}

export function deleteThread(db: DB, projectId: number, user: User, id: string) {
  const result = db
    .prepare(
      'DELETE FROM assistant_threads WHERE project_id=? AND account_id=? AND role=? AND id=?',
    )
    .run(projectId, user.id, user.role, id);
  if (!result.changes) throw new HttpError(404, 'Conversation not found.');
}

export function linksJson(links: LinkTarget[]): string {
  return JSON.stringify(
    links.map(({ view, company_id, company_created_at }) => ({
      view,
      company_id,
      company_created_at,
    })),
  );
}

export function readThread(
  db: DB,
  projectId: number,
  user: User,
  id: string,
  before: unknown,
  clock: () => number = Date.now,
) {
  const thread = ownedThread(db, projectId, user, id);
  const cursor = before === undefined ? null : positiveId(before);
  const rows = db
    .prepare(
      `SELECT id,author,content,skill,tools_json,links_json,created_at FROM assistant_messages
       WHERE project_id=? AND thread_id=? AND (? IS NULL OR id<?)
       ORDER BY id DESC LIMIT 51`,
    )
    .all(projectId, id, cursor, cursor) as Message[];
  const more = rows.length > 50;
  if (more) rows.pop();
  const actions = threadActions(
    db,
    projectId,
    user,
    id,
    rows.map((row) => row.id),
    clock(),
  );
  const company = db
    .prepare('SELECT name FROM leads WHERE project_id=? AND id=? AND created_at=?')
    .pluck();
  const messages = rows.reverse().map(({ tools_json, links_json, ...message }) => {
    const targets = JSON.parse(links_json) as LinkTarget[];
    const links = targets.flatMap(({ view, company_id, company_created_at }) => {
      if (view !== 'leads' || !company_id || !company_created_at) return [];
      const label = company.get(projectId, company_id, company_created_at);
      return typeof label === 'string'
        ? [{ label, href: `#projects/${projectId}/leads/${company_id}/profile` }]
        : [];
    });
    return {
      ...message,
      tools: JSON.parse(tools_json) as string[],
      links,
      action: actions.get(message.id) ?? null,
    };
  });
  return { thread, messages, next_before: more ? messages[0].id : null };
}

// The caller supplies an owned thread. Stop at the first change even if an older config matches.
export function historyFor(
  db: DB,
  thread: { id: string; project_id: number },
  configKey: string,
): ChatMessage[] {
  const rows = db
    .prepare(
      `SELECT author,content,config_key FROM assistant_messages
       WHERE project_id=? AND thread_id=? ORDER BY id DESC LIMIT 12`,
    )
    .all(thread.project_id, thread.id) as {
    author: Message['author'];
    content: string;
    config_key: string;
  }[];
  const history: ChatMessage[] = [];
  let remaining = 24_000;
  for (const row of rows) {
    if (row.config_key !== configKey) break;
    const content = row.author === 'assistant' ? safeText(row.content) : row.content;
    if (content.length > remaining) break;
    remaining -= content.length;
    history.push(
      row.author === 'assistant'
        ? { role: 'assistant', content, tool_calls: [] }
        : { role: 'user', content },
    );
  }
  return history.reverse();
}
