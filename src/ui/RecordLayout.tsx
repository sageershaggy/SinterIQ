import type { ReactNode } from 'react';
export function RecordLayout({ children, activity }: { children: ReactNode; activity: ReactNode }) {
  return (
    <div className="ui-layout">
      <div>{children}</div>
      <aside aria-label="Activity">{activity}</aside>
    </div>
  );
}
