import type { ReactNode } from 'react';
export function daysInStage(
  stage: string,
  created: string,
  events: readonly { id: number; to_status: string; created_at: string }[],
  now = Date.now(),
) {
  const latest = events.reduce<(typeof events)[number] | undefined>(
    (last, event) => (!last || event.id > last.id ? event : last),
    undefined,
  );
  if (latest ? latest.to_status !== stage : stage !== 'NEW') return null;
  const start = Date.parse(latest?.created_at ?? created);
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
  }[];
}) {
  return (
    <div className="ui-board" role="region" aria-label="Kanban" tabIndex={0}>
      {columns.map((c) => (
        <section key={c.id} aria-label={c.label}>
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
