import type { PageContext } from './pageContext';

export function partOfDay(hour: number): 'morning' | 'afternoon' | 'evening' {
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}

export function greeting(name: string, now: Date = new Date()): string {
  const first = name.trim().split(/\s+/)[0];
  const opener = `Good ${partOfDay(now.getHours())}`;
  return first ? `${opener}, ${first}` : opener;
}

/** One line about what Ask IMT can do on the open page. */
export function pageLine({ view, company_id }: Pick<PageContext, 'view' | 'company_id'>): string {
  if (company_id !== null)
    return 'Ask about this company, prepare a call or an email, or get a change ready for you to confirm.';
  if (['leads', 'review', 'pipeline'].includes(view))
    return 'Ask which companies need you, or get changes ready across this list for you to confirm.';
  if (['today', 'calls', 'tasks'].includes(view))
    return 'Ask what to do first today, what is due, or how your week is going.';
  return 'Ask about your companies, calls and results in this project.';
}

export function Greeting({ name, context }: { name: string; context: PageContext }) {
  return (
    <div className="assistant-greeting">
      <p className="assistant-greeting-title">{greeting(name)}</p>
      <p className="assistant-greeting-line">{pageLine(context)}</p>
    </div>
  );
}
