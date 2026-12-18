import type { ReactNode } from 'react';
export function daysInStage(enteredAt: string, now = Date.now()) {
  const start = Date.parse(enteredAt);
  return Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 86400000)) : null;
}
export function Kanban({
  columns,
}: {
  columns: {
    id: string;
    label: string;
    count: number | null;
    children: ReactNode;
    summary?: ReactNode;
    canDrop?: boolean;
    drop?: () => void;
  }[];
}) {
  return (
    <div className="ui-board" role="region" aria-label="Kanban" tabIndex={0}>
      {columns.map((c) => (
        <section
          key={c.id}
          aria-label={c.label}
          data-drop={c.canDrop}
          onDragOver={(e) => {
            if (c.canDrop) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
            }
          }}
          onDrop={(e) => {
            if (c.canDrop) {
              e.preventDefault();
              c.drop?.();
            }
          }}
        >
          <header>
            <h3>{c.label}</h3>
            <span>{c.count ?? '…'}</span>
            {c.summary}
          </header>
          {c.children}
        </section>
      ))}
    </div>
  );
}
