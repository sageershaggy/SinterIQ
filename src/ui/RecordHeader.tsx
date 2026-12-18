import type { ReactNode } from 'react';
import { PageHeader, type HeaderProps } from './PageHeader';
export function RecordHeader({
  fields,
  ...header
}: HeaderProps & { fields: { label: string; value: ReactNode }[] }) {
  return (
    <div className="ui-record">
      <PageHeader {...header} />
      <dl>
        {fields.map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
