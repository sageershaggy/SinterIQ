import type { ReactNode } from 'react';
import { DataTable } from './DataTable';
export function RelatedList({
  title,
  rows,
  head,
  onAll,
  onNew,
  total = rows.length,
}: {
  title: string;
  rows: ReactNode[];
  head: ReactNode;
  onAll: () => void;
  onNew?: () => void;
  total?: number;
}) {
  return (
    <section className="ui-related" aria-label={title}>
      <header>
        <h2>
          {title} ({total})
        </h2>
        {onNew && (
          <button type="button" className="button secondary small" onClick={onNew}>
            New
          </button>
        )}
      </header>
      <DataTable label={title} head={head}>
        {rows.slice(0, 5)}
      </DataTable>
      <button type="button" className="text-button" onClick={onAll}>
        View all
      </button>
    </section>
  );
}
