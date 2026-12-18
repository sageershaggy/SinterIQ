import type { DayBrief, DayItem } from '../../shared/assistant';

function DayItems({ items, start }: { items: DayItem[]; start: number }) {
  return (
    <ol className="assistant-items" start={start}>
      {items.map((item) => (
        <li key={item.id}>
          <div className="assistant-row">
            <div>
              <strong>{item.title}</strong>
              <p>{item.reason}</p>
            </div>
            {item.href && (
              <a
                className="button secondary small"
                href={item.href}
                aria-label={`${item.action} ${item.title}`}
              >
                {item.action}
              </a>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function DayBriefView({ brief }: { brief: DayBrief }) {
  if (brief.empty) return <p>{brief.empty}</p>;
  return (
    <>
      <DayItems items={brief.top} start={1} />
      {brief.more.length > 0 && (
        <details className="assistant-more">
          <summary>More ({brief.more.length})</summary>
          <DayItems items={brief.more} start={brief.top.length + 1} />
        </details>
      )}
    </>
  );
}
