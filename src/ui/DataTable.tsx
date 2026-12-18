import type { ReactNode } from 'react';
/** Compose with native th/td, including sort and selection controls. Set data-label on cells for narrow screens. */
export function DataTable({
  label,
  head,
  children,
  className = '',
  chooser,
  empty,
}: {
  label: string;
  head: ReactNode;
  children?: ReactNode;
  className?: string;
  chooser?: ReactNode;
  empty?: ReactNode;
}) {
  return (
    <>
      {chooser}
      <div className={'ui-table ' + className}>
        <table aria-label={label}>
          <thead>
            <tr>{head}</tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {empty}
    </>
  );
}
