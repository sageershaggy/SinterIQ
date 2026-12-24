import type { ReactNode } from 'react';
import type { ActionHelpId } from '../../shared/action-help';
import { DataTable } from './DataTable';
import { ActionWithTip, TipButton } from './InfoTip';
import { ListLoadError } from './ListLoadError';
import { Spinner } from './Spinner';
export function RelatedList({
  title,
  rows,
  head,
  onAll,
  onNew,
  newTip,
  total = rows.length,
  loading,
  loadError,
  onRetry,
}: {
  title: string;
  rows: ReactNode[];
  head: ReactNode;
  onAll: () => void;
  onNew?: () => void;
  newTip?: ActionHelpId;
  total?: number;
  loading?: boolean;
  loadError?: string;
  onRetry?: () => void;
}) {
  const initialLoading = Boolean(loading && rows.length === 0);
  const newBtn = onNew ? (
    <button type="button" className="button secondary small" onClick={onNew}>
      New
    </button>
  ) : null;
  return (
    <section className="ui-related" aria-label={title}>
      <header>
        <h2>
          {title}
          {loadError || initialLoading ? '' : ` (${total})`}
        </h2>
        {newBtn && (newTip ? <ActionWithTip id={newTip}>{newBtn}</ActionWithTip> : newBtn)}
      </header>
      {loadError ? (
        <ListLoadError what={title.toLowerCase()} error={loadError} onRetry={onRetry} />
      ) : initialLoading ? (
        <Spinner text={`Loading ${title.toLowerCase()}…`} />
      ) : (
        <>
          <DataTable label={title} head={head}>
            {rows.slice(0, 5)}
          </DataTable>
          <TipButton tip="Open the full list of related records." type="button" className="text-button" onClick={onAll}>
            View all
          </TipButton>
        </>
      )}
    </section>
  );
}
