import { label } from '../api';
import type { ReactNode } from 'react';
export function Badge({
  children,
  value,
  tone = 'neutral',
}: {
  children?: ReactNode;
  value?: string;
  tone?: 'neutral' | 'positive' | 'warning' | 'negative';
}) {
  return (
    <span className={value ? 'badge badge-' + value.toLowerCase() : 'ui-badge'} data-tone={tone}>
      {value && <i />}
      {children ?? (value && label(value))}
    </span>
  );
}
