import type { ReactNode } from 'react';
export function UtilityBar({ children }: { children: ReactNode }) {
  return (
    <div role="group" aria-label="Utilities" className="ui-utilities">
      {children}
    </div>
  );
}
