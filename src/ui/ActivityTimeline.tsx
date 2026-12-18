import type { ReactNode } from 'react';
type Item = {
  id: string;
  title: string;
  actor: string;
  time: string;
  icon: ReactNode;
  body: ReactNode;
  upcoming?: boolean;
};
export function ActivityTimeline({ items }: { items: Item[] }) {
  const groups = new Map<string, Item[]>();
  const upcoming = 'Upcoming & overdue';
  groups.set(upcoming, []);
  for (const item of [...items].sort((a, b) => Date.parse(b.time) - Date.parse(a.time))) {
    const group = item.upcoming
      ? upcoming
      : new Date(item.time).toLocaleDateString('en', { month: 'long', year: 'numeric' });
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(item);
  }
  groups.get(upcoming)!.reverse();
  return (
    <div className="ui-timeline">
      {Array.from(
        groups,
        ([group, rows]) =>
          rows.length > 0 && (
            <section key={group}>
              <h3>{group}</h3>
              {rows.map((item) => (
                <details key={item.id}>
                  <summary>
                    {item.icon} {item.title}{' '}
                    <small>
                      {item.actor} ·{' '}
                      <time dateTime={item.time}>{new Date(item.time).toLocaleString()}</time>
                    </small>
                  </summary>
                  {item.body}
                </details>
              ))}
            </section>
          ),
      )}
    </div>
  );
}
