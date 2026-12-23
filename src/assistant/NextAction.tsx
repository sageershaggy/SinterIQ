import { type ReactNode, useContext, useEffect, useReducer, useState } from 'react';
import { NBA_REFRESH_EVENT, type NbaItem, type NbaReading, type NbaRecord } from '../../shared/nba';
import { ApiError, api, json } from '../api';
import { ActionWithTip, InfoTip, NextStep } from '../ui';
import { useViewAs } from '../viewAsContext';
import { BriefLauncher, type BriefRequest } from './CompanyBrief';
import './NextAction.css';

function Row({
  item,
  primary,
  readOnly,
  onDismiss,
  onAsk,
  counts,
}: {
  counts?: ReactNode;
  item: NbaItem;
  primary: boolean;
  readOnly: boolean;
  onDismiss: (id: string) => void;
  onAsk?: (prompt: string) => void;
}) {
  const action = item.action;
  const actions = (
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
  );
  if (counts)
    return (
      <NextStep
        label="Start here"
        title={item.title}
        reason={
          <>
            {item.why}
            {item.uses_ai && <small> · Uses AI</small>}
          </>
        }
        actions={actions}
      >
        {counts}
      </NextStep>
    );
  return (
    <div className={'nba-row' + (primary ? ' is-next' : '')}>
      <div className="nba-text">
        <strong>{item.title}</strong>
        <p>{item.why}</p>
        {item.uses_ai && <small>Uses AI</small>}
      </div>
      {actions}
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

export interface NbaState {
  key: string;
  data: NbaReading | null;
  error: string;
}
export type NbaLoadAction =
  | { type: 'loaded'; key: string; data: NbaReading }
  | { type: 'failed'; key: string; status?: number; message: string };

/**
 * Items belong to the record they were read for. A 404 (no longer visible) or 409 (archived)
 * clears them; another failure keeps them next to the error.
 */
export function nbaReduce(state: NbaState, action: NbaLoadAction): NbaState {
  if (action.type === 'loaded') return { key: action.key, data: action.data, error: '' };
  const gone = action.status === 404 || action.status === 409;
  return {
    key: action.key,
    data: gone || state.key !== action.key ? null : state.data,
    error: action.message,
  };
}

/** Only the items read for this record; never another record's while the new one loads. */
export function visibleReading(state: NbaState, key: string) {
  return state.key === key ? state.data : null;
}

/**
 * The Next box on Today, a company and a Sales lead. Reads on open, after any change in the
 * project and after an Ask IMT card is confirmed. Do it only navigates or opens chat; nothing
 * changes until the person confirms there.
 */
interface TodayLayout {
  counts: ReactNode;
  due: ReactNode;
  week: ReactNode;
  emptyAction: ReactNode;
  pendingTitle?: string;
  pendingReason?: string;
}

export function TodayPlan({
  layout,
  data,
  error,
  ...handlers
}: {
  layout: TodayLayout;
  data: NbaReading | null;
  error: string;
  readOnly: boolean;
  onDismiss: (id: string) => void;
  onAsk?: (prompt: string) => void;
}) {
  return (
    <section className="today-plan" aria-label="Next action" aria-live="polite">
      {error && <p className="nba-error">{error}</p>}
      {data?.next ? (
        <Row item={data.next} primary counts={layout.counts} {...handlers} />
      ) : (
        <NextStep
          label="Start here"
          title={
            layout.pendingTitle ||
            (data
              ? 'Nothing needs you here right now.'
              : error
                ? 'Suggestions unavailable'
                : 'Checking your day…')
          }
          reason={layout.pendingReason}
          actions={layout.emptyAction}
        >
          {layout.counts}
        </NextStep>
      )}
      <div className="today-columns">
        <div>
          <div className="nba-head">
            <h3>After that</h3>
            {data?.source === 'rules' && <span className="muted">Suggested (rules)</span>}
            <InfoTip id="nba.why" />
          </div>
          {data?.also.map((item) => (
            <Row key={item.id} item={item} primary={false} {...handlers} />
          ))}
          {layout.due}
          {data && !data.also.length && !layout.due && <p className="muted">No other work due.</p>}
        </div>
        {layout.week}
      </div>
    </section>
  );
}

export function NextAction({
  projectId,
  record,
  refreshKey = 0,
  todayLayout,
}: {
  projectId: number;
  record: NbaRecord;
  refreshKey?: number;
  todayLayout?: TodayLayout;
}) {
  const { readOnly } = useViewAs();
  const launcher = useContext(BriefLauncher);
  const [state, dispatch] = useReducer(nbaReduce, { key: '', data: null, error: '' });
  const [reload, setReload] = useState(0);
  const recordKey = JSON.stringify(record);
  const key = projectId + ':' + recordKey;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api<NbaReading>(`/projects/${projectId}/nba?${recordQuery(JSON.parse(recordKey))}`, {
      signal,
    })
      .then((result) => {
        if (!signal.aborted) dispatch({ type: 'loaded', key, data: result });
      })
      .catch((e) => {
        if (signal.aborted) return;
        const status = e instanceof ApiError ? e.status : undefined;
        dispatch({
          type: 'failed',
          key,
          status,
          message:
            status === 404 || status === 409
              ? (e as Error).message
              : 'Could not load the next action.',
        });
      });
    return () => controller.abort();
  }, [projectId, recordKey, key, refreshKey, reload]);
  const data = visibleReading(state, key);
  const error = state.key === key ? state.error : '';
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
      dispatch({
        type: 'failed',
        key,
        status: e instanceof ApiError ? e.status : undefined,
        message: (e as Error).message,
      });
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
  if (todayLayout)
    return (
      <TodayPlan
        layout={todayLayout}
        data={data}
        error={error}
        readOnly={readOnly}
        onAsk={ask}
        onDismiss={dismiss}
      />
    );
  if (error && !data) return <p className="nba-error">{error}</p>;
  if (!data) return null;
  return (
    <>
      {error && <p className="nba-error">{error}</p>}
      <NextActionView data={data} readOnly={readOnly} onDismiss={dismiss} onAsk={ask} />
    </>
  );
}
