import { useEffect, useState } from 'react';
import { api } from './api';

const labels = {
  seats: 'People',
  projects: 'Projects',
  mailboxes: 'Mailboxes',
  ai_tokens_month: 'Platform AI tokens this month',
  screenings_month: 'Screening runs this month',
  search_calls_month: 'Search units this month',
};

interface PlanLimit {
  key: keyof typeof labels;
  used: number;
  limit: number;
}

export function YourPlan() {
  const [items, setItems] = useState<PlanLimit[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void api<PlanLimit[]>('/workspace/limits', { signal: controller.signal })
      .then(setItems)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  if (!items.length) return null;
  return (
    <section aria-label="Your plan">
      <h3>Your plan</h3>
      <ul>
        {items.map(({key,used,limit}) => (
          <li key={key}>
            {labels[key]} <strong>{used.toLocaleString()} of {limit.toLocaleString()}</strong>
          </li>
        ))}
      </ul>
      <p className="muted">Ask your account manager to change these limits.</p>
    </section>
  );
}
