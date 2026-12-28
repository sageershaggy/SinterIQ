import { formatCount } from './LeadLibrary';
import './BulkImport.css';

export function BulkProgress({
  label,
  total,
  done,
}: {
  label: string;
  total: number;
  done: number;
}) {
  return <progress aria-label={label} max={Math.max(1, total, done)} value={done} />;
}

export function BulkCounts({ counts }: { counts: ReadonlyArray<readonly [string, number]> }) {
  return (
    <dl>
      {counts.map(([title, value]) => (
        <div key={title}>
          <dt>{title}</dt>
          <dd>{formatCount(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
