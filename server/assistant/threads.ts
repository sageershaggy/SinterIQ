import { salesResponse } from '../contact-responses';
import { threadState } from './followups';
import { engineText } from './card-input';
import type { User } from '../../shared/types';
import type { DB } from '../database';
import { HttpError, positiveId } from '../validation';
import { statusOf, threadActions, type Saved } from './actions';
import { builderOrSendRequest } from './intent';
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
  feedback_rating: 'up' | 'down' | null;
  feedback_reason: string | null;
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
      `SELECT m.id,m.author,m.content,m.skill,m.tools_json,m.links_json,m.created_at,
              f.rating AS feedback_rating,f.reason AS feedback_reason
       FROM assistant_messages m
       LEFT JOIN assistant_feedback f
         ON f.project_id=m.project_id AND f.message_id=m.id AND f.account_id=?
       WHERE m.project_id=? AND m.thread_id=? AND (? IS NULL OR m.id<?)
       ORDER BY m.id DESC LIMIT 51`,
    )
    .all(user.id, projectId, id, cursor, cursor) as Message[];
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
  const { state } = threadState(db, projectId, user, id, clock());
  const pending = db
    .prepare(
      `SELECT client_turn_id,message_id,pending_json FROM assistant_turns
    WHERE project_id=? AND account_id=? AND role=? AND thread_id=? AND pending_json IS NOT NULL
    ORDER BY message_id DESC LIMIT 1`,
    )
    .get(projectId, user.id, user.role, id) as
    { client_turn_id: string; message_id: number; pending_json: string } | undefined;
  const messages = rows
    .reverse()
    .map(({ tools_json, links_json, feedback_rating, feedback_reason, ...message }) => {
      const targets = JSON.parse(links_json) as LinkTarget[];
      const links = targets.flatMap(({ view, company_id, company_created_at }) => {
        if (view !== 'leads' || !company_id || !company_created_at) return [];
        const name = company.get(projectId, company_id, company_created_at);
        const label = user.role === 'sales' ? salesResponse(db, projectId, name, company_id) : name;
        return typeof label === 'string'
          ? [{ label, href: `#projects/${projectId}/leads/${company_id}/profile` }]
          : [];
      });
      return {
        ...message,
        ...(pending?.message_id === message.id && {
          retry: { client_turn_id: pending.client_turn_id, ...JSON.parse(pending.pending_json) },
        }),
        ...(state.last_results?.message_id === message.id &&
          state.last_results.rows[0]?.kind !== 'company' && { results: state.last_results.rows }),
        ...(state.pending_question?.message_id === message.id && {
          question: state.pending_question.choice,
        }),
        ...(state.pending_offer?.message_id === message.id && {
          suggested_request: state.pending_offer.reason,
        }),
        tools: JSON.parse(tools_json) as string[],
        links,
        action: actions.get(message.id) ?? null,
        feedback: feedback_rating
          ? { rating: feedback_rating, reason: feedback_reason ?? null }
          : null,
      };
    });
  return { thread, messages, next_before: more ? messages[0].id : null };
}

const outcomes = {
  waiting: 'waiting for Confirm',
  processing: 'processing',
  failed: 'failed',
  done: 'confirmed',
  undone: 'undone',
  cancelled: 'cancelled',
  expired: 'expired',
};

// The caller supplies an owned thread. Stop at the first change even if an older config matches.
export function historyFor(
  db: DB,
  thread: { id: string; project_id: number },
  configKey: string,
  now: number,
): ChatMessage[] {
  const rows = db
    .prepare(
      `SELECT m.author,m.content,m.config_key,m.skill,a.kind,a.status,a.expires_at FROM assistant_messages m
       LEFT JOIN assistant_actions a ON a.project_id=m.project_id AND a.message_id=m.id
       WHERE m.project_id=? AND m.thread_id=? AND NOT EXISTS (SELECT 1 FROM assistant_turns t WHERE t.project_id=m.project_id AND t.thread_id=m.thread_id AND t.message_id=m.id AND t.pending_json IS NOT NULL) ORDER BY m.id DESC LIMIT 12`,
    )
    .all(thread.project_id, thread.id) as {
    author: Message['author'];
    skill: string;
    content: string;
    config_key: string;
    kind: string | null;
    status: Saved['status'] | null;
    expires_at: number;
  }[];
  const history: ChatMessage[] = [];
  let remaining = 24_000;
  for (const row of rows) {
    // A brief is authorised for its own turn only, including the person's request.
    if (
      row.config_key !== configKey ||
      row.skill === 'prepare-call' ||
      row.skill === 'why-now' ||
      row.skill === 'training-coach' ||
      row.skill.startsWith('practice-') ||
      row.skill === 'approved-answer' ||
      row.skill === 'email-help'
    )
      break;
    let content = row.author === 'assistant' ? safeText(row.content) : engineText(row.content);
    if (row.author === 'person' && builderOrSendRequest(row.content)) content = safeText(content);
    // Written by code, so the AI knows what the person did with the card.
    if (row.status)
      content += `\n[${row.kind === 'bda' || row.kind === 'sales' ? 'Assignment' : 'Change'}: ${outcomes[statusOf({ status: row.status, expires_at: row.expires_at }, now)]}]`;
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
