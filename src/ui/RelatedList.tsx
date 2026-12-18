import type { ReactNode } from 'react';
import type { ActionHelpId } from '../../shared/action-help';
import { DataTable } from './DataTable';
import { ActionWithTip, TipButton } from './InfoTip';
export function RelatedList({
  title,
  rows,
  head,
  onAll,
  onNew,
  newTip,
  total = rows.length,
}: {
  title: string;
  rows: ReactNode[];
  head: ReactNode;
  onAll: () => void;
  onNew?: () => void;
  newTip?: ActionHelpId;
  total?: number;
}) {
  const newBtn = onNew ? (
    <button type="button" className="button secondary small" onClick={onNew}>
      New
    </button>
  ) : null;
  return (
    <section className="ui-related" aria-label={title}>
      <header>
        <h2>
          {title} ({total})
        </h2>
        {newBtn && (newTip ? <ActionWithTip id={newTip}>{newBtn}</ActionWithTip> : newBtn)}
      </header>
      <DataTable label={title} head={head}>
        {rows.slice(0, 5)}
      </DataTable>
      <TipButton tip="Open the full list of related records." type="button" className="text-button" onClick={onAll}>
        View all
      </TipButton>
    </section>
  );
}
