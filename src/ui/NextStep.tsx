import type { ReactNode } from 'react';

export function NextStep({
  label,
  title,
  reason,
  actions,
  children,
}: {
  label: ReactNode;
  title: ReactNode;
  reason?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="next-step">
      <div>
        <div className="next-label">{label}</div>
        <h2>{title}</h2>
        {reason && <div className="next-reason">{reason}</div>}
        {actions && <div className="next-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function StepList({ children }: { children: ReactNode }) {
  return <ul className="step-list">{children}</ul>;
}

export function StepItem({ state, children }: { state?: 'done' | 'current'; children: ReactNode }) {
  return <li data-state={state}>{children}</li>;
}
