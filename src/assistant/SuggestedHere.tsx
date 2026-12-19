import { useEffect, useState } from 'react';
import type { Suggestions } from '../../shared/assistant';
import { api } from '../api';
import { ActionWithTip, Spinner } from '../ui';
import type { BriefRequest } from './CompanyBrief';
import type { PageContext } from './pageContext';

type Ask = (request: BriefRequest) => void;

export function SuggestionRows({
  data,
  company,
  ask,
}: {
  data: Suggestions;
  company: number | null;
  ask?: Ask;
}) {
  return (
    <>
      <h2>{data.title}</h2>
      {data.items.length === 0 ? (
        <p>No suggestions here right now.</p>
      ) : (
        <ol className="assistant-items">
          {data.items.map((item) => (
            <li key={item.id}>
              <div className="assistant-row">
                <div>
                  <strong>
                    {item.title}
                    {item.count !== undefined && ' (' + item.count + (item.truncated ? '+' : '') + ')'}
                  </strong>
                  <p>{item.reason}</p>
                  {item.uses_ai && <small>Uses AI</small>}
                </div>
                {item.kind === 'link' ? (
                  <ActionWithTip id="assistant.open_suggestion">
                    <a
                      href={item.href}
                      className="button small secondary"
                      aria-label={'Open ' + item.title}
                    >
                      Open
                    </a>
                  </ActionWithTip>
                ) : (
                  <ActionWithTip id="assistant.ask_suggestion">
                    <button
                      type="button"
                      className="button small secondary"
                      disabled={!ask || !company}
                      aria-label={'Ask ' + item.title + ' (Uses AI)'}
                      onClick={() => ask?.({ company_id: company, text: item.prompt })}
                    >
                      Ask
                    </button>
                  </ActionWithTip>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export function SuggestedHere({ context, ask }: { context: PageContext; ask?: Ask }) {
  const { view, project_id, company_id } = context;
  const enabled =
    company_id !== null ||
    [
      'leads',
      'review',
      'pipeline',
      'signals',
      'campaigns',
      'funnels',
      'inbox',
      'calls',
      'tasks',
    ].includes(view);
  const [data, setData] = useState<Suggestions | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const query = new URLSearchParams({
      view,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    });
    if (company_id !== null) query.set('company_id', String(company_id));
    let controller: AbortController;
    function load() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      api<Suggestions>(`/projects/${project_id}/assistant/suggestions?${query}`, { signal })
        .then((result) => {
          if (!signal.aborted) {
            setData(result);
            setFailed(false);
          }
        })
        .catch(() => {
          if (!signal.aborted) setFailed(true);
        });
    }
    function changed(event: Event) {
      if ((event as CustomEvent<number>).detail === project_id) load();
    }
    load();
    window.addEventListener('imt-project-change', changed);
    return () => {
      controller.abort();
      window.removeEventListener('imt-project-change', changed);
    };
  }, [enabled, view, project_id, company_id]);
  if (!enabled) return null;
  return (
    <section className="assistant-suggestions" aria-label="Suggestions" aria-live="polite">
      {failed ? (
        <p>Could not load suggestions.</p>
      ) : data ? (
        <SuggestionRows data={data} company={company_id} ask={ask} />
      ) : (
        <Spinner text="Loading suggestions..." />
      )}
    </section>
  );
}
