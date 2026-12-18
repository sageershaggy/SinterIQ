import { TipButton } from '../ui/InfoTip';
import { Trash2 } from 'lucide-react';

export interface Threads {
  threads: { id: string; title: string }[];
  next_before: string | null;
}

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
  return (
    <div className="assistant-threads">
      {!threads.length && <p>No conversations yet.</p>}
      {threads.map(({ id, title }) => (
        <div key={id} className="assistant-row">
          <TipButton tip="Open this saved conversation." type="button" className="text-button" disabled={busy} onClick={() => open(id)}>
            {title}
          </TipButton>
          <button
            type="button"
            className="icon-button"
            aria-label={`Delete ${title}`}
            disabled={busy}
            onClick={() => {
              if (window.confirm('Delete this conversation? This cannot be undone.')) remove(id);
            }}
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      {next_before && (
        <button
          type="button"
          className="text-button"
          disabled={busy}
          onClick={() => older(next_before)}
        >
          Older conversations
        </button>
      )}
    </div>
  );
}
