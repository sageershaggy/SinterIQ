import { InfoTip, TipButton } from '../ui/InfoTip';
import { Search, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export interface Thread {
  id: string;
  title: string;
  updated_at?: string;
}

export interface Threads {
  threads: Thread[];
  next_before: string | null;
}

export type ThreadGroup = 'Today' | 'Yesterday' | 'This week' | 'Older';
const ORDER: ThreadGroup[] = ['Today', 'Yesterday', 'This week', 'Older'];

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Groups conversations by the local day they were last used, newest group first. */
export function groupThreads(threads: readonly Thread[], now: Date = new Date()) {
  const today = startOfDay(now);
  const day = 86_400_000;
  const groups = new Map<ThreadGroup, Thread[]>();
  for (const thread of threads) {
    const at = thread.updated_at ? Date.parse(thread.updated_at) : NaN;
    const started = Number.isNaN(at) ? null : startOfDay(new Date(at));
    const group: ThreadGroup =
      started === null
        ? 'Older'
        : started >= today
          ? 'Today'
          : started >= today - day
            ? 'Yesterday'
            : started >= today - 6 * day
              ? 'This week'
              : 'Older';
    groups.set(group, [...(groups.get(group) ?? []), thread]);
  }
  return ORDER.filter((name) => groups.has(name)).map((name) => ({
    name,
    threads: groups.get(name)!,
  }));
}

const UNDO_MS = 6_000;

export function ThreadList({
  threads,
  next_before,
  busy,
  open,
  remove,
  older,
}: Threads & {
  busy: boolean;
  open: (id: string) => void;
  remove: (id: string) => void;
  older: (cursor: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [deleting, setDeleting] = useState<Thread | null>(null);
  const live = useRef({ busy, remove, deleting });
  live.current = { busy, remove, deleting };

  // Delete waits a few seconds so Undo can keep the conversation. It goes through once the
  // list is not busy, and also when the list closes before the time is up. Opening another
  // conversation waits until then, because the chat runs one request at a time.
  useEffect(() => {
    if (!deleting) return;
    let timer = window.setTimeout(function commit() {
      if (live.current.busy) {
        timer = window.setTimeout(commit, 500);
        return;
      }
      live.current.deleting = null;
      setDeleting(null);
      live.current.remove(deleting.id);
    }, UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [deleting]);
  useEffect(
    () => () => {
      if (live.current.deleting) live.current.remove(live.current.deleting.id);
    },
    [],
  );

  const needle = query.trim().toLocaleLowerCase();
  const shown = threads.filter(
    (thread) =>
      thread.id !== deleting?.id && (!needle || thread.title.toLocaleLowerCase().includes(needle)),
  );
  const groups = groupThreads(shown);

  return (
    <section className="assistant-threads" aria-label="Conversations">
      {threads.length > 0 && (
        <div className="assistant-row">
          <label className="assistant-threads-search">
            <Search size={14} aria-hidden="true" />
            <span className="visually-hidden">Search conversations</span>
            <input
              type="search"
              placeholder="Search conversations"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <InfoTip id="assistant.threads" label="About conversations" />
        </div>
      )}
      {!threads.length && <p className="assistant-threads-empty">No conversations yet.</p>}
      {threads.length > 0 && !shown.length && needle && (
        <p className="assistant-threads-empty">No conversations match “{query.trim()}”.</p>
      )}
      {groups.map((group) => (
        <div
          key={group.name}
          role="group"
          aria-label={group.name}
          className="assistant-threads-group"
        >
          <h3>{group.name}</h3>
          <ul>
            {group.threads.map(({ id, title }) => (
              <li key={id} className="assistant-thread">
                <TipButton
                  tip="Open this saved conversation."
                  type="button"
                  className="assistant-thread-open"
                  disabled={busy || !!deleting}
                  onClick={() => open(id)}
                >
                  {title}
                </TipButton>
                <button
                  type="button"
                  className="assistant-thread-delete"
                  aria-label={`Delete ${title}`}
                  disabled={busy || !!deleting}
                  onClick={() => setDeleting({ id, title })}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {next_before && (
        <button
          type="button"
          className="text-button"
          disabled={busy || !!deleting}
          onClick={() => older(next_before)}
        >
          Older conversations
        </button>
      )}
      <div className="assistant-undo-toast" role="status">
        {deleting && (
          <>
            <span>Conversation deleted.</span>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                live.current.deleting = null;
                setDeleting(null);
              }}
            >
              Undo
            </button>
          </>
        )}
      </div>
    </section>
  );
}
