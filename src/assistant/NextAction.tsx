import { useContext, useEffect, useState } from 'react';
import { NBA_REFRESH_EVENT, type NbaItem, type NbaReading, type NbaRecord } from '../../shared/nba';
import { api, json } from '../api';
import { ActionWithTip, InfoTip } from '../ui';
import { useViewAs } from '../viewAsContext';
import { BriefLauncher, type BriefRequest } from './CompanyBrief';
import './NextAction.css';


function Row({
  item,
  primary,
  readOnly,
  onDismiss,
  onAsk,
}: {
  item: NbaItem;
  primary: boolean;
  readOnly: boolean;
  onDismiss: (id: string) => void;
  onAsk?: (prompt: string) => void;
}) {
  const action = item.action;
  return (
    <div className={'nba-row' + (primary ? ' is-next' : '')}>
      <div className="nba-text">
        <strong>{item.title}</strong>
        <p>{item.why}</p>
        {item.uses_ai && <small>Uses AI</small>}
      </div>
      <div className="nba-buttons">
        {action.kind === 'link' ? (
          <ActionWithTip id="nba.do_it">
            <a
              href={action.href}
              className={'button small ' + (primary ? 'primary' : 'secondary')}
              aria-label={'Do it: ' + item.title}
            >
              Do it
            </a>
          </ActionWithTip>
        ) : (
          <ActionWithTip id="nba.ask">
            <button
              type="button"
              className={'button small ' + (primary ? 'primary' : 'secondary')}
              disabled={!onAsk}
              aria-label={'Do it: ' + item.title + ' (Uses AI)'}
              onClick={() => onAsk?.(action.prompt)}
            >
              Do it
            </button>
          </ActionWithTip>
        )}
        {!readOnly && (
          <ActionWithTip id="nba.not_now">
            <button
              type="button"
              className="button small ghost"
              aria-label={'Not now: ' + item.title}
              onClick={() => onDismiss(item.id)}
            >
              Not now
            </button>
          </ActionWithTip>
        )}
      </div>
    </div>
  );
}

export function NextActionView({
  data,
  readOnly,
  onDismiss,
  onAsk,
}: {
  data: NbaReading;
  readOnly: boolean;
  onDismiss: (id: string) => void;
  onAsk?: (prompt: string) => void;
}) {
  return (
    <section className="nba" aria-label="Next action" aria-live="polite">
      <header className="nba-head">
        <h2>Next</h2>
        {data.source === 'rules' && <span className="nba-badge">Suggested (rules)</span>}
        <InfoTip id="nba.why" />
      </header>
      {data.next ? (
        <Row item={data.next} primary readOnly={readOnly} onDismiss={onDismiss} onAsk={onAsk} />
      ) : (
        <p className="nba-empty">Nothing needs you here right now.</p>
      )}
      {data.also.length > 0 && (
        <>
          <h3>Also</h3>
          <ul className="nba-also">
            {data.also.map((item) => (
              <li key={item.id}>
                <Row
                  item={item}
                  primary={false}
                  readOnly={readOnly}
                  onDismiss={onDismiss}
                  onAsk={onAsk}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function recordQuery(record: NbaRecord) {
  const query = new URLSearchParams({
    type: record.type,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  });
  if (record.type === 'page') query.set('view', record.view);
  else query.set('id', String(record.id));
  return query;
}

/**
 * The Next box on Today, a company and a Sales lead. Reads on open, after any change in the
 * project and after an Ask IMT card is confirmed. Do it only navigates or opens chat; nothing
 * changes until the person confirms there.
 */
export function NextAction({
  projectId,
  record,
  refreshKey = 0,
}: {
  projectId: number;
  record: NbaRecord;
  refreshKey?: number;
}) {
  const { readOnly } = useViewAs();
  const launcher = useContext(BriefLauncher);
  const [data, setData] = useState<NbaReading | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const key = JSON.stringify(record);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api<NbaReading>(`/projects/${projectId}/nba?${recordQuery(JSON.parse(key))}`, { signal })
      .then((result) => {
        if (!signal.aborted) {
          setData(result);
          setError('');
        }
      })
      .catch(() => {
        if (!signal.aborted) setError('Could not load the next action.');
      });
    return () => controller.abort();
  }, [projectId, key, refreshKey, reload]);
  useEffect(() => {
    function changed(event: Event) {
      const detail = (event as CustomEvent<number | undefined>).detail;
      if (detail === undefined || detail === projectId) setReload((n) => n + 1);
    }
    window.addEventListener('imt-project-change', changed);
    window.addEventListener(NBA_REFRESH_EVENT, changed);
    return () => {
      window.removeEventListener('imt-project-change', changed);
      window.removeEventListener(NBA_REFRESH_EVENT, changed);
    };
  }, [projectId]);
  async function dismiss(candidate: string) {
    try {
      const body =
        record.type === 'page'
          ? { type: 'page', view: record.view, candidate_id: candidate }
          : { type: record.type, id: record.id, candidate_id: candidate };
      await api(`/projects/${projectId}/nba/dismiss`, { method: 'POST', body: json(body) });
      setReload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const ask =
    launcher && !readOnly
      ? (prompt: string) =>
          launcher.launch({
            company_id: record.type === 'page' ? null : record.id,
            text: prompt,
          } satisfies BriefRequest)
      : undefined;
  if (error && !data) return <p className="nba-error">{error}</p>;
  if (!data) return null;
  return (
    <>
      {error && <p className="nba-error">{error}</p>}
      <NextActionView data={data} readOnly={readOnly} onDismiss={dismiss} onAsk={ask} />
    </>
  );
}
