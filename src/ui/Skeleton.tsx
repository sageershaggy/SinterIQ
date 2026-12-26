/** Grey shapes in the layout of what is loading. CSS shows them only after 0.3 seconds. */
export function Skeleton({
  text,
  rows = 6,
  shape = 'rows',
}: {
  /** What is loading, for screen readers. */
  text: string;
  rows?: number;
  /** Rows of a list, the columns of a board, or lines of text. */
  shape?: 'rows' | 'cards' | 'lines';
}) {
  return (
    <div className={'skeleton skeleton-' + shape} role="status">
      <span className="visually-hidden">{text}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton-item" aria-hidden="true" key={i}>
          <i />
          <i />
          {shape !== 'lines' && <i />}
          {shape !== 'lines' && <i />}
        </div>
      ))}
    </div>
  );
}

/** A thin line above content that is already on screen while a fresh copy loads. */
export function RefreshLine({ active }: { active: boolean }) {
  return active ? (
    <div className="refresh-line" role="status">
      <span className="visually-hidden">Refreshing…</span>
    </div>
  ) : null;
}
